// A wrecked car: grey smoke pouring from the bonnet once its health has run out, thickening and
// darkening, then the blast (a fireball and a burst of flame and black smoke), and the burning
// shell after it. Soft sprites (one draw call), sized per particle.
//
// state (set by the game, null when nothing is wrecked): { x, y, z, heading, t } with t the
// seconds since the health ran out; the blast is at state.blastAt seconds.
// Game space: x = east, z = north, y = up; three space z = -north.

import * as THREE from 'three'
import { glowTexture } from './textures3d'

const MAX = 220

const VERT = /* glsl */`
uniform float uScale;
attribute float aSize;
attribute vec4 aColor;
varying vec4 vColor;
void main() {
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // aSize is the puff's size in metres, whatever the size of the target drawn into
  gl_PointSize = min(aSize * uScale / max(-mv.z, 0.5), 512.0);
  gl_Position = projectionMatrix * mv;
}`
const FRAG = /* glsl */`
uniform sampler2D tPuff;
varying vec4 vColor;
void main() {
  float a = texture2D(tPuff, gl_PointCoord).a;
  gl_FragColor = vec4(vColor.rgb, vColor.a * a);
}`

export class Wreck3D {
  constructor(scene) {
    this.parts = []
    const g = new THREE.BufferGeometry()
    this.pos = new Float32Array(MAX * 3)
    this.size = new Float32Array(MAX)
    this.col = new Float32Array(MAX * 4)
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage))
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage))
    g.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage))
    // smoke is drawn normally; fire goes in a second, additive copy of the same buffers
    // (a uniform called "map" is not bound on a ShaderMaterial: the puffs came out invisible)
    const puff = glowTexture()
    this.puff = puff
    const material = (additive) => new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: { tPuff: { value: puff }, uScale: { value: 300 } },
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    })
    this.smoke = new THREE.Points(g, material(false))
    this.fireGeo = g.clone()
    this.fire = new THREE.Points(this.fireGeo, material(true))
    const size = new THREE.Vector2()
    ;[this.smoke, this.fire].forEach((p) => {
      p.frustumCulled = false
      p.renderOrder = 60
      p.visible = false
      // pixels per metre at 1 m away, in whatever is being drawn into (the pixel-art pass draws
      // into a small target)
      p.onBeforeRender = (renderer, _scene, camera) => {
        const target = renderer.getRenderTarget()
        const h = target ? target.height : renderer.getDrawingBufferSize(size).y
        p.material.uniforms.uScale.value = (h * camera.projectionMatrix.elements[5]) / 2
      }
      scene.add(p)
    })
    this.flash = new THREE.PointLight(0xff9a40, 0, 30, 1.6)
    scene.add(this.flash)
    this.last = 0
    this.blasted = false
  }

  emit(x, y, z, vx, vy, vz, life, s0, s1, rgb, a, fire) {
    if (this.parts.length >= MAX) this.parts.shift()
    this.parts.push({ x, y, z, vx, vy, vz, age: 0, life, s0, s1, rgb, a, fire })
  }

  update(state, dt) {
    if (!state && !this.parts.length) {
      this.smoke.visible = false
      this.fire.visible = false
      this.flash.intensity = 0
      this.blasted = false
      return
    }
    dt = Math.min(dt, 0.1)
    if (state) {
      const fx = -Math.sin(state.heading)
      const fz = Math.cos(state.heading)
      const bx = state.x + fx * 1.3 // the bonnet
      const bz = state.z + fz * 1.3
      const by = (state.y || 0) + 1.0
      const before = state.t < state.blastAt
      const rand = (k) => (Math.random() - 0.5) * k
      if (before) {
        this.blasted = false
        // smoke: a wisp at first, a thick dark column just before it goes
        const k = state.t / state.blastAt
        const rate = 6 + k * 34
        this.acc = (this.acc || 0) + rate * dt
        while (this.acc >= 1) {
          this.acc -= 1
          const grey = 0.6 - k * 0.48
          this.emit(bx + rand(0.6), by, bz + rand(0.6), rand(0.5), 1.2 + Math.random() * 0.8, rand(0.5), 3 + Math.random() * 2, 0.6, 2.4 + k * 2.2, [grey, grey, grey * 0.98], 0.85, false)
          if (k > 0.6 && Math.random() < k - 0.55) this.emit(bx + rand(0.3), by - 0.1, bz + rand(0.3), rand(0.3), 1.5, rand(0.3), 0.5, 0.4, 0.8, [1, 0.5, 0.15], 0.9, true)
        }
      } else {
        if (!this.blasted) {
          this.blasted = true
          // the blast: a fireball, flames thrown out, a ball of black smoke
          const cx = state.x
          const cz = state.z
          const cy = (state.y || 0) + 0.9
          for (let i = 0; i < 60; i += 1) {
            const a = Math.random() * Math.PI * 2
            const sp = 3 + Math.random() * 7
            this.emit(cx, cy, cz, Math.cos(a) * sp, 2 + Math.random() * 6, Math.sin(a) * sp, 0.7 + Math.random() * 0.7, 2.5, 6 + Math.random() * 4, [1, 0.5 + Math.random() * 0.3, 0.12], 1, true)
          }
          for (let i = 0; i < 40; i += 1) {
            const a = Math.random() * Math.PI * 2
            const sp = 1 + Math.random() * 3
            this.emit(cx, cy + 0.5, cz, Math.cos(a) * sp, 2 + Math.random() * 3, Math.sin(a) * sp, 3.5 + Math.random() * 2, 3, 9, [0.1, 0.09, 0.08], 0.95, false)
          }
          this.flashT = 0
        }
        // the burning shell: flames and a column of black smoke
        this.acc = (this.acc || 0) + 40 * dt
        while (this.acc >= 1) {
          this.acc -= 1
          if (Math.random() < 0.6) this.emit(state.x + rand(1.8), (state.y || 0) + 0.7, state.z + rand(1.8), rand(0.4), 1.8 + Math.random() * 1.4, rand(0.4), 0.7 + Math.random() * 0.5, 1.4, 2.6, [1, 0.42 + Math.random() * 0.3, 0.08], 1, true)
          else this.emit(state.x + rand(1), (state.y || 0) + 1.6, state.z + rand(1), rand(0.6), 1.8 + Math.random(), rand(0.6), 4.5 + Math.random() * 2, 1.5, 6.5, [0.1, 0.09, 0.08], 0.85, false)
        }
      }
      this.flashT = (this.flashT ?? 9) + dt
      this.flash.position.set(state.x, (state.y || 0) + 1.5, -state.z)
      this.flash.intensity = before ? 0 : 60 * Math.max(0, 1 - this.flashT / 0.6) + 6 + Math.random() * 3
    } else this.flash.intensity = 0
    // move, grow, fade
    let n = 0
    let m = 0
    const fp = this.fireGeo.attributes.position.array
    const fs = this.fireGeo.attributes.aSize.array
    const fc = this.fireGeo.attributes.aColor.array
    this.parts = this.parts.filter((p) => (p.age += dt) < p.life)
    this.parts.forEach((p) => {
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.z += p.vz * dt
      const drag = p.fire ? 2.5 : 0.6
      p.vx -= p.vx * drag * dt
      p.vz -= p.vz * drag * dt
      p.vy += (p.fire ? 0.5 : 0.4) * dt
      const k = p.age / p.life
      const size = p.s0 + (p.s1 - p.s0) * Math.sqrt(k)
      const a = p.a * (1 - k) * Math.min(1, p.age * 8)
      if (p.fire) {
        fp[m * 3] = p.x; fp[m * 3 + 1] = p.y; fp[m * 3 + 2] = -p.z
        fs[m] = size
        fc[m * 4] = p.rgb[0]; fc[m * 4 + 1] = p.rgb[1] * (1 - k * 0.5); fc[m * 4 + 2] = p.rgb[2]; fc[m * 4 + 3] = a
        m += 1
      } else {
        this.pos[n * 3] = p.x; this.pos[n * 3 + 1] = p.y; this.pos[n * 3 + 2] = -p.z
        this.size[n] = size
        this.col[n * 4] = p.rgb[0]; this.col[n * 4 + 1] = p.rgb[1]; this.col[n * 4 + 2] = p.rgb[2]; this.col[n * 4 + 3] = a
        n += 1
      }
    })
    const g = this.smoke.geometry
    g.setDrawRange(0, n)
    g.attributes.position.needsUpdate = true
    g.attributes.aSize.needsUpdate = true
    g.attributes.aColor.needsUpdate = true
    this.fireGeo.setDrawRange(0, m)
    this.fireGeo.attributes.position.needsUpdate = true
    this.fireGeo.attributes.aSize.needsUpdate = true
    this.fireGeo.attributes.aColor.needsUpdate = true
    this.smoke.visible = n > 0
    this.fire.visible = m > 0
  }

  dispose() {
    ;[this.smoke, this.fire].forEach((p) => { p.parent?.remove(p); p.geometry.dispose(); p.material.dispose() })
    this.flash.parent?.remove(this.flash)
    this.puff.dispose()
  }
}
