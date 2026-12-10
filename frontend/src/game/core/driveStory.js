// The opening story of the Ellar Universe: a voiceover (a real voice, cleaned up) over shots
// filmed with the game itself - drone flights over the mapped city, the road defect map, the
// traffic, your car lurching over real potholes and speed breakers, the shops - with each line
// of the script captioned as it is spoken.
//
// The captions are the recording transcribed (Whisper) and timed word by word; nudge a start
// time here if a caption runs early or late.

import { inBigVehicle } from './driveCamera'
import { buildStoryTraffic, clearStoryTraffic, placeStoryTraffic, poseOf, storyRoad } from './storyTraffic'

export const STORY_AUDIO = '/audio/ellar-story.mp3'
export const STORY_LENGTH = 104.8

// [start, end, caption, card] - card: an extra graphic shown with that line
export const STORY_CUES = [
  [0.0, 2.2, 'Welcome to the Ellar Universe.', 'title'],
  [2.48, 8.6, 'This world is built on real Indian cities mapped by users of vehnicate.'],
  [9.08, 14.4, 'Every new stretch of road driven in real life expands this universe'],
  [14.6, 16.9, 'and you get to drive on it.'],
  [17.32, 21.2, 'The roads here are chaotic, and traffic never sleeps.'],
  [21.72, 26.9, 'Bad roads filled with potholes and speedbreakers take lives every single day.'],
  [27.1, 28.9, 'Just like in your world.'],
  [29.08, 33.4, "And we're running an experiment to see if we can change that."],
  [33.8, 37.4, 'The tool we are using for that is called Ellar.', 'ellar'],
  [38.32, 42.3, 'You see, every player who has come here before you'],
  [42.4, 46.2, 'started their journey as a driver. And so will you.'],
  [46.52, 54.6, 'Every month you earn 25,000 Gold coins for food, fuel, rent, insurance and savings.', 'salary'],
  [55.2, 59.9, "Most of the shops here accept only Gold coins. That's the currency.", 'gold'],
  [60.3, 65.8, 'But a few special ones accept 50% of your bill in Ellars.', 'special'],
  [66.1, 71.0, 'And Ellars can only be earned by being a responsible driver.', 'rules0'],
  [71.58, 75.8, 'Discover a pothole or speedbreaker, and you get 4 Ellars.', 'rules1'],
  [76.28, 80.9, 'Drive over one found by someone else, and you get 2 Ellars.', 'rules2'],
  [81.14, 87.0, 'And if someone else drives over one that you discovered, you get 1 Ellar.', 'rules3'],
  [87.68, 91.3, 'The goal of the Ellar experiment is pretty simple.'],
  [91.64, 99.4, "It is to prove that the solution to chaos is giving citizens a share of the nation's profits.", 'goal'],
  [101.12, 104.6, "I'm sure you can figure out the rest on your own. See you!"],
]

// "...mapped by users of vehnicate": the game cross-fades to the road defect map
export const STORY_MAP = [5.3, 9.0]
export const storyMapOn = (t) => t >= STORY_MAP[0] && t < STORY_MAP[1]

export function cueAt(t) {
  let index = -1
  for (let i = 0; i < STORY_CUES.length; i += 1) {
    if (t >= STORY_CUES[i][0] - 0.15) index = i
  }
  return index
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const lerp = (a, b, t) => a + (b - a) * t
const ease = (t) => t * t * (3 - 2 * t)
const headingTo = (fromX, fromZ, toX, toZ) => Math.atan2(-(toX - fromX), toZ - fromZ)

// Where the story films: picked once around the car when the story starts.
export function storyAnchors(world, car) {
  const fx = -Math.sin(car.heading)
  const fz = Math.cos(car.heading)
  // real potholes and speed breakers that vehnicate users found, on a road with room to drive
  // up to them (not right under the car)
  const pick = (kind, avoid) => {
    let found = null
    let best = Infinity
    world.grid[kind].query(car.x, car.z, 500).forEach((d) => {
      const dist = Math.hypot(d.x - car.x, d.z - car.z)
      if (dist < 25) return
      if (avoid && Math.hypot(d.x - avoid.x, d.z - avoid.z) < 20) return
      const seg = world.roadAt(d.x, d.z, 0)
      if (!seg || seg.road.elevated) return
      const score = dist - Math.min(seg.road.half, 5) * 8
      if (score >= best) return
      best = score
      found = { x: d.x, z: d.z, ux: seg.ux, uz: seg.uz, half: seg.road.half }
    })
    return found
  }
  const pothole = pick('pothole')
  const bump = pick('bump', pothole) || pothole
  const pothole2 = pick('pothole', pothole) || pothole
  // a row of shops, preferring one with a special (Ellar) shop in it
  let shops = null
  let shopScore = Infinity
  world.grid.building.query(car.x, car.z, 220).forEach((b) => {
    if (b.dead) return
    b.faces.forEach((face) => {
      const win = face.win
      if (!win?.shop || win.shop.units.length < 2) return
      const mx = win.ax + win.ux * win.len / 2
      const mz = win.az + win.uz * win.len / 2
      const score = Math.hypot(mx - car.x, mz - car.z) - (win.shop.units.some((u) => u.ellar) ? 80 : 0) - win.len
      if (score < shopScore) {
        shopScore = score
        shops = { x: mx, z: mz, ux: win.ux, uz: win.uz, nx: win.uz, nz: -win.ux, len: win.len }
      }
    })
  })
  const a = { x: car.x, z: car.z, y: car.y || 0, heading: car.heading, fx, fz, defect: pothole, pothole, bump, pothole2, shops }
  // the traffic along your road for the whole story, worked out now (see storyTraffic)
  a.road = storyRoad(world, car.x, car.z, fx, fz)
  a.traffic = buildStoryTraffic(a.road, STORY_LENGTH, [{ x: car.x, z: car.z, len: 4.8, wid: 1.9 }], (t) => {
    const out = []
    ;['hero', 'other'].forEach((actor) => {
      const st = driveState(t, a, actor)
      if (st) out.push({ x: st.x, z: st.z, len: 4.8, wid: 1.9, speed: DRIVE_SPEED, heading: st.heading })
    })
    return out
  })
  return a
}

/* ---------------------------------------------------------------- the cars in the story */

// When each scene's car reaches the defect (front wheels on it), and where.
//   [from, to, hit time, defect key, kind, actor]
const DRIVES = [
  [21.6, 24.2, 23.1, 'pothole', 'pothole', 'hero'],
  [24.2, 27.0, 25.4, 'bump', 'bump', 'hero'],
  [71.5, 76.2, 73.6, 'pothole2', 'pothole', 'hero'],
  [76.2, 81.1, 78.4, 'bump', 'bump', 'hero'],
  [81.1, 87.6, 84.0, 'pothole2', 'pothole', 'other'],
]
const DRIVE_SPEED = 6.5 // m/s, about 23 km/h
const AXLE = 1.3

// how a wheel moves over the defect at s metres past it: down into a pothole, up over a breaker
function profile(kind, s) {
  if (kind === 'bump') return Math.abs(s) < 0.7 ? 0.15 * Math.cos((s / 0.7) * Math.PI / 2) ** 2 : 0
  return Math.abs(s) < 0.55 ? -0.17 * Math.cos((s / 0.55) * Math.PI / 2) ** 2 : 0
}
// the body bouncing on its springs for a moment after each wheel hits
function springs(kind, s) {
  const k = kind === 'bump' ? 0.07 : 0.06
  const ring = (x) => (x > 0 ? Math.exp(-x * 1.4) * Math.sin(x * 5.5) * k : 0)
  return { front: ring(s), rear: ring(s - AXLE * 2) }
}

function driveState(t, a, actorName) {
  for (const [t0, t1, hit, key, kind, actor] of DRIVES) {
    if (actor !== actorName || t < t0 || t >= t1) continue
    const d = a[key]
    if (!d) return null
    const s = (t - hit) * DRIVE_SPEED // front axle's distance past the defect
    const nx = d.uz
    const nz = -d.ux
    // the near (left) wheels go through it, the way people clip the edge of a pothole
    const side = Math.min(0.7, Math.max(0, (d.half || 3) - 1.4))
    const cx = d.x + d.ux * (s - AXLE) + nx * side
    const cz = d.z + d.uz * (s - AXLE) + nz * side
    const front = profile(kind, s) + springs(kind, s).front
    const rear = profile(kind, s - AXLE * 2) + springs(kind, s).rear
    return {
      x: cx, z: cz, heading: Math.atan2(-d.ux, d.uz), y: (front + rear) / 2,
      pitch: (front - rear) / (AXLE * 2), roll: (front + rear) * 0.35 * (side > 0 ? 1 : 0),
      d, s, kind,
    }
  }
  return null
}

const makeCar = (model, color, x, z, heading) => ({
  kind: 'car', model, parked: true, story: true,
  type: { len: 4.4, wid: 1.76, mass: 1000, speed: 1, colors: [color] },
  color, plate: 'white', road: null,
  shirt: [40, 96, 170], pants: [40, 44, 60], skin: [140, 98, 70], face: null,
  x, y: 0, z, px: x, pz: z, heading, fx: -Math.sin(heading), fz: Math.cos(heading),
  dx: 0, dz: 0, dvx: 0, dvz: 0, spin: 0, yaw: 0, speed: 0, lean: 0, steer: 0, pitch: 0, roll: 0,
  flashT: 0, hornT: 0, braking: false, init: true,
})

// Places the story's cars each frame: yours (sitting where you'll start, or driving over the
// defects), and someone else's for "someone else drives over one you discovered".
// hideHero: the camera is in the driver's seat.
export function storyActors(t, a, traffic, hideHero) {
  if (!traffic) return
  if (!a.hero) {
    a.hero = makeCar('city', [176, 180, 184], a.x, a.z, a.heading)
    a.hero.player = true // yours: its plates say so
    a.other = makeCar('creta', [150, 30, 34], a.x, a.z, a.heading)
  }
  const place = (car, state, rest) => {
    const on = traffic.vehicles.includes(car)
    if (!state && !rest) { if (on) traffic.vehicles = traffic.vehicles.filter((v) => v !== car); return }
    if (!on) traffic.vehicles.push(car)
    const p = state || rest
    car.x = p.x
    car.z = p.z
    car.px = p.x
    car.pz = p.z
    car.y = (rest ? a.y : 0) + (p.y || 0)
    car.heading = p.heading
    car.fx = -Math.sin(p.heading)
    car.fz = Math.cos(p.heading)
    car.pitch = p.pitch || 0
    car.roll = p.roll || 0
    car.braking = !!state && state.s > 4
  }
  const heroDrive = driveState(t, a, 'hero')
  place(a.hero, heroDrive, hideHero || heroDrive ? null : { x: a.x, z: a.z, heading: a.heading })
  place(a.other, driveState(t, a, 'other'), null)
  placeStoryTraffic(a.traffic, t, traffic, a.y)
}

export function clearStoryActors(a, traffic) {
  if (!a || !traffic) return
  clearStoryTraffic(a.traffic, traffic)
  traffic.vehicles = traffic.vehicles.filter((v) => !v.story)
}

/* ---------------------------------------------------------------- the camera */

// The shots were framed for the 2D renderer, which simply painted over anything between the lens
// and the subject. In 3D the camera can end up inside a wall, a tree or a bus, or behind one.
// So each shot that films something is walked out from its subject (sx, sy, sz) to where it
// wants the camera; at the first solid thing the camera stops in front of it, and keeps looking
// at the shot's target (tx, tz). Pulled in, it eases back out (about 4 m/s) rather than jumping,
// and a cut (a new shot id) or a jump in time starts it fresh.
function guardShot(shot, t, a, opts, id, sx, sy, sz, tx, tz) {
  const world = opts.world
  if (!world || !shot) return shot
  const dx = shot.x - sx
  const dz = shot.z - sz
  const dy = shot.eye - sy
  const full = Math.hypot(dx, dz)
  if (full < 1) return shot
  let reach = 1
  for (let d = 0.8; d <= full + 1e-6; d += 0.3) {
    const k = d / full
    const x = sx + dx * k
    const z = sz + dz * k
    const y = sy + dy * k
    if (world.cameraBlocked(x, z, y) || inBigVehicle(opts.traffic, x, z, y)) {
      reach = Math.max(0.8, d - 0.45) / full
      break
    }
  }
  const g = a.guard || (a.guard = { id: null, k: 1, t: 0 })
  if (g.id !== id || t < g.t || t - g.t > 0.5) g.k = reach
  else g.k = reach < g.k ? reach : Math.min(reach, g.k + ((t - g.t) * 4) / full)
  g.id = id
  g.t = t
  const k = g.k
  if (k > 0.999) return shot
  const x = sx + dx * k
  const z = sz + dz * k
  // pulled in, rise a little to look over the subject rather than straight into it
  const eye = sy + dy * k + (1 - k) * 0.8
  return { ...shot, x, z, eye, heading: headingTo(x, z, tx, tz), pitch: shot.pitch - (1 - k) * 0.12 }
}

// The camera at time t: { x, z, eye, heading, pitch, cockpit }. cockpit: show the car's
// interior (the driver's own view) instead of a free camera.
// opts: { world, traffic } for the clipping guard, and finish: the pose the player's own camera
// (chase or drone) will take when the story hands over, so the last shot lands there instead of
// in the driver's seat. Without finish it ends in the cockpit, as before.
export function storyCamera(t, a, car, opts = {}) {
  const at = (x, z, eye, heading, pitch) => ({ x, z, eye, heading, pitch, cockpit: false })
  const drone = (k, radius, height, spin) => {
    const ang = a.heading + Math.PI * 0.75 + spin * k
    const x = a.x + Math.sin(ang) * radius
    const z = a.z - Math.cos(ang) * radius
    return at(x, z, height, headingTo(x, z, a.x, a.z), -clamp(Math.atan2(height, radius) * 0.9, 0.1, 0.68))
  }
  const span = (t0, t1) => clamp((t - t0) / (t1 - t0), 0, 1)
  // following a car over a defect: low, behind and to the kerb side, so the wheel drop shows
  const chase = (actor, sideways = 2.6) => {
    const s = driveState(t, a, actor)
    if (!s) return null
    const fx = -Math.sin(s.heading)
    const fz = Math.cos(s.heading)
    const back = s.s < 0 ? 7.5 : 7.5 - Math.min(2.5, s.s * 0.3)
    const x = s.x - fx * back - fz * sideways
    const z = s.z - fz * back + fx * sideways
    // the camera looks just ahead of the car, at the road where the wheels are going
    const tx = s.x + fx * 2.5
    const tz = s.z + fz * 2.5
    return guardShot(at(x, z, 1.75, headingTo(x, z, tx, tz), -0.12), t, a, opts, `chase-${actor}`, s.x, a.y + 1, s.z, tx, tz)
  }
  // from the roadside, side on, as another car drives over your pothole
  const sideOn = (actor) => {
    const s = driveState(t, a, actor)
    if (!s) return null
    const d = s.d
    // where it stands is picked once: the first spot (either side of the road, square on or
    // angled back along it) with a clear view of the defect, so it isn't filming a wall, a hedge or a parked bus
    if (!a.sideSpot || a.sideSpot.d !== d) {
      // most side-on first; on a street walled in on both sides only the angles along it are clear
      const options = []
      ;[[2, 9], [6, 8], [2, 7], [10, 7], [5, 5.5], [8, 3.5], [10, 2], [-8, 3.5]].forEach(([back, out]) => [1, -1].forEach((side) => options.push({ back, out: out * side })))
      // how far out from the defect the view stays clear (1 = all the way to the spot)
      const reach = (o) => {
        if (!opts.world) return 1
        const cx = d.x - d.ux * o.back - d.uz * o.out
        const cz = d.z - d.uz * o.back + d.ux * o.out
        const len = Math.hypot(cx - d.x, cz - d.z)
        for (let k = 1.2 / len; k <= 1; k += 0.3 / len) {
          const x = d.x + (cx - d.x) * k
          const z = d.z + (cz - d.z) * k
          const y = a.y + 0.9 + 0.6 * k
          if (opts.world.cameraBlocked(x, z, y) || inBigVehicle(opts.traffic, x, z, y)) return (k * len) / 9.2
        }
        return 1
      }
      let best = options[0]
      let bestReach = -1
      for (const o of options) {
        const r = reach(o)
        if (r >= 1 - 1e-6 || r > bestReach + 1e-6) { best = o; bestReach = r }
        if (r >= 1 - 1e-6) break
      }
      a.sideSpot = { d, ...best }
    }
    const x = d.x - d.ux * a.sideSpot.back - d.uz * a.sideSpot.out
    const z = d.z - d.uz * a.sideSpot.back + d.ux * a.sideSpot.out
    const tx = (d.x + s.x) / 2
    const tz = (d.z + s.z) / 2
    // from along the road, higher and looking down, so the car stays under the rules card
    const along = Math.abs(a.sideSpot.out) < 6
    return guardShot(at(x, z, along ? 2.5 : 1.5, headingTo(x, z, tx, tz), along ? -0.21 : -0.08), t, a, opts, 'side', d.x, a.y + 0.9, d.z, tx, tz)
  }

  // 1-2: a drone circling high over the city (the defect map fades in over 5.3-9)
  if (t < 9) return { ...drone(span(0, 9), lerp(190, 80, ease(span(0, 9))), lerp(150, 55, ease(span(0, 9))), 0.6), range: lerp(2.6, 1.6, span(0, 9)) }
  // 3-4: down to the road, gliding along it to where you will start
  if (t < 17.3) {
    const k = ease(span(9, 17.3))
    const back = lerp(-70, -14, k)
    return at(a.x + a.fx * back, a.z + a.fz * back, lerp(14, 2.6, k), a.heading, lerp(-0.42, -0.08, k))
  }
  // 5: in the thick of the traffic: up behind a car in the crowd, just over the roofs
  if (t < 21.6) {
    const lead = a.traffic && poseOf(a.traffic, t, a.traffic.lead)
    if (lead) {
      const hx = -Math.sin(lead.heading)
      const hz = Math.cos(lead.heading)
      const x = lead.x - hx * 10
      const z = lead.z - hz * 10
      // high enough to look over the roofs of the cars in between
      const tx = lead.x + hx * 6
      const tz = lead.z + hz * 6
      return guardShot(at(x, z, 4.4, headingTo(x, z, tx, tz), -0.17), t, a, opts, 'lead', lead.x, a.y + 1.5, lead.z, tx, tz)
    }
    const k = span(17.3, 21.6)
    return at(a.x + a.fx * lerp(8, 40, k), a.z + a.fz * lerp(8, 40, k), 1.6, a.heading, 0)
  }
  // 6: bad roads filled with potholes and speedbreakers - your car crashing over both
  if (t < 27.0) {
    const shot = chase('hero')
    if (shot) return shot
  }
  // 7: just like in your world - down at the pothole
  if (t < 29.0 && a.pothole) {
    const d = a.pothole
    const k = span(27.0, 29.0)
    const x = d.x - d.ux * lerp(8, 5.5, k)
    const z = d.z - d.uz * lerp(8, 5.5, k)
    return guardShot(at(x, z, 1.3, headingTo(x, z, d.x, d.z), -0.17), t, a, opts, 'pothole', d.x, a.y + 0.4, d.z, d.x, d.z)
  }
  // 8-9: a crane rising over the road as the experiment, and Ellar, are named
  if (t < 38.3) {
    const k = ease(span(29.0, 38.3))
    const x = a.x - a.fx * lerp(12, 30, k)
    const z = a.z - a.fz * lerp(12, 30, k)
    return { ...at(x, z, lerp(2, 48, k), a.heading, lerp(0, -0.55, k)), range: lerp(1, 2, k) }
  }
  // 10: every player started as a driver - circling your car, waiting at the kerb
  if (t < 44.3) {
    const k = span(38.3, 44.3)
    const ang = a.heading + Math.PI * 1.1 + k * 1.6
    const r = lerp(9, 6.5, k)
    const x = a.x + Math.sin(ang) * r
    const z = a.z - Math.cos(ang) * r
    return guardShot(at(x, z, lerp(2.6, 1.9, k), headingTo(x, z, a.x, a.z), -0.1), t, a, opts, 'circle', a.x, a.y + 1, a.z, a.x, a.z)
  }
  // 11: and so will you - swooping into the driver's seat
  if (t < 46.5) {
    if (t > 45.9) return { ...at(car.x, car.z, 1.2, car.heading, 0), cockpit: true }
    const k = ease(span(44.3, 45.9))
    const x = car.x - a.fx * lerp(8, 0.4, k) + Math.cos(car.heading) * 0.37 * k
    const z = car.z - a.fz * lerp(8, 0.4, k) + Math.sin(car.heading) * 0.37 * k
    return at(x, z, lerp(4, 1.25, k), car.heading, lerp(-0.3, 0, k))
  }
  // 12-14: the shops, from across the footpath
  if (t < 66.0 && a.shops) {
    const s = a.shops
    const k = span(46.5, 66.0)
    const along = lerp(-s.len * 0.38, s.len * 0.38, k)
    const x = s.x + s.ux * along + s.nx * 9
    const z = s.z + s.uz * along + s.nz * 9
    const tx = s.x + s.ux * along
    const tz = s.z + s.uz * along
    return guardShot(at(x, z, 1.7, headingTo(x, z, tx, tz), 0.02), t, a, opts, 'shops', tx + s.nx * 0.5, a.y + 1.7, tz + s.nz * 0.5, tx, tz)
  }
  // 15: only a responsible driver earns Ellars - low along your road, gliding forward
  if (t < 71.5) {
    const k = span(66.0, 71.5)
    const fwd = lerp(4, 30, k)
    return at(a.x + a.fx * fwd + a.fz * 1.2, a.z + a.fz * fwd - a.fx * 1.2, 1.4, a.heading, -0.04)
  }
  // 16-17: you discover a pothole (+4), then cross a breaker someone else found (+2)
  if (t < 81.1) {
    const shot = chase('hero', 2.2)
    if (shot) return shot
  }
  // 18: someone else drives over the pothole you discovered (+1)
  if (t < 87.6) {
    const shot = sideOn('other')
    if (shot) return shot
  }
  // 19-20: pulling back up over the whole city
  if (t < 101.0) {
    const k = ease(span(87.6, 101.0))
    return { ...drone(k, lerp(30, 220, k), lerp(12, 160, k), 0.8), range: lerp(1.2, 2.8, k) }
  }
  // 21: back down to your car - into the driver's seat, or (opts.finish) to where your own
  // camera, chase or drone, picks up once the story is over
  const end = opts.finish
  if (t > 103.8) return end ? { ...at(end.x, end.z, end.eye, end.heading, end.pitch), range: end.range || 1 } : { ...at(car.x, car.z, 1.2, car.heading, 0), cockpit: true }
  const k = ease(span(101.0, 103.8))
  if (end) {
    const back = 40 * (1 - k)
    const x = end.x - a.fx * back
    const z = end.z - a.fz * back
    return { ...at(x, z, lerp(26, end.eye, k), end.heading, lerp(-0.6, end.pitch, k)), range: lerp(1.8, end.range || 1, k) }
  }
  const x = car.x - a.fx * lerp(40, 0.4, k)
  const z = car.z - a.fz * lerp(40, 0.4, k)
  return { ...at(x, z, lerp(26, 1.25, k), car.heading, lerp(-0.6, 0, k)), range: lerp(1.8, 1, k) }
}

// Short dips to black between shots, so cuts read as cuts.
const CUTS = [9, 17.3, 21.6, 24.2, 27.0, 29.0, 38.3, 46.5, 66.0, 71.5, 76.2, 81.1, 87.6, 101.0]
export function storyFade(t) {
  let f = 0
  CUTS.forEach((c) => { f = Math.max(f, 1 - Math.abs(t - c) / 0.35) })
  f = Math.max(f, 1 - t / 1.2) // fade in
  return clamp(f, 0, 1)
}
