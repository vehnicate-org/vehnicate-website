// The traffic in WebGL: every vehicle the traffic simulation runs (and the story's own cast),
// built from the game's own vehicle models (VEHICLE_MODELS in HomeDrivingRender: the tapered
// blocks for each real Indian car, auto, bike, bus and lorry), driven by the simulation's state:
//   - position, heading and yaw slides; body pitch and roll over the road (the wheels stay on
//     the ground, so the body moves on its suspension); bikes lean into turns
//   - wheels that roll with the distance covered and front wheels that turn with v.steer
//   - head and tail lamps (brake lights, flashing headlights, lit at night) with their glow
//   - drivers, passengers and riders in their seats, in their own clothes
//   - number plates ("PLAYER" on yours, "NPC" on the rest), MTC route boards and bus sides,
//     "HORN OK PLEASE" on lorries
// Everything is instanced: a handful of draw calls whatever the traffic.
//
// Vehicle space: f forward, r right, y up (metres). Three: local x = r, y = y, z = -f.

import * as THREE from 'three'
import { TEXT_LAYER } from './Composite'
import { VEHICLE_MODELS, RIDER_JOINTS, RIDER_DOWN } from '../core/HomeDrivingRender'
import { VEHICLE_DRAWN } from '../core/HomeDrivingTraffic'
import { TextAtlas, glowTexture } from './textures3d'
import { addSkyReflection } from './skyReflect'
import { MtcBuses } from './mtcBus'

const lin = (rgb, k = 1) => new THREE.Color().setRGB(
  Math.min(1, (rgb[0] / 255) * k), Math.min(1, (rgb[1] / 255) * k), Math.min(1, (rgb[2] / 255) * k), THREE.SRGBColorSpace,
)
const mixRgb = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

const FIXED = {
  glass: [50, 66, 78], trim: [42, 44, 46], tyre: [22, 22, 24], seat: [34, 32, 32], cladding: [34, 34, 36],
  hardtop: [26, 26, 28], chrome: [206, 208, 212], engine: [72, 74, 78], grille: [30, 32, 34],
}
const ACCENT = new Set(['canopy', 'cargo'])
const DYNAMIC_DECAL = new Set(['lamp', 'tail', 'plate', 'board'])
// faces of a block: bottom rear-left, front-left, front-right, rear-right; then the top four
const FACES = [['front', [1, 2, 6, 5]], ['back', [3, 0, 4, 7]], ['left', [0, 1, 5, 4]], ['right', [2, 3, 7, 6]], ['top', [4, 5, 6, 7]], ['bottom', [0, 3, 2, 1]]]
const SEATS = {
  car: { driver: [-0.22, 0.38, 1.2], mate: [-0.22, -0.38, 1.18], back: [-1.05, 0, 1.17] },
  truck: { driver: [2.95, 0.5, 2.18], mate: [2.95, -0.45, 2.15] },
  bus: { driver: [4.6, 0.72, 2.08] },
}
const SHOE = [36, 30, 28]
const MAX_GLOWS = 600

/* ------------------------------------------------------------------ model geometry */

class Builder {
  constructor() { this.pos = []; this.nor = []; this.col = [] }
  get empty() { return this.pos.length === 0 }
  // a flat polygon of [x, y, z] (three local space) facing n
  face(P, n, color) {
    for (let i = 1; i + 1 < P.length; i += 1) {
      ;[P[0], P[i], P[i + 1]].forEach((p) => {
        this.pos.push(p[0], p[1], p[2]); this.nor.push(n[0], n[1], n[2]); this.col.push(color.r, color.g, color.b)
      })
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.computeBoundingSphere()
    return g
  }
}

const local = (f, r, y) => [r, y, -f]

// one tapered block (see `part` in HomeDrivingRender), each face turned to face outward
function addPart(b, p, color) {
  const [tb, tf, ts] = p.t
  const V = [
    [p.f0, p.c - p.w0, p.y0], [p.f1, p.c - p.w1, p.y0], [p.f1, p.c + p.w1, p.y0], [p.f0, p.c + p.w0, p.y0],
    [p.f0 + tb, p.c - p.w0 + ts, p.y1], [p.f1 - tf, p.c - p.w1 + ts, p.y1], [p.f1 - tf, p.c + p.w1 - ts, p.y1], [p.f0 + tb, p.c + p.w0 - ts, p.y1],
  ].map(([f, r, y]) => local(f, r, y))
  const cen = [0, 0, 0]
  V.forEach((v) => { cen[0] += v[0] / 8; cen[1] += v[1] / 8; cen[2] += v[2] / 8 })
  FACES.forEach(([name, idx]) => {
    if (p.skip && p.skip.includes(name)) return
    let P = idx.map((i) => V[i])
    // Newell normal, then make it point away from the block's centre (and wind to match)
    let nx = 0; let ny = 0; let nz = 0; const m = [0, 0, 0]
    for (let i = 0; i < 4; i += 1) {
      const a = P[i]; const c = P[(i + 1) % 4]
      nx += (a[1] - c[1]) * (a[2] + c[2]); ny += (a[2] - c[2]) * (a[0] + c[0]); nz += (a[0] - c[0]) * (a[1] + c[1])
      m[0] += a[0] / 4; m[1] += a[1] / 4; m[2] += a[2] / 4
    }
    const l = Math.hypot(nx, ny, nz)
    if (l < 1e-6) return
    nx /= l; ny /= l; nz /= l
    if (nx * (m[0] - cen[0]) + ny * (m[1] - cen[1]) + nz * (m[2] - cen[2]) < 0) { nx = -nx; ny = -ny; nz = -nz; P = P.slice().reverse() }
    // three wants counter-clockwise seen from the front; Newell's sign above is for that order
    b.face(P, [nx, ny, nz], color)
  })
}

function buildTemplate(model) {
  const b = { paint: new Builder(), accent: new Builder(), fixed: new Builder(), glass: new Builder() }
  const white = new THREE.Color(1, 1, 1)
  model.parts.forEach((p) => {
    if (p.key === 'tyre' && p.layer === -1) return // wheels are their own (spinning) meshes
    if (p.key === 'driver') return // a seated person instead
    if (p.key === 'body') addPart(b.paint, p, white)
    else if (ACCENT.has(p.key)) addPart(b.accent, p, white)
    else if (p.key === 'glass') addPart(b.glass, p, white)
    else addPart(b.fixed, p, lin(FIXED[p.key] || [120, 120, 120]))
  })
  const decals = []
  model.decals.forEach(([end, f, c, hw, y0, y1, key]) => {
    if (DYNAMIC_DECAL.has(key)) { decals.push({ end, f, c, hw, y0, y1, key }); return }
    // grilles and chrome bars: baked into the body, a hair proud of the face
    const z = -(f + end * 0.008)
    const P = [[c - hw, y0, z], [c + hw, y0, z], [c + hw, y1, z], [c - hw, y1, z]]
    b.fixed.face(end > 0 ? P.slice().reverse() : P, [0, 0, -end], lin(FIXED[key] || [200, 200, 200]))
  })
  ;(model.sides || []).forEach(([f0, f1, y0, y1, key]) => decals.push({ side: true, f0, f1, y0, y1, key }))
  const seat = model.parts.find((p) => p.key === 'seat')
  return {
    model,
    geo: Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.empty ? null : v.geometry()])),
    decals,
    seat,
  }
}

// a wheel: tyre with tread blocks and a two-tone hub, so you can see it turn (axis along x)
function wheelGeometry() {
  const b = new Builder()
  const n = 18
  const tyre = lin([24, 24, 26])
  const tread = lin([40, 40, 42])
  const hubA = lin([170, 172, 176])
  const hubB = lin([90, 92, 96])
  for (let i = 0; i < n; i += 1) {
    const a0 = (i / n) * Math.PI * 2
    const a1 = ((i + 1) / n) * Math.PI * 2
    const p = (a, r, x) => [x, Math.sin(a) * r, Math.cos(a) * r]
    const am = (a0 + a1) / 2
    b.face([p(a0, 1, -0.5), p(a0, 1, 0.5), p(a1, 1, 0.5), p(a1, 1, -0.5)], [0, Math.sin(am), Math.cos(am)], i % 2 ? tyre : tread)
    ;[-1, 1].forEach((s) => {
      // sidewall ring and hub disc on each side
      const ring = [p(a0, 1, s * 0.5), p(a1, 1, s * 0.5), p(a1, 0.6, s * 0.5), p(a0, 0.6, s * 0.5)]
      b.face(s > 0 ? ring.reverse() : ring, [s, 0, 0], tyre)
      const hub = [p(a0, 0.6, s * 0.52), p(a1, 0.6, s * 0.52), [s * 0.52, 0, 0]]
      b.face(s > 0 ? hub.reverse() : hub, [s, 0, 0], Math.floor(i / 2) % 2 ? hubA : hubB)
    })
  }
  return b.geometry()
}

/* ------------------------------------------------------------------ instanced pools */

// An InstancedMesh that grows as needed; filled from scratch every frame.
export class Pool {
  constructor(scene, geometry, material, { color = false, order = 10, extra = null, cast = false, layer = 0 } = {}) {
    this.layer = layer
    this.scene = scene
    this.cast = cast
    this.geometry = geometry
    this.material = material
    this.color = color
    this.order = order
    this.extra = extra // [name, size] of a per-instance attribute
    this.cap = 0
    this.mesh = null
    this.n = 0
    this.grow(32)
  }

  grow(cap) {
    const old = this.mesh
    this.cap = cap
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, cap)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = this.order
    if (this.layer) this.mesh.layers.set(this.layer)
    this.mesh.castShadow = this.cast
    this.mesh.receiveShadow = true
    if (this.color) this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage)
    if (this.extra) {
      const [name, size] = this.extra
      this.extraAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size).setUsage(THREE.DynamicDrawUsage)
      this.geometry.setAttribute(name, this.extraAttr)
    }
    if (old) {
      this.mesh.instanceMatrix.array.set(old.instanceMatrix.array)
      if (this.color) this.mesh.instanceColor.array.set(old.instanceColor.array)
      this.scene.remove(old)
      old.dispose()
    }
    this.scene.add(this.mesh)
  }

  begin() { this.n = 0 }

  add(matrix, color = null, extra = null) {
    if (this.n >= this.cap) {
      const keep = this.extraAttr ? this.extraAttr.array.slice() : null
      this.grow(this.cap * 2)
      if (keep) this.extraAttr.array.set(keep)
    }
    this.mesh.setMatrixAt(this.n, matrix)
    if (color) this.mesh.setColorAt(this.n, color)
    if (extra) this.extraAttr.array.set(extra, this.n * this.extra[1])
    this.n += 1
  }

  end() {
    this.mesh.count = this.n
    this.mesh.visible = this.n > 0
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.color && this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
    if (this.extraAttr) this.extraAttr.needsUpdate = true
  }

  dispose() {
    this.scene.remove(this.mesh)
    this.mesh.dispose()
  }
}

/* ------------------------------------------------------------------ the layer */

export class Vehicles3D {
  constructor(scene) {
    this.scene = scene
    this.text = new TextAtlas()
    const std = (opts) => new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0, ...opts })
    this.mats = {
      // car paint: a little gloss
      paint: addSkyReflection(std({ vertexColors: true, roughness: 0.3, metalness: 0.15 })),
      accent: std({ vertexColors: true, roughness: 0.7 }),
      fixed: std({ vertexColors: true, roughness: 0.7 }),
      glass: addSkyReflection(std({ color: lin([50, 66, 78]), roughness: 0.06, metalness: 0.3, transparent: true, opacity: 0.62, depthWrite: false })),
      wheel: std({ vertexColors: true, roughness: 0.85 }),
      person: std({ roughness: 0.85 }),
      decal: std({ roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
      lamp: new THREE.MeshBasicMaterial({ polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      text: this.textMaterial(),
      shadow: new THREE.MeshBasicMaterial({ color: 0x0a0c0e, transparent: true, opacity: 0.38, depthWrite: false, map: glowTexture() }),
    }
    this.templates = new Map()
    this.pools = new Map() // model name -> { paint, accent, fixed, glass }
    const quad = new THREE.PlaneGeometry(1, 1) // faces +z
    const box = new THREE.BoxGeometry(1, 1, 1)
    box.translate(0, 0.5, 0) // limbs grow up from their start point
    const sphere = new THREE.SphereGeometry(1, 12, 8)
    const flat = new THREE.PlaneGeometry(1, 1)
    flat.rotateX(-Math.PI / 2)
    this.shared = { quad, box, sphere, flat, textQuad: new THREE.PlaneGeometry(1, 1), wheel: wheelGeometry() }
    this.wheels = new Pool(scene, this.shared.wheel, this.mats.wheel, { cast: true })
    this.limbs = new Pool(scene, box, this.mats.person, { color: true, cast: true })
    this.heads = new Pool(scene, sphere, this.mats.person, { color: true, cast: true })
    this.decals = new Pool(scene, quad, this.mats.decal, { color: true })
    this.lamps = new Pool(scene, quad, this.mats.lamp, { color: true })
    this.texts = new Pool(scene, this.shared.textQuad, this.mats.text, { order: 12, extra: ['uvRect', 4], layer: TEXT_LAYER })
    this.shadows = new Pool(scene, flat, this.mats.shadow, { order: 40 })
    this.mtc = new MtcBuses(scene, Pool, quad) // MTC liveries and LED destination boards
    this.lastT = 0
    // lamp glow: additive sprites
    const g = new THREE.BufferGeometry()
    this.glowPos = new Float32Array(MAX_GLOWS * 3)
    this.glowCol = new Float32Array(MAX_GLOWS * 3)
    g.setAttribute('position', new THREE.BufferAttribute(this.glowPos, 3).setUsage(THREE.DynamicDrawUsage))
    g.setAttribute('color', new THREE.BufferAttribute(this.glowCol, 3).setUsage(THREE.DynamicDrawUsage))
    this.glow = new THREE.Points(g, new THREE.PointsMaterial({
      map: this.mats.shadow.map, size: 1.3, sizeAttenuation: true, vertexColors: true,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }))
    this.glow.frustumCulled = false
    this.glow.renderOrder = 55
    scene.add(this.glow)
    this.sunShadows = false // set by GroundLayer when shadow maps are on
    this.state = new WeakMap() // per vehicle: distance rolled (wheel turn)
    this.m = new THREE.Matrix4()
    this.body = new THREE.Matrix4()
    this.flat = new THREE.Matrix4()
    this.tmp = new THREE.Matrix4()
    this.q = new THREE.Quaternion()
    this.e = new THREE.Euler()
    this.v3 = new THREE.Vector3()
    this.s3 = new THREE.Vector3()
    this.c = new THREE.Color()
  }

  // text quads read their rectangle of the text atlas from a per-instance attribute
  textMaterial() {
    // offset forward so the pixel look's coarse depth never hides parts of a plate
    const m = new THREE.MeshStandardMaterial({ map: null, transparent: true, alphaTest: 0.35, roughness: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -4 })
    m.map = this.text.texture
    m.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 uvRect;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = uvRect.xy + uv * uvRect.zw;')
    }
    return m
  }

  template(name) {
    let t = this.templates.get(name)
    if (!t) {
      t = buildTemplate(VEHICLE_MODELS[name])
      this.templates.set(name, t)
      const pools = {}
      ;['paint', 'accent', 'fixed', 'glass'].forEach((k) => {
        if (t.geo[k]) pools[k] = new Pool(this.scene, t.geo[k], this.mats[k], { color: k === 'paint' || k === 'accent', order: k === 'glass' ? 30 : 10, cast: k !== 'glass' })
      })
      this.pools.set(name, pools)
    }
    return t
  }

  // local transform within the vehicle (vehicle space numbers) -> world, into this.m
  place(base, f, r, y, rotY = 0, sx = 1, sy = 1, sz = 1) {
    this.q.setFromAxisAngle(this.v3.set(0, 1, 0), rotY)
    this.tmp.compose(this.v3.set(r, y, -f), this.q, this.s3.set(sx, sy, sz))
    this.m.multiplyMatrices(base, this.tmp)
    return this.m
  }

  // a limb (box) from p to q (vehicle space [f, r, y]), w wide and d deep
  limb(base, p, q, w, d, rgb) {
    const a = this.v3.set(p[1], p[2], -p[0])
    const bx = q[1] - p[1]; const by = q[2] - p[2]; const bz = -(q[0] - p[0])
    const len = Math.hypot(bx, by, bz) || 0.01
    this.q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(bx / len, by / len, bz / len))
    this.tmp.compose(a.clone(), this.q, this.s3.set(w, len, d))
    this.m.multiplyMatrices(base, this.tmp)
    this.limbs.add(this.m, lin(rgb))
  }

  head(base, f, r, y, rad, rgb) {
    this.tmp.compose(this.v3.set(r, y, -f), this.q.identity(), this.s3.set(rad, rad * 1.1, rad))
    this.m.multiplyMatrices(base, this.tmp)
    this.heads.add(this.m, lin(rgb))
  }

  // someone sitting with their head at (f, r, headY)
  seated(base, f, r, headY, shirt, skin) {
    const hip = headY - 0.68
    this.limb(base, [f - 0.04, r, hip], [f - 0.02, r, headY - 0.16], 0.4, 0.24, shirt)
    this.head(base, f, r, headY, 0.11, skin)
  }

  rider(base, v) {
    const J = RIDER_JOINTS
    const down = v.footDown || 0
    const at = (key, sign) => {
      let [f, r, y] = J[key]
      if (down > 0.01 && sign < 0 && RIDER_DOWN[key]) {
        const d = RIDER_DOWN[key]
        const k = down * down * (3 - 2 * down)
        f += (d[0] - f) * k; r += (d[1] - r) * k; y += (d[2] - y) * k
      }
      return [f, r * sign, y]
    }
    ;[-1, 1].forEach((s) => {
      this.limb(base, at('hip', s), at('knee', s), 0.15, 0.15, v.pants)
      this.limb(base, at('knee', s), at('foot', s), 0.12, 0.12, v.pants)
      this.head(base, ...at('foot', s), 0.06, SHOE)
      this.limb(base, at('shoulder', s), at('elbow', s), 0.11, 0.11, v.shirt)
      this.limb(base, at('elbow', s), at('hand', s), 0.085, 0.085, v.skin)
    })
    this.limb(base, [J.hip[0], 0, J.hip[2]], [J.neck[0], 0, J.neck[2] - 0.04], 0.36, 0.22, v.shirt)
    this.limb(base, [J.neck[0], 0, J.neck[2] - 0.06], [J.neck[0], 0, J.neck[2] + 0.04], 0.09, 0.09, v.skin)
    const helmet = v.color[0] > 180 && v.color[1] > 180 ? [190, 30, 30] : [236, 236, 232]
    this.head(base, J.head[0], 0, J.head[2], 0.15, helmet)
    this.head(base, J.head[0] + 0.1, 0, J.head[2] - 0.01, 0.085, [24, 28, 34]) // the visor
  }

  // text fitted inside a w x h rectangle centred at (f, r, y), facing rotY
  textAt(base, label, rgb, f, r, y, rotY, w, h) {
    const e = this.text.get(label, rgb, 800)
    let tw = Math.min(w, h * e.aspect)
    let th = tw / e.aspect
    if (th > h) { th = h; tw = th * e.aspect }
    this.place(base, f, r, y, rotY, tw, th, 1)
    this.texts.add(this.m, null, [e.u0, e.v0, e.u1 - e.u0, e.v1 - e.v0])
  }

  update(traffic, cam, L) {
    const pools = [this.wheels, this.limbs, this.heads, this.decals, this.lamps, this.texts, this.shadows]
    pools.forEach((p) => p.begin())
    this.pools.forEach((set) => Object.values(set).forEach((p) => p.begin()))
    const now = performance.now() / 1000
    this.mtc.begin(this.lastT ? Math.min(0.1, now - this.lastT) : 0)
    this.lastT = now
    let glows = 0
    const night = L.night
    // lamps go over white at night so they bloom (post-processing); by day they stay as painted
    this.mats.lamp.color.setScalar(1 + 3 * night)
    // the soft blob under each vehicle: weaker when the sun casts a real shadow
    this.mats.shadow.opacity = this.sunShadows ? 0.38 - 0.18 * L.day : 0.38
    if (traffic && cam) {
      traffic.vehicles.forEach((v) => {
        if ((v.self || (v.parked && v.player)) && this.skipSelf) return // your garage model is drawn instead (PlayerCar3D)
        const dx = v.x - cam.x
        const dz = v.z - cam.z
        const dist = Math.hypot(dx, dz)
        if (dist > VEHICLE_DRAWN) return
        const name = VEHICLE_MODELS[v.model] ? v.model : VEHICLE_MODELS[v.kind] ? v.kind : 'car'
        const t = this.template(name)
        const model = t.model
        const set = this.pools.get(name)
        const heading = v.heading + (v.yaw || 0)
        const fx = -Math.sin(heading)
        const fz = Math.cos(heading)
        const y = v.y || 0
        // ground frame (yaw only) and body frame (with pitch, roll and a bike's lean)
        this.flat.compose(this.v3.set(v.x, y, -v.z), this.q.setFromAxisAngle(this.s3.set(0, 1, 0), heading), this.s3.set(1, 1, 1))
        this.e.set(Math.atan(v.pitch || 0), heading, Math.atan(v.roll || 0) - (v.kind === 'bike' ? Math.atan(v.lean || 0) : 0), 'YXZ')
        this.body.compose(this.v3.set(v.x, y, -v.z), this.q.setFromEuler(this.e), this.s3.set(1, 1, 1))
        const body = this.body
        const color = lin(v.color)
        if (set.paint) set.paint.add(body, color)
        if (set.accent) {
          const acc = model.mtc ? [196, 200, 204] : model.parts.some((p) => p.key === 'cargo') ? mixRgb([214, 150, 58], v.color, 0.3)
            : v.kind === 'auto' && v.color[1] > v.color[0] ? [236, 196, 40] : [30, 32, 30]
          set.accent.add(body, lin(acc))
        }
        if (set.fixed) set.fixed.add(body)
        if (set.glass) set.glass.add(body)

        // an MTC bus: its livery and LED boards
        if (model.mtc && v.mtc && dist < 220) {
          this.mtc.add(v, (f, r, yy, rot, sx, sy) => this.place(body, f, r, yy, rot, sx, sy, 1), night)
        }

        // contact shadow
        this.place(this.flat, 0, 0, 0.03, 0, v.type.wid * 1.5, 1, v.type.len * 1.25)
        this.shadows.add(this.m)

        // wheels: roll with the distance covered; the front ones steer
        let st = this.state.get(v)
        if (!st) { st = { x: v.x, z: v.z, s: 0 }; this.state.set(v, st) }
        const moved = (v.x - st.x) * fx + (v.z - st.z) * fz
        if (Math.abs(moved) < 20) st.s += moved
        st.x = v.x; st.z = v.z
        const wheelBase = v.kind === 'bike' ? body : this.flat
        model.wheels.forEach(([f, c, R, w]) => {
          const steer = f > 0.3 ? (v.steer || 0) : 0 // + turns left, as the heading does
          this.q.setFromEuler(this.e.set(-st.s / R, steer, 0, 'YXZ'))
          this.tmp.compose(this.v3.set(c, R, -f), this.q, this.s3.set(w * 2, R, R))
          this.m.multiplyMatrices(wheelBase, this.tmp)
          this.wheels.add(this.m)
        })

        // people aboard
        if (!v.empty && dist < 90) {
          if (model.rider) this.rider(body, v)
          else if (v.kind === 'auto') this.seated(body, 0.3, 0, 1.5, v.shirt, v.skin)
          const seats = SEATS[v.kind]
          if (seats) {
            this.seated(body, seats.driver[0], seats.driver[1], seats.driver[2], v.shirt, v.skin)
            const face = v.face || {}
            if (seats.mate && face.eyeGap > 0.36) this.seated(body, seats.mate[0], seats.mate[1], seats.mate[2], v.pants, v.pants[0] > 100 ? [140, 98, 70] : [120, 82, 58])
            if (seats.back && face.nose > 0.3) this.seated(body, seats.back[0], seats.back[1], seats.back[2], [200, 200, 196], [130, 90, 64])
          }
          if (!model.mtc) (v.passengers || []).forEach((ps, i) => this.seated(body, -4.4 + ps.seat * 8, i % 2 ? 0.66 : -0.66, 2.02, ps.shirt, ps.skin))
        }

        // lamps, plates, boards, stripes
        const flashing = v.flashT > 0 && Math.floor(v.flashT * 7) % 2 === 0
        const headOn = !v.empty && (night >= 0.25 || flashing)
        const W = v.type.wid / 2
        t.decals.forEach((d) => {
          if (d.side) {
            ;[-1, 1].forEach((s) => {
              this.place(body, (d.f0 + d.f1) / 2, s * (W + 0.02), (d.y0 + d.y1) / 2, s * Math.PI / 2, d.f1 - d.f0, d.y1 - d.y0, 1)
              this.decals.add(this.m, lin(mixRgb(v.color, [250, 250, 244], 0.7)))
            })
            return
          }
          const rot = d.end > 0 ? Math.PI : 0
          const f = d.f + d.end * 0.012
          const y0 = (d.y0 + d.y1) / 2
          const w = d.hw * 2
          const h = d.y1 - d.y0
          if (d.key === 'lamp') {
            this.place(body, f, d.c, y0, rot, w, h, 1)
            this.lamps.add(this.m, headOn ? lin([255, 244, 210], 1.15) : lin([236, 236, 222], 0.82))
          } else if (d.key === 'tail') {
            this.place(body, f, d.c, y0, rot, w, h, 1)
            const k = v.braking ? 1.2 : night >= 0.25 && !v.empty ? 1 : 0.75
            this.lamps.add(this.m, lin(v.braking ? [255, 60, 46] : [210, 34, 30], k))
          } else if (d.key === 'plate') {
            this.place(body, f, d.c, y0, rot, w, h, 1)
            this.decals.add(this.m, lin(v.plate === 'yellow' ? [240, 206, 40] : v.plate === 'green' ? [30, 130, 70] : [238, 238, 232]))
            // (an electric vehicle's green plate has yellow letters, as on commercial EVs)
            if (dist < 45) this.textAt(body, v.player ? 'PLAYER' : 'NPC', v.plate === 'green' ? [250, 214, 50] : [20, 20, 22], f + d.end * 0.004, d.c, y0, rot, w * 0.92, h * 0.86)
          } else if (d.key === 'board') {
            this.place(body, f, d.c, y0, rot, w, h, 1)
            this.decals.add(this.m, lin(v.operator === 'MTC' ? [16, 18, 20] : [22, 22, 24]))
            if (v.operator && dist < 90 && !model.mtc) {
              const label = v.operator === 'MTC' ? `${v.route || ''}  MTC` : v.operator
              this.textAt(body, label, v.operator === 'MTC' ? [255, 150, 40] : [250, 240, 200], f + d.end * 0.004, d.c, y0, rot, w * 0.95, h * 0.85)
            }
          }
        })
        if (v.kind === 'truck' && dist < 60) this.textAt(body, 'HORN OK PLEASE', [200, 30, 30], -3.835, 0, 1.73, 0, 2.2, 0.36)
        if (v.kind === 'bus' && v.operator && dist < 90 && !model.mtc) {
          ;[-1, 1].forEach((s) => {
            this.textAt(body, v.operator === 'MTC' ? 'Metropolitan Transport Corporation' : v.operator, v.operator === 'MTC' ? [250, 236, 200] : v.color.map((c) => c * 0.35),
              -0.1, s * (W + 0.035), 1.07, s * Math.PI / 2, 8.2, 0.5)
          })
        }

        // glow of the lamps at night (and brake lights or a flash by day)
        if (!v.empty && dist < 160 && glows < MAX_GLOWS - 4) {
          const Lh = v.type.len / 2
          model.lights.forEach((r) => {
            if (headOn) {
              this.v3.set(r, model.lightY, -(Lh + 0.08)).applyMatrix4(body)
              this.glowPos.set([this.v3.x, this.v3.y, this.v3.z], glows * 3)
              const k = flashing ? 1 : 0.8 * night
              this.glowCol.set([k, k * 0.95, k * 0.8], glows * 3)
              glows += 1
            }
            if (v.braking || night >= 0.25) {
              this.v3.set(r, model.lightY, Lh + 0.08).applyMatrix4(body)
              this.glowPos.set([this.v3.x, this.v3.y, this.v3.z], glows * 3)
              const k = v.braking ? 0.75 : 0.35 * night
              this.glowCol.set([k, k * 0.15, k * 0.1], glows * 3)
              glows += 1
            }
          })
        }
      })
    }
    pools.forEach((p) => p.end())
    this.pools.forEach((set) => Object.values(set).forEach((p) => p.end()))
    this.mtc.end()
    this.text.flush()
    const g = this.glow.geometry
    g.setDrawRange(0, glows)
    g.attributes.position.needsUpdate = true
    g.attributes.color.needsUpdate = true
    this.glow.visible = glows > 0
    this.mats.shadow.opacity = 0.38
  }

  dispose() {
    ;[this.wheels, this.limbs, this.heads, this.decals, this.lamps, this.texts, this.shadows].forEach((p) => p.dispose())
    this.mtc.dispose()
    this.pools.forEach((set) => Object.values(set).forEach((p) => p.dispose()))
    this.templates.forEach((t) => Object.values(t.geo).forEach((g) => g?.dispose()))
    Object.values(this.shared).forEach((g) => g.dispose())
    Object.values(this.mats).forEach((m) => { m.map?.dispose(); m.dispose() })
    this.scene.remove(this.glow)
    this.glow.geometry.dispose()
    this.glow.material.dispose()
  }
}
