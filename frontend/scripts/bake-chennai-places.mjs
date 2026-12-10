// Bakes shop / business categories for the Chennai driving game from Overture Maps Places.
//
// The game's shop fronts carry a signboard saying what kind of shop it is ("Bakery",
// "Hardware Shop") - never a name. OpenStreetMap knows only a few of Chennai's shops; Overture
// Places (Meta, Microsoft and other sources) knows far more. This keeps only each place's
// position and basic category - names, phones, addresses, websites are all dropped - and writes
// one small JSON file per 600 m game tile:
//
//   public/chennai/places/<tx>_<tz>.json   [qx, qz, category index, ...] in 0.5 m units from
//                                          the tile centre
//   public/chennai/places/index.json       { categories: [...], tiles: [...] }
//
// Run:  node scripts/bake-chennai-places.mjs
// Data: Overture Maps Foundation, places theme (CDLA Permissive 2.0).

import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { PMTiles } from 'pmtiles'
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { CITY } from '../src/game/core/chennaiCity.js'

const RELEASE = process.env.OVERTURE_RELEASE || '2026-11-18.0'
const URL = `https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/${RELEASE}/places.pmtiles`
const Z = 14
const TILE_SIZE = 600
const LAT_METERS = 110540
const MIN_CONFIDENCE = 0.45
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'chennai', 'places')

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
const categories = []
const categoryIndex = new Map()
let kept = 0

async function bakeTile(x, y) {
  const result = await pm.getZxy(Z, x, y)
  if (!result) return
  const layer = new VectorTile(new Pbf(new Uint8Array(result.data))).layers.place
  if (!layer) return
  const ext = layer.extent
  const west = xToLon(x)
  const east = xToLon(x + 1)
  const north = yToLat(y)
  const south = yToLat(y + 1)
  for (let i = 0; i < layer.length; i += 1) {
    const feature = layer.feature(i)
    const props = feature.properties
    const category = props.basic_category
    if (!category || (Number(props.confidence) || 0) < MIN_CONFIDENCE) continue
    const p = feature.loadGeometry()[0]?.[0]
    if (!p) continue
    const lon = west + (p.x / ext) * (east - west)
    const lat = north + (p.y / ext) * (south - north)
    if (lon < west || lon >= east || lat > north || lat <= south || !inCity(lon, lat)) continue
    const w = toWorld(lon, lat)
    const tx = tileIndex(w.x)
    const tz = tileIndex(w.z)
    const key = `${tx}_${tz}`
    let list = tiles.get(key)
    if (!list) { list = []; tiles.set(key, list) }
    let c = categoryIndex.get(category)
    if (c === undefined) { c = categories.length; categories.push(category); categoryIndex.set(category, c) }
    list.push(Math.round((w.x - tx * TILE_SIZE) * 2), Math.round((w.z - tz * TILE_SIZE) * 2), c)
    kept += 1
  }
}

const jobs = []
for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) jobs.push([x, y])
console.log(`Overture places ${RELEASE}: ${jobs.length} z${Z} tiles to scan`)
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
    if (done % 25 === 0) console.log(`${done} tiles, ${kept} places kept`)
  }
}
await Promise.all(Array.from({ length: 8 }, worker))

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })
let bytes = 0
const index = []
for (const [key, list] of tiles) {
  const text = JSON.stringify(list)
  writeFileSync(path.join(OUT, `${key}.json`), text)
  bytes += text.length
  index.push(key)
}
writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({ release: RELEASE, tileSize: TILE_SIZE, origin: CITY.origin, categories, tiles: index.sort() }))
console.log(`done: ${kept} places (${categories.length} categories) in ${index.length} files, ${(bytes / 1e6).toFixed(1)} MB`)
