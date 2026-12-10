// The last stage of the 3D picture. The scene is drawn into an HDR (half-float) target with 4x
// MSAA instead of straight to the screen, and then:
//   - bloom: only what is brighter than white (lamp heads, headlights, lit shops, sun glints)
//     spreads light around it. It is a cheap dual-filter chain at 1/2 to 1/16 resolution.
//   - tone mapping (Khronos PBR Neutral): colours below about 0.76 pass through unchanged,
//     and only the highlights roll off instead of clipping. The 3D layer keeps the colours it
//     was tuned to.
//   - a light grade (saturation, contrast) and a soft vignette, then sRGB for the screen.
//
// What the 2D renderer still paints (the sky and the 2D objects, merged in by Composite) must
// look exactly as it did. Those layers clear the target's alpha where they cover it, and this
// pass skips tone mapping and the grade there. The 3D pixels have alpha 1; 2D pixels have 0.

import * as THREE from 'three'

const VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`

// first step down: keep only what is over the threshold (soft knee), at half size
const PREFILTER = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vUv;
vec3 pick(vec2 uv) {
  vec3 c = texture2D(tSrc, uv).rgb;
  float l = max(c.r, max(c.g, c.b));
  float soft = clamp(l - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float w = max(soft, l - uThreshold) / max(l, 1e-4);
  return min(c * w, vec3(16.0)); // a single hot pixel can't flood the screen
}
void main() {
  vec2 o = uTexel * 0.5;
  vec3 c = pick(vUv + vec2(-o.x, -o.y)) + pick(vUv + vec2(o.x, -o.y)) + pick(vUv + vec2(-o.x, o.y)) + pick(vUv + vec2(o.x, o.y));
  gl_FragColor = vec4(c * 0.25, 1.0);
}`

// dual-filter (Kawase) down and up samples
const DOWN = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec2 o = uTexel;
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += texture2D(tSrc, vUv + vec2(-o.x, -o.y)).rgb;
  c += texture2D(tSrc, vUv + vec2(o.x, -o.y)).rgb;
  c += texture2D(tSrc, vUv + vec2(-o.x, o.y)).rgb;
  c += texture2D(tSrc, vUv + vec2(o.x, o.y)).rgb;
  gl_FragColor = vec4(c / 8.0, 1.0);
}`

const UP = /* glsl */`
uniform sampler2D tSrc;
uniform sampler2D tAdd;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec2 o = uTexel;
  vec3 c = texture2D(tSrc, vUv + vec2(-o.x * 2.0, 0.0)).rgb;
  c += texture2D(tSrc, vUv + vec2(-o.x, o.y)).rgb * 2.0;
  c += texture2D(tSrc, vUv + vec2(0.0, o.y * 2.0)).rgb;
  c += texture2D(tSrc, vUv + vec2(o.x, o.y)).rgb * 2.0;
  c += texture2D(tSrc, vUv + vec2(o.x * 2.0, 0.0)).rgb;
  c += texture2D(tSrc, vUv + vec2(o.x, -o.y)).rgb * 2.0;
  c += texture2D(tSrc, vUv + vec2(0.0, -o.y * 2.0)).rgb;
  c += texture2D(tSrc, vUv + vec2(-o.x, -o.y)).rgb * 2.0;
  gl_FragColor = vec4(c / 12.0 + texture2D(tAdd, vUv).rgb, 1.0);
}`

const FINAL = /* glsl */`
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform float uExposure;
uniform float uBloom;
uniform float uSat;
uniform float uContrast;
uniform float uVignette;
uniform vec2 uAspect;
varying vec2 vUv;

vec3 neutral(vec3 color) {
  const float startCompression = 0.8 - 0.04;
  const float desaturation = 0.15;
  float x = min(color.r, min(color.g, color.b));
  float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) return color;
  const float d = 1.0 - startCompression;
  float newPeak = 1.0 - d * d / (peak + d - startCompression);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}
vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
void main() {
  vec4 s = texture2D(tScene, vUv);
  vec3 bloom = texture2D(tBloom, vUv).rgb * uBloom;
  float m = clamp(s.a, 0.0, 1.0); // 1 = 3D, 0 = the 2D layers
  vec3 c3 = toSrgb(neutral(s.rgb * uExposure + bloom));
  float l = dot(c3, vec3(0.2126, 0.7152, 0.0722));
  c3 = mix(vec3(l), c3, uSat);
  c3 = (c3 - 0.5) * uContrast + 0.5;
  vec3 c2 = toSrgb(s.rgb + bloom);
  vec3 c = mix(c2, c3, m);
  vec2 p = (vUv - 0.5) * uAspect;
  c *= 1.0 - uVignette * smoothstep(0.35, 0.95, dot(p, p) * 2.2);
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`

const LEVELS = 4 // bloom at 1/2, 1/4, 1/8, 1/16

export class PostFX {
  // null when the GPU can't draw into half-float targets (the scene then goes straight to screen)
  static create(renderer) {
    const caps = renderer.capabilities
    const ext = renderer.extensions
    if (!caps.isWebGL2 && caps.isWebGL2 !== undefined) return null
    if (!ext.has('EXT_color_buffer_float') && !ext.has('EXT_color_buffer_half_float')) return null
    try {
      return new PostFX(renderer)
    } catch (error) {
      console.warn('[3d] post-processing unavailable:', error)
      return null
    }
  }

  constructor(renderer) {
    this.renderer = renderer
    const samples = Math.min(4, renderer.capabilities.maxSamples || 0)
    this.target = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples, depthBuffer: true })
    const rt = () => new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter })
    this.down = Array.from({ length: LEVELS }, rt)
    this.up = Array.from({ length: LEVELS - 1 }, rt)
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2))
    this.quad.frustumCulled = false
    const mat = (fragmentShader, uniforms) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false })
    this.prefilter = mat(PREFILTER, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 1.25 }, uKnee: { value: 0.5 } })
    this.downMat = mat(DOWN, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } })
    this.upMat = mat(UP, { tSrc: { value: null }, tAdd: { value: null }, uTexel: { value: new THREE.Vector2() } })
    this.final = mat(FINAL, {
      tScene: { value: this.target.texture },
      tBloom: { value: null },
      uExposure: { value: 1 },
      uBloom: { value: 0.6 },
      uSat: { value: 1.06 },
      uContrast: { value: 1.04 },
      uVignette: { value: 0.16 },
      uAspect: { value: new THREE.Vector2(1, 1) },
    })
    this.size = new THREE.Vector2()
    this.w = 0
    this.h = 0
  }

  setSize(w, h) {
    if (w === this.w && h === this.h) return
    this.w = w
    this.h = h
    this.target.setSize(w, h)
    let lw = w
    let lh = h
    for (let i = 0; i < LEVELS; i += 1) {
      lw = Math.max(1, Math.round(lw / 2))
      lh = Math.max(1, Math.round(lh / 2))
      this.down[i].setSize(lw, lh)
      if (i < LEVELS - 1) this.up[i].setSize(lw, lh)
    }
    this.final.uniforms.uAspect.value.set(w / Math.max(w, h), h / Math.max(w, h))
  }

  // settings that follow the clock: more bloom at night, when there are lights to bloom
  light(L) {
    const u = this.final.uniforms
    u.uBloom.value = 0.35 + 0.55 * L.night
    this.prefilter.uniforms.uThreshold.value = 1.25 - 0.35 * L.night
  }

  pass(material, target) {
    this.quad.material = material
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.quad, this.camera)
  }

  // scene -> HDR target -> bloom -> screen
  render(scene, camera) {
    const r = this.renderer
    r.getDrawingBufferSize(this.size)
    this.setSize(this.size.x, this.size.y)
    const autoClear = r.autoClear
    r.setRenderTarget(this.target)
    r.render(scene, camera)
    r.autoClear = true

    // bloom: threshold at 1/2, down to 1/16, then back up adding each level
    const texel = (t) => new THREE.Vector2(1 / t.width, 1 / t.height)
    this.prefilter.uniforms.tSrc.value = this.target.texture
    this.prefilter.uniforms.uTexel.value.copy(texel(this.target))
    this.pass(this.prefilter, this.down[0])
    for (let i = 1; i < LEVELS; i += 1) {
      this.downMat.uniforms.tSrc.value = this.down[i - 1].texture
      this.downMat.uniforms.uTexel.value.copy(texel(this.down[i - 1]))
      this.pass(this.downMat, this.down[i])
    }
    let src = this.down[LEVELS - 1]
    for (let i = LEVELS - 2; i >= 0; i -= 1) {
      this.upMat.uniforms.tSrc.value = src.texture
      this.upMat.uniforms.tAdd.value = this.down[i].texture
      this.upMat.uniforms.uTexel.value.copy(texel(src))
      this.pass(this.upMat, this.up[i])
      src = this.up[i]
    }
    this.final.uniforms.tBloom.value = src.texture
    this.pass(this.final, null)
    r.autoClear = autoClear
  }

  dispose() {
    this.target.dispose()
    this.down.forEach((t) => t.dispose())
    this.up.forEach((t) => t.dispose())
    this.quad.geometry.dispose()
    ;[this.prefilter, this.downMat, this.upMat, this.final].forEach((m) => m.dispose())
  }
}
