// Your garage in 3D: the room (concrete floor with painted bays, walls, tube lights, the open
// shutter onto the street) and every vehicle you can drive parked in it as its real 3D model.
// The models are the small garage copies (assets/vehicles/garage, a few dozen KB to ~2 MB each),
// fetched nearest-first two at a time while you walk; each vehicle shows as a block car until its
// model is in. Loaded models are kept for the next visit.
//
// Drawn with the game's WebGL renderer (and its pixel-art pass when that is on) instead of the
// 2D room painter the other interiors use. Room space: x across, z from the door (0) inwards,
// y up; three space z = -z.

import * as THREE from 'three'
import { loadVehicleModel, disposeTree } from './PlayerCar3D'
import { VEHICLES } from '../core/driveGarage'

const srgb = (rgb) => new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace)

export class Garage3D {
  constructor(renderer) {
    this.renderer = renderer
    this.scene = new THREE.Scene()
    // (no scene.background: a colour background clears the screen again in the pixel pass's
    // text step, wiping the picture; the renderer's clear colour is set while drawing instead)
    this.clearColor = srgb([60, 58, 54])
    this.oldClear = new THREE.Color()
    this.camera = new THREE.PerspectiveCamera(58, 1, 0.05, 80)
    this.room = null
    this.shell = null
    this.models = new Map() // vehicle id -> loaded model (kept between visits)
    this.blocks = new Map() // vehicle id -> its block car
    this.loading = 0
    this.failed = new Set()
    this.pending = new Set()
    const hemi = new THREE.HemisphereLight(0xfffaf0, 0x6a665e, 1.7)
    const key = new THREE.DirectionalLight(0xffffff, 1.1)
    key.position.set(0.4, 1, 0.25)
    const fill = new THREE.DirectionalLight(0xfff2e0, 0.45)
    fill.position.set(-0.5, 0.6, -0.8)
    this.scene.add(hemi, key, fill)
  }

  // the shutter: open 0 (down) .. 1 (rolled up); outside: a canvas with the street out of it
  setDoor(open, outside) {
    const u = this.shell?.userData
    if (!u?.shutter) return
    const down = u.top * (1 - open)
    u.shutter.visible = down > 0.02
    u.shutter.scale.y = Math.max(0.01, down / u.top)
    u.shutter.position.y = u.top - down / 2
    if (outside && u.street) {
      if (!this.streetTex || this.streetTex.image !== outside) {
        this.streetTex?.dispose()
        this.streetTex = new THREE.CanvasTexture(outside)
        this.streetTex.colorSpace = THREE.SRGBColorSpace
        u.street.material.map = this.streetTex
        u.street.material.color.set(0xffffff)
        u.street.material.needsUpdate = true
      }
      if (outside.dataset.at !== this.streetAt) { this.streetAt = outside.dataset.at; this.streetTex.needsUpdate = true }
    }
  }

  // (re)builds the room around a garage interior from driveInterior's makeGarage
  setRoom(room) {
    if (this.room === room) return
    this.room = room
    if (this.shell) { this.scene.remove(this.shell); disposeTree(this.shell) }
    this.streetTex = null // (went with the shell)
    this.blocks.forEach((b) => { this.scene.remove(b); disposeTree(b) })
    this.blocks.clear()
    this.shell = buildShell(room)
    this.scene.add(this.shell)
    // block cars (the room's own boxes for each vehicle), until the real models are in; each
    // group is centred on its car, so it can be driven out like a model
    const byCar = new Map()
    room.boxes.forEach((b) => {
      if (!b.car) return
      const car = room.cars.find((c) => c.id === b.car)
      if (!car) return
      if (!byCar.has(b.car)) {
        const grp = new THREE.Group()
        grp.position.set(car.cx, 0, -car.cz)
        byCar.set(b.car, grp)
      }
      const g = new THREE.Mesh(BOX, new THREE.MeshLambertMaterial({ color: srgb(b.rgb) }))
      g.scale.set(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0)
      g.position.set((b.x0 + b.x1) / 2 - car.cx, (b.y0 + b.y1) / 2, -((b.z0 + b.z1) / 2 - car.cz))
      byCar.get(b.car).add(g)
    })
    byCar.forEach((g, id) => { this.blocks.set(id, g); this.scene.add(g) })
    room.cars.forEach((c) => this.place(c))
  }

  // a loaded model put in its bay, nose to the aisle (or where you are driving it)
  place(car) {
    const m = this.models.get(car.id)
    if (!m) return
    const drive = this.drive?.id === car.id ? this.drive : null
    m.position.set(drive ? drive.x : car.cx, 0, -(drive ? drive.z : car.cz))
    m.rotation.set(0, drive ? drive.heading : car.heading, 0)
    if (!m.parent) this.scene.add(m)
    const block = this.blocks.get(car.id)
    if (block) block.visible = false
  }

  // the vehicle you are driving out (null: everything back in its bay); called every frame
  setDrive(drive) {
    const was = this.drive
    this.drive = drive
    const cars = this.room?.cars || []
    ;[was?.id, drive?.id].forEach((id) => {
      const car = id && cars.find((c) => c.id === id)
      if (!car) return
      this.place(car)
      const block = this.blocks.get(id)
      if (block) {
        const d = this.drive?.id === id ? this.drive : null
        block.position.set(d ? d.x : car.cx, 0, -(d ? d.z : car.cz))
        block.rotation.y = d ? d.heading - car.heading : 0
      }
    })
  }

  // fetches the next models, nearest to you first
  feed(viewer) {
    if (!this.room || this.loading >= 2) return
    const want = this.room.cars
      .filter((c) => !this.models.has(c.id) && !this.pending.has(c.id) && !this.failed.has(c.id))
      .map((c) => [Math.hypot(c.cx - viewer.x, c.cz - viewer.z) - (this.drive?.id === c.id ? 1e3 : 0), c])
      .sort((a, b) => a[0] - b[0])
    for (const [, car] of want) {
      if (this.loading >= 2) break
      const entry = VEHICLES.find((v) => v.id === car.id)
      if (!entry?.lite) { this.failed.add(car.id); continue } // the built-in car stays a block car
      this.loading += 1
      this.pending.add(car.id)
      loadVehicleModel(entry, 'lite')
        .then((model) => {
          this.models.set(car.id, model)
          const now = this.room?.cars.find((c) => c.id === car.id)
          if (now) this.place(now)
        })
        .catch(() => this.failed.add(car.id))
        .finally(() => { this.loading -= 1; this.pending.delete(car.id) })
    }
  }

  // viewer: the walker in room space; env: the indoor camera's yaw / pitch / heave (as the 2D
  // room painter takes them); pixel: the game's pixel-art pass (or null)
  render(viewer, env, width, height, pixel = null, pixelScale = 1) {
    if (!this.room) return
    this.feed(viewer)
    const heading = viewer.heading + (env.yaw || 0) + (env.shakeYaw || 0)
    const fx = -Math.sin(heading)
    const fz = Math.cos(heading)
    const cam = this.camera
    const focal = height * 0.9
    cam.fov = (2 * Math.atan(height / 2 / focal) * 180) / Math.PI
    cam.aspect = width / height
    // the same picture as the 2D rooms: eye 1.62 m up, the horizon 38% down the screen and
    // moved by the pitch (a shift, not a tilt)
    const horizon = height * 0.38 + focal * Math.tan(Math.max(-0.7, Math.min(0.7, env.pitch || 0))) + (env.shakeY || 0)
    cam.setViewOffset(width, height, 0, height / 2 - horizon, width, height)
    const eye = (viewer.eye ?? 1.62) + (env.heave || 0)
    cam.position.set(viewer.x, eye, -viewer.z)
    cam.lookAt(viewer.x + fx, eye, -(viewer.z + fz))
    cam.updateProjectionMatrix()
    const r = this.renderer
    const shadows = r.shadowMap.enabled
    r.shadowMap.enabled = false
    r.getClearColor(this.oldClear)
    r.setClearColor(this.clearColor)
    if (pixel) pixel.render(this.scene, cam, pixelScale)
    else r.render(this.scene, cam)
    r.setClearColor(this.oldClear)
    r.shadowMap.enabled = shadows
  }

  dispose() {
    disposeTree(this.scene)
    this.models.clear()
    this.blocks.clear()
    this.room = null
    this.shell = null
  }
}

const BOX = new THREE.BoxGeometry(1, 1, 1)

// the showroom hall: polished floor with the aisle painted on it, LED panels, white walls with an
// orange band, pillars, the open shutter (hazard-striped, an EXIT sign over it) and the street
function buildShell(room) {
  const { w, d, h } = room
  const g = new THREE.Group()
  const mat = (rgb, extra = {}) => new THREE.MeshLambertMaterial({ color: srgb(rgb), ...extra })
  const plane = (pw, ph, material, x, y, z, rx = 0, ry = 0) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), material)
    m.position.set(x, y, z)
    m.rotation.set(rx, ry, 0)
    g.add(m)
    return m
  }
  // a box from room-space bounds
  const block = (x0, x1, y0, y1, z0, z1, material) => {
    const m = new THREE.Mesh(BOX, material)
    m.scale.set(x1 - x0, y1 - y0, z1 - z0)
    m.position.set((x0 + x1) / 2, (y0 + y1) / 2, -(z0 + z1) / 2)
    g.add(m)
    return m
  }
  plane(w, d, new THREE.MeshStandardMaterial({ map: floorTexture(w, d, room), roughness: 0.32, metalness: 0.05 }), 0, 0, -d / 2, -Math.PI / 2)
  // ceiling: dark, with a grid of bright LED panels
  plane(w, d, mat([58, 60, 64]), 0, h, -d / 2, Math.PI / 2)
  const led = new THREE.MeshBasicMaterial({ color: srgb([255, 253, 246]) })
  for (let x = -w / 2 + 2.5; x < w / 2 - 1.5; x += 3.5) {
    for (let z = 2.5; z < d - 1; z += 3.6) block(x - 0.6, x + 0.6, h - 0.06, h - 0.02, z - 0.6, z + 0.6, led)
  }
  // walls: white panels, a charcoal skirting and a glowing orange band at waist height
  const wall = mat(room.wallRgb)
  const skirt = mat([52, 54, 58])
  const band = new THREE.MeshBasicMaterial({ color: srgb([240, 128, 36]) })
  plane(w, h, wall, 0, h / 2, -d) // back
  plane(d, h, wall, -w / 2, h / 2, -d / 2, 0, Math.PI / 2) // left
  plane(d, h, wall, w / 2, h / 2, -d / 2, 0, -Math.PI / 2) // right
  block(-w / 2, w / 2, 0, 0.5, d - 0.04, d, skirt)
  block(-w / 2, -w / 2 + 0.04, 0, 0.5, 0, d, skirt)
  block(w / 2 - 0.04, w / 2, 0, 0.5, 0, d, skirt)
  block(-w / 2, w / 2, 1.3, 1.42, d - 0.05, d - 0.01, band)
  block(-w / 2 + 0.01, -w / 2 + 0.05, 1.3, 1.42, 0, d, band)
  block(w / 2 - 0.05, w / 2 - 0.01, 1.3, 1.42, 0, d, band)
  // the door wall, with the opening of the rolled-up shutter (room.door wide, 3.6 m high)
  const dw = room.door / 2
  const side = w / 2 - dw
  const top = 3.6
  plane(side, h, wall, -w / 2 + side / 2, h / 2, 0, 0, Math.PI)
  plane(side, h, wall, w / 2 - side / 2, h / 2, 0, 0, Math.PI)
  plane(room.door, h - top, wall, 0, top + (h - top) / 2, 0, 0, Math.PI)
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, room.door + 0.3, 16), mat([150, 154, 160]))
  drum.rotation.z = Math.PI / 2
  drum.position.set(0, top + 0.25, -0.3)
  g.add(drum)
  // yellow-and-black hazard edges up the sides of the opening
  const hazard = new THREE.MeshBasicMaterial({ map: hazardTexture() })
  block(-dw - 0.12, -dw, 0, top, 0.02, 0.2, hazard)
  block(dw, dw + 0.12, 0, top, 0.02, 0.2, hazard)
  // a green EXIT sign over the shutter, facing in
  plane(1.4, 0.4, new THREE.MeshBasicMaterial({ map: signTexture('EXIT', '#1c9a4a') }), 0, top + 0.75, -0.04)
  // the street outside: daylight, the road
  const street = plane(room.door + 6, 6, new THREE.MeshBasicMaterial({ color: srgb([236, 232, 214]) }), 0, 3, 8, 0, Math.PI)
  g.userData.street = street
  // the shutter: rolls down out of the drum (setDoor)
  const shutter = plane(room.door, top, mat([176, 180, 184], { side: THREE.DoubleSide }), 0, top / 2, -0.05, 0, Math.PI)
  shutter.visible = false
  g.userData.shutter = shutter
  g.userData.top = top
  plane(room.door + 6, 8, mat([110, 108, 104]), 0, 0, 4, -Math.PI / 2)
  // yellow bay lines; pillars with the orange band round them
  const paint = new THREE.MeshBasicMaterial({ color: srgb([226, 200, 60]) })
  const pillar = mat([214, 212, 206])
  room.boxes.forEach((b) => {
    if (b.kind === 'paint') block(b.x0, b.x1, 0.004, 0.012, b.z0, b.z1, paint)
    else if (b.kind === 'pillar') {
      block(b.x0, b.x1, b.y0, b.y1, b.z0, b.z1, pillar)
      block(b.x0 - 0.01, b.x1 + 0.01, 1.3, 1.42, b.z0 - 0.01, b.z1 + 0.01, band)
    }
  })
  // a soft pool of light on the floor of every bay
  const pool = new THREE.MeshBasicMaterial({ map: poolTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  room.cars?.forEach((c) => {
    const m = plane(c.len + 1.6, c.hw * 2 + 1.4, pool, c.cx, 0.015, -c.cz, -Math.PI / 2)
    m.renderOrder = 1
  })
  // the big sign on the back wall
  const sign = plane(5.4, 0.8, new THREE.MeshBasicMaterial({ map: signTexture('GARAGE') }), 0, h - 1.0, -d + 0.03)
  sign.renderOrder = 1
  return g
}

function hazardTexture() {
  const c = document.createElement('canvas')
  c.width = 16
  c.height = 128
  const x = c.getContext('2d')
  for (let i = 0; i < 8; i += 1) { x.fillStyle = i % 2 ? '#1c1c1c' : '#f0c020'; x.fillRect(0, i * 16, 16, 16) }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

function poolTexture() {
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 64
  const x = c.getContext('2d')
  const gr = x.createRadialGradient(32, 32, 2, 32, 32, 32)
  gr.addColorStop(0, 'rgba(255,248,226,0.28)')
  gr.addColorStop(1, 'rgba(255,248,226,0)')
  x.fillStyle = gr
  x.fillRect(0, 0, 64, 64)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

function floorTexture(w, d, room) {
  const px = 48 // per metre
  const c = document.createElement('canvas')
  c.width = Math.min(2048, Math.round(w * px))
  c.height = Math.min(2048, Math.round(d * px))
  const x = c.getContext('2d')
  x.fillStyle = '#9a9894'
  x.fillRect(0, 0, c.width, c.height)
  // mottling
  for (let i = 0; i < (c.width * c.height) / 40; i += 1) {
    const v = 140 + Math.floor(Math.random() * 30)
    x.fillStyle = `rgba(${v},${v - 2},${v - 6},0.35)`
    x.fillRect(Math.random() * c.width, Math.random() * c.height, 2, 2)
  }
  // oil stains under the cars, slab joints every 2 m
  x.fillStyle = 'rgba(60,56,50,0.12)'
  for (let i = 0; i < 14; i += 1) { x.beginPath(); x.ellipse(Math.random() * c.width, Math.random() * c.height, 20 + Math.random() * 30, 10 + Math.random() * 18, 0, 0, Math.PI * 2); x.fill() }
  x.strokeStyle = 'rgba(70,66,60,0.55)'
  x.lineWidth = 2
  for (let m = 2; m < w; m += 2) { x.beginPath(); x.moveTo(m * px, 0); x.lineTo(m * px, c.height); x.stroke() }
  for (let m = 2; m < d; m += 2) { x.beginPath(); x.moveTo(0, m * px); x.lineTo(c.width, m * px); x.stroke() }
  // the aisle: dark grey epoxy between white lines, with arrows to the shutter (the texture's
  // bottom edge is at the shutter, z = 0)
  if (room?.showroom) {
    const sx = c.width / w
    const sz = c.height / d
    const aisle = 8
    const ax0 = (w / 2 - aisle / 2) * sx
    x.fillStyle = 'rgba(52,56,62,0.85)'
    x.fillRect(ax0, 0, aisle * sx, c.height)
    x.fillStyle = '#f2f2ee'
    x.fillRect(ax0, 0, 0.12 * sx, c.height)
    x.fillRect(ax0 + aisle * sx - 0.12 * sx, 0, 0.12 * sx, c.height)
    for (let z = 4; z < d - 3; z += 7) {
      const cy = c.height - z * sz
      const cx = c.width / 2
      x.beginPath()
      x.moveTo(cx, cy + 1.2 * sz)
      x.lineTo(cx - 0.8 * sx, cy - 0.2 * sz)
      x.lineTo(cx - 0.3 * sx, cy - 0.2 * sz)
      x.lineTo(cx - 0.3 * sx, cy - 1.2 * sz)
      x.lineTo(cx + 0.3 * sx, cy - 1.2 * sz)
      x.lineTo(cx + 0.3 * sx, cy - 0.2 * sz)
      x.lineTo(cx + 0.8 * sx, cy - 0.2 * sz)
      x.closePath()
      x.fill()
    }
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

function signTexture(text, bg = '#d6701e') {
  const c = document.createElement('canvas')
  c.width = 512
  c.height = 72
  const x = c.getContext('2d')
  x.fillStyle = bg
  x.fillRect(0, 0, c.width, c.height)
  x.fillStyle = '#fffaf0'
  x.font = '700 50px "Pixelify Sans", system-ui, sans-serif'
  x.textAlign = 'center'
  x.textBaseline = 'middle'
  x.fillText(text, c.width / 2, c.height / 2 + 2)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}
