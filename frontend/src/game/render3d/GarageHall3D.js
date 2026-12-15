// Your garage in 3D (core/garageHall.js): the hall with its two openings, the forecourt in front
// of it, and the vehicles parked inside, all standing in the street's own scene. Nothing fills an
// opening: with its shutter up you look straight through it, in from the road and out from inside.
//
// The parked vehicles are the small garage copies (assets/vehicles/garage), fetched nearest
// first, two at a time, once you are close; each is a block car until its model is in.
//
// The group's frame is hall space: x along the front, y up, z out towards the road.

import * as THREE from 'three'
import { BAYS, HALL, PARTS } from '../core/garageHall'
import { VEHICLES } from '../core/driveGarage'
import { TEXT_LAYER } from './Composite'
import { Boxes, lin } from './Doors3D'
import { addNightLight } from './nightLights'
import { disposeTree, loadVehicleModel } from './PlayerCar3D'
import { shutterTexture } from './textures3d'

const SEEN = 260 // metres: the hall is drawn this near
const CARS = 60 // ...and the vehicles in it

const WHITE = [232, 230, 224]
const DARK = [58, 60, 64]
const ORANGE = [226, 116, 30]
const YELLOW = [226, 200, 60]

// The colour a vehicle's block car is shown in, from its name.
function paintOf(v) {
  const l = v.label.toLowerCase()
  if (l.includes('blue')) return [40, 90, 180]
  if (l.includes('silver')) return [188, 190, 196]
  if (l.includes('black')) return [34, 36, 40]
  if (l.includes('green')) return [40, 130, 70]
  if (l.includes('maroon')) return [120, 34, 40]
  if (v.id.startsWith('auto')) return [240, 196, 30]
  return [176, 180, 184]
}

function blockCar(b) {
  const v = VEHICLES.find((o) => o.id === b.id)
  const c = new Boxes()
  const L = b.len / 2
  const { hw, hgt } = b
  const paint = paintOf(v)
  ;[-1, 1].forEach((s) => [-1, 1].forEach((f) => c.box(s * (hw - 0.12) - 0.12, s * (hw - 0.12) + 0.12, 0, 0.62, f * (L - 0.75) - 0.32, f * (L - 0.75) + 0.32, [26, 26, 28])))
  c.box(-hw, hw, 0.32, hgt * 0.56, -L, L, paint)
  // (nose to -z, as the models)
  c.box(-hw + 0.1, hw - 0.1, hgt * 0.56, hgt - 0.06, -L + b.len * 0.3, -L + b.len * 0.86, [60, 74, 90])
  c.box(-hw + 0.12, hw - 0.12, hgt - 0.06, hgt, -L + b.len * 0.3 + 0.1, -L + b.len * 0.86 - 0.1, paint)
  ;[-1, 1].forEach((s) => c.box(s * (hw - 0.35) - 0.2, s * (hw - 0.35) + 0.2, hgt * 0.42, hgt * 0.5, -L - 0.01, -L + 0.01, [250, 246, 220]))
  return c.geometry()
}

function sign(text, w, h, bg, fg = '#fffaf0') {
  const c = document.createElement('canvas')
  c.width = 512
  c.height = Math.round((512 * h) / w)
  const x = c.getContext('2d')
  x.fillStyle = bg
  x.fillRect(0, 0, c.width, c.height)
  x.fillStyle = fg
  let size = c.height * 0.72
  x.font = `700 ${size}px "Pixelify Sans", system-ui, sans-serif`
  const wide = x.measureText(text).width
  if (wide > c.width * 0.92) { size *= (c.width * 0.92) / wide; x.font = `700 ${size}px "Pixelify Sans", system-ui, sans-serif` }
  x.textAlign = 'center'
  x.textBaseline = 'middle'
  x.fillText(text, c.width / 2, c.height / 2 + size * 0.04)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t }))
  m.layers.set(TEXT_LAYER) // full resolution in the pixel-art look
  m.renderOrder = 11
  return m
}

// Flat quads, every one turned to face up whichever way round its corners ran.
function faceUp(geo) {
  const pos = geo.attributes.position
  const col = geo.attributes.color
  const normal = new Float32Array(pos.count * 3)
  const swap = (attr, i, j) => {
    const p = [attr.getX(i), attr.getY(i), attr.getZ(i)]
    attr.setXYZ(i, attr.getX(j), attr.getY(j), attr.getZ(j))
    attr.setXYZ(j, ...p)
  }
  for (let i = 0; i < pos.count; i += 1) normal[i * 3 + 1] = 1
  for (let i = 0; i < pos.count; i += 3) {
    const up = (pos.getZ(i + 1) - pos.getZ(i)) * (pos.getX(i + 2) - pos.getX(i)) - (pos.getX(i + 1) - pos.getX(i)) * (pos.getZ(i + 2) - pos.getZ(i))
    if (up < 0) { swap(pos, i + 1, i + 2); swap(col, i + 1, i + 2) }
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  return geo
}

export class GarageHall3D {
  constructor(scene) {
    this.scene = scene
    this.item = null
    this.group = null
    this.cars = new Map() // vehicle id -> { holder, block, model }
    this.loading = 0
    this.failed = new Set()
  }

  build(g) {
    const group = new THREE.Group()
    group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
      new THREE.Vector3(g.ux, 0, -g.uz), new THREE.Vector3(0, 1, 0), new THREE.Vector3(g.nx, 0, -g.nz),
    ))
    group.position.set(g.x, 0, -g.z)
    const { hw, d, h, wall, openH, open } = HALL

    // the ground of it: the forecourt, flush with the road, and the hall's floor. Painted on like
    // the road itself (no height at all, so there is no step to see or to climb)
    const forecourt = new Boxes()
    const hall = new Boxes()
    let ground = forecourt
    const flat = (u0, u1, z0, z1, rgb, k = 1) => ground.quad([u0, 0, z1], [u1, 0, z1], [u1, 0, z0], [u0, 0, z0], lin(rgb, k))
    flat(-hw, hw, 0, g.edge + 0.15, [164, 162, 156])
    // opening out on both sides where it meets the road
    ;[-1, 1].forEach((s) => ground.quad([s * hw, 0, 2], [s * hw, 0, g.edge + 0.15], [s * (hw + HALL.flare), 0, g.edge + 0.15], [s * (hw + HALL.flare), 0, 7], lin([164, 162, 156])))
    for (let u = -hw + 4.25; u < hw - 1; u += 4.25) flat(u - 0.03, u + 0.03, 0, g.edge, [124, 122, 116])
    for (let z = 3; z < g.edge - 1; z += 3) flat(-hw, hw, z - 0.03, z + 0.03, [124, 122, 116])
    ground = hall
    flat(-hw, hw, -d, 0, [152, 152, 150])
    // the way through: in at one opening, along the aisle, out at the other
    const a0 = -d + 5.4
    const a1 = -5.4
    const lane = [84, 88, 94]
    flat(-hw + wall, hw - wall, a0, a1, lane)
    ;[-1, 1].forEach((s) => flat(Math.min(s * open[0], s * open[1]), Math.max(s * open[0], s * open[1]), a1, 0, lane))
    BAYS.forEach((b) => {
      const [z0, z1] = b.out ? [-d + wall, a0] : [a1, -wall]
      ;[-1, 1].forEach((s) => flat(b.u + s * 1.515 - 0.05, b.u + s * 1.515 + 0.05, z0, z1, YELLOW))
    })
    // which way round: we drive on the left, so cars on this side pass the left-hand opening (seen
    // from the hall) first
    const arrow = (u, z, du, dz) => {
      const at = (f, s) => [u + du * f + dz * s, 0, z + dz * f - du * s]
      const c = lin([240, 238, 228])
      ground.quad(at(-1.1, -0.16), at(-1.1, 0.16), at(0.2, 0.16), at(0.2, -0.16), c)
      ground.quad(at(0.2, -0.6), at(0.2, 0.6), at(1.2, 0), at(1.2, 0), c)
    }
    const mid = (open[0] + open[1]) / 2
    arrow(-mid, -2.6, 0, -1)
    ;[-7, 0, 7].forEach((u) => arrow(u, (a0 + a1) / 2, 1, 0))
    arrow(mid, -2.6, 0, 1)
    ground = forecourt
    arrow(-mid, 4, 0, -1)
    arrow(mid, 4, 0, 1)
    const paint = { vertexColors: true, depthTest: false, depthWrite: false }
    this.mats = {
      ground: addNightLight(new THREE.MeshStandardMaterial({ ...paint, roughness: 0.9, metalness: 0 })),
      floor: new THREE.MeshBasicMaterial(paint), // (under the hall's own lights)
      out: addNightLight(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide })),
      inn: new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    }
    ;[[forecourt, this.mats.ground], [hall, this.mats.floor]].forEach(([b, material]) => {
      const m = new THREE.Mesh(faceUp(b.geometry()), material)
      m.renderOrder = 7.5 // after the road and its paint, before the shadows and headlights on it
      m.receiveShadow = material === this.mats.ground
      group.add(m)
    })

    // the building: what the street sees is lit by the day, what is inside by its own lights
    const out = new Boxes()
    const inn = new Boxes()
    const face = (b, a, bq, c, dq, rgb, k = 1) => b.quad(a, bq, c, dq, lin(rgb, k))
    PARTS.forEach(([u0, u1, y0, y1, z0, z1, what]) => {
      const rgb = what === 'roof' ? DARK : what === 'frame' ? DARK : what === 'sill' ? [206, 204, 198] : what === 'post' ? ORANGE : WHITE
      out.box(u0, u1, y0, y1, z0, z1, rgb)
      if (z1 <= -d + wall) out.quad([u0, y0, z0], [u0, y1, z0], [u1, y1, z0], [u1, y0, z0], lin(rgb, 0.8))
    })
    // a parapet for the name, and an orange band along the top of the front
    out.box(-6.4, 6.4, h + 0.3, h + 2.1, -0.1, 0.35, DARK)
    out.box(-hw - 0.31, hw + 0.31, h + 0.02, h + 0.22, 0.5, 0.53, ORANGE)
    const e = 0.02
    const inner = (u0, u1) => {
      // the walls' inside faces, a charcoal skirting and an orange band round them
      face(inn, [u0, 0, -d + wall + e], [u1, 0, -d + wall + e], [u1, h, -d + wall + e], [u0, h, -d + wall + e], WHITE, 0.96)
    }
    inner(-hw + wall, hw - wall)
    ;[-1, 1].forEach((s) => {
      const u = s * (hw - wall - e)
      face(inn, [u, 0, -d + wall], [u, 0, -wall], [u, h, -wall], [u, h, -d + wall], WHITE, 0.88)
      face(inn, [u - s * e, 0, -d + wall], [u - s * e, 0, -wall], [u - s * e, 0.5, -wall], [u - s * e, 0.5, -d + wall], DARK)
      face(inn, [u - s * e, 1.3, -d + wall], [u - s * e, 1.3, -wall], [u - s * e, 1.42, -wall], [u - s * e, 1.42, -d + wall], ORANGE)
    })
    face(inn, [-hw + wall, openH, -wall - e], [hw - wall, openH, -wall - e], [hw - wall, h, -wall - e], [-hw + wall, h, -wall - e], WHITE, 0.9)
    const zb = -d + wall + 2 * e
    face(inn, [-hw, 0, zb], [hw, 0, zb], [hw, 0.5, zb], [-hw, 0.5, zb], DARK)
    face(inn, [-hw, 1.3, zb], [hw, 1.3, zb], [hw, 1.42, zb], [-hw, 1.42, zb], ORANGE)
    // ceiling, beams and light panels
    face(inn, [-hw + wall, h - e, -d + wall], [hw - wall, h - e, -d + wall], [hw - wall, h - e, -wall], [-hw + wall, h - e, -wall], [92, 94, 98])
    for (let u = -hw + 4.25; u < hw - 1; u += 4.25) inn.box(u - 0.12, u + 0.12, h - 0.35, h - 0.02, -d + wall, -wall, [70, 72, 78])
    for (let u = -hw + 2.1; u < hw - 1; u += 4.25) [-3.4, -d / 2, -d + 3.4].forEach((z) => inn.box(u - 1, u + 1, h - 0.12, h - 0.06, z - 0.3, z + 0.3, [255, 253, 244], 1.2))
    // black-and-yellow edges up the sides of each opening
    ;[-1, 1].forEach((s) => open.forEach((o) => {
      const inward = o === open[0] ? 1 : -1
      for (let k = 0; k < 10; k += 1) out.box(s * o + (s * inward < 0 ? -0.06 : 0), s * o + (s * inward < 0 ? 0 : 0.06), (k * openH) / 10, ((k + 1) * openH) / 10, -wall - 0.01, 0.02, k % 2 ? [28, 28, 28] : [240, 192, 32])
    }))
    const og = out.geometry()
    og.computeVertexNormals()
    const shell = new THREE.Mesh(og, this.mats.out)
    shell.castShadow = true
    const inside = new THREE.Mesh(inn.geometry(), this.mats.inn)
    ;[shell, inside].forEach((m) => { m.renderOrder = 10; group.add(m) })

    // its name, and the way round
    const name = sign('GARAGE', 12, 1.5, '#3a3c40', '#ffb066')
    name.position.set(0, h + 1.2, 0.38)
    const way = (text, u, z, ry, bg) => {
      const m = sign(text, 2.2, 0.7, bg)
      m.position.set(u, (openH + h) / 2, z)
      m.rotation.y = ry
      group.add(m)
    }
    way('IN', -mid, 0.03, 0, '#1c8a4a')
    way('OUT', mid, 0.03, 0, '#c2541c')
    way('OUT', mid, -wall - 0.05, Math.PI, '#1c8a4a')
    group.add(name)

    // the shutters, each rolling into its drum over the opening
    this.shutters = g.shutters.map((s) => {
      const tex = shutterTexture()
      tex.wrapT = THREE.RepeatWrapping
      const m = new THREE.Mesh(new THREE.PlaneGeometry(s.half * 2, 1), new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide }))
      m.renderOrder = 10
      m.castShadow = true
      const drum = new THREE.Mesh(new THREE.BoxGeometry(s.half * 2, 0.4, 0.4), new THREE.MeshStandardMaterial({ color: lin([120, 124, 130]), roughness: 0.6 }))
      drum.position.set(s.u, openH + 0.25, -wall - 0.25)
      drum.renderOrder = 10
      group.add(m, drum)
      return m
    })

    // the vehicles in their bays, each with its name on a board over it
    BAYS.forEach((b) => {
      const holder = new THREE.Group()
      holder.position.set(b.u, 0, b.z)
      holder.rotation.y = b.out ? Math.PI : 0 // (nose to -z as built)
      const block = new THREE.Mesh(blockCar(b), this.mats.inn)
      block.renderOrder = 10
      holder.add(block)
      group.add(holder)
      this.cars.set(b.id, { b, holder, block, model: null, busy: false })
      const board = sign(b.label, 2.5, 0.36, '#2c2e32')
      board.position.set(b.u, 2.9, b.out ? zb + 0.03 : -wall - 0.06)
      if (!b.out) board.rotation.y = Math.PI
      group.add(board)
    })
    return group
  }

  drop() {
    if (!this.group) return
    this.scene.remove(this.group)
    disposeTree(this.group)
    this.group = null
    this.item = null
    this.cars.clear()
  }

  // fetches the next model, nearest to the camera first
  feed(u, z) {
    if (this.loading >= 2) return
    let next = null
    let best = Infinity
    this.cars.forEach((c) => {
      if (c.model || c.busy || this.failed.has(c.b.id) || !c.holder.visible) return
      const d = Math.hypot(c.b.u - u, c.b.z - z)
      if (d < best) { best = d; next = c }
    })
    if (!next) return
    const entry = VEHICLES.find((v) => v.id === next.b.id)
    if (!entry.lite) { this.failed.add(entry.id); return } // the standard car stays as built here
    next.busy = true
    this.loading += 1
    loadVehicleModel(entry, 'lite').then((model) => {
      if (this.cars.get(entry.id) !== next) { disposeTree(model); return } // (the garage has moved)
      model.traverse((o) => {
        if (!o.isMesh) return
        o.renderOrder = 10
        // the hall's lights on it: some of its own colour given back, so it doesn't go dark at night
        ;(Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
          if (!m?.emissive || m.userData.hall) return
          m.userData.hall = true
          m.emissive.copy(m.color)
          m.emissiveMap = m.map || null
          m.emissiveIntensity = this.glow ?? 0.3
          m.needsUpdate = true
        })
      })
      next.model = model
      next.holder.add(model)
      next.block.visible = false
    }).catch(() => this.failed.add(entry.id)).finally(() => { next.busy = false; this.loading -= 1 })
  }

  // L: the light (night 0..1)
  update(world, cam, L) {
    const g = world?.garageItem || null
    const far = !g || !cam || Math.hypot(g.x - cam.x, g.z - cam.z) > SEEN
    if (this.item && this.item !== g) this.drop()
    if (far) { if (this.group) this.group.visible = false; return }
    if (!this.group) {
      this.item = g
      this.group = this.build(g)
      this.scene.add(this.group)
    }
    this.group.visible = true
    const u = (cam.x - g.x) * g.ux + (cam.z - g.z) * g.uz
    const z = (cam.x - g.x) * g.nx + (cam.z - g.z) * g.nz
    // lit inside: a bit dim against the bright street by day, bright at night
    const night = L?.night || 0
    this.mats.inn.color.setScalar(0.8 + 0.2 * night)
    this.mats.floor.color.setScalar(0.8 + 0.1 * night)
    const glow = 0.25 + 0.3 * night
    const relight = Math.abs(glow - (this.glow ?? -1)) > 0.01
    this.glow = glow
    const near = Math.hypot(u, z + HALL.d / 2) < CARS
    this.cars.forEach((c, id) => {
      c.holder.visible = near && id !== g.current
      if (relight && c.model) c.model.traverse((o) => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m?.userData.hall) m.emissiveIntensity = glow }) })
    })
    if (near) this.feed(u, z)
    g.shutters.forEach((s, i) => {
      const m = this.shutters[i]
      const down = HALL.openH * (1 - s.open)
      m.visible = down > 0.05
      if (!m.visible) return
      m.scale.y = down
      m.position.set(s.u, HALL.openH - down / 2, -0.1)
      m.material.map.repeat.set(1, down / 2.4)
    })
  }

  dispose() { this.drop() }
}
