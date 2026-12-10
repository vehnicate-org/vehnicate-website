// Directions in the driving game: the shortest drive along the game's own roads (one-way streets
// respected, nothing outside the explored hexagons), then turn-by-turn guidance as you drive it.

const canTravel = (road, dir) => !road.oneway || (dir > 0) === !road.reverse
const usable = (road, i) => road.driven !== false && !road.pts[i]?.out && !road.pts[i + 1]?.out
const keyOf = (road, i) => road.pts[i].node || `${road.id}:${i}`

// The road graph, built once per world (and again when more of the city has loaded).
export function graphOf(world) {
  const roads = new Set()
  world.nodeRoads.forEach((list) => list.forEach(({ road }) => roads.add(road)))
  if (world.routeGraph && world.routeGraph.size === roads.size) return world.routeGraph
  const nodes = new Map() // key -> { x, z, out: [[key, metres]] }
  const node = (road, i) => {
    const k = keyOf(road, i)
    let n = nodes.get(k)
    if (!n) { n = { k, x: road.pts[i].x, z: road.pts[i].z, out: [] }; nodes.set(k, n) }
    return n
  }
  roads.forEach((road) => {
    if (road.elevated && road.placed === false) return
    for (let i = 0; i < road.pts.length - 1; i += 1) {
      if (!usable(road, i)) continue
      const a = node(road, i)
      const b = node(road, i + 1)
      const len = Math.hypot(b.x - a.x, b.z - a.z)
      // small roads cost a little more, so directions prefer the main roads like people do
      const cost = len * (road.priority >= 4 ? 1 : road.priority >= 2 ? 1.15 : 1.35)
      if (canTravel(road, 1)) a.out.push([b.k, cost, road])
      if (canTravel(road, -1)) b.out.push([a.k, cost, road])
    }
  })
  world.routeGraph = { nodes, size: roads.size }
  return world.routeGraph
}

// The nearest usable stretch of road to a point: { seg, x, z, d }
export function snap(world, x, z, radius = 60) {
  let best = null
  world.grid.road.query(x, z, radius).forEach((seg) => {
    if (seg.v || !usable(seg.road, seg.i)) return
    const along = Math.max(0, Math.min(seg.len, (x - seg.ax) * seg.ux + (z - seg.az) * seg.uz))
    const px = seg.ax + seg.ux * along
    const pz = seg.az + seg.uz * along
    const d = Math.hypot(px - x, pz - z) - (seg.road.elevated ? 3 : 0)
    if (!best || d < best.d) best = { seg, x: px, z: pz, d }
  })
  return best
}

class Heap {
  constructor() { this.a = [] }
  push(item) {
    const a = this.a
    a.push(item)
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (a[p][0] <= a[i][0]) break
      ;[a[p], a[i]] = [a[i], a[p]]
      i = p
    }
  }
  pop() {
    const a = this.a
    const top = a[0]
    const last = a.pop()
    if (a.length) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = i * 2 + 1
        const r = l + 1
        let m = i
        if (l < a.length && a[l][0] < a[m][0]) m = l
        if (r < a.length && a[r][0] < a[m][0]) m = r
        if (m === i) break
        ;[a[m], a[i]] = [a[i], a[m]]
        i = m
      }
    }
    return top
  }
  get size() { return this.a.length }
}

// Finds the drive from (fx, fz) to (tx, tz). Returns { pts: [{x, z}], length } or null.
export function findRoute(world, fx, fz, tx, tz) {
  const { nodes } = graphOf(world)
  const from = snap(world, fx, fz, 40)
  const to = snap(world, tx, tz, 250)
  if (!from || !to) return null
  // virtual start and goal on their stretches of road
  const seeds = []
  const s = from.seg
  ;[[s.i, -1], [s.i + 1, 1]].forEach(([i, dir]) => {
    if (!canTravel(s.road, dir)) return
    const n = nodes.get(keyOf(s.road, i))
    if (n) seeds.push([n.k, Math.hypot(n.x - from.x, n.z - from.z)])
  })
  const goalSeg = to.seg
  const goals = new Map() // node key -> remaining metres to the goal point
  ;[[goalSeg.i, 1], [goalSeg.i + 1, -1]].forEach(([i, dir]) => {
    if (!canTravel(goalSeg.road, dir)) return
    const n = nodes.get(keyOf(goalSeg.road, i))
    if (n) goals.set(n.k, Math.hypot(n.x - to.x, n.z - to.z))
  })
  if (!seeds.length || !goals.size) return null
  // same stretch of road and the right way along it: just drive there
  if (s === goalSeg) {
    const ahead = (to.x - from.x) * s.ux + (to.z - from.z) * s.uz
    if (canTravel(s.road, ahead >= 0 ? 1 : -1)) return finish([{ x: from.x, z: from.z }, { x: to.x, z: to.z }])
  }
  const h = (n) => Math.hypot(n.x - to.x, n.z - to.z)
  // Only through the hexagons you can drive in: a route out through a walled-off hexagon would
  // strand you at the glass. Each node, and every 40 m of a long stretch between two nodes, must
  // be inside the coverage (tiles not loaded yet count as open).
  const drivable = new Map()
  const inside = (x, z, key) => {
    if (!world.coverage) return true
    if (key !== undefined && drivable.has(key)) return drivable.get(key)
    const v = world.isDriven(x, z, 0)
    if (key !== undefined) drivable.set(key, v)
    return v
  }
  const edgeOpen = (a, b, cost) => {
    if (!inside(b.x, b.z, b.k)) return false
    for (let d = 40; d < cost - 20; d += 40) {
      const k = d / cost
      if (!inside(a.x + (b.x - a.x) * k, a.z + (b.z - a.z) * k)) return false
    }
    return true
  }
  const g = new Map()
  const prev = new Map()
  const open = new Heap()
  seeds.forEach(([k, cost]) => { g.set(k, cost); prev.set(k, null); open.push([cost + h(nodes.get(k)), k]) })
  let bestGoal = null
  let bestCost = Infinity
  let expanded = 0
  while (open.size && expanded < 60000) {
    const [f, k] = open.pop()
    if (f >= bestCost) break
    expanded += 1
    const gk = g.get(k)
    if (goals.has(k) && gk + goals.get(k) < bestCost) { bestCost = gk + goals.get(k); bestGoal = k }
    const node = nodes.get(k)
    node.out.forEach(([nk, cost]) => {
      if (!edgeOpen(node, nodes.get(nk), cost)) return
      const ng = gk + cost
      if (ng < (g.get(nk) ?? Infinity)) {
        g.set(nk, ng)
        prev.set(nk, k)
        open.push([ng + h(nodes.get(nk)), nk])
      }
    })
  }
  if (!bestGoal) return null
  const path = []
  for (let k = bestGoal; k !== null && k !== undefined; k = prev.get(k)) path.push(nodes.get(k))
  path.reverse()
  return finish([{ x: from.x, z: from.z }, ...path.map((n) => ({ x: n.x, z: n.z })), { x: to.x, z: to.z }])
}

function finish(raw) {
  const pts = raw.filter((p, i) => i === 0 || Math.hypot(p.x - raw[i - 1].x, p.z - raw[i - 1].z) > 0.5)
  let length = 0
  pts.forEach((p, i) => { p.s = length; if (i < pts.length - 1) length += Math.hypot(pts[i + 1].x - p.x, pts[i + 1].z - p.z) })
  return { pts, length }
}

// Where you are on the route and what to do next:
// { along, left, off, turn: 'left' | 'right' | 'straight' | 'arrive', turnIn, sharp }
export function navigate(route, x, z, hint = 0) {
  const pts = route.pts
  let bestI = 0
  let bestD = Infinity
  let bestAlong = 0
  // look near where we were last time first (cheap), but always the whole route if far off
  const from = Math.max(0, hint - 4)
  const to = Math.min(pts.length - 1, hint + 40)
  const scan = (a, b) => {
    for (let i = a; i < b; i += 1) {
      const p = pts[i]
      const q = pts[i + 1]
      const len = q.s - p.s || 1e-6
      const ux = (q.x - p.x) / len
      const uz = (q.z - p.z) / len
      const t = Math.max(0, Math.min(len, (x - p.x) * ux + (z - p.z) * uz))
      const d = Math.hypot(p.x + ux * t - x, p.z + uz * t - z)
      if (d < bestD) { bestD = d; bestI = i; bestAlong = p.s + t }
    }
  }
  scan(from, to)
  if (bestD > 30) scan(0, pts.length - 1)
  const left = route.length - bestAlong
  // the next real turn: a bend of more than ~35 degrees at a vertex ahead
  let turn = 'straight'
  let turnIn = left
  let sharp = false
  for (let i = bestI + 1; i < pts.length - 1; i += 1) {
    const a = pts[i - 1]
    const b = pts[i]
    const c = pts[i + 1]
    if (b.s - bestAlong > 900) break
    const ax = b.x - a.x
    const az = b.z - a.z
    const cx = c.x - b.x
    const cz = c.z - b.z
    const la = Math.hypot(ax, az) || 1
    const lc = Math.hypot(cx, cz) || 1
    const cross = (ax * cz - az * cx) / (la * lc)
    const dot = (ax * cx + az * cz) / (la * lc)
    const angle = Math.atan2(cross, dot)
    if (Math.abs(angle) > 0.6) {
      // (heading convention: forward = (-sin h, cos h), so a positive cross is a left turn)
      turn = angle > 0 ? 'left' : 'right'
      sharp = Math.abs(angle) > 1.9
      turnIn = b.s - bestAlong
      break
    }
  }
  if (turn === 'straight' && left < 900) { turn = 'arrive'; turnIn = left }
  return { along: bestAlong, left, off: bestD, turn, turnIn, sharp, index: bestI }
}
