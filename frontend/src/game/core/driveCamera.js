// The driving cameras. 'chase' (the default) follows behind and above your car, 'cockpit' is the
// driver's own view (the 2D cockpit), and 'drone' hangs high behind for a wide view of the
// streets around you. Story shots don't come through here: driveStory.js scripts those.
//
// The outside cameras sit on a spring arm from the car: the heading lags a little behind the
// car's so turns show its side, the arm lengthens with speed, and dragging the view orbits it
// (look.yaw / look.pitch, which spring back as in the cockpit). Before every frame the arm is
// walked out from the car; if a building, a tree or a bus or lorry is in the way the camera stops
// in front of it (and only eases back out once the way is clear), so it never ends up inside
// something and never loses sight of the car.

import { VEHICLE_TYPES } from './HomeDrivingTraffic.js'

export const CAMERA_MODES = ['chase', 'cockpit', 'drone']
export const CAMERA_LABELS = { chase: 'Chase', cockpit: 'Cockpit', drone: 'Drone' }
const STORE = 'vehnicate.drive.camera'

export function loadCameraMode() {
  try {
    const m = window.localStorage.getItem(STORE)
    return CAMERA_MODES.includes(m) ? m : 'chase'
  } catch {
    return 'chase'
  }
}

export function saveCameraMode(mode) {
  try { window.localStorage.setItem(STORE, mode) } catch { /* private mode: not kept */ }
}

const RIGS = {
  //       back (m), up (m), extra back at speed, look ahead (m), look-at height, range
  chase: { back: 6.4, up: 2.35, speedBack: 1.6, ahead: 4, aim: 0.95, range: 1 },
  drone: { back: 17, up: 10.5, speedBack: 4, ahead: 6, aim: 0.4, range: 1.35 },
  // on foot: over your shoulder (chase), or high above you (drone)
  walk: { back: 3.3, up: 2.05, speedBack: 0.6, ahead: 2.6, aim: 1.35, range: 1 },
  walkDrone: { back: 9.5, up: 7.5, speedBack: 1.2, ahead: 3, aim: 0.8, range: 1.2 },
}
// on foot the cockpit view is your own eyes
export const WALK_LABELS = { chase: 'Behind', cockpit: 'Eyes', drone: 'Above' }

// You, as the walking camera sees you (People3D draws this like anyone on foot). Signed-in
// vehnicate users can pick their look (skin); otherwise a plain shirt and trousers.
export function selfWalkerLooks(skin) {
  return {
    walkerSelf: true, // (its height already includes any speed breaker underfoot)
    height: skin?.height || 1.7, longHair: !!skin?.longHair, saree: !!skin?.saree, dhoti: !!skin?.dhoti,
    shirt: skin?.shirt || [52, 70, 96], pants: skin?.pants || [40, 44, 60], skin: skin?.skin || [150, 106, 76], bag: false,
  }
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

// Your own car, as the outside cameras see it: drawn by the same vehicle renderers as traffic
// (2D and 3D), with you in the driver's seat and "PLAYER" on the plates.
export function makeSelfCar() {
  return {
    kind: 'car', model: 'city', self: true, player: true,
    type: { ...VEHICLE_TYPES.car, len: 4.55, wid: 1.75, mass: 1000 },
    color: [176, 180, 184], plate: 'white', road: null,
    shirt: [52, 70, 96], pants: [40, 44, 60], skin: [150, 106, 76], face: null,
    x: 0, y: 0, z: 0, px: 0, pz: 0, heading: 0, fx: 0, fz: 1,
    dx: 0, dz: 0, dvx: 0, dvz: 0, spin: 0, yaw: 0, speed: 0, lean: 0, steer: 0, pitch: 0, roll: 0,
    flashT: 0, hornT: 0, braking: false, init: true,
  }
}

export function syncSelfCar(self, car, braking) {
  self.x = car.x
  self.z = car.z
  self.px = car.x
  self.pz = car.z
  self.y = car.y + (car.heave || 0) * 0.35
  self.heading = car.heading
  self.fx = -Math.sin(car.heading)
  self.fz = Math.cos(car.heading)
  self.pitch = (car.slopePitch || 0) + (car.pitch || 0) + (car.bumpPitch || 0) + (car.potPitch || 0)
  self.roll = (car.roll || 0) + (car.potRoll || 0)
  self.steer = car.steeringAngle || 0
  self.speed = car.speed || 0
  self.braking = braking
  self.indicator = car.indicator
}

// a bus or lorry body the camera would be inside (cars are lower than the camera)
export function inBigVehicle(traffic, x, z, y) {
  if (!traffic) return false
  return traffic.vehicles.some((v) => {
    if (v.self || (v.kind !== 'bus' && v.kind !== 'truck')) return false
    if (Math.abs(v.x - x) > 8 || Math.abs(v.z - z) > 8 || y > v.y + 3.6 || y < v.y - 0.5) return false
    const dx = x - v.x
    const dz = z - v.z
    const along = dx * v.fx + dz * v.fz
    const across = dx * v.fz - dz * v.fx
    return Math.abs(along) < v.type.len / 2 + 0.4 && Math.abs(across) < v.type.wid / 2 + 0.4
  })
}

// state: kept between frames ({ heading, arm, x, z, init }). Returns where the camera is this
// frame: { x, z, eye, heading, pitch, range, arm, pulled }.
export function outsideCamera(state, mode, car, look, world, traffic, dt) {
  const rig = RIGS[mode] || RIGS.chase
  const speedMs = Math.abs(car.speed || 0) / 3.6
  // a jump (start, travel, respawn) snaps the camera; otherwise its heading eases after the car's
  const jumped = !state.init || Math.hypot(car.x - state.x, car.z - state.z) > 30
  if (jumped) {
    state.heading = car.heading
    state.arm = rig.back
    state.init = true
  } else {
    const rate = 4 + Math.min(4, speedMs * 0.25)
    state.heading += wrap(car.heading - state.heading) * (1 - Math.exp(-rate * dt))
  }
  state.x = car.x
  state.z = car.z

  const heading = state.heading + clamp(look.yaw || 0, -Math.PI, Math.PI)
  const fx = -Math.sin(heading)
  const fz = Math.cos(heading)
  const want = rig.back + rig.speedBack * clamp(speedMs / 25, 0, 1)
  // dragging up and down tilts the arm: higher and looking down, or lower and level
  const tilt = clamp(-(look.pitch || 0), -0.35, 0.6)
  const up = rig.up * (1 + tilt * 1.4)
  const base = car.y
  const pivot = 1.5

  // walk the arm out from the car until something is in the way
  let reach = want
  const step = 0.3
  for (let d = 1.2; d <= want + 1e-6; d += step) {
    const k = d / want
    const x = car.x - fx * d
    const z = car.z - fz * d
    const y = base + pivot + (up - pivot) * k
    if ((world && world.cameraBlocked(x, z, y, 0.35, false)) || inBigVehicle(traffic, x, z, y)) {
      reach = Math.max(1.2, d - 0.45)
      break
    }
  }
  // in at once, back out gently (so it doesn't pump in and out past a gap between buildings)
  state.arm = reach < state.arm ? reach : Math.min(reach, state.arm + 4 * dt)
  const arm = state.arm
  const k = arm / want
  const x = car.x - fx * arm
  const z = car.z - fz * arm
  let eye = base + pivot + (up - pivot) * k
  // pulled in close, rise and look down on the car, so its roof doesn't fill the screen (the
  // camera only moves straight up from a spot already clear of the wall)
  const close = clamp((0.75 - k) / 0.5, 0, 1)
  eye += close * 1.5
  // never below the ground where the camera is (ramps, kerbs, a deck's edge)
  if (world) eye = Math.max(eye, world.heightAt(x, z, base + 0.5) + 0.6)

  const ahead = rig.ahead * (1 - close * 0.6)
  const tx = car.x + -Math.sin(car.heading) * ahead
  const tz = car.z + Math.cos(car.heading) * ahead
  const ty = base + rig.aim
  const dist = Math.hypot(tx - x, tz - z)
  return {
    x,
    z,
    eye,
    heading: Math.atan2(-(tx - x), tz - z),
    pitch: clamp(Math.atan2(ty - eye, Math.max(dist, 0.5)), -0.68, 0.3),
    range: rig.range,
    arm,
    pulled: arm < want - 0.05,
  }
}
