// The world in WebGL (Three.js). This file owns the renderer, camera, light and fog, and builds
// the ground: bare earth, land use, water and the sea, footpaths, asphalt, toll plaza aprons and
// the painted lines - from exactly the road and area data the world already holds (world.grid.*),
// never anything more. StructureLayer adds what stands up (buildings, shops, trees, lamps,
// flyovers, viaducts); Composite merges in what the 2D renderer still paints (sky, ground marks,
// vehicles, people, signals, signs...) with per-pixel depth. When WebGL isn't there, the 2D
// renderer paints everything itself.
//
// Light (step 5): the clock's sun casts real shadows (one shadow map that follows the camera);
// glass, car paint and water reflect the clock's sky (skyReflect.js); PostFX renders into an
// HDR target and adds bloom, tone mapping and a light grade. ?fx=off turns shadows and PostFX off.
//
// The camera is the game's own (makeCamera in HomeDrivingRender): eye position, heading, focal
// length and the shifted horizon used for pitch, so both layers line up pixel for pixel.
//
// Game space: x = east, z = north, y = up (metres). Three space: x = east, y = up, z = south.

import * as THREE from 'three'
import { StructureLayer } from './StructureLayer'
import { StreetLayer } from './StreetLayer'
import { People3D } from './People3D'
import { PlayerCar3D } from './PlayerCar3D'
import { Wreck3D } from './Wreck3D'
import { Doors3D } from './Doors3D'
import { Composite } from './Composite'
import { Vehicles3D } from './Vehicles3D'
import { PostFX } from './PostFX'
import { PixelFX } from './PixelFX'
import { TEXT_LAYER } from './Composite'
import { GarageHall3D } from './GarageHall3D'
import { addNightLight, setNightLights } from './nightLights'
import { addSkyReflection, setSky } from './skyReflect'

const CHUNK = 192 // metres per side of one built piece of ground (a whole number of grid cells)
const GRID_CELL = 64 // the world grid's cell size (HomeDrivingWorld CELL), for chunk signatures
const BUILD_RADIUS = 520 // chunks whose centre is this close are built ...
const DROP_RADIUS = 900 // ... and thrown away beyond this
const BUILD_BUDGET_MS = 5 // geometry building allowed per frame
const SEA_REACH = 900
const NEAR = 0.6
const FAR = 6000
const TEX = '/game/textures'
// sun shadows: one shadow map that follows the camera, covering this much ground ahead of it
const SHADOW_HALF = 90 // metres either side of its centre
const SHADOW_AHEAD = 55 // its centre is this far in front of the camera
const SHADOW_MAP = 2048

// draw order (everything here lies flat on the ground: no depth test, painted in this order)
const ORDER = { earth: 0, sea: 1, area: 2, water: 3, walk: 4, tar: 5, toll: 6, paint: 7 }

// colours the 2D renderer uses as the "plain" version of each surface; a road's own colour is
// applied relative to these, so the photo textures keep their real tone
const BASE = { tar: [70, 74, 76], walk: [182, 178, 168], area: [196, 192, 180], grass: [168, 196, 143] }

const PAVER_COOL = new THREE.Color(0.9, 0.95, 1.08)
const lin = (rgb) => new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace)
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

// The game's colour grade (more saturation and contrast), so the haze matches the 2D sky.
function grade(rgb) {
  const [r, g, b] = rgb
  const l = 0.299 * r + 0.587 * g + 0.114 * b
  const k = (v) => clamp(((l + (v - l) * 1.3 - 128) * 1.13 + 128) * 1.03, 0, 255)
  return [k(r), k(g), k(b)]
}

/* ------------------------------------------------------------------ geometry building */

// Collects triangles for one material: positions (three space), world-space uvs, vertex colours.
class Batch {
  constructor(uvScale) {
    this.uvScale = uvScale
    this.pos = []
    this.uv = []
    this.col = []
  }

  // flat [x, y, z, ...] polygon in game space (convex or not)
  poly(flat, color, lift = 0) {
    const n = flat.length / 3
    if (n < 3) return
    const contour = []
    for (let i = 0; i < n; i += 1) contour.push(new THREE.Vector2(flat[i * 3], flat[i * 3 + 2]))
    let tris
    if (n === 3) tris = [[0, 1, 2]]
    else if (convex(contour)) {
      // road quads, junction caps, paint: a fan is enough (and far cheaper than ear clipping)
      tris = []
      for (let i = 1; i + 1 < n; i += 1) tris.push([0, i, i + 1])
    } else tris = THREE.ShapeUtils.triangulateShape(contour, [])
    tris.forEach(([a, b, c]) => {
      // map polygons come in either winding (and z is flipped into three space): every triangle
      // is turned to face up, so the ground is lit from above
      const A = contour[a]
      const B = contour[b]
      const C = contour[c]
      // seen from above, three space shows east right and north up: counter-clockwise in game x/z faces up
      const cross = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x)
      const order = cross < 0 ? [a, c, b] : [a, b, c]
      order.forEach((i) => this.vertex(contour[i].x, flat[i * 3 + 1] + lift, contour[i].y, color))
    })
  }

  vertex(x, y, z, color) {
    this.pos.push(x, y, -z)
    this.uv.push(x / this.uvScale, z / this.uvScale)
    this.col.push(color.r, color.g, color.b)
  }

  get empty() { return this.pos.length === 0 }

  geometry() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(this.pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3))
    g.computeBoundingSphere()
    return g
  }
}

function convex(pts) {
  let sign = 0
  const n = pts.length
  for (let i = 0; i < n; i += 1) {
    const a = pts[i]
    const b = pts[(i + 1) % n]
    const c = pts[(i + 2) % n]
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (Math.abs(cross) < 1e-9) continue
    if (!sign) sign = Math.sign(cross)
    else if (Math.sign(cross) !== sign) return false
  }
  return true
}

// What a chunk is built from, in a number: how many items (and dead ones) the world's grids hold
// in the cells under it. New map data only rebuilds the chunks whose number changes.
const SOURCES = ['road', 'area', 'toll', 'dash', 'marking']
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
        for (let q = 0; q < list.length; q += 1) if (list[q].dead) dead += 1
        sum += (list.length * 31 + dead * 7) * (k + 1) * (i * per + j + 1)
      }
    }
  })
  return sum
}

const quad = (seg, half) => {
  const e = 0.2 // slight overlap so segments never leave seams
  const ax = seg.ax - seg.ux * e
  const az = seg.az - seg.uz * e
  const bx = seg.bx + seg.ux * e
  const bz = seg.bz + seg.uz * e
  const nx = seg.uz * half
  const nz = -seg.ux * half
  return [ax - nx, 0, az - nz, bx - nx, 0, bz - nz, bx + nx, 0, bz + nz, ax + nx, 0, az + nz]
}

const CAP = 16
const cap = (x, z, r) => {
  const out = []
  for (let i = 0; i < CAP; i += 1) {
    const a = (i / CAP) * Math.PI * 2
    out.push(x + Math.cos(a) * r, 0, z + Math.sin(a) * r)
  }
  return out
}

// relative tint of a surface colour against the plain one, as a linear colour multiplier
function tint(rgb, base) {
  const c = lin([clamp((rgb[0] / base[0]) * 200, 60, 255), clamp((rgb[1] / base[1]) * 200, 60, 255), clamp((rgb[2] / base[2]) * 200, 60, 255)])
  const ref = lin([200, 200, 200])
  return new THREE.Color(c.r / ref.r, c.g / ref.g, c.b / ref.b)
}

// Calms a road photo texture: its grain pulled most of the way towards the texture's own average
// (a far mip level) and the whole surface darkened. At speed the fine light-and-dark speckle of the
// asphalt photo shimmered into noise you could not read the road through; a darker, smoother tar
// keeps the lane paint and the potholes standing out. keep: how much of the grain stays.
function calmRoad(material, keep, dark) {
  const inner = material.onBeforeCompile
  const innerKey = material.customProgramCacheKey ? material.customProgramCacheKey() : ''
  material.onBeforeCompile = (shader, renderer) => {
    inner?.call(material, shader, renderer)
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
#ifdef USE_MAP
  vec4 roadTexel = texture2D( map, vMapUv );
  vec4 roadMean = texture2D( map, vMapUv, 12.0 );
  diffuseColor *= mix( roadMean, roadTexel, ${keep.toFixed(2)} ) * ${dark.toFixed(2)};
#endif`)
  }
  material.customProgramCacheKey = () => `calm${keep}${dark}|${innerKey}`
  if (material.normalScale) material.normalScale.multiplyScalar(0.45)
}

/* ------------------------------------------------------------------ the layer */

export class GroundLayer {
  // Returns null when WebGL isn't available (the 2D renderer then paints the ground itself).
  static create(canvas) {
    try {
      return new GroundLayer(canvas)
    } catch (error) {
      console.warn('[ground 3d] WebGL unavailable, using the 2D ground:', error)
      return null
    }
  }

  constructor(canvas) {
    this.canvas = canvas
    // ?fx=off: no shadow maps and no post-processing (slow GPUs, or to compare)
    const fxParam = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('fx')
    const fx = fxParam !== 'off'
    this.fixedQuality = fxParam === 'full' // ?fx=full: always full quality, however slow
    // With post-processing the scene is drawn into PostFX's own 4x MSAA target and the canvas only
    // receives one full-screen quad: multisampling the canvas as well would cost a second MSAA
    // buffer and resolve every frame for nothing.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !fx, alpha: false, powerPreference: 'high-performance' })
    this.renderer.localClippingEnabled = true // (your garage vehicle cut away at the beltline in its cockpit)
    this.renderer.info.autoReset = false // counted per frame in render()
    this.timing = { chunks: 0, vehicles: 0, upload: 0, draw: 0 }
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    // no tone mapping in the materials: PostFX tone maps the 3D pixels itself (and leaves what the
    // 2D renderer painted as it was); without PostFX the colours stay as the 2D picture had them
    this.renderer.toneMapping = THREE.NoToneMapping
    this.renderer.shadowMap.enabled = fx
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    this.renderer.shadowMap.autoUpdate = false // re-drawn by render() only while the sun is up
    this.ok = true
    canvas.addEventListener('webglcontextlost', this.onLost = (e) => { e.preventDefault(); this.ok = false })
    canvas.addEventListener('webglcontextrestored', this.onRestored = () => { this.ok = true; this.reset() })

    this.scene = new THREE.Scene()
    this.scene.fog = new THREE.Fog(0xcccccc, 70, 300)
    this.camera = new THREE.PerspectiveCamera()
    this.camera.matrixAutoUpdate = false
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x8a7a66, 1)
    this.sun = new THREE.DirectionalLight(0xffffff, 1)
    this.scene.add(this.hemi, this.sun, this.sun.target)
    // text has a layer of its own (drawn at full resolution in the pixel-art look): the camera
    // sees both, and the lights light it
    this.camera.layers.enable(TEXT_LAYER)
    this.hemi.layers.enable(TEXT_LAYER)
    this.sun.layers.enable(TEXT_LAYER)
    if (fx) {
      const sh = this.sun.shadow
      this.sun.castShadow = true
      sh.mapSize.set(SHADOW_MAP, SHADOW_MAP)
      Object.assign(sh.camera, { left: -SHADOW_HALF, right: SHADOW_HALF, top: SHADOW_HALF, bottom: -SHADOW_HALF, near: 1, far: 900 })
      sh.camera.updateProjectionMatrix()
      sh.bias = -0.0004
      sh.normalBias = 0.06
      sh.radius = 2.5
    }
    this.shadowFocus = new THREE.Vector3()
    // automatic quality (see govern): 0 full, 1 shadow map redrawn every other frame, 2 no sun shadows
    this.shadowEvery = 1
    this.quality = { level: 0, floor: 0, t0: 0, frames: 0, justUp: false, born: 0 }
    // HDR target, bloom, tone mapping, grade (null with ?fx=off or when the GPU can't)
    this.post = fx ? PostFX.create(this.renderer) : null

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy()
    const loader = new THREE.TextureLoader()
    const load = (path, color) => {
      const t = loader.load(path)
      t.wrapS = THREE.RepeatWrapping
      t.wrapT = THREE.RepeatWrapping
      t.anisotropy = Math.min(8, maxAniso)
      if (color) t.colorSpace = THREE.SRGBColorSpace
      return t
    }
    const pbr = (name, opts = {}) => new THREE.MeshStandardMaterial({
      map: load(`${TEX}/${name}/diff.jpg`, true),
      normalMap: load(`${TEX}/${name}/nor.jpg`),
      roughnessMap: load(`${TEX}/${name}/rough.jpg`),
      metalness: 0,
      vertexColors: true,
      ...opts,
    })
    const flat = (opts) => new THREE.MeshStandardMaterial({ metalness: 0, vertexColors: true, ...opts })
    // uv scale = metres per texture repeat
    this.kinds = {
      earth: { mat: pbr('dirt', { roughness: 1 }), uv: 7 },
      area: { mat: pbr('dirt', { roughness: 1 }), uv: 9 },
      grass: { mat: pbr('sparse_grass', { roughness: 1 }), uv: 5 },
      water: { mat: addSkyReflection(flat({ roughness: 0.12 })), uv: 10 },
      walk: { mat: pbr('interlocking_concrete_pavers', { roughness: 1 }), uv: 2.4 },
      tar: { mat: pbr('asphalt_02', { roughness: 1 }), uv: 4.5 },
      cement: { mat: pbr('asphalt_02', { roughness: 1, normalScale: new THREE.Vector2(0.4, 0.4) }), uv: 4.5 },
      paint: { mat: flat({ roughness: 0.55 }), uv: 1 },
    }
    Object.entries(this.kinds).forEach(([, k]) => {
      k.mat.depthTest = false
      k.mat.depthWrite = false
    })

    // the bare earth: one big plane that follows the camera (snapped, so its texture stays put)
    const earthSize = 8000
    const g = new THREE.PlaneGeometry(earthSize, earthSize)
    g.rotateX(-Math.PI / 2)
    const uv = g.attributes.uv
    for (let i = 0; i < uv.count; i += 1) uv.setXY(i, (uv.getX(i) * earthSize) / this.kinds.earth.uv, (uv.getY(i) * earthSize) / this.kinds.earth.uv)
    // dusty, sun-bleached earth (the photo texture is a darker, redder soil)
    const ec = [0.86, 0.8, 0.72]
    g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(uv.count).fill(0).flatMap(() => ec), 3))
    this.earth = new THREE.Mesh(g, this.kinds.earth.mat)
    this.earth.renderOrder = ORDER.earth
    this.earth.receiveShadow = true
    this.earth.frustumCulled = false
    this.scene.add(this.earth)

    // what stands up: buildings, trees, lamps, flyovers (depth tested, unlike the ground)
    const deckTar = this.kinds.tar.mat.clone()
    deckTar.depthTest = true
    deckTar.depthWrite = true
    deckTar.vertexColors = true
    this.deckTar = deckTar
    // darker, smoother asphalt (cement lanes keep their pale grey, just calmer)
    calmRoad(this.kinds.tar.mat, 0.4, 0.6)
    calmRoad(deckTar, 0.4, 0.6)
    calmRoad(this.kinds.cement.mat, 0.5, 0.92)
    // headlight beams and lamp pools at night, smooth per pixel (nightLights.js)
    Object.values(this.kinds).forEach((k) => addNightLight(k.mat))
    addNightLight(deckTar)
    this.structures = new StructureLayer(this.scene, this.renderer, deckTar)
    this.street = new StreetLayer(this.scene)
    // what the 2D renderer still paints (sky, ground marks, vehicles, people...), merged in
    this.composite = new Composite(this.scene, NEAR, FAR)
    this.composite.setLinear(Boolean(this.post))
    this.composite.shadows3d = fx
    // the traffic (and the story's cast), from the simulation's state every frame
    this.vehicles = new Vehicles3D(this.scene)
    this.vehicles.sunShadows = fx
    // everyone on foot, as jointed bodies (and you, from behind, when you walk)
    this.people = new People3D(this.scene)
    // your own vehicle from the garage (signed-in vehnicate users), when one is chosen
    this.playerCar = new PlayerCar3D(this.scene)
    this.wreck = new Wreck3D(this.scene) // smoke and fire from a wrecked car (wreckState, set by the game)
    this.doors = new Doors3D(this.scene) // shop shutters and front doors that open, the rooms behind them
    this.garage = new GarageHall3D(this.scene) // your drive-in garage and the vehicles parked in it
    this.wreckState = null
    this.peopleList = []

    this.chunks = new Map()
    this.sea = null
    this.seaAt = null
    this.world = null
    this.revision = -1
  }

  reset() {
    this.structures?.reset()
    this.street?.reset()
    this.chunks.forEach((c) => this.disposeChunk(c))
    this.chunks.clear()
    if (this.sea) { this.scene.remove(this.sea); this.sea.geometry.dispose(); this.sea = null }
    this.seaAt = null
  }

  resize(width, height, ratio) {
    this.renderer.setPixelRatio(ratio)
    this.renderer.setSize(width, height, false)
  }

  /* ---- building */

  buildChunk(world, cx, cz) {
    const x0 = cx * CHUNK
    const z0 = cz * CHUNK
    const mid = { x: x0 + CHUNK / 2, z: z0 + CHUNK / 2 }
    const inside = (x, z) => x >= x0 && x < x0 + CHUNK && z >= z0 && z < z0 + CHUNK
    const reach = CHUNK * 0.75
    const batches = {}
    const batch = (kind) => (batches[kind] ||= new Batch(this.kinds[kind === 'sea' ? 'water' : kind].uv))

    // land use (each area belongs to the chunk holding its centre)
    world.grid.area.query(mid.x, mid.z, reach).forEach((area) => {
      if (!inside(area.x, area.z)) return
      if (area.kind === 'water') batch('water').poly(area.flat, lin([58, 112, 140]))
      else if (area.kind === 'grass' || area.kind === 'forest' || area.kind === 'farm' || area.kind === 'scrub') {
        batch('grass').poly(area.flat, tint(area.rgb, BASE.grass))
      } else batch('area').poly(area.flat, tint(area.rgb, BASE.area).multiplyScalar(0.8))
    })

    // roads: footpaths first, then the carriageway on top (higher priority over lower)
    const items = world.grid.road.query(mid.x, mid.z, reach).filter((item) => (item.v ? inside(item.x, item.z) : inside(item.mx, item.mz)))
    items.sort((a, b) => a.road.priority - b.road.priority)
    items.forEach((item) => {
      const road = item.road
      // (the paver photo is warm brown: cooled towards the grey concrete pavers of Chennai's footpaths)
      batch('walk').poly(item.v ? cap(item.x, item.z, road.curb) : quad(item, road.curb), tint(road.walkRgb, BASE.walk).multiply(PAVER_COOL))
    })
    items.forEach((item) => {
      const road = item.road
      const kind = road.cement ? 'cement' : 'tar'
      const color = road.cement ? tint(road.asphaltRgb, [150, 148, 140]).multiplyScalar(1.6) : tint(road.asphaltRgb, BASE.tar)
      batch(kind).poly(item.v ? cap(item.x, item.z, road.half) : quad(item, road.half), color)
    })
    world.grid.toll?.query(mid.x, mid.z, reach).forEach((item) => {
      if (inside(item.x, item.z)) batch('tar').poly(item.p, tint(item.rgb, BASE.tar))
    })

    // the painted lines
    const white = lin([236, 233, 222])
    world.grid.dash.query(mid.x, mid.z, reach).forEach((dash) => {
      if (inside(dash.x, dash.z)) batch('paint').poly(dash.p, white)
    })
    world.grid.marking.query(mid.x, mid.z, reach).forEach((mark) => {
      if (inside(mark.x, mark.z)) batch('paint').poly(mark.p, mark.rgb ? lin(mark.rgb) : lin([238, 236, 228]))
    })

    const group = new THREE.Group()
    Object.entries(batches).forEach(([kind, b]) => {
      if (b.empty) return
      const mesh = new THREE.Mesh(b.geometry(), this.kinds[kind].mat)
      mesh.renderOrder = ORDER[kind] ?? (kind === 'grass' ? ORDER.area : kind === 'cement' ? ORDER.tar : 0)
      mesh.receiveShadow = true
      group.add(mesh)
    })
    return group
  }

  disposeChunk(chunk) {
    if (!chunk.group) return
    this.scene.remove(chunk.group)
    chunk.group.children.forEach((m) => m.geometry.dispose())
  }

  // The sea: every coastline segment pushed out to its right, as the 2D renderer does.
  buildSea(world, x, z) {
    const b = new Batch(this.kinds.water.uv)
    const color = lin([52, 104, 134])
    world.grid.coast.query(x, z, SEA_REACH).forEach((seg) => {
      const rx = seg.uz * 4000
      const rz = -seg.ux * 4000
      b.poly([seg.ax, 0, seg.az, seg.bx, 0, seg.bz, seg.bx + rx, 0, seg.bz + rz, seg.ax + rx, 0, seg.az + rz], color)
    })
    if (this.sea) { this.scene.remove(this.sea); this.sea.geometry.dispose(); this.sea = null }
    if (!b.empty) {
      this.sea = new THREE.Mesh(b.geometry(), this.kinds.water.mat)
      this.sea.renderOrder = ORDER.sea
      this.sea.frustumCulled = false
      this.scene.add(this.sea)
    }
    this.seaAt = { x, z, revision: world.revision }
  }

  update(world, cam) {
    if (world !== this.world) { this.reset(); this.world = world }
    if (!world) return
    const revision = world.revision || 0
    if (revision !== this.revision) {
      // new map data: rebuild the chunks it changed (nearest first, a few per frame)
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
      if (performance.now() - start > BUILD_BUDGET_MS && t.chunk) break // stale ones can wait
      if (performance.now() - start > BUILD_BUDGET_MS * 3) break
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
    if (!this.seaAt || this.seaAt.revision !== revision || Math.hypot(cam.x - this.seaAt.x, cam.z - this.seaAt.z) > 150) {
      this.buildSea(world, cam.x, cam.z)
    }
    this.structures.update(world, cam, Math.max(1, BUILD_BUDGET_MS * 2 - (performance.now() - start)))
    this.street.update(world, cam, Math.max(1, BUILD_BUDGET_MS * 3 - (performance.now() - start)))
  }

  /* ---- drawing */

  // The game camera as a Three camera: yaw only, with the horizon shifted (not tilted) for pitch,
  // and the picture rolled about (width/2, 0.6 height) like the 2D canvas.
  placeCamera(cam, roll) {
    const fx = cam.fx
    const fz = cam.fz
    // basis in three space: right, up, back (camera looks down -Z)
    const m = this.camera.matrixWorld
    m.set(
      fz, 0, -fx, cam.x,
      0, 1, 0, cam.eye,
      fx, 0, fz, -cam.z,
      0, 0, 0, 1,
    )
    this.camera.matrix.copy(m)
    this.camera.matrixWorldInverse.copy(m).invert()

    const W = cam.width
    const H = cam.height
    const f = cam.focal
    const c = 1 - (2 * cam.horizon) / H
    const p = this.camera.projectionMatrix
    // inside your garage vehicle's cabin the dashboard and pillars are well within 0.6 m
    const near = this.cabinCar ? 0.08 : NEAR
    this.composite.objectMesh.material.uniforms.uNear.value = near
    p.set(
      (2 * f) / W, 0, 0, 0,
      0, (2 * f) / H, -c, 0,
      0, 0, -(FAR + near) / (FAR - near), (-2 * FAR * near) / (FAR - near),
      0, 0, -1, 0,
    )
    if (roll) {
      // the same rotation the 2D canvas applies, done in pixels then put back into clip space
      const px = W / 2
      const py = H * 0.6
      const cs = Math.cos(roll)
      const sn = Math.sin(roll)
      // ndc -> pixels: X = (x+1)W/2, Y = (1-y)H/2 ; rotate about (px, py) ; back to ndc
      const toPx = new THREE.Matrix4().set(W / 2, 0, 0, W / 2, 0, -H / 2, 0, H / 2, 0, 0, 1, 0, 0, 0, 0, 1)
      const rot = new THREE.Matrix4().set(cs, -sn, 0, px - cs * px + sn * py, sn, cs, 0, py - sn * px - cs * py, 0, 0, 1, 0, 0, 0, 0, 1)
      const toNdc = toPx.clone().invert()
      p.premultiply(new THREE.Matrix4().multiplyMatrices(toNdc, rot).multiply(toPx))
    }
    this.camera.projectionMatrixInverse.copy(p).invert()
  }

  light(L, range) {
    const haze = lin(grade(L.haze))
    this.scene.fog.color.copy(haze)
    this.scene.fog.near = 70 * range
    this.scene.fog.far = 300 * range
    this.renderer.setClearColor(haze)
    const tint = new THREE.Color(L.tint[0], L.tint[1], L.tint[2])
    // soft skylight everywhere plus the sun: tuned so a sunlit road reads like the 2D one did
    this.hemi.color.copy(tint)
    this.hemi.groundColor.copy(tint).multiplyScalar(0.7)
    // with real shadows, less of the light is flat skylight and more is sun, so shade reads as shade
    // (sunlit ground stays as bright as the 2D picture was tuned to: 0.62 + 0.5 vs 0.42 + 0.72)
    const real = this.sunShadows() ? L.day : 0
    this.hemi.intensity = Math.PI * (0.62 - 0.22 * L.night - 0.2 * real) // a touch darker at night, like the 2D ground
    setSky(L) // what glass, paint and water reflect (skyReflect.js)
    this.sun.color.copy(tint)
    this.sun.intensity = Math.PI * (0.5 + 0.22 * real) * L.day
    this.sunDir = this.sunDir || new THREE.Vector3()
    this.sunDir.set(L.sun[0], L.sun[1], -L.sun[2]).normalize()
    this.sun.position.copy(this.sunDir).multiplyScalar(100)
    this.structures.light(L)
    this.post?.light(L)
  }

  // The shadow map follows the camera: centred a little ahead of it, moved in whole shadow-map
  // texels (in the light's own view) so shadow edges don't crawl as the car moves.
  placeShadow(cam, L) {
    if (!this.sunShadows()) return
    const up = L.day > 0.02 && cam.eye > 0.3
    this.shadowTick = (this.shadowTick || 0) + 1
    this.renderer.shadowMap.needsUpdate = up && this.shadowTick % this.shadowEvery === 0
    if (!up) return
    const d = this.sunDir
    // aim further ahead in the drone shots, where the camera is high and sees far
    const ahead = SHADOW_AHEAD + Math.min(120, Math.max(0, cam.eye - 2) * 0.8)
    const f = this.shadowFocus.set(cam.x + cam.fx * ahead, 0, -(cam.z + cam.fz * ahead))
    // the light's axes
    const fwd = this._f || (this._f = new THREE.Vector3())
    const right = this._r || (this._r = new THREE.Vector3())
    const upv = this._u || (this._u = new THREE.Vector3())
    fwd.copy(d).negate()
    right.set(0, 1, 0).cross(fwd)
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0)
    right.normalize()
    upv.copy(fwd).cross(right).normalize()
    const texel = (SHADOW_HALF * 2) / SHADOW_MAP
    const a = f.dot(right)
    const b = f.dot(upv)
    f.addScaledVector(right, Math.round(a / texel) * texel - a)
    f.addScaledVector(upv, Math.round(b / texel) * texel - b)
    this.sun.target.position.copy(f)
    this.sun.position.copy(f).addScaledVector(d, 400)
    this.sun.target.updateMatrixWorld()
    this.sun.updateMatrixWorld()
  }

  render(world, cam, roll, L, range, traffic = null) {
    if (!this.ok || !cam) return false
    const T = this.timing
    const t0 = performance.now()
    this.govern(t0)
    // draw calls and triangles for the whole frame (shadow map, scene and post passes together)
    this.renderer.info.reset()
    this.update(world, cam)
    const t1 = performance.now()
    this.vehicles.skipSelf = this.playerCar.ready
    this.vehicles.update(traffic, cam, L)
    // your garage vehicle: from outside (chase / drone), or around you in its cockpit
    // (on foot: the car you left parked is still your garage vehicle)
    const outside = traffic ? traffic.vehicles.find((v) => v.self) || (traffic.parked && traffic.parked.player ? traffic.parked : null) : null
    this.playerCar.update(outside || this.cabinCar || null, !outside && Boolean(this.cabinCar), this.cabinBelt)
    this.playerArgs = [outside || this.cabinCar || null, !outside && Boolean(this.cabinCar), this.cabinBelt]
    this.wreck.update(this.wreckState, (t0 - (this.lastT || t0)) / 1000)
    this.doors.update(world, cam, L)
    this.garage.update(world, cam, L)
    this.lastT = t0
    const crowd = this.peopleList
    crowd.length = 0
    if (traffic) {
      for (let i = 0; i < traffic.peds.length; i += 1) crowd.push(traffic.peds[i])
      if (traffic.extras) for (let i = 0; i < traffic.extras.length; i += 1) crowd.push(traffic.extras[i])
    }
    if (this.selfWalker) crowd.push(this.selfWalker)
    this.people.world = world
    this.people.update(crowd, cam)
    this.crowdCam = cam
    const t2 = performance.now()
    this.earth.position.set(Math.round(cam.x / this.kinds.earth.uv) * this.kinds.earth.uv, 0, -Math.round(cam.z / this.kinds.earth.uv) * this.kinds.earth.uv)
    this.light(L, range || 1)
    const night = this.composite.night
    setNightLights(night.on ? night.beams : [], night.on ? night.lamps : [])
    this.placeCamera(cam, roll)
    this.placeShadow(cam, L)
    this.composite.upload()
    const t3 = performance.now()
    if (this.pixel) this.pixel.render(this.scene, this.camera, this.pixelScale || 1)
    else if (this.post) this.post.render(this.scene, this.camera)
    else this.renderer.render(this.scene, this.camera)
    const t4 = performance.now()
    T.chunks += t1 - t0
    T.vehicles += t2 - t1
    T.upload += t3 - t2
    T.draw += t4 - t3
    return true
  }

  // What you see out of a door from inside: the street from just inside the opening, looking out.
  // at: { x, z, nx, nz } (the opening's middle and its outward normal). Drawn into canvas.
  renderDoorView(at, canvas) {
    if (!this.ok || !at || !canvas) return
    const cam = this.doorCam || (this.doorCam = new THREE.PerspectiveCamera(70, 1, 0.3, 700))
    cam.aspect = canvas.width / canvas.height
    cam.up.set(0, 1, 0)
    cam.position.set(at.x - at.nx * 0.4, 1.6, -(at.z - at.nz * 0.4))
    cam.lookAt(at.x + at.nx * 10, 1.3, -(at.z + at.nz * 10))
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    // you are indoors now: not still standing out on the pavement
    const k = this.selfWalker ? this.peopleList.indexOf(this.selfWalker) : -1
    if (k >= 0 && this.crowdCam) { this.peopleList.splice(k, 1); this.people.update(this.peopleList, this.crowdCam) }
    this.snapshot(cam, canvas, null)
  }

  // renders the scene (no composite planes) from cam into a 2D canvas
  snapshot(cam, canvas, pose) {
    const w = canvas.width
    const h = canvas.height
    if (!this.insetTarget || this.insetTarget.width !== w || this.insetTarget.height !== h) {
      this.insetTarget?.dispose()
      this.insetTarget = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true })
      this.insetTarget.texture.colorSpace = THREE.SRGBColorSpace
      this.insetPixels = new Uint8Array(w * h * 4)
      this.insetImage = new ImageData(w, h)
    }
    const c = this.composite
    const hidden = [c.skyMesh, c.groundMesh, c.objectMesh, c.textMesh].filter((m) => m && m.visible)
    hidden.forEach((m) => { m.visible = false })
    // your car whole, whatever the main camera (cut-away cabin, or not drawn at all from a
    // painted dashboard)
    const [car, inside, belt] = this.playerArgs || []
    const swap = pose && (!car || inside)
    if (swap) this.playerCar.update(pose, false)
    const r = this.renderer
    const old = r.getRenderTarget()
    const shadowUpdate = r.shadowMap.needsUpdate
    r.shadowMap.needsUpdate = false
    cam.layers.enableAll()
    r.setRenderTarget(this.insetTarget)
    r.clear()
    r.render(this.scene, cam)
    r.readRenderTargetPixels(this.insetTarget, 0, 0, w, h, this.insetPixels)
    r.setRenderTarget(old)
    r.shadowMap.needsUpdate = shadowUpdate
    if (swap) this.playerCar.update(car, inside, belt)
    hidden.forEach((m) => { m.visible = true })
    // (WebGL's rows run bottom up)
    const src = this.insetPixels
    const dst = this.insetImage.data
    const row = w * 4
    for (let j = 0; j < h; j += 1) dst.set(src.subarray((h - 1 - j) * row, (h - j) * row), j * row)
    canvas.getContext('2d').putImageData(this.insetImage, 0, 0)
  }

  sunShadows() {
    return this.sun.castShadow && this.quality.level < 2
  }

  // Keeps the game playable on slower GPUs without taking the look away from faster ones. Every
  // 4 s it looks at the frame rate the 3D layer actually got: under 24 fps it steps down a level
  // (first the sun's shadow map is redrawn only every other frame - moving shadows then trail by
  // a frame - then the sun stops casting, and the 2D renderer's soft shadows come back), and over
  // 45 fps it steps back up. A level it had to leave again straight after stepping up becomes the
  // floor, so it doesn't flip back and forth. Paused tabs and the first seconds (shader
  // compilation, the first chunks) don't count.
  govern(now) {
    const q = this.quality
    if (!this.sun.castShadow || this.fixedQuality || this.pixel) return // ?fx=off / pixel mode: nothing to trade
    if (!q.born) q.born = now
    if (now - q.born < 8000) return
    if (!q.t0 || now - q.t0 > 6000) { q.t0 = now; q.frames = 0; return }
    q.frames += 1
    if (now - q.t0 < 4000) return
    const fps = (q.frames * 1000) / (now - q.t0)
    q.t0 = now
    q.frames = 0
    q.fps = Math.round(fps * 10) / 10
    if (fps < 24 && q.level < 2) {
      if (q.justUp) q.floor = q.level + 1
      this.setQuality(q.level + 1)
      q.justUp = false
    } else if (fps > 45 && q.level > q.floor) {
      this.setQuality(q.level - 1)
      q.justUp = true
    } else q.justUp = false
  }

  // Pixel-art mode (PixelFX): a low-resolution picture with a cut-down palette, and the lighting
  // pared back to what reads at that size - no bloom or HDR target, no sun shadow-map pass (the
  // cheap soft shadows painted on the ground stay). Much lighter on the GPU.
  setPixel(on) {
    if (Boolean(this.pixel) === on) return
    if (on) {
      this.pixel = new PixelFX(this.renderer)
      this.qualityBefore = this.quality.level
      if (this.sun.castShadow) this.setQuality(2)
    } else {
      this.pixel.dispose()
      this.pixel = null
      if (this.sun.castShadow) this.setQuality(this.qualityBefore || 0)
      this.quality.t0 = 0
    }
    this.composite.setLinear(on || Boolean(this.post))
  }

  setQuality(level) {
    this.quality.level = level
    this.shadowEvery = level >= 1 ? 2 : 1
    const on = level < 2
    this.sun.shadow.intensity = on ? 1 : 0
    this.composite.shadows3d = on
    this.vehicles.sunShadows = on
    if (on) this.renderer.shadowMap.needsUpdate = true
  }

  dispose() {
    this.reset()
    this.structures.dispose()
    this.street.dispose()
    this.composite.dispose()
    this.insetTarget?.dispose()
    this.vehicles.dispose()
    this.people.dispose()
    this.playerCar.dispose()
    this.wreck.dispose()
    this.doors.dispose()
    this.garage.dispose()
    this.post?.dispose()
    this.pixel?.dispose()
    this.deckTar.dispose()
    this.earth.geometry.dispose()
    Object.values(this.kinds).forEach((k) => {
      ['map', 'normalMap', 'roughnessMap'].forEach((key) => k.mat[key]?.dispose())
      k.mat.dispose()
    })
    this.canvas.removeEventListener('webglcontextlost', this.onLost)
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored)
    this.renderer.dispose()
  }
}
