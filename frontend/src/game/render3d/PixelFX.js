// Pixel-art mode: the last stage of the 3D picture instead of PostFX.
//
// The scene is drawn small (about PIXEL_LINES rows) into a linear target and blown up with hard
// pixel edges, so every game pixel is a crisp block. The colours are the materials' own: no
// smoothing filter (it smears the picture like a reflection in water) and nothing done to red,
// green and blue separately (that is what scatters red and pink specks through a brown). Only
// brightness is stepped into clean flat bands (no dither: it reads as grain), which gives
// surfaces the stepped, hand-shaded look of pixel art. Objects get a dark ink outline where they
// stand in front of something else or turn a corner, found from the depth: 1/depth is flat across
// any plane on screen, so where its second difference jumps there is an edge. Text is drawn afterwards at the screen's full resolution (see GroundLayer), so it
// stays readable.
//
// It is far cheaper than PostFX: no 4x MSAA, no half-float bloom chain, and a fraction of the
// pixels. The 2D layers merged in by Composite are switched to linear (setLinear) so the whole
// picture is encoded once, here.

import * as THREE from 'three'
import { TEXT_LAYER } from './Composite'

const VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`

const FRAG = /* glsl */`
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform float uLevels;
uniform float uSat;
uniform float uK;
uniform vec2 uTexel;
varying vec2 vUv;
float invz(vec2 uv) { return uK - texture2D(tDepth, uv).r; }
vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
void main() {
  vec3 c = toSrgb(texture2D(tScene, vUv).rgb);
  // brightness eased towards a few bands; the hue and saturation of the material are kept
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  float lq = (floor(l * uLevels) + 0.5) / uLevels;
  c *= mix(l, lq, 0.7) / max(l, 1e-3);
  c = mix(vec3(dot(c, vec3(0.299, 0.587, 0.114))), c, uSat);
  c *= vec3(1.03, 1.0, 0.95); // a touch warmer, like sunlit paint
  // ink outline: this pixel is the near side of a depth edge or crease
  float zc = invz(vUv);
  float lap = invz(vUv + vec2(uTexel.x, 0.0)) + invz(vUv - vec2(uTexel.x, 0.0))
    + invz(vUv + vec2(0.0, uTexel.y)) + invz(vUv - vec2(0.0, uTexel.y)) - 4.0 * zc;
  float edge = smoothstep(0.035, 0.12, -lap / max(zc, 1e-6));
  // fade the ink out with distance so the far city doesn't turn into a scribble
  edge *= smoothstep(0.004, 0.02, zc);
  c = mix(c, c * 0.32 + vec3(0.025, 0.02, 0.035), edge * 0.9);
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
  // the small picture's depth goes up with it, so the full-size text drawn next hides properly
  gl_FragDepth = texture2D(tDepth, vUv).r;
}`

export class PixelFX {
  constructor(renderer) {
    this.renderer = renderer
    this.target = new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.HalfFloatType, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthTexture: new THREE.DepthTexture(2, 2),
    })
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        tScene: { value: this.target.texture },
        tDepth: { value: this.target.depthTexture },
        uLevels: { value: 8 },
        uSat: { value: 1.12 },
        uK: { value: 1 },
        uTexel: { value: new THREE.Vector2(1, 1) },
      },
      depthTest: true,
      depthFunc: THREE.AlwaysDepth,
      depthWrite: true,
    })
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material)
    this.quad.frustumCulled = false
    this.size = new THREE.Vector2()
  }

  // scale: the small picture's size against the canvas (the canvas itself is full size, for the
  // text). Scene without text -> small target -> blown up onto the canvas with its depth -> the
  // text layer on top at full resolution.
  render(scene, camera, scale = 1) {
    const r = this.renderer
    r.getDrawingBufferSize(this.size)
    const w = Math.max(1, Math.round(this.size.x * scale))
    const h = Math.max(1, Math.round(this.size.y * scale))
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h)
    this.material.uniforms.uTexel.value.set(1 / w, 1 / h)
    this.material.uniforms.uK.value = camera.far / (camera.far - camera.near)
    camera.layers.disable(TEXT_LAYER)
    r.setRenderTarget(this.target)
    r.render(scene, camera)
    r.setRenderTarget(null)
    r.render(this.quad, this.camera)
    camera.layers.set(TEXT_LAYER)
    const autoClear = r.autoClear
    r.autoClear = false
    r.render(scene, camera)
    r.autoClear = autoClear
    camera.layers.enable(0)
  }

  dispose() {
    this.target.dispose()
    this.quad.geometry.dispose()
    this.material.dispose()
  }
}
