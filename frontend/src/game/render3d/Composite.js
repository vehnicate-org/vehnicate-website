// Brings what the 2D renderer still paints into the WebGL picture, in the right places:
//   sky      - painted first, behind everything
//   ground   - wear, potholes, shadows, light pools: on the ground, after the 3D ground but
//              before anything that stands on it (so a building always covers them)
//   objects  - vehicles, people, signals, signs, barriers, walls...: each one's outline on screen
//              is filled with its distance from the camera in a depth canvas, and the WebGL pass writes
//              that depth per pixel, so a 3D building in front hides a 2D car and a car in
//              front of a building covers it
//
// Depth is log-encoded in one 8-bit channel: about 4% steps from 0.5 m to 8 km.

import * as THREE from 'three'

export const DEPTH_NEAR = 0.5
// Three layer for text (signboards, plates, the 2D renderer's lettering): in the pixel-art look
// it is drawn after the low-resolution picture, at the screen's full resolution (PixelFX)
export const TEXT_LAYER = 1
export const DEPTH_FAR = 8000
const LOG_SPAN = Math.log(DEPTH_FAR / DEPTH_NEAR)

// distance (camera forward depth, metres) -> 0..1 code
export function depthCode(d) {
  return Math.min(1, Math.max(0, Math.log(Math.max(d, DEPTH_NEAR) / DEPTH_NEAR) / LOG_SPAN))
}
export function depthGrey(d) {
  const c = Math.round(depthCode(d) * 255)
  return `rgb(${c},${c},${c})`
}

const VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`

const FRAG_COLOR = /* glsl */`
uniform sampler2D tColor;
uniform float uLinear;
varying vec2 vUv;
vec4 toLinear(vec4 c) {
  // (premultiplied) sRGB canvas colour -> linear, for the HDR target of the post pass
  if (uLinear < 0.5 || c.a <= 0.0) return c;
  vec3 v = clamp(c.rgb / c.a, 0.0, 1.0);
  v = mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), step(0.04045, v));
  return vec4(v * c.a, c.a);
}
void main() {
  vec4 c = texture2D(tColor, vUv);
  if (c.a < 0.003) discard;
  gl_FragColor = toLinear(c);
}`

const FRAG_DEPTH = /* glsl */`
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform float uNear;
uniform float uFar;
uniform float uLogSpan;
uniform float uD0;
uniform float uLinear;
uniform float uBias;
varying vec2 vUv;
vec4 toLinear(vec4 c) {
  // (premultiplied) sRGB canvas colour -> linear, for the HDR target of the post pass
  if (uLinear < 0.5 || c.a <= 0.0) return c;
  vec3 v = clamp(c.rgb / c.a, 0.0, 1.0);
  v = mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), step(0.04045, v));
  return vec4(v * c.a, c.a);
}
void main() {
  vec4 c = texture2D(tColor, vUv);
  if (c.a < 0.003) discard;
  float d = uD0 * exp(texture2D(tDepth, vUv).r * uLogSpan) * uBias;
  float z = (uFar + uNear) / (uFar - uNear) - 2.0 * uFar * uNear / ((uFar - uNear) * d);
  gl_FragDepth = clamp(z * 0.5 + 0.5, 0.0, 1.0);
  gl_FragColor = toLinear(c);
}`

function layerCanvas() {
  const c = document.createElement('canvas')
  c.width = 2
  c.height = 2
  return c
}

// Notes on the context when anything is painted on it (touched[name] = true), so a layer that
// stayed empty this frame needn't be sent to the GPU at all - a full-screen upload each, every frame
const PAINTS = ['fill', 'stroke', 'fillRect', 'strokeRect', 'drawImage', 'fillText', 'strokeText', 'putImageData']
function watchPaint(ctx, touched, name) {
  PAINTS.forEach((fn) => {
    const own = ctx[fn]
    ctx[fn] = function painted(...args) {
      touched[name] = true
      return own.apply(this, args)
    }
  })
}

function canvasTexture(c, nearest = false) {
  const t = new THREE.CanvasTexture(c)
  t.generateMipmaps = false
  t.minFilter = nearest ? THREE.NearestFilter : THREE.LinearFilter
  t.magFilter = nearest ? THREE.NearestFilter : THREE.LinearFilter
  t.premultiplyAlpha = !nearest
  t.colorSpace = THREE.NoColorSpace // the 2D colours go straight to the screen, as they were
  return t
}

export class Composite {
  constructor(scene, near, far) {
    this.canvas = { sky: layerCanvas(), ground: layerCanvas(), objects: layerCanvas(), depth: layerCanvas(), text: layerCanvas() }
    const ctx = (c, opts) => c.getContext('2d', opts)
    this.ctx = {
      sky: ctx(this.canvas.sky),
      ground: ctx(this.canvas.ground),
      objects: ctx(this.canvas.objects),
      depth: ctx(this.canvas.depth, { alpha: false }),
      text: ctx(this.canvas.text),
    }
    this.touched = { sky: false, ground: false, objects: false, text: false }
    this.night = { on: false, beams: [], lamps: [] }
    ;['sky', 'ground', 'objects', 'text'].forEach((name) => watchPaint(this.ctx[name], this.touched, name))
    this.tex = {
      sky: canvasTexture(this.canvas.sky),
      ground: canvasTexture(this.canvas.ground),
      objects: canvasTexture(this.canvas.objects),
      depth: canvasTexture(this.canvas.depth, true),
      text: canvasTexture(this.canvas.text),
    }
    const quad = new THREE.PlaneGeometry(2, 2)
    // colour: premultiplied "over". Alpha: the sky and the 2D objects clear the target's alpha
    // where they cover it (so PostFX leaves them as painted); ground marks keep it (they sit on
    // the 3D ground and are tone mapped with it)
    const premult = { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor }
    this.linear = { value: 0 }
    const mesh = (fragmentShader, uniforms, order, opts) => {
      if (uniforms.uNear && !uniforms.uBias) uniforms.uBias = { value: 1 }
      const m = new THREE.Mesh(quad, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, depthWrite: false, ...premult, ...opts }))
      m.frustumCulled = false
      m.renderOrder = order
      scene.add(m)
      return m
    }
    this.skyMesh = mesh(FRAG_COLOR, { tColor: { value: this.tex.sky }, uLinear: this.linear }, -100, { depthTest: false })
    this.groundMesh = mesh(FRAG_COLOR, { tColor: { value: this.tex.ground }, uLinear: this.linear }, 8, { depthTest: false, blendDstAlpha: THREE.OneFactor })
    this.objectMesh = mesh(FRAG_DEPTH, {
      tColor: { value: this.tex.objects },
      tDepth: { value: this.tex.depth },
      uNear: { value: near },
      uFar: { value: far },
      uLogSpan: { value: LOG_SPAN },
      uD0: { value: DEPTH_NEAR },
      uLinear: this.linear,
    }, 100, { depthTest: true, transparent: true })
    // the 2D renderer's lettering at full resolution, with the objects' depth (drawn a touch
    // nearer than the board it is painted on), only in the pixel-art look
    this.textMesh = mesh(FRAG_DEPTH, {
      tColor: { value: this.tex.text },
      tDepth: { value: this.tex.depth },
      uNear: { value: near },
      uFar: { value: far },
      uLogSpan: { value: LOG_SPAN },
      uD0: { value: DEPTH_NEAR },
      uLinear: { value: 0 },
      uBias: { value: 0.99 },
    }, 101, { depthTest: true, transparent: true })
    this.textMesh.layers.set(TEXT_LAYER)
    this.textMesh.visible = false
    this.quad = quad
    this.used = false
    this.shadows3d = false // set by GroundLayer: the sun's shadows come from shadow maps
  }

  // true when the frame goes to PostFX's linear HDR target rather than straight to the screen
  setLinear(on) {
    this.linear.value = on ? 1 : 0
    // the alpha marks only mean something in PostFX's target; on the screen a cleared alpha
    // would let the page behind the canvas show through, so there alpha is left at 1
    ;[this.skyMesh, this.objectMesh].forEach((m) => {
      m.material.blendSrcAlpha = on ? THREE.ZeroFactor : THREE.OneFactor
      m.material.needsUpdate = true
    })
  }

  // Called before the 2D renderer paints a frame: matches the main canvas's size, clears the
  // layers and hands them over (env.layers).
  // scale: the layers' size against the main canvas (below 1 in the pixel-art look, where the
  // picture is drawn small); text: lettering goes on its own full-size layer
  begin(main, scale = 1, text = false) {
    const w = Math.max(1, Math.round(main.width * scale))
    const h = Math.max(1, Math.round(main.height * scale))
    this.textOn = text
    Object.entries(this.canvas).forEach(([name, c]) => {
      const cw = name === 'text' ? (text ? main.width : 2) : w
      const ch = name === 'text' ? (text ? main.height : 2) : h
      if (c.width !== cw || c.height !== ch) {
        c.width = cw
        c.height = ch
        if (this.tex[name]) { this.tex[name].dispose() }
      }
    })
    Object.entries(this.ctx).forEach(([name, ctx]) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      // each canvas by its own size: the text layer is bigger than the others in the pixel look
      const { width: cw, height: ch } = this.canvas[name]
      if (name === 'depth') {
        ctx.fillStyle = '#fff' // nothing painted = far away
        ctx.fillRect(0, 0, cw, ch)
      } else ctx.clearRect(0, 0, cw, ch)
    })
    this.touched.sky = false
    this.touched.ground = false
    this.touched.objects = false
    this.touched.text = false
    this.used = true
    // where the headlights and lit street lamps are this frame: the 2D renderer fills these in
    // and the ground's shader lights the ground from them (nightLights.js)
    this.night.on = false
    this.night.beams.length = 0
    this.night.lamps.length = 0
    return {
      scale,
      text: text ? this.ctx.text : null,
      night: this.night,
      sky: this.ctx.sky,
      ground: this.ctx.ground,
      objects: this.ctx.objects,
      depth: this.ctx.depth,
      vehicles3d: true, // vehicles are drawn in WebGL (Vehicles3D), not on these canvases
      people3d: true, // so are the people on foot (People3D)
      shadows3d: this.shadows3d, // buildings, trees, decks and vehicles cast real shadows
    }
  }

  // after the 2D renderer: send this frame's layers to the GPU
  upload() {
    const on = this.used
    // a layer nothing was painted on this frame is neither uploaded nor drawn
    const sky = on && this.touched.sky
    const ground = on && this.touched.ground
    const objects = on && this.touched.objects
    const text = on && this.textOn && this.touched.text
    this.textMesh.visible = text
    this.skyMesh.visible = sky
    this.groundMesh.visible = ground
    this.objectMesh.visible = objects
    if (!on) return
    // (re-made after a resize: three can't change a texture's size in place)
    ;['sky', 'ground', 'objects', 'depth', 'text'].forEach((name) => {
      if (!(name === 'sky' ? sky : name === 'ground' ? ground : name === 'text' ? text : objects || text)) return
      let tex = this.tex[name]
      if (tex.image !== this.canvas[name] || tex.userData.size !== this.canvas[name].width * 100000 + this.canvas[name].height) {
        tex = canvasTexture(this.canvas[name], name === 'depth')
        tex.userData.size = this.canvas[name].width * 100000 + this.canvas[name].height
        this.tex[name] = tex
        const mesh = name === 'sky' ? this.skyMesh : name === 'ground' ? this.groundMesh : name === 'text' ? this.textMesh : this.objectMesh
        mesh.material.uniforms[name === 'depth' ? 'tDepth' : 'tColor'].value = tex
        if (name === 'depth') this.textMesh.material.uniforms.tDepth.value = tex
      }
      tex.needsUpdate = true
    })
    this.used = false
  }

  dispose() {
    Object.values(this.tex).forEach((t) => t.dispose())
    ;[this.skyMesh, this.groundMesh, this.objectMesh, this.textMesh].forEach((m) => { m.parent?.remove(m); m.material.dispose() })
    this.quad.dispose()
  }
}
