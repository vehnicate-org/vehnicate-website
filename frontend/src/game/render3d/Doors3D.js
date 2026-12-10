// The doors that open (core/driveDoors.js): for every one near the camera, the room you see
// through its opening and the shutter or door itself, moving with its state.
//   - shops: a rolling shutter that rolls up into its drum; behind it the shop - shelves of goods
//     (or tables, at an eatery), a counter, a tube light
//   - houses and your home: a hinged door that swings in; behind it a hallway - a picture on the
//     wall, a calendar, a shoe rack, a chair
//   - your garage: a wide shutter; behind it a concrete garage with a car in it
// Rooms are lit by their own light (unshaded colours, a little dimmer by day when seen from the
// sunny street, bright at night). The building's wall has the hole cut in it (StructureLayer).
//
// Door space: x along the wall (u), y up, z out of the wall; the room lies at z < 0.

import * as THREE from 'three'
import { buildingDoors, doorDepth as depthBehind, doorState } from '../core/driveDoors'
import { roomKind } from '../core/driveInterior'
import { shutterTexture } from './textures3d'

const REACH = 70 // metres: doors this near the camera are built
const lin = (rgb, k = 1) => new THREE.Color().setRGB(
  Math.min(1, (rgb[0] / 255) * k), Math.min(1, (rgb[1] / 255) * k), Math.min(1, (rgb[2] / 255) * k), THREE.SRGBColorSpace,
)
const WALLS = [[236, 226, 196], [214, 232, 222], [242, 222, 214], [226, 228, 236], [246, 238, 210], [210, 226, 240]]
const GOODS = [[214, 58, 48], [236, 186, 40], [52, 120, 196], [60, 160, 90], [240, 240, 236], [150, 60, 140], [236, 120, 40], [40, 44, 52], [200, 80, 120]]
const HOUSE_DOORS = [[60, 90, 120], [110, 70, 44], [150, 110, 70]]

function hash(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}
function rng(seed) {
  let s = seed >>> 0
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 }
}

// Coloured boxes in door space, merged into one geometry (vertex colours).
class Boxes {
  constructor() { this.pos = []; this.col = [] }
  quad(a, b, c, d, color) {
    ;[a, b, c, a, c, d].forEach((p) => { this.pos.push(p[0], p[1], p[2]); this.col.push(color.r, color.g, color.b) })
  }
  // an axis-aligned box [x0, x1] x [y0, y1] x [z0, z1], each side a touch darker or lighter
  box(x0, x1, y0, y1, z0, z1, rgb, k = 1) {
    const c = (s) => lin(rgb, k * s)
    this.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], c(1.05)) // top
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], c(0.95)) // front
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], c(0.82))
    this.quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], c(0.82))
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], c(0.7))
  }
  geometry() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.computeBoundingSphere()
    return g
  }
}

// The room behind an opening, in door space. (car: where a garage's car goes - its own Boxes,
// hidden while your real car is parked in there)
function buildRoom(door, car = null) {
  const b = new Boxes()
  const W = door.u1 - door.u0
  const kind = door.kind === 'shop' ? roomKind(door.unit.name) : door.kind
  const rnd = rng(hash(door.id))
  const wide = door.kind === 'shop' ? 0 : door.kind === 'garage' ? 0.6 : 0.7 // the room runs past the opening's sides
  const x0 = -W / 2 - wide
  const x1 = W / 2 + wide
  const y0 = door.y0
  const H = door.y1 - door.y0
  const y1 = door.y1 + (door.kind === 'shop' ? 0.3 : 0.5)
  const want = door.kind === 'garage' ? 6 : door.kind === 'shop' ? (door.unit.size ? 5 : 3.6) : 2.8
  const D = depthBehind(door, want)
  const z0 = -D
  const z1 = -0.03
  const wall = door.kind === 'garage' ? [176, 176, 170] : WALLS[Math.floor(rnd() * WALLS.length)]
  const floor = door.kind === 'garage' ? [132, 130, 124] : kind === 'home' || kind === 'house' ? [196, 168, 140] : [214, 210, 200]
  // the shell: floor, ceiling, back wall, side walls
  b.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], lin(floor, 0.9))
  b.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], lin(wall, 0.72))
  b.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], lin(wall, 0.95))
  b.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], lin(wall, 0.82))
  b.quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], lin(wall, 0.86))
  // floor tiles: a light checker
  const t = kind === 'home' || kind === 'house' ? 0.45 : 0.6
  for (let x = x0; x < x1 - 1e-3; x += t) {
    for (let z = z0; z < z1 - 1e-3; z += t) {
      if ((Math.round((x - x0) / t) + Math.round((z - z0) / t)) % 2) continue
      b.quad([x, y0 + 0.004, z], [Math.min(x1, x + t), y0 + 0.004, z], [Math.min(x1, x + t), y0 + 0.004, Math.min(z1, z + t)], [x, y0 + 0.004, Math.min(z1, z + t)], lin(floor, door.kind === 'garage' ? 0.86 : 0.8))
    }
  }
  // skirting and the tube light
  b.box(x0, x1, y0, y0 + 0.12, z0, z0 + 0.03, wall, 0.6)
  const lightZ = Math.max(z0 + 0.3, -D / 2)
  b.box(-0.6, 0.6, y1 - 0.06, y1 - 0.01, lightZ - 0.04, lightZ + 0.04, [255, 255, 250], 1.3)

  if (kind === 'restaurant') {
    // tables and stools, a menu board, a cash counter
    const n = Math.max(1, Math.floor(W / 1.6))
    for (let i = 0; i < n; i += 1) {
      const cx = x0 + (i + 0.5) * ((x1 - x0) / n)
      const cz = z0 + Math.min(D - 0.8, 1.2 + (i % 2) * 0.4)
      b.box(cx - 0.45, cx + 0.45, y0 + 0.72, y0 + 0.76, cz - 0.35, cz + 0.35, [220, 220, 214])
      b.box(cx - 0.05, cx + 0.05, y0, y0 + 0.72, cz - 0.05, cz + 0.05, [90, 90, 96])
      ;[-0.6, 0.6].forEach((s) => b.box(cx - 0.18, cx + 0.18, y0, y0 + 0.45, cz + s - 0.15, cz + s + 0.15, [200, 60, 50]))
    }
    b.box(-Math.min(1.2, W / 2 - 0.2), Math.min(1.2, W / 2 - 0.2), y0 + 1.35, y0 + 2.0, z0 + 0.005, z0 + 0.02, [34, 52, 40])
    b.box(x0 + 0.1, x0 + 1.1, y0, y0 + 1.0, z1 - 1.3, z1 - 0.7, [160, 110, 70])
  } else if (kind === 'shop') {
    // shelves of goods along the back wall and down one side, a counter near the front
    const shelf = [120, 92, 64]
    const rows = [0.35, 0.85, 1.35, 1.85].filter((y) => y < H - 0.1)
    const backZ0 = z0 + 0.02
    const backZ1 = z0 + 0.42
    b.box(x0 + 0.05, x1 - 0.05, y0, y0 + 0.08, backZ0, backZ1, shelf)
    rows.forEach((ry) => {
      b.box(x0 + 0.05, x1 - 0.05, y0 + ry - 0.03, y0 + ry, backZ0, backZ1, shelf)
      for (let x = x0 + 0.12; x < x1 - 0.2; x += 0.16 + rnd() * 0.1) {
        const w = 0.08 + rnd() * 0.08
        const h = 0.14 + rnd() * 0.26
        b.box(x, x + w, y0 + ry, y0 + ry + h, backZ0 + 0.05, backZ1 - 0.05, GOODS[Math.floor(rnd() * GOODS.length)], 0.95)
      }
    })
    if (D > 2.2) {
      const sx = x1 - 0.42
      rows.forEach((ry) => {
        b.box(sx, x1 - 0.02, y0 + ry - 0.03, y0 + ry, z0 + 0.45, z1 - 0.9, shelf)
        for (let z = z0 + 0.5; z < z1 - 1; z += 0.18 + rnd() * 0.08) {
          b.box(sx + 0.05, x1 - 0.07, y0 + ry, y0 + ry + 0.12 + rnd() * 0.22, z, z + 0.1 + rnd() * 0.05, GOODS[Math.floor(rnd() * GOODS.length)], 0.9)
        }
      })
    }
    const cw = Math.min(1.4, W * 0.45)
    b.box(x0 + 0.05, x0 + 0.05 + cw, y0, y0 + 0.95, z1 - 1.05, z1 - 0.55, [150, 112, 74])
    b.box(x0 + 0.05, x0 + 0.05 + cw, y0 + 0.95, y0 + 0.99, z1 - 1.07, z1 - 0.53, [200, 220, 226])
    // sweet jars / a weighing scale on the counter
    for (let i = 0; i < 3; i += 1) b.box(x0 + 0.15 + i * 0.32, x0 + 0.35 + i * 0.32, y0 + 0.99, y0 + 1.25, z1 - 0.95, z1 - 0.7, GOODS[(i * 3 + 1) % GOODS.length], 1.05)
  } else if (kind === 'garage') {
    // a car parked inside, a tool board, a few cans
    const cl = Math.min(4.2, D - 1)
    const cz = z0 + 0.5 + cl / 2
    const cw = Math.min(1.75, W - 0.4) / 2
    const paint = GOODS[Math.floor(rnd() * 4)]
    const c = car || b
    c.box(-cw, cw, y0 + 0.3, y0 + 0.95, cz - cl / 2, cz + cl / 2, paint)
    c.box(-cw + 0.12, cw - 0.12, y0 + 0.95, y0 + 1.45, cz - cl / 2 + 0.9, cz + cl / 2 - 1.1, [60, 76, 90])
    ;[-1, 1].forEach((s) => [-1, 1].forEach((f) => c.box(s * cw - 0.12, s * cw + 0.12, y0, y0 + 0.6, cz + f * (cl / 2 - 0.75) - 0.3, cz + f * (cl / 2 - 0.75) + 0.3, [24, 24, 26])))
    b.box(x0 + 0.01, x0 + 0.04, y0 + 1.0, y0 + 2.0, z0 + 0.6, z0 + 2.2, [150, 120, 80])
    for (let i = 0; i < 3; i += 1) b.box(x1 - 0.45, x1 - 0.15, y0, y0 + 0.35, z0 + 0.4 + i * 0.4, z0 + 0.7 + i * 0.4, [200, 40 + i * 50, 30])
  } else {
    // a hallway: a framed picture and a calendar on the back wall, a shoe rack, a chair, a mat
    b.box(-0.45, 0.45, y0 + 1.25, y0 + 1.85, z0 + 0.005, z0 + 0.03, [90, 60, 40])
    b.box(-0.38, 0.38, y0 + 1.31, y0 + 1.79, z0 + 0.03, z0 + 0.04, [120 + rnd() * 80, 150, 110 + rnd() * 80])
    b.box(0.7, 1.05, y0 + 1.3, y0 + 1.75, z0 + 0.005, z0 + 0.02, [236, 236, 228])
    b.box(0.7, 1.05, y0 + 1.62, y0 + 1.75, z0 + 0.02, z0 + 0.025, [200, 40, 40])
    b.box(x0 + 0.05, x0 + 0.45, y0, y0 + 0.55, z1 - 1.4, z1 - 0.35, [130, 92, 60])
    for (let i = 0; i < 4; i += 1) b.box(x0 + 0.1, x0 + 0.4, y0 + 0.55, y0 + 0.62, z1 - 1.35 + i * 0.26, z1 - 1.15 + i * 0.26, GOODS[(i * 2 + 3) % GOODS.length], 0.8)
    if (D > 1.8) {
      const cx = x1 - 0.5
      const cz = z0 + 0.7
      b.box(cx - 0.22, cx + 0.22, y0 + 0.42, y0 + 0.47, cz - 0.22, cz + 0.22, [70, 110, 160])
      b.box(cx - 0.22, cx + 0.22, y0 + 0.47, y0 + 0.95, cz - 0.24, cz - 0.2, [70, 110, 160])
      ;[[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, c]) => b.box(cx + a * 0.18 - 0.02, cx + a * 0.18 + 0.02, y0, y0 + 0.42, cz + c * 0.18 - 0.02, cz + c * 0.18 + 0.02, [70, 110, 160], 0.8))
    }
    b.box(-0.5, 0.5, y0 + 0.005, y0 + 0.015, z1 - 0.9, z1 - 0.3, [160, 60, 50])
  }
  return b.geometry()
}

export class Doors3D {
  constructor(scene) {
    this.scene = scene
    this.entries = new Map() // door id -> { group, door, ... }
    this.mats = {
      room: new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
      shutter: new THREE.MeshLambertMaterial({ map: shutterTexture(), side: THREE.DoubleSide }),
    }
    this.mats.shutter.map.wrapT = THREE.RepeatWrapping
    this.box = new THREE.BoxGeometry(1, 1, 1)
    this.plane = new THREE.PlaneGeometry(1, 1)
    this.basis = new THREE.Matrix4()
  }

  // a door's frame in three space: x along the wall, y up, z out of it
  frame(door, group) {
    const u = new THREE.Vector3(door.ux, 0, -door.uz)
    const n = new THREE.Vector3(door.nx, 0, -door.nz)
    this.basis.makeBasis(u, new THREE.Vector3(0, 1, 0), n)
    group.quaternion.setFromRotationMatrix(this.basis)
    group.position.set(door.x, door.y, -door.z)
  }

  make(door) {
    const group = new THREE.Group()
    this.frame(door, group)
    const carBoxes = door.kind === 'garage' ? new Boxes() : null
    const room = new THREE.Mesh(buildRoom(door, carBoxes), this.mats.room)
    group.add(room)
    const car = carBoxes?.pos.length ? new THREE.Mesh(carBoxes.geometry(), this.mats.room) : null
    if (car) group.add(car)
    const W = door.u1 - door.u0
    const H = door.y1 - door.y0
    const entry = { group, door, room, car, W, H }
    if (door.kind === 'shop' || door.kind === 'garage') {
      // the shutter (it rolls up into the drum over the opening)
      const shutter = new THREE.Mesh(this.plane, this.mats.shutter.clone())
      shutter.material.map = this.mats.shutter.map.clone()
      shutter.material.map.wrapT = THREE.RepeatWrapping
      shutter.material.map.needsUpdate = true
      shutter.castShadow = true
      const drum = new THREE.Mesh(this.box, new THREE.MeshStandardMaterial({ color: new THREE.Color(0.42, 0.44, 0.46), roughness: 0.6, metalness: 0.3 }))
      drum.scale.set(W + 0.1, 0.24, 0.24)
      drum.position.set(0, door.y1 + 0.1, 0.12)
      group.add(shutter, drum)
      entry.shutter = shutter
      entry.drum = drum
    } else {
      // a hinged door on the left jamb (seen from the street), swinging in
      const pivot = new THREE.Group()
      pivot.position.set(-W / 2, door.y0, 0)
      const rgb = door.kind === 'home' ? [128, 82, 44] : HOUSE_DOORS[(door.win.seed >>> 5) % 3]
      const leaf = new THREE.Mesh(this.box, new THREE.MeshLambertMaterial({ color: lin(rgb) }))
      leaf.scale.set(W, H, 0.05)
      leaf.position.set(W / 2, H / 2, -0.03)
      leaf.castShadow = true
      const handle = new THREE.Mesh(this.box, new THREE.MeshStandardMaterial({ color: lin([220, 190, 90]), roughness: 0.3, metalness: 0.6 }))
      handle.scale.set(0.1, 0.03, 0.05)
      handle.position.set(W - 0.12, 1.0, 0.02)
      // two raised panels
      const panelMat = new THREE.MeshLambertMaterial({ color: lin(rgb, 0.82) })
      ;[[0.35, 0.95], [1.2, 1.95]].forEach(([a, c]) => {
        if (c > H - 0.1) return
        const p = new THREE.Mesh(this.box, panelMat)
        p.scale.set(W - 0.2, c - a, 0.02)
        p.position.set(W / 2, (a + c) / 2, 0.0)
        pivot.add(p)
      })
      pivot.add(leaf, handle)
      group.add(pivot)
      entry.pivot = pivot
    }
    // after the 2D ground marks (Composite draws them at order 8, over whatever came before), as
    // the buildings are
    group.traverse((o) => { if (o.isMesh) o.renderOrder = 10 })
    this.scene.add(group)
    return entry
  }

  pose(entry, open) {
    if (entry.shutter) {
      const down = entry.H * (1 - open)
      entry.shutter.visible = down > 0.02
      entry.shutter.scale.set(entry.W, Math.max(0.01, down), 1)
      entry.shutter.position.set(0, entry.door.y1 - down / 2, 0.03)
      entry.shutter.material.map.repeat.set(1, down / 2.4) // (~19 cm slats: finer ones shimmer at pixel size)
    } else if (entry.pivot) {
      entry.pivot.rotation.y = open * 1.7 // into the room
    }
    if (entry.car) entry.car.visible = !this.carGaraged
  }

  drop(id) {
    const e = this.entries.get(id)
    if (!e) return
    this.scene.remove(e.group)
    e.room.geometry.dispose()
    e.car?.geometry.dispose()
    e.group.traverse((o) => { if (o.isMesh && o.material !== this.mats.room) { o.material.map?.dispose?.(); o.material.dispose() } })
    this.entries.delete(id)
  }

  // L: the light (night 0..1)
  update(world, cam, L) {
    if (!world?.grid?.building || !cam) return
    // rooms are lit inside: a bit dim against the bright street by day, bright at night
    this.mats.room.color.setScalar(0.72 + 0.28 * (L?.night || 0))
    const seen = new Set()
    world.grid.building.query(cam.x, cam.z, REACH).forEach((b) => {
      if (b.dead || !b.faces) return
      buildingDoors(b, world).forEach((d) => {
        if (Math.hypot(d.x - cam.x, d.z - cam.z) > REACH) return
        seen.add(d.id)
        let e = this.entries.get(d.id)
        if (e && e.door !== d) { this.drop(d.id); e = null } // (the building's doors were worked out again)
        if (!e) { e = this.make(d); this.entries.set(d.id, e) }
        this.pose(e, doorState(world, d).open)
      })
    })
    ;[...this.entries.keys()].forEach((id) => { if (!seen.has(id)) this.drop(id) })
  }

  dispose() {
    ;[...this.entries.keys()].forEach((id) => this.drop(id))
    this.box.dispose()
    this.plane.dispose()
    Object.values(this.mats).forEach((m) => { m.map?.dispose(); m.dispose() })
  }
}
