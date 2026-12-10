// Bakes building footprints for the Chennai driving game from Overture Maps.
//
// OpenStreetMap only has about a third of Chennai's buildings. Overture's buildings theme
// merges OSM with the Microsoft and Google ML building datasets, so this script pulls the
// footprints that are NOT from OSM (the game still loads OSM buildings live, with their tags)
// and writes them as small binary files, one per 600 m game tile:
//
//   public/chennai/buildings/<tx>_<tz>.bin   (Int16 little-endian)
//     [floors, n, x0, z0, x1, z1, ...] repeated; coords in 0.5 m units from the tile centre
//   public/chennai/buildings/index.json      list of tiles that have a file
//
// Run:  node scripts/bake-chennai-buildings.mjs
// Data: Overture Maps Foundation, buildings theme (ODbL - OSM, Microsoft, Google sources).

import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { PMTiles } from 'pmtiles'
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { CITY } from '../src/game/core/chennaiCity.js'

const RELEASE = process.env.OVERTURE_RELEASE || '2026-11-18.0'
const URL = `https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/${RELEASE}/buildings.pmtiles`
const Z = 14
const TILE_SIZE = 600
const LAT_METERS = 110540
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'chennai', 'buildings')

const lonScale = 111320 * Math.cos((CITY.origin.lat * Math.PI) / 180)
const toWorld = (lon, lat) => ({ x: (lon - CITY.origin.lon) * lonScale, z: (lat - CITY.origin.lat) * LAT_METERS })
const tileIndex = (v) => Math.floor((v + TILE_SIZE / 2) / TILE_SIZE)

function inRing(ring, lon, lat) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [ax, ay] = ring[i]
    const [bx, by] = ring[j]
    if ((ay > lat) !== (by > lat) && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) inside = !inside
  }
  return inside
}
const inCity = (lon, lat) => inRing(CITY.boundary, lon, lat) && !CITY.holes.some((h) => inRing(h, lon, lat))

const lonToX = (lon) => Math.floor(((lon + 180) / 360) * 2 ** Z)
const latToY = (lat) => {
  const r = (lat * Math.PI) / 180
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** Z)
}
const xToLon = (x) => (x / 2 ** Z) * 360 - 180
const yToLat = (y) => {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** Z
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))
}

const lons = CITY.boundary.map((p) => p[0])
const lats = CITY.boundary.map((p) => p[1])
const x0 = lonToX(Math.min(...lons))
const x1 = lonToX(Math.max(...lons))
const y0 = latToY(Math.max(...lats))
const y1 = latToY(Math.min(...lats))

const pm = new PMTiles(URL)
const tiles = new Map() // "tx_tz" -> number[]
let kept = 0
let skipped = 0

async function bakeTile(x, y) {
  const result = await pm.getZxy(Z, x, y)
  if (!result) return
  const layer = new VectorTile(new Pbf(new Uint8Array(result.data))).layers.building
  if (!layer) return
  const ext = layer.extent
  const west = xToLon(x)
  const east = xToLon(x + 1)
  const north = yToLat(y)
  const south = yToLat(y + 1)
  for (let i = 0; i < layer.length; i += 1) {
    const feature = layer.feature(i)
    const props = feature.properties
    if (props['@geometry_source'] === 'OpenStreetMap' || props.is_underground) { skipped += 1; continue }
    const rings = feature.loadGeometry()
    const outer = rings[0]
    if (!outer || outer.length < 4) continue
    // vector tile coords -> lon/lat (linear in the tile is close enough at this zoom)
    const ll = outer.map((p) => [west + (p.x / ext) * (east - west), north + (p.y / ext) * (south - north)])
    if (ll.length > 1 && ll[0][0] === ll[ll.length - 1][0] && ll[0][1] === ll[ll.length - 1][1]) ll.pop()
    let cLon = 0
    let cLat = 0
    ll.forEach(([lo, la]) => { cLon += lo / ll.length; cLat += la / ll.length })
    // each building lives in exactly one z14 tile: the one holding its centroid
    if (cLon < west || cLon >= east || cLat > north || cLat <= south) continue
    if (!inCity(cLon, cLat)) continue
    const pts = ll.map(([lo, la]) => toWorld(lo, la))
    let area2 = 0
    for (let k = 0; k < pts.length; k += 1) {
      const p = pts[k]
      const q = pts[(k + 1) % pts.length]
      area2 += p.x * q.z - q.x * p.z
    }
    if (Math.abs(area2) / 2 < 12) continue
    const c = toWorld(cLon, cLat)
    const tx = tileIndex(c.x)
    const tz = tileIndex(c.z)
    const key = `${tx}_${tz}`
    let list = tiles.get(key)
    if (!list) { list = []; tiles.set(key, list) }
    const floors = Math.max(0, Math.min(60, Math.round(Number(props.num_floors) || 0)))
    // drop near-duplicate consecutive vertices at 0.5 m resolution
    const q = []
    pts.forEach((p) => {
      const qx = Math.round((p.x - tx * TILE_SIZE) * 2)
      const qz = Math.round((p.z - tz * TILE_SIZE) * 2)
      if (q.length && q[q.length - 2] === qx && q[q.length - 1] === qz) return
      q.push(qx, qz)
    })
    if (q.length < 6 || q.some((v) => Math.abs(v) > 32000)) continue
    list.push(floors, q.length / 2, ...q)
    kept += 1
  }
}

const jobs = []
for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) jobs.push([x, y])
console.log(`Overture ${RELEASE}: ${jobs.length} z${Z} tiles to scan`)
let done = 0
const worker = async () => {
  while (jobs.length) {
    const [x, y] = jobs.shift()
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try { await bakeTile(x, y); break } catch (error) {
        if (attempt === 3) console.warn(`tile ${x}/${y} failed: ${error.message}`)
        else await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
      }
    }
    done += 1
    if (done % 10 === 0) console.log(`${done} tiles, ${kept} buildings kept`)
  }
}
await Promise.all(Array.from({ length: 6 }, worker))

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })
let bytes = 0
const index = []
for (const [key, list] of tiles) {
  const buf = Buffer.from(new Int16Array(list).buffer)
  writeFileSync(path.join(OUT, `${key}.bin`), buf)
  bytes += buf.length
  index.push(key)
}
writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({ release: RELEASE, tileSize: TILE_SIZE, origin: CITY.origin, tiles: index.sort() }))
console.log(`done: ${kept} ML buildings in ${index.length} files, ${(bytes / 1e6).toFixed(1)} MB (skipped ${skipped} OSM footprints)`)
