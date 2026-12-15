// Your garage: a drive-in hall of its own beside the road, standing in the same world as
// everything else. It is set back behind a flat concrete forecourt (the kerb is cut away along it),
// with two openings wide enough for a car: drive in by one, along the aisle, out by the other -
// or walk. Every vehicle you can drive is parked inside, nose to the aisle.
//
// The shutters work themselves: they roll up as you come near and down once you have gone.
// Open, an opening is just an opening - there is nothing in it to see or to bump into.
//
// Hall space: u along the front, y up, z out of the front towards the road (the hall lies at
// z < 0, the forecourt at z > 0). The world's outward normal is (uz, -ux), as for the doors.

import { VEHICLES } from './driveGarage'

export const HALL = {
  hw: 17, // half its width
  d: 20.5, // front to back
  h: 5.2, // to the ceiling
  wall: 0.2,
  setback: 8, // forecourt between the footpath and the front
  flare: 3.5, // the forecourt is this much wider each side where it meets the road
  openH: 4.2, // the openings' height
  open: [10.9, 16.6], // an opening, from / to either side of the middle
}
const BAY = 3.03
const OPEN_AT = 26 // metres from an opening: its shutter goes up
const SHUT_AT = 38 // ...and comes down when you are this far off

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

// where each vehicle stands: { id, label, u, z, out (nose towards the road?), len, hw, hgt }
export const BAYS = VEHICLES.map((v, i) => {
  const back = i < 11
  const len = v.len || 4.2
  const auto = v.id.startsWith('auto')
  return {
    id: v.id,
    label: v.label,
    u: back ? (i - 5) * BAY : (i - 14) * BAY,
    z: back ? -(HALL.d - 0.5 - len / 2) : -(0.5 + len / 2),
    out: back,
    len,
    hw: (v.size?.[0] || (auto ? 1.32 : 1.76)) / 2,
    hgt: v.size?.[1] || (v.id === 'scorpio' || v.id === 'creta23' ? 1.75 : 1.5),
  }
})

// The building in boxes: [u0, u1, y0, y1, z0, z1, what]. Both the 3D and the 2D picture, the
// collisions and the cameras go by these.
export const PARTS = (() => {
  const { hw, d, h, wall, openH, open } = HALL
  const out = [
    [-hw, hw, 0, h, -d, -d + wall, 'wall'],
    [-hw, -hw + wall, 0, h, -d + wall, 0, 'wall'],
    [hw - wall, hw, 0, h, -d + wall, 0, 'wall'],
    [-hw - 0.3, hw + 0.3, h, h + 0.3, -d - 0.3, 0.5, 'roof'],
    [-hw, hw, openH, h, -wall, 0, 'wall'], // over the openings and the windows
    [-open[0], open[0], 0, 0.7, -wall, 0, 'sill'],
  ]
  ;[-1, 1].forEach((s) => {
    out.push(s < 0 ? [-hw, -open[1], 0, openH, -wall, 0, 'post'] : [open[1], hw, 0, openH, -wall, 0, 'post'])
    out.push(s < 0 ? [-open[0], -open[0] + 0.3, 0, openH, -wall, 0, 'post'] : [open[0] - 0.3, open[0], 0, openH, -wall, 0, 'post'])
  })
  for (let k = -3; k < 3; k += 1) {
    const u = (k + 0.5) * BAY
    out.push([u - 0.06, u + 0.06, 0.7, openH, -wall + 0.05, -0.05, 'frame'])
  }
  return out
})()

const local = (g, x, z) => ({ u: (x - g.x) * g.ux + (z - g.z) * g.uz, z: (x - g.x) * g.nx + (z - g.z) * g.nz })
export const hallPoint = (g, u, z) => ({ x: g.x + g.ux * u + g.nx * z, z: g.z + g.uz * u + g.nz * z })

// how much wider the forecourt is each side at z: it opens out towards the road
const flareAt = (z) => HALL.flare * clamp((z - 2) / 4, 0, 1)

// on the garage's ground (hall and forecourt)
export function inLot(g, x, z, pad = 0) {
  if (!g || Math.abs(x - g.x) > 50 || Math.abs(z - g.z) > 50) return false
  const p = local(g, x, z)
  return Math.abs(p.u) <= HALL.hw + pad + flareAt(p.z) && p.z >= -HALL.d - pad && p.z <= HALL.setback + pad
}
export function inHall(g, x, z) {
  if (!g) return false
  const p = local(g, x, z)
  return Math.abs(p.u) < HALL.hw && p.z < 0 && p.z > -HALL.d
}

// a vehicle's place in the world: { x, z, heading }
export function bayPose(g, id) {
  const b = BAYS.find((c) => c.id === id)
  if (!b) return null
  const s = b.out ? 1 : -1
  return { ...hallPoint(g, b.u, b.z), heading: Math.atan2(-g.nx * s, g.nz * s) }
}

// the parked vehicle beside someone standing at (x, z) (never the one you have out), or null
export function vehicleBeside(g, x, z, reach = 1.5) {
  const p = local(g, x, z)
  let best = null
  BAYS.forEach((b) => {
    if (b.id === g.current) return
    const d = Math.hypot(Math.max(0, Math.abs(p.u - b.u) - b.hw), Math.max(0, Math.abs(p.z - b.z) - b.len / 2))
    if (d < reach && (!best || d < best.d)) best = { id: b.id, label: b.label, d }
  })
  return best
}

const within = (ring, x, z) => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i]
    const b = ring[j]
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside
  }
  return inside
}
const overlapArea = (ring) => {
  let a = 0
  ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; a += p.x * q.z - q.x * p.z })
  return Math.abs(a) / 2
}

// The plot for it: beside a driven road near home, all of it inside the driven hexagons and clear
// of every other road. Empty ground is taken before anything else; only if there is none does it
// take the place of a small building or two (never your home). ok(site): the game's own test (can
// you drive there). Worked out from the map each time, so it needs no saving.
export function findSite(world, home, ok = () => true) {
  if (!home) return null
  const W = HALL.hw
  const sites = []
  world.grid.road.query(home.x, home.z, 320).forEach((s) => {
    const road = s.road
    if (s.v || road.elevated || road.unpaved || road.priority < 2 || road.driven === false) return
    ;[1, -1].forEach((side) => {
      // out of the front: back towards the road
      const nx = -s.uz * side
      const nz = s.ux * side
      for (let t = Math.min(3, s.len / 2); t <= s.len; t += 6) {
        const off = road.curb + 0.2 + HALL.setback
        const g = { x: s.ax + s.ux * t - nx * off, z: s.az + s.uz * t - nz * off, nx, nz, ux: -nz, uz: nx, edge: off - road.half, road }
        const d = Math.hypot(g.x - home.x, g.z - home.z)
        if (d > 320 || inLot(g, home.x + home.nx * 2, home.z + home.nz * 2, 3)) continue
        let fits = true
        for (let u = -W; u <= W && fits; u += W / 6) {
          // the road runs straight past the whole front
          const a = hallPoint(g, u, g.edge + 0.6)
          if (!world.isOnRoad(a.x, a.z, 0)) { fits = false; break }
          for (let z = HALL.setback; z >= -HALL.d - 0.5; z -= 3.3) {
            const p = hallPoint(g, u, z)
            if (!world.hasTile(p.x, p.z) || !world.reachable(p.x, p.z) || world.isOnRoad(p.x, p.z, 0.5) || world.inFuelArea(p.x, p.z, 1)
              || world.grid.deck.query(p.x, p.z, 4).length || world.grid.works.query(p.x, p.z, 3).length
              || world.grid.area.query(p.x, p.z, 1).some((o) => (o.solid || o.kind === 'water') && within(o.ring, p.x, p.z))) { fits = false; break }
          }
        }
        if (!fits) continue
        const mid = hallPoint(g, 0, -5)
        let built = 0 // real, mapped buildings in the way (m2)
        let filler = 0 // ...and houses the game put up itself along an empty street
        world.grid.building.query(mid.x, mid.z, 24).forEach((b) => {
          if (b.dead || !b.ring || !ringInLot(g, b.ring)) return
          if (b.id === home.building) built = 1e6
          else if (String(b.id).startsWith('in')) filler += overlapArea(b.ring)
          else built += overlapArea(b.ring)
        })
        if (built > 500) continue
        // (a lane too narrow to swing a car in from comes second)
        sites.push([built * 3 + filler * 0.05 + d * 0.5 + (road.half < 2.6 ? 40 : 0), g])
      }
    })
  })
  sites.sort((a, b) => a[0] - b[0])
  const tried = []
  for (const [, g] of sites) {
    if (tried.some((q) => Math.hypot(q.x - g.x, q.z - g.z) < 15)) continue
    if (ok(g)) return g
    tried.push(g)
    if (tried.length > 12) break
  }
  return null
}

// does a footprint reach onto the garage's ground (a corner on it, or lying right across it)
export function ringInLot(g, ring, pad = 0.4) {
  if (!g || !ring?.length || Math.abs(ring[0].x - g.x) > 150 || Math.abs(ring[0].z - g.z) > 150) return false
  return ring.some((p, i) => {
    const q = ring[(i + 1) % ring.length]
    const n = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / 2))
    for (let k = 0; k < n; k += 1) if (inLot(g, p.x + ((q.x - p.x) * k) / n, p.z + ((q.z - p.z) * k) / n, pad)) return true
    return false
  })
}

// Takes what stands on the plot off it: trees, street furniture, heaps, the stretch of a compound
// wall that crosses it. Along the footpath only what is in front of an opening goes. (Run again
// whenever more of the street has loaded.) Returns whether anything changed.
export function clearLot(world, g) {
  let changed = false
  const kill = (o) => { o.dead = true; changed = true }
  const inWay = (x, z) => {
    const p = local(g, x, z)
    if (Math.abs(p.u) > HALL.hw + 0.5 + flareAt(p.z) || p.z < -HALL.d - 0.5 || p.z > g.edge + 0.3) return false
    return p.z < HALL.setback - 0.5 || Math.abs(p.u) > HALL.open[0] - 1
  }
  const mid = hallPoint(g, 0, -4)
  world.grid.building.query(mid.x, mid.z, 26).forEach((b) => { if (!b.dead && ringInLot(g, b.ring)) kill(b) })
  ;['tree', 'lamp', 'sign'].forEach((name) => world.grid[name].query(mid.x, mid.z, 26).forEach((o) => { if (!o.dead && inWay(o.x, o.z)) kill(o) }))
  world.grid.fill.query(mid.x, mid.z, 34).forEach((o) => {
    if (o.dead || o === g || o.type === 'home' || o.type?.startsWith('fuel') || o.type?.startsWith('toll')) return
    if (o.type !== 'wall') { if (inWay(o.x ?? o.mx, o.z ?? o.mz)) kill(o); return }
    // the part of the wall on the plot: from k0 to k1 along it
    const a = local(g, o.ax, o.az)
    const b = local(g, o.bx, o.bz)
    let k0 = 0
    let k1 = 1
    const cut = (from, to, lo, hi) => {
      if (Math.abs(to - from) < 1e-6) { if (from < lo || from > hi) k1 = -1; return }
      const p = (lo - from) / (to - from)
      const q = (hi - from) / (to - from)
      k0 = Math.max(k0, Math.min(p, q))
      k1 = Math.min(k1, Math.max(p, q))
    }
    const side = HALL.hw + 0.4 + (Math.max(a.z, b.z) > 3 ? HALL.flare : 0)
    cut(a.u, b.u, -side, side)
    cut(a.z, b.z, -HALL.d - 0.4, g.edge)
    if (k1 <= k0) return
    kill(o)
    ;[[0, k0], [k1, 1]].forEach(([p, q]) => {
      const len = o.len * (q - p)
      if (len < 0.5) return
      const at = (k) => [o.ax + (o.bx - o.ax) * k, o.az + (o.bz - o.az) * k]
      const [ax, az] = at(p)
      const [bx, bz] = at(q)
      const piece = { ...o, ax, az, bx, bz, mx: (ax + bx) / 2, mz: (az + bz) / 2, len, dead: false }
      world.grid.fill.insertBox(piece, Math.min(ax, bx) - 1, Math.min(az, bz) - 1, Math.max(ax, bx) + 1, Math.max(az, bz) + 1)
    })
  })
  return changed
}

// the world's item for a site
export function makeGarageItem(site) {
  return {
    type: 'garage', ...site, far: true, len: HALL.hw * 2, current: null,
    shutters: [-1, 1].map((s) => ({ u: (s * (HALL.open[0] + HALL.open[1])) / 2, half: (HALL.open[1] - HALL.open[0]) / 2, open: 0, want: 0 })),
  }
}

// The shutters, every frame. at: [{ x, z }] - you, and your car if you left it. Returns true / false
// when one starts up / down (for its sound), else null.
export function stepShutters(g, at, dt) {
  let moved = null
  g.shutters.forEach((s) => {
    const p = hallPoint(g, s.u, 0)
    const d = Math.min(...at.map((o) => Math.hypot(o.x - p.x, o.z - p.z)))
    const want = d < OPEN_AT ? 1 : d > SHUT_AT ? 0 : s.want
    if (want !== s.want) { s.want = want; moved = want > 0.5 }
    if (s.open !== s.want) s.open = clamp(s.open + Math.sign(s.want - s.open) * 0.9 * dt, 0, 1)
  })
  return moved
}

// What stops a body of radius r at (x, z): push(x, z, half length, half depth) for each box near.
export function hallSolids(g, x, z, r, push) {
  const p = local(g, x, z)
  if (Math.abs(p.u) > HALL.hw + r || p.z > r || p.z < -HALL.d - r) return
  const box = (u0, u1, z0, z1) => {
    if (p.u < u0 - r || p.u > u1 + r || p.z < z0 - r || p.z > z1 + r) return
    const c = hallPoint(g, (u0 + u1) / 2, (z0 + z1) / 2)
    push(c.x, c.z, (u1 - u0) / 2, (z1 - z0) / 2)
  }
  PARTS.forEach(([u0, u1, y0, , z0, z1]) => { if (y0 < 0.6) box(u0, u1, z0, z1) })
  g.shutters.forEach((s) => { if (s.open < 0.6) box(s.u - s.half, s.u + s.half, -HALL.wall, 0) })
  BAYS.forEach((b) => { if (b.id !== g.current) box(b.u - b.hw, b.u + b.hw, b.z - b.len / 2, b.z + b.len / 2) })
}

// would a camera at (x, y, z) be in one of its walls, its roof or a shutter that is down
export function hallBlocks(g, x, z, y, r) {
  const p = local(g, x, z)
  if (y > HALL.h + 0.3 + r || Math.abs(p.u) > HALL.hw + 0.5 + r || p.z > 0.5 + r || p.z < -HALL.d - 0.5 - r) return false
  return PARTS.some(([u0, u1, y0, y1, z0, z1]) => p.u > u0 - r && p.u < u1 + r && y > y0 - r && y < y1 + r && p.z > z0 - r && p.z < z1 + r)
    || g.shutters.some((s) => Math.abs(p.u - s.u) < s.half && y > HALL.openH * s.open && y < HALL.openH && Math.abs(p.z + 0.1) < 0.1 + r)
}
