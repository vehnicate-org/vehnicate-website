// Where the game world exists: only the roads vehnicate's real users have driven.
//
// Source of truth is the `matched_gps_data` table (map-matched GPS), read through the `game_coverage` RPC (see
// supabase/game_coverage.sql): per map tile it returns de-duplicated GPS points rounded to
// ~11 m, with no user ids or times. Until that RPC exists the game falls back to what the
// public key can already read: the OSM road ids recorded with every detected event
// (`imu_events.osm_way_id`, `hexagons.osm_way_id`) and the H3 cells of `hexagons`.
//
// Road defects come from `hexagons`: every row with confidence > 0 becomes a pothole or a
// speed breaker (60:40, fixed per hexagon so it never changes between visits).

import { latLngToCell } from 'h3-js'
import { gameAdapters } from '../adapters'

const PAGE = 1000
const CACHE_KEY = 'vehnicate-drive-coverage-v3'
const CACHE_MS = 6 * 60 * 60 * 1000
export const COVERAGE_RES = 9

const hashText = (text) => {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}

async function pages(table, columns, filter) {
  const page = (from, count) => {
    let query = gameAdapters().supabase.from(table).select(columns, count ? { count: 'exact' } : undefined).range(from, from + PAGE - 1)
    if (filter) query = filter(query)
    return query
  }
  const first = await page(0, true)
  if (first.error) throw first.error
  const rows = [...(first.data || [])]
  const total = Math.min(first.count ?? rows.length, 200000)
  const starts = []
  for (let from = PAGE; from < total; from += PAGE) starts.push(from)
  // six requests at a time
  for (let i = 0; i < starts.length; i += 6) {
    const results = await Promise.all(starts.slice(i, i + 6).map((from) => page(from, false)))
    results.forEach(({ data, error }) => {
      if (error) throw error
      rows.push(...(data || []))
    })
  }
  return rows
}

function readCache() {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw)
    if (Date.now() - data.at > CACHE_MS) return null
    return data
  } catch {
    return null
  }
}

let loading = null

// Everything the game needs, for every city at once (a few hundred kB, cached for 6 hours).
export function loadCoverage() {
  if (loading) return loading
  loading = (async () => {
    const cached = readCache()
    let raw = cached
    if (!raw) {
      const [hexes, events] = await Promise.all([
        pages('hexagons', 'h3_index,lat,lon,confidence,parameter,osm_way_id', (q) => q.order('id')),
        pages('imu_events', 'osm_way_id,path', (q) => q.not('osm_way_id', 'is', null).order('imu_events_id')),
      ])
      raw = {
        at: Date.now(),
        hexes: hexes.filter((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon))
          .map((h) => [h.h3_index, +h.lat.toFixed(6), +h.lon.toFixed(6), Math.round(((c) => (c > 0 && c <= 1 ? c * 100 : c))(Number(h.confidence) || 0)), h.osm_way_id || '', +(Number(h.parameter) || 0).toFixed(3)]),
        ways: [...new Set(events.map((e) => String(e.osm_way_id)))],
        points: events.map((e) => (Array.isArray(e.path) && e.path[0] ? [+Number(e.path[0][0]).toFixed(5), +Number(e.path[0][1]).toFixed(5)] : null)).filter(Boolean),
      }
      try { window.localStorage.setItem(CACHE_KEY, JSON.stringify(raw)) } catch { /* storage full: fine */ }
    }
    const wayIds = new Set(raw.ways)
    const cells = new Set()
    const points = []
    const defects = []
    raw.hexes.forEach(([h3, lat, lon, confidence, way, parameter = 0]) => {
      if (way) wayIds.add(String(way))
      cells.add(h3)
      points.push([lat, lon])
      if (confidence > 0) {
        // one defect per row (a hexagon holds several); the 60:40 pick is fixed per row
        const id = `${h3}:${lat},${lon}`
        defects.push({ id, hex: h3, lat, lon, confidence, parameter, kind: hashText(id) % 100 < 60 ? 'pothole' : 'bump' })
      }
    })
    raw.points.forEach(([lat, lon]) => {
      points.push([lat, lon])
      try { cells.add(latLngToCell(lat, lon, COVERAGE_RES)) } catch { /* bad point */ }
    })
    return { wayIds, cells, points, defects, gps: await probeGps() }
  })().catch((error) => {
    loading = null
    throw error
  })
  return loading
}

// Is the matched_gps_data RPC available? (Returns false until supabase/game_coverage.sql is applied.)
async function probeGps() {
  try {
    const { error } = await gameAdapters().supabase.rpc('game_coverage', { min_lat: 0, max_lat: 0.0001, min_lon: 0, max_lon: 0.0001 })
    return !error
  } catch {
    return false
  }
}

// The API hands back at most this many rows per call (Supabase's max-rows setting), whatever
// the function's own limit says
const RPC_ROWS = 1000

// GPS points (rounded, de-duplicated) inside a lat/lon box, from matched_gps_data via the RPC.
// A box that comes back full was cut short, so it is split in four and each quarter asked for
// again (down to ~70 m boxes), until every road driven in it is there.
export async function gpsPointsIn(box, depth = 0) {
  const { data, error } = await gameAdapters().supabase.rpc('game_coverage', {
    min_lat: box.south, max_lat: box.north, min_lon: box.west, max_lon: box.east,
  })
  if (error) throw error
  const rows = (data || []).map((r) => [Number(r.lat), Number(r.lon)]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b))
  if (rows.length < RPC_ROWS || depth >= 6) return rows
  const midLat = (box.south + box.north) / 2
  const midLon = (box.west + box.east) / 2
  const parts = await Promise.all([
    { south: box.south, north: midLat, west: box.west, east: midLon },
    { south: box.south, north: midLat, west: midLon, east: box.east },
    { south: midLat, north: box.north, west: box.west, east: midLon },
    { south: midLat, north: box.north, west: midLon, east: box.east },
  ].map((q) => gpsPointsIn(q, depth + 1)))
  const seen = new Set()
  return parts.flat().filter(([a, b]) => {
    const key = `${a},${b}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// Cities with data, for fast travel: exactly the list the road defect map shows (same RPC,
// same geographies_public names, same district grouping). onUpdate fires again as missing
// names resolve.
export function coveragePlaces(coverage, onUpdate) {
  const toPlaces = (cities) => cities.map((c) => {
    // travel to the real data point nearest the city's densest bucket
    const near = nearestCoverage(coverage, c.lat, c.lon)
    const spot = near && near.km < 25 ? near : { lat: c.lat, lon: c.lon }
    return { id: `city-${hashText(c.key)}`, name: c.label, note: `${c.coverageCount} spots`, lat: spot.lat, lon: spot.lon }
  })
  return gameAdapters().fetchCityCoverage((cities) => onUpdate?.(toPlaces(cities))).then(toPlaces)
}

// Where vehnicate has the most data: points counted on a ~550 m grid, each cell scored with its
// 8 neighbours (so a dense neighbourhood wins over one busy corner), then the real point
// nearest that neighbourhood's centre of mass.
export function densestCoverage(coverage) {
  return densestCoverageList(coverage, 1)[0] || null
}

// The busiest driven areas, best first, each at least ~1.5 km from the ones before it: places
// to start from, in order, if the first one can't be loaded
export function densestCoverageList(coverage, count = 4) {
  const G = 0.005
  const cells = new Map()
  coverage.points.forEach(([lat, lon]) => {
    const key = `${Math.floor(lat / G)}:${Math.floor(lon / G)}`
    const c = cells.get(key) || { n: 0, lat: 0, lon: 0 }
    c.n += 1
    c.lat += lat
    c.lon += lon
    cells.set(key, c)
  })
  const ranked = []
  cells.forEach((_, key) => {
    const [i, j] = key.split(':').map(Number)
    const sum = { n: 0, lat: 0, lon: 0 }
    for (let a = -1; a <= 1; a += 1) {
      for (let b = -1; b <= 1; b += 1) {
        const c = cells.get(`${i + a}:${j + b}`)
        if (c) { sum.n += c.n; sum.lat += c.lat; sum.lon += c.lon }
      }
    }
    if (sum.n) ranked.push(sum)
  })
  ranked.sort((p, q) => q.n - p.n)
  const out = []
  for (const r of ranked) {
    if (out.length >= count) break
    const lat = r.lat / r.n
    const lon = r.lon / r.n
    if (out.some((o) => Math.hypot(o.lat - lat, (o.lon - lon) * Math.cos((lat * Math.PI) / 180)) * 111.3 < 1.5)) continue
    const near = nearestCoverage(coverage, lat, lon)
    if (near) out.push({ lat: near.lat, lon: near.lon, count: r.n })
  }
  return out
}

// The coverage point nearest (lat, lon), and how far it is (km).
export function nearestCoverage(coverage, lat, lon) {
  let best = null
  let bestD = Infinity
  const k = Math.cos((lat * Math.PI) / 180)
  coverage.points.forEach((p) => {
    const d = (p[0] - lat) ** 2 + ((p[1] - lon) * k) ** 2
    if (d < bestD) { bestD = d; best = p }
  })
  return best ? { lat: best[0], lon: best[1], km: Math.sqrt(bestD) * 111.3 } : null
}

export const cellOf = (lat, lon) => {
  try { return latLngToCell(lat, lon, COVERAGE_RES) } catch { return '' }
}
