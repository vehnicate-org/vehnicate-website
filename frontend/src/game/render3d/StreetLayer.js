// The street-level detail, in WebGL, near the camera only: the black-and-white kerb stones along
// the main roads, the medians (planted strips between painted kerbs, or New Jersey dividers) with
// their rounded noses and reflective bollards at every opening, compound walls with posters and
// their gates, and the planting of a Chennai roadside - oleander, bougainvillea and ixora in the
// medians, tall grass, scrub and wild shrubs on every bit of open ground beside the road.
//
// Everything stands where the world put it (world.grid.barrier / fill / road / uturn): the
// medians, kerbs and walls are the same solid pieces the car collides with. Only the roadside
// grass and scrub is added here, and only on open ground (no road, building, water or wall plot),
// so it never hides or blocks anything. Built in small chunks within ~250 m and dropped beyond,
// so what's behind you and far away costs nothing.
//
// Game space: x = east, z = north, y = up (Geo turns it into three space).

import * as THREE from 'three'
import { Geo, cylinder, box } from './StructureLayer'
import { foliageAtlas, stripeTexture, posterAtlas } from './textures3d'
import { muralTexture, muralCell, muralOn } from './murals'

const CHUNK = 96
const GRID_CELL = 64
const BUILD_RADIUS = 250
const DROP_RADIUS = 340

const HEAP_RGB = { rubble: [150, 146, 138], sand: [196, 170, 128], bricks: [160, 84, 60], garbage: [86, 80, 68] }
const GARBAGE_RGB = [[24, 24, 26], [30, 30, 32], [226, 226, 220], [60, 110, 190], [214, 90, 150], [40, 40, 44], [190, 60, 50]]
const SCRAP_RGB = [[236, 236, 230], [220, 60, 50], [40, 120, 200], [240, 200, 40], [60, 160, 80], [200, 200, 196], [130, 80, 50], [250, 140, 40]]
const lin = (rgb) => new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace)
const WHITE = new THREE.Color(1, 1, 1)
const YELLOW = new THREE.Color(1, 0.78, 0.12)
const BUMP_WORN = lin([66, 68, 68])
const BUMP_RIDGE = lin([84, 86, 85])
const BUMP_WHITE = lin([236, 234, 226])
const BUMP_BLACK = lin([30, 32, 34])

function hash2(x, z, k = 0) {
  let h = (Math.floor(x * 3.7) * 73856093) ^ (Math.floor(z * 3.7) * 19349663) ^ (k * 83492791)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return (h ^ (h >>> 16)) >>> 0
}
const seeded = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 4294967296
}
const hashText = (text) => {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}

// atlas cells (see foliageAtlas)
const NEEM = 0
const OLEANDER = 1
const BOUGAINVILLEA = 2
const GRASS = 3
const SCRUB = 5
const IXORA = 6
const SHRUB = 7
const cellUv = (i) => {
  const u0 = (i % 4) / 4 + 0.004
  const u1 = (i % 4 + 1) / 4 - 0.004
  const r = Math.floor(i / 4)
  return { u0, u1, v0: 1 - (r + 1) / 2 + 0.004, v1: 1 - r / 2 - 0.004 }
}
const CELLS = Array.from({ length: 8 }, (_, i) => cellUv(i))

// median planting schemes: two species alternating, as the corporation plants them
const MEDIAN_SCHEMES = [[OLEANDER, BOUGAINVILLEA], [BOUGAINVILLEA, SHRUB], [OLEANDER, OLEANDER], [IXORA, SHRUB], [BOUGAINVILLEA, OLEANDER]]

/* ------------------------------------------------------------------ plants */

// A bush: three upright cards crossed at 60 degrees and one tilted over the top, both faces,
// with normals bent outwards from the bush's middle so it shades round.
function shrub(geo, x, y, z, r, h, cell, shade, rnd) {
  const uv = CELLS[cell]
  const yaw0 = rnd() * Math.PI
  const cy = y + h * 0.55
  const col = WHITE.clone().multiplyScalar(shade)
  const card = (P) => {
    const nrm = P.map((q) => {
      const dx = q[0] - x; const dy = (q[1] - cy) * 1.2 + h * 0.3; const dz = q[2] - z
      const l = Math.hypot(dx, dy, dz) || 1
      return [dx / l, dy / l, dz / l]
    })
    const UV = [[uv.u0, uv.v0], [uv.u1, uv.v0], [uv.u1, uv.v1], [uv.u0, uv.v1]]
    ;[[0, 1, 2], [0, 2, 3]].forEach((t) => {
      geo.tri(P[t[0]], P[t[1]], P[t[2]], null, col, [UV[t[0]], UV[t[1]], UV[t[2]]], null, [nrm[t[0]], nrm[t[1]], nrm[t[2]]])
      geo.tri(P[t[0]], P[t[2]], P[t[1]], null, col, [UV[t[0]], UV[t[2]], UV[t[1]]], null, [nrm[t[0]], nrm[t[2]], nrm[t[1]]])
    })
  }
  for (let i = 0; i < 3; i += 1) {
    const a = yaw0 + (i * Math.PI) / 3
    const cx = Math.cos(a) * r
    const cz = Math.sin(a) * r
    card([[x - cx, y - 0.05, z - cz], [x + cx, y - 0.05, z + cz], [x + cx, y + h, z + cz], [x - cx, y + h, z - cz]])
  }
  const a = yaw0 + 0.7
  const cx = Math.cos(a) * r * 0.9
  const cz = Math.sin(a) * r * 0.9
  const top = y + h * 0.8
  card([[x - cx + cz * 0.3, top, z - cz - cx * 0.3], [x + cx + cz * 0.3, top, z + cz - cx * 0.3],
    [x + cx - cz * 0.9, top + h * 0.15, z + cz + cx * 0.9], [x - cx - cz * 0.9, top + h * 0.15, z - cz + cx * 0.9]])
}

// a clump of tall grass: two crossed cards of blades, anchored at the ground
function grass(geo, x, z, w, h, shade, rnd) {
  const uv = CELLS[GRASS]
  const col = WHITE.clone().multiplyScalar(shade)
  const yaw0 = rnd() * Math.PI
  for (let i = 0; i < 2; i += 1) {
    const a = yaw0 + (i * Math.PI) / 2
    const cx = Math.cos(a) * w / 2
    const cz = Math.sin(a) * w / 2
    const lean = (rnd() - 0.5) * 0.3
    const P = [[x - cx, 0, z - cz], [x + cx, 0, z + cz], [x + cx + lean, h, z + cz], [x - cx + lean, h, z - cz]]
    const UV = [[uv.u0, uv.v0], [uv.u1, uv.v0], [uv.u1, uv.v1], [uv.u0, uv.v1]]
    const up = [[0, 1, 0], [0, 1, 0], [0, 1, 0]]
    ;[[0, 1, 2], [0, 2, 3]].forEach((t) => {
      geo.tri(P[t[0]], P[t[1]], P[t[2]], null, col, [UV[t[0]], UV[t[1]], UV[t[2]]], null, up)
      geo.tri(P[t[0]], P[t[2]], P[t[1]], null, col, [UV[t[0]], UV[t[2]], UV[t[1]]], null, up)
    })
  }
}

/* ------------------------------------------------------------------ the layer */

const SOURCES = ['barrier', 'fill', 'road', 'uturn', 'bump', 'pillar', 'vpillar', 'deck'] // (deck: a ramp landing on a road breaks its kerbs)
function signature(world, cx, cz) {
  let sum = 0
  const x0 = cx * CHUNK - 16
  const z0 = cz * CHUNK - 16
  const i0 = Math.floor(x0 / GRID_CELL)
  const i1 = Math.floor((x0 + CHUNK + 32) / GRID_CELL)
  const j0 = Math.floor(z0 / GRID_CELL)
  const j1 = Math.floor((z0 + CHUNK + 32) / GRID_CELL)
  SOURCES.forEach((name, k) => {
    const grid = world.grid[name]
    if (!grid?.cells) return
    for (let i = i0; i <= i1; i += 1) {
      for (let j = j0; j <= j1; j += 1) {
        const list = grid.cells.get((i + 30000) * 60000 + (j + 30000))
        if (!list) continue
        let dead = 0
        for (let q = 0; q < list.length; q += 1) if (list[q].dead) dead += 1
        sum += (list.length * 31 + dead * 7) * (k + 1) * ((i - i0) * 5 + (j - j0) + 1)
      }
    }
  })
  return sum
}

export class StreetLayer {
  constructor(scene) {
    this.scene = scene
    const foliage = foliageAtlas()
    const stripes = stripeTexture()
    const posters = posterAtlas()
    const plain = (opts = {}) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, ...opts })
    this.mats = {
      plain: plain(),
      stripe: plain({ map: stripes, roughness: 0.8 }),
      leaves: plain({ map: foliage, alphaTest: 0.45, roughness: 0.85 }),
      poster: plain({ map: posters, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      steel: plain({ roughness: 0.5, metalness: 0.3 }),
      mural: plain({ map: muralTexture(), roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    }
    // the leaves' sun shadows follow the leaf shapes, not the cards
    this.leafDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: foliage, alphaTest: 0.45 })
    this.chunks = new Map()
    this.world = null
    this.revision = -1
  }

  reset() {
    this.chunks.forEach((c) => this.disposeChunk(c))
    this.chunks.clear()
  }

  /* ---- kerbs */

  // the raised kerb stones along both edges of a main road (DrivingWorld.kerbSpan says where:
  // the same run the car can't drive through), painted in one-metre black and white blocks
  addKerbs(geo, world, seg) {
    const span = world.kerbSpan(seg)
    if (!span) return
    const road = seg.road
    const tint = hashText(`${road.id}:kerb`) % 4 === 0 ? YELLOW : WHITE
    const s0 = road.pts[seg.i].s || 0
    const nx = seg.uz
    const nz = -seg.ux
    const H = 0.16
    ;[1, -1].forEach((side) => {
      const l0 = side * road.half
      const l1 = side * (road.half + 0.22)
      const P = (t, l, y) => [seg.ax + seg.ux * t + nx * l, y, seg.az + seg.uz * t + nz * l]
      const u = (t) => (s0 + t) / 2
      // the run, broken where a driveway crosses it (with a sloped end either side of the gap)
      const runs = [[span.t0, span.t1]]
      world.kerbGaps(seg).filter((g) => g.side === side).forEach((g) => {
        for (let i = runs.length - 1; i >= 0; i -= 1) {
          const [r0, r1] = runs[i]
          if (g.t1 <= r0 || g.t0 >= r1) continue
          runs.splice(i, 1, ...[[r0, g.t0], [g.t1, r1]].filter(([p, q]) => q - p > 0.3))
        }
      })
      runs.forEach(([a, b]) => {
        const UVq = [[u(a), 0], [u(b), 0], [u(b), 1], [u(a), 1]]
        geo.stripe.quad(P(a, l0, 0), P(b, l0, 0), P(b, l0, H), P(a, l0, H), [-nx * side, 0, -nz * side], tint, UVq)
        geo.stripe.quad(P(a, l0, H), P(b, l0, H), P(b, l1, H), P(a, l1, H), [0, 1, 0], tint, UVq)
        geo.stripe.quad(P(a, l1, 0), P(b, l1, 0), P(b, l1, H), P(a, l1, H), [nx * side, 0, nz * side], tint.clone().multiplyScalar(0.8), UVq)
        // end faces
        ;[[a, -1], [b, 1]].forEach(([t, e]) => {
          if (t <= span.t0 + 0.01 || t >= span.t1 - 0.01) return
          geo.stripe.quad(P(t, l0, 0), P(t, l1, 0), P(t, l1, H), P(t, l0, H), [seg.ux * e, 0, seg.uz * e], tint, [[0, 0], [0.1, 0], [0.1, 1], [0, 1]])
        })
      })
    })
  }

  /* ---- speed breakers */

  // a hump across the road: a smooth rise and fall 1.4 m long and 11 cm high, painted in black and
  // white bands, or worn down to bare asphalt with a paler ridge
  addBump(geo, b) {
    const U = [-0.7, -0.48, -0.24, 0.24, 0.48, 0.7]
    const Y = [0, 0.065, 0.11, 0.11, 0.065, 0]
    const count = b.worn ? 1 : Math.max(2, Math.round((b.hw * 2) / 0.8))
    const step = (b.hw * 2) / count
    const P = (u, s, y) => [b.x + b.ux * u + b.rx * s, y, b.z + b.uz * u + b.rz * s]
    for (let k = 0; k < U.length - 1; k += 1) {
      const slope = (Y[k + 1] - Y[k]) / (U[k + 1] - U[k])
      const n = [-b.ux * slope, 1, -b.uz * slope]
      const ridge = k === 2
      for (let i = 0; i < count; i += 1) {
        const s0 = -b.hw + i * step
        const s1 = s0 + step
        const rgb = b.worn ? (ridge ? BUMP_RIDGE : BUMP_WORN) : i % 2 ? BUMP_BLACK : BUMP_WHITE
        geo.plain.quad(P(U[k], s0, Y[k]), P(U[k + 1], s0, Y[k + 1]), P(U[k + 1], s1, Y[k + 1]), P(U[k], s1, Y[k]), n, rgb)
      }
    }
  }

  /* ---- medians */

  // whether another live median piece carries on from (x, z) - if not, that end gets a nose
  continues(world, piece, x, z) {
    return world.grid.barrier.query(x, z, 1.5).some((o) => o !== piece && !o.dead && !o.closed
      && (Math.hypot(o.ax - x, o.az - z) < 0.6 || Math.hypot(o.bx - x, o.bz - z) < 0.6))
  }

  addMedian(geo, world, piece) {
    if (piece.dead || piece.closed) return
    if (piece.style === 'planted') this.addPlanted(geo, world, piece)
    else this.addJersey(geo, world, piece)
  }

  // New Jersey divider: toe, slope, near-upright face, narrow top; black and white bands
  addJersey(geo, world, piece) {
    const PROFILE = [[0.3, 0], [0.3, 0.08], [0.16, 0.33], [0.1, 0.82]]
    const nx = piece.uz
    const nz = -piece.ux
    const len = piece.len
    const P = (t, l, y) => [piece.ax + piece.ux * t + nx * l, y, piece.az + piece.uz * t + nz * l]
    const u = (t) => ((piece.s || 0) + t) / 1
    ;[1, -1].forEach((s) => {
      for (let i = 0; i + 1 < PROFILE.length; i += 1) {
        const [l0, h0] = PROFILE[i]
        const [l1, h1] = PROFILE[i + 1]
        const n = [nx * s * (h1 - h0), Math.abs(l0 - l1), nz * s * (h1 - h0)]
        geo.stripe.quad(P(0, l0 * s, h0), P(len, l0 * s, h0), P(len, l1 * s, h1), P(0, l1 * s, h1), n, WHITE,
          [[u(0), 0], [u(len), 0], [u(len), 1], [u(0), 1]])
      }
    })
    geo.stripe.quad(P(0, -0.1, 0.82), P(len, -0.1, 0.82), P(len, 0.1, 0.82), P(0, 0.1, 0.82), [0, 1, 0], WHITE,
      [[u(0), 0], [u(len), 0], [u(len), 1], [u(0), 1]])
    // open ends: the end face
    ;[[0, piece.ax, piece.az, -1], [len, piece.bx, piece.bz, 1]].forEach(([t, x, z, dir]) => {
      if (this.continues(world, piece, x, z)) return
      const ring = PROFILE.map(([l, h]) => P(t, l, h))
      const back = PROFILE.map(([l, h]) => P(t, -l, h)).reverse()
      const pts = [...ring, ...back]
      for (let i = 1; i + 1 < pts.length; i += 1) geo.plain.tri(pts[0], pts[i], pts[i + 1], [piece.ux * dir, 0, piece.uz * dir], lin([224, 224, 218]))
      this.bollard(geo, x + piece.ux * dir * 0.6, z + piece.uz * dir * 0.6)
    })
  }

  // a yellow-and-black reflective bollard at a median's nose
  bollard(geo, x, z) {
    cylinder(geo.plain, x, z, 0, 0.55, 0.09, 0.08, lin([240, 196, 30]), 8)
    cylinder(geo.plain, x, z, 0.55, 0.75, 0.08, 0.075, lin([30, 30, 30]), 8)
    cylinder(geo.plain, x, z, 0.75, 0.9, 0.075, 0.07, lin([240, 196, 30]), 8)
  }

  // A raised median: black-and-white kerb blocks facing the traffic, red earth and grass on top,
  // and a hedge of flowering shrubs down the middle (two rows and the odd neem in a wide one).
  addPlanted(geo, world, piece) {
    const sx = piece.sx
    const sz = piece.sz
    const lo = -piece.back
    const hi = piece.fwd
    const len = piece.len
    const H = 0.24
    const P = (t, l, y) => [piece.ax + piece.ux * t + sx * l, y, piece.az + piece.uz * t + sz * l]
    const u = (t) => ((piece.s || 0) + t) / 2
    const UVq = [[u(0), 0], [u(len), 0], [u(len), 1], [u(0), 1]]
    const road = piece.road
    const width = hi - lo
    const wide = !piece.both && width > 1.6
    // kerb on the carriageway side (and the far side too on a centre median)
    const kerbAt = (l, face) => {
      geo.stripe.quad(P(0, l, 0), P(len, l, 0), P(len, l, H), P(0, l, H), [sx * face, 0, sz * face], WHITE, UVq)
      const l2 = l - face * 0.2
      geo.stripe.quad(P(0, l, H), P(len, l, H), P(len, l2, H), P(0, l2, H), [0, 1, 0], WHITE, UVq)
    }
    kerbAt(lo, -1)
    if (piece.both) kerbAt(hi, 1)
    const soilLo = lo + 0.2
    const soilHi = piece.both ? hi - 0.2 : hi
    const k = hashText(`${road.name || road.id}:soil`)
    const soil = lin(wide ? [116, 122, 70] : k % 2 ? [128, 92, 66] : [110, 104, 64])
    geo.plain.quad(P(0, soilLo, H - 0.03), P(len, soilLo, H - 0.03), P(len, soilHi, H - 0.03), P(0, soilHi, H - 0.03), [0, 1, 0], soil)
    // ends with no piece after them: a straight kerb across (and a bollard at a centre median's nose)
    ;[[0, piece.ax, piece.az, -1], [len, piece.bx, piece.bz, 1]].forEach(([t, x, z, dir]) => {
      if (this.continues(world, piece, x, z)) return
      const n = [piece.ux * dir, 0, piece.uz * dir]
      const UVe = [[0, 0], [(soilHi - lo) / 2, 0], [(soilHi - lo) / 2, 1], [0, 1]]
      geo.stripe.quad(P(t, lo, 0), P(t, soilHi + (piece.both ? 0.2 : 0), 0), P(t, soilHi + (piece.both ? 0.2 : 0), H), P(t, lo, H), n, WHITE, UVe)
      if (piece.both || !wide) this.bollard(geo, x + piece.ux * dir * 0.35 + sx * ((lo + hi) / 2), z + piece.uz * dir * 0.35 + sz * ((lo + hi) / 2))
    })
    // planting
    const scheme = MEDIAN_SCHEMES[k % MEDIAN_SCHEMES.length]
    const rnd = seeded(hash2(piece.mx, piece.mz, 7))
    const rows = wide && width > 2.4 ? [soilLo + (soilHi - soilLo) * 0.3, soilLo + (soilHi - soilLo) * 0.75] : [(soilLo + soilHi) / 2]
    const r = Math.min(0.75, Math.max(0.35, (soilHi - soilLo) / 2 + 0.15))
    rows.forEach((l, row) => {
      for (let t = 0.7; t < len - 0.3; t += 1.35 + rnd() * 0.4) {
        const along = (piece.s || 0) + t
        const cell = scheme[Math.floor(along / 1.6 + row) % 2]
        const h = cell === BOUGAINVILLEA ? 1.1 + rnd() * 0.6 : cell === OLEANDER ? 1.2 + rnd() * 0.7 : 0.7 + rnd() * 0.4
        const p = P(t, l + (rnd() - 0.5) * 0.15, 0)
        shrub(geo.leaves, p[0], H - 0.05, p[2], r * (0.85 + rnd() * 0.3), h, cell, 0.85 + rnd() * 0.3, rnd)
      }
    })
    if (wide) {
      // grass along the edges of a broad strip
      for (let t = 0.5; t < len; t += 0.9 + rnd() * 0.6) {
        const p = P(t, soilLo + 0.15 + rnd() * (soilHi - soilLo - 0.3), 0)
        grass(geo.leaves, p[0], p[2], 0.6 + rnd() * 0.4, 0.4 + rnd() * 0.5, 0.8 + rnd() * 0.3, rnd)
      }
    }
  }

  /* ---- walls, gates, bushes */

  addFill(geo, item) {
    if (item.type === 'wall') this.addWall(geo, item)
    else if (item.type === 'gate') this.addGate(geo, item)
    else if (item.type === 'heap') this.addHeap(geo, item)
    else if (item.type === 'litter') this.addLitter(geo, item)
    else if (item.type === 'bush') {
      const rnd = seeded(item.k || hash2(item.x, item.z))
      const kinds = [SCRUB, SHRUB, IXORA, SHRUB, SCRUB, BOUGAINVILLEA]
      const cell = kinds[(item.k >>> 3) % kinds.length]
      shrub(geo.leaves, item.x, 0, item.z, item.r * 1.1, item.h * 1.25 + 0.2, cell, 0.8 + rnd() * 0.35, rnd)
      if (rnd() < 0.7) grass(geo.leaves, item.x + (rnd() - 0.5) * 1.6, item.z + (rnd() - 0.5) * 1.6, 0.8, 0.5 + rnd() * 0.6, 0.9, rnd)
    }
  }

  // A heap by the road: rubble, sand or bricks as a lumpy mound; garbage as a dark mound of mixed
  // waste with tied plastic bags, scraps of every colour and the odd sack on it.
  addHeap(geo, item) {
    const rnd = seeded(item.k || hash2(item.x, item.z, 3))
    const rgb = HEAP_RGB[item.kind] || HEAP_RGB.rubble
    const R = item.r || 0.8
    const H = item.h || 0.4
    const lumps = item.dump ? 9 : R > 0.9 ? 5 : 3
    for (let i = 0; i < lumps; i += 1) {
      const a = rnd() * Math.PI * 2
      const d = i === 0 ? 0 : R * (0.25 + rnd() * 0.5)
      const r = i === 0 ? R : R * (0.35 + rnd() * 0.35)
      const h = i === 0 ? H : H * (0.5 + rnd() * 0.6)
      const k = 0.8 + rnd() * 0.35
      cylinder(geo.plain, item.x + Math.cos(a) * d, item.z + Math.sin(a) * d, 0, h, r, r * 0.25, lin(rgb.map((c) => c * k)), 7)
    }
    if (item.kind === 'bricks') {
      for (let i = 0; i < 6; i += 1) {
        const a = rnd() * Math.PI * 2
        const d = rnd() * R
        box(geo.plain, item.x + Math.cos(a) * d, item.z + Math.sin(a) * d, Math.cos(a + 1), Math.sin(a + 1), 0.11, 0.05, H * 0.3, H * 0.3 + 0.07, lin([170, 82, 58]))
      }
      return
    }
    if (item.kind !== 'garbage') return
    // bags (black, white, blue, pink), bright scraps, a jute sack
    const bags = Math.round((item.dump ? 14 : 3) + R * 3)
    for (let i = 0; i < bags; i += 1) {
      const a = rnd() * Math.PI * 2
      const d = rnd() * R * 0.95
      const y = H * (1 - d / R) * 0.7
      const col = GARBAGE_RGB[Math.floor(rnd() * GARBAGE_RGB.length)]
      const r = 0.12 + rnd() * 0.16
      cylinder(geo.plain, item.x + Math.cos(a) * d, item.z + Math.sin(a) * d, y, y + r * 1.4, r, r * 0.35, lin(col), 6)
    }
    for (let i = 0; i < bags; i += 1) {
      const a = rnd() * Math.PI * 2
      const d = rnd() * R * 1.25
      const y = Math.max(0.01, H * (1 - d / R) * 0.8)
      box(geo.plain, item.x + Math.cos(a) * d, item.z + Math.sin(a) * d, Math.cos(a * 3), Math.sin(a * 3), 0.05 + rnd() * 0.06, 0.03 + rnd() * 0.05, y, y + 0.02, lin(SCRAP_RGB[Math.floor(rnd() * SCRAP_RGB.length)]))
    }
    if (item.dump || rnd() < 0.3) {
      const a = rnd() * Math.PI * 2
      box(geo.plain, item.x + Math.cos(a) * R * 0.8, item.z + Math.sin(a) * R * 0.8, Math.cos(a), Math.sin(a), 0.35, 0.22, 0, 0.3, lin([150, 124, 84]))
    }
  }

  // litter: wrappers, cups, bits of plastic and paper lying flat on the ground
  addLitter(geo, item) {
    const rnd = seeded(item.k || hash2(item.x, item.z, 5))
    const n = 3 + Math.floor(rnd() * 5)
    for (let i = 0; i < n; i += 1) {
      const x = item.x + (rnd() - 0.5) * 2 * item.r
      const z = item.z + (rnd() - 0.5) * 2 * item.r
      const a = rnd() * Math.PI
      const col = SCRAP_RGB[Math.floor(rnd() * SCRAP_RGB.length)]
      if (rnd() < 0.2) cylinder(geo.plain, x, z, 0, 0.09, 0.04, 0.035, lin(col), 6) // a cup
      else box(geo.plain, x, z, Math.cos(a), Math.sin(a), 0.05 + rnd() * 0.08, 0.03 + rnd() * 0.06, 0.008, 0.016, lin(col))
    }
  }

  // a compound wall (plastered or bare brick) with coping, grime at the foot and stuck-on posters
  addWall(geo, w) {
    const { ax, az, bx, bz, h } = w
    const len = w.len
    const T = 0.12 // half thickness
    const cx = (ax + bx) / 2 + w.nx * T
    const cz = (az + bz) / 2 + w.nz * T
    const rgb = w.rgb
    box(geo.plain, cx, cz, w.ux, w.uz, len / 2, T, 0, h, lin(rgb))
    box(geo.plain, cx, cz, w.ux, w.uz, len / 2 + 0.03, T + 0.04, h, h + 0.1, lin(rgb.map((c) => Math.min(255, c * 1.06))))
    // grime splashed up from the road
    const gx = (ax + bx) / 2 - w.nx * 0.005
    const gz = (az + bz) / 2 - w.nz * 0.005
    const at = (t, y, out = 0.005) => [gx + w.ux * t - w.nx * out, y, gz + w.uz * t - w.nz * out]
    geo.plain.quad(at(-len / 2, 0), at(len / 2, 0), at(len / 2, 0.35), at(-len / 2, 0.35), [-w.nx, 0, -w.nz], lin(rgb.map((c) => c * 0.62)))
    if (!w.plaster) {
      for (let y = 0.3; y < h; y += 0.3) {
        geo.plain.quad(at(-len / 2, y, 0.006), at(len / 2, y, 0.006), at(len / 2, y + 0.02, 0.006), at(-len / 2, y + 0.02, 0.006), [-w.nx, 0, -w.nz], lin(rgb.map((c) => c * 0.72)))
      }
    }
    if (w.side) return // a side or back wall between plots: plain
    // about a third of the longer plastered walls are painted with murals on the road side, one
    // wide painting after another along the wall (murals.js); the rest get posters
    const k = w.k || 0
    if (w.plaster && len >= 6 && h >= 1.4 && (k >>> 5) % 100 < 32) {
      const y0 = 0.36
      const y1 = h - 0.04
      const panels = Math.max(1, Math.round(len / ((y1 - y0) * 2)))
      const pl = (len - 0.2) / panels
      for (let i = 0; i < panels; i += 1) {
        const c = muralCell('wide', (k >>> 9) + i * 3)
        const t0 = -len / 2 + 0.1 + i * pl
        geo.mural.quad(at(t0, y0, 0.01), at(t0 + pl, y0, 0.01), at(t0 + pl, y1, 0.01), at(t0, y1, 0.01), [-w.nx, 0, -w.nz], WHITE,
          [[c.u0, c.v0], [c.u1, c.v0], [c.u1, c.v1], [c.u0, c.v1]])
      }
      return
    }
    // posters on the road side: most walls have a few, some a long run of them
    if (len > 2.4 && k % 3 !== 2) {
      const rnd = seeded(k)
      const run = k % 7 === 0
      const count = run ? Math.floor((len - 1) / 0.75) : 1 + Math.floor(rnd() * 3)
      for (let i = 0; i < count; i += 1) {
        const pw = 0.62
        const t0 = run ? -len / 2 + 0.5 + i * 0.75 : -len / 2 + 0.4 + rnd() * (len - 1.2)
        const y0 = 0.6 + rnd() * 0.15
        const y1 = Math.min(h - 0.08, y0 + 0.86)
        if (y1 - y0 < 0.4) continue
        const cell = Math.floor(rnd() * 8)
        const U = [[cell / 8 + 0.004, 0], [(cell + 1) / 8 - 0.004, 0], [(cell + 1) / 8 - 0.004, 1], [cell / 8 + 0.004, 1]]
        geo.poster.quad(at(t0, y0, 0.012), at(t0 + pw, y0, 0.012), at(t0 + pw, y1, 0.012), at(t0, y1, 0.012), [-w.nx, 0, -w.nz], WHITE.clone().multiplyScalar(0.8 + rnd() * 0.2), U)
      }
    }
  }

  // posters pasted round a flyover or metro pillar (radius r), as on every pillar along
  // Poonamallee High Road: a row or two at eye height, edge to edge, some torn or faded
  addPillarPosters(geo, x, z, r, seed) {
    const rnd = seeded(seed)
    if (rnd() < 0.25) return
    const R = r + 0.012
    const rows = rnd() < 0.45 ? 2 : 1
    const pw = 0.62
    const count = Math.max(3, Math.floor((Math.PI * 2 * R) / (pw + 0.04)))
    const a0 = rnd() * Math.PI * 2
    for (let row = 0; row < rows; row += 1) {
      const y0 = 1.05 + row * 0.92
      const y1 = y0 + 0.86
      const span = (pw / R) / 2 // half the angle one poster covers
      for (let i = 0; i < count; i += 1) {
        if (rnd() < 0.2) continue // a gap (scraped off)
        const a = a0 + (i * Math.PI * 2) / count + row * 0.3
        const cell = Math.floor(rnd() * 8)
        const u0 = cell / 8 + 0.004
        const u1 = (cell + 1) / 8 - 0.004
        const tint = WHITE.clone().multiplyScalar(0.72 + rnd() * 0.28)
        // two flat facets per poster, so it hugs the round pillar
        for (let f = 0; f < 2; f += 1) {
          const b0 = a - span + f * span
          const b1 = b0 + span
          const P = (b, y) => [x + Math.cos(b) * R, y, z + Math.sin(b) * R]
          const mid = (b0 + b1) / 2
          const ua = u0 + (u1 - u0) * (f / 2)
          const ub = u0 + (u1 - u0) * ((f + 1) / 2)
          geo.poster.quad(P(b0, y0), P(b1, y0), P(b1, y1), P(b0, y1), [Math.cos(mid), 0, Math.sin(mid)], tint, [[ua, 0], [ub, 0], [ub, 1], [ua, 1]])
        }
      }
    }
  }

  // square pillars either side of an opening, an iron gate between them
  addGate(geo, g) {
    const pillar = lin([196, 190, 178])
    const hw = g.width || 2
    ;[-1, 1].forEach((s) => box(geo.plain, g.x + g.ux * hw * s, g.z + g.uz * hw * s, g.ux, g.uz, 0.22, 0.22, 0, g.h, pillar))
    const iron = lin((g.k >>> 4) % 2 ? [70, 54, 44] : [40, 70, 90])
    const span = hw - 0.22
    box(geo.steel, g.x, g.z, g.ux, g.uz, span, 0.03, g.h - 0.45, g.h - 0.38, iron)
    box(geo.steel, g.x, g.z, g.ux, g.uz, span, 0.03, 0.12, 0.18, iron)
    box(geo.steel, g.x, g.z, g.ux, g.uz, span, 0.03, g.h * 0.45, g.h * 0.45 + 0.06, iron)
    for (let t = -span + 0.08; t <= span - 0.07; t += 0.15) box(geo.steel, g.x + g.ux * t, g.z + g.uz * t, g.ux, g.uz, 0.015, 0.015, 0.12, g.h - 0.38, iron)
  }

  /* ---- roadside planting */

  // Open ground along a road: tall grass in clumps, scrub, wild shrubs - on both sides beyond the
  // kerb or shoulder, wherever nothing else stands. Thicker along highways and empty stretches.
  addVerge(geo, world, seg, x0, z0) {
    const road = seg.road
    if (road.elevated || seg.len < 3) return
    const highway = road.priority >= 5
    const step = highway ? 1.6 : road.priority >= 3 ? 2.2 : 3.2
    const nx = seg.uz
    const nz = -seg.ux
    const rnd = seeded(hash2(seg.mx, seg.mz, 3))
    const inChunk = (x, z) => x >= x0 && x < x0 + CHUNK && z >= z0 && z < z0 + CHUNK
    const open = (x, z, r) => {
      if (world.grid.building.query(x, z, r + 2).some((b) => x + r > b.minX && x - r < b.maxX && z + r > b.minZ && z - r < b.maxZ)) return false
      if (world.grid.road.query(x, z, 18).some((o) => !o.v && segDist(x, z, o) < o.road.curb + r * 0.5)) return false
      if (world.grid.area.query(x, z, 1).some((a) => (a.solid || a.kind === 'water') && a.ring && pointIn(a.ring, x, z))) return false
      if (world.grid.fill.query(x, z, r + 1).some((o) => o.type === 'fuel' || o.type === 'home' || o.type === 'garage' || o.type?.startsWith('toll'))) return false
      if (world.grid.barrier.query(x, z, r + 0.5).some((o) => !o.dead && segDistP(x, z, o) < 0.8 + r)) return false
      return true
    }
    ;[-1, 1].forEach((side) => {
      for (let t = rnd() * step; t < seg.len; t += step * (0.7 + rnd() * 0.6)) {
        const out = road.curb + 0.35 + rnd() * (highway ? 3.2 : 2.2)
        const x = seg.ax + seg.ux * t + nx * out * side
        const z = seg.az + seg.uz * t + nz * out * side
        if (!inChunk(x, z)) continue
        if (!open(x, z, 0.5)) continue
        const kind = rnd()
        if (kind < 0.55) {
          grass(geo.leaves, x, z, 0.8 + rnd() * 0.7, (highway ? 0.7 : 0.5) + rnd() * 0.8, 0.8 + rnd() * 0.35, rnd)
          if (rnd() < 0.5) grass(geo.leaves, x + (rnd() - 0.5) * 1.2, z + (rnd() - 0.5) * 1.2, 0.7, 0.4 + rnd() * 0.6, 0.85, rnd)
        } else if (kind < 0.8) {
          shrub(geo.leaves, x, 0, z, 0.5 + rnd() * 0.5, 0.7 + rnd() * 0.9, rnd() < 0.5 ? SCRUB : SHRUB, 0.8 + rnd() * 0.3, rnd)
        } else if (kind < 0.9 && highway) {
          shrub(geo.leaves, x, 0, z, 0.8 + rnd() * 0.6, 1.4 + rnd() * 1.2, rnd() < 0.6 ? SHRUB : NEEM, 0.8 + rnd() * 0.3, rnd)
        }
      }
    })
  }

  /* ---- chunks */

  buildChunk(world, cx, cz) {
    const x0 = cx * CHUNK
    const z0 = cz * CHUNK
    const mx = x0 + CHUNK / 2
    const mz = z0 + CHUNK / 2
    const inside = (x, z) => x >= x0 && x < x0 + CHUNK && z >= z0 && z < z0 + CHUNK
    const reach = CHUNK * 0.75
    const geo = { plain: new Geo(), stripe: new Geo(), leaves: new Geo(), poster: new Geo(), steel: new Geo(), mural: new Geo() }
    world.grid.road.query(mx, mz, reach + 20).forEach((seg) => {
      if (seg.v || !inside(seg.mx, seg.mz)) return
      this.addKerbs(geo, world, seg)
    })
    // the verge is planted from every road near the chunk, but only inside it
    world.grid.road.query(mx, mz, reach + 30).forEach((seg) => { if (!seg.v) this.addVerge(geo, world, seg, x0, z0) })
    world.grid.barrier.query(mx, mz, reach).forEach((p) => { if (inside(p.mx, p.mz)) this.addMedian(geo, world, p) })
    world.grid.bump?.query(mx, mz, reach).forEach((b) => { if (inside(b.x, b.z)) this.addBump(geo, b) })
    // posters on the pillars under flyovers and metro viaducts (StructureLayer builds the pillars)
    // (a pillar with a mural painted round it - StructureLayer - gets no posters)
    world.grid.pillar?.query(mx, mz, reach).forEach((p) => { if (inside(p.x, p.z) && p.y > 3 && !(muralOn(p.x, p.z) && p.y > 4)) this.addPillarPosters(geo, p.x, p.z, 0.62, hash2(p.x, p.z, 11)) })
    world.grid.vpillar?.query(mx, mz, reach).forEach((p) => { if (inside(p.x, p.z) && !p.dead && !muralOn(p.x, p.z)) this.addPillarPosters(geo, p.x, p.z, p.gap ? Math.min(p.metro ? 1.0 : 0.8, Math.max(0.35, p.gap / 2 - 0.3)) : p.metro ? 1.0 : 0.8, hash2(p.x, p.z, 13)) })
    world.grid.fill?.query(mx, mz, reach).forEach((item) => {
      if (item.dead) return
      if (item.type !== 'wall' && item.type !== 'gate' && item.type !== 'bush' && item.type !== 'heap' && item.type !== 'litter') return
      if (inside(item.mx ?? item.x, item.mz ?? item.z)) this.addFill(geo, item)
    })

    const group = new THREE.Group()
    Object.entries(geo).forEach(([name, g]) => {
      if (g.empty) return
      const mesh = new THREE.Mesh(g.geometry(), this.mats[name])
      mesh.renderOrder = 10
      mesh.castShadow = name === 'plain' || name === 'leaves' || name === 'steel'
      mesh.receiveShadow = true
      if (name === 'leaves') mesh.customDepthMaterial = this.leafDepth
      group.add(mesh)
    })
    return group
  }

  disposeChunk(chunk) {
    if (!chunk.group) return
    this.scene.remove(chunk.group)
    chunk.group.children.forEach((m) => m.geometry.dispose())
  }

  update(world, cam, budgetMs) {
    if (world !== this.world) { this.reset(); this.world = world }
    if (!world) return
    const revision = (world.revision || 0) * 1000 + (world.fillRev || 0)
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

  dispose() {
    this.reset()
    Object.values(this.mats).forEach((m) => { m.map?.dispose(); m.dispose() })
    this.leafDepth.dispose()
  }
}

function segDist(x, z, s) {
  const dx = s.bx - s.ax
  const dz = s.bz - s.az
  const l2 = dx * dx + dz * dz || 1
  const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / l2))
  return Math.hypot(x - s.ax - dx * t, z - s.az - dz * t)
}
const segDistP = segDist

function pointIn(ring, x, z) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i]
    const b = ring[j]
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside
  }
  return inside
}
