// Everything that stands up and doesn't move, in WebGL: buildings (walls with Chennai facades,
// roofs, rooftop tanks, ground-floor shops with their boards and awnings), trees, street lamps,
// flyover decks with their parapets and pillars, and metro viaducts with their piers.
// All of it is built from what the world already holds (world.grid.building / tree / lamp /
// deckLamp / deck / viaduct / vpillar): the same footprints, heights, colours and shop rows the
// 2D renderer paints, never anything invented. Built in chunks around the camera, like the ground.
//
// Game space: x = east, z = north, y = up. Three space: x = east, y = up, z = -north.

import * as THREE from 'three'
import { TEXT_LAYER } from './Composite'
import { addSkyReflection } from './skyReflect'
import { roofTanks } from '../core/HomeDrivingRender'
import { facadeAtlas, concreteTexture, shutterTexture, glowTexture, TextAtlas, foliageAtlas } from './textures3d'
import { muralTexture, muralCell, muralOn, muralPick } from './murals'
import { buildingDoors } from '../core/driveDoors'

const CHUNK = 192

// foliage atlas cells (see textures3d.foliageAtlas): 4 x 2 cells
const FOLIAGE_UV = Array.from({ length: 8 }, (_, i) => {
  const r = Math.floor(i / 4)
  return { u0: (i % 4) / 4 + 0.004, u1: (i % 4 + 1) / 4 - 0.004, v0: 1 - (r + 1) / 2 + 0.004, v1: 1 - r / 2 - 0.004 }
})
const TREE_KINDS = ['neem', 'rain', 'neem', 'gulmohar', 'palm', 'ashoka', 'neem', 'palm']
// trunk: share of the height under the crown; cy: crown centre; spread / size / depth / tall /
// flat: crown shape; cells: atlas cells the leaf cards use
const TREE_SHAPES = {
  neem: { trunk: 0.5, girth: 1, cy: 0.72, clumps: 7, spread: 1, size: 1.2, depth: 0.22, tall: 0.8, flat: 0, cells: [0, 0, 7], bark: [86, 70, 58], limbs: true },
  rain: { trunk: 0.45, girth: 1.4, cy: 0.74, clumps: 9, spread: 1.25, size: 1.15, depth: 0.12, tall: 0.55, flat: 0.5, cells: [0, 7], bark: [70, 62, 56], limbs: true },
  gulmohar: { trunk: 0.5, girth: 1.1, cy: 0.76, clumps: 7, spread: 1.2, size: 1.1, depth: 0.14, tall: 0.6, flat: 0.4, cells: [0, 6, 6], bark: [96, 84, 72], limbs: true },
  ashoka: { trunk: 0.12, girth: 0.7, cy: 0.55, clumps: 7, spread: 0.35, size: 0.85, depth: 0.7, tall: 1.6, flat: 0, cells: [7, 7, 0], bark: [80, 66, 54], limbs: false },
}
const GRID_CELL = 64
const BUILD_RADIUS = 460
const DROP_RADIUS = 800
const LEVEL_HEIGHT = 3.1

const lin = (rgb) => new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace)
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const hashText = (text) => {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}

/* ------------------------------------------------------------------ geometry */

// Triangles for one material. Points come in game space; each triangle is turned to face along
// the normal it is given (or its own, if none), so winding never matters.
export class Geo {
  constructor(extra = null) {
    this.pos = []
    this.nor = []
    this.uv = []
    this.col = []
    this.extra = extra ? [] : null
    this.extraSize = extra || 0
  }

  get empty() { return this.pos.length === 0 }

  // a, b, c: [x, y, z] game space; n: [nx, ny, nz] game space or null; uvs: [[u, v] x3]
  tri(a, b, c, n, color, uvs = null, extra = null, normals = null) {
    const ax = a[0]; const ay = a[1]; const az = -a[2]
    const bx = b[0]; const by = b[1]; const bz = -b[2]
    const cx = c[0]; const cy = c[1]; const cz = -c[2]
    // geometric normal in three space
    const ux = bx - ax; const uy = by - ay; const uz = bz - az
    const vx = cx - ax; const vy = cy - ay; const vz = cz - az
    let gx = uy * vz - uz * vy
    let gy = uz * vx - ux * vz
    let gz = ux * vy - uy * vx
    const nl = n ? Math.hypot(n[0], n[1], n[2]) || 1 : 1
    const want = n ? [n[0] / nl, n[1] / nl, -n[2] / nl] : null
    let flip = false
    if (want && gx * want[0] + gy * want[1] + gz * want[2] < 0) flip = true
    const gl = Math.hypot(gx, gy, gz) || 1
    if (!want) { gx /= gl; gy /= gl; gz /= gl }
    const N = want || [gx, gy, gz]
    const order = flip ? [0, 2, 1] : [0, 1, 2]
    const P = [[ax, ay, az], [bx, by, bz], [cx, cy, cz]]
    order.forEach((i) => {
      this.pos.push(P[i][0], P[i][1], P[i][2])
      if (normals) this.nor.push(normals[i][0], normals[i][1], -normals[i][2])
      else this.nor.push(N[0], N[1], N[2])
      this.uv.push(uvs ? uvs[i][0] : 0, uvs ? uvs[i][1] : 0)
      this.col.push(color.r, color.g, color.b)
      if (this.extra) for (let k = 0; k < this.extraSize; k += 1) this.extra.push(extra[k])
    })
  }

  // a quad a-b-c-d (any winding), facing n
  quad(a, b, c, d, n, color, uvs = null, extra = null) {
    this.tri(a, b, c, n, color, uvs && [uvs[0], uvs[1], uvs[2]], extra)
    this.tri(a, c, d, n, color, uvs && [uvs[0], uvs[2], uvs[3]], extra)
  }

  geometry(extraName) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    if (this.extra) g.setAttribute(extraName, new THREE.Float32BufferAttribute(this.extra, this.extraSize))
    g.computeBoundingSphere()
    return g
  }
}

// an upright cylinder (or tapered trunk) from y0 to y1, with a lid
export function cylinder(geo, x, z, y0, y1, r0, r1, color, sides = 10, lid = true) {
  for (let i = 0; i < sides; i += 1) {
    const a0 = (i / sides) * Math.PI * 2
    const a1 = ((i + 1) / sides) * Math.PI * 2
    const c0 = Math.cos(a0); const s0 = Math.sin(a0)
    const c1 = Math.cos(a1); const s1 = Math.sin(a1)
    const am = (a0 + a1) / 2
    geo.quad(
      [x + c0 * r0, y0, z + s0 * r0], [x + c1 * r0, y0, z + s1 * r0],
      [x + c1 * r1, y1, z + s1 * r1], [x + c0 * r1, y1, z + s0 * r1],
      [Math.cos(am), 0, Math.sin(am)], color,
    )
    if (lid) geo.tri([x, y1, z], [x + c0 * r1, y1, z + s0 * r1], [x + c1 * r1, y1, z + s1 * r1], [0, 1, 0], color)
  }
}

// a box centred at (cx, cz), half-length hu along (ux, uz), half-width hn across, from y0 to y1
export function box(geo, cx, cz, ux, uz, hu, hn, y0, y1, color, bottom = false) {
  const nx = uz
  const nz = -ux
  const c = (a, b, y) => [cx + ux * hu * a + nx * hn * b, y, cz + uz * hu * a + nz * hn * b]
  geo.quad(c(1, -1, y0), c(1, 1, y0), c(1, 1, y1), c(1, -1, y1), [ux, 0, uz], color)
  geo.quad(c(-1, -1, y0), c(-1, 1, y0), c(-1, 1, y1), c(-1, -1, y1), [-ux, 0, -uz], color)
  geo.quad(c(-1, 1, y0), c(1, 1, y0), c(1, 1, y1), c(-1, 1, y1), [nx, 0, nz], color)
  geo.quad(c(-1, -1, y0), c(1, -1, y0), c(1, -1, y1), c(-1, -1, y1), [-nx, 0, -nz], color)
  geo.quad(c(-1, -1, y1), c(1, -1, y1), c(1, 1, y1), c(-1, 1, y1), [0, 1, 0], color)
  if (bottom) geo.quad(c(-1, -1, y0), c(1, -1, y0), c(1, 1, y0), c(-1, 1, y0), [0, -1, 0], color)
}

// A mural wrapped round a pier of radius r, y0 to y1: a tall mural, `copies` times round it
// (so it keeps about its proportions on a fat pier)
function muralBand(geo, x, z, r, y0, y1, k, copies) {
  const cell = muralCell('tall', k)
  const sides = 8 * copies
  const R = r + 0.025
  const white = new THREE.Color(1, 1, 1)
  for (let i = 0; i < sides; i += 1) {
    const a0 = (i / sides) * Math.PI * 2
    const a1 = ((i + 1) / sides) * Math.PI * 2
    const f0 = (i % 8) / 8
    const f1 = (i % 8 + 1) / 8
    const ua = cell.u0 + (cell.u1 - cell.u0) * f0
    const ub = cell.u0 + (cell.u1 - cell.u0) * f1
    const P = (a, y) => [x + Math.cos(a) * R, y, z + Math.sin(a) * R]
    const am = (a0 + a1) / 2
    geo.quad(P(a0, y0), P(a1, y0), P(a1, y1), P(a0, y1), [Math.cos(am), 0, Math.sin(am)], white,
      [[ua, cell.v0], [ub, cell.v0], [ub, cell.v1], [ua, cell.v1]])
  }
}

/* ------------------------------------------------------------------ the facade material */

// MeshStandardMaterial plus: an atlas of bay-by-floor facade cells picked per building, plaster
// tinted by the wall colour (glass keeps its own), street dirt splashed up the bottom of the
// wall, and windows lit at random after dark (as many as LIGHT.windowLit says).
function facadeMaterial(map) {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0.92, metalness: 0 })
  m.userData.uniforms = { uLit: { value: 0 }, uLitK: { value: 0 } }
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, m.userData.uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 facade;
varying vec4 vFacade;
varying vec2 vCell;
varying float vY;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
vFacade = facade;
vCell = uv;
vY = position.y;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uLit;
uniform float uLitK;
varying vec4 vFacade;
varying vec2 vCell;
varying float vY;`)
      .replace('#include <map_fragment>', `
vec2 cellUv = fract(vCell);
float variant = vFacade.x;
vec2 origin = vec2(mod(variant, 2.0), floor(variant / 2.0));
if (variant > 3.5) { origin = vec2(0.0); cellUv.x *= 0.25; }
vec2 g = vCell * (variant > 3.5 ? vec2(0.125, 0.5) : vec2(0.5));
vec4 facadeTex = textureGrad(map, (origin + cellUv) * 0.5, dFdx(g), dFdy(g));
float glass = variant > 3.5 ? 0.0 : 1.0 - step(0.92, facadeTex.a);
vec3 tintCol = vFacade.yzw;
diffuseColor.rgb *= mix(facadeTex.rgb * tintCol, facadeTex.rgb, glass);
diffuseColor.rgb *= mix(0.7, 1.0, smoothstep(0.0, 0.9, vY));
`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.2, glass);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  vec2 win = floor(vCell);
  float h = fract(sin(dot(win + vec2(vFacade.x * 17.0, floor(vY / 400.0)), vec2(12.9898, 78.233)) + dot(tintCol, vec3(91.7, 37.3, 13.1))) * 43758.5453);
  float lit = glass * step(h, uLit);
  vec3 warm = mix(vec3(1.0, 0.72, 0.38), vec3(1.0, 0.9, 0.7), step(0.5, fract(h * 13.0)));
  totalEmissiveRadiance += lit * warm * uLitK;
}`)
  }
  return m
}

const NO_CAST = new Set(['text', 'paint', 'mural'])

/* ------------------------------------------------------------------ the layer */

const SOURCES = ['building', 'tree', 'lamp', 'deckLamp', 'deck', 'viaduct', 'vpillar']
function signature(world, cx, cz) {
  let sum = 0
  const per = CHUNK / GRID_CELL
  SOURCES.forEach((name, k) => {
    const grid = world.grid[name]
    if (!grid?.cells) return
    for (let i = 0; i < per; i += 1) {
      for (let j = 0; j < per; j += 1) {
        const list = grid.cells.get((cx * per + i + 30000) * 60000 + (cz * per + j + 30000))
        if (!list) continue
        let dead = 0
        for (let q = 0; q < list.length; q += 1) {
          if (list[q].dead) dead += 1
          // piers settle sideways when a road under them loads later
          if (name === 'vpillar') sum += Math.round(list[q].x * 3 + list[q].z * 7)
        }
        sum += (list.length * 31 + dead * 7) * (k + 1) * (i * per + j + 1)
      }
    }
  })
  return sum
}

export class StructureLayer {
  constructor(scene, renderer, tarMaterial) {
    this.scene = scene
    const maxAniso = renderer.capabilities.getMaxAnisotropy()
    const facade = facadeAtlas()
    facade.anisotropy = Math.min(8, maxAniso)
    const concrete = concreteTexture()
    this.text = new TextAtlas()
    const plain = (opts = {}) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, ...opts })
    this.mats = {
      wall: addSkyReflection(facadeMaterial(facade)), // window glass mirrors the sky
      roof: plain({ map: concrete, roughness: 0.95 }),
      plain: plain(),
      shiny: addSkyReflection(plain({ roughness: 0.45 })), // tanks, steel
      inside: plain({ emissive: new THREE.Color(0, 0, 0) }), // open shops: lit from inside after dark
      shutter: plain({ map: shutterTexture(), roughness: 0.6, metalness: 0.2 }),
      // pulled forward a few pixels' worth of depth: in the pixel look the board behind is tested at
      // its coarse depth, which would otherwise swallow rows of letters
      text: new THREE.MeshStandardMaterial({ map: this.text.texture, transparent: true, alphaTest: 0.35, roughness: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -4 }),
      foliage: plain({ map: foliageAtlas(), alphaTest: 0.45, roughness: 0.85 }),
      lampOn: plain({ emissive: new THREE.Color(0, 0, 0) }),
      deckTop: tarMaterial,
      paint: plain({ roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      // street murals (murals.js), painted on blank walls and piers
      mural: plain({ map: muralTexture(), roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    }
    this.glowMat = new THREE.PointsMaterial({
      map: glowTexture(), color: new THREE.Color(1, 0.8, 0.5), size: 2.4, sizeAttenuation: true, // (a small halo: a big one smeared the pixels round the lamp)
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0,
    })
    this.foliageDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: this.mats.foliage.map, alphaTest: 0.45 })
    this.chunks = new Map()
    this.world = null
    this.revision = -1
  }

  reset() {
    this.chunks.forEach((c) => this.disposeChunk(c))
    this.chunks.clear()
  }

  /* ---- buildings */

  addBuilding(geo, b, world) {
    const idHash = hashText(String(b.id))
    const variant = b.height > 22 ? 2 : idHash % 4
    const shade = 0.92 + ((idHash >>> 8) % 17) / 100 // no two neighbours quite the same paint
    // the doors (shop fronts, front doors, your home and garage): holes in the wall, see Doors3D
    const doors = world ? buildingDoors(b, world) : []
    b.faces.forEach((face, fi) => {
      const p = face.p
      const n = face.n
      const count = p.length / 3
      const pt = (i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]
      const base = lin(face.base || face.rgb)
      if (Math.abs(n[1]) < 0.05) {
        // a wall: uv = (bay, floor) from where its window row starts
        const w = face.win
        const tint = base.clone().multiplyScalar(shade)
        let uvOf
        let v
        if (w) {
          const bays = Math.max(1, Math.floor((w.len - 1.2) / 3))
          const spacing = w.len / bays
          uvOf = (q) => [((q[0] - w.ax) * w.ux + (q[2] - w.az) * w.uz) / spacing, (q[1] - w.y0) / w.floorH]
          v = variant
        } else {
          const a = pt(0)
          const dx = p[3] - p[0]
          const dz = p[5] - p[2]
          const l = Math.hypot(dx, dz) || 1
          uvOf = (q) => [((q[0] - a[0]) * dx + (q[2] - a[2]) * dz) / l / 3, q[1] / LEVEL_HEIGHT]
          v = 4
        }
        const extra = [v, tint.r, tint.g, tint.b]
        const holes = w ? doors.filter((d) => d.fi === fi) : []
        if (!(holes.length && this.wallWithHoles(geo, w, p, count, n, base, uvOf, extra, holes))) {
          for (let i = 1; i + 1 < count; i += 1) {
            const A = pt(0); const B = pt(i); const C = pt(i + 1)
            geo.wall.tri(A, B, C, n, base, [uvOf(A), uvOf(B), uvOf(C)], extra)
          }
        }
        if (!w && b.height >= 7) this.addWallMural(geo, b, p, n, count, idHash)
        if (w?.shop) this.addShops(geo, w, Boolean(world))
        if (w && world && b.height < 40) this.addDetails(geo, b, w, base, world)
        return
      }
      // a roof (flat, pitched or the top of a stair room)
      const contour = []
      for (let i = 0; i < count; i += 1) contour.push(new THREE.Vector2(p[i * 3], p[i * 3 + 2]))
      const tris = count <= 4 ? (count === 3 ? [[0, 1, 2]] : [[0, 1, 2], [0, 2, 3]]) : THREE.ShapeUtils.triangulateShape(contour, [])
      const uvOf = (q) => [q[0] / 5, q[2] / 5]
      tris.forEach(([i, j, k]) => {
        const A = pt(i); const B = pt(j); const C = pt(k)
        geo.roof.tri(A, B, C, n, base, [uvOf(A), uvOf(B), uvOf(C)])
      })
    })
    // black plastic water tanks (and the stair room) on flat roofs
    if (b.tanks === undefined) b.tanks = roofTanks(b)
    b.tanks?.forEach((t) => {
      if (t.room) {
        box(geo.plain, t.x, t.z, 1, 0, 1.3, 1.3, t.y, t.y + 2.4, lin(b.faces[0]?.base || [200, 196, 186]))
        return
      }
      cylinder(geo.shiny, t.x, t.z, t.y, t.y + t.h, t.r, t.r, lin(t.blue ? [40, 90, 160] : [34, 36, 38]), 12)
    })
  }

  // A rectangular wall with its door openings left out (as rectangles round them). false if the
  // wall isn't a plain rectangle along its window row (then it is drawn whole).
  wallWithHoles(geo, w, p, count, n, base, uvOf, extra, holes) {
    if (count !== 4) return false
    const us = []
    const ys = []
    for (let i = 0; i < 4; i += 1) {
      us.push((p[i * 3] - w.ax) * w.ux + (p[i * 3 + 2] - w.az) * w.uz)
      ys.push(p[i * 3 + 1])
      // every corner on the window row's line
      if (Math.abs((p[i * 3] - w.ax) * w.uz - (p[i * 3 + 2] - w.az) * w.ux) > 0.05) return false
    }
    const u0 = Math.min(...us)
    const u1 = Math.max(...us)
    const y0 = Math.min(...ys)
    const y1 = Math.max(...ys)
    for (let i = 0; i < 4; i += 1) {
      if (Math.min(Math.abs(us[i] - u0), Math.abs(us[i] - u1)) > 0.05 || Math.min(Math.abs(ys[i] - y0), Math.abs(ys[i] - y1)) > 0.05) return false
    }
    const P = (u, y) => [w.ax + w.ux * u, y, w.az + w.uz * u]
    const crossDot = (A, B, C) => {
      const ex = [B[0] - A[0], B[1] - A[1], B[2] - A[2]]
      const fx = [C[0] - A[0], C[1] - A[1], C[2] - A[2]]
      return (ex[1] * fx[2] - ex[2] * fx[1]) * n[0] + (ex[2] * fx[0] - ex[0] * fx[2]) * n[1] + (ex[0] * fx[1] - ex[1] * fx[0]) * n[2]
    }
    // the wall's own triangles' winding, kept for the pieces
    const sign = crossDot([p[0], p[1], p[2]], [p[3], p[4], p[5]], [p[6], p[7], p[8]]) >= 0
    const rect = (a, b, c, d) => {
      if (b - a < 0.01 || d - c < 0.01) return
      const A = P(a, c); const B = P(b, c); const C = P(b, d); const D = P(a, d)
      const facing = (crossDot(A, B, C) >= 0) === sign
      if (facing) {
        geo.wall.tri(A, B, C, n, base, [uvOf(A), uvOf(B), uvOf(C)], extra)
        geo.wall.tri(A, C, D, n, base, [uvOf(A), uvOf(C), uvOf(D)], extra)
      } else {
        geo.wall.tri(A, C, B, n, base, [uvOf(A), uvOf(C), uvOf(B)], extra)
        geo.wall.tri(A, D, C, n, base, [uvOf(A), uvOf(D), uvOf(C)], extra)
      }
    }
    const cut = holes
      .map((h) => ({ a: Math.max(u0, h.u0), b: Math.min(u1, h.u1), c: Math.max(y0, w.y0 + h.y0), d: Math.min(y1, w.y0 + h.y1) }))
      .filter((h) => h.b > h.a + 0.1 && h.d > h.c + 0.1)
      .sort((h, k) => h.a - k.a)
    if (!cut.length) return false
    const band = Math.max(...cut.map((h) => h.d))
    rect(u0, u1, band, y1) // above the openings
    let at = u0
    cut.forEach((h) => {
      rect(at, h.a, y0, band) // between openings
      rect(h.a, h.b, h.d, band) // over this one
      rect(h.a, h.b, y0, h.c) // under it (a doorstep)
      at = Math.max(at, h.b)
    })
    rect(at, u1, y0, band)
    return true
  }

  // Ground-floor shops: the same units the 2D renderer paints (open and lit, glass fronted, or
  // shuttered), with the painted signboard, the name on it, the green "Ellars accepted" strip
  // and a striped awning over the footpath.
  // live: the shop fronts are openings with a shutter and the shop inside (Doors3D draws those)
  addShops(geo, w, live = false) {
    const nx = w.uz
    const nz = -w.ux
    const n = [nx, 0, nz]
    const at = (u, y, out = 0.04) => [w.ax + w.ux * u + nx * out, w.y0 + y, w.az + w.uz * u + nz * out]
    const quad = (target, u0, u1, y0, y1, out, color, uvs = null) => target.quad(at(u0, y0, out), at(u1, y0, out), at(u1, y1, out), at(u0, y1, out), n, color, uvs)
    const text = (label, rgb, u0, width, y0, height, out) => {
      const e = this.text.get(label, rgb)
      let tw = Math.min(width, height * e.aspect)
      let th = tw / e.aspect
      if (th > height) { th = height; tw = th * e.aspect }
      const a = u0 + (width - tw) / 2
      const b = y0 + (height - th) / 2
      geo.text.quad(at(a, b, out), at(a + tw, b, out), at(a + tw, b + th, out), at(a, b + th, out), n, new THREE.Color(1, 1, 1),
        [[e.u0, e.v0], [e.u1, e.v0], [e.u1, e.v1], [e.u0, e.v1]])
    }
    w.shop.units.forEach((shop, k) => {
      const { u0, u1 } = shop
      if (u1 - u0 < 1.2) return
      const big = shop.size || 0
      const top = big ? Math.min(w.floorH, 4.2) : Math.min(w.floorH, 3.4)
      const boardH = big === 2 ? 1.25 : big === 1 ? 0.95 : 0.75
      const front = top - boardH - 0.2
      if (live) {
        // (the opening, its shutter and the shop inside: Doors3D)
      } else if (big && shop.open) {
        quad(geo.inside, u0, u1, 0, front, 0.04, lin([70, 96, 108]))
        const m = Math.max(2, Math.round((u1 - u0) / 2.2))
        for (let i = 1; i < m; i += 1) {
          const u = u0 + ((u1 - u0) * i) / m
          quad(geo.shiny, u - 0.05, u + 0.05, 0, front, 0.06, lin([60, 62, 66]))
        }
        quad(geo.shiny, u0, u1, front - 0.08, front, 0.06, lin([60, 62, 66]))
      } else if (shop.open) {
        quad(geo.inside, u0, u1, 0, front, 0.04, lin([46, 40, 34]))
        const m = Math.max(2, Math.floor((u1 - u0) / 0.9))
        for (let i = 0; i < m; i += 1) {
          const a = u0 + ((u1 - u0) * i) / m + 0.1
          const b = u0 + ((u1 - u0) * (i + 1)) / m - 0.1
          const rgb = SHOP_GOODS[(w.seed + k * 5 + i * 7) % SHOP_GOODS.length]
          quad(geo.plain, a, b, 0.5, Math.min(1.5, front - 0.2), 0.06, lin(rgb))
        }
      } else {
        quad(geo.shutter, u0, u1, 0, front, 0.04, lin([150, 156, 160]), [[u0, 0], [u1, 0], [u1, front], [u0, front]])
      }
      const b0 = top - boardH - 0.15
      const b1 = top - 0.15
      quad(geo.plain, u0 - 0.1, u1 + 0.1, b0, b1, 0.08, lin(shop.board))
      const light = shop.board[0] + shop.board[1] + shop.board[2] > 540
      const textW = Math.min(u1 - u0, big ? 4 + (u1 - u0) * 0.5 : u1 - u0)
      text(shop.name, light ? [180, 24, 30] : [255, 250, 236], u0 + (u1 - u0 - textW) / 2, textW, b0 + 0.04, boardH - 0.08, 0.1)
      if (shop.ellar) {
        quad(geo.plain, u0, u1, b0 - 0.26, b0 - 0.02, 0.09, lin([18, 150, 84]))
        text('ELLARS ACCEPTED', [240, 255, 240], u0 + 0.1, u1 - u0 - 0.2, b0 - 0.24, 0.2, 0.11)
      }
      if (shop.awning && !big) {
        const m = Math.max(3, Math.floor((u1 - u0) / 0.6))
        for (let i = 0; i < m; i += 1) {
          const a = u0 + ((u1 - u0) * i) / m
          const b = u0 + ((u1 - u0) * (i + 1)) / m
          const color = lin(i % 2 ? [236, 232, 220] : shop.board)
          // sloping out and down: lit from above, so it faces up and out
          geo.plain.quad(at(a, b0 - 0.05, 0.1), at(b, b0 - 0.05, 0.1), at(b, b0 - 0.55, 1.2), at(a, b0 - 0.55, 1.2), [nx * 0.4, 0.9, nz * 0.4], color)
        }
      }
    })
  }

  // Life on a street-facing wall: balconies with plastered parapets, the outdoor units of split
  // ACs hung beside the windows, a front door with a sunshade and a step (where the ground floor
  // isn't a shop), all fixed per bay and floor from the wall's own seed. Walls that don't face a
  // street get the odd AC unit only.
  addDetails(geo, b, w, wallRgb, world) {
    const nx = w.uz
    const nz = -w.ux
    const mx = w.ax + w.ux * w.len / 2
    const mz = w.az + w.uz * w.len / 2
    const street = world.isOnRoad(mx + nx * 6, mz + nz * 6, 1.5) || world.isOnRoad(mx + nx * 12, mz + nz * 12, 1.5)
    const bays = Math.max(1, Math.floor((w.len - 1.2) / 3))
    const spacing = w.len / bays
    const floors = w.floors
    const fh = w.floorH
    const at = (u, y, out) => [w.ax + w.ux * u + nx * out, w.y0 + y, w.az + w.uz * u + nz * out]
    const wall = wallRgb ? wallRgb.clone() : lin([220, 214, 200]) // (a THREE.Color)
    const slab = wall.clone().multiplyScalar(0.95)
    const grey = lin([214, 216, 214])
    let seed = w.seed >>> 0
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
    const houseLike = floors <= 6
    for (let f = 0; f < floors; f += 1) {
      for (let k = 0; k < bays; k += 1) {
        const r = rnd()
        const uc = (k + 0.5) * spacing
        const y = f * fh
        if (f === 0) {
          if (w.shop || !street) continue
          // the front door, once per wall, in a middle bay
          const yours = world.homeItem?.building === b.id || world.garageItem?.building === b.id // (its door is your home's / garage's)
          if (k === Math.floor(bays / 2) && houseLike && !yours && w.y0 <= 0.5) {
            const dw = 0.55
            const dh = Math.min(2.15, fh - 0.5)
            // (the door itself swings open: Doors3D; this is its frame)
            const jamb = lin([70, 52, 38])
            geo.plain.quad(at(uc - dw - 0.08, 0.15, 0.03), at(uc - dw, 0.15, 0.03), at(uc - dw, dh, 0.03), at(uc - dw - 0.08, dh, 0.03), [nx, 0, nz], jamb)
            geo.plain.quad(at(uc + dw, 0.15, 0.03), at(uc + dw + 0.08, 0.15, 0.03), at(uc + dw + 0.08, dh, 0.03), at(uc + dw, dh, 0.03), [nx, 0, nz], jamb)
            geo.plain.quad(at(uc - dw - 0.08, dh, 0.025), at(uc + dw + 0.08, dh, 0.025), at(uc + dw + 0.08, dh + 0.1, 0.025), at(uc - dw - 0.08, dh + 0.1, 0.025), [nx, 0, nz], slab)
            box(geo.plain, at(uc, 0, 0.35)[0], at(uc, 0, 0.35)[2], w.ux, w.uz, dw + 0.3, 0.35, w.y0, w.y0 + 0.15, lin([170, 166, 158]))
            const sh = at(uc, dh + 0.25, 0.3)
            box(geo.plain, sh[0], sh[2], w.ux, w.uz, dw + 0.35, 0.3, sh[1] - 0.06, sh[1], slab)
          }
          continue
        }
        if (street && houseLike && r < 0.34) {
          // a balcony: slab, parapet on three sides, a rail on top
          const half = spacing * 0.42
          const depth = 0.85
          const c = at(uc, y, depth / 2)
          box(geo.plain, c[0], c[2], w.ux, w.uz, half, depth / 2, c[1] - 0.12, c[1], slab, true)
          const fr = at(uc, y, depth - 0.05)
          box(geo.plain, fr[0], fr[2], w.ux, w.uz, half, 0.05, c[1], c[1] + 0.9, wall)
          ;[-1, 1].forEach((sd) => {
            const sp = at(uc + sd * (half - 0.05), y, depth / 2)
            box(geo.plain, sp[0], sp[2], w.ux, w.uz, 0.05, depth / 2, c[1], c[1] + 0.9, wall)
          })
          box(geo.shiny, fr[0], fr[2], w.ux, w.uz, half, 0.03, c[1] + 0.9, c[1] + 0.95, lin([70, 74, 78]))
        } else if (r < (street ? 0.58 : 0.12)) {
          // a split AC's outdoor unit beside the window, on its bracket
          const side = r * 100 % 2 < 1 ? 1 : -1
          const u = uc + side * (spacing * 0.36)
          const c = at(u, y + 0.55, 0.2)
          box(geo.plain, c[0], c[2], w.ux, w.uz, 0.38, 0.15, c[1], c[1] + 0.55, grey, true)
          const fan = at(u - 0.06, y + 0.83, 0.351)
          const g = 0.2
          geo.plain.quad([fan[0] - w.ux * g, fan[1] - g, fan[2] - w.uz * g], [fan[0] + w.ux * g, fan[1] - g, fan[2] + w.uz * g], [fan[0] + w.ux * g, fan[1] + g, fan[2] + w.uz * g], [fan[0] - w.ux * g, fan[1] + g, fan[2] - w.uz * g], [nx, 0, nz], lin([60, 64, 66]))
          const br = at(u, y + 0.5, 0.2)
          box(geo.shiny, br[0], br[2], w.ux, w.uz, 0.4, 0.17, br[1], br[1] + 0.04, lin([60, 60, 60]))
        }
      }
    }
  }

  /* ---- trees, lamps */

  // Chennai's street trees, by species (OSM trees get one from their position): neem and rain
  // trees with broad umbrella crowns, gulmohar flecked with red, tall narrow ashoka, and coconut
  // palms. Crowns are clumps of leaf cards from the foliage atlas; the cards carry normals
  // pointing out from the crown's centre so it shades like a rounded mass.
  addTree(geo, tree) {
    let seed = (Math.floor(tree.x * 7.31) * 73856093) ^ (Math.floor(tree.z * 5.17) * 19349663)
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
    const kind = tree.kind || TREE_KINDS[(seed >>> 4) % TREE_KINDS.length]
    if (kind === 'palm') { this.addPalm(geo, tree, rnd); return }
    const R = tree.r
    const H = tree.h
    const shape = TREE_SHAPES[kind] || TREE_SHAPES.neem
    const bark = lin(shape.bark)
    const trunkTop = H * shape.trunk
    cylinder(geo.plain, tree.x, tree.z, 0, trunkTop, 0.24 * shape.girth, 0.12 * shape.girth, bark, 7, false)
    // a couple of main limbs into the crown
    for (let i = 0; i < 3 && shape.limbs; i += 1) {
      const a = rnd() * Math.PI * 2
      const ex = tree.x + Math.cos(a) * R * 0.45
      const ez = tree.z + Math.sin(a) * R * 0.45
      const P0 = [tree.x, trunkTop * 0.85, tree.z]
      const P1 = [ex, H * (shape.cy + 0.05), ez]
      const w = 0.07
      geo.plain.quad([P0[0] - w, P0[1], P0[2]], [P0[0] + w, P0[1], P0[2]], [P1[0] + w * 0.5, P1[1], P1[2]], [P1[0] - w * 0.5, P1[1], P1[2]], null, bark)
      geo.plain.quad([P0[0], P0[1], P0[2] - w], [P0[0], P0[1], P0[2] + w], [P1[0], P1[1], P1[2] + w * 0.5], [P1[0], P1[1], P1[2] - w * 0.5], null, bark)
    }
    const cy = H * shape.cy
    const n = shape.clumps + Math.floor(rnd() * 3)
    for (let i = 0; i < n; i += 1) {
      const a = (i / n) * Math.PI * 2 + rnd() * 0.8
      const out = i === 0 ? 0 : (0.4 + rnd() * 0.5) * shape.spread
      const x = tree.x + Math.cos(a) * out * R
      const z = tree.z + Math.sin(a) * out * R
      const y = cy + (i === 0 ? H * 0.06 : (rnd() - 0.45) * H * shape.depth)
      const r = (i === 0 ? 0.7 : 0.45 + rnd() * 0.3) * R * shape.size
      const cell = shape.cells[Math.floor(rnd() * shape.cells.length)]
      const uv = FOLIAGE_UV[cell]
      const color = new THREE.Color(1, 1, 1).multiplyScalar(0.8 + rnd() * 0.35)
      for (let c = 0; c < 5; c += 1) {
        const yaw = rnd() * Math.PI
        const tilt = (rnd() - 0.5) * 1.2 + shape.flat
        const ux = Math.cos(yaw); const uz = Math.sin(yaw)
        const vy = Math.cos(tilt); const vh = Math.sin(tilt)
        const vx = -uz * vh; const vz = ux * vh
        const ox = (rnd() - 0.5) * r * 0.5
        const oz = (rnd() - 0.5) * r * 0.5
        const oy = (rnd() - 0.5) * r * 0.3
        const sy = shape.tall
        const corner = (s, t) => [x + ox + ux * r * s + vx * r * t, y + oy + vy * r * t * sy, z + oz + uz * r * s + vz * r * t]
        const P = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]
        const nrm = P.map((q) => {
          const dx = q[0] - tree.x; const dy = (q[1] - cy) * 1.3 + r * 0.2; const dz = q[2] - tree.z
          const l = Math.hypot(dx, dy, dz) || 1
          return [dx / l, dy / l, dz / l]
        })
        const UV = [[uv.u0, uv.v0], [uv.u1, uv.v0], [uv.u1, uv.v1], [uv.u0, uv.v1]]
        const cn = [-uz * vy, uz * vx - ux * vz, ux * vy]
        ;[1, -1].forEach((sgn) => {
          const face = [cn[0] * sgn, cn[1] * sgn, cn[2] * sgn]
          ;[[0, 1, 2], [0, 2, 3]].forEach((t) => {
            geo.foliage.tri(P[t[0]], P[t[1]], P[t[2]], face, color, [UV[t[0]], UV[t[1]], UV[t[2]]], null, [nrm[t[0]], nrm[t[1]], nrm[t[2]]])
          })
        })
      }
    }
  }

  // A coconut palm: a slim ringed trunk with a gentle lean and curve, and a crown of drooping
  // fronds (each a bent strip of the frond card), a cluster of nuts under them.
  addPalm(geo, tree, rnd) {
    const H = tree.h
    const lean = rnd() * Math.PI * 2
    const bend = 0.04 + rnd() * 0.06
    const lx = Math.cos(lean)
    const lz = Math.sin(lean)
    const bark = lin([128, 112, 92])
    const N = 6
    let px = tree.x
    let pz = tree.z
    let top = [px, 0, pz]
    for (let i = 0; i < N; i += 1) {
      const y0 = (H * i) / N
      const y1 = (H * (i + 1)) / N
      const off = bend * H * ((i + 1) / N) ** 2
      const nx = tree.x + lx * off
      const nz = tree.z + lz * off
      const r0 = 0.2 - i * 0.012
      const r1 = 0.2 - (i + 1) * 0.012
      for (let k = 0; k < 6; k += 1) {
        const a0 = (k / 6) * Math.PI * 2
        const a1 = ((k + 1) / 6) * Math.PI * 2
        geo.plain.quad(
          [px + Math.cos(a0) * r0, y0, pz + Math.sin(a0) * r0], [px + Math.cos(a1) * r0, y0, pz + Math.sin(a1) * r0],
          [nx + Math.cos(a1) * r1, y1, nz + Math.sin(a1) * r1], [nx + Math.cos(a0) * r1, y1, nz + Math.sin(a0) * r1],
          [Math.cos((a0 + a1) / 2), 0, Math.sin((a0 + a1) / 2)], bark.clone().multiplyScalar(i % 2 ? 0.92 : 1),
        )
      }
      px = nx
      pz = nz
      top = [nx, y1, nz]
    }
    const uv = FOLIAGE_UV[4]
    const fronds = 11 + Math.floor(rnd() * 4)
    for (let f = 0; f < fronds; f += 1) {
      const a = (f / fronds) * Math.PI * 2 + rnd() * 0.3
      const dx = Math.cos(a)
      const dz = Math.sin(a)
      const L = 3.2 + rnd() * 1.2
      const up = 0.2 + rnd() * 0.5
      const W = 0.75
      const color = new THREE.Color(1, 1, 1).multiplyScalar(0.8 + rnd() * 0.3)
      // three joints: rising out of the crown, then arching down
      const pts = [0, 0.4, 0.75, 1].map((t) => {
        const r = L * t
        const y = top[1] + up * Math.sin(t * Math.PI * 0.9) * 1.6 - t * t * 1.8
        return [top[0] + dx * r, y, top[2] + dz * r]
      })
      const sx = -dz * W
      const sz = dx * W
      for (let i = 0; i < 3; i += 1) {
        const a0 = pts[i]
        const a1 = pts[i + 1]
        const u0 = uv.u0 + (uv.u1 - uv.u0) * (i / 3)
        const u1 = uv.u0 + (uv.u1 - uv.u0) * ((i + 1) / 3)
        const P = [[a0[0] - sx, a0[1] - 0.05, a0[2] - sz], [a1[0] - sx, a1[1] - 0.1, a1[2] - sz], [a1[0] + sx, a1[1] - 0.1, a1[2] + sz], [a0[0] + sx, a0[1] - 0.05, a0[2] + sz]]
        const UV = [[u0, uv.v0], [u1, uv.v0], [u1, uv.v1], [u0, uv.v1]]
        const n = [0, 1, 0]
        ;[[0, 1, 2], [0, 2, 3]].forEach((t) => {
          geo.foliage.tri(P[t[0]], P[t[1]], P[t[2]], n, color, [UV[t[0]], UV[t[1]], UV[t[2]]])
          geo.foliage.tri(P[t[0]], P[t[2]], P[t[1]], [0, -1, 0], color.clone().multiplyScalar(0.7), [UV[t[0]], UV[t[2]], UV[t[1]]])
        })
      }
    }
    // coconuts
    for (let i = 0; i < 5; i += 1) {
      const a = rnd() * Math.PI * 2
      box(geo.plain, top[0] + Math.cos(a) * 0.3, top[2] + Math.sin(a) * 0.3, 1, 0, 0.13, 0.13, top[1] - 0.45, top[1] - 0.2, lin(i % 2 ? [120, 140, 50] : [150, 120, 50]))
    }
  }

  addLamp(geo, lamp, glows) {
    const y = lamp.y || 0
    const grey = lin([112, 116, 118])
    cylinder(geo.shiny, lamp.x, lamp.z, y, y + 7.6, 0.09, 0.06, grey, 6, false)
    const arms = lamp.twin ? [1, -1] : [1]
    arms.forEach((s) => {
      const hx = lamp.x + lamp.ax * 1.5 * s
      const hz = lamp.z + lamp.az * 1.5 * s
      box(geo.shiny, lamp.x + lamp.ax * 0.75 * s, lamp.z + lamp.az * 0.75 * s, lamp.ax, lamp.az, 0.75, 0.03, y + 7.52, y + 7.6, grey)
      box(lamp.lit ? geo.lampOn : geo.shiny, hx, hz, lamp.ax, lamp.az, 0.32, 0.13, y + 7.42, y + 7.56, lamp.lit ? lin([255, 240, 210]) : lin([190, 190, 184]), true)
      if (lamp.lit) glows.push(hx, y + 7.38, -hz)
    })
  }

  /* ---- decks, viaducts */

  // A flyover piece: the road on top, the girder under it, crash walls either side (outer and
  // inner faces with a cap; an open side where it merges with the next deck), the painted lines,
  // a jersey divider down a two-way deck, and its pillar.
  addDeck(geo, seg) {
    const half = seg.road.half
    const ext = 0.2
    const ax = seg.ax - seg.ux * ext
    const az = seg.az - seg.uz * ext
    const bx = seg.bx + seg.ux * ext
    const bz = seg.bz + seg.uz * ext
    const nx = seg.uz
    const nz = -seg.ux
    const len = Math.max(seg.len || Math.hypot(seg.bx - seg.ax, seg.bz - seg.az), 0.01)
    const slope = (seg.yb - seg.ya) / len
    const YA = seg.ya - slope * ext
    const YB = seg.yb + slope * ext
    const ga = clamp(YA * 0.6, 0, 1.3)
    const gb = clamp(YB * 0.6, 0, 1.3)
    const pa = clamp(YA * 0.8, 0, 0.9)
    const pb = clamp(YB * 0.8, 0, 0.9)
    const P = (o, ya, yb) => [[ax + nx * o, ya, az + nz * o], [bx + nx * o, yb, bz + nz * o]]
    const concrete = lin([176, 174, 166])
    // the crash walls are painted in metre-long black and white bands on the traffic side and on
    // top (counted along the road, so the bands carry on across pieces): a quad from (o0, y0) to
    // (o1, y1) across, split along the piece wherever the paint changes
    const white = lin([226, 226, 220])
    const black = lin([32, 32, 32])
    const full = len + ext * 2
    const s0 = (seg.road.pts[seg.i]?.s || 0) - ext
    const span = { from: 0, to: full } // the stretch of the piece a wall is being drawn along
    const banded = (o0, y0a, y0b, o1, y1a, y1b, n) => {
      const at = (t, o, ya, yb) => {
        const f = t / full
        return [ax + (bx - ax) * f + nx * o, ya + (yb - ya) * f, az + (bz - az) * f + nz * o]
      }
      for (let t = span.from; t < span.to - 0.01;) {
        const t1 = Math.min(span.to, Math.floor(s0 + t + 1) - s0)
        const rgb = Math.floor(s0 + t + 1e-6) % 2 ? black : white
        geo.plain.quad(at(t, o0, y0a, y0b), at(t1, o0, y0a, y0b), at(t1, o1, y1a, y1b), at(t, o1, y1a, y1b), n, rgb)
        t = t1 > t + 1e-6 ? t1 : t + 1
      }
    }
    // road surface (asphalt photo texture, world uvs like the ground)
    const L = P(-half, YA, YB)
    const R = P(half, YA, YB)
    const uv = (q) => [q[0] / 4.5, q[2] / 4.5]
    const tint = new THREE.Color(1, 1, 1)
    geo.deckTop.quad(L[0], L[1], R[1], R[0], [0, 1, 0], tint, [uv(L[0]), uv(L[1]), uv(R[1]), uv(R[0])])
    // underside
    const LU = P(-half, YA - ga, YB - gb)
    const RU = P(half, YA - ga, YB - gb)
    if (ga + gb > 0.05) geo.plain.quad(LU[0], LU[1], RU[1], RU[0], [0, -1, 0], lin([120, 118, 112]))
    const walls = pa + pb > 0.05
    const wallAt = (sign) => (seg.wall ? seg.wall[sign > 0 ? 1 : '-1'] : { offset: half, open: false })
    // P cut to the stretch [t0, t1] of the piece (metres from its extended start)
    const Pt = (o, ya, yb, t0, t1) => {
      const q = P(o, ya, yb)
      const lerp = (f) => [q[0][0] + (q[1][0] - q[0][0]) * f, q[0][1] + (q[1][1] - q[0][1]) * f, q[0][2] + (q[1][2] - q[0][2]) * f]
      return [lerp(t0 / full), lerp(t1 / full)]
    }
    ;[-1, 1].forEach((sign) => {
      const w = wallAt(sign)
      const out = [nx * sign, 0, nz * sign]
      const inn = [-nx * sign, 0, -nz * sign]
      // the stretches with a wall, and those left open (where another deck carries on alongside)
      const shut = []
      const open = []
      if (w.open) open.push([0, full])
      else {
        let t = 0
        ;(w.gaps || []).forEach(([a, b]) => {
          const ga0 = clamp(a + ext, 0, full)
          const gb0 = clamp(b + ext, 0, full)
          if (ga0 > t) shut.push([t, ga0])
          if (gb0 > ga0) open.push([ga0, gb0])
          t = Math.max(t, gb0)
        })
        if (t < full) shut.push([t, full])
      }
      open.forEach(([t0, t1]) => {
        if (ga + gb <= 0.05) return
        const a = Pt(sign * half, YA - ga, YB - gb, t0, t1); const b = Pt(sign * half, YA, YB, t0, t1)
        geo.plain.quad(a[0], a[1], b[1], b[0], out, concrete)
      })
      shut.forEach(([t0, t1]) => {
        const o = sign * w.offset
        const shared = w.offset < half - 0.05
        const lo = shared ? Pt(o, YA, YB, t0, t1) : Pt(o, YA - ga, YB - gb, t0, t1)
        const hi = Pt(o, YA + pa, YB + pb, t0, t1)
        if (ga + gb + pa + pb > 0.05) geo.plain.quad(lo[0], lo[1], hi[1], hi[0], out, concrete)
        if (walls) {
          span.from = t0
          span.to = t1
          const o2 = sign * (w.offset - 0.3)
          banded(o2, YA, YB, o2, YA + pa, YB + pb, inn)
          banded(o, YA + pa, YB + pb, o2, YA + pa, YB + pb, [0, 1, 0])
          // end caps where a wall stops part-way along the piece
          ;[t0, t1].forEach((t, k) => {
            if ((k === 0 && t <= 0.01) || (k === 1 && t >= full - 0.01)) return
            const e1 = Pt(o, YA, YB + 0, t, t)[0]
            const e2 = Pt(o2, YA, YB, t, t)[0]
            const h1 = Pt(o, YA + pa, YB + pb, t, t)[0]
            const h2 = Pt(o2, YA + pa, YB + pb, t, t)[0]
            const d = k === 0 ? -1 : 1
            geo.plain.quad(e1, e2, h2, h1, [seg.ux * d, 0, seg.uz * d], concrete)
          })
        }
      })
      span.from = 0
      span.to = full
    })
    seg.dashes.forEach((d) => {
      const pts = []
      for (let i = 0; i < d.length / 3; i += 1) pts.push([d[i * 3], d[i * 3 + 1] + 0.01, d[i * 3 + 2]])
      if (pts.length === 4) geo.paint.quad(pts[0], pts[1], pts[2], pts[3], [0, 1, 0], lin([236, 233, 222]))
    })
    if (seg.road.deckMedian && walls) {
      // a New Jersey divider down the middle, painted in metre-long black and white bands like
      // the ones on the roads below (counted along the road, so the bands run on across pieces)
      const white = lin([228, 228, 222])
      const black = lin([30, 30, 30])
      const len = seg.len || Math.hypot(seg.bx - seg.ax, seg.bz - seg.az)
      const s0 = seg.road.pts[seg.i]?.s || 0
      const at = (t, o, y) => {
        const f = len > 0 ? t / len : 0
        return [seg.ax + (seg.bx - seg.ax) * f + nx * o, seg.ya + (seg.yb - seg.ya) * f + y, seg.az + (seg.bz - seg.az) * f + nz * o]
      }
      for (let t = 0; t < len - 0.01;) {
        const t1 = Math.min(len, Math.floor(s0 + t + 1) - s0)
        const rgb = Math.floor(s0 + t) % 2 ? black : white
        ;[-1, 1].forEach((s) => {
          geo.plain.quad(at(t, 0.3 * s, 0), at(t1, 0.3 * s, 0), at(t1, 0.16 * s, 0.33), at(t, 0.16 * s, 0.33), [nx * s, 0.5, nz * s], rgb)
          geo.plain.quad(at(t, 0.16 * s, 0.33), at(t1, 0.16 * s, 0.33), at(t1, 0.1 * s, 0.82), at(t, 0.1 * s, 0.82), [nx * s, 0.1, nz * s], rgb)
        })
        geo.plain.quad(at(t, -0.1, 0.82), at(t1, -0.1, 0.82), at(t1, 0.1, 0.82), at(t, 0.1, 0.82), [0, 1, 0], rgb)
        t = t1 > t ? t1 : t + 1
      }
    }
    if (seg.pillar) {
      const p = seg.pillar
      cylinder(geo.plain, p.x, p.z, 0, Math.max(0.5, p.y - 1), 0.62, 0.62, lin([150, 148, 142]), 12, false)
      if (muralOn(p.x, p.z) && p.y > 4) muralBand(geo.mural, p.x, p.z, 0.62, 0.4, Math.min(p.y - 1.2, 0.4 + 0.62 * Math.PI * 2 * 1.9), muralPick(p.x, p.z), 1)
    }
  }

  addViaduct(geo, v) {
    const concrete = lin([186, 182, 174])
    const nx = v.uz
    const nz = -v.ux
    box(geo.plain, v.mx, v.mz, v.ux, v.uz, v.len / 2 + 0.03, v.half * 0.62, v.y - 2.3, v.y - 0.45, concrete.clone().multiplyScalar(0.9), true)
    box(geo.plain, v.mx, v.mz, v.ux, v.uz, v.len / 2 + 0.03, v.half, v.y - 0.45, v.y, concrete, true)
    ;[1, -1].forEach((side) => {
      const o = side * (v.half - 0.12)
      box(geo.plain, v.mx + nx * o, v.mz + nz * o, v.ux, v.uz, v.len / 2 + 0.03, 0.12, v.y, v.y + 1.1, concrete)
    })
  }

  // A painted mural on a blank wall (no windows) of a building of two storeys or more: about a
  // third of them get one, as big as fits, a wide or a tall painting to suit the wall
  addWallMural(geo, b, p, n, count, idHash) {
    const k = hashText(`${b.id}:${p[0].toFixed(1)}:${p[2].toFixed(1)}`)
    if (k % 100 >= 34) return
    let y0 = Infinity
    let y1 = -Infinity
    const ax = p[0]
    const az = p[2]
    const ux = n[2]
    const uz = -n[0]
    let t0 = Infinity
    let t1 = -Infinity
    for (let i = 0; i < count; i += 1) {
      const t = (p[i * 3] - ax) * ux + (p[i * 3 + 2] - az) * uz
      t0 = Math.min(t0, t); t1 = Math.max(t1, t)
      y0 = Math.min(y0, p[i * 3 + 1]); y1 = Math.max(y1, p[i * 3 + 1])
    }
    const len = t1 - t0 - 0.8
    const top = y1 - 0.5
    const bottom = y0 + 1.2
    const tall = top - bottom
    if (len < 4 || tall < 3.5) return
    const kind = tall > len ? 'tall' : 'wide'
    const aspect = kind === 'tall' ? 0.5 : 2 // width over height
    let mw = Math.min(len, tall * aspect)
    let mh = mw / aspect
    if (mh > tall) { mh = tall; mw = mh * aspect }
    const tm = (t0 + t1) / 2
    const ym = bottom + tall / 2
    const out = 0.05
    const at = (t, y) => [ax + ux * t + n[0] * out, y, az + uz * t + n[2] * out]
    const c = muralCell(kind, (k >>> 8) + idHash)
    geo.mural.quad(at(tm - mw / 2, ym - mh / 2), at(tm + mw / 2, ym - mh / 2), at(tm + mw / 2, ym + mh / 2), at(tm - mw / 2, ym + mh / 2), n,
      new THREE.Color(1, 1, 1), [[c.u0, c.v0], [c.u1, c.v0], [c.u1, c.v1], [c.u0, c.v1]])
  }

  addPier(geo, p) {
    const concrete = lin([184, 180, 172])
    const top = p.y - 2.3
    // between the two decks of a flyover the column fits the gap and the cap stays out over it
    const r = p.gap ? Math.min(p.metro ? 1.0 : 0.8, Math.max(0.35, p.gap / 2 - 0.3)) : p.metro ? 1.0 : 0.8
    cylinder(geo.plain, p.x, p.z, 0, top - 1.4, r, r, concrete, 14, false)
    if (muralOn(p.x, p.z) && top - 1.4 > 4) muralBand(geo.mural, p.x, p.z, r, 0.5, Math.min(top - 1.6, 0.5 + Math.PI * r * 2 * 1.9 / (r > 0.7 ? 2 : 1)), muralPick(p.x, p.z), r > 0.7 ? 2 : 1)
    box(geo.plain, p.x, p.z, p.ux, p.uz, 1.1, p.gap ? Math.max(r, p.gap / 2 - 0.2) : p.half * 0.85, top - 1.4, top, concrete, true)
  }

  /* ---- chunks */

  buildChunk(world, cx, cz) {
    const x0 = cx * CHUNK
    const z0 = cz * CHUNK
    const mx = x0 + CHUNK / 2
    const mz = z0 + CHUNK / 2
    const inside = (x, z) => x >= x0 && x < x0 + CHUNK && z >= z0 && z < z0 + CHUNK
    const reach = CHUNK * 0.75
    const geo = {
      wall: new Geo(4), roof: new Geo(), plain: new Geo(), shiny: new Geo(), inside: new Geo(), shutter: new Geo(),
      text: new Geo(), foliage: new Geo(), lampOn: new Geo(), deckTop: new Geo(), paint: new Geo(), mural: new Geo(),
    }
    const glows = []
    world.grid.building.query(mx, mz, reach).forEach((b) => { if (inside(b.x, b.z)) this.addBuilding(geo, b, world) })
    world.grid.tree.query(mx, mz, reach).forEach((t) => { if (inside(t.x, t.z)) this.addTree(geo, t) })
    const lamp = (l) => { if (inside(l.x, l.z)) this.addLamp(geo, l, glows) }
    world.grid.lamp.query(mx, mz, reach).forEach(lamp)
    world.grid.deckLamp?.query(mx, mz, reach).forEach(lamp)
    world.grid.deck.query(mx, mz, reach).forEach((s) => { if (inside(s.mx, s.mz)) this.addDeck(geo, s) })
    world.grid.viaduct?.query(mx, mz, reach).forEach((v) => { if (inside(v.mx, v.mz)) this.addViaduct(geo, v) })
    world.grid.vpillar?.query(mx, mz, reach).forEach((p) => { if (inside(p.x, p.z)) this.addPier(geo, p) })
    this.text.flush()

    const group = new THREE.Group()
    Object.entries(geo).forEach(([name, g]) => {
      if (g.empty) return
      const mesh = new THREE.Mesh(g.geometry(name === 'wall' ? 'facade' : null), this.mats[name])
      mesh.renderOrder = name === 'text' ? 11 : 10
      if (name === 'text') mesh.layers.set(TEXT_LAYER) // full resolution in the pixel-art look
      // sun shadows: everything solid casts; signboard text and lane paint only receive
      mesh.castShadow = !NO_CAST.has(name)
      mesh.receiveShadow = true
      // leaf shadows follow the leaf shapes, not the cards
      if (name === 'foliage') mesh.customDepthMaterial = this.foliageDepth
      group.add(mesh)
    })
    if (glows.length) {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(glows, 3))
      g.computeBoundingSphere()
      const points = new THREE.Points(g, this.glowMat)
      points.renderOrder = 50
      group.add(points)
    }
    return group
  }

  disposeChunk(chunk) {
    if (!chunk.group) return
    this.scene.remove(chunk.group)
    chunk.group.children.forEach((m) => m.geometry.dispose())
  }

  // builds what's missing or changed near the camera, within the time left this frame
  update(world, cam, budgetMs) {
    if (world !== this.world) { this.reset(); this.world = world }
    if (!world) return
    // new tiles, and buildings put up along empty streets as you drive (fillRev)
    const revision = (world.revision || 0) * 100000 + (world.fillRev || 0)
    // your home or garage moved: their walls get their doors cut again (rare: built again)
    if ((world.doorRev || 0) !== this.doorRev) {
      this.doorRev = world.doorRev || 0
      this.chunks.forEach((c) => { c.stale = true })
    }
    if (revision !== this.revision) {
      this.chunks.forEach((c) => { if (signature(world, c.cx, c.cz) !== c.sig) c.stale = true })
      this.revision = revision
    }
    const ccx = Math.floor(cam.x / CHUNK)
    const ccz = Math.floor(cam.z / CHUNK)
    const span = Math.ceil(BUILD_RADIUS / CHUNK)
    const todo = []
    for (let i = -span; i <= span; i += 1) {
      for (let j = -span; j <= span; j += 1) {
        const cx = ccx + i
        const cz = ccz + j
        const d = Math.hypot((cx + 0.5) * CHUNK - cam.x, (cz + 0.5) * CHUNK - cam.z)
        if (d > BUILD_RADIUS) continue
        const key = `${cx},${cz}`
        const chunk = this.chunks.get(key)
        if (!chunk || chunk.stale) todo.push({ key, cx, cz, d, chunk })
      }
    }
    todo.sort((a, b) => a.d - b.d)
    const start = performance.now()
    for (const t of todo) {
      const spent = performance.now() - start
      // the chunk you're in (or next to) is built at once; the rest a few per frame
      if (spent > budgetMs && (t.chunk || t.d > CHUNK)) break
      if (t.chunk) this.disposeChunk(t.chunk)
      const sig = signature(world, t.cx, t.cz)
      const group = this.buildChunk(world, t.cx, t.cz)
      this.scene.add(group)
      this.chunks.set(t.key, { group, stale: false, cx: t.cx, cz: t.cz, sig })
    }
    this.chunks.forEach((c, key) => {
      if (Math.hypot((c.cx + 0.5) * CHUNK - cam.x, (c.cz + 0.5) * CHUNK - cam.z) > DROP_RADIUS) {
        this.disposeChunk(c)
        this.chunks.delete(key)
      }
    })
  }

  // the clock's light: windows and shops lit after dark, lamps on
  light(L) {
    const night = L.night
    const wall = this.mats.wall.userData.uniforms
    wall.uLit.value = L.windowLit > 0.02 ? L.windowLit : 0
    wall.uLitK.value = 0.9
    this.mats.inside.emissive.setRGB(1, 0.72, 0.42).multiplyScalar(night * 0.55)
    const on = night > 0.2 ? 1 : 0
    // over white, so the lamp heads bloom when post-processing is on (the 2D-only path clips it)
    this.mats.lampOn.emissive.setRGB(1, 0.86, 0.6).multiplyScalar(on * 4)
    this.glowMat.opacity = 0.5 * night * on
  }

  dispose() {
    this.reset()
    Object.values(this.mats).forEach((m) => {
      if (m === this.mats.deckTop) return
      ;['map'].forEach((k) => m[k]?.dispose())
      m.dispose()
    })
    this.glowMat.map?.dispose()
    this.glowMat.dispose()
    this.foliageDepth.dispose()
  }
}

const SHOP_GOODS = [[200, 60, 50], [230, 180, 50], [60, 120, 190], [70, 150, 90], [220, 120, 160], [240, 236, 220], [150, 90, 50]]
