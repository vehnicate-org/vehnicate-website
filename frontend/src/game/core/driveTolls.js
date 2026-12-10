// Toll plazas, built properly instead of drawn from the map's raw pieces.
//
// The map marks a plaza with a row of toll-booth points across the road (and often a building
// for the canopy), and traces each toll lane as its own short link road fanning out from the
// carriageway and merging back. Drawn as they are, those give a jumble of crossing roads, a
// "building" standing in the traffic, and every car following the one road the graph prefers.
//
// So each plaza is laid out here, on the carriageway that runs through it:
//   - the road widens over a taper into parallel toll lanes and narrows again after them
//   - raised islands between the lanes, a booth on each lane's right (the driver's side)
//   - a canopy over the booth line with a lane signal over every lane
//   - a boom barrier per lane that lifts after a moment's FASTag read, then drops behind you
//   - traffic spreads over the lanes (shortest queue first) and waits at a closed boom
// The map's toll link roads, the canopy building and anything else standing in the plaza go.

export const LANE_W = 3.3
export const ISLAND_W = 1.8
export const ISLAND_A0 = -16 // islands run along the road from here (booth line = 0) ...
export const ISLAND_A1 = 8 // ... to here
const FLAT_A0 = -22 // full width from here ...
const FLAT_A1 = 14 // ... to here
export const BOOM_A = 3 // the boom arms, just past the booth windows
export const CANOPY_A = 7 // canopy half-length along the road
export const CANOPY_Y0 = 6.2
export const CANOPY_Y1 = 7.3
const SEED_JOIN = 150 // booth points this close belong to one plaza
const LINK_REACH = 260 // toll link roads wholly within this of a plaza are its lanes

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const smooth = (t) => t * t * (3 - 2 * t)
const approach = (v, target, step) => (v < target ? Math.min(target, v + step) : Math.max(target, v - step))

function distToSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax
  const dz = bz - az
  const len2 = dx * dx + dz * dz || 1e-9
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1)
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t))
}

/* ---------------------------------------------------------------- finding plazas */

// Notes the toll-booth points among a batch of map elements (before its roads are added, so the
// plaza's own link roads can be left out as they arrive).
export function noteTollPoints(world, elements) {
  const found = []
  elements.forEach((e) => {
    const t = e.tags
    if (!t) return
    if (e.type === 'node' && t.barrier === 'toll_booth' && Number.isFinite(e.lat)) found.push(world.toWorld(e))
    else if (e.type === 'way' && Array.isArray(e.geometry) && e.geometry.length
      && (t.barrier === 'toll_booth' || (t.building && /toll\s*(plaza|gate|booth)/i.test(t.name || '')))) {
      let x = 0
      let z = 0
      e.geometry.forEach((g) => { const p = world.toWorld(g); x += p.x / e.geometry.length; z += p.z / e.geometry.length })
      found.push({ x, z })
    }
  })
  if (!found.length) return
  world.tollSeeds ||= []
  found.forEach((p) => {
    const key = `${Math.round(p.x)},${Math.round(p.z)}`
    let seed = world.tollSeeds.find((s) => Math.hypot(s.x - p.x, s.z - p.z) < SEED_JOIN)
    if (!seed) {
      seed = { id: world.tollSeeds.length + 1, x: p.x, z: p.z, points: [], keys: new Set(), sides: new Set(), links: [] }
      world.tollSeeds.push(seed)
    }
    if (seed.keys.has(key)) return
    seed.keys.add(key)
    seed.points.push(p)
    seed.x = seed.points.reduce((s, q) => s + q.x, 0) / seed.points.length
    seed.z = seed.points.reduce((s, q) => s + q.z, 0) / seed.points.length
  })
}

// The plaza whose own lane roads (or the stubs joining them) this is, if any: the plaza
// replaces them.
function plazaOf(world, road) {
  if (!world.tollSeeds?.length || !/_link$/.test(road.hw || '')) return null
  const reach = road.toll ? LINK_REACH : road.length < 45 ? 90 : 0
  if (!reach) return null
  return world.tollSeeds.find((seed) => road.pts.every((p) => Math.hypot(p.x - seed.x, p.z - seed.z) < reach)) || null
}
const linkInfo = (road) => ({
  first: road.first, last: road.last, a: road.pts[0], b: road.pts[road.pts.length - 1],
  pts: road.pts.map((p) => ({ x: p.x, z: p.z })), oneway: road.oneway, reverse: road.reverse, lane: !!road.toll,
})

// How close a road (or noted link) comes to the plaza's booths.
function boothDistance(seed, pts) {
  let d = Infinity
  for (let i = 0; i + 1 < pts.length; i += 1) {
    seed.points.forEach((p) => { d = Math.min(d, distToSegment(p.x, p.z, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z)) })
  }
  return d
}

// Plazas mapped lane by lane: the carriageway splits into several parallel one-lane toll roads
// (ordinary trunk or primary ways, not links) through the booths and joins up again after them.
// Those lane roads, when a direction has two or more of them side by side.
function laneFan(seed, roads) {
  const groups = []
  roads.forEach((road) => {
    if (road.dropped || !road.toll || !road.oneway || road.elevated || /_link$/.test(road.hw || '')) return
    if (!road.pts.every((p) => Math.hypot(p.x - seed.x, p.z - seed.z) < LINK_REACH)) return
    if (boothDistance(seed, road.pts) > 12) return
    const a = road.pts[0]
    const b = road.pts[road.pts.length - 1]
    const sign = road.reverse ? -1 : 1
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1
    const dir = { x: ((b.x - a.x) * sign) / len, z: ((b.z - a.z) * sign) / len }
    // where it runs sideways of the plaza centre (lanes side by side differ in this)
    let best = Infinity
    let lateral = 0
    road.pts.forEach((p) => {
      const d = Math.hypot(p.x - seed.x, p.z - seed.z)
      if (d < best) { best = d; lateral = (p.x - seed.x) * dir.z - (p.z - seed.z) * dir.x }
    })
    let g = groups.find((o) => o.dir.x * dir.x + o.dir.z * dir.z > 0.8)
    if (!g) { g = { dir, roads: [], laterals: [] }; groups.push(g) }
    g.roads.push(road)
    if (!g.laterals.some((l) => Math.abs(l - lateral) < 2)) g.laterals.push(lateral)
  })
  const fan = new Set()
  groups.forEach((g) => { if (g.laterals.length >= 2) g.roads.forEach((road) => fan.add(road)) })
  return fan
}

// For World.addRoad: true when the road is a plaza's lane as mapped (noted as one of its lanes,
// and left out).
export function isPlazaLink(world, road) {
  const seed = plazaOf(world, road)
  if (!seed) return false
  seed.links.push(linkInfo(road))
  return true
}

// Takes a road out of the world entirely (surface, furniture, graph, traffic on it).
function dropRoad(world, road, seed) {
  if (road.dropped) return
  road.dropped = true
  road.driven = false
  seed?.links.push(linkInfo(road))
  const names = ['dash', 'lamp', 'pothole', 'bump', 'barrier', 'sign', 'works', 'marking', 'deckLamp']
  road.segs.forEach((seg) => {
    seg.dead = true
    names.forEach((name) => {
      world.grid[name]?.query(seg.mx, seg.mz, seg.len / 2 + (road.curb || road.half) + 4).forEach((item) => { if (item.road === road) item.dead = true })
    })
  })
  world.grid.deck.query(road.pts[0].x, road.pts[0].z, road.length + 10).forEach((seg) => { if (seg.road === road) seg.dead = true })
  road.pts.forEach((p) => {
    if (!p.node) return
    const list = world.nodeRoads.get(p.node)
    if (list) world.nodeRoads.set(p.node, list.filter((e) => e.road !== road))
  })
  world.elevatedPool?.delete(road.id)
  world.traffic?.vehicles?.forEach((v) => { if (v.road === road) v.gone = true })
}

/* ---------------------------------------------------------------- laying a plaza out */

// Builds whatever plazas (or sides of them) the roads loaded so far allow. Called after every
// batch of map data: a carriageway arriving with a later tile gets its side then.
export function buildTollPlazas(world) {
  if (!world.tollSeeds?.length) return
  world.tollSides ||= []
  // whatever a later tile brought onto a plaza already laid out makes way for it too
  world.tollSides.forEach((side) => clearZone(world, side))
  world.tollSeeds.forEach((seed) => {
    // the plaza's own lane roads go (including any that came in before its booths did)
    const near = new Set()
    world.grid.road.query(seed.x, seed.z, LINK_REACH).forEach((seg) => { if (!seg.v && !seg.dead) near.add(seg.road) })
    const fan = laneFan(seed, near)
    near.forEach((road) => { if (!road.dropped && (fan.has(road) || plazaOf(world, road) === seed)) dropRoad(world, road, seed) })
    connectAcross(world, seed)

    // the carriageways through it: a booth stands on or right beside them (the service roads
    // alongside, which skirt the plaza, have none); toll-tagged ones where the map says so
    const through = []
    world.grid.road.query(seed.x, seed.z, 80).forEach((seg) => {
      const road = seg.road
      if (seg.v || seg.dead || road.dropped || road.elevated || road.priority < 3) return
      let d = Infinity
      seed.points.forEach((p) => { d = Math.min(d, distToSegment(p.x, p.z, seg.ax, seg.az, seg.bx, seg.bz)) })
      if (d > road.half + 8) return
      const prev = through.find((o) => o.road === road)
      if (prev && prev.d <= d) return
      if (prev) through.splice(through.indexOf(prev), 1)
      through.push({ road, seg, d })
    })
    if (through.some((o) => o.road.toll)) through.splice(0, through.length, ...through.filter((o) => o.road.toll))
    through.sort((a, b) => a.d - b.d)
    through.forEach(({ road, seg }) => {
      const dirs = road.oneway ? [road.reverse ? -1 : 1] : [1, -1]
      dirs.forEach((dir) => {
        const key = `${road.id}:${dir}`
        if (seed.sides.has(key)) return
        const tx = seg.ux * dir
        const tz = seg.uz * dir
        // the same carriageway in another piece
        if (world.tollSides.some((s) => s.seed === seed.id && s.tx * tx + s.tz * tz > 0.95 && Math.abs((s.ox - seg.ax) * s.rx + (s.oz - seg.az) * s.rz) < 3)) {
          seed.sides.add(key)
          return
        }
        const side = layoutSide(world, seed, road, seg, dir)
        seed.sides.add(key)
        if (!side) return
        world.tollSides.push(side)
        placeSide(world, side)
      })
    })
  })
}

// Where a plaza's lanes were the only way through (the carriageway stops at the first fork and
// starts again after the merge), one straight connecting road stands in for them.
function connectAcross(world, seed) {
  if (!seed.links.length || seed.connected) return
  const groups = []
  // only the lanes through the booths count (not the short U-turn cuts across the plaza ends)
  seed.links.filter((l) => l.lane || (l.pts && boothDistance(seed, l.pts) < 15)).forEach((l) => {
    const sign = l.oneway && l.reverse ? -1 : 1
    const from = sign > 0 ? l.a : l.b
    const to = sign > 0 ? l.b : l.a
    const ux = to.x - from.x
    const uz = to.z - from.z
    const len = Math.hypot(ux, uz) || 1
    const dir = { x: ux / len, z: uz / len }
    let g = groups.find((o) => o.dir.x * dir.x + o.dir.z * dir.z > 0.6)
    if (!g) { g = { dir, starts: [], ends: [] }; groups.push(g) }
    g.starts.push({ node: sign > 0 ? l.first : l.last, p: from })
    g.ends.push({ node: sign > 0 ? l.last : l.first, p: to })
  })
  let done = true
  groups.forEach((g) => {
    const proj = (p) => (p.x - seed.x) * g.dir.x + (p.z - seed.z) * g.dir.z
    const up = g.starts.reduce((a, b) => (proj(b.p) < proj(a.p) ? b : a))
    const down = g.ends.reduce((a, b) => (proj(b.p) > proj(a.p) ? b : a))
    if (!up.node || !down.node || up.node === down.node || proj(down.p) - proj(up.p) < 30) return
    // a road that still runs across the booth line this way: nothing to do
    const rx = g.dir.z
    const rz = -g.dir.x
    const crosses = [...new Set(world.grid.road.query(seed.x, seed.z, 50).map((s) => s))].some((s) => {
      if (s.v || s.dead || s.road.dropped || s.road.priority < 4) return false
      const along = s.ux * g.dir.x + s.uz * g.dir.z
      const forward = s.road.oneway ? (s.road.reverse ? -along : along) : Math.abs(along)
      if (forward < 0.7) return false
      const a0 = (s.ax - seed.x) * g.dir.x + (s.az - seed.z) * g.dir.z
      const a1 = (s.bx - seed.x) * g.dir.x + (s.bz - seed.z) * g.dir.z
      if (Math.sign(a0) === Math.sign(a1)) return false
      const l0 = (s.ax - seed.x) * rx + (s.az - seed.z) * rz
      return Math.abs(l0) < 40
    })
    if (crosses) return
    const joined = (node) => (world.nodeRoads.get(node) || []).find((e) => !e.road.dropped)?.road
    const before = joined(up.node)
    const after = joined(down.node)
    if (!before || !after) { done = false; return } // the carriageway either side isn't loaded yet
    const ll = (p) => world.toLatLon(p.x, p.z)
    const road = world.addRoad({
      type: 'way',
      id: `toll${seed.id}_${up.node}_${down.node}`,
      tags: { highway: before.hw.replace(/_link$/, ''), oneway: 'yes', lanes: String(before.lanes || 3), toll: 'yes', name: before.name || '' },
      nodes: [up.node, down.node],
      geometry: [ll(up.p), ll(down.p)],
    })
    if (road && !road.placed) world.placeGround(road)
  })
  seed.connected = done
}

function layoutSide(world, seed, road, seg, dir) {
  const tx = seg.ux * dir
  const tz = seg.uz * dir
  const rx = tz // right of the travel direction
  const rz = -tx
  // origin: on the carriageway's centre line, level with the booth row
  const along = (seed.x - seg.ax) * seg.ux + (seed.z - seg.az) * seg.uz
  const bx = seg.ax + seg.ux * along
  const bz = seg.az + seg.uz * along
  const h0 = road.half
  const inner = road.oneway ? h0 : 0 // the median-side (right-hand) edge stays put
  const baseW = road.oneway ? 2 * h0 : h0
  // lanes: one per toll link going this way (plus the carriageway's own), or one per booth on
  // this side of the median, but at least one more than the road has
  // (counted where they cross the booth row: a lane mapped in two pieces is still one lane)
  const crossings = []
  let uncounted = 0
  seed.links.forEach((l) => {
    if (!l.lane) return
    const sign = l.oneway && l.reverse ? -1 : 1
    const ux = (l.b.x - l.a.x) * sign
    const uz = (l.b.z - l.a.z) * sign
    if ((ux * tx + uz * tz) / (Math.hypot(ux, uz) || 1) <= 0.6) return
    if (!l.pts) { uncounted += 1; return }
    for (let i = 0; i + 1 < l.pts.length; i += 1) {
      const p = l.pts[i]
      const q = l.pts[i + 1]
      const a0 = (p.x - bx) * tx + (p.z - bz) * tz
      const a1 = (q.x - bx) * tx + (q.z - bz) * tz
      if ((a0 > 0) === (a1 > 0) || a0 === a1) continue
      const f = a0 / (a0 - a1)
      const r = (p.x + (q.x - p.x) * f - bx) * rx + (p.z + (q.z - p.z) * f - bz) * rz
      if (!crossings.some((c) => Math.abs(c - r) < 2)) crossings.push(r)
    }
  })
  // the carriageway itself is a lane too, unless it is the stand-in for lanes mapped one by one
  const own = String(road.id).startsWith('toll') ? 0 : 1
  const links = crossings.length + uncounted ? crossings.length + uncounted + own : 0
  const booths = seed.points.filter((p) => {
    const r = (p.x - bx) * rx + (p.z - bz) * rz
    return r <= inner + 1.5 && r > inner - 45
  })
  let n = Math.max(links, booths.length, Math.ceil(baseW / LANE_W) + 1)
  n = clamp(n, 3, 7)
  // room to the left before another road's tarmac
  let room = 45
  for (let l = inner - baseW - 0.5; l > inner - 45; l -= 1) {
    const hit = [-12, 0, 12].some((a) => {
      const px = bx + tx * a + rx * l
      const pz = bz + tz * a + rz * l
      return world.grid.road.query(px, pz, 14).some((s) => !s.v && !s.dead && s.road !== road && !s.road.dropped
        && distToSegment(px, pz, s.ax, s.az, s.bx, s.bz) <= s.road.half + 0.5)
    })
    if (hit) { room = inner - l - 1; break }
  }
  // islands narrow (down to 1.2 m) before a lane is given up
  const fits = (k, isl) => k * LANE_W + (k + 1) * isl <= room
  while (n > 2 && !fits(n, 1.2)) n -= 1
  if (!fits(n, 1.2)) return null
  const isl = clamp((room - n * LANE_W) / (n + 1), 1.2, ISLAND_W)
  const W = n * LANE_W + (n + 1) * isl
  const Lt = clamp(30 + (W - baseW) * 3.2, 45, 100)
  // the tapers stop short of a junction with another road either side
  let aStart = FLAT_A0 - Lt
  let aEnd = FLAT_A1 + Lt
  world.grid.road.query(bx, bz, 160).forEach((sg) => {
    if (sg.v || sg.dead) return
    ;[sg.road.pts[sg.i], sg.road.pts[sg.i + 1]].forEach((p) => {
      if (!p?.node) return
      const list = world.nodeRoads.get(p.node) || []
      if (!list.some((e) => !e.road.dropped && (e.road.name !== road.name || e.road.priority < 3 || /_link$/.test(e.road.hw)) && e.road !== road)) return
      const a = (p.x - bx) * tx + (p.z - bz) * tz
      const r = (p.x - bx) * rx + (p.z - bz) * rz
      if (Math.abs(r) > h0 + 6) return
      if (a > FLAT_A1 + 8) aEnd = Math.min(aEnd, a - 6)
      else if (a < FLAT_A0 - 8) aStart = Math.max(aStart, a + 6)
    })
  })
  aEnd = Math.max(aEnd, FLAT_A1 + 20)
  aStart = Math.min(aStart, FLAT_A0 - 20)
  const side = {
    id: `${seed.id}:${road.id}:${dir}`, seed: seed.id, road,
    ox: bx, oz: bz, tx, tz, rx, rz, inner, baseW, W, n, Lt,
    LtIn: FLAT_A0 - aStart, LtOut: aEnd - FLAT_A1,
    aStart, aEnd,
    isl,
    laneC: Array.from({ length: n }, (_, k) => inner - isl - LANE_W / 2 - k * (LANE_W + isl)),
    islandC: Array.from({ length: n + 1 }, (_, j) => inner - isl / 2 - j * (LANE_W + isl)),
    booms: [], count: new Array(n).fill(0),
    asphalt: road.asphaltRgb || [86, 88, 89],
  }
  side.reach = Math.max(-side.aStart, side.aEnd) + W + 10
  return side
}

// How far into the full plaza width the road is at `a` metres along (0..1).
export function tollWiden(side, a) {
  if (a < FLAT_A0) return smooth(clamp((a - side.aStart) / side.LtIn, 0, 1))
  if (a > FLAT_A1) return smooth(clamp((side.aEnd - a) / side.LtOut, 0, 1))
  return 1
}
const outerAt = (side, a) => side.inner - (side.baseW + (side.W - side.baseW) * tollWiden(side, a))

// The world point `a` along, `r` to the right of the side's origin.
const at = (side, a, r) => ({ x: side.ox + side.tx * a + side.rx * r, z: side.oz + side.tz * a + side.rz * r })

function placeSide(world, side) {
  const { tx, tz } = side
  clearZone(world, side)

  // the widened carriageway, laid in 6 m strips with the road's own tarmac
  for (let a = side.aStart; a < side.aEnd; a += 6) {
    const b = Math.min(side.aEnd, a + 6.2)
    const p = [at(side, a, side.inner + 0.3), at(side, b, side.inner + 0.3), at(side, b, outerAt(side, b) - 0.4), at(side, a, outerAt(side, a) - 0.4)]
    const c = at(side, (a + b) / 2, (side.inner + outerAt(side, a)) / 2)
    const item = { type: 'apron', p: p.flatMap((q) => [q.x, 0, q.z]), x: c.x, z: c.z, r: Math.max(8, side.W / 2 + 4), rgb: side.asphalt, toll: true }
    world.grid.toll.insertBox(item, c.x - item.r, c.z - item.r, c.x + item.r, c.z + item.r)
  }

  const mark = (pts, rgb) => {
    const xs = pts.map((q) => q.x)
    const zs = pts.map((q) => q.z)
    const x = xs.reduce((s, v) => s + v, 0) / xs.length
    const z = zs.reduce((s, v) => s + v, 0) / zs.length
    const r = Math.max(...pts.map((q) => Math.hypot(q.x - x, q.z - z))) + 0.5
    world.grid.marking.insertBox({ p: pts.flatMap((q) => [q.x, 0.013, q.z]), x, z, r, rgb, toll: true }, x - r, z - r, x + r, z + r)
  }
  const stripe = (a0, a1, latOf, w, rgb) => {
    for (let a = a0; a < a1; a += 5) {
      const b = Math.min(a1, a + 5.1)
      const la = latOf(a)
      const lb = latOf(b)
      mark([at(side, a, la - w / 2), at(side, b, lb - w / 2), at(side, b, lb + w / 2), at(side, a, la + w / 2)], rgb)
    }
  }
  const WHITE = [238, 236, 228]
  const YELLOW = [236, 192, 40]
  // edge lines down both sides
  stripe(side.aStart + 4, side.aEnd - 4, (a) => outerAt(side, a) + 0.35, 0.15, WHITE)
  stripe(side.aStart + 4, side.aEnd - 4, () => side.inner - 0.35, 0.15, WHITE)
  // lane lines fanning out to the island noses, and back in after them
  const fan = (j) => (a) => side.inner - (side.inner - side.islandC[j]) * ((outerAt(side, a) - side.inner) / (-side.W))
  for (let j = 1; j < side.n; j += 1) {
    stripe(FLAT_A0 - side.LtIn * 0.55, ISLAND_A0, fan(j), 0.15, WHITE)
    stripe(ISLAND_A1, FLAT_A1 + side.LtOut * 0.55, fan(j), 0.15, WHITE)
  }
  // yellow rumble bars across the approach, and a stop line in each lane by its booth
  for (let a = side.aStart + 12; a < FLAT_A0 - 6; a += 6) {
    const o = outerAt(side, a) + 0.5
    mark([at(side, a, o), at(side, a + 0.45, o), at(side, a + 0.45, side.inner - 0.5), at(side, a, side.inner - 0.5)], YELLOW)
  }
  side.laneC.forEach((c) => {
    mark([at(side, -2.6, c - LANE_W / 2), at(side, -2.2, c - LANE_W / 2), at(side, -2.2, c + LANE_W / 2), at(side, -2.6, c + LANE_W / 2)], WHITE)
  })

  // islands (each with its booth for the lane to its left), canopy columns, booms
  const mid = (ISLAND_A0 + ISLAND_A1) / 2
  const hu = (ISLAND_A1 - ISLAND_A0) / 2
  side.islandC.forEach((c, j) => {
    const p = at(side, mid, c)
    const item = {
      type: 'tollIsland', x: p.x, z: p.z, ux: tx, uz: tz, hu, hn: side.isl / 2 - 0.05,
      booth: j < side.n ? -mid : null, cols: [-CANOPY_A + 0.8 - mid, CANOPY_A - 0.8 - mid], len: hu * 2, far: true, toll: true,
    }
    world.grid.fill.insertBox(item, p.x - hu - 2, p.z - hu - 2, p.x + hu + 2, p.z + hu + 2)
  })
  side.laneC.forEach((c, k) => {
    const pivotR = side.islandC[k] - side.isl / 2 + 0.25 // on the lane side of its right-hand island
    const p = at(side, BOOM_A, pivotR)
    const boom = {
      type: 'tollBoom', x: p.x, z: p.z, ux: tx, uz: tz, rx: side.rx, rz: side.rz, armLen: LANE_W - 0.15,
      open: 0, opening: false, wait: 0, need: 1.3 + Math.random() * 1.2, clearT: 0, k, len: 4, toll: true,
    }
    side.booms.push(boom)
    world.grid.fill.insertBox(boom, p.x - 5, p.z - 5, p.x + 5, p.z + 5)
  })
  // the canopy, in a piece over each lane (so it sorts with the cars under it), and the edges
  const pieces = []
  const left = outerAt(side, 0) + 0.2
  const right = side.inner + 0.6
  side.laneC.forEach((c, k) => pieces.push({ r0: c - LANE_W / 2 - side.isl / 2, r1: c + LANE_W / 2 + side.isl / 2, k }))
  pieces[0].r1 = right
  pieces[pieces.length - 1].r0 = left
  const middle = Math.floor(side.n / 2)
  pieces.forEach((pc) => {
    const p = at(side, 0, (pc.r0 + pc.r1) / 2)
    const hn = (pc.r1 - pc.r0) / 2
    const item = {
      type: 'tollCanopy', x: p.x, z: p.z, ux: tx, uz: tz, hu: CANOPY_A, hn, boom: side.booms[pc.k],
      title: pc.k === middle, laneN: side.laneC[pc.k] - (pc.r0 + pc.r1) / 2, len: Math.max(CANOPY_A, hn) * 2, far: true, toll: true,
    }
    world.grid.fill.insertBox(item, p.x - 10, p.z - 10, p.x + 10, p.z + 10)
  })
  // the board on the approach
  const sa = side.aStart - 30
  const sp = at(side, sa, outerAt(side, sa) - 2.2)
  world.grid.fill.insertBox({ type: 'tollSign', x: sp.x, z: sp.z, ux: tx, uz: tz, rx: side.rx, rz: side.rz, len: 6, far: true, toll: true }, sp.x - 4, sp.z - 4, sp.x + 4, sp.z + 4)
}

// Is (x, z) on a plaza (within pad metres of its edge)?
export function inTollZone(world, x, z, pad = 0) {
  const sides = world.tollSides
  if (!sides?.length) return false
  return sides.some((s) => {
    if (Math.abs(x - s.ox) > s.reach + pad || Math.abs(z - s.oz) > s.reach + pad) return false
    const a = (x - s.ox) * s.tx + (z - s.oz) * s.tz
    if (a < s.aStart - pad || a > s.aEnd + pad) return false
    const r = (x - s.ox) * s.rx + (z - s.oz) * s.rz
    return r <= s.inner + pad && r >= outerAt(s, clamp(a, s.aStart, s.aEnd)) - pad
  })
}

// Everything that stood where the plaza now is makes way for it (the canopy traced as a building,
// lamps and the median down the middle of the old road, bushes, the road's own lane dashes).
function clearZone(world, side) {
  const R = side.reach
  const inside = (x, z, pad = 0) => {
    const a = (x - side.ox) * side.tx + (z - side.oz) * side.tz
    if (a < side.aStart - pad || a > side.aEnd + pad) return false
    const r = (x - side.ox) * side.rx + (z - side.oz) * side.rz
    return r <= side.inner + pad && r >= outerAt(side, clamp(a, side.aStart, side.aEnd)) - pad
  }
  world.grid.building.query(side.ox, side.oz, R).forEach((b) => { if (inside(b.x, b.z, Math.min(b.r || 0, 8))) b.dead = true })
  ;['tree', 'lamp', 'sign', 'signal'].forEach((name) => world.grid[name].query(side.ox, side.oz, R).forEach((o) => { if (inside(o.x, o.z, 0.5)) o.dead = true }))
  world.grid.barrier.query(side.ox, side.oz, R).forEach((o) => { if (inside(o.mx, o.mz, -0.2)) o.dead = true })
  world.grid.dash.query(side.ox, side.oz, R).forEach((o) => { if (inside(o.x, o.z, 0)) o.dead = true })
  world.grid.marking.query(side.ox, side.oz, R).forEach((o) => { if (!o.toll && inside(o.x, o.z, 0)) o.dead = true })
  world.grid.fill.query(side.ox, side.oz, R).forEach((o) => { if (!o.toll && o.type !== 'home' && inside(o.mx ?? o.x, o.mz ?? o.z, 0.5)) o.dead = true })
}

/* ---------------------------------------------------------------- traffic through a plaza */

// The lateral offset (right of travel, from the path's centre line) a vehicle should hold here,
// given its usual one: inside a plaza it eases over into its toll lane and back out after.
// seg/f: where it is on its path. Probe copies (look-ahead) never take a lane for real.
export function tollLateral(world, agent, seg, f, base) {
  const sides = world.tollSides
  if (!sides?.length) return base
  const px = seg.a.x + (seg.b.x - seg.a.x) * f
  const pz = seg.a.z + (seg.b.z - seg.a.z) * f
  for (const side of sides) {
    if (Math.abs(px - side.ox) > side.reach || Math.abs(pz - side.oz) > side.reach) continue
    if (seg.ux * side.tx + seg.uz * side.tz < 0.8) continue
    const a = (px - side.ox) * side.tx + (pz - side.oz) * side.tz
    if (a < side.aStart || a > side.aEnd) continue
    const rPath = (px - side.ox) * side.rx + (pz - side.oz) * side.rz
    if (rPath > side.inner + 2.5 || rPath < side.inner - side.baseW - 2.5) continue
    let k = agent.tollSide === side.id ? agent.tollK : -1
    if (k < 0) {
      k = chooseLane(side, rPath + base, agent)
      if (!agent.probe) { agent.tollSide = side.id; agent.tollK = k; side.count[k] += 1 }
    }
    const now = rPath + base
    return base + (side.laneC[k] - now) * tollWiden(side, a)
  }
  if (!agent.probe && agent.tollSide) { agent.tollSide = null; agent.tollK = -1 }
  return base
}

function chooseLane(side, r, agent) {
  let best = 0
  let bestScore = Infinity
  side.laneC.forEach((c, k) => {
    // the shortest queue first; nearness only breaks ties (plus a little whim)
    let score = side.count[k] + Math.abs(c - r) / 18 + Math.random() * 0.25
    if (agent.type?.len > 6 && k === side.n - 1) score -= 1.1 // lorries and buses keep to the outside
    if (score < bestScore) { bestScore = score; best = k }
  })
  return best
}

const sideById = (world, id) => world.tollSides?.find((s) => s.id === id)

// Distance a vehicle may still roll before its lane's boom (Infinity when the boom is up or
// it's through). In the same terms as Traffic.gapAhead.
export function tollGap(world, v) {
  if (!v.tollSide || v.tollK < 0) return Infinity
  const side = sideById(world, v.tollSide)
  const boom = side?.booms[v.tollK]
  if (!boom || boom.open > 0.92) return Infinity
  const a = (v.x - side.ox) * side.tx + (v.z - side.oz) * side.tz
  const d = BOOM_A - 0.8 - (a + v.type.len / 2)
  if (d < -0.6) return Infinity
  return Math.max(0, d) + 2.2
}

// The booms: one lifts once someone has waited at it for the FASTag read (the player too) and
// drops again once its lane is clear. The queue counts used to share out the lanes.
export function updateTolls(world, traffic, car, dt) {
  const sides = world.tollSides
  if (!sides?.length) return
  sides.forEach((side) => {
    if (Math.abs(car.x - side.ox) > 500 || Math.abs(car.z - side.oz) > 500) return
    side.count.fill(0)
    const waiting = new Array(side.n).fill(false)
    const busy = new Array(side.n).fill(false)
    const look = (x, z, half, speed, k) => {
      const a = (x - side.ox) * side.tx + (z - side.oz) * side.tz
      const front = a + half
      const d = BOOM_A - front
      if (d > -0.5 && d < 4 && speed < 1.3) waiting[k] = true
      if (front > BOOM_A - 2.5 && a - half < BOOM_A + 1.5) busy[k] = true
      return a
    }
    traffic.vehicles.forEach((v) => {
      if (v.tollSide !== side.id || v.tollK < 0) return
      const a = look(v.x, v.z, v.type.len / 2, v.speed, v.tollK)
      if (a < BOOM_A + 1) side.count[v.tollK] += 1
    })
    // the player, in whichever lane they're in, facing through
    if (car.x !== undefined && (-Math.sin(car.heading)) * side.tx + Math.cos(car.heading) * side.tz > 0.5) {
      const r = (car.x - side.ox) * side.rx + (car.z - side.oz) * side.rz
      const k = side.laneC.findIndex((c) => Math.abs(r - c) < LANE_W / 2 + 0.7)
      if (k >= 0) {
        const a = (car.x - side.ox) * side.tx + (car.z - side.oz) * side.tz
        const d = BOOM_A - (a + 2.2)
        if (d > -0.5 && d < 9 && Math.abs(car.speed) < 22) waiting[k] = true
        if (a + 2.2 > BOOM_A - 2.5 && a - 2.2 < BOOM_A + 1.5) busy[k] = true
        if (a < BOOM_A + 1 && a > side.aStart) side.count[k] += 1
      }
    }
    side.booms.forEach((boom, k) => {
      if (boom.opening) {
        boom.clearT = busy[k] || waiting[k] ? 0 : boom.clearT + dt
        if (boom.clearT > 1.2) boom.opening = false
      } else if (busy[k] && boom.open > 0.05) {
        boom.opening = true // never down onto a car
      } else if (waiting[k] && boom.open < 0.02) {
        boom.wait += dt
        if (boom.wait > boom.need) {
          boom.opening = true
          boom.wait = 0
          boom.clearT = 0
          boom.need = 1.1 + Math.random() * 1.5
        }
      } else if (!waiting[k]) boom.wait = Math.max(0, boom.wait - dt)
      boom.open = approach(boom.open, boom.opening ? 1 : 0, dt / (boom.opening ? 1.1 : 1.6))
    })
  })
}

// Solid parts of a plaza for a body of radius r (used by World.collideCircle's box pusher).
export function tollSolid(item, pushFromBox) {
  if (item.type === 'tollIsland') { pushFromBox(item.x, item.z, item.ux, item.uz, item.hu, item.hn); return true }
  if (item.type === 'tollBoom') {
    if (item.open < 0.55) {
      const half = item.armLen / 2
      pushFromBox(item.x - item.rx * half, item.z - item.rz * half, item.ux, item.uz, 0.12, half)
    }
    return true
  }
  if (item.type === 'tollSign') {
    pushFromBox(item.x + item.rx * 2.2, item.z + item.rz * 2.2, item.ux, item.uz, 0.15, 0.15)
    pushFromBox(item.x - item.rx * 2.2, item.z - item.rz * 2.2, item.ux, item.uz, 0.15, 0.15)
    return true
  }
  return item.type === 'tollCanopy'
}
