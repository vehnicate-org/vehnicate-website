// The story's traffic: a small traffic simulation run once, before the story starts, along the
// road your car stands on (and the roads that carry straight on from it). Every vehicle keeps to
// its side of the road, follows the one ahead, moves sideways only into space that is free, and
// never passes through anything - so whatever the camera sees is continuous. When the voice
// talks about chaos a jostling crowd fills the road (bikes and autos weaving, everyone close
// and honking); the rest of the time, and at the end, the traffic is calm and well spaced.
import { graphOf, snap } from './driveRoute'
import { storyVehicle } from './HomeDrivingTraffic'

const HZ = 15 // simulation steps per second (positions are interpolated between them)
const WARMUP = 25 // seconds simulated before the story starts, so it begins mid-flow
export const CHAOS_WINDOW = [17.15, 21.75] // the chaos crowd exists only inside this (the shot is 17.3-21.6; cuts hide the rest)

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const smooth = (a, b, t) => { const k = clamp((t - a) / (b - a), 0, 1); return k * k * (3 - 2 * k) }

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

/* ---------------------------------------------------------------- the road */

// A long line along the road from (x, z), carrying straight on through junctions while the road
// stays about as wide (and as one-way) as it is here. { pts: [{x, z, s}], length, half, oneway,
// forwardOk, s0 } - forward = the way (fx, fz) points; s0 = where (x, z) is along it.
export function storyRoad(world, x, z, fx, fz, reach = 750) {
  let graph
  let start
  try {
    graph = graphOf(world)
    start = snap(world, x, z, 40)
  } catch { return null }
  if (!start) return null
  const { nodes } = graph
  const road0 = start.seg.road
  const keyOf = (road, i) => road.pts[i].node || `${road.id}:${i}`
  const a = nodes.get(keyOf(road0, start.seg.i))
  const b = nodes.get(keyOf(road0, start.seg.i + 1))
  if (!a || !b) return null
  // both directions of every edge, with its road
  const adj = new Map()
  const link = (p, q, road) => {
    if (road.elevated) return
    if (!adj.has(p.k)) adj.set(p.k, [])
    adj.get(p.k).push([q, road])
  }
  nodes.forEach((n) => n.out.forEach(([k, , road]) => { const m = nodes.get(k); if (m && road) { link(n, m, road); link(m, n, road) } }))
  const ahead = (b.x - a.x) * fx + (b.z - a.z) * fz >= 0
  const front = ahead ? b : a
  const back = ahead ? a : b
  // carry on along roads like this one: straight on where it can, round the corner where it can't
  const similar = (road) => !!road.oneway === !!road0.oneway && road.half > road0.half * 0.6 && road.half < road0.half * 2.2
  let minHalf = road0.half
  const seen = new Set([a.k, b.k]) // shared by both ways, so the line never crosses itself
  const walk = (prev, cur) => {
    const out = [cur]
    let dist = Math.hypot(cur.x - prev.x, cur.z - prev.z)
    let px = prev.x
    let pz = prev.z
    while (dist < reach) {
      const dx = cur.x - px
      const dz = cur.z - pz
      const dl = Math.hypot(dx, dz) || 1
      let best = null
      let bestScore = Infinity
      let bestRoad = null
      ;(adj.get(cur.k) || []).forEach(([n, road]) => {
        if (seen.has(n.k) || !similar(road)) return
        const ex = n.x - cur.x
        const ez = n.z - cur.z
        const el = Math.hypot(ex, ez) || 1
        const ang = Math.acos(clamp((dx * ex + dz * ez) / (dl * el), -1, 1))
        if (ang > 1.75) return // ~100 degrees: a corner at most, never doubling back
        const score = ang + Math.abs(road.half - road0.half) * 0.08 + (road.priority === road0.priority ? 0 : 0.15)
        if (score < bestScore) { bestScore = score; best = n; bestRoad = road }
      })
      if (!best) break
      minHalf = Math.min(minHalf, bestRoad.half)
      seen.add(best.k)
      dist += Math.hypot(best.x - cur.x, best.z - cur.z)
      px = cur.x
      pz = cur.z
      cur = best
      out.push(cur)
    }
    return out
  }
  const fwd = walk(back, front)
  const bwd = walk(front, back)
  // rounded through its bends (Chaikin), so a car keeping to its lane never jumps at a corner
  const raw = [...bwd.reverse(), ...fwd].map((n) => ({ x: n.x, z: n.z }))
  // a point every 4 m first, so the rounding stays within a couple of metres of each corner
  let pts = [raw[0]]
  for (let i = 1; i < raw.length; i += 1) {
    const p = raw[i - 1]
    const q = raw[i]
    const n = Math.max(1, Math.round(Math.hypot(q.x - p.x, q.z - p.z) / 4))
    for (let k = 1; k <= n; k += 1) pts.push({ x: p.x + ((q.x - p.x) * k) / n, z: p.z + ((q.z - p.z) * k) / n })
  }
  for (let pass = 0; pass < 3 && pts.length > 2; pass += 1) {
    const next = [pts[0]]
    for (let i = 0; i < pts.length - 1; i += 1) {
      const p = pts[i]
      const q = pts[i + 1]
      next.push({ x: p.x * 0.75 + q.x * 0.25, z: p.z * 0.75 + q.z * 0.25 }, { x: p.x * 0.25 + q.x * 0.75, z: p.z * 0.25 + q.z * 0.75 })
    }
    next.push(pts[pts.length - 1])
    pts = next
  }
  // then thinned to a point every few metres (plenty for smooth lanes, cheap to search)
  pts = pts.filter((p, i) => i === 0 || i === pts.length - 1 || i % 4 === 0)
  let s = 0
  pts.forEach((p, i) => { if (i) s += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z); p.s = s })
  const path = { pts, length: s, half: clamp(minHalf, 2.6, 9), oneway: !!road0.oneway, forwardOk: true, s0: 0 }
  if (path.oneway) path.forwardOk = back.out.some(([k]) => k === front.k)
  path.s0 = project(path, x, z).s
  return path
}

// (x, z) as { s, l } on the path (l > 0: left of the way along it).
export function project(path, x, z) {
  const pts = path.pts
  let best = { s: 0, l: 0, d: Infinity }
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p = pts[i]
    const q = pts[i + 1]
    const len = q.s - p.s || 1e-6
    const ux = (q.x - p.x) / len
    const uz = (q.z - p.z) / len
    const t = clamp((x - p.x) * ux + (z - p.z) * uz, 0, len)
    const cx = p.x + ux * t
    const cz = p.z + uz * t
    const d = Math.hypot(x - cx, z - cz)
    if (d < best.d) best = { s: p.s + t, l: (x - cx) * -uz + (z - cz) * ux, d }
  }
  return best
}

// A point s metres along the path, l metres to its left: { x, z, ux, uz }.
export function pointAt(path, s, l) {
  const pts = path.pts
  let lo = 0
  let hi = pts.length - 1
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid].s <= s) lo = mid; else hi = mid }
  const p = pts[lo]
  const q = pts[lo + 1] || p
  const len = q.s - p.s || 1e-6
  const ux = (q.x - p.x) / len
  const uz = (q.z - p.z) / len
  const k = s - p.s
  return { x: p.x + ux * k - uz * l, z: p.z + uz * k + ux * l, ux, uz }
}

/* ---------------------------------------------------------------- the simulation */

const KIND_ODDS = [['car', 44], ['bike', 26], ['auto', 16], ['bus', 7], ['truck', 7]]
const pickKind = (r) => {
  let roll = r() * 100
  for (const [k, w] of KIND_ODDS) { roll -= w; if (roll <= 0) return k }
  return 'car'
}
const CRUISE = { car: 11, bike: 12, auto: 8.5, bus: 9, truck: 8 }

// Builds the whole story's traffic. obstacles: [{ x, z, len, wid }] that never move (your car);
// movers(t): [{ x, z, len, wid, speed, heading }] that the story moves itself (its own cars).
export function buildStoryTraffic(path, length, obstacles = [], movers = () => [], seed = 7) {
  if (!path || path.length < 120) return null
  const r = rng(seed)
  const half = path.half
  const L = path.length
  const twoWay = !path.oneway
  const oneDir = path.forwardOk ? 1 : -1
  const statics = obstacles.map((o) => {
    const p = project(path, o.x, o.z)
    return { s: p.s, l: p.l, len: o.len, wid: o.wid, sp: 0, dir: 1, fixed: true }
  })
  // the lateral band each direction keeps to (India drives on the left: l > 0 going forward)
  const band = (ag) => {
    const lo = ag.wid / 2 + 0.25
    const hi = half - ag.wid / 2 - 0.2
    if (!twoWay) return [-hi, hi]
    if (hi < lo) return ag.dir > 0 ? [lo, lo] : [-lo, -lo]
    return ag.dir > 0 ? [lo, hi] : [-hi, -lo]
  }
  const agents = []
  const make = (kind, dir, group) => {
    const v = storyVehicle(kind)
    const ag = {
      v, kind, dir, group, len: v.type.len, wid: v.type.wid, s: 0, l: 0, sp: 0, active: false,
      cruise: CRUISE[kind] * (0.85 + r() * 0.3), weaver: kind === 'bike' || kind === 'auto',
      lDes: 0, nextWeave: 0, hornCool: 0.5 + r() * 2, latV: 0,
    }
    agents.push(ag)
    return ag
  }
  const overlaps = (ag, s, l, list) => list.some((o) => o !== ag && (o.active || o.fixed)
    && Math.abs(o.s - s) < (o.len + ag.len) / 2 + 0.6 && Math.abs(o.l - l) < (o.wid + ag.wid) / 2 + 0.25)
  const everyone = () => [...statics, ...agents]
  const place = (ag, sFrom, sTo, tries = 40) => {
    const [lo, hi] = band(ag)
    for (let i = 0; i < tries; i += 1) {
      const s = sFrom + (sTo - sFrom) * r()
      const l = ag.group === 'calm' && !ag.weaver ? (lo + hi) / 2 : lo + (hi - lo) * r()
      if (s < 10 || s > L - 10) continue
      if (!overlaps(ag, s, l, everyone())) {
        Object.assign(ag, { s, l, lDes: l, active: true, sp: ag.cruise * (0.6 + r() * 0.3) })
        return true
      }
    }
    return false
  }

  // calm traffic all along the road, both ways
  const nCalm = clamp(Math.round(L / 55), 8, 22)
  for (let i = 0; i < nCalm; i += 1) {
    const ag = make(pickKind(r), twoWay ? (i % 2 ? -1 : 1) : oneDir, 'calm')
    place(ag, (L * i) / nCalm, (L * (i + 1)) / nCalm)
  }
  // the chaos crowd, sleeping until its moment
  const s0 = path.s0
  const crowd = []
  const lead = make('car', twoWay ? 1 : oneDir, 'chaos')
  lead.weaver = false
  lead.cruise = 9
  crowd.push(lead)
  const recipe = ['bike', 'auto', 'bike', 'car', 'bus', 'bike', 'auto', 'car', 'bike', 'auto', 'truck', 'bike', 'car', 'bike', 'auto', 'bus', 'bike', 'car']
  recipe.forEach((kind, i) => crowd.push(make(kind, twoWay ? (i % 3 === 2 ? -1 : 1) : oneDir, 'chaos')))

  const frames = []
  const horns = [] // [time, agent index]
  const dt = 1 / HZ
  const total = Math.ceil((WARMUP + length + 1) * HZ)
  let chaosOn = false
  for (let f = 0; f <= total; f += 1) {
    const t = f / HZ - WARMUP
    // the crowd appears (in a cut to black) and leaves the same way
    if (!chaosOn && t >= CHAOS_WINDOW[0]) {
      chaosOn = true
      const leadDir = lead.dir
      const lb = band(lead)
      Object.assign(lead, { s: s0 - 30 * leadDir, l: (lb[0] + lb[1]) / 2, sp: 8, active: !overlaps(lead, s0 - 30 * leadDir, (lb[0] + lb[1]) / 2, everyone()) })
      if (!lead.active) place(lead, s0 - 45 * leadDir, s0 - 25 * leadDir)
      crowd.slice(1).forEach((ag) => {
        const same = ag.dir === leadDir
        // around the camera's car, and (the other way) coming at it
        const from = same ? lead.s - 35 * leadDir : lead.s + 20 * leadDir
        const to = same ? lead.s + 60 * leadDir : lead.s + 140 * leadDir
        place(ag, Math.min(from, to), Math.max(from, to), 80)
        ag.sp = ag.cruise * 0.85
      })
    }
    if (chaosOn && t >= CHAOS_WINDOW[1]) { crowd.forEach((ag) => { ag.active = false }); chaosOn = null }
    const mood = t < 0 ? 0 : smooth(16.6, 17.4, t) * (1 - smooth(21.3, 22.0, t))
    const moving = []
    movers(t).forEach((m) => {
      const p = project(path, m.x, m.z)
      if (p.d > half + 3) return
      const at = pointAt(path, p.s, 0)
      const along = -Math.sin(m.heading) * at.ux + Math.cos(m.heading) * at.uz
      moving.push({ s: p.s, l: p.l, len: m.len, wid: m.wid, sp: m.speed || 0, dir: along >= 0 ? 1 : -1, fixed: true })
    })
    step(agents, moving.length ? [...statics, ...moving] : statics, band, overlaps, mood, dt, r, L, t, horns)
    frames.push(agents.map((ag) => (ag.active ? [ag.s, ag.l] : null)))
  }
  return { path, agents, frames, horns, lead: agents.indexOf(lead), y: 0, lastT: null }
}

function step(agents, statics, band, overlaps, mood, dt, r, L, t, horns) {
  const all = [...statics, ...agents]
  const order = agents.filter((a) => a.active).sort((p, q) => q.s * q.dir - p.s * p.dir)
  // the gap ahead of `ag` if it were at lateral position l, and who is there
  const gapAt = (ag, l) => {
    let gap = 300
    let who = null
    all.forEach((o) => {
      if (o === ag || !(o.active || o.fixed)) return
      const d = (o.s - ag.s) * ag.dir
      if (d <= 0) return
      if (Math.abs(o.l - l) >= (o.wid + ag.wid) / 2 + 0.3) return
      const g = d - (o.len + ag.len) / 2
      if (g < gap) { gap = g; who = o }
    })
    return { gap, who }
  }
  order.forEach((ag) => {
    const chaos = ag.group === 'chaos' ? 1 : mood * 0.6
    const [lo, hi] = band(ag)
    const { gap, who } = gapAt(ag, ag.l)
    // longitudinal: the intelligent-driver model (close and pushy in the chaos, relaxed otherwise)
    const vDes = ag.cruise * (1 + chaos * 0.12)
    const headway = 1.5 - chaos * 0.95
    const minGap = 2.6 - chaos * 1.8
    const amax = (ag.kind === 'bike' ? 2.4 : ag.kind === 'bus' || ag.kind === 'truck' ? 1.0 : 1.6) * (1 + chaos * 0.8)
    const bComf = 2.2 + chaos * 2
    const vLead = who ? (who.fixed ? 0 : who.sp * (who.dir === ag.dir ? 1 : -1)) : vDes
    const want = minGap + Math.max(0, ag.sp * headway + (ag.sp * (ag.sp - vLead)) / (2 * Math.sqrt(amax * bComf)))
    let acc = amax * (1 - (ag.sp / vDes) ** 4 - (want / Math.max(0.1, gap)) ** 2)
    acc = clamp(acc, -9, amax)
    ag.sp = clamp(ag.sp + acc * dt, 0, vDes * 1.1)

    // sideways: weave into space in the chaos; otherwise hold the lane (or ease round a blockage)
    const blocked = gap < 14 + ag.sp && who && (who.fixed || who.sp < ag.sp * 0.8)
    if (t >= ag.nextWeave || blocked) {
      ag.nextWeave = t + (chaos > 0.5 ? 0.6 + r() * 1.2 : 3 + r() * 4)
      const options = []
      const n = 7
      for (let i = 0; i < n; i += 1) options.push(lo + ((hi - lo) * i) / (n - 1))
      let best = ag.lDes
      let bestScore = -Infinity
      options.forEach((l) => {
        const g = gapAt(ag, l).gap
        const home = ag.group === 'calm' || !ag.weaver ? -Math.abs(l - (lo + hi) / 2) * (ag.weaver ? 3 : 8) : 0
        const score = Math.min(g, 60) + home - Math.abs(l - ag.l) * 1.5 + (ag.weaver && chaos > 0.5 ? r() * 12 : 0)
        if (score > bestScore) { bestScore = score; best = l }
      })
      // calm drivers only move over to get round something stopped
      if (ag.group === 'chaos' || ag.weaver || blocked || chaos > 0.3) ag.lDes = best
      else ag.lDes = (lo + hi) / 2
    }
    const latMax = (ag.weaver ? 1.5 : 0.9) * (0.6 + chaos * 0.8)
    const dl = clamp(ag.lDes - ag.l, -latMax * dt, latMax * dt)
    const nl = clamp(ag.l + dl, lo, hi)
    if (!overlaps(ag, ag.s, nl, all)) { ag.latV = (nl - ag.l) / dt; ag.l = nl } else { ag.latV = 0; ag.lDes = ag.l }
    // forward, never into anyone
    const ns = ag.s + ag.sp * dt * ag.dir
    if (!overlaps(ag, ns, ag.l, all)) ag.s = ns
    else ag.sp = 0

    // honking: much more in the chaos, at whoever is in the way
    ag.hornCool -= dt
    if (ag.hornCool <= 0 && t > 0) {
      const chance = ag.group === 'chaos' ? (gap < 8 ? 0.8 : 0.35) : gap < 5 && ag.sp < 1 ? 0.25 : 0.015
      if (r() < chance) horns.push([t, agents.indexOf(ag)])
      ag.hornCool = ag.group === 'chaos' ? 0.8 + r() * 1.8 : 3 + r() * 5
    }

    // the far ends of the road: a calm vehicle carries on out of the scene and another comes in
    // (out there, far beyond anything the camera shows)
    const out = ag.dir > 0 ? ag.s > L - 12 : ag.s < 12
    if (out) {
      if (ag.group === 'calm') {
        const entry = ag.dir > 0 ? 14 : L - 14
        const l = (lo + hi) / 2
        if (!overlaps(ag, entry, l, all)) Object.assign(ag, { s: entry, l, lDes: l, sp: ag.cruise * 0.8 })
        else ag.sp = 0
      } else ag.active = false
    }
  })
}

/* ---------------------------------------------------------------- playback */

function sample(st, t, i) {
  const ft = clamp((t + WARMUP) * HZ, 0, st.frames.length - 1.001)
  const f = Math.floor(ft)
  const k = ft - f
  const a = st.frames[f][i]
  const b = st.frames[f + 1]?.[i]
  if (!a) return null
  if (!b) return { s: a[0], l: a[1] }
  return { s: a[0] + (b[0] - a[0]) * k, l: a[1] + (b[1] - a[1]) * k }
}

// Where agent i is at time t: { x, z, heading, speed, lean } or null when it isn't in the scene.
export function poseOf(st, t, i) {
  const p = sample(st, t, i)
  if (!p) return null
  const ag = st.agents[i]
  const q = sample(st, t + 0.12, i) || p
  const o = sample(st, t - 0.12, i) || p
  const at = pointAt(st.path, p.s, p.l)
  // facing along the road (its way), turned a little toward any sideways drift
  const vs = Math.max(0, ((q.s - o.s) / 0.24) * ag.dir)
  const latV = (q.l - o.l) / 0.24
  const dx = at.ux * ag.dir * Math.max(vs, 5) - at.uz * latV
  const dz = at.uz * ag.dir * Math.max(vs, 5) + at.ux * latV
  const heading = Math.atan2(-dx, dz)
  const moved = Math.hypot(vs, latV) * 0.24
  return { x: at.x, z: at.z, heading, speed: moved / 0.24, lean: ag.kind === 'bike' ? clamp(-latV * 0.12, -0.3, 0.3) : 0 }
}

// Puts the story's traffic where it is at time t (into traffic.vehicles) and sounds its horns.
export function placeStoryTraffic(st, t, traffic, y = 0) {
  if (!st || !traffic) return
  st.agents.forEach((ag, i) => {
    const v = ag.v
    const pose = poseOf(st, t, i)
    const on = traffic.vehicles.includes(v)
    if (!pose) { if (on) traffic.vehicles = traffic.vehicles.filter((o) => o !== v); return }
    if (!on) traffic.vehicles.push(v)
    Object.assign(v, {
      x: pose.x, z: pose.z, px: pose.x, pz: pose.z, y, heading: pose.heading,
      fx: -Math.sin(pose.heading), fz: Math.cos(pose.heading), speed: pose.speed, lean: pose.lean,
      braking: pose.speed < (v.lastSpeed ?? pose.speed) - 0.05,
    })
    v.lastSpeed = pose.speed
    v.hornT = Math.max(0, (v.hornT || 0) - 0.016)
  })
  const from = st.lastT ?? t
  if (t > from && t - from < 0.5) {
    st.horns.forEach(([ht, i]) => {
      if (ht <= from || ht > t) return
      const v = st.agents[i].v
      if (!traffic.vehicles.includes(v)) return
      const heavy = v.kind === 'bus' || v.kind === 'truck'
      const beeps = heavy ? 1 : 1 + ((i + Math.round(ht * 10)) % 2)
      const length = heavy ? 0.5 : v.kind === 'bike' ? 0.14 : 0.24
      v.hornT = beeps * (length + 0.1)
      traffic.events.push({ type: 'horn', story: true, kind: v.kind, x: v.x, z: v.z, beeps, length })
    })
  }
  st.lastT = t
}

export function clearStoryTraffic(st, traffic) {
  if (!st || !traffic) return
  const mine = new Set(st.agents.map((ag) => ag.v))
  traffic.vehicles = traffic.vehicles.filter((v) => !mine.has(v))
  st.lastT = null
}
