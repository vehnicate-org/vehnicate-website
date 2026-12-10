// Traffic and pedestrians for the driving game.
//
// Vehicles follow the OSM road graph (keeping left, as in India), choose turns at junctions,
// respect one-way streets, slow for bends, keep a safe gap to whatever is ahead (other traffic,
// the player, pedestrians) and stop at red lights. Pedestrians walk the footpaths, sometimes
// cross the road after looking for a gap, and jump out of the way of a car heading for them.
//
// Everything is solid. Each body has a mass; collisions exchange momentum, knocked vehicles slide
// off their lane and recover, knocked pedestrians fall, slide, lie still for a moment and get up.

import { signalTiming } from './HomeDrivingWorld'
import { tollGap, tollLateral, updateTolls } from './driveTolls'
import { PERSONAS } from './driveTalk'

const MAX_VEHICLES = 56 // a Chennai main road is busy
const MAX_PEDS = 84
const MAX_HAWKERS = 10 // street vendors standing at their push carts on the footpath
const VEHICLE_RANGE = 320
const PED_RANGE = 200
// how far away the renderer draws each (kept in step with HomeDrivingRender)
export const VEHICLE_DRAWN = 260
export const PED_DRAWN = 160
const CAR_CIRCLES = [-1.2, 0, 1.2]
const CAR_RADIUS = 0.95
const PLAYER_MASS = 1

// len/wid in metres; mass relative to the player's car. Their shapes are modelled in HomeDrivingRender.
export const VEHICLE_TYPES = {
  car: {
    len: 4.2, wid: 1.76, mass: 1, speed: 1, weight: 42,
    colors: [[236, 236, 232], [190, 192, 196], [150, 26, 30], [40, 64, 120], [88, 92, 96], [28, 30, 34], [214, 206, 190], [120, 140, 150]],
  },
  auto: {
    len: 2.75, wid: 1.38, mass: 0.35, speed: 0.72, weight: 18,
    colors: [[236, 194, 36], [230, 186, 30], [64, 150, 80]],
  },
  bike: {
    len: 1.95, wid: 0.72, mass: 0.22, speed: 1.06, weight: 26,
    colors: [[28, 28, 32], [150, 24, 24], [24, 44, 120], [196, 196, 200], [36, 90, 60]],
  },
  bus: {
    len: 11, wid: 2.5, mass: 9, speed: 0.82, weight: 8, minPriority: 3,
    colors: [[60, 132, 94], [196, 70, 52], [60, 98, 164], [222, 178, 52]],
  },
  truck: {
    len: 7.6, wid: 2.4, mass: 7, speed: 0.74, weight: 6, minPriority: 4,
    colors: [[214, 118, 40], [52, 104, 168], [176, 40, 40], [40, 120, 90]],
  },
}

const TYPE_LIST = Object.entries(VEHICLE_TYPES)

// Which real model a car or bike is, how common it is on Chennai roads, its size and the colours
// it's usually bought in. (Shapes in HomeDrivingRender.)
const WHITE = [238, 238, 234]
const SILVER = [188, 190, 194]
const GREY = [96, 100, 104]
const BLACK = [26, 28, 30]
const MODELS = {
  car: [
    { model: 'dzire', weight: 22, len: 4.0, wid: 1.74, colors: [WHITE, WHITE, SILVER, [150, 30, 34], [40, 66, 124], GREY] },
    { model: 'city', weight: 12, len: 4.55, wid: 1.75, colors: [WHITE, SILVER, [120, 24, 30], BLACK, GREY] },
    { model: 'creta', weight: 14, len: 4.3, wid: 1.79, colors: [WHITE, [32, 70, 140], SILVER, [150, 30, 34], BLACK] },
    { model: 'scorpio', weight: 9, len: 4.46, wid: 1.84, colors: [WHITE, BLACK, SILVER, [110, 24, 26]] },
    { model: 'thar', weight: 6, len: 3.98, wid: 1.86, colors: [BLACK, [170, 30, 30], GREY, [210, 200, 180]] },
    { model: 'nano', weight: 5, len: 3.1, wid: 1.5, colors: [[236, 196, 40], [190, 36, 36], WHITE, [70, 150, 190]] },
    { model: 'wagonr', weight: 16, len: 3.66, wid: 1.62, colors: [WHITE, SILVER, [40, 90, 160], [150, 30, 34], GREY] },
    { model: 'innova', weight: 10, len: 4.74, wid: 1.83, colors: [WHITE, SILVER, GREY, [120, 100, 80]] },
  ],
  bike: [
    { model: 'splendor', weight: 30, len: 1.97, wid: 0.72, colors: [BLACK, BLACK, [150, 24, 24], [30, 50, 120], GREY] },
    { model: 'activa', weight: 26, len: 1.76, wid: 0.7, colors: [WHITE, [150, 24, 24], GREY, [40, 60, 120], BLACK, [210, 190, 150]] },
    { model: 'pulsar', weight: 22, len: 2.05, wid: 0.76, colors: [BLACK, [30, 60, 140], [170, 30, 30], [240, 240, 236]] },
    { model: 'enfield', weight: 16, len: 2.15, wid: 0.8, colors: [BLACK, [90, 20, 24], [60, 70, 50], [120, 110, 90], [170, 170, 172]] },
  ],
}
function pickModel(kind) {
  const list = MODELS[kind]
  if (!list) return null
  let roll = rand() * list.reduce((n, m) => n + m.weight, 0)
  for (const m of list) {
    roll -= m.weight
    if (roll <= 0) return m
  }
  return list[0]
}
const SHIRTS = [[214, 64, 52], [40, 96, 170], [236, 236, 230], [234, 180, 44], [60, 140, 90], [150, 60, 140], [230, 120, 60], [80, 80, 90], [200, 60, 110]]
const PANTS = [[40, 44, 60], [70, 70, 76], [150, 130, 100], [230, 228, 220], [30, 30, 34]]
const SKIN = [[120, 82, 58], [140, 98, 70], [102, 70, 50], [160, 116, 84]]

// A vehicle for the story's scenes: looks like traffic, but the story moves it (parked: the
// traffic code leaves it alone).
export function storyVehicle(kind, color) {
  const spec = pickModel(kind)
  const base = VEHICLE_TYPES[kind]
  const type = spec ? { ...base, len: spec.len, wid: spec.wid } : base
  return {
    kind, model: spec?.model || kind, type, parked: true, story: true, road: null,
    color: color || (spec ? pick(spec.colors) : pick(base.colors)),
    operator: kind === 'bus' ? 'MTC' : null, route: kind === 'bus' ? '21G' : null,
    shirt: pick(SHIRTS), pants: pick(PANTS), skin: pick(SKIN), face: null,
    passengers: kind === 'bus' ? Array.from({ length: 7 }, () => ({ skin: pick(SKIN), shirt: pick(SHIRTS), hair: [24, 20, 18], seat: rand() })) : null,
    plate: kind === 'bus' || kind === 'truck' || kind === 'auto' ? 'yellow' : 'white',
    x: 0, y: 0, z: 0, px: 0, pz: 0, heading: 0, fx: 0, fz: 1,
    dx: 0, dz: 0, dvx: 0, dvz: 0, spin: 0, yaw: 0, speed: 0, lean: 0, steer: 0, pitch: 0, roll: 0,
    hornT: 0, flashT: 0, braking: false, init: true,
  }
}
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const approach = (value, target, step) => value + clamp(target - value, -step, step)

let seed = 98765
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 4294967296
}
const pick = (list) => list[Math.floor(rand() * list.length)]

// Every person gets their own face: proportions, brows, moustache, bindi, glasses, hair.
const HAIR_RGB = [[22, 20, 20], [30, 24, 20], [44, 32, 24], [18, 18, 20]]
function makeFace(female) {
  return {
    eyeGap: 0.3 + rand() * 0.12,
    eyeY: -0.04 + rand() * 0.12,
    eyeSize: 0.085 + rand() * 0.05,
    brow: 0.4 + rand() * 0.8,
    browTilt: (rand() - 0.5) * 0.35,
    nose: 0.16 + rand() * 0.2,
    mouthW: 0.22 + rand() * 0.2,
    smile: (rand() - 0.35) * 0.22,
    jaw: 0.88 + rand() * 0.2,
    moustache: !female && rand() < 0.55,
    beard: !female && rand() < 0.22 ? (rand() < 0.55 ? 'stubble' : 'full') : null,
    bindi: female && rand() < 0.65,
    mark: rand() < 0.1, // vibhuti / namam on the forehead
    glasses: rand() < 0.14,
    hair: female ? (rand() < 0.85 ? 'long' : 'short') : pick(['short', 'short', 'short', 'side', 'curly', 'bald', 'grey']),
    hairRgb: rand() < 0.1 ? [176, 174, 170] : pick(HAIR_RGB),
  }
}

// Government city buses are MTC; everything else is some private operator's "... Travels".
// MTC routes that really run along these roads (Poonamallee - Iyyappanthangal - Porur and on into
// the city), with the ends and a few stops as the LED boards show them, in English and Tamil.
// From MTC route listings (chennaicitybus.in, tnbusstand.com, livechennai.com) and the 2025 news
// on the Poonamallee and Vyasarpadi electric bus depots (dtnext.in). e: run with electric buses too.
export const MTC_ROUTES = [
  { no: '54', a: ['POONAMALLEE', 'பூந்தமல்லி'], b: ['ROYAPURAM', 'இராயபுரம்'], via: 'PORUR - GUINDY - SAIDAPET', e: true },
  { no: '25G', a: ['POONAMALLEE', 'பூந்தமல்லி'], b: ['ANNA SQUARE', 'அண்ணா சதுக்கம்'], via: 'IYYAPPANTHANGAL - PORUR', e: true },
  { no: '37', a: ['POONAMALLEE', 'பூந்தமல்லி'], b: ['VALLALAR NAGAR', 'வள்ளலார் நகர்'], via: 'PORUR - VALASARAVAKKAM - VADAPALANI', e: true },
  { no: '49X', a: ['POONAMALLEE', 'பூந்தமல்லி'], b: ['THIRUVANMIYUR', 'திருவான்மியூர்'], via: 'PORUR - GUINDY', e: true },
  { no: '49', a: ['IYYAPPANTHANGAL', 'ஐயப்பன்தாங்கல்'], b: ['THIRUVANMIYUR', 'திருவான்மியூர்'], via: 'PORUR - GUINDY' },
  { no: '26', a: ['IYYAPPANTHANGAL', 'ஐயப்பன்தாங்கல்'], b: ['ROYAPURAM', 'இராயபுரம்'], via: 'VIRUGAMBAKKAM - TRUSTPURAM' },
]
// the MTC fleet: the blue buses (most of them diesel, some electric), the red electric AC buses
// and the bronze "premium" ones; electric buses carry green number plates
function mtcBus() {
  const roll = rand()
  const livery = roll < 0.5 ? 'blue' : roll < 0.64 ? 'blue-e' : roll < 0.86 ? 'red' : 'premium'
  const electric = livery !== 'blue'
  const routes = electric ? MTC_ROUTES.filter((r) => r.e) : MTC_ROUTES
  const route = pick(routes)
  const color = livery === 'red' ? [186, 30, 38] : livery === 'premium' ? [160, 112, 64] : [44, 72, 168]
  return { livery, electric, route, toward: rand() < 0.5 ? 'b' : 'a', color, phase: rand() * 400 }
}
const PRIVATE_BUS_COLOURS = [[236, 236, 230], [120, 52, 140], [222, 178, 52], [40, 120, 140], [214, 86, 40]]
const OPERATORS = ['Sri Murugan', 'Annai', 'Kaveri', 'Thendral', 'Velan', 'Arasan', 'Malar', 'Kumaran', 'Sri Lakshmi', 'Pandian', 'Vetri', 'Selvam', 'Ponni', 'Amudha']

function closestOnSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax
  const dz = bz - az
  const l2 = dx * dx + dz * dz || 1e-9
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1)
  return [ax + dx * t, az + dz * t]
}

// Closest points between two segments (for capsule vs capsule).
function segmentGap(a0x, a0z, a1x, a1z, b0x, b0z, b1x, b1z) {
  let best = null
  const test = (px, pz, ax, az, bx, bz, flip) => {
    const [qx, qz] = closestOnSegment(px, pz, ax, az, bx, bz)
    const d = Math.hypot(px - qx, pz - qz)
    if (!best || d < best.d) best = flip ? { d, ax: qx, az: qz, bx: px, bz: pz } : { d, ax: px, az: pz, bx: qx, bz: qz }
  }
  test(a0x, a0z, b0x, b0z, b1x, b1z, false)
  test(a1x, a1z, b0x, b0z, b1x, b1z, false)
  test(b0x, b0z, a0x, a0z, a1x, a1z, true)
  test(b1x, b1z, a0x, a0z, a1x, a1z, true)
  return best
}

/* ------------------------------------------------------------------ path following */

function segmentOf(agent) {
  const pts = agent.road.pts
  const a = agent.dir > 0 ? pts[agent.i] : pts[agent.i + 1]
  const b = agent.dir > 0 ? pts[agent.i + 1] : pts[agent.i]
  const len = Math.hypot(b.x - a.x, b.z - a.z) || 1e-6
  return { a, b, len, ux: (b.x - a.x) / len, uz: (b.z - a.z) / len }
}

const canTravel = (road, dir) => !road.oneway || (dir > 0) === !road.reverse
// Only roads vehnicate users have driven are in the game: nobody, NPCs included, goes past the glass.
const inGame = (road) => road.driven !== false
// a stretch of road inside the explored hexagons (both ends): nobody drives through the glass
const segIn = (road, i) => !road.pts[i]?.out && !road.pts[i + 1]?.out

export class Traffic {
  constructor(world) {
    this.world = world
    this.vehicles = []
    this.peds = []
    this.spawnClock = 0
    this.seconds = 0
    // until each crowd has filled up, agents may appear anywhere; after that only out of sight
    this.filled = { vehicle: false, ped: false }
    // sounds for the audio layer to play (horns), drained each frame by the game
    this.events = []
    // drawn like people but moved by someone else (the vehnicate guide)
    this.extras = []
  }

  /* ---- spawning ---- */

  candidateSegments(car, radius, filter) {
    const list = []
    this.world.grid.road.query(car.x, car.z, radius).forEach((seg) => { if (!seg.v && filter(seg)) list.push(seg) })
    this.world.grid.deck.query(car.x, car.z, radius).forEach((seg) => { if (filter(seg)) list.push(seg) })
    return list
  }

  manageSpawns(car, dt) {
    this.spawnClock -= dt
    if (this.spawnClock > 0) return
    this.spawnClock = 0.4
    const far = (agent, range) => Math.hypot(agent.x - car.x, agent.z - car.z) > range
    this.vehicles = this.vehicles.filter((v) => v.parked || (!v.gone && !far(v, VEHICLE_RANGE)))
    this.peds = this.peds.filter((p) => !p.gone && !far(p, PED_RANGE))

    // once the drive is under way, new traffic only appears where the driver can't see it pop in:
    // beyond drawing range, or behind the car
    const fx = -Math.sin(car.heading)
    const fz = Math.cos(car.heading)
    const unseen = (seg, near, drawn, filled) => {
      const dx = seg.mx - car.x
      const dz = seg.mz - car.z
      const d = Math.hypot(dx, dz)
      if (!filled) return d > near
      return d > drawn || (d > near && dx * fx + dz * fz < -0.3 * d)
    }
    if (this.vehicles.length < MAX_VEHICLES) {
      const segs = this.candidateSegments(car, VEHICLE_RANGE - 20, (seg) => {
        if (seg.road.unpaved || seg.len < 4 || seg.road.priority < 2 || !inGame(seg.road) || !segIn(seg.road, seg.i)) return false
        return Math.hypot(seg.mx - car.x, seg.mz - car.z) < VEHICLE_RANGE - 20 && unseen(seg, 25, VEHICLE_DRAWN, this.filled.vehicle)
      })
      for (let k = 0; k < 4 && segs.length && this.vehicles.length < MAX_VEHICLES; k += 1) {
        // bigger roads carry more traffic
        let seg = pick(segs)
        if (rand() > seg.road.priority / 5) seg = pick(segs)
        this.spawnVehicle(seg)
      }
    }
    if (this.peds.length < MAX_PEDS) {
      const segs = this.candidateSegments(car, PED_RANGE - 10, (seg) => {
        if (seg.road.elevated || seg.len < 4 || seg.road.priority > 5 || seg.road.hw === 'motorway' || !inGame(seg.road) || !segIn(seg.road, seg.i)) return false
        return Math.hypot(seg.mx - car.x, seg.mz - car.z) < PED_RANGE - 10 && unseen(seg, 12, PED_DRAWN, this.filled.ped)
      })
      for (let k = 0; k < 4 && segs.length && this.peds.length < MAX_PEDS; k += 1) this.spawnPed(pick(segs))
      // street vendors at their carts, on the footpaths of ordinary roads
      const hawkers = this.peds.filter((p) => p.hawker).length
      const stalls = segs.filter((seg) => seg.road.priority >= 2 && seg.road.priority <= 4 && seg.len >= 8)
      if (hawkers < MAX_HAWKERS && stalls.length && rand() < 0.5) this.spawnPed(pick(stalls), true)
    }
    if (this.vehicles.length >= MAX_VEHICLES * 0.7) this.filled.vehicle = true
    if (this.peds.length >= MAX_PEDS * 0.7) this.filled.ped = true
  }

  // Whether a freshly placed agent would be seen appearing (within drawing range, ahead of the car).
  inSight(agent, drawn, filled) {
    const car = this.car
    if (!filled || !car) return false
    const dx = agent.x - car.x
    const dz = agent.z - car.z
    const d = Math.hypot(dx, dz)
    return d <= drawn && (d <= 12 || dx * -Math.sin(car.heading) + dz * Math.cos(car.heading) >= -0.3 * d)
  }

  spawnVehicle(seg) {
    const road = seg.road
    const options = [1, -1].filter((dir) => canTravel(road, dir))
    if (!options.length) return
    const dir = pick(options)
    let total = 0
    TYPE_LIST.forEach(([, type]) => { if (road.priority >= (type.minPriority || 0)) total += type.weight })
    let roll = rand() * total
    let kind = 'car'
    for (const [name, type] of TYPE_LIST) {
      if (road.priority < (type.minPriority || 0)) continue
      roll -= type.weight
      if (roll <= 0) { kind = name; break }
    }
    const spec = pickModel(kind)
    // each real model has its own size (collisions and lanes use it)
    const type = spec ? { ...VEHICLE_TYPES[kind], len: spec.len, wid: spec.wid } : VEHICLE_TYPES[kind]
    let color = spec ? pick(spec.colors) : pick(type.colors)
    let operator = null
    let mtc = null
    if (kind === 'bus') {
      if (rand() < 0.65) { operator = 'MTC'; mtc = mtcBus(); color = mtc.color } else { operator = `${pick(OPERATORS)} Travels`; color = pick(PRIVATE_BUS_COLOURS) }
    }
    const v = {
      kind, model: mtc ? 'mtc' : spec?.model || kind, type, road, i: seg.i, dir, d: rand() * seg.len,
      color, operator, mtc,
      route: mtc ? mtc.route.no : null,
      // the driver (and on a bus, passengers) who show through the glass
      shirt: pick(SHIRTS), pants: pick(PANTS), skin: pick(SKIN), face: makeFace(rand() < 0.08),
      passengers: kind === 'bus' ? Array.from({ length: 4 + Math.floor(rand() * 6) }, () => ({ skin: pick(SKIN), shirt: pick(SHIRTS), hair: pick(HAIR_RGB), seat: rand() })) : null,
      plate: mtc?.electric ? 'green' : kind === 'bus' || kind === 'truck' || kind === 'auto' || rand() < 0.12 ? 'yellow' : 'white',
      hornT: 0, hornCool: 1 + rand() * 6, flashT: 0,
      speed: 0, speedFactor: 0.85 + rand() * 0.3,
      lane: kind === 'bike' || kind === 'auto' ? 0.62 + rand() * 0.25 : 0.42 + rand() * 0.2,
      laneWant: null, lean: 0, steer: 0,
      x: 0, y: 0, z: 0, heading: 0, fx: 0, fz: 1,
      dx: 0, dz: 0, dvx: 0, dvz: 0, spin: 0, yaw: 0,
      stunned: 0, braking: false, gone: false, init: false,
    }
    this.placeAgent(v, 1)
    if (this.inSight(v, VEHICLE_DRAWN, this.filled.vehicle)) return
    if (this.vehicles.some((o) => Math.hypot(o.x - v.x, o.z - v.z) < 12)) return
    v.speed = this.cruiseSpeed(v) * 0.7
    this.vehicles.push(v)
  }

  spawnPed(seg, hawker = false) {
    const road = seg.road
    const female = rand() < 0.45
    const p = {
      hawker: hawker ? pick(['fruit', 'flowers', 'coconut', 'tea', 'corn']) : null,
      road, i: seg.i, dir: rand() < 0.5 ? 1 : -1, d: rand() * seg.len,
      side: rand() < 0.5 ? 1 : -1,
      cross: 0, // 0..1 progress across the road while crossing
      speed: 1.05 + rand() * 0.45,
      ...Traffic.looks(female),
      persona: rand() < 0.18 ? pick(PERSONAS.filter((x) => x.female === female)) : null,
      state: hawker ? 'stand' : 'walk', timer: 8 + rand() * 40,
      x: 0, y: 0, z: 0, heading: 0, fx: 0, fz: 1,
      dx: 0, dz: 0, dvx: 0, dvz: 0, hop: 0, vhop: 0,
      fallX: 1, fallZ: 0, gone: false, init: false,
    }
    this.placeAgent(p, 1)
    if (this.inSight(p, PED_DRAWN, this.filled.ped)) return
    this.peds.push(p)
  }

  // How a person looks: build, clothes, face.
  static looks(female) {
    return {
      height: (female ? 1.52 : 1.62) + rand() * 0.16,
      saree: female && rand() < 0.6,
      dhoti: !female && rand() < 0.25,
      longHair: female,
      face: makeFace(female),
      bag: rand() < 0.2,
      shirt: pick(SHIRTS), pants: pick(PANTS), skin: pick(SKIN),
      phase: rand() * Math.PI * 2,
    }
  }

  /* ---- shared path following ---- */

  // Lateral offset from the road's centreline (positive = right of the travel direction).
  lateralOf(agent) {
    const base = this.laneLateral(agent)
    if (!agent.type) return base
    // through a toll plaza: over into a toll lane and back
    let lateral = base
    if (this.world.tollSides?.length) {
      const s = segmentOf(agent)
      lateral = tollLateral(this.world, agent, s, clamp(agent.d / s.len, 0, 1), base)
    }
    return lateral + (agent.passCur || 0)
  }

  laneLateral(agent) {
    const road = agent.road
    if (agent.type) {
      if (road.oneway && road.metroRight) {
        // the median-side lane is fenced off for the metro works
        const usable = road.width - road.metroRight
        const w = agent.type.wid
        return -road.half + w / 2 + 0.3 + Math.max(0, usable - w - 0.6) * clamp(1 - agent.lane, 0, 1)
      }
      if (road.oneway) return (agent.lane - 0.55) * road.half * 1.4
      // beside metro works the lanes start at the hoarding, not the centre line
      if (road.metroHalf) {
        const inner = road.metroHalf + agent.type.wid / 2 + 0.35
        return -(inner + Math.max(0, road.half - inner - agent.type.wid / 2 - 0.2) * agent.lane)
      }
      return -road.half * agent.lane
    }
    const curb = road.half + Math.max(road.walk, 0.6) * 0.5
    const from = agent.side * curb
    return agent.state === 'cross' ? from + (-2 * from) * agent.cross : from
  }

  // Where the agent's path puts it right now (before any knock-back offset).
  targetOf(agent) {
    const s = segmentOf(agent)
    const f = clamp(agent.d / s.len, 0, 1)
    const lateral = this.lateralOf(agent) * (agent.type ? 1 : agent.dir)
    return {
      s,
      x: s.a.x + (s.b.x - s.a.x) * f + s.uz * lateral,
      z: s.a.z + (s.b.z - s.a.z) * f - s.ux * lateral,
      y: (s.a.y || 0) + ((s.b.y || 0) - (s.a.y || 0)) * f,
    }
  }

  // blend: fraction of the way to the path point this frame. maxStep (pedestrians): metres they
  // may cover this frame, so a change of path is walked, never jumped.
  placeAgent(agent, blend, maxStep, dt) {
    const { s, x: tx, z: tz, y: ty } = this.targetOf(agent)
    if (!agent.init || agent.px === undefined) {
      agent.px = tx
      agent.pz = tz
    } else if (maxStep !== undefined) {
      const ex = tx - agent.px
      const ez = tz - agent.pz
      const e = Math.hypot(ex, ez)
      const step = Math.min(e, maxStep)
      if (e > 1e-6) {
        agent.px += (ex / e) * step
        agent.pz += (ez / e) * step
      }
      // walking over to a new footpath: face the way they're actually going, and turn smoothly
      const want = e > 0.6 ? Math.atan2(-ex, ez) : Math.atan2(-s.ux, s.uz)
      const diff = Math.atan2(Math.sin(want - agent.heading), Math.cos(want - agent.heading))
      agent.heading += clamp(diff, -maxStep * 3, maxStep * 3)
      agent.fx = -Math.sin(agent.heading)
      agent.fz = Math.cos(agent.heading)
      agent.init = true
      agent.y = ty
      agent.x = agent.px + agent.dx
      agent.z = agent.pz + agent.dz
      return
    } else if (agent.type && agent.init && dt) {
      // Steered like a driver: look a few metres ahead along the lane (through the coming turn)
      // and turn the wheel towards that point (pure pursuit), so corners become smooth arcs
      // instead of a pivot and a slide. Speed stays in step with the path position.
      let hx = -Math.sin(agent.heading)
      let hz = Math.cos(agent.heading)
      const ex = tx - agent.px
      const ez = tz - agent.pz
      if (Math.hypot(ex, ez) > 14) { // respawned or knocked far off: just snap
        agent.px = tx
        agent.pz = tz
        agent.heading = Math.atan2(-s.ux, s.uz)
      } else {
        const lag = ex * hx + ez * hz
        const step = Math.max(0, agent.speed * dt + clamp(lag, -1.2, 1.2) * dt * 1.6)
        const ahead = clamp(3.2 + agent.speed * 0.42, 3.5, 11) + (agent.type.len > 6 ? 2 : 0)
        const aim = this.pointAhead(agent, ahead)
        const ax = aim.x - agent.px
        const az = aim.z - agent.pz
        const ad = Math.hypot(ax, az)
        if (ad > 0.4 && step > 0) {
          const alpha = Math.atan2(Math.sin(Math.atan2(-ax, az) - agent.heading), Math.cos(Math.atan2(-ax, az) - agent.heading))
          // tightest circle it can drive: buses and trucks swing wide
          const tightest = 1 / (agent.type.len > 6 ? 7.5 : agent.type.len < 2.5 ? 3 : 4.6)
          // and no tighter than the tyres can hold at this speed (about 0.4 g sideways)
          const maxCurv = Math.min(tightest, 4 / Math.max(agent.speed * agent.speed, 1))
          const curv = Math.abs(alpha) > 1.9 ? Math.sign(alpha) * maxCurv : (2 * Math.sin(alpha)) / ad
          agent.heading += clamp(curv, -maxCurv, maxCurv) * step
        }
        hx = -Math.sin(agent.heading)
        hz = Math.cos(agent.heading)
        agent.px += hx * step
        agent.pz += hz * step
        // and a gentle pull back into lane, so errors never build up
        const sx = tx - agent.px
        const sz = tz - agent.pz
        const side = sx * -hz + sz * hx
        const pull = clamp(side, -0.6, 0.6) * Math.min(1, dt * 0.8) * (agent.speed > 0.5 ? 1 : 0)
        agent.px += -hz * pull
        agent.pz += hx * pull
      }
      agent.init = true
      agent.y = ty
      agent.x = agent.px + agent.dx
      agent.z = agent.pz + agent.dz
      agent.fx = -Math.sin(agent.heading)
      agent.fz = Math.cos(agent.heading)
      return
    } else {
      agent.px += (tx - agent.px) * blend
      agent.pz += (tz - agent.pz) * blend
    }
    agent.init = true
    agent.y = ty
    agent.x = agent.px + agent.dx
    agent.z = agent.pz + agent.dz
    const heading = Math.atan2(-s.ux, s.uz)
    const diff = Math.atan2(Math.sin(heading - agent.heading), Math.cos(heading - agent.heading))
    agent.heading += diff * Math.min(1, blend * 1.3)
    agent.fx = -Math.sin(agent.heading)
    agent.fz = Math.cos(agent.heading)
  }

  // The way an agent takes at the end of its current segment, picked once and remembered so a
  // driver can look ahead into the turn before reaching it. null = dead end.
  nextStep(agent) {
    const key = `${agent.road.id}:${agent.i}:${agent.dir}`
    if (agent.next && agent.next.key === key) return agent.next.choice
    const s = segmentOf(agent)
    const pts = agent.road.pts
    const atIndex = agent.dir > 0 ? agent.i + 1 : agent.i
    const atEnd = agent.dir > 0 ? atIndex === pts.length - 1 : atIndex === 0
    const node = pts[atIndex].node
    const options = []
    if (!atEnd) options.push({ road: agent.road, i: agent.dir > 0 ? agent.i + 1 : agent.i - 1, dir: agent.dir, straight: true })
    const isVehicle = Boolean(agent.type)
    ;(node ? this.world.nodeRoads.get(node) || [] : []).forEach(({ road, i }) => {
      if (road === agent.road || !inGame(road)) return
      if (!isVehicle && (road.elevated || road.hw === 'motorway')) return
      if (isVehicle && (road.unpaved || (road.hw === 'service' && rand() < 0.85))) return
      if (isVehicle && road.priority < (agent.type.minPriority || 0)) return
      if (i < road.pts.length - 1 && (!isVehicle || canTravel(road, 1))) options.push({ road, i, dir: 1 })
      if (i > 0 && (!isVehicle || canTravel(road, -1))) options.push({ road, i: i - 1, dir: -1 })
    })
    const valid = options.filter((option) => {
      if (!segIn(option.road, option.i)) return false // the edge of the map: turn round instead
      if (option.straight) return true
      const n = segmentOf(option)
      return s.ux * n.ux + s.uz * n.uz > -0.3 // no U-turns at junctions
    })
    let choice = null
    if (valid.length) {
      choice = valid.find((option) => option.straight)
      if (!choice || rand() < (isVehicle ? 0.3 : 0.4)) {
        let total = 0
        valid.forEach((option) => { total += isVehicle ? option.road.priority ** 1.5 : 1 })
        let roll = rand() * total
        choice = valid[valid.length - 1]
        for (const option of valid) {
          roll -= isVehicle ? option.road.priority ** 1.5 : 1
          if (roll <= 0) { choice = option; break }
        }
      }
    }
    agent.next = { key, choice }
    return choice
  }

  // The point on a vehicle's lane `ahead` metres beyond its path position, through the coming
  // turn if there is one (what a driver looks at to steer).
  pointAhead(agent, ahead) {
    const s = segmentOf(agent)
    const left = s.len - agent.d
    // (looking ahead never takes or gives up a toll lane: probe)
    if (ahead <= left) {
      const d = agent.d
      agent.d = d + ahead
      agent.probe = true
      const t = this.targetOf(agent)
      agent.probe = false
      agent.d = d
      return t
    }
    const next = this.nextStep(agent)
    if (!next) {
      const d = agent.d
      agent.d = s.len
      agent.probe = true
      const t = this.targetOf(agent)
      agent.probe = false
      agent.d = d
      return t
    }
    const probe = { ...agent, road: next.road, i: next.i, dir: next.dir, d: 0, probe: true }
    probe.d = Math.min(ahead - left, segmentOf(probe).len)
    return this.targetOf(probe)
  }

  // Moves an agent ds metres along its path, choosing a way at each junction.
  advance(agent, ds) {
    agent.d += ds
    let guard = 0
    while (guard < 8) {
      guard += 1
      const s = segmentOf(agent)
      if (agent.d <= s.len) return
      agent.d -= s.len
      const pts = agent.road.pts
      const atIndex = agent.dir > 0 ? agent.i + 1 : agent.i
      const isVehicle = Boolean(agent.type)
      const choice = this.nextStep(agent)
      if (!choice) {
        // a one-way dead end: out of sight the vehicle is recycled, in sight it turns round
        const car = this.car
        if (isVehicle && agent.road.oneway && (!car || Math.hypot(agent.x - car.x, agent.z - car.z) > VEHICLE_DRAWN)) { agent.gone = true; return }
        agent.dir = -agent.dir // dead end: turn around
        agent.i = Math.min(Math.max(agent.dir > 0 ? atIndex : atIndex - 1, 0), pts.length - 2)
        agent.d = 0
        agent.next = null
        if (!isVehicle) agent.side = -agent.side
        return
      }
      agent.road = choice.road
      agent.i = choice.i
      agent.dir = choice.dir
      if (!isVehicle && agent.px !== undefined && agent.state !== 'cross') {
        // stay on whichever footpath of the new road is closer, rather than hopping across it
        const here = this.targetOf(agent)
        agent.side = -agent.side
        const there = this.targetOf(agent)
        if (Math.hypot(here.x - agent.px, here.z - agent.pz) <= Math.hypot(there.x - agent.px, there.z - agent.pz)) agent.side = -agent.side
      }
    }
  }

  /* ---- vehicles ---- */

  cruiseSpeed(v) {
    const kmh = { 6: 62, 5: 50, 4: 42, 3: 36, 2: 27, 1: 16 }[v.road.priority] || 25
    return (kmh / 3.6) * v.type.speed * v.speedFactor
  }

  // Distance (bumper to bumper) to the nearest obstacle in the vehicle's lane ahead.
  gapAhead(v, car) {
    let gap = Infinity
    const rx = v.fz
    const rz = -v.fx
    const check = (x, z, y, halfLen, halfWid, shift = 0) => {
      if (Math.abs(y - v.y) > 2) return
      const ox = x - v.x
      const oz = z - v.z
      const fd = ox * v.fx + oz * v.fz
      if (fd <= 0 || fd > 48) return
      const lat = Math.abs(ox * rx + oz * rz - shift)
      if (lat > v.type.wid / 2 + halfWid + 0.35) return
      gap = Math.min(gap, fd - v.type.len / 2 - halfLen)
    }
    const shift = v.passing ? v.passShift || 0 : 0
    // a vehicle stuck for a long while in a jam with no way out noses past others that are stuck too
    // (a deadlock at a junction sorts itself out instead of lasting for ever)
    const squeeze = (v.stuckT || 0) > 30
    this.vehicles.forEach((o) => {
      if (o === v || (squeeze && o !== this.parked && (o.stuckT || 0) > 12)) return
      if (o === this.parked && !o.onRoad) return // left off the road: in nobody's way
      check(o.x, o.z, o.y, o.type.len / 2, o.type.wid / 2, o === this.parked ? shift : 0)
    })
    // (going round you: judged from where it is steering to; it only set off with the room to)
    check(car.x, car.z, car.y, 2.2, this.parked ? 0.35 : 0.95, shift)
    this.peds.forEach((p) => check(p.x, p.z, p.y, 0.3, 0.45))
    return gap
  }

  signalGap(v) {
    if (v.y > 1) return Infinity
    let gap = Infinity
    this.world.grid.signal.query(v.x, v.z, 45).forEach((head) => {
      if (v.fx * head.fx + v.fz * head.fz > -0.7) return // not facing this approach
      const ox = v.x - head.sx
      const oz = v.z - head.sz
      const d = ox * head.fx + oz * head.fz
      if (d < 0.5 || d > 45) return
      if (Math.abs(ox * head.fz - oz * head.fx) > head.half + 2) return
      const { state } = signalTiming(head, this.seconds)
      if (state === 'red' || (state === 'yellow' && d > v.speed * 1.6 + 3)) gap = Math.min(gap, d - v.type.len / 2 - 0.6)
    })
    return gap
  }

  // How sharp the path turns within the next ~25 m (0 = straight, 1 = right angle or worse).
  bendAhead(v) {
    const s = segmentOf(v)
    const pts = v.road.pts
    let remaining = s.len - v.d
    let index = v.dir > 0 ? v.i + 1 : v.i
    let ux = s.ux
    let uz = s.uz
    let worst = 0
    while (remaining < 25) {
      const nextIndex = index + v.dir
      if (nextIndex < 0 || nextIndex >= pts.length) break
      const nx = pts[nextIndex].x - pts[index].x
      const nz = pts[nextIndex].z - pts[index].z
      const len = Math.hypot(nx, nz) || 1e-6
      const dot = (ux * nx + uz * nz) / len
      worst = Math.max(worst, clamp(1 - dot, 0, 1))
      ux = nx / len
      uz = nz / len
      remaining += len
      index = nextIndex
    }
    // and the turn onto another road at the junction coming up (taken at full cruising speed it
    // swung the vehicle wide, off the road)
    if (s.len - v.d < 30) {
      const next = this.nextStep(v)
      if (next && !next.straight) {
        const n = segmentOf(next)
        worst = Math.max(worst, clamp(1 - (s.ux * n.ux + s.uz * n.uz), 0, 1))
      }
    }
    return worst
  }

  stepVehicle(v, dt, car) {
    let target = this.cruiseSpeed(v)
    const bend = this.bendAhead(v)
    if (bend > 0.05) target = Math.min(target, 4 + 12 * (1 - bend))
    const red = this.signalGap(v)
    const gap = Math.min(this.gapAhead(v, car), red, tollGap(this.world, v))
    if (gap < Infinity) target = Math.min(target, Math.sqrt(2 * 3.2 * Math.max(0, gap - 2.2)))
    if (v.stunned > 0) {
      v.stunned -= dt
      target = 0
    }
    // held up by the player: after a while it noses round if there is room, or the driver gets
    // out and comes to ask them to move
    if (!v.parked && v !== this.parked) this.patience(v, dt, car)
    // going by your car stopped in the road (or one you left there): slowly, carefully
    const still = this.parked ? (this.parked.onRoad ? this.parked : null) : Math.abs(car.speed || 0) < 3 && car.kind === undefined ? car : null
    if (still && v !== still && !v.parked) {
      const ox = still.x - v.x
      const oz = still.z - v.z
      const along = ox * v.fx + oz * v.fz
      if (along > -3 && along < 22 && Math.abs(ox * v.fz - oz * v.fx) < 6 && Math.abs((still.y || 0) - (v.y || 0)) < 2) target = Math.min(target, 4.5)
    }
    if (v.passing && Math.abs(v.passShift || 0) > 0.4) target = Math.min(target, 2.2) // creeping round
    if (v.driverOut) target = 0
    // a speed breaker ahead: down to a crawl over it (bikes and autos a little quicker); a pothole
    // in the lane: ease off a bit
    if (v.road && !v.parked) target = Math.min(target, this.roughAhead(v))
    // how long it has been stuck (not waiting at a red light, not held up by the player)
    if (v.speed < 0.4 && target < 0.5 && !(v.stunned > 0) && red === Infinity && !this.blockerAhead(v, car)) v.stuckT = (v.stuckT || 0) + dt
    else v.stuckT = Math.max(0, (v.stuckT || 0) - dt * 3)
    if ((v.stuckT || 0) > 30) target = Math.max(target, 2.5) // creeping out of the jam
    // stuck far longer, well away from the player and out of their sight: it turned off somewhere
    if ((v.stuckT || 0) > 75 && !v.story) {
      const d = Math.hypot(v.x - car.x, v.z - car.z)
      const behind = (v.x - car.x) * -Math.sin(car.heading) + (v.z - car.z) * Math.cos(car.heading) < 0
      if (d > 120 || (d > 45 && behind)) { v.gone = true; return }
    }
    v.braking = target < v.speed - 0.5
    this.horns(v, dt, car, gap)
    v.speed = approach(v.speed, target, (target > v.speed ? 2.4 : 7) * dt)
    this.advance(v, v.speed * dt)
    if (v.gone) return

    // knock-back: slides with tyre friction, then the driver steers back into the lane
    v.dx += v.dvx * dt
    v.dz += v.dvz * dt
    const friction = Math.exp(-3 * dt)
    v.dvx *= friction
    v.dvz *= friction
    if (Math.hypot(v.dvx, v.dvz) < 1) {
      const relax = Math.exp(-(v.speed > 1 ? 0.9 : 0.25) * dt)
      v.dx *= relax
      v.dz *= relax
    }
    const off = Math.hypot(v.dx, v.dz)
    const limit = v.road.half + 3
    if (off > limit) { v.dx *= limit / off; v.dz *= limit / off }
    v.yaw += v.spin * dt
    v.spin *= Math.exp(-2.5 * dt)
    v.yaw *= Math.exp(-0.8 * dt)
    // a lane change is steered, a little at a time, and only while moving
    if (v.laneWant !== null) {
      const rate = (Math.min(v.speed, 12) * 0.09) / Math.max(2, v.road.half)
      v.lane = approach(v.lane, v.laneWant, rate * dt)
      if (Math.abs(v.lane - v.laneWant) < 1e-3) v.laneWant = null
    }
    const before = v.heading
    this.placeAgent(v, Math.min(1, dt * 6), undefined, dt)
    this.keepOutOfSolids(v, v.type.wid / 2 + 0.1)
    this.rideRough(v, dt)
    const yawRate = Math.atan2(Math.sin(v.heading - before), Math.cos(v.heading - before)) / Math.max(dt, 1e-3)
    if (v.kind === 'bike') {
      // riders lean into the turn (more with speed) and turn the bars (more when slow)
      // slowing to a stop the rider puts the left foot down on the road (nobody balances a
      // bike at a standstill), and the bike leans a little onto that foot
      v.footDown = approach(v.footDown || 0, v.speed < 1.6 ? 1 : 0, (v.speed < 1.6 ? 3 : 4) * dt)
      const lean = clamp((-yawRate * v.speed) / 9.8, -0.42, 0.42) - 0.07 * v.footDown
      const steer = clamp(Math.atan((1.3 * yawRate) / Math.max(v.speed, 1.2)) * 1.4, -0.6, 0.6)
      v.lean += (lean - v.lean) * Math.min(1, dt * 5)
      v.steer += (steer - v.steer) * Math.min(1, dt * 7)
    } else {
      v.steer += (clamp(Math.atan((2.6 * yawRate) / Math.max(v.speed, 1.2)), -0.6, 0.6) - v.steer) * Math.min(1, dt * 7)
    }
  }

  // How fast to go for the speed breakers and potholes just ahead in this vehicle's path.
  roughAhead(v) {
    const w = this.world
    if (!w.grid.bump || Math.hypot(v.x - (this.car?.x ?? v.x), v.z - (this.car?.z ?? v.z)) > 200) return Infinity
    let limit = Infinity
    const crawl = v.kind === 'bike' || v.kind === 'auto' ? 3.2 : v.type.len > 6 ? 1.8 : 2.4
    w.grid.bump.query(v.x + v.fx * 6, v.z + v.fz * 6, 9).forEach((b) => {
      const ahead = (b.x - v.x) * v.fx + (b.z - v.z) * v.fz
      const side = Math.abs((v.x - b.x) * b.rx + (v.z - b.z) * b.rz)
      if (ahead < -v.type.len / 2 - 0.8 || ahead > 14 || side > b.hw + 1) return
      limit = Math.min(limit, crawl + Math.max(0, ahead - v.type.len / 2) * 0.55)
    })
    w.grid.pothole?.query(v.x + v.fx * 5, v.z + v.fz * 5, 6).forEach((d) => {
      const ahead = (d.x - v.x) * v.fx + (d.z - v.z) * v.fz
      const side = Math.abs((d.x - v.x) * v.fz - (d.z - v.z) * v.fx)
      if (ahead < 0 || ahead > 10 || side > v.type.wid / 2 + d.r) return
      limit = Math.min(limit, 5 + ahead * 0.5)
    })
    return limit
  }

  // The body riding over a speed breaker (each axle up and over the hump) and dropping into
  // potholes (the wheel on that side), as pitch, roll and heave for the drawing.
  rideRough(v, dt) {
    const w = this.world
    let pitch = 0
    let roll = 0
    let heave = 0
    if (w.grid.bump && v.kind !== 'bike' && Math.hypot(v.x - (this.car?.x ?? v.x), v.z - (this.car?.z ?? v.z)) < 120) {
      const half = v.type.len * 0.33
      const axle = (f, r) => {
        const x = v.x + v.fx * f + v.fz * r
        const z = v.z + v.fz * f - v.fx * r
        let lift = 0
        w.grid.bump.query(x, z, 2).forEach((b) => {
          const u = (x - b.x) * b.ux + (z - b.z) * b.uz
          const sd = (x - b.x) * b.rx + (z - b.z) * b.rz
          if (Math.abs(u) >= 0.75 || Math.abs(sd) > b.hw + 0.3) return
          const c = Math.cos((u / 0.75) * Math.PI / 2)
          lift = Math.max(lift, (b.worn ? 0.12 : 0.15) * c * c)
        })
        w.grid.pothole?.query(x, z, 1.5).forEach((d) => {
          const k = Math.hypot(d.x - x, d.z - z) / (d.r + 0.1)
          if (k < 1) lift = Math.min(lift, -d.depth * (1 - k * k))
        })
        return lift
      }
      const wr = v.type.wid * 0.4
      const fl = axle(half, -wr)
      const fr = axle(half, wr)
      const rl = axle(-half, -wr)
      const rr = axle(-half, wr)
      heave = (fl + fr + rl + rr) / 4
      pitch = Math.atan2((fl + fr) / 2 - (rl + rr) / 2, half * 2)
      roll = Math.atan2((fr + rr) / 2 - (fl + rl) / 2, wr * 2)
    } else if (w.grid.bump && v.kind === 'bike') {
      // a bike: one bounce as it rolls over
      w.grid.bump.query(v.x, v.z, 2).forEach((b) => {
        const u = (v.x - b.x) * b.ux + (v.z - b.z) * b.uz
        if (Math.abs(u) < 0.9) heave = Math.max(heave, 0.1 * Math.cos((u / 0.9) * Math.PI / 2))
      })
    }
    // a little lag, as the springs do
    const k = Math.min(1, dt * 14)
    v.bumpHeave = (v.bumpHeave || 0) + (heave - (v.bumpHeave || 0)) * k
    v.pitch = (v.pitch || 0) + (pitch - (v.pitch || 0)) * k
    v.roll = (v.roll || 0) + (roll - (v.roll || 0)) * k
    v.y = (v.y || 0) + v.bumpHeave
  }

  // Barriers, medians, hoardings, crash walls and buildings are solid for everyone: an NPC (near
  // enough to be seen) pushed into one stays on its own side, the push kept as a knock offset
  // that the lane-keeping then eases out.
  // lift: people step over the low kerb stones that stop a wheel
  keepOutOfSolids(agent, r, lift = 0) {
    const car = this.car
    if (!car || Math.hypot(agent.x - car.x, agent.z - car.z) > 140 || !this.world.collideCircle) return
    const hit = this.world.collideCircle(agent.x, agent.z, r, agent.y || 0, lift, true)
    if (!hit) return
    agent.dx += hit.x - agent.x
    agent.dz += hit.z - agent.z
    const into = agent.dvx * hit.nx + agent.dvz * hit.nz
    if (into < 0) { agent.dvx -= into * hit.nx; agent.dvz -= into * hit.nz }
    agent.x = hit.x
    agent.z = hit.z
  }

  // Would walking straight across from here run into a barrier, median or wall?
  crossingBlocked(p) {
    if (!this.world.collideCircle) return false
    for (let t = 0.1; t <= 0.95; t += 0.1) {
      const q = this.targetOf({ ...p, state: 'cross', cross: t })
      if (this.world.collideCircle(q.x, q.z, 0.25, q.y || 0, 0.2, true)) return true
    }
    return false
  }

  // The player (in the car, or the car they left parked) directly in this vehicle's way, close.
  blockerAhead(v, car) {
    const rx = v.fz
    const rz = -v.fx
    const test = (x, z, y, halfLen, halfWid, who = 'car') => {
      if (Math.abs(y - v.y) > 2) return null
      const ox = x - v.x
      const oz = z - v.z
      const fd = ox * v.fx + oz * v.fz
      if (fd <= 0 || fd - v.type.len / 2 - halfLen > 9) return null
      if (Math.abs(ox * rx + oz * rz) > v.type.wid / 2 + halfWid + 0.35) return null
      return { x, z, halfWid, halfLen, who, room: fd - v.type.len / 2 - halfLen }
    }
    // (a car you left parked off the road is in nobody's way: no one comes to complain about it)
    // (on foot, you yourself standing in the road can be what holds them up)
    if (this.parked) return (this.parked.onRoad ? test(this.parked.x, this.parked.z, this.parked.y, 2.3, 0.9) : null) || test(car.x, car.z, car.y, 0.3, 0.35, 'you')
    // the player stuck in the jam themselves (traffic or a red light right in front) isn't the one
    // holding anyone up
    if (this.playerHeldUp(car)) return null
    return test(car.x, car.z, car.y, 2.2, 0.95)
  }

  // Is the player's car held up by something in front of it (worked out once a frame)?
  playerHeldUp(car) {
    if (this.heldAt === this.seconds) return this.heldUp
    this.heldAt = this.seconds
    this.heldUp = false
    if (Math.abs(car.speed) > 8) return false
    const fx = -Math.sin(car.heading)
    const fz = Math.cos(car.heading)
    const ahead = (x, z, y, halfLen, halfWid, reach) => {
      if (Math.abs((y || 0) - (car.y || 0)) > 2) return false
      const ox = x - car.x
      const oz = z - car.z
      const fd = ox * fx + oz * fz
      if (fd <= 0 || fd - 2.2 - halfLen > reach) return false
      return Math.abs(ox * fz - oz * fx) < 0.95 + halfWid + 0.5
    }
    this.heldUp = this.vehicles.some((o) => !o.self && o !== this.parked && ahead(o.x, o.z, o.y, o.type.len / 2, o.type.wid / 2, 6))
      || this.peds.some((p) => p.state !== 'confront' && ahead(p.x, p.z, p.y, 0.3, 0.3, 3))
    if (!this.heldUp && (car.y || 0) < 1) {
      // a red (or amber) light just ahead
      this.world.grid.signal.query(car.x, car.z, 30).forEach((head) => {
        if (this.heldUp || fx * head.fx + fz * head.fz > -0.7) return
        const ox = car.x - head.sx
        const oz = car.z - head.sz
        const d = ox * head.fx + oz * head.fz
        if (d < 0 || d > 25 || Math.abs(ox * head.fz - oz * head.fx) > head.half + 2) return
        if (signalTiming(head, this.seconds).state !== 'green') this.heldUp = true
      })
    }
    return this.heldUp
  }

  patience(v, dt, car) {
    if (v.driverOut || !v.road) return
    if (v.patienceT === undefined) v.patienceT = 5 + rand() * 4
    const s = segmentOf(v)
    const latOf = (x, z) => (x - s.a.x) * s.uz - (z - s.a.z) * s.ux // + right of travel
    if (v.passing) {
      v.passT += dt
      v.passCur = approach(v.passCur || 0, v.passWant, 1.1 * dt)
      v.passShift = v.passWant - (latOf(v.x, v.z) - this.laneLateral(v))
      // past it (the blocker is behind): back into the lane
      // (what it is going round: your parked car, or you yourself on foot)
      const bx = v.passX ?? (this.parked ? this.parked.x : car.x)
      const bz = v.passZ ?? (this.parked ? this.parked.z : car.z)
      const behind = (bx - v.x) * v.fx + (bz - v.z) * v.fz < -(v.type.len / 2 + 2.5)
      if (behind || v.passT > 14) {
        v.passing = false
        v.passWant = 0
        v.passX = undefined
        v.passZ = undefined
        if (!behind) { v.noRoom = true; v.lookT = 6 } // could not get round: horn, then the driver gets out
      }
      return
    }
    if (v.passCur) v.passCur = approach(v.passCur, 0, (v.speed > 1 ? 0.8 : 0) * dt)
    const b = this.blockerAhead(v, car)
    v.lookT = (v.lookT || 0) - dt
    // coming up on you stopped in its lane: it pulls out round you while still rolling, if the
    // next lane has a gap (slowing right down as it goes by)
    if (b && v.speed >= 1.2 && b.room < 14 && v.lookT <= 0) {
      v.lookT = 0.4
      const want = this.passOption(v, b, latOf)
      if (typeof want === 'number') {
        v.passing = true
        v.passT = 0
        v.passX = b.x
        v.passZ = b.z
        v.passWant = want - this.laneLateral(v)
        v.passShift = want - latOf(v.x, v.z)
        return
      }
    }
    if (b && v.speed < 1.2) v.heldT = (v.heldT || 0) + dt
    else { v.heldT = Math.max(0, (v.heldT || 0) - dt * 2); if (!b) { v.triedPass = false; v.boxedIn = false; v.noRoom = false }; return }
    // a moment (honking), then round you as soon as there is a gap in the next lane
    v.lookAt ??= 1 + rand() * 1.5
    if (v.heldT >= v.lookAt && v.lookT <= 0) {
      v.lookT = 0.5
      const want = this.passOption(v, b, latOf)
      v.boxedIn = want === 'tight'
      v.noRoom = want === 'none'
      if (typeof want === 'number') {
        v.passing = true
        v.passT = 0
        v.passX = b.x
        v.passZ = b.z
        v.passWant = want - this.laneLateral(v)
        v.passShift = want - latOf(v.x, v.z)
        return
      }
    }
    // no way round at all (or pulled up too close to swing out): the driver gets down and walks
    // over (one at a time, and not from a bus queue far back); the rest keep on honking
    if ((v.noRoom || v.boxedIn) && v.heldT > v.patienceT + 4 && !this.confront && Math.hypot(v.x - car.x, v.z - car.z) < 22) this.driverOut(v)
  }

  // Where v could go round the blocker b: the lateral (+ right of travel) to steer to, or
  // 'busy' (traffic in the way there: wait for a gap), 'tight' (too close behind it to swing
  // out) or 'none' (the carriageway is too narrow either side).
  passOption(v, b, latOf) {
    const w = v.type.wid
    const bl = latOf(b.x, b.z)
    const base = latOf(v.x, v.z) - (v.passCur || 0)
    const clear = 0.45
    const right = bl + b.halfWid + clear + w / 2
    const left = bl - b.halfWid - clear - w / 2
    // bikes and autos squeeze along the shoulder; anything bigger stays off the kerb
    const small = v.type.len < 3.2
    const shoulder = small ? Math.max(v.road.walk || 0, 0.6) * 0.8 : -0.15
    const options = []
    if (right + w / 2 <= v.road.half + (small ? 0.25 : -0.15)) options.push(right)
    if (left - w / 2 >= -v.road.half - shoulder) options.push(left)
    if (!options.length) return 'none'
    // overtaking on the right first, as people do here; the nearer side otherwise
    options.sort((a, c) => Math.abs(a - base) - Math.abs(c - base) - (a === right ? 0.8 : 0))
    let tight = true
    for (const want of options) {
      // room to swing out: a bike turns in its own length, a car needs a little more the
      // further it has to go
      const need = v.kind === 'bike' ? 0.4 : 0.8 + Math.abs(want - base) * 0.9
      if (b.room < need) continue
      tight = false
      // a gap in that lane: nobody alongside, just behind or coming up ahead there
      const busy = this.vehicles.some((o) => {
        if (o === v || o === this.parked || o.parked) return false
        const ox = o.x - v.x
        const oz = o.z - v.z
        const along = ox * v.fx + oz * v.fz
        if (along < -10 || along > 14 || Math.abs((o.y || 0) - (v.y || 0)) > 2) return false
        return Math.abs(latOf(o.x, o.z) - want) < (w + o.type.wid) / 2 + 0.4
      })
      if (!busy) return want
    }
    return tight ? 'tight' : 'busy'
  }

  driverOut(v) {
    const female = v.kind === 'car' && rand() < 0.22
    const rx = v.fz
    const rz = -v.fx
    // the driver sits on the right (India): out of the right-hand door, or off the bike
    const side = v.kind === 'bike' ? 0.7 : v.type.wid / 2 + 0.4
    const x = v.x + rx * side + v.fx * v.type.len * 0.12
    const z = v.z + rz * side + v.fz * v.type.len * 0.12
    const p = {
      road: v.road, i: v.i, dir: v.dir, d: v.d, side: 1, cross: 0,
      speed: 1.25 + rand() * 0.25,
      ...Traffic.looks(female),
      persona: null,
      state: 'confront', stage: 'out', timer: 0.9, round: 0, vehicle: v, confront: true,
      role: { car: 'Car driver', auto: 'Auto driver', bike: 'Bike rider', truck: 'Lorry driver', bus: 'Bus driver', van: 'Van driver' }[v.kind] || 'Driver',
      x, y: v.y, z, px: x, pz: z, heading: v.heading, fx: v.fx, fz: v.fz,
      dx: 0, dz: 0, dvx: 0, dvz: 0, hop: 0, vhop: 0,
      fallX: 1, fallZ: 0, gone: false, init: true,
    }
    v.driverOut = p
    v.empty = v.kind !== 'bike'
    this.confront = p
    this.peds.push(p)
  }

  // A driver who got out: walks to the player's window, says their piece (the game speaks it
  // when it sees the event, and sets p.spoken when done), and goes back to their vehicle.
  stepConfront(p, dt, car) {
    const v = p.vehicle
    const finish = () => {
      p.gone = true
      if (this.confront === p) this.confront = null
      v.driverOut = null
      v.empty = false
      v.heldT = 0
      v.patienceT = 14 + rand() * 10
      v.triedPass = false
    }
    if (v.gone) { finish(); return }
    const onFoot = !!this.parked
    let tx
    let tz
    if (p.stage === 'return' || p.stage === 'out') {
      const side = v.kind === 'bike' ? 0.7 : v.type.wid / 2 + 0.4
      tx = v.x + v.fz * side + v.fx * v.type.len * 0.12
      tz = v.z - v.fx * side + v.fz * v.type.len * 0.12
    } else if (onFoot) {
      const d = Math.hypot(p.x - car.x, p.z - car.z) || 1
      tx = car.x + ((p.x - car.x) / d) * 1.1
      tz = car.z + ((p.z - car.z) / d) * 1.1
    } else {
      // the driver's window of the player's car (right side)
      const fx = -Math.sin(car.heading)
      const fz = Math.cos(car.heading)
      tx = car.x + fz * 1.45 + fx * 0.25
      tz = car.z - fx * 1.45 + fz * 0.25
    }
    const ex = tx - p.x
    const ez = tz - p.z
    const e = Math.hypot(ex, ez)
    const walkTo = () => {
      const step = Math.min(e, p.speed * dt)
      if (e > 1e-4) { p.px += (ex / e) * step; p.pz += (ez / e) * step }
      p.phase += dt * p.speed * 5.2
      p.walking = e > 0.15
      if (e > 0.3) p.heading += clamp(Math.atan2(Math.sin(Math.atan2(-ex, ez) - p.heading), Math.cos(Math.atan2(-ex, ez) - p.heading)), -dt * 5, dt * 5)
    }
    const faceCar = () => {
      p.walking = false
      const want = Math.atan2(-(car.x - p.x), car.z - p.z)
      p.heading += clamp(Math.atan2(Math.sin(want - p.heading), Math.cos(want - p.heading)), -dt * 5, dt * 5)
    }
    const blocker = this.blockerAhead(v, car)
    const stillBlocking = !!blocker
    // what they ask: to move your vehicle, or (you on foot in the road) to step aside yourself
    const ask = (base) => (blocker?.who === 'you' ? `${base}Walk` : base)
    const far = Math.hypot(car.x - p.x, car.z - p.z) > 40
    p.timer -= dt
    if (p.stage === 'out') {
      p.walking = false
      if (p.timer <= 0) { p.stage = 'approach'; p.timer = 25 }
    } else if (p.stage === 'approach') {
      walkTo()
      if (!stillBlocking || far || p.timer <= 0) { p.stage = 'return'; if (!stillBlocking && !far) this.events.push({ type: 'confront', ped: p, line: 'thanks' }) }
      else if (e < 0.35) {
        p.stage = 'talk'
        p.spoken = false
        p.timer = 14 // fallback, in case speech never reports back
        this.events.push({ type: 'confront', ped: p, line: ask(p.round === 0 ? 'ask' : 'again') })
      }
    } else if (p.stage === 'talk') {
      faceCar()
      if (far) { p.stage = 'return'; return }
      if (p.spoken || p.timer <= 0) {
        if (!stillBlocking) { p.stage = 'return'; this.events.push({ type: 'confront', ped: p, line: 'thanks' }) }
        else if (p.round === 0) { p.stage = 'wait'; p.timer = 4 + rand() * 2 }
        else { p.stage = 'return'; this.events.push({ type: 'confront', ped: p, line: 'giveup' }) }
      }
    } else if (p.stage === 'wait') {
      // gives them a few seconds to actually move
      faceCar()
      if (!stillBlocking) { p.stage = 'return'; this.events.push({ type: 'confront', ped: p, line: 'thanks' }) }
      else if (p.timer <= 0) { p.round = 1; p.stage = 'talk'; p.spoken = false; p.timer = 14; this.events.push({ type: 'confront', ped: p, line: ask('again') }) }
    } else if (p.stage === 'return') {
      walkTo()
      if (e < 0.3) { finish(); return }
    }
    p.fx = -Math.sin(p.heading)
    p.fz = Math.cos(p.heading)
    p.x = p.px + p.dx
    p.z = p.pz + p.dz
    p.y = v.y
  }

  // The petrol bunk attendant: comes over from the pump island to the driver's window, stays
  // while you fill up (p.leave = true sends him back), then returns to his pump.
  callAttendant(fromX, fromZ, y = 0) {
    this.peds.filter((p) => p.state === 'attend').forEach((p) => { p.gone = true })
    const p = {
      road: null, i: 0, dir: 1, d: 0, side: 1, cross: 0, speed: 1.3,
      ...Traffic.looks(false),
      shirt: [38, 92, 168], pants: [36, 40, 54], // a plain bunk uniform (no company colours)
      persona: null, state: 'attend', stage: 'approach', role: 'Petrol bunk attendant', attendant: true,
      homeX: fromX, homeZ: fromZ, timer: 30,
      x: fromX, y, z: fromZ, px: fromX, pz: fromZ, heading: 0, fx: 0, fz: 1,
      dx: 0, dz: 0, dvx: 0, dvz: 0, hop: 0, vhop: 0, fallX: 1, fallZ: 0, gone: false, init: true,
    }
    this.peds.push(p)
    return p
  }

  stepAttend(p, dt, car) {
    let tx = p.homeX
    let tz = p.homeZ
    if (p.stage === 'approach' || p.stage === 'serve') {
      const fx = -Math.sin(car.heading)
      const fz = Math.cos(car.heading)
      tx = car.x + fz * 1.45 + fx * 0.2
      tz = car.z - fx * 1.45 + fz * 0.2
    }
    const ex = tx - p.px
    const ez = tz - p.pz
    const e = Math.hypot(ex, ez)
    p.timer -= dt
    if (p.stage === 'serve' || (p.stage === 'approach' && e < 0.3)) {
      p.stage = p.leave ? 'back' : 'serve'
      p.walking = false
      const want = Math.atan2(-(car.x - p.x), car.z - p.z)
      p.heading += clamp(Math.atan2(Math.sin(want - p.heading), Math.cos(want - p.heading)), -dt * 5, dt * 5)
      p.px += ex * Math.min(1, dt * 3)
      p.pz += ez * Math.min(1, dt * 3)
      p.arrived = true
    } else {
      if (p.stage === 'approach' && p.timer <= 0) p.stage = 'back'
      const step = Math.min(e, p.speed * dt)
      if (e > 1e-4) { p.px += (ex / e) * step; p.pz += (ez / e) * step }
      p.phase += dt * p.speed * 5.2
      p.walking = e > 0.15
      if (e > 0.3) {
        const want = Math.atan2(-ex, ez)
        p.heading += clamp(Math.atan2(Math.sin(want - p.heading), Math.cos(want - p.heading)), -dt * 5, dt * 5)
      }
      if (p.stage === 'back' && e < 0.4) p.gone = true
    }
    if (p.leave && p.stage === 'serve') p.stage = 'back'
    if (Math.hypot(car.x - p.x, car.z - p.z) > 60) p.gone = true
    p.fx = -Math.sin(p.heading)
    p.fz = Math.cos(p.heading)
    p.x = p.px + p.dx
    p.z = p.pz + p.dz
  }

  // Chennai traffic talks with its horn: stuck in a queue, someone dawdling ahead (especially
  // the player), or just because. Headlights flash at whoever is in the way.
  horns(v, dt, car, gap) {
    v.hornT = Math.max(0, v.hornT - dt)
    v.flashT = Math.max(0, v.flashT - dt)
    v.hornCool -= dt
    if (v.hornCool > 0) return
    const cx = car.x - v.x
    const cz = car.z - v.z
    const cd = Math.hypot(cx, cz)
    // only horns you could place: a car you can see, near enough to be the one honking
    if (cd > 80) { v.hornCool = 2 + rand() * 4; return }
    const ahead = cx * v.fx + cz * v.fz
    const playerInWay = ahead > 0 && ahead < 30 && Math.abs(cx * v.fz - cz * v.fx) < v.type.wid / 2 + 1.6 && Math.abs(car.y - v.y) < 2
    const stuck = gap < 12 && v.speed < 3
    // right up behind you with no room to swing out: they lean on the horn and don't stop
    if ((v.boxedIn || v.noRoom) && playerInWay) {
      const length = v.kind === 'bike' ? 0.3 + rand() * 0.4 : 0.6 + rand() * 1.2
      v.hornT = length + 0.1
      this.events.push({ type: 'horn', kind: v.kind, x: v.x, z: v.z, beeps: 1, length })
      v.flashT = 0.9
      v.hornCool = length + 0.25 + rand() * 0.6
      return
    }
    const chance = playerInWay ? 0.85 : stuck ? 0.45 : v.speed > 4 ? 0.06 : 0.03
    if (rand() < chance) {
      const beeps = v.kind === 'bus' || v.kind === 'truck' ? 1 + Math.floor(rand() * 2) : 1 + Math.floor(rand() * 3)
      const length = v.kind === 'bus' || v.kind === 'truck' ? 0.5 + rand() * 0.7 : v.kind === 'bike' ? 0.12 + rand() * 0.15 : 0.18 + rand() * 0.4
      v.hornT = beeps * (length + 0.1)
      this.events.push({ type: 'horn', kind: v.kind, x: v.x, z: v.z, beeps, length })
      if (playerInWay || (stuck && rand() < 0.4)) v.flashT = 0.9
      v.hornCool = 1.2 + rand() * (stuck || playerInWay ? 3 : 7)
    } else {
      v.hornCool = 0.8 + rand() * 3
    }
  }

  // The player sounds the horn: people ahead look round and step back from the kerb, and the
  // traffic ahead edges over.
  playerHorn(car) {
    const fx = -Math.sin(car.heading)
    const fz = Math.cos(car.heading)
    this.peds.forEach((p) => {
      const ox = p.x - car.x
      const oz = p.z - car.z
      const ahead = ox * fx + oz * fz
      if (ahead < 0 || ahead > 30 || Math.abs(ox * fz - oz * fx) > 6) return
      p.startled = Math.max(p.startled || 0, 1.2)
      if (p.state === 'wait') { p.state = 'walk'; p.timer = 6 + rand() * 10 }
    })
    this.vehicles.forEach((v) => {
      const ox = v.x - car.x
      const oz = v.z - car.z
      const ahead = ox * fx + oz * fz
      // they edge over towards the kerb, steering - never sliding sideways
      if (ahead > 0 && ahead < 35 && Math.abs(ox * fz - oz * fx) < 3) v.laneWant = Math.min(0.95, Math.max(v.laneWant ?? v.lane, v.lane) + 0.2)
    })
  }

  // Momentum exchange between two bodies along the contact normal (n points from b to a).
  static exchange(a, b, nx, nz, aVel, bVel) {
    const rel = (aVel[0] - bVel[0]) * nx + (aVel[1] - bVel[1]) * nz
    if (rel >= 0) return null
    const e = 0.25
    const j = (-(1 + e) * rel) / (1 / a.mass + 1 / b.mass)
    return { ja: j / a.mass, jb: j / b.mass }
  }

  resolveVehicles() {
    const list = this.vehicles
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i]
      for (let j = i + 1; j < list.length; j += 1) {
        const b = list[j]
        if (Math.abs(a.x - b.x) > 8 || Math.abs(a.z - b.z) > 8 || Math.abs(a.y - b.y) > 1.5) continue
        const ra = a.type.wid / 2
        const rb = b.type.wid / 2
        const ha = a.type.len / 2 - ra
        const hb = b.type.len / 2 - rb
        const g = segmentGap(
          a.x - a.fx * ha, a.z - a.fz * ha, a.x + a.fx * ha, a.z + a.fz * ha,
          b.x - b.fx * hb, b.z - b.fz * hb, b.x + b.fx * hb, b.z + b.fz * hb,
        )
        const overlap = ra + rb - g.d
        if (overlap <= 0) continue
        const nx = g.d > 1e-4 ? (g.ax - g.bx) / g.d : a.fz
        const nz = g.d > 1e-4 ? (g.az - g.bz) / g.d : -a.fx
        const wa = b.type.mass / (a.type.mass + b.type.mass)
        a.dx += nx * overlap * wa
        a.dz += nz * overlap * wa
        b.dx -= nx * overlap * (1 - wa)
        b.dz -= nz * overlap * (1 - wa)
        const ex = Traffic.exchange(
          { mass: a.type.mass }, { mass: b.type.mass }, nx, nz,
          [a.fx * a.speed + a.dvx, a.fz * a.speed + a.dvz], [b.fx * b.speed + b.dvx, b.fz * b.speed + b.dvz],
        )
        if (ex) {
          a.dvx += nx * ex.ja; a.dvz += nz * ex.ja
          b.dvx -= nx * ex.jb; b.dvz -= nz * ex.jb
          a.speed *= 0.7
          b.speed *= 0.7
        }
      }
    }
  }

  /* ---- pedestrians ---- */

  roadClear(p) {
    // looks both ways: nothing moving within ~28 m of the crossing point
    const close = (x, z, speed) => Math.hypot(x - p.x, z - p.z) < 28 && speed > 1.5
    if (this.vehicles.some((v) => close(v.x, v.z, v.speed))) return false
    const car = this.car
    return !(car && close(car.x, car.z, Math.abs(car.speed / 3.6)))
  }

  dodge(p, car) {
    // a car heading straight for this pedestrian: jump clear, sideways to its path
    const v = car.speed / 3.6
    if (Math.abs(v) < 3 || Math.abs(car.y - p.y) > 1.5) return
    const vx = -Math.sin(car.heading) * v
    const vz = Math.cos(car.heading) * v
    const ox = p.x - car.x
    const oz = p.z - car.z
    const t = (ox * vx + oz * vz) / (v * v)
    // they only react if they see it coming in time, and then step aside at a human pace: a
    // late car simply hits them (a collision, handled in collideCircle)
    if (t < 0.5 || t > 2.2) return
    const cx = ox - vx * t
    const cz = oz - vz * t
    const miss = Math.hypot(cx, cz)
    if (miss > 2.2) return
    const away = miss > 0.05 ? [cx / miss, cz / miss] : [vz / Math.abs(v), -vx / Math.abs(v)]
    const want = 1.6 + rand() * 0.8
    const now = p.dvx * away[0] + p.dvz * away[1]
    if (now >= want) return
    p.dvx += away[0] * (want - now) * 0.5
    p.dvz += away[1] * (want - now) * 0.5
    p.state = p.state === 'cross' ? 'cross' : 'walk'
    p.startled = 1.2
  }

  stepPed(p, dt, car) {
    if (p.state === 'confront') { this.stepConfront(p, dt, car); return }
    if (p.state === 'attend') { this.stepAttend(p, dt, car); return }
    if (p.talking) {
      // stopped for a chat: stand still and face whoever is talking to them
      p.walking = false
      p.heading = Math.atan2(-(car.x - p.x), car.z - p.z)
      p.fx = -Math.sin(p.heading)
      p.fz = Math.cos(p.heading)
      return
    }
    p.phase += dt * p.speed * 5.2
    if (p.startled) p.startled = Math.max(0, p.startled - dt)
    if (p.state === 'down' || p.state === 'getup') {
      p.dx += p.dvx * dt
      p.dz += p.dvz * dt
      p.vhop -= 9.8 * dt
      p.hop = Math.max(0, p.hop + p.vhop * dt)
      if (p.hop === 0) {
        const friction = Math.exp(-5 * dt)
        p.dvx *= friction
        p.dvz *= friction
        p.vhop = 0
      }
      p.timer -= dt
      if (p.timer <= 0) {
        if (p.state === 'down') { p.state = 'getup'; p.timer = 1 } else if (p.confront) { p.state = 'confront'; p.stage = 'return'; p.px = p.x; p.pz = p.z; p.dx = 0; p.dz = 0 } else if (p.attendant) { p.state = 'attend'; p.stage = 'back'; p.px = p.x; p.pz = p.z; p.dx = 0; p.dz = 0 } else { p.state = p.hawker ? 'stand' : 'walk'; p.timer = 20 + rand() * 30 }
      }
      if (p.road) this.placeAgent(p, 0)
      else { p.x = p.px + p.dx; p.z = p.pz + p.dz }
      return
    }

    this.dodge(p, car)
    let moving = p.state !== 'stand' // a vendor stays at the cart
    if (p.state === 'walk') {
      // a vehicle stopped across the footpath (yours too): they don't walk into it - they turn
      // round, or cross over to the other side, and go another way
      p.turnCool = Math.max(0, (p.turnCool || 0) - dt)
      if (p.turnCool <= 0 && this.carOnPath(p, car)) {
        p.blockT = (p.blockT || 0) + dt
        moving = false
        if (p.blockT > 0.5) {
          p.blockT = 0
          p.turnCool = 4
          if (rand() < 0.5 && !p.road.elevated && p.road.half < 10 && p.road.priority <= 5) {
            p.state = 'wait'
            p.timer = 0.5 + rand()
            p.waited = 0
          } else this.turnAround(p)
        }
      } else p.blockT = 0
      p.timer -= dt
      if (p.timer <= 0 && !p.road.elevated && p.road.half < 10 && p.road.priority <= 5) {
        p.state = 'wait'
        p.timer = 1 + rand() * 1.5
        p.waited = 0
      }
    } else if (p.state === 'wait') {
      moving = false
      p.timer -= dt
      p.waited += dt
      if (p.timer <= 0) {
        if (this.crossingBlocked(p)) { p.state = 'walk'; p.timer = 30 + rand() * 30 } else if (this.roadClear(p)) { p.state = 'cross'; p.cross = 0 } else if (p.waited > 9) { p.state = 'walk'; p.timer = 15 + rand() * 25 } else p.timer = 0.6
      }
    } else if (p.state === 'cross') {
      moving = false
      const width = 2 * (p.road.half + Math.max(p.road.walk, 0.6) * 0.5)
      const hurry = p.startled ? 2.6 : 1.35
      // a stopped vehicle across their way: walk along it to its nearer end, then carry on
      const block = this.vehicleInWay(p)
      if (block) {
        p.dx += block.x * p.speed * dt
        p.dz += block.z * p.speed * dt
        p.avoidT = 0.5
      } else p.cross = Math.min(1, p.cross + (hurry * dt) / width)
      if (p.cross >= 1) {
        p.side = -p.side
        p.cross = 0
        p.state = 'walk'
        p.timer = 25 + rand() * 40
      }
    }
    if (moving) this.advance(p, p.speed * (p.startled ? 1.6 : 1) * dt)

    // dodge momentum, then walk back to the footpath
    p.dx += p.dvx * dt
    p.dz += p.dvz * dt
    const friction = Math.exp(-4 * dt)
    p.dvx *= friction
    p.dvz *= friction
    const off = Math.hypot(p.dx, p.dz)
    if (p.avoidT > 0) p.avoidT -= dt
    else if (off > 0.01 && Math.hypot(p.dvx, p.dvz) < 0.5) {
      const back = Math.min(off, 1.1 * dt)
      p.dx -= (p.dx / off) * back
      p.dz -= (p.dz / off) * back
    }
    this.placeAgent(p, 1, dt * (p.speed * (p.startled ? 1.6 : 1) + 1.1))
    this.keepOutOfSolids(p, 0.25, 0.2)
    if (p.state === 'stand') {
      // the vendor faces the road, the cart between them and the traffic
      const s = segmentOf(p)
      const sg = Math.sign(this.laneLateral(p) * p.dir) || 1
      p.heading = Math.atan2(-(-s.uz * sg), s.ux * sg)
      p.fx = -Math.sin(p.heading)
      p.fz = Math.cos(p.heading)
    }
    if (p.state === 'cross') {
      // face across the road
      const s = segmentOf(p)
      const sign = p.side * p.dir
      p.heading = Math.atan2(sign * s.uz, sign * s.ux)
      p.fx = -Math.sin(p.heading)
      p.fz = Math.cos(p.heading)
    }
    p.walking = moving || p.state === 'cross'
  }

  // Is a vehicle (stopped, or barely moving) right in front of p as they walk along?
  carOnPath(p, car) {
    const s = segmentOf(p)
    const nx = p.x + s.ux * 0.75
    const nz = p.z + s.uz * 0.75
    const hit = (x, z, y, fx, fz, len, wid, speed) => {
      if (Math.abs(x - p.x) > 7 || Math.abs(z - p.z) > 7 || Math.abs((y || 0) - (p.y || 0)) > 1.5 || speed > 2.5) return false
      const h = len / 2 - wid / 2
      const [qx, qz] = closestOnSegment(nx, nz, x - fx * h, z - fz * h, x + fx * h, z + fz * h)
      return Math.hypot(nx - qx, nz - qz) < wid / 2 + 0.3
    }
    if (this.vehicles.some((v) => hit(v.x, v.z, v.y, v.fx, v.fz, v.type.len, v.type.wid, v.speed))) return true
    // your car, while you're in it (left parked, it is one of the vehicles above)
    if (!this.parked && car && car.heading !== undefined && car.speed !== undefined) {
      return hit(car.x, car.z, car.y, -Math.sin(car.heading), Math.cos(car.heading), 4.4, 1.8, Math.abs(car.speed) / 3.6)
    }
    return false
  }

  // walking the other way along the same footpath
  turnAround(p) {
    const s = segmentOf(p)
    p.dir = -p.dir
    p.d = Math.max(0, s.len - p.d)
    p.side = -p.side // (the lateral flips with the direction: the same footpath)
    p.next = null
  }

  // The direction (unit vector) to step to get round a vehicle blocking a crossing pedestrian.
  vehicleInWay(p) {
    const s = segmentOf(p)
    const sign = -p.side * p.dir
    const ax = s.uz * sign
    const az = -s.ux * sign
    const nx = p.x + ax * 0.7
    const nz = p.z + az * 0.7
    for (const v of this.vehicles) {
      if (Math.abs(v.x - p.x) > 8 || Math.abs(v.z - p.z) > 8 || Math.abs(v.y - p.y) > 1.5) continue
      const h = v.type.len / 2 - v.type.wid / 2
      const [qx, qz] = closestOnSegment(nx, nz, v.x - v.fx * h, v.z - v.fz * h, v.x + v.fx * h, v.z + v.fz * h)
      if (Math.hypot(nx - qx, nz - qz) > v.type.wid / 2 + 0.35) continue
      if (v.speed > 2.5) return { x: 0, z: 0 } // moving: wait for it to pass
      const t = (p.x - v.x) * v.fx + (p.z - v.z) * v.fz
      const dir = t >= 0 ? 1 : -1
      return { x: v.fx * dir, z: v.fz * dir }
    }
    return null
  }

  // Player vs pedestrians: a hit at speed knocks them over; a slow nudge just shoves them aside.
  playerVsPeds(car) {
    const fx = -Math.sin(car.heading)
    const fz = Math.cos(car.heading)
    const v = car.speed / 3.6
    this.peds.forEach((p) => {
      if (Math.abs(p.x - car.x) > 4 || Math.abs(p.z - car.z) > 4 || Math.abs(p.y - car.y) > 1.5) return
      for (const offset of CAR_CIRCLES) {
        const cx = car.x + fx * offset
        const cz = car.z + fz * offset
        const d = Math.hypot(p.x - cx, p.z - cz)
        if (d >= CAR_RADIUS + 0.3) continue
        const nx = d > 1e-4 ? (p.x - cx) / d : fz
        const nz = d > 1e-4 ? (p.z - cz) / d : -fx
        const push = CAR_RADIUS + 0.3 - d
        p.dx += nx * push
        p.dz += nz * push
        // the car is stopped by the body as much as the body is shoved by the car
        car.x -= nx * push * 0.35
        car.z -= nz * push * 0.35
        const closing = fx * v * nx + fz * v * nz
        if (p.state !== 'down' && Math.abs(v) > 2.2 && closing > 1) {
          p.state = 'down'
          this.events.push({ type: 'scream', female: !!p.longHair, x: p.x, z: p.z, speed: Math.abs(v) })
          p.timer = 3.5 + rand() * 1.5
          const throwSpeed = Math.min(Math.abs(v) * 0.45, 5.5) * Math.sign(v)
          p.dvx = fx * throwSpeed + nx * 1.2
          p.dvz = fz * throwSpeed + nz * 1.2
          p.vhop = Math.min(2.2, Math.abs(v) * 0.12)
          const mag = Math.hypot(p.dvx, p.dvz) || 1
          p.fallX = p.dvx / mag
          p.fallZ = p.dvz / mag
          // a person is a real obstacle: the car takes a heavy jolt
          car.speed *= 0.55
          car.shake = Math.max(car.shake || 0, 0.9)
          car.impactFlash = Math.max(car.impactFlash || 0, 0.16)
          car.heaveV = (car.heaveV || 0) + 0.5
        } else if (p.state !== 'down') {
          p.dvx += nx * Math.max(closing, 0.8)
          p.dvz += nz * Math.max(closing, 0.8)
        }
        break
      }
    })
  }

  vehiclesVsPeds() {
    this.vehicles.forEach((v) => {
      this.peds.forEach((p) => {
        if (Math.abs(p.x - v.x) > 7 || Math.abs(p.z - v.z) > 7 || Math.abs(p.y - v.y) > 1.5) return
        const h = v.type.len / 2 - v.type.wid / 2
        const [qx, qz] = closestOnSegment(p.x, p.z, v.x - v.fx * h, v.z - v.fz * h, v.x + v.fx * h, v.z + v.fz * h)
        const d = Math.hypot(p.x - qx, p.z - qz)
        const reach = v.type.wid / 2 + 0.3
        if (d >= reach) return
        const nx = d > 1e-4 ? (p.x - qx) / d : v.fz
        const nz = d > 1e-4 ? (p.z - qz) / d : -v.fx
        // eased out at walking pace rather than snapped clear
        const push = Math.min(reach - d, 0.06)
        p.dx += nx * push
        p.dz += nz * push
        v.speed *= 0.5
      })
    })
  }

  /* ---- per frame ---- */

  update(dt, car, seconds) {
    if (dt <= 0) return
    // long frames are stepped in pieces of at most 50 ms (followers, gaps, crossings stay stable)
    if (dt > 0.05) {
      const n = Math.ceil(dt / 0.05)
      for (let i = 0; i < n; i += 1) this.update(dt / n, car, seconds - dt + (dt * (i + 1)) / n)
      return
    }
    this.seconds = seconds
    this.car = car
    if (!this.held) this.manageSpawns(car, dt)
    updateTolls(this.world, this, car, dt)
    this.vehicles.forEach((v) => { if (!v.parked) this.stepVehicle(v, dt, car) })
    this.resolveVehicles()
    this.peds.forEach((p) => this.stepPed(p, dt, car))
    this.vehiclesVsPeds()
    this.playerVsPeds(car)
  }

  // While the story plays, its own traffic is the only traffic: the everyday vehicles step
  // off stage (and come back, where they were, afterwards). Nothing spawns meanwhile.
  holdForStory(on) {
    if (on && !this.held) {
      this.held = this.vehicles.filter((v) => !v.story && v !== this.parked)
      this.vehicles = this.vehicles.filter((v) => v.story || v === this.parked)
    } else if (!on && this.held) {
      this.vehicles = [...this.vehicles.filter((v) => !v.story), ...this.held]
      this.held = null
    }
  }

  // The player's car, left where they got out: a still, empty vehicle everyone goes round.
  park(car) {
    this.unpark()
    const heading = car.heading
    this.parked = {
      kind: 'car', model: 'city', parked: true, empty: true, player: true,
      type: { ...VEHICLE_TYPES.car, len: 4.55, wid: 1.75, mass: 1000 },
      color: [176, 180, 184], plate: 'white', road: null,
      x: car.x, y: car.y, z: car.z, px: car.x, pz: car.z, heading, fx: -Math.sin(heading), fz: Math.cos(heading),
      dx: 0, dz: 0, dvx: 0, dvz: 0, spin: 0, yaw: 0, speed: 0, lean: 0, steer: 0, flashT: 0, braking: false, init: true,
    }
    // on the carriageway (its body reaching into a lane), or pulled off onto the verge or a plot
    const fx = -Math.sin(heading)
    const fz = Math.cos(heading)
    this.parked.onRoad = !this.world.isOnRoad || [0, 1.6, -1.6].some((u) => this.world.isOnRoad(car.x + fx * u, car.z + fz * u, -0.35)) || (car.y || 0) > 1
    this.vehicles.push(this.parked)
  }

  unpark() {
    if (!this.parked) return
    this.vehicles = this.vehicles.filter((v) => v !== this.parked)
    this.parked = null
  }

  // The player's car body circle vs traffic. Pushes the circle out and reports the body it touched.
  collideCircle(x, z, r, y) {
    let hit = null
    let px = x
    let pz = z
    this.vehicles.forEach((v) => {
      if (Math.abs(v.x - px) > 9 || Math.abs(v.z - pz) > 9 || Math.abs(v.y - y) > 1.5) return
      const rb = v.type.wid / 2
      const h = v.type.len / 2 - rb
      const [qx, qz] = closestOnSegment(px, pz, v.x - v.fx * h, v.z - v.fz * h, v.x + v.fx * h, v.z + v.fz * h)
      const d = Math.hypot(px - qx, pz - qz)
      if (d >= r + rb) return
      const nx = d > 1e-4 ? (px - qx) / d : v.fz
      const nz = d > 1e-4 ? (pz - qz) / d : -v.fx
      // share the overlap by mass: a bike is shoved aside, a bus barely moves
      const share = v.type.mass / (v.type.mass + PLAYER_MASS)
      const overlap = r + rb - d
      px += nx * overlap * share
      pz += nz * overlap * share
      v.dx -= nx * overlap * (1 - share)
      v.dz -= nz * overlap * (1 - share)
      hit = { x: px, z: pz, nx, nz, body: v }
    })
    return hit
  }

  // Called by the car physics after a contact: momentum exchange with a traffic vehicle.
  impact(v, car, nx, nz) {
    const speed = car.speed / 3.6
    const fx = -Math.sin(car.heading)
    const fz = Math.cos(car.heading)
    const ex = Traffic.exchange(
      { mass: PLAYER_MASS }, { mass: v.type.mass }, nx, nz,
      [fx * speed, fz * speed], [v.fx * v.speed + v.dvx, v.fz * v.speed + v.dvz],
    )
    if (!ex) return 0
    car.speed += (fx * nx + fz * nz) * ex.ja * 3.6
    v.dvx -= nx * ex.jb
    v.dvz -= nz * ex.jb
    v.speed = Math.max(0, v.speed - Math.abs(v.fx * nx + v.fz * nz) * ex.jb)
    v.spin += ((v.fx * nz - v.fz * nx) * ex.jb) / Math.max(v.type.len * 0.5, 1)
    if (ex.jb > 2) v.stunned = 2.5 + Math.min(ex.jb, 6) * 0.4
    return ex.ja
  }
}
