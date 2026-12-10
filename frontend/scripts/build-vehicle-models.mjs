// Builds the game's copies of the garage vehicles from the original downloads in
// assets/vehicles (run by hand after changing a model: `node scripts/build-vehicle-models.mjs`).
//
// Two copies of each model:
//   assets/vehicles/drive/<id>.glb   the one you drive: full geometry, textures up to 1024 px
//                                    (WebP), meshopt-compressed
//   assets/vehicles/garage/<id>.glb  the one parked in your garage: simplified geometry,
//                                    512 px textures, meshopt-compressed - small enough to show
//                                    every vehicle at once
//
// Both have the makers' badges and names taken off (the game names no car brand): badge meshes
// are removed, and textures carrying a logo or a model name are painted over.
//
// The models are CC BY 4.0 (see src/game/core/driveGarage.js): these are modified copies, and
// the credits say so.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions'
import { dedup, prune, weld, simplify, textureCompress, meshopt, resample, flatten, join } from '@gltf-transform/functions'
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer'
import sharp from 'sharp'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../assets/vehicles')
const BSI = 'bus_simulator_india_separated'

// strip: badge / lettering meshes, by the name of the node holding them (or a parent of it)
// paint: textures to change, by the material using them as base colour:
//   'plain' fills it with its own average colour; [[x0, y0, x1, y1, rgb], ...] (fractions of the
//   image) fills just those boxes
const MODELS = [
  { id: 'hatch1', src: `${BSI}/hatchback_01.glb`, garageTris: 0 },
  { id: 'hatch2', src: `${BSI}/hatchback_02.glb`, garageTris: 0 },
  { id: 'hatch3', src: `${BSI}/hatchback_03.glb`, garageTris: 0 },
  { id: 'hatch4', src: `${BSI}/hatchback_04.glb`, garageTris: 0 },
  { id: 'sedan1', src: `${BSI}/luxury_sedan_01.glb`, garageTris: 0 },
  { id: 'sedan2', src: `${BSI}/luxury_sedan_02.glb`, garageTris: 0 },
  { id: 'sedan3', src: `${BSI}/luxury_sedan_03.glb`, garageTris: 0 },
  { id: 'suv1', src: `${BSI}/suv_01.glb`, garageTris: 0 },
  { id: 'suv2', src: `${BSI}/suv_02.glb`, garageTris: 0 },
  { id: 'suv3', src: `${BSI}/suv_03.glb`, garageTris: 0 },
  { id: 'ev1', src: `${BSI}/ev_01.glb`, garageTris: 0 },
  { id: 'auto1', src: `${BSI}/rickshaw_01.glb`, garageTris: 0 },
  { id: 'auto2', src: `${BSI}/rickshaw_02.glb`, garageTris: 0 },
  {
    id: 'spresso', src: 'cars/suzuki_s-presso.glb', garageTris: 25000, simplifyError: 0.3, dropNormals: true,
    // the badge on the grille, the one on the tailgate and the model name beside it
    strip: ['grade_silver.0_0', 'chrome_silver.0_0', 'chrome_chrome.2_0'],
  },
  {
    id: 'creta23', src: 'cars/hyundai_creta_2023.glb', garageTris: 25000,
    // the grille badge, the boot badge with the model name under it, the script on the boot's corner
    strip: ['GR002_PT04', 'Object_755', 'Object_617'],
    paint: {
      wheel_Emblem: 'plain', // the logo on each wheel's centre cap
      LicensePlate: [[0, 0, 1, 1, [242, 242, 238]]], // plates with the model's name on them
      icons: [[0, 0, 0.36, 0.4, [16, 16, 18]]], // the steering wheel badge
    },
  },
  // (its grille badge is part of the grille itself: cut out when the game loads it, see driveGarage.js)
  { id: 'tiago', src: 'cars/tata_tiago.glb', garageTris: 25000, strip: ['Object_110'] }, // the boot badge and name,
  { id: 'scorpio', src: 'cars/mahindra_scorpio.glb', garageTris: 25000, join: false }, // (grille badge: cut out in the game, see driveGarage.js),
]

const only = process.argv.slice(2)

// Some of the separated downloads leave out each bufferView's "buffer" (always 0 in a .glb).
function repair(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (view.getUint32(0, true) !== 0x46546c67) return buf
  const jl = view.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + jl)))
  let fixed = false
  ;(json.bufferViews || []).forEach((bv) => { if (bv.buffer === undefined) { bv.buffer = 0; fixed = true } })
  if (!fixed) return buf
  const text = new TextEncoder().encode(JSON.stringify(json))
  const padded = Math.ceil(text.length / 4) * 4
  const t = new Uint8Array(padded).fill(0x20)
  t.set(text)
  const rest = buf.subarray(20 + jl)
  const out = new Uint8Array(20 + padded + rest.length)
  const o = new DataView(out.buffer)
  o.setUint32(0, 0x46546c67, true)
  o.setUint32(4, 2, true)
  o.setUint32(8, out.length, true)
  o.setUint32(12, padded, true)
  o.setUint32(16, 0x4e4f534a, true)
  out.set(t, 20)
  out.set(rest, 20 + padded)
  return out
}

function stripBadges(doc, names) {
  if (!names?.length) return 0
  let n = 0
  doc.getRoot().listNodes().forEach((node) => {
    const name = node.getName()
    if (!names.some((k) => name === k || name.startsWith(`${k}_`))) return
    node.traverse((child) => { const mesh = child.getMesh(); if (mesh) { child.setMesh(null); n += 1 } })
  })
  return n
}

async function paintTextures(doc, paint) {
  if (!paint) return
  for (const mat of doc.getRoot().listMaterials()) {
    const how = paint[mat.getName()]
    const tex = how && mat.getBaseColorTexture()
    if (!tex) continue
    const img = sharp(Buffer.from(tex.getImage()))
    const { width, height } = await img.metadata()
    let out
    if (how === 'plain') {
      const { channels } = await img.stats()
      const rgb = channels.slice(0, 3).map((c) => Math.round(c.mean))
      out = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).png().toBuffer()
    } else {
      const boxes = how.map(([x0, y0, x1, y1, rgb]) => {
        const w = Math.max(1, Math.round((x1 - x0) * width))
        const h = Math.max(1, Math.round((y1 - y0) * height))
        return { input: { create: { width: w, height: h, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }, left: Math.round(x0 * width), top: Math.round(y0 * height) }
      })
      out = await img.composite(boxes).png().toBuffer()
    }
    tex.setImage(new Uint8Array(out)).setMimeType('image/png')
  }
}

function triangles(doc) {
  let t = 0
  doc.getRoot().listMeshes().forEach((m) => m.listPrimitives().forEach((p) => {
    t += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION')?.getCount() ?? 0) / 3
  }))
  return Math.round(t)
}

async function build(io, model, kind) {
  const doc = await io.readBinary(repair(new Uint8Array(fs.readFileSync(path.join(ROOT, model.src)))))
  const stripped = stripBadges(doc, model.strip)
  await paintTextures(doc, model.paint)
  const before = triangles(doc)
  // a model stored as separate triangles (flat normals) can't be simplified: its garage copy drops
  // the normals so the corners can merge (the game works them out again when it loads the model)
  if (kind === 'garage' && model.dropNormals) {
    doc.getRoot().listMeshes().forEach((m) => m.listPrimitives().forEach((p) => p.setAttribute('NORMAL', null)))
  }
  // (the drive copy keeps its parts apart: the game finds the body shell and any ground plane by part;
  // the garage copy merges parts sharing a material, for fewer draw calls with 17 cars in view)
  const steps = [dedup(), flatten(), ...(kind === 'garage' && model.join !== false ? [join({ keepNamed: false })] : []), weld(), resample(), prune()]
  if (kind === 'garage' && model.garageTris && before > model.garageTris) {
    steps.push(simplify({ simplifier: MeshoptSimplifier, ratio: model.garageTris / before, error: model.simplifyError || 0.01, lockBorder: false }))
  }
  steps.push(
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: kind === 'garage' ? [512, 512] : [1024, 1024], quality: kind === 'garage' ? 78 : 88 }),
    meshopt({ encoder: MeshoptEncoder, level: kind === 'garage' ? 'high' : 'medium' }),
    prune(),
  )
  await doc.transform(...steps)
  const out = path.join(ROOT, kind, `${model.id}.glb`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  await io.write(out, doc)
  return { stripped, before, after: triangles(doc), kb: Math.round(fs.statSync(out).size / 1024) }
}

await MeshoptEncoder.ready
await MeshoptSimplifier.ready
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder })
void EXTMeshoptCompression
for (const model of MODELS) {
  if (only.length && !only.includes(model.id)) continue
  const srcKb = Math.round(fs.statSync(path.join(ROOT, model.src)).size / 1024)
  for (const kind of ['drive', 'garage']) {
    const r = await build(io, model, kind)
    console.log(`${model.id.padEnd(7)} ${kind.padEnd(6)} ${String(srcKb).padStart(6)} KB -> ${String(r.kb).padStart(5)} KB  tris ${r.before} -> ${r.after}${r.stripped ? `  badges removed: ${r.stripped}` : ''}`)
  }
}
