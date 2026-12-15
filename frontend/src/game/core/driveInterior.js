// Inside places: a shop, a restaurant or your home is a small room you walk into from its street
// door. Room space: the door is in the front wall at z = 0 (centred on x = 0), the room runs to
// z = d, from x = -w/2 to w/2, floor at y = 0. Furniture is boxes; the person who serves you
// stands behind the counter. Drawn by drawInterior (HomeDrivingRender), walked by stepInterior.
import { Traffic } from './HomeDrivingTraffic'

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const approach = (v, t, s) => v + clamp(t - v, -s, s)

function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const hashString = (text) => {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}

const RESTAURANTS = /Restaurant|Mess|Tiffin|Fast Food|Food Court|Coffee Shop|Hotel dinner/
const WALLS = [[236, 226, 196], [214, 232, 222], [242, 222, 214], [226, 228, 236], [246, 238, 210]]
const PRODUCT = [[214, 58, 48], [236, 186, 40], [52, 120, 196], [60, 160, 90], [240, 240, 236], [150, 60, 140], [236, 120, 40], [40, 44, 52]]

// Which sort of room a place is: 'restaurant' | 'shop' | 'home'.
export function roomKind(name) {
  if (name === 'home') return 'home'
  return RESTAURANTS.test(name) ? 'restaurant' : 'shop'
}

// Builds the room for a place. name: the shop type ('Tea Stall', 'Restaurant', ...) or 'home'.
export function makeInterior(name, seedText = name) {
  const kind = roomKind(name)
  const r = rng(hashString(seedText))
  const room = {
    kind, name, boxes: [], goods: [], tables: [], door: 1.5, h: 3.1,
    wallRgb: WALLS[Math.floor(r() * WALLS.length)],
    floor: kind === 'home' ? 'mosaic' : r() < 0.5 ? 'tile' : 'stone',
    floorRgb: kind === 'home' ? [196, 120, 96] : [214, 210, 200], floorRgb2: kind === 'home' ? [226, 214, 196] : [186, 182, 172],
    keeper: null, counter: null, bed: null, board: null,
  }
  const box = (x0, x1, z0, z1, y0, y1, rgb, extra = {}) => {
    const b = { x0, x1, z0, z1, y0, y1, rgb, solid: true, ...extra }
    room.boxes.push(b)
    return b
  }
  if (kind === 'home') {
    room.w = 6.2
    room.d = 7.2
    room.h = 2.9
    const { w, d } = room
    // bed in the back-left corner, a cupboard, a table with a TV, a mat by the door
    room.bed = box(-w / 2 + 0.1, -w / 2 + 1.6, d - 2.1, d - 0.1, 0, 0.45, [120, 86, 60], { kind: 'bed' })
    box(-w / 2 + 0.15, -w / 2 + 1.55, d - 2.05, d - 0.15, 0.45, 0.62, [236, 236, 244], { kind: 'mattress', solid: false })
    box(-w / 2 + 0.3, -w / 2 + 1.4, d - 0.55, d - 0.2, 0.62, 0.74, [250, 250, 250], { kind: 'pillow', solid: false })
    box(-w / 2 + 0.15, -w / 2 + 1.55, d - 1.5, d - 0.6, 0.62, 0.66, [180, 60, 70], { kind: 'blanket', solid: false })
    // the wardrobe: your clothes (walk up to it and press Q)
    room.wardrobe = box(w / 2 - 0.65, w / 2 - 0.05, d - 2.4, d - 0.9, 0, 1.95, [150, 110, 70], { kind: 'cupboard' })
    box(w / 2 - 0.67, w / 2 - 0.66, d - 1.67, d - 1.63, 0.2, 1.85, [90, 64, 40], { kind: 'seam', solid: false })
    room.labels = [{ x: w / 2 - 0.7, y: 2.1, z: d - 1.65, text: 'WARDROBE' }]
    box(w / 2 - 1.4, w / 2 - 0.2, 1.4, 2.0, 0, 0.72, [128, 92, 60], { kind: 'table' })
    box(w / 2 - 1.15, w / 2 - 0.45, 1.65, 1.75, 0.72, 1.12, [24, 26, 30], { kind: 'tv', solid: false })
    box(-0.7, 0.7, 0.5, 1.3, 0, 0.012, [170, 60, 60], { kind: 'mat', solid: false })
    box(-w / 2 + 2.0, -w / 2 + 2.5, d - 0.5, d - 0.1, 0, 0.9, [90, 140, 180], { kind: 'pot', solid: true })
    room.window = { wall: 'left', z0: 2.2, z1: 3.6, y0: 1.0, y1: 2.1 }
    room.lamp = { x: 0, z: d / 2 }
    return finish(room)
  }
  const female = r() < 0.35
  if (kind === 'restaurant') {
    room.w = 8 + r() * 2
    room.d = 9 + r() * 2
    const { w, d } = room
    // the cash counter at the back right, a kitchen hatch behind it
    room.counter = box(w / 2 - 3.4, w / 2 - 0.1, d - 2.3, d - 1.6, 0, 1.0, [150, 98, 60], { kind: 'counter' })
    box(w / 2 - 3.4, w / 2 - 0.1, d - 2.35, d - 1.55, 1.0, 1.05, [70, 52, 40], { kind: 'countertop', solid: false })
    room.keeper = { x: w / 2 - 1.7, z: d - 1.0 }
    room.hatch = { x0: w / 2 - 3.2, x1: w / 2 - 0.4, y0: 1.2, y1: 2.0 }
    // tables with chairs, in two rows
    const rows = [2.4, 4.6, 6.8].filter((z) => z < d - 3)
    rows.forEach((z, i) => {
      ;[-w / 2 + 1.6, -w / 2 + 4.0].forEach((x, j) => {
        if (x > w / 2 - 3.8 && z > d - 4.5) return
        const tint = (i + j) % 2 ? [228, 228, 222] : [196, 220, 236]
        box(x - 0.6, x + 0.6, z - 0.45, z + 0.45, 0.72, 0.76, tint, { kind: 'tabletop', solid: false })
        box(x - 0.08, x + 0.08, z - 0.08, z + 0.08, 0, 0.72, [120, 124, 128], { kind: 'leg' })
        room.boxes[room.boxes.length - 1].pad = 0.5 // the table as a whole is in the way
        ;[-1, 1].forEach((side) => {
          box(x - 0.22, x + 0.22, z + side * 0.85 - 0.2, z + side * 0.85 + 0.2, 0, 0.45, [200, 60, 50], { kind: 'chair', solid: false })
          box(x - 0.22, x + 0.22, z + side * 1.03 - 0.03, z + side * 1.03 + 0.03, 0.45, 0.95, [200, 60, 50], { kind: 'chairback', solid: false })
        })
        room.tables.push({ x, z })
      })
    })
    room.board = { x: 0, z: d - 0.02, y: 2.1, w: 3.2, h: 0.9, title: name, wall: 'back' }
  } else {
    room.w = 5.6 + r() * 2
    room.d = 6.2 + r() * 2
    const { w, d } = room
    // a counter across the back, the keeper behind it, shelves of goods all round
    room.counter = box(-w / 2 + 0.9, w / 2 - 0.9, d - 2.2, d - 1.55, 0, 1.0, [120, 80, 50], { kind: 'counter' })
    box(-w / 2 + 0.9, w / 2 - 0.9, d - 2.25, d - 1.5, 1.0, 1.04, [190, 196, 200], { kind: 'glass', solid: false })
    room.keeper = { x: (r() - 0.5) * (w - 3), z: d - 0.95 }
    const shelf = (x0, x1, z0, z1, along) => {
      box(x0, x1, z0, z1, 0, 2.1, [150, 112, 74], { kind: 'shelf' })
      for (let level = 0; level < 4; level += 1) {
        const y = 0.35 + level * 0.45
        const span = along === 'x' ? x1 - x0 : z1 - z0
        let u = 0.05
        while (u < span - 0.15) {
          const sw = 0.12 + r() * 0.16
          const sh = 0.16 + r() * 0.2
          const rgb = PRODUCT[Math.floor(r() * PRODUCT.length)]
          const g = along === 'x'
            ? { x0: x0 + u, x1: x0 + u + sw, z0: z0 - 0.02, z1: z0 + 0.25, y0: y, y1: y + sh, rgb }
            : { x0: x0 - 0.02, x1: x0 + 0.25, z0: z0 + u, z1: z0 + u + sw, y0: y, y1: y + sh, rgb }
          if (along === 'zr') Object.assign(g, { x0: x1 - 0.25, x1: x1 + 0.02 })
          room.goods.push(g)
          u += sw + 0.03
        }
      }
    }
    shelf(-w / 2 + 0.05, -w / 2 + 0.5, 0.9, d - 2.6, 'zr') // left wall (goods face +x)
    shelf(w / 2 - 0.5, w / 2 - 0.05, 0.9, d - 2.6, 'z') // right wall (goods face -x)
    shelf(-w / 2 + 0.6, w / 2 - 0.6, d - 0.5, d - 0.05, 'x') // behind the keeper (goods face -z)
    room.goods.forEach((g) => {
      // goods on the left wall face into the room
      if (g.x1 < -w / 2 + 0.8) { g.x0 = -w / 2 + 0.5; g.x1 = -w / 2 + 0.75 }
      if (g.x0 > w / 2 - 0.8) { g.x0 = w / 2 - 0.75; g.x1 = w / 2 - 0.5 }
      if (g.z0 > d - 0.6) { g.z0 = d - 0.75; g.z1 = d - 0.5 }
    })
    room.board = { x: 0, z: d - 0.02, y: 2.45, w: Math.min(3.4, w - 1.4), h: 0.5, title: name, wall: 'back' }
  }
  const look = Traffic.looks(female)
  room.keeper = {
    ...look, ...room.keeper, y: 0, hop: 0, walking: false, state: 'walk', fx: 0, fz: -1,
    role: female ? 'Shopkeeper' : 'Shopkeeper', female, explain: 0, beat: 0, nod: 0, bend: 0,
  }
  room.serve = { x: room.keeper.x, z: room.counter.z0 - 0.75 } // where you stand to be served
  room.lamp = { x: 0, z: room.d / 2 }
  return finish(room)
}

function finish(room) {
  room.solids = room.boxes.filter((b) => b.solid)
  return room
}

// A walker inside: { x, z, heading, v, phase }. Returns 'exit' when they walk out of the door.
export function stepInterior(w, room, keys, dt) {
  const run = keys.has('shift')
  const fwd = (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0)
  const turn = ((keys.has('a') ? 1 : 0) - (keys.has('d') ? 1 : 0)) || w.tiltTurn || 0
  w.heading += turn * 2.1 * dt
  const want = fwd * (run ? 2.6 : 1.3) * (fwd < 0 ? 0.6 : 1) // indoors: no sprinting
  w.v = approach(w.v || 0, want, (want ? 5 : 7) * dt)
  w.x += -Math.sin(w.heading) * w.v * dt
  w.z += Math.cos(w.heading) * w.v * dt
  const R = 0.3
  // out through the door
  if (w.z < 0.05 && Math.abs(w.x) < room.door / 2 - 0.1 && w.v !== 0) return 'exit'
  // walls (the door gap lets you reach the threshold)
  const inDoor = Math.abs(w.x) < room.door / 2 - R
  w.x = clamp(w.x, -room.w / 2 + R, room.w / 2 - R)
  w.z = clamp(w.z, inDoor ? -0.2 : R, room.d - R)
  // furniture
  room.solids.forEach((b) => {
    if (b.y0 > 1.2) return
    const pad = R + (b.pad || 0)
    const cx = clamp(w.x, b.x0 - (b.pad || 0), b.x1 + (b.pad || 0))
    const cz = clamp(w.z, b.z0 - (b.pad || 0), b.z1 + (b.pad || 0))
    const dx = w.x - cx
    const dz = w.z - cz
    const d = Math.hypot(dx, dz)
    if (d >= R) return
    if (d > 1e-4) { w.x = cx + (dx / d) * R; w.z = cz + (dz / d) * R; return }
    // inside the box: out the nearest side
    const opts = [[b.x0 - pad - w.x, 0], [b.x1 + pad - w.x, 0], [0, b.z0 - pad - w.z], [0, b.z1 + pad - w.z]]
    opts.sort((p, q) => Math.hypot(...p) - Math.hypot(...q))
    w.x += opts[0][0]
    w.z += opts[0][1]
  })
  const stride = 0.62
  const before = Math.floor((w.phase || 0) / Math.PI)
  w.phase = (w.phase || 0) + (Math.abs(w.v) * dt * Math.PI) / stride
  w.stepped = Math.floor(w.phase / Math.PI) !== before
  w.walking = Math.abs(w.v) > 0.05
  return null
}

// What's within reach: 'serve' (the counter), 'bed', 'door' or null.
export function interiorSpot(w, room) {
  if (room.serve && Math.hypot(w.x - room.serve.x, w.z - room.serve.z) < 1.3) return 'serve'
  if (room.counter && w.z > room.counter.z0 - 1.1 && w.x > room.counter.x0 - 0.3 && w.x < room.counter.x1 + 0.3) return 'serve'
  if (room.bed) {
    const b = room.bed
    const dx = Math.max(b.x0 - w.x, 0, w.x - b.x1)
    const dz = Math.max(b.z0 - w.z, 0, w.z - b.z1)
    if (Math.hypot(dx, dz) < 0.8) return 'bed'
  }
  if (room.wardrobe) {
    const b = room.wardrobe
    const dx = Math.max(b.x0 - w.x, 0, w.x - b.x1)
    const dz = Math.max(b.z0 - w.z, 0, w.z - b.z1)
    if (Math.hypot(dx, dz) < 0.8) return 'wardrobe'
  }
  if (w.z < 1.2 && Math.abs(w.x) < Math.min(room.door, 2)) return 'door'
  return null
}

// How an item is held and eaten: 'glass' | 'bottle' | 'coconut' | 'plate' | 'cone' | 'pills' | 'snack'
export function holdShape(name) {
  const n = name.toLowerCase()
  if (/coconut/.test(n)) return 'coconut'
  if (/lime|tea|coffee|juice|ors/.test(n)) return 'glass'
  if (/bottle|soft drink|soda/.test(n)) return 'bottle'
  if (/cone|ice cream/.test(n)) return 'cone'
  if (/tablet/.test(n)) return 'pills'
  if (/meal|biryani|dosa|idli|pongal|tiffin|combo|sundal|bajji/.test(n)) return 'plate'
  return 'snack'
}

const DRINKS = new Set(['glass', 'bottle', 'coconut'])
// The first-person eating / drinking, as a timeline. held: { shape, start } (seconds).
// Returns { lift 0..1 (down at your chest .. up at your mouth), amount 1..0 (what's left),
// show 0..1 (in view), bite (index of the mouthful in progress), at ('bite' | 'chew' | ...),
// done }.
export function heldState(held, now) {
  const t = now - held.start
  const drink = DRINKS.has(held.shape)
  const n = held.shape === 'plate' ? 5 : held.shape === 'pills' ? 2 : drink ? 3 : 4
  const cycle = drink ? 1.6 : held.shape === 'plate' ? 1.25 : 1.4
  const IN = 0.7
  const OUT = 0.7
  const total = IN + n * cycle + OUT
  const ease = (k) => k * k * (3 - 2 * k)
  if (t < IN) return { lift: 0, amount: 1, show: ease(t / IN), bite: -1, at: 'in', done: false, n, drink }
  if (t >= total) return { lift: 0, amount: 0, show: 0, bite: n, at: 'out', done: true, n, drink }
  if (t > total - OUT) return { lift: 0, amount: 0, show: 1 - ease((t - (total - OUT)) / OUT), bite: n, at: 'out', done: false, n, drink }
  const k = (t - IN) / cycle
  const i = Math.floor(k)
  const u = k - i
  // up to the mouth, the bite (or sip), held there while chewing / swallowing, back down
  const lift = u < 0.3 ? ease(u / 0.3) : u < 0.72 ? 1 : 1 - ease((u - 0.72) / 0.28)
  const taken = i + (u > (drink ? 0.4 : 0.32) ? 1 : 0)
  return {
    lift, amount: Math.max(0, 1 - taken / n), show: 1, bite: i, u,
    at: u < 0.3 ? 'up' : u < 0.72 ? (drink ? 'sip' : 'chew') : 'down', done: false, n, drink,
  }
}
