import { useCallback, useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import {
  Camera, Car, Grid2x2, Lightbulb, LightbulbOff, LogIn, MapPin, Megaphone, Menu, Moon, RotateCcw, Search, Sun, Sunrise, Sunset, Volume2, VolumeX, X,
} from 'lucide-react'
import { DrivingWorld } from './HomeDrivingWorld'
import { headTurnRate, tiltSteering } from './driveTilt'
import { DriveAudio } from './driveAudio'
import { COCKPIT_LCD, drawHeld, drawInterior, drawRoomOverlay, drawScene, resetRenderCaches } from './HomeDrivingRender'
import { GroundLayer } from '../render3d/GroundLayer'
import { Garage3D } from '../render3d/Garage3D'
import WardrobePreview from './WardrobePreview'
import { heldState, holdShape, interiorSpot, makeInterior, stepGarageDrive, stepInterior } from './driveInterior'
import { doorDepth, doorNear, doorState, stepDoors, toggleDoor } from './driveDoors'
import { Traffic } from './HomeDrivingTraffic'
import { followAccount, signInWithEmail, signInWithGoogle, signOutAccount, watchAccount } from './driveAccount'
import { CREDITS, SKINS, VEHICLES, loadGarage, saveGarage, seatOf } from './driveGarage'
import { CAMERA_LABELS, CAMERA_MODES, WALK_LABELS, loadCameraMode, makeSelfCar, outsideCamera, saveCameraMode, selfWalkerLooks, syncSelfCar } from './driveCamera'
import { cellToBoundary } from 'h3-js'
import { CITY, insideCity } from './chennaiCity'

// Where every drive begins, on every device (desktop and phone alike), whatever data it has loaded
const GAME_START = { lat: 13.036318528164651, lon: 80.14732226902672 }
import { coveragePlaces, loadCoverage, nearestCoverage } from './driveCoverage'
import { gameAdapters } from '../adapters'
import { Guide, speak } from './driveTalk'
import { Economy, menuFor, PLACE_KINDS } from './driveEconomy'
import { findRoute, navigate } from './driveRoute'
import { STORY_AUDIO, STORY_LENGTH, cueAt, storyAnchors, storyCamera, storyFade, storyActors, clearStoryActors, storyMapOn } from './driveStory'
import { ActionScene, NavBanner, PaySlip, PlaceChips, PlaceList, Refuel, RotateGate, ShopPanel, SleepFade, StoryOverlay, Toasts, Wallet } from './HomeDrivingEllar'
import './HomeDrivingGame.css'
import './HomeDrivingGame.extra.css'

const PIXEL_KEY = 'vehnicate-drive-pixel'
const PIXEL_LINES = 225 // rows of game pixels in the pixel-art look
const MAX_SPEED = 125
const MAX_REVERSE_SPEED = 25
const WHEELBASE = 2.8
const MAX_LATERAL_ACCELERATION = 4.5
const MAX_STEERING_ANGLE = 0.46
// The car body is approximated by three circles along its axis (metres from the driver's seat).
const CAR_CIRCLES = [-1.2, 0, 1.2]
const CAR_RADIUS = 0.95
// [metres forward, metres to the right] of each wheel, used for pothole hits.
const WHEELS = [[1.3, 0.8], [1.3, -0.8], [-1.3, 0.8], [-1.3, -0.8]]
const PRESETS = [
  { id: 'morning', label: 'Morning', hours: 8, Icon: Sunrise },
  { id: 'afternoon', label: 'Afternoon', hours: 13, Icon: Sun },
  { id: 'evening', label: 'Evening', hours: 18.1, Icon: Sunset },
  { id: 'night', label: 'Night', hours: 21.5, Icon: Moon },
]
const NOMINATIM = 'https://nominatim.openstreetmap.org'
const NO_DATA_MESSAGE = "vehnicate hasn't been there yet. Download the app and drive through regions to bring them onto the game!"
const LEGEND_HOLD_MS = 4000 // controls stay up this long after the car first moves, then fade
const HW_LABEL = {
  motorway: 'Expressway', trunk: 'Highway', primary: 'Main road', secondary: 'Main road', tertiary: 'Road',
  residential: 'Street', living_street: 'Street', service: 'Service lane', unclassified: 'Road', road: 'Road',
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const approach = (value, target, step) => value + clamp(target - value, -step, step)
const lerp = (a, b, t) => a + (b - a) * t
const wrapAngle = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle))

const markerIcon = L.divIcon({
  className: 'drive-map-marker',
  html: '<span></span>',
  iconSize: [18, 22],
  iconAnchor: [9, 11],
})
const pinIcon = L.divIcon({
  className: 'drive-map-pin',
  html: '<span></span>',
  iconSize: [22, 22],
  iconAnchor: [11, 11],
})

const phaseOf = (hours) => {
  if (hours >= 5.5 && hours < 11) return 'morning'
  if (hours >= 11 && hours < 16.5) return 'afternoon'
  if (hours >= 16.5 && hours < 19.5) return 'evening'
  return 'night'
}
const formatClock = (hours) => {
  const total = Math.floor(hours * 60) % 1440
  const h = Math.floor(total / 60)
  const m = total % 60
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

// Heading convention: forward = (-sin h, cos h) on the (x east, z north) plane, so h = 0 faces north
// and a positive h turns the car to the left. y is the height above the ground (flyovers).
function createCar(spawn = { x: 0, z: 0, heading: 0 }) {
  return {
    x: spawn.x,
    z: spawn.z,
    y: 0,
    vy: 0,
    heading: spawn.heading,
    speed: 0, // km/h, signed: positive = moving forward, negative = moving backward
    steeringAngle: 0,
    slopePitch: 0,
    // body motion on the suspension: heave (m, up), pitch (rad, nose up), roll (rad, right side down)
    heave: 0,
    heaveV: 0,
    pitch: 0,
    pitchV: 0,
    roll: 0,
    rollV: 0,
    shake: 0, // short-lived camera jolt
    air: 0, // seconds left with the tyres light/off the ground (less grip) after a fast bump
    impactFlash: 0,
    limitHit: -10,
    bumps: 0,
    clock: 0,
    lastMapUpdate: 0,
    lastHudUpdate: 0,
  }
}

// Speed bump: each axle that rolls over it throws the body up. The jolt grows with the square of
// speed: a crawl is a gentle rock, 30 km/h is a hard thump and above ~35 km/h the car goes light.
function hitBump(car, front, speedMs, worn) {
  const kick = clamp(0.035 * speedMs + 0.011 * speedMs * speedMs, 0, 3.4) * (worn ? 0.8 : 1)
  car.heaveV += kick * 0.55
  car.pitchV += (front ? 1 : -1) * kick * 0.34
  car.shake = Math.max(car.shake, kick * 0.38)
  car.speed *= 1 - clamp(0.0035 * speedMs, 0, 0.1)
  car.heading = wrapAngle(car.heading + (Math.random() - 0.5) * 0.008 * kick)
  if (speedMs > 8) car.air = Math.max(car.air, clamp((speedMs - 8) * 0.035, 0, 0.32))
  if (kick > 1.4) car.impactFlash = Math.max(car.impactFlash, clamp(kick * 0.05, 0, 0.2))
  // taken hard (above ~33 km/h) it bangs the suspension and the underside: damage
  if (kick > 1.25) car.roughHit = Math.max(car.roughHit || 0, (kick - 1.25) * 5)
}

// Pothole: the wheel drops in and slams the far edge. One corner of the car dips (roll + pitch),
// the steering tugs towards that side and the car loses some speed - all more violent with speed.
function hitPothole(car, forward, right, speedMs, depth) {
  const k = clamp((0.04 * speedMs + 0.009 * speedMs * speedMs) * (0.5 + depth * 6), 0, 3)
  car.heaveV -= k * 0.35
  car.rollV += (right > 0 ? 1 : -1) * k * 0.3
  car.pitchV += (forward > 0 ? -1 : 1) * k * 0.2
  car.shake = Math.max(car.shake, k * 0.5)
  car.heading = wrapAngle(car.heading + (right > 0 ? -1 : 1) * 0.006 * k)
  car.speed *= 1 - clamp(0.008 + 0.0025 * speedMs, 0, 0.07)
  if (k > 1.2) car.impactFlash = Math.max(car.impactFlash, clamp(k * 0.05, 0, 0.18))
  // a deep one at speed: a bent rim, a knocked-out tie rod - damage
  if (k > 1.1) car.roughHit = Math.max(car.roughHit || 0, (k - 1.1) * 4.5)
}

// What a driver says when they get down and walk over because you have been blocking them.
// Short phrases with natural breaks, the way people actually talk on the road here.
const CONFRONT_LINES = {
  ask: [
    ['Anna, excuse me.', 'Can you move your vehicle a little?', "We've been stuck behind you for some time."],
    ['Sir, one minute.', "You're blocking the whole road, no?", 'Please, just move to the side.'],
    ['Hello, boss!', 'What happened, breakdown aa?', 'If not, please move. Everyone is waiting.'],
    ['Excuse me, sir.', 'I have to reach somewhere urgently.', 'Could you move a bit to the left, please?'],
    ['Anna, please.', "I'm getting late for work.", 'Just take your vehicle to the side.'],
  ],
  again: [
    ['Sir, please yaar.', "I'm asking you nicely.", 'Just move your vehicle.'],
    ['Anna, seriously?', 'The whole line is honking at us.', 'Move it, please!'],
    ['Boss, what is this?', "Five minutes I'm waiting.", 'Please move, no!'],
  ],
  // you, on foot, standing in the middle of the road
  askWalk: [
    ['Anna, excuse me.', 'Can you step to the side?', "You're standing right in the middle of the road."],
    ['Sir, one minute.', 'Please move to the footpath, no?', 'Vehicles can not go.'],
    ['Hello, boss!', 'Why are you standing in the road?', 'Please move aside, everyone is waiting.'],
  ],
  againWalk: [
    ['Sir, please yaar.', 'Just move to the side.', 'You will get hit standing there.'],
    ['Anna, seriously?', 'The whole line is honking.', 'Please get off the road!'],
  ],
  thanks: [['Thank you, anna!'], ['Super. Thanks, sir.'], ['Okay, thank you!'], ['Thanks, boss.']],
  giveup: [['Ayyo... what to do.', "Fine, I'll wait."], ['Okay, okay.', 'Take your time, sir.']],
}

function stepCar(car, world, keys, gearDirection, dt) {
  car.clock += dt
  const grounded = car.air <= 0

  // ---- throttle / brake. In reverse gear W accelerates *backwards* (the camera never flips).
  const taper = 1 - 0.55 * clamp(Math.abs(car.speed) / MAX_SPEED, 0, 1)
  if (keys.has('w') && grounded) {
    if (car.speed * gearDirection < -0.5) {
      car.speed = approach(car.speed, 0, 54 * dt) // still rolling the other way: brake first
    } else {
      const target = gearDirection * (gearDirection < 0 ? MAX_REVERSE_SPEED : MAX_SPEED)
      car.speed = approach(car.speed, target, 27 * taper * dt)
    }
  } else if (keys.has('s') && grounded) {
    car.speed = approach(car.speed, 0, 54 * dt)
  } else {
    car.speed = approach(car.speed, 0, 2.4 * dt)
  }

  // ---- steering (less lock at speed, almost none while the tyres are light after a bump)
  // keyboard A/D, or on phones the tilt of the handset (car.tiltSteer, -1 right .. +1 left)
  const keyInput = (keys.has('a') ? 1 : 0) - (keys.has('d') ? 1 : 0)
  const steeringInput = keyInput || car.tiltSteer || 0
  const maxSteer = MAX_STEERING_ANGLE / (1 + Math.abs(car.speed / 3.6) / 16)
  car.steeringAngle = approach(car.steeringAngle, steeringInput * maxSteer, (steeringInput ? 2.8 : 4) * dt)
  const grip = grounded ? 1 : 0.25

  // ---- integrate in small sub-steps so a fast car can never skip through a thin wall
  const startX = car.x
  const startZ = car.z
  const startHeading = car.heading
  const steps = clamp(Math.ceil((Math.abs(car.speed / 3.6) * dt) / 0.5), 1, 6)
  const h = dt / steps
  let impact = 0
  for (let step = 0; step < steps; step += 1) {
    const v = car.speed / 3.6
    const yawLimit = MAX_LATERAL_ACCELERATION / Math.max(Math.abs(v), 1)
    const yawRate = clamp((v * Math.tan(car.steeringAngle)) / WHEELBASE, -yawLimit, yawLimit) * grip
    car.heading = wrapAngle(car.heading + yawRate * h)
    const fx = -Math.sin(car.heading)
    const fz = Math.cos(car.heading)
    car.x += fx * v * h
    car.z += fz * v * h

    for (let iteration = 0; iteration < 2; iteration += 1) {
      let moved = false
      CAR_CIRCLES.forEach((offset) => {
        const cx = car.x + fx * offset
        const cz = car.z + fz * offset
        const hit = world.collideCircle(cx, cz, CAR_RADIUS, car.y)
        if (!hit) return
        moved = true
        car.x += hit.x - cx
        car.z += hit.z - cz
        if (hit.body && world.traffic) {
          // another vehicle: momentum is shared by mass (a bike flies off, a bus barely moves)
          const j = world.traffic.impact(hit.body, car, hit.nx, hit.nz)
          impact = Math.max(impact, j)
          if (j > (car.bodyHit?.j || 0)) car.bodyHit = { j, body: hit.body }
          return
        }
        const along = fx * hit.nx + fz * hit.nz
        const into = -(car.speed / 3.6) * along // > 0 when driving into the obstacle
        if (into > 0) {
          impact = Math.max(impact, into)
          car.speed *= 1 - clamp(Math.abs(along) ** 1.3 * 0.95, 0, 0.95)
        }
      })
      if (!moved) break
    }
  }
  // ---- bushes: you can push through, but they drag at the car and scrape the panels
  if (car.y < 1 && world.dragAt) {
    const drag = world.dragAt(car.x, car.z, 1.2)
    if (drag > 0.02) {
      car.speed *= 1 - clamp(drag * 2.8 * dt, 0, 0.6)
      const v = Math.abs(car.speed) / 3.6
      if (v > 0.5) {
        car.shake = Math.max(car.shake, clamp(drag * v * 0.03, 0, 0.5))
        car.heaveV += (Math.random() - 0.5) * drag * Math.min(v, 8) * 0.012
      }
      car.inBush = drag
    } else car.inBush = 0
  }
  car.lastImpact = impact
  if (impact > 2) {
    car.heaveV += clamp(impact, 0, 20) * 0.05
    car.pitchV -= clamp(impact, 0, 20) * 0.025 * Math.sign(car.speed || 1)
    car.shake = Math.max(car.shake, clamp(impact * 0.07, 0, 1.5))
    car.impactFlash = clamp(impact * 0.02, 0, 0.25)
  }

  // ---- the world is only where vehnicate users have driven: the car is held at the edge of it
  // (without coverage data it falls back to the Chennai limits)
  let allowed = true
  // (if the car is somehow already off the driven roads, it may drive out rather than be stuck)
  if (world.coverage) allowed = world.isDriven(car.x, car.z, car.y) || !world.isDriven(startX, startZ, car.y)
  else {
    const { lat, lon } = world.toLatLon(car.x, car.z)
    allowed = insideCity(lat, lon)
  }
  if (!allowed) {
    car.x = startX
    car.z = startZ
    car.speed *= -0.15
    car.limitHit = car.clock
  }

  const fx = -Math.sin(car.heading)
  const fz = Math.cos(car.heading)
  const speedMs = Math.abs(car.speed) / 3.6

  // ---- elevation: follow flyovers / ramps, fall to the ground if the deck ends, tilt with the slope
  const target = world.heightAt(car.x, car.z, car.y)
  // Rolling down a ramp the surface drops a little every frame: the tyres stay on it. Only a
  // real drop (the deck ends, or you go over the side) turns into a fall.
  const stick = 0.12 + speedMs * dt * 0.35
  if (car.vy === 0 && target < car.y && car.y - target <= stick) {
    car.y = target
  } else if (target < car.y - 0.02) {
    car.vy += 18 * dt
    car.y = Math.max(target, car.y - car.vy * dt)
    if (car.y <= target) {
      car.heaveV -= clamp(car.vy, 0, 10) * 0.12 // landing
      car.vy = 0
    }
  } else {
    car.y = target
    car.vy = 0
  }
  const ahead = world.heightAt(car.x + fx * 4, car.z + fz * 4, car.y)
  car.slopePitch += (Math.atan2(ahead - target, 4) - car.slopePitch) * Math.min(1, 6 * dt)

  // ---- speed bumps: each axle (front, then rear a moment later) crossing the bump line
  if (speedMs > 0.3 && car.y < 0.6) {
    const sfx = -Math.sin(startHeading)
    const sfz = Math.cos(startHeading)
    world.grid.bump.query(car.x, car.z, 10).forEach((bump) => {
      ;[[1.3, true], [-1.3, false]].forEach(([axle, front]) => {
        const ax0 = startX + sfx * axle
        const az0 = startZ + sfz * axle
        const ax1 = car.x + fx * axle
        const az1 = car.z + fz * axle
        const before = (ax0 - bump.x) * bump.ux + (az0 - bump.z) * bump.uz
        const after = (ax1 - bump.x) * bump.ux + (az1 - bump.z) * bump.uz
        const crossed = (before < 0 && after >= 0) || (before > 0 && after <= 0)
        const lateral = (ax1 - bump.x) * bump.rx + (az1 - bump.z) * bump.rz
        if (!crossed || Math.abs(lateral) > bump.hw + 0.5) return
        hitBump(car, front, speedMs, bump.worn)
        if (front) { car.bumps += 1; (car.defectHits ||= []).push([bump, 'bump']) }
      })
    })
  }

  // ---- the bump's shape itself: each axle rides up and over the hump (1.4 m long, ~14 cm high,
  // a little exaggerated so it reads on screen), so even at a crawl the car visibly rises nose
  // first, levels out on top, then the rear lifts and drops as the nose comes down
  const liftAt = (x, z) => {
    let lift = 0
    world.grid.bump.query(x, z, 2).forEach((bump) => {
      const u = (x - bump.x) * bump.ux + (z - bump.z) * bump.uz
      const s = (x - bump.x) * bump.rx + (z - bump.z) * bump.rz
      if (Math.abs(u) >= 0.75 || Math.abs(s) > bump.hw + 0.3) return
      const c = Math.cos((u / 0.75) * (Math.PI / 2))
      lift = Math.max(lift, (bump.worn ? 0.15 : 0.18) * c * c)
    })
    return lift
  }
  if (car.y < 0.6) {
    const front = liftAt(car.x + fx * 1.3, car.z + fz * 1.3)
    const rear = liftAt(car.x - fx * 1.3, car.z - fz * 1.3)
    car.bumpHeave = (front + rear) / 2
    car.bumpPitch = Math.atan2(front - rear, 2.6)
  } else {
    car.bumpHeave = 0
    car.bumpPitch = 0
  }

  // ---- the pothole's shape itself: each wheel that rolls into one drops in by the depth under
  // it (deepest in the middle) and climbs out again, so the car visibly dips at that corner -
  // nose first, then the tail - the same way it rides over a speed breaker
  if (car.y < 0.3) {
    const rx = fz
    const rz = -fx
    const drops = WHEELS.map(([forward, right]) => {
      const wx = car.x + fx * forward + rx * right
      const wz = car.z + fz * forward + rz * right
      let drop = 0
      world.grid.pothole.query(wx, wz, 1.5).forEach((pothole) => {
        const d = Math.hypot(pothole.x - wx, pothole.z - wz) / (pothole.r + 0.12)
        if (d < 1) drop = Math.min(drop, -pothole.depth * 1.5 * (1 - d * d))
      })
      return [forward, right, drop]
    })
    let front = 0; let rear = 0; let left = 0; let right = 0; let nf = 0; let nr = 0; let nl = 0; let nri = 0
    drops.forEach(([forward, side, drop]) => {
      if (forward > 0) { front += drop; nf += 1 } else { rear += drop; nr += 1 }
      if (side > 0) { right += drop; nri += 1 } else { left += drop; nl += 1 }
    })
    front /= nf || 1; rear /= nr || 1; left /= nl || 1; right /= nri || 1
    const target = { heave: (front + rear) / 2, pitch: Math.atan2(front - rear, 2.6), roll: Math.atan2(left - right, 1.5) }
    // the tyre follows the hole's edge quickly but not instantly
    const k = Math.min(1, dt * 22)
    car.potHeave = (car.potHeave || 0) + (target.heave - (car.potHeave || 0)) * k
    car.potPitch = (car.potPitch || 0) + (target.pitch - (car.potPitch || 0)) * k
    car.potRoll = (car.potRoll || 0) + (target.roll - (car.potRoll || 0)) * k
  } else {
    car.potHeave = 0
    car.potPitch = 0
    car.potRoll = 0
  }

  // ---- potholes: every wheel that drops into one
  if (speedMs > 0.8 && car.y < 0.3) {
    const rx = fz
    const rz = -fx
    WHEELS.forEach(([forward, right], wheel) => {
      const wx = car.x + fx * forward + rx * right
      const wz = car.z + fz * forward + rz * right
      world.grid.pothole.query(wx, wz, 1.5).forEach((pothole) => {
        if (car.clock - pothole.hits[wheel] < 0.6) return
        if (Math.hypot(pothole.x - wx, pothole.z - wz) > pothole.r + 0.15) return
        if (car.clock - Math.max(...pothole.hits) > 1.5) (car.defectHits ||= []).push([pothole, 'pothole'])
        pothole.hits[wheel] = car.clock
        hitPothole(car, forward, right, speedMs, pothole.depth)
      })
    })
  }

  // ---- suspension springs (semi-implicit Euler: stable at frame rate)
  car.heaveV += (-90 * car.heave - 6.5 * car.heaveV) * dt
  car.heave = clamp(car.heave + car.heaveV * dt, -0.22, 0.42)
  car.pitchV += (-110 * car.pitch - 7 * car.pitchV) * dt
  car.pitch = clamp(car.pitch + car.pitchV * dt, -0.14, 0.14)
  car.rollV += (-130 * car.roll - 8 * car.rollV) * dt
  car.roll = clamp(car.roll + car.rollV * dt, -0.1, 0.1)
  car.shake *= Math.exp(-5 * dt)
  car.air = Math.max(0, car.air - dt)
  car.impactFlash = Math.max(0, car.impactFlash - dt * 0.8)
}

function syncMap(world, car, map, marker, frameElement, expanded) {
  const { lat, lon } = world.toLatLon(car.x, car.z)
  marker?.setLatLng([lat, lon])
  if (!expanded) map?.panTo([lat, lon], { animate: false })
  if (frameElement) frameElement.style.transform = expanded ? '' : `rotate(${car.heading}rad)`
  const arrow = marker?.getElement()?.querySelector('span')
  if (arrow) arrow.style.transform = `rotate(${-car.heading}rad)`
}

// A jump on foot (space, or Jump on a phone): only from the ground. With Forward held it's a leap
// forward (a running one when running): over a kerb, a divider, a gap - you take off at full
// stride even from a standstill.
function jumpWalker(w, keys) {
  if (!w || w.jump > 0) return
  w.vy = 4.1
  w.jump = 0.001
  if (keys.has('w')) w.v = Math.max(w.v || 0, keys.has('shift') ? 4.4 : 2.6)
}

// On foot: W/S walk forward/back (Shift runs), A/D turn, drag to look. Walls, cars and the edge of
// vehnicate's map stop you just as they stop the car.
function stepWalker(w, world, keys, dt, clock) {
  const run = keys.has('shift')
  const fwd = (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0)
  // A/D (or the arrows), else the phone tilted like the steering wheel (w.tiltTurn)
  const turn = ((keys.has('a') ? 1 : 0) - (keys.has('d') ? 1 : 0)) || w.tiltTurn || 0
  w.heading = wrapAngle(w.heading + turn * 2.1 * dt)
  // a body has momentum: you speed up over a couple of steps and slow down the same way
  const want = fwd * (run ? 4.4 : 1.6) * (fwd < 0 ? 0.6 : 1)
  // in the air you keep the speed you jumped with (no pushing off from nothing)
  if (!(w.jump > 0)) w.v = approach(w.v || 0, want, (want ? 5 : 7) * dt)
  const speed = w.v
  const sx = w.x
  const sz = w.z
  w.x += -Math.sin(w.heading) * speed * dt
  w.z += Math.cos(w.heading) * speed * dt
  for (let i = 0; i < 2; i += 1) {
    const hit = world.collideCircle(w.x, w.z, 0.32, w.y, w.jump || 0)
    if (!hit) break
    w.x = hit.x
    w.z = hit.z
  }
  if (world.coverage && !(world.isDriven(w.x, w.z, w.y) || !world.isDriven(sx, sz, w.y))) {
    w.x = sx
    w.z = sz
    w.limitHit = clock
  }
  w.y = world.heightAt(w.x, w.z, w.y)
  // a jump (spacebar): up and back down under gravity; you keep going the way you were
  w.landed = false
  if (w.vy || w.jump) {
    w.jump = (w.jump || 0) + (w.vy || 0) * dt
    w.vy = (w.vy || 0) - 9.8 * dt
    if (w.jump <= 0) { w.landed = (w.vy || 0) < -1; w.jump = 0; w.vy = 0 }
  }
  w.walking = Math.abs(speed) > 0.05 && !(w.jump > 0.02)
  w.run = Math.abs(speed) > 2.4
  // one step every ~0.7 m walking (longer strides running): phase goes up by pi per step
  const stride = 0.68 + clamp((Math.abs(speed) - 1.6) / 2.8, 0, 1) * 0.5
  const before = Math.floor(w.phase / Math.PI)
  w.phase += (Math.abs(speed) * dt * Math.PI) / stride
  w.stepped = Math.floor(w.phase / Math.PI) !== before
}

function initialHours() {
  const now = new Date()
  return now.getHours() + now.getMinutes() / 60
}

function HomeDrivingGame() {
  const canvasRef = useRef(null)
  const canvas3dRef = useRef(null) // the WebGL ground layer, behind the 2D canvas
  const garage3dRef = useRef(null) // your garage in 3D (drawn on the WebGL canvas while you're in it)
  const ground3dRef = useRef(null)
  const carRef = useRef(createCar())
  const keysRef = useRef(new Set())
  const worldRef = useRef(null)
  const trafficRef = useRef(null)
  const gearRef = useRef('F')
  const bufferingRef = useRef(false)
  const clockRef = useRef({ hours: initialHours(), shown: -1 })
  const lookRef = useRef({ yaw: 0, pitch: 0, dragging: false, x: 0, y: 0 })
  const expandedRef = useRef(false)
  const focusSearchRef = useRef(false)
  const requestControllerRef = useRef(null)
  const travelTokenRef = useRef(0)
  const mapFrameRef = useRef(null)
  const mapRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const markerRef = useRef(null)
  const pinMarkerRef = useRef(null)
  const zoomControlRef = useRef(null)
  const searchInputRef = useRef(null)
  const wheelLayerRef = useRef(null)
  const clusterRef = useRef(null)
  const legendRef = useRef({ movedAt: 0, hidden: false })
  const locationRef = useRef({ road: '', area: '', at: 0 })
  const audioRef = useRef(null)
  const hornRef = useRef(false)
  const lastForwardTapRef = useRef(0)
  // out of the car: where you are on foot, the vehnicate guide, and who you're talking to
  const footRef = useRef({ on: false, walker: null })
  // your look on foot (a signed-in vehnicate user's chosen skin), see selfWalkerLooks
  const skinRef = useRef(null)
  // running totals of frame timing, read (and reset) by window.__drive.perf in development
  const perfRef = useRef({ frames: 0, total: 0, worst: 0, pre: 0, begin: 0, world: 0, traffic: 0, logic: 0, paint2d: 0, submit3d: 0, gaps: 0, last: 0 })
  // the driving camera: chase (default), cockpit or drone (see driveCamera.js)
  const [cameraMode, setCameraMode] = useState(loadCameraMode)
  const camRef = useRef({ mode: cameraMode, rig: {}, self: makeSelfCar(), outside: false })
  const guideRef = useRef(new Guide())
  const chatRef = useRef(null)
  // inside a shop, restaurant or your home: { room, place, walker, entry, held, passing, menu }
  const interiorRef = useRef(null)
  const promptRef = useRef({ text: '', at: 0, near: null })
  const [onFoot, setOnFoot] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [indicator, setIndicator] = useState('off') // off | left | right
  const indicatorRef = useRef({ dir: 'off', armed: false, lit: false })
  const [unmapped, setUnmapped] = useState(false) // driving a road no vehnicate user has mapped yet
  const [subtitle, setSubtitle] = useState(null)
  const [muted, setMuted] = useState(true)
  // vehnicate account (same sign-in as the dashboard) and its garage: vehicle and look on foot
  const [account, setAccount] = useState(null)
  const [garage, setGarage] = useState({ vehicle: 'standard', skin: 'casual' })
  const [accountPanel, setAccountPanel] = useState(null) // 'signin' | 'garage' | null
  const [wardrobeFocus, setWardrobeFocus] = useState(null) // the outfit pointed at in the open wardrobe
  const [accountBusy, setAccountBusy] = useState(false)
  const [accountError, setAccountError] = useState('')
  const garageRef = useRef({ vehicle: 'standard', skin: 'casual' })
  const mutedRef = useRef(true) // for voices started inside the frame loop and callbacks
  const [beam, setBeam] = useState('low') // off | low | high
  // pixel-art look (PixelFX): on unless switched off (P, or ?pixel=0); remembered
  const [pixelArt, setPixelArt] = useState(() => {
    const param = new URLSearchParams(window.location.search).get('pixel')
    if (param === '0' || param === '1') return param === '1'
    try { return window.localStorage.getItem(PIXEL_KEY) !== '0' } catch { return true }
  })
  const pixelRef = useRef(pixelArt)
  const resizeRef = useRef(null)
  useEffect(() => {
    pixelRef.current = pixelArt
    try { window.localStorage.setItem(PIXEL_KEY, pixelArt ? '1' : '0') } catch { /* private mode: fine */ }
    ground3dRef.current?.setPixel(pixelArt)
    resizeRef.current?.()
  }, [pixelArt])
  const [running, setRunning] = useState(false)
  const [gear, setGear] = useState('F')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [buffering, setBuffering] = useState(false)
  const [worldState, setWorldState] = useState({ status: 'loading', error: '' })
  useEffect(() => watchAccount(setAccount), [])
  useEffect(() => {
    const g = account ? loadGarage(account.uid) : { vehicle: 'standard', skin: 'casual' }
    setGarage(g)
  }, [account])
  useEffect(() => {
    garageRef.current = garage
    skinRef.current = SKINS.find((s) => s.id === garage.skin) || null
    camRef.current.selfWalker = null // rebuilt with the new look
  }, [garage])

  // the speedometer is written straight into its element (a React render of the whole game
  // eight times a second cost more than everything else in the frame)
  const speedRef = useRef(null)
  const speedShownRef = useRef(-1)
  const setHud = ({ speed }) => {
    if (speed === speedShownRef.current || !speedRef.current) return
    speedShownRef.current = speed
    speedRef.current.firstChild.nodeValue = String(speed)
    speedRef.current.parentElement?.setAttribute('aria-label', `Speed ${speed} kilometres per hour`)
  }
  const [legendHidden, setLegendHidden] = useState(false)
  // on-screen pedals only for touch screens; keyboards drive with W/A/S/D
  const [isTouch] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(hover: none) and (pointer: coarse)').matches)
  const [location, setLocation] = useState({ road: '', area: '' })
  const [limitWarning, setLimitWarning] = useState(false)
  const [clockUi, setClockUi] = useState({ hours: clockRef.current.hours })
  const [mapExpanded, setMapExpanded] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false) // phones: the things you rarely touch
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState({ status: 'idle', results: [], error: '' })
  const [pin, setPin] = useState(null)
  const [travel, setTravel] = useState({ status: 'idle', place: '', error: '' })
  const coverageRef = useRef(null)
  const [places, setPlaces] = useState([])
  const [coverageReady, setCoverageReady] = useState(0)
  // the Ellar Universe: economy, opening story, shops, home
  const econRef = useRef(null)
  const econUiRef = useRef({ walletAt: 0, npcAt: 0, uid: 0, action: null })
  const storyRef = useRef({ active: false, t: 0, cue: -1, anchors: null, audio: null })
  const storyFadeRef = useRef(1)
  const [storyOn, setStoryOn] = useState(false)
  const [storyMap, setStoryMap] = useState(false)
  const [storyCue, setStoryCue] = useState(-1)
  const [storyFadeUi, setStoryFadeUi] = useState(1)
  const [wallet, setWallet] = useState(null)
  const [toasts, setToasts] = useState([])
  const [slip, setSlip] = useState(null)
  const [shopPanel, setShopPanel] = useState(null)
  const [inside, setInside] = useState(null)
  const [refuel, setRefuel] = useState(null) // null | { result }
  const [sleeping, setSleeping] = useState(false)
  const [scene, setScene] = useState(null) // the animation for what you just did (eat, fuel, sleep, service)
  const sceneRef = useRef(null)
  const [nav, setNav] = useState(null) // turn-by-turn directions banner
  const routeRef = useRef(null) // { route, dest: {x, z, lat, lon, name}, hint, rerouteAt, shown }
  const routeLayerRef = useRef(null)
  const [placeKind, setPlaceKind] = useState(null)
  const placeKindRef = useRef(null)
  const [placeList, setPlaceList] = useState(null)
  const placesLayerRef = useRef(null)
  const defectLayerRef = useRef(null)
  const attendantRef = useRef(null)
  const [portrait, setPortrait] = useState(false)
  const homeMarkerRef = useRef(null)
  const garageMarkerRef = useRef(null)
  const portraitRef = useRef(false)
  const panelRef = useRef(false)
  panelRef.current = Boolean(shopPanel || refuel || slip || sleeping)

  const pushToast = (toast) => {
    econUiRef.current.uid += 1
    const id = econUiRef.current.uid
    setToasts((list) => [...list.slice(-3), { id, ...toast }])
    window.setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), toast.kind === 'ellars' ? 3600 : 5200)
  }
  const walletSnapshot = (econ) => ({
    gold: econ.state.gold, ellars: econ.state.ellars, fuel: econ.state.fuel, hunger: econ.state.hunger,
    energy: econ.state.energy, carHealth: econ.state.carHealth, dayOfMonth: econ.dayOfMonth, month: econ.month,
  })
  if (!econRef.current && typeof window !== 'undefined') {
    econRef.current = new Economy((event) => {
      if (event.type === 'ellars') { pushToast({ kind: 'ellars', amount: event.amount, text: event.text }); audioRef.current?.chime?.() }
      else if (event.type === 'warn') pushToast({ kind: 'warn', text: event.text })
      else if (event.type === 'payday') setSlip(event)
      else if (event.type === 'day') pushToast({ kind: 'info', text: `Day ${econRef.current.dayOfMonth} of month ${econRef.current.month + 1}` })
    })
  }

  // phones play in landscape only
  useEffect(() => {
    if (!isTouch || typeof window === 'undefined') return undefined
    const query = window.matchMedia('(orientation: portrait)')
    const apply = () => { portraitRef.current = query.matches; setPortrait(query.matches) }
    apply()
    query.addEventListener?.('change', apply)
    return () => query.removeEventListener?.('change', apply)
  }, [isTouch])

  /* ---------------------------------------------------------------- world loading (always Chennai) */

  useEffect(() => {
    const controller = new AbortController()
    requestControllerRef.current = controller
    worldRef.current = null
    trafficRef.current = null
    carRef.current = createCar()
    setWorldState({ status: 'loading', error: '' })

    const loadWorld = async () => {
      try {
        // where vehnicate has data; if it can't be read the whole of Chennai is open instead
        let coverage = null
        try { coverage = await loadCoverage() } catch { coverage = null }
        if (controller.signal.aborted) return
        coverageRef.current = coverage
        const origin = CITY.origin
        // everyone starts at the same spot, on every device, and nowhere else
        const starts = [GAME_START]
        if (coverage?.points.length) {
          const showPlaces = (list) => { if (!controller.signal.aborted) setPlaces(list) }
          coveragePlaces(coverage, showPlaces).then(showPlaces).catch(() => {})
          setCoverageReady((n) => n + 1)
        }
        const world = new DrivingWorld(controller.signal, origin, coverage)
        let lastError = null
        for (const spawn of starts) {
          try {
            await world.loadInitial(spawn)
            lastError = null
            break
          } catch (error) {
            if (controller.signal.aborted) return
            lastError = error
          }
        }
        if (lastError) throw lastError
        if (controller.signal.aborted) return
        const traffic = new Traffic(world)
        world.traffic = traffic
        worldRef.current = world
        trafficRef.current = traffic
        carRef.current = createCar(world.spawn)
        if (import.meta.env.DEV) window.__drive = { world, traffic, carRef, keysRef, clockRef, storyRef, econRef, footRef, guideRef, econUiRef, ground3dRef, camRef, perfRef, audioRef, gearRef, garageRef, interiorRef, garage3dRef }
        gearRef.current = 'F'
        setGear('F')
        setWorldState({ status: 'ready', error: '' })
      } catch (error) {
        if (controller.signal.aborted) return
        worldRef.current = null
        setWorldState({
          status: 'error',
          error: error instanceof Error ? error.message : 'Chennai map data could not be loaded.',
        })
      }
    }
    loadWorld()
    return () => controller.abort()
  }, [loadAttempt])

  /* ---------------------------------------------------------------- map (one Leaflet instance, small <-> expanded) */

  useEffect(() => {
    if (!mapRef.current) return undefined
    const start = GAME_START
    const map = L.map(mapRef.current, {
      center: [start.lat, start.lon],
      zoom: 16,
      minZoom: 5,
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      touchZoom: false,
      keyboard: false,
      tap: false,
    })
    const tileOptions = { subdomains: 'abcd', maxZoom: 20, updateWhenZooming: false }
    L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=cb1_2gzd_1_d14af46dbfbc5d8f214caf08',
      {
        ...tileOptions,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; CARTO',
      },
    ).addTo(map)
    map.createPane('labelsPane')
    map.getPane('labelsPane').style.zIndex = '250'
    L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png?key=cb1_2gzd_1_d14af46dbfbc5d8f214caf08',
      { ...tileOptions, pane: 'labelsPane' },
    ).addTo(map)
    const marker = L.marker([start.lat, start.lon], { icon: markerIcon }).addTo(map)
    map.on('click', (event) => {
      if (expandedRef.current) setPin({ lat: event.latlng.lat, lon: event.latlng.lng })
    })
    mapInstanceRef.current = map
    markerRef.current = marker
    return () => {
      map.remove()
      mapInstanceRef.current = null
      markerRef.current = null
      pinMarkerRef.current = null
      zoomControlRef.current = null
    }
  }, [])

  // Where vehnicate has data (faint green) and its road defects, drawn exactly like the road
  // defect map: its hexagon style, and a 4 m circle per defect coloured by intensity.
  useEffect(() => {
    const map = mapInstanceRef.current
    const coverage = coverageRef.current
    if (!map || !coverage) return undefined
    const renderer = L.canvas({ padding: 0.3 })
    // every hexagon you can drive in (the same cells the world is built from, growing as the
    // GPS coverage of each newly loaded area comes in), under the defects and dots
    const drivable = L.layerGroup().addTo(map)
    const drawn = new Set()
    const drawCells = () => {
      coverage.cells.forEach((cell) => {
        if (drawn.has(cell)) return
        drawn.add(cell)
        try {
          L.polygon(cellToBoundary(cell), {
            renderer, color: '#2f9e5b', fillColor: '#4ade80', fillOpacity: 0.12, weight: 1, opacity: 0.55, interactive: false,
          }).addTo(drivable)
        } catch { /* not an h3 cell */ }
      })
    }
    drawCells()
    const cellTimer = window.setInterval(() => { if (coverage.cells.size !== drawn.size) drawCells() }, 3000)
    const layer = L.layerGroup().addTo(map)
    const seen = new Set()
    coverage.points.forEach(([lat, lon]) => {
      const key = `${lat.toFixed(4)},${lon.toFixed(4)}`
      if (seen.has(key)) return
      seen.add(key)
      L.circleMarker([lat, lon], {
        renderer, radius: 2, stroke: false, fillColor: '#7ee081', fillOpacity: 0.3, interactive: false,
      }).addTo(layer)
    })
    // the defects in a layer of their own, so the place lists can hide them (less confusing)
    const defects = L.layerGroup()
    defectLayerRef.current = defects
    if (!placeKindRef.current) defects.addTo(map)
    const hexes = new Set()
    coverage.defects.forEach((d) => {
      try {
        if (hexes.has(d.hex)) throw new Error('drawn')
        hexes.add(d.hex)
        L.polygon(cellToBoundary(d.hex), {
          renderer, color: '#4a71b0', fillColor: '#3b82f6', fillOpacity: 0.15, weight: 1.5, opacity: 0.5, interactive: false,
        }).addTo(defects)
      } catch { /* not an h3 cell */ }
      const color = gameAdapters().getEventColor(Number(d.parameter) || 0)
      L.circle([d.lat, d.lon], {
        renderer, radius: 4, color, fillColor: color, fillOpacity: 0.9, weight: 1.5, interactive: false,
      }).addTo(defects)
    })
    return () => { window.clearInterval(cellTimer); drivable.remove(); layer.remove(); defects.remove(); defectLayerRef.current = null }
  }, [coverageReady])

  // showing restaurants, fuel, garages...: just the places, no road defects
  useEffect(() => {
    placeKindRef.current = placeKind
    const map = mapInstanceRef.current
    const defects = defectLayerRef.current
    if (!map || !defects) return
    if (placeKind) defects.remove()
    else if (!map.hasLayer(defects)) defects.addTo(map)
  }, [placeKind])

  // Centre the map on the car once the world is ready.
  useEffect(() => {
    const map = mapInstanceRef.current
    const world = worldRef.current
    if (!map || !world || worldState.status !== 'ready') return
    const car = carRef.current
    const { lat, lon } = world.toLatLon(car.x, car.z)
    map.setView([lat, lon], expandedRef.current ? 13 : 16, { animate: false })
    syncMap(world, car, map, markerRef.current, mapFrameRef.current, expandedRef.current)
  }, [worldState.status])

  useEffect(() => {
    expandedRef.current = mapExpanded
    const map = mapInstanceRef.current
    if (!map) return undefined
    const toggle = mapExpanded ? 'enable' : 'disable'
    map.dragging[toggle]()
    map.scrollWheelZoom[toggle]()
    map.doubleClickZoom[toggle]()
    map.touchZoom[toggle]()
    map.boxZoom[toggle]()
    if (mapExpanded) {
      keysRef.current.clear()
      zoomControlRef.current = L.control.zoom({ position: 'bottomright' }).addTo(map)
      if (focusSearchRef.current) {
        focusSearchRef.current = false
        window.setTimeout(() => searchInputRef.current?.focus(), 120)
      }
    } else {
      zoomControlRef.current?.remove()
      zoomControlRef.current = null
      setPin(null)
    }
    const resync = () => {
      map.invalidateSize()
      const world = worldRef.current
      if (world) {
        const car = carRef.current
        const { lat, lon } = world.toLatLon(car.x, car.z)
        map.setView([lat, lon], mapExpanded ? 14 : 16, { animate: false })
        syncMap(world, car, map, markerRef.current, mapFrameRef.current, mapExpanded)
      }
    }
    const timers = [60, 320].map((ms) => window.setTimeout(resync, ms))
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [mapExpanded])

  // "...mapped by users of vehnicate": the map fills the screen and flies in over the defects
  useEffect(() => {
    const map = mapInstanceRef.current
    const world = worldRef.current
    if (!map || !world) return undefined
    const car = carRef.current
    const { lat, lon } = world.toLatLon(car.x, car.z)
    const timer = window.setTimeout(() => {
      map.invalidateSize()
      if (storyMap) {
        map.setView([lat, lon], 12, { animate: false })
        map.flyTo([lat, lon], 15, { duration: 3.4, easeLinearity: 0.2 })
      } else {
        map.setView([lat, lon], expandedRef.current ? 14 : 16, { animate: false })
        syncMap(world, car, map, markerRef.current, mapFrameRef.current, expandedRef.current)
      }
    }, 40)
    return () => window.clearTimeout(timer)
  }, [storyMap])

  useEffect(() => {
    const map = mapInstanceRef.current
    if (!map) return
    if (!pin) {
      pinMarkerRef.current?.remove()
      pinMarkerRef.current = null
      return
    }
    if (pinMarkerRef.current) pinMarkerRef.current.setLatLng([pin.lat, pin.lon])
    else pinMarkerRef.current = L.marker([pin.lat, pin.lon], { icon: pinIcon, interactive: false }).addTo(map)
  }, [pin])

  const expandMap = (focusSearch = false) => {
    if (expandedRef.current) return
    focusSearchRef.current = focusSearch
    setMapExpanded(true)
  }

  const collapseMap = () => setMapExpanded(false)

  /* ---------------------------------------------------------------- directions */

  const drawRoute = (route) => {
    const map = mapInstanceRef.current
    const world = worldRef.current
    if (!map || !world) return
    routeLayerRef.current?.remove()
    const line = route.pts.map((p) => { const ll = world.toLatLon(p.x, p.z); return [ll.lat, ll.lon] })
    routeLayerRef.current = L.layerGroup([
      L.polyline(line, { color: '#0b4f35', weight: 9, opacity: 0.55, interactive: false }),
      L.polyline(line, { color: '#22c483', weight: 5, opacity: 0.95, interactive: false }),
    ]).addTo(map)
  }

  const stopDirections = () => {
    routeRef.current = null
    routeLayerRef.current?.remove()
    routeLayerRef.current = null
    setNav(null)
  }

  // Directions to your garage (the Garage button): the same turn-by-turn route as a map pin.
  const directionsToGarage = () => {
    const world = worldRef.current
    const g = world?.garageItem
    if (!g) { pushToast({ kind: 'warn', text: 'Your garage shows up once your home has been found - drive a little first.' }); return }
    const player = footRef.current.on ? footRef.current.walker : carRef.current
    const to = { x: g.x + g.nx * 5, z: g.z + g.nz * 5 }
    const route = findRoute(world, player.x, player.z, to.x, to.z)
    if (!route) { pushToast({ kind: 'warn', text: 'No road through the open hexagons reaches your garage from here.' }); return }
    const ll = world.toLatLon(to.x, to.z)
    routeRef.current = { route, dest: { ...to, lat: ll.lat, lon: ll.lon, name: 'Your garage' }, hint: 0, rerouteAt: performance.now(), shown: '' }
    drawRoute(route)
    pushToast({ kind: 'info', text: 'Directions to your garage are on: follow the green line. Walk in and press Q by a vehicle to drive it.' })
  }

  // "Start directions" to the pin: the shortest drive along the game's roads from where you are.
  const startDirections = () => {
    const world = worldRef.current
    if (!world || !pin) return
    const player = footRef.current.on ? footRef.current.walker : carRef.current
    const dest = { ...world.toWorld({ lat: pin.lat, lon: pin.lon }), lat: pin.lat, lon: pin.lon, name: pin.name || '' }
    const route = findRoute(world, player.x, player.z, dest.x, dest.z)
    if (!route) {
      const open = !world.coverage || world.isDriven(dest.x, dest.z, 0)
      setTravel({
        status: 'error',
        error: open
          ? 'No road through the open hexagons reaches that spot from here (routes never cross the glass). Try somewhere closer, or use "Drive from here" to go straight there.'
          : 'That spot is outside the open hexagons: nobody has driven there with the vehnicate app yet, so no route can reach it.',
      })
      return
    }
    routeRef.current = { route, dest, hint: 0, rerouteAt: performance.now(), shown: '' }
    drawRoute(route)
    setPlaceKind(null)
    setPin(null)
    setMapExpanded(false)
    if (!running) startDrive()
  }

  // Places near you on the map: gold dots take only Gold, pinkish-purple ones take Ellars too.
  // search suggestions close when you tap anywhere other than the search bar or the list
  useEffect(() => {
    if (search.status !== 'done' && search.status !== 'empty') return undefined
    const close = (event) => {
      if (event.target.closest?.('.drive-map-search, .drive-map-results')) return
      setSearch({ status: 'idle', results: [], error: '' })
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [search.status])

  useEffect(() => {
    const map = mapInstanceRef.current
    const world = worldRef.current
    placesLayerRef.current?.remove()
    placesLayerRef.current = null
    if (!map || !world || !placeKind || !mapExpanded) { setPlaceList(null); return }
    const kind = PLACE_KINDS.find((k) => k.id === placeKind)
    const names = new Set(kind?.names || [])
    const player = footRef.current.on ? footRef.current.walker : carRef.current
    const list = world.placesAround(player.x, player.z, 1300).filter((p) => names.has(p.name))
    const layer = L.layerGroup().addTo(map)
    list.forEach((p) => {
      const ll = world.toLatLon(p.x, p.z)
      p.lat = ll.lat
      p.lon = ll.lon
      L.circleMarker([ll.lat, ll.lon], {
        radius: 7, weight: 2, color: '#ffffff', fillColor: p.ellar ? '#c548d8' : '#f2b632', fillOpacity: 1,
      }).bindTooltip(`${p.name}${p.ellar ? ' · takes Ellars' : ' · Gold only'}`, { direction: 'top', offset: [0, -6] })
        .on('click', (event) => { L.DomEvent.stopPropagation(event); setPin({ lat: ll.lat, lon: ll.lon, name: p.name }) })
        .addTo(layer)
    })
    placesLayerRef.current = layer
    setPlaceList(list)
    if (list.length) {
      const bounds = L.latLngBounds(list.slice(0, 8).map((p) => [p.lat, p.lon]))
      const me = world.toLatLon(player.x, player.z)
      map.fitBounds(bounds.extend([me.lat, me.lon]), { padding: [40, 40], maxZoom: 17 })
    }
  }, [placeKind, mapExpanded])

  /* ---------------------------------------------------------------- search + fast travel (inside Chennai only) */

  const travelTo = async ({ lat, lon, name }) => {
    const world = worldRef.current
    if (!world) return
    const coverage = coverageRef.current
    let goal = { lat, lon }
    if (coverage) {
      const near = nearestCoverage(coverage, lat, lon)
      if (!near || near.km > 1.5) {
        setTravel({ status: 'error', place: name, error: NO_DATA_MESSAGE })
        return
      }
      goal = { lat: near.lat, lon: near.lon }
    } else if (!insideCity(lat, lon)) {
      setTravel({ status: 'error', place: name, error: `${name || 'That spot'} is outside the Chennai city limits.` })
      return
    }
    const token = travelTokenRef.current + 1
    travelTokenRef.current = token
    setTravel({ status: 'loading', place: name, error: '' })
    try {
      let target = world.toWorld(goal)
      let active = world
      if (Math.hypot(target.x, target.z) > 60000) {
        // another city: a fresh world centred there (keeps coordinates small and precise)
        active = new DrivingWorld(requestControllerRef.current?.signal, goal, coverage)
        target = { x: 0, z: 0 }
      }
      const spawn = await active.prepareArea(target.x, target.z)
      if (travelTokenRef.current !== token) return
      if (active !== world) {
        const traffic = new Traffic(active)
        active.traffic = traffic
        worldRef.current = active
        trafficRef.current = traffic
        if (import.meta.env.DEV) window.__drive = { world: active, traffic, carRef, keysRef, clockRef, storyRef, econRef, footRef, guideRef, econUiRef, ground3dRef, camRef, perfRef, audioRef, gearRef, garageRef, interiorRef, garage3dRef }
      }
      if (footRef.current.on) leaveFoot()
      guideRef.current.finish()
      carRef.current = createCar(spawn)
      keysRef.current.clear()
      bufferingRef.current = false
      setBuffering(false)
      setHud({ speed: 0 })
      setPin(null)
      setTravel({ status: 'idle', place: '', error: '' })
      setMapExpanded(false)
      syncMap(active, carRef.current, mapInstanceRef.current, markerRef.current, mapFrameRef.current, false)
    } catch (error) {
      if (travelTokenRef.current !== token) return
      setTravel({
        status: 'error',
        place: name,
        error: error instanceof Error ? error.message : 'Could not load that part of Chennai.',
      })
    }
  }
  // development: tests jump the car to a place (window.__drive.travelTo({ lat, lon }))
  if (import.meta.env.DEV && typeof window !== 'undefined' && window.__drive) window.__drive.travelTo = travelTo


  const runSearch = async (event) => {
    event.preventDefault()
    const text = query.trim()
    if (text.length < 2) return
    setSearch({ status: 'loading', results: [], error: '' })
    try {
      const response = await fetch(
        `${NOMINATIM}/search?format=jsonv2&limit=8&countrycodes=in&q=${encodeURIComponent(text)}`,
        { headers: { Accept: 'application/json' } },
      )
      if (!response.ok) throw new Error('Search failed')
      const data = await response.json()
      const results = data.map((item) => ({
        id: item.place_id,
        name: item.display_name,
        short: item.name || String(item.display_name).split(',')[0],
        lat: Number(item.lat),
        lon: Number(item.lon),
      })).filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lon))
      setSearch({ status: results.length ? 'done' : 'empty', results, error: '' })
    } catch {
      setSearch({ status: 'error', results: [], error: 'Search is unavailable right now. Please try again.' })
    }
  }

  const travelToPin = () => {
    if (pin) travelTo({ lat: pin.lat, lon: pin.lon, name: 'Pinned spot' })
  }

  /* ---------------------------------------------------------------- input */

  useEffect(() => {
    const isTyping = (event) => event.target instanceof HTMLElement && Boolean(event.target.closest('input, textarea'))
    const handleKeyDown = (event) => {
      if (isTyping(event)) return
      if (event.key === 'Escape' && expandedRef.current) {
        setMapExpanded(false)
        return
      }
      const key = event.key.toLowerCase()
      if (key === 'f' || key === 'r') {
        if (running) event.preventDefault()
        if (!event.repeat) {
          const nextGear = key.toUpperCase()
          gearRef.current = nextGear
          setGear(nextGear)
        }
        return
      }
      if (key === 'h') {
        if (running) event.preventDefault()
        if (!event.repeat) setHorn(true)
        return
      }
      if (key === 'l') {
        if (running) event.preventDefault()
        if (!event.repeat) cycleBeam()
        return
      }
      if (key === 'e') {
        if (running) event.preventDefault()
        if (!event.repeat) toggleFoot()
        return
      }
      if (key === 'arrowleft' || key === 'arrowright') {
        if (running) event.preventDefault()
        if (!event.repeat) toggleIndicator(key === 'arrowleft' ? 'left' : 'right')
        return
      }
      if (key === 'c') {
        if (running) event.preventDefault()
        if (!event.repeat) cycleCamera()
        return
      }
      if (key === ' ' && footRef.current.on && footRef.current.walker && !interiorRef.current) {
        // jump: only from the ground
        event.preventDefault()
        if (!event.repeat) jumpWalker(footRef.current.walker, keysRef.current)
        return
      }
      if (key === 't') {
        if (running) event.preventDefault()
        if (!event.repeat) talkToNearest()
        return
      }
      if (key === 'p') {
        if (!event.repeat) setPixelArt((on) => !on)
        return
      }
      if (key === 'q') {
        if (running) event.preventDefault()
        if (!event.repeat) doAction()
        return
      }
      if (key === 'o') {
        if (!event.repeat && running) toggleNearDoor()
        return
      }
      if (key === 'escape') { setShopPanel(null); setRefuel(null) }
      if (key === 'shift') { keysRef.current.add('shift'); return }
      if (!['w', 'a', 's', 'd'].includes(key)) return
      if (running) event.preventDefault()
      keysRef.current.add(key)
    }
    const handleKeyUp = (event) => {
      const key = event.key.toLowerCase()
      if (!event.shiftKey) keysRef.current.delete('shift')
      if (key === 'h') setHorn(false)
      keysRef.current.delete(key)
    }
    const clearKeys = () => { keysRef.current.clear(); setHorn(false) }
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', clearKeys)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', clearKeys)
    }
  }, [running]) // eslint-disable-line react-hooks/exhaustive-deps

  // Click/touch and drag on the view to look around; the view eases back to centre on release.
  const onLookDown = (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const look = lookRef.current
    look.dragging = true
    look.x = event.clientX
    look.y = event.clientY
    event.currentTarget.style.cursor = 'grabbing'
  }
  const onLookMove = (event) => {
    const look = lookRef.current
    if (!look.dragging) return
    const walker = footRef.current.on ? footRef.current.walker : null
    if (walker) walker.heading = wrapAngle(walker.heading + (event.clientX - look.x) * 0.005)
    else look.yaw = wrapAngle(look.yaw + (event.clientX - look.x) * 0.005)
    look.pitch = clamp(look.pitch + (event.clientY - look.y) * 0.004, -0.5, 0.5)
    look.x = event.clientX
    look.y = event.clientY
  }
  const onLookUp = (event) => {
    lookRef.current.dragging = false
    event.currentTarget.style.cursor = ''
  }

  /* ---------------------------------------------------------------- 3D ground layer */

  // One WebGL context for the life of the game (?renderer=2d keeps the old all-2D picture).
  useEffect(() => {
    const canvas = canvas3dRef.current
    const forced2d = new URLSearchParams(window.location.search).get('renderer') === '2d'
    if (!canvas || forced2d) return undefined
    const layer = GroundLayer.create(canvas)
    ground3dRef.current = layer
    layer?.setPixel(pixelRef.current)
    resizeRef.current?.()
    return () => {
      ground3dRef.current = null
      garage3dRef.current?.dispose()
      garage3dRef.current = null
      layer?.dispose()
      // Leaving /game: give the GPU memory back now, not whenever the canvas is collected
      // (browsers also cap how many live WebGL contexts a page holds, so going in and out of the
      // game must not stack them up). Only once the canvas has really left the page: React's
      // development double mount runs this cleanup and then reuses the same canvas.
      const gl = layer?.renderer.getContext()
      window.setTimeout(() => { if (gl && !canvas.isConnected) gl.getExtension('WEBGL_lose_context')?.loseContext() }, 0)
    }
  }, [])

  /* ---------------------------------------------------------------- frame loop */

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return undefined
    // Chrome can drop the canvas (a graphics-process crash under load): redraw every cached
    // texture once it's back, or the road and ground come out blank
    const onRestored = () => resetRenderCaches()
    canvas.addEventListener('contextrestored', onRestored)
    canvas.addEventListener('contextlost', onRestored)

    let width = 0
    let height = 0
    let frameId = 0
    let previousTime = 0
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      // sharper than 1.5 costs a lot of fill for little gain. The canvases stay full size in the
      // pixel-art look too (so text is sharp); the world itself is drawn about PIXEL_LINES rows
      // tall and blown up into crisp blocks (PixelFX)
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5)
      const layer3 = ground3dRef.current
      if (layer3) layer3.pixelScale = rect.height > 0 ? Math.min(1, PIXEL_LINES / (rect.height * ratio)) : 1
      width = rect.width
      height = rect.height
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ground3dRef.current?.resize(width, height, ratio)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resizeRef.current = resize
    resize()

    const frame = (now) => {
      const perf = perfRef.current
      const tStart = performance.now()
      // real time down to 10 fps (a longer gap - a hidden tab, a hitch - is skipped, not caught
      // up). Capping lower put the whole game in slow motion on slower machines: at 13 fps a
      // 0.05 s cap meant 120 km/h on the dial covered ground like 78 km/h.
      const dt = previousTime ? Math.min((now - previousTime) / 1000, 0.1) : 0
      previousTime = now
      const car = carRef.current
      const world = worldRef.current
      const traffic = trafficRef.current
      const clock = clockRef.current
      const look = lookRef.current

      // one game minute per real second; time always flows
      clock.hours = (clock.hours + dt / 60) % 24
      if (Math.abs(clock.hours - clock.shown) > 1 / 60 || clock.shown < 0) {
        clock.shown = clock.hours
        setClockUi({ hours: clock.hours })
      }

      if (!look.dragging && !look.held) {
        look.yaw = approach(look.yaw, 0, 3 * dt)
        look.pitch = approach(look.pitch, 0, 2 * dt)
      }

      const tW = performance.now()
      if (world) world.update(car.x, car.z, car.heading) // keeps the map within 5 km streaming in
      perf.world += performance.now() - tW

      if (running && world && !expandedRef.current) {
        const loaded = world.hasTile(car.x, car.z)
        if (loaded === bufferingRef.current) {
          bufferingRef.current = !loaded
          setBuffering(!loaded)
        }
        const foot = footRef.current
        const ins = interiorRef.current
        if (ins) {
          // indoors: walls and furniture, tile or stone underfoot, out through the door
          car.clock += dt
          const busy = ins.held || ins.passing
          if (ins.drive) {
            // driving a vehicle out of your garage
            const res = stepGarageDrive(ins.drive, ins.room, keysRef.current, dt)
            const dr = ins.door
            if (dr && dr.open !== dr.want) dr.open = dr.want > dr.open ? Math.min(1, dr.open + 0.8 * dt) : Math.max(0, dr.open - 0.8 * dt)
            if (res === 'exit') {
              if (!dr || dr.open > 0.85) driveOutOfGarage()
              else { ins.drive.z = Math.max(ins.drive.z, 0.4 + (ins.drive.len || 4) / 2); ins.drive.v = 0; audioRef.current?.crash(0.25) } // (into the shutter)
            }
            else if (res) audioRef.current?.crash(Math.min(0.4, res / 8))
          } else {
            applyPhoneTurn(ins.walker, busy)
            const out = stepInterior(ins.walker, ins.room, busy ? new Set() : keysRef.current, dt)
            if (ins.walker.stepped) audioRef.current?.footstep(false, Math.floor(ins.walker.phase / Math.PI) % 2, ins.room.floor === 'stone' ? 'paving' : 'tile')
            // the door inside: swinging, and shut it bars the way out
            const dr = ins.door
            if (dr && dr.open !== dr.want) dr.open = dr.want > dr.open ? Math.min(1, dr.open + 1.4 * dt) : Math.max(0, dr.open - 1.4 * dt)
            if (out === 'exit') {
              if (!dr || dr.open > 0.85) leavePlace()
              else { ins.walker.z = 0.3; ins.walker.v = 0 }
            } else if (dr && dr.open < 0.85 && ins.walker.z < 0.3 && Math.abs(ins.walker.x) < ins.room.door / 2) ins.walker.z = 0.3
          }
          stepHeld(ins, now / 1000)
        } else if (loaded && foot.on) {
          car.clock += dt
          applyPhoneTurn(foot.walker)
          stepWalker(foot.walker, world, keysRef.current, dt, car.clock)
          if ((foot.walker.stepped && !(foot.walker.jump > 0)) || foot.walker.landed) audioRef.current?.footstep(foot.walker.run || foot.walker.landed, Math.floor(foot.walker.phase / Math.PI) % 2, world.surfaceAt(foot.walker.x, foot.walker.z))
          if (foot.walker.limitHit === car.clock) car.limitHit = car.clock
        } else if (loaded) {
          const econ = econRef.current
          // (no fuel, or a wrecked engine: no throttle)
          const keys = econ && (econ.state.fuel <= 0 || car.wreck) ? new Set([...keysRef.current].filter((k) => k !== 'w')) : keysRef.current
          stepCar(car, world, keys, gearRef.current === 'R' ? -1 : 1, dt)
          // a real crash: the sound, and a dent in the car's health
          if (car.lastImpact > 2 && !storyRef.current.active && car.clock - (car.crashAt || -9) > 0.35) {
            car.crashAt = car.clock
            audioRef.current?.crash(Math.min(1, car.lastImpact / 14))
            econ?.damage(Math.min(30, (car.lastImpact - 2) * 1.1))
          }
          // a speed breaker or pothole taken too fast: a thud and a dent in the car's health
          if (car.roughHit) {
            if (!storyRef.current.active && car.clock - (car.roughAt ?? -9) > 0.5) {
              car.roughAt = car.clock
              audioRef.current?.crash(Math.min(0.5, 0.12 + car.roughHit / 30))
              econ?.damage(Math.min(15, car.roughHit))
              if (car.roughHit > 2.5 && car.clock - (car.roughToastAt ?? -99) > 20) {
                car.roughToastAt = car.clock
                pushToast({ kind: 'warn', text: 'Ouch - that was hard on the suspension. Slow down for breakers and potholes.' })
              }
            }
            car.roughHit = 0
          }
          // crashing into someone costs Ellars: 10, or 100 for a crash hard enough to kill
          const bh = car.bodyHit
          car.bodyHit = null
          if (bh && bh.j > 2 && econ && !storyRef.current.active && car.clock - (bh.body.finedAt ?? -9) > 2) {
            bh.body.finedAt = car.clock
            if (bh.j > 9) econ.fine(100, 'A very harsh crash - that could have killed someone')
            else econ.fine(10, `You crashed into ${bh.body.kind === 'bike' ? 'a rider' : bh.body.kind === 'auto' ? 'an auto' : 'another vehicle'}`)
          }
          // health gone: the engine dies, smoke pours out, and a few seconds later it blows up
          if (econ && econ.state.carHealth <= 0 && !car.wreck && !storyRef.current.active) {
            car.wreck = { t: 0, blastAt: 7 }
            pushToast({ kind: 'warn', text: 'Your car is wrecked and smoking - get out, it is going to blow!' })
          }
        }
        stepWreck(dt)
        stepDoors(world, dt)
        const econ = econRef.current
        if (econ && loaded && !panelRef.current) {
          // one real second is one game minute
          econ.tick(dt, foot.on ? 0 : (Math.abs(car.speed) / 3.6) * dt)
          clock.hours = econ.clockHours
          if (car.defectHits?.length) {
            car.defectHits.forEach(([d, kind]) => econ.crossed(d, kind))
            car.defectHits.length = 0
          }
          const ui = econUiRef.current
          if (traffic && now - ui.npcAt > 250) {
            ui.npcAt = now
            // other drivers over the potholes and speed breakers you discovered
            traffic.vehicles.forEach((v) => {
              if (v.gone || v.parked) return
              v.uid ||= (ui.uid += 1)
              world.grid.pothole.query(v.x, v.z, 2).forEach((d) => { if (econ.isMine(d) && Math.hypot(d.x - v.x, d.z - v.z) < d.r + 0.9) econ.npcCrossed(d, v.uid, 'pothole') })
              world.grid.bump.query(v.x, v.z, 6).forEach((d) => {
                if (!econ.isMine(d)) return
                const along = Math.abs((v.x - d.x) * d.ux + (v.z - d.z) * d.uz)
                const side = Math.abs((v.x - d.x) * d.rx + (v.z - d.z) * d.rz)
                if (along < 1.2 && side < d.hw + 0.5) econ.npcCrossed(d, v.uid, 'bump')
              })
            })
          }
          if (now - ui.walletAt > 400) { ui.walletAt = now; setWallet(walletSnapshot(econ)) }
          // no home yet (the houses near the start were still loading): keep looking
          if (!econ.state.home && now - (ui.homeAt || 0) > 3000) { ui.homeAt = now; placeHome() }
          // the driven area can change as tiles load: a home that ends up out of reach moves
          else if (econ.state.home && now - (ui.homeCheck || 0) > 5000) {
            ui.homeCheck = now
            const h = econ.state.home
            if (world.hasTile(h.x, h.z) && !world.homeOk(h)) { econ.state.home = null; placeHome() }
          }
        }
        // the minimap follows at 4 Hz (each pan makes Leaflet re-clip every hexagon on it)
        const mapper = foot.on ? foot.walker : car
        if (now - car.lastMapUpdate >= 250 && !storyRef.current.mapOn
          && (Math.hypot(mapper.x - (car.mapX ?? 1e9), mapper.z - (car.mapZ ?? 1e9)) > 2.5 || Math.abs(mapper.heading - (car.mapH ?? 1e9)) > 0.02)) {
          car.lastMapUpdate = now
          car.mapX = mapper.x
          car.mapZ = mapper.z
          car.mapH = mapper.heading
          syncMap(world, foot.on ? foot.walker : car, mapInstanceRef.current, markerRef.current, mapFrameRef.current, false)
        }
        updatePeople(dt, now, world, traffic, car, look)
        // controls legend: shown until a few seconds after the car first moves, then fades
        const legend = legendRef.current
        if (!legend.movedAt && Math.abs(car.speed) > 1) legend.movedAt = now
        if (legend.movedAt && !legend.hidden && now - legend.movedAt > LEGEND_HOLD_MS) {
          legend.hidden = true
          setLegendHidden(true)
        }
        const warn = car.clock - car.limitHit < 2.5
        if (warn !== locationRef.current.warn) {
          locationRef.current.warn = warn
          setLimitWarning(warn)
        }
      }
      const player = footRef.current.on ? footRef.current.walker : car
      const tT = performance.now()
      if (traffic && !expandedRef.current) traffic.update(dt, player, now / 1000)
      perf.traffic += performance.now() - tT
      // directions: where you are on the route, the next turn, re-routing if you leave it
      const trip = routeRef.current
      if (trip && running && now - (trip.checkedAt || 0) > 200) {
        trip.checkedAt = now
        const n = navigate(trip.route, player.x, player.z, trip.hint)
        trip.hint = n.index
        if (n.left < 14) {
          pushToast({ kind: 'info', text: `You have arrived${trip.dest.name ? ` at the ${trip.dest.name}` : ''}.` })
          stopDirections()
        } else if (n.off > 28 && now - (trip.rerouteAt || 0) > 3000) {
          trip.rerouteAt = now
          const again = findRoute(world, player.x, player.z, trip.dest.x, trip.dest.z)
          if (again) { trip.route = again; trip.hint = 0; drawRoute(again) }
        } else {
          const key = `${n.turn}:${Math.round(n.turnIn / 10)}:${Math.round(n.left / 50)}`
          if (key !== trip.shown) {
            trip.shown = key
            setNav({ turn: n.turn, turnIn: n.turnIn, left: n.left, sharp: n.sharp, name: trip.dest.name })
          }
        }
      }
      // sounds: every horn the traffic sounded this frame, and the engine
      const audio = audioRef.current
      if (traffic) {
        if (audio && !audio.muted) {
          // during the story only the story's own traffic is heard (no one honking at the parked cars)
          const storyOn = storyRef.current.active
          traffic.events.forEach((event) => {
            if (event.type === 'horn' && (!storyOn || event.story)) audio.horn(event.kind, event.x - car.x, event.z - car.z, car.heading, event.beeps, event.length)
            else if (event.type === 'scream' && !storyOn) audio.scream(event.female, event.x - player.x, event.z - player.z, player.heading)
          })
        }
        if (!storyRef.current.active) {
          traffic.events.forEach((event) => {
            if (event.type === 'confront') sayConfront(event)
            // running someone over hurts the car too, and costs Ellars (100 if it could have killed them)
            if (event.type === 'scream') {
              econRef.current?.damage(4)
              if (event.speed > 11) econRef.current?.fine(100, 'You ran someone over - at that speed it could have killed them')
              else econRef.current?.fine(10, 'You knocked someone over')
            }
          })
        }
        traffic.events.length = 0
      }
      if (audio && running) audio.updateEngine(footRef.current.on ? 0 : car.speed, !footRef.current.on && keysRef.current.has('w') ? 1 : 0)

      if (world && now - locationRef.current.at > 400) {
        locationRef.current.at = now
        const seg = world.roadAt(player.x, player.z, player.y)
        const road = seg ? seg.road.name || seg.road.ref || HW_LABEL[seg.road.hw.replace('_link', '')] || 'Road' : ''
        const area = world.areaAt(player.x, player.z)
        if (road !== locationRef.current.road || area !== locationRef.current.area) {
          locationRef.current.road = road
          locationRef.current.area = area
          setLocation({ road, area })
        }
      }

      {
        const ind = indicatorRef.current
        if (ind.dir !== 'off') {
          const steer = Math.abs(car.steeringAngle || 0)
          if (steer > 0.2) ind.armed = true
          else if (ind.armed && steer < 0.04) { ind.dir = 'off'; ind.armed = false; setIndicator('off') }
          const lit = Math.floor(now / 360) % 2 === 0
          if (lit !== ind.lit) { ind.lit = lit; if (!footRef.current.on && !interiorRef.current) audioRef.current?.tick(lit) }
        }
        car.indicator = ind.dir
      }

      if (running && now - car.lastHudUpdate >= 120) {
        car.lastHudUpdate = now
        setHud({ speed: Math.round(Math.abs(car.speed)) })
      }

      perf.logic += performance.now() - tStart
      const shakeY = (Math.random() - 0.5) * car.shake * 26
      const env = {
        hours: clock.hours,
        yaw: look.yaw,
        pitch: look.pitch + car.slopePitch * 0.8 + car.pitch + (car.bumpPitch || 0) + (car.potPitch || 0),
        heave: car.heave + (car.bumpHeave || 0) + (car.potHeave || 0),
        roll: -car.roll - (car.potRoll || 0),
        lookPitch: look.pitch,
        shakeY,
        shakeYaw: (Math.random() - 0.5) * car.shake * 0.012,
      }
      if (footRef.current.on) {
        const w = footRef.current.walker
        env.foot = true
        // the head rides up over each step and drops at each footfall, swaying from foot to
        // foot - the eye rolls a touch with the sway and nods as the heel lands
        const gait = clamp(Math.abs(w.v || 0) / 1.6, 0, 1) * (w.run ? 1.6 : 1)
        const step = Math.sin(w.phase)
        env.heave = (Math.abs(step) - 0.64) * 0.06 * gait
        env.roll = Math.sin(w.phase) * 0.012 * gait * (w.run ? 1.3 : 1)
        env.shakeYaw = Math.sin(w.phase) * 0.009 * gait
        env.pitch = look.pitch + (Math.cos(w.phase * 2) * 0.012 - 0.004) * gait
        env.shakeY = 0
        env.heave += w.jump || 0
      }
      let view = player
      let hideCockpit = footRef.current.on
      const story = storyRef.current
      if (story.active && world) {
        if (story.audio && !story.audio.paused && story.audioOk) story.t = story.audio.currentTime
        else if (!portraitRef.current) story.t += dt
        const t = story.t
        // the last shot lands where your own camera takes over (chase or drone), or in the seat
        const mode = camRef.current.mode
        const finish = mode !== 'cockpit' && t > 100 ? outsideCamera({ init: false }, mode, car, { yaw: 0, pitch: 0 }, world, traffic, 0) : null
        const shot = storyCamera(t, story.anchors, car, { world, traffic, finish })
        story.shot = shot
        storyActors(t, story.anchors, traffic, shot.cockpit)
        const mapOn = storyMapOn(t)
        if (mapOn !== !!story.mapOn) { story.mapOn = mapOn; setStoryMap(mapOn) }
        if (shot.cockpit) {
          look.yaw = 0
          look.pitch = 0
          env.yaw = 0
          env.pitch = 0
        } else {
          view = { x: shot.x, z: shot.z, y: shot.eye - 1.62, heading: shot.heading }
          Object.assign(env, { foot: true, pitch: shot.pitch, yaw: 0, heave: 0, roll: 0, shakeY: 0, shakeYaw: 0, range: shot.range || 1 })
          hideCockpit = true
        }
        const cue = cueAt(t)
        if (cue !== story.cue) { story.cue = cue; setStoryCue(cue) }
        const fade = Math.round(storyFade(t) * 20) / 20
        if (fade !== storyFadeRef.current) { storyFadeRef.current = fade; setStoryFadeUi(fade) }
        audioRef.current?.duck(true)
        if (t >= STORY_LENGTH) endStory()
      }
      // chase and drone: the camera on its arm behind the car, and the car itself in the picture
      const camState = camRef.current
      camState.outside = !story.active && !footRef.current.on && !interiorRef.current && camState.mode !== 'cockpit'
      if (camState.outside) {
        const shot = outsideCamera(camState.rig, camState.mode, car, look, world, traffic, dt)
        view = { x: shot.x, z: shot.z, y: shot.eye - 1.62, heading: shot.heading }
        Object.assign(env, { foot: true, pitch: shot.pitch, yaw: 0, heave: 0, roll: 0, shakeYaw: 0, range: shot.range, beamCar: car })
        camState.shot = shot
        hideCockpit = true
        syncSelfCar(camState.self, car, keysRef.current.has('s') || (gearRef.current === 'R' && keysRef.current.has('w') && car.speed > 1))
      } else if (camState.rig.init) camState.rig.init = false
      // your garage vehicle into the 3D layer (fetched once when it changes)
      if (ground3dRef.current && ground3dRef.current.playerCarWanted !== garageRef.current.vehicle) {
        const layer3d = ground3dRef.current
        layer3d.playerCarWanted = garageRef.current.vehicle
        layer3d.playerCar.set(VEHICLES.find((v) => v.id === layer3d.playerCarWanted)).catch(() => {
          pushToast({ kind: 'warn', text: 'That vehicle could not be loaded. Driving the standard car.' })
        })
      }
      // the cockpit of your garage vehicle: its own 3D cabin, seen from the driver's seat, in
      // place of the standard car's painted dashboard
      const layer3 = ground3dRef.current
      const garageCar = layer3?.playerCar.ready ? VEHICLES.find((v) => v.id === layer3.playerCarWanted) : null
      const glbCabin = Boolean(garageCar && !camState.outside && !story.active && !footRef.current.on && !interiorRef.current)
      // A model with a real cabin: from the driver's seat. An auto: from the seat, its canopy cut
      // away. Any other model (opaque windows, no dashboard): a bonnet camera just ahead of the
      // windscreen, which PlayerCar3D finds when the model loads.
      const seat = glbCabin ? seatOf(garageCar) : null
      const hood = seat?.hood ? layer3.playerCar.hood : null
      if (layer3) {
        // (the same pose the chase camera's copy of your car uses; the car's own yaw / pitch mean other things)
        if (glbCabin) syncSelfCar(camState.self, car, false)
        layer3.cabinCar = glbCabin ? camState.self : null
        layer3.cabinBelt = glbCabin && !seat.hood ? seat.belt : null
      }
      if (glbCabin) {
        env.noCabin = true
        env.seat = hood ? { side: 0, fwd: hood.fwd, eye: hood.eye } : seat
        hideCockpit = true
      }
      // on foot with the chase or drone camera: behind (or above) you, and you in the picture
      const walkCam = !story.active && footRef.current.on && footRef.current.walker && !interiorRef.current && camState.mode !== 'cockpit'
      const ground3d = ground3dRef.current
      if (walkCam) {
        const w = footRef.current.walker
        const proxy = { x: w.x, z: w.z, y: w.y + (w.jump || 0) * 0.5, heading: w.heading, speed: (w.v || 0) * 3.6 }
        camState.walkRig ||= {}
        const shot = outsideCamera(camState.walkRig, camState.mode === 'drone' ? 'walkDrone' : 'walk', proxy, { yaw: look.yaw, pitch: look.pitch }, world, traffic, dt)
        view = { x: shot.x, z: shot.z, y: shot.eye - 1.62, heading: shot.heading }
        Object.assign(env, { foot: true, pitch: shot.pitch, yaw: 0, heave: 0, roll: 0, shakeY: 0, shakeYaw: 0, range: shot.range })
        camState.shot = shot
        hideCockpit = true
        if (ground3d) {
          camState.selfWalker ||= selfWalkerLooks(skinRef.current)
          Object.assign(camState.selfWalker, { x: w.x, z: w.z, y: w.y, heading: w.heading, fx: -Math.sin(w.heading), fz: Math.cos(w.heading), v: w.v || 0, walking: w.walking, run: w.run, phase: w.phase || 0, jump: w.jump || 0 })
          ground3d.selfWalker = camState.selfWalker
        }
      } else {
        if (camState.walkRig) camState.walkRig.init = false
        if (ground3d) ground3d.selfWalker = null
      }
      const ins = interiorRef.current
      if (ins && !story.active) {
        const w = ins.walker
        const gait = clamp(Math.abs(w.v || 0) / 1.3, 0, 1)
        const st = ins.held ? heldState(ins.held, now / 1000) : null
        const chew = st && (st.at === 'chew' || st.at === 'sip') ? Math.sin(now / 70) * 0.006 : 0
        const ienv = {
          yaw: look.yaw, pitch: look.pitch - (st ? st.lift * 0.05 : 0), heave: (Math.abs(Math.sin(w.phase || 0)) - 0.64) * 0.05 * gait + chew,
          shakeY: 0, shakeYaw: Math.sin(w.phase || 0) * 0.007 * gait,
        }
        let passing = null
        if (ins.passing) {
          const k = clamp((now / 1000 - ins.passing.start) / 0.9, 0, 1)
          const kp = ins.room.keeper
          const fx = -Math.sin(w.heading)
          const fz = Math.cos(w.heading)
          passing = {
            x: lerp(kp.x, w.x + fx * 0.45, k), z: lerp(kp.z - 0.35, w.z + fz * 0.45, k), y: lerp(1.15, 1.25, k) + Math.sin(k * Math.PI) * 0.12,
            rgb: [236, 226, 210],
          }
        }
        // the street, seen out of the open door (a fresh look about once a second)
        if (ins.door?.open > 0.02 && now - (ins.outsideAt || 0) > 1000 && ground3dRef.current?.ok) {
          ins.outsideAt = now
          if (!ins.outside) { ins.outside = document.createElement('canvas'); ins.outside.width = 208; ins.outside.height = 128 }
          const wd = ins.worldDoor
          const at = wd ? { x: wd.x, z: wd.z, nx: wd.nx, nz: wd.nz }
            : { x: ins.entry.x, z: ins.entry.z, nx: -Math.sin(ins.entry.heading), nz: Math.cos(ins.entry.heading) }
          if (!wd) { at.nx = -at.nx; at.nz = -at.nz } // (entry.heading faces in; out is the other way)
          ground3dRef.current.renderDoorView(at, ins.outside)
          ins.outside.dataset.at = String(now)
          ins.outsideReady = true
        }
        const extras = {
          hours: clock.hours, menu: ins.menu, passing, current: VEHICLES.find((v) => v.id === garageRef.current.vehicle)?.label,
          door: ins.door, doorKind: ins.doorKind, outside: ins.outsideReady ? ins.outside : null,
        }
        const gl = ground3dRef.current
        if (ins.room.kind === 'garage' && gl?.ok) {
          // your garage: the room and the real vehicles in WebGL, the name tags over them
          garage3dRef.current ||= new Garage3D(gl.renderer)
          const g3 = garage3dRef.current
          g3.setRoom(ins.room)
          g3.setDrive(ins.drive || null)
          let view = w
          let venv = ienv
          if (ins.drive) {
            // driving out: a camera following behind the car, held inside the walls
            const dv = ins.drive
            const back = dv.len / 2 + 4.2
            const r = ins.room
            const cx = dv.x + Math.sin(dv.heading) * back
            const cz = dv.z - Math.cos(dv.heading) * back
            const inDoor = Math.abs(cx) < r.door / 2 - 0.4
            view = { x: clamp(cx, -r.w / 2 + 0.4, r.w / 2 - 0.4), z: clamp(cz, inDoor ? -6 : 0.4, r.d - 0.4), heading: dv.heading, eye: 2.6 }
            venv = { yaw: look.yaw, pitch: look.pitch - 0.2, heave: 0, shakeY: 0, shakeYaw: 0 }
          }
          g3.setDoor(ins.door?.open ?? 1, ins.outsideReady ? ins.outside : null)
          g3.render(view, venv, width, height, gl.pixel, gl.pixelScale || 1)
          ctx.save()
          ctx.setTransform(1, 0, 0, 1, 0, 0)
          ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
          ctx.restore()
          if (!ins.drive) drawRoomOverlay(ctx, width, height, ins.room, w, ienv, extras)
          ins.gl = true
        } else {
          drawInterior(ctx, width, height, ins.room, w, now, ienv, extras)
          ins.gl = false
        }
        if (ins.held && st) drawHeld(ctx, width, height, ins.held, st)
        hideCockpit = true
      } else {
        const ground = ground3dRef.current
        env.under3d = Boolean(ground?.ok)
        // the sky, ground marks and 2D objects go to the WebGL layer's canvases (with depth)
        const tBegin = performance.now()
        env.layers = env.under3d ? ground.composite.begin(ctx.canvas, ground.pixel ? ground.pixelScale || 1 : 1, Boolean(ground.pixel)) : null
        perf.begin += performance.now() - tBegin
        // your own car joins the traffic list just for drawing (not for collisions or the AI)
        const self = camState.outside && traffic ? camState.self : null
        if (self) traffic.vehicles.push(self)
        const t2d = performance.now()
        perf.pre += t2d - tStart
        drawScene(ctx, width, height, view, world, now, env, traffic)
        const t3d = performance.now()
        perf.paint2d += t3d - t2d
        // the ground under it, through the same camera (if WebGL drops out, the 2D canvas paints
        // the ground itself from the next frame on)
        if (ground?.doors) ground.doors.carGaraged = Boolean(car.garaged) // (your towed car stands where the garage's own would)
        if (env.under3d) ground.render(world, env.cam, env.roll, env.light, env.drawRange, traffic)
        perf.submit3d += performance.now() - t3d
        if (self) { const i = traffic.vehicles.lastIndexOf(self); if (i >= 0) traffic.vehicles.splice(i, 1) }
      }
      const canvas3d = canvas3dRef.current
      if (canvas3d) {
        const show = Boolean((!ins || ins.gl) && ground3dRef.current?.ok)
        if (canvas3d.style.visibility !== (show ? 'visible' : 'hidden')) canvas3d.style.visibility = show ? 'visible' : 'hidden'
      }

      // the speedometer and gear selector sit on the steering wheel hub
      const wheel = wheelLayerRef.current
      if (wheel && (camState.outside || glbCabin)) {
        // outside the car the horn and headlight switches stay put along the bottom
        wheel.style.opacity = '1'
        wheel.style.transform = 'none'
      } else if (wheel) {
        const fade = hideCockpit ? 0 : 1 - clamp((Math.abs(look.yaw) - 0.7) / 0.5, 0, 1)
        const focal = height * 0.9
        const bounce = -env.heave * height * 0.22 + shakeY * 0.5 + Math.tan(clamp(look.pitch, -0.7, 0.7)) * focal
        wheel.style.opacity = String(fade)
        // the readouts ride with the wheel's hub (bounce, looking around) but stay level as you steer
        wheel.style.transform = `translate(${(Math.tan(clamp(look.yaw, -1.2, 1.2)) * focal).toFixed(1)}px, ${bounce.toFixed(1)}px)`
      }
      // speed and F / R are shown on the instrument cluster's digital panel, behind the wheel
      const cluster = clusterRef.current
      if (cluster) {
        cluster.classList.toggle('is-outside', camState.outside || glbCabin)
        if (camState.outside || glbCabin) {
          // no dashboard outside: speed and F / R sit at the bottom centre
          cluster.style.opacity = '1'
          cluster.style.transform = `translate(${(width / 2).toFixed(1)}px, ${(height - 58).toFixed(1)}px) translate(-50%, -50%)`
        } else if (COCKPIT_LCD.on && !hideCockpit) {
          const k = COCKPIT_LCD.w / 132
          cluster.style.opacity = String(1 - clamp((Math.abs(look.yaw) - 0.7) / 0.5, 0, 1))
          cluster.style.transform = `translate(${COCKPIT_LCD.x.toFixed(1)}px, ${COCKPIT_LCD.y.toFixed(1)}px) scale(${k.toFixed(3)}) translate(-50%, -50%)`
        } else cluster.style.opacity = '0'
      }
      // frame timing (main-thread milliseconds; the GPU's own time isn't visible from here)
      const spent = performance.now() - tStart
      perf.frames += 1
      perf.total += spent
      perf.worst = Math.max(perf.worst, spent)
      if (perf.last) perf.gaps += now - perf.last
      perf.last = now
      frameId = window.requestAnimationFrame(frame)
    }
    frameId = window.requestAnimationFrame(frame)
    return () => {
      window.cancelAnimationFrame(frameId)
      observer.disconnect()
      canvas.removeEventListener('contextrestored', onRestored)
      canvas.removeEventListener('contextlost', onRestored)
    }
  }, [running]) // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------------------------------------------------------- actions */

  // Getting out (stopped only) and back in. You step out of the driver's door, on the right.
  // A wrecked car (see the game loop): smoke, the blast (throwing you out if you're still in it), the
  // fire, then the tow truck takes it to your garage and it is repaired there.
  const stepWreck = (dt) => {
    const car = carRef.current
    const wreck = car.wreck
    const ground = ground3dRef.current
    if (!wreck) { if (ground) ground.wreckState = null; return }
    wreck.t += dt
    if (!wreck.blown && wreck.t >= wreck.blastAt) {
      wreck.blown = true
      audioRef.current?.explosion?.()
      car.shake = Math.max(car.shake || 0, 2)
      car.impactFlash = 0.35
      if (!footRef.current.on && !interiorRef.current) {
        car.speed = 0
        toggleFoot()
        const w = footRef.current.walker
        if (w) { w.x += Math.cos(car.heading) * 1.4; w.z += Math.sin(car.heading) * 1.4 } // thrown clear
      }
      // people close by are knocked flat
      trafficRef.current?.peds.forEach((p) => {
        const d = Math.hypot(p.x - car.x, p.z - car.z)
        if (d < 7 && p.state !== 'down' && !p.confront) { p.state = 'down'; p.timer = 4 + Math.random() * 2; p.dvx = ((p.x - car.x) / (d || 1)) * 3; p.dvz = ((p.z - car.z) / (d || 1)) * 3; p.fallX = p.dvx / 3; p.fallZ = p.dvz / 3 }
      })
    }
    if (wreck.t >= wreck.blastAt + 12) {
      // towed and repaired at your garage
      const econ = econRef.current
      const cost = econ ? Math.min(econ.state.gold, 2500) : 0
      if (econ) { econ.state.gold -= cost; econ.state.carHealth = 100; econ.save(true) }
      car.wreck = null
      const g = worldRef.current?.garageItem
      car.speed = 0
      car.y = 0
      if (g && footRef.current.on) {
        // in your garage, off the street: walk in and drive it (or another one) out
        car.garaged = true
        // in the middle of the garage, however deep the building is
        const gd = doorNear(worldRef.current, g.x + g.nx, g.z + g.nz, 3)
        const deep = gd ? clamp(doorDepth(gd, 6) - 2.6, 2.4, 4) : 3.5
        car.x = g.x - g.nx * deep
        car.z = g.z - g.nz * deep
        car.heading = Math.atan2(g.nx, -g.nz)
        trafficRef.current?.park(car) // (seen through the open shutter)
      } else if (g) {
        car.x = g.x + g.nx * 5
        car.z = g.z + g.nz * 5
        car.heading = Math.atan2(-g.nx, g.nz)
      } else if (footRef.current.on) trafficRef.current?.park(car)
      pushToast({ kind: 'info', text: `A tow truck took the wreck to ${g ? 'your garage' : 'a workshop'}: repaired for ${cost.toLocaleString()} Gold.${g ? ' It is parked inside your garage - walk in through the door and drive it out (press the Garage button for directions).' : ''}` })
      if (ground) ground.wreckState = null
      return
    }
    if (ground) ground.wreckState = { x: car.x, y: car.y || 0, z: car.z, heading: car.heading, t: wreck.t, blastAt: wreck.blastAt }
  }

  const toggleFoot = () => {
    if (interiorRef.current) return
    const car = carRef.current
    const traffic = trafficRef.current
    const foot = footRef.current
    if (!worldRef.current || !traffic) return
    if (foot.on) {
      const w = foot.walker
      if (car.garaged) { pushToast({ kind: 'info', text: 'Your car is inside your garage - walk in through the garage door and drive it out.' }); return }
      if (Math.hypot(w.x - car.x, w.z - car.z) > 3.4) return
      if (car.wreck) { pushToast({ kind: 'warn', text: car.wreck.blown ? 'Your car is a burnt-out wreck. A tow truck is on its way.' : 'Stay clear - the car is about to blow!' }); return }
      leaveFoot()
      return
    }
    if (Math.abs(car.speed) > 3) return
    car.speed = 0
    const rx = Math.cos(car.heading)
    const rz = Math.sin(car.heading)
    foot.walker = { x: car.x + rx * 1.6, z: car.z + rz * 1.6, y: car.y, heading: car.heading, speed: 0, phase: 0, walking: false, limitHit: -10 }
    foot.on = true
    traffic.park(car)
    keysRef.current.clear()
    lookRef.current.yaw = 0
    setOnFoot(true)
  }

  // A driver you have been holding up walks over and says their piece (see Traffic.stepConfront).
  const sayConfront = ({ ped, line }) => {
    if (storyRef.current.active || guideRef.current.busy) { ped.spoken = true; return }
    if (chatRef.current) endChat()
    const options = CONFRONT_LINES[line] || CONFRONT_LINES.ask
    const lines = options[Math.floor(Math.random() * options.length)]
    const female = !!ped.longHair
    const phrases = lines.map((text, i) => ({
      text,
      pause: i === lines.length - 1 ? 0 : 240 + Math.random() * 260,
      pitch: (i === 0 ? 1.04 : 1) * (line === 'again' ? 1.03 : 1),
    }))
    ped.face = { ...(ped.face || {}), open: 0 }
    const chat = { ped, mouth: 0 }
    chatRef.current = chat
    chat.talk = speak(phrases, {
      female,
      pitch: female ? 1.06 : 0.92,
      rate: line === 'again' ? 1.06 : 1,
      muted: mutedRef.current,
      onPhrase: (i) => setSubtitle({ name: ped.role, text: phrases[i].text }),
      onWord: () => { chat.mouth = 0.18 },
    })
    chat.talk.done.then(() => {
      ped.spoken = true
      if (chatRef.current === chat) endChat()
    })
  }

  const endChat = () => {
    const chat = chatRef.current
    if (!chat) return
    chat.talk?.cancel()
    chat.ped.talking = false
    if (chat.ped.face) chat.ped.face.open = 0
    chatRef.current = null
    setSubtitle(null)
  }

  const leaveFoot = () => {
    endChat()
    footRef.current.on = false
    footRef.current.walker = null
    trafficRef.current?.unpark()
    keysRef.current.clear()
    setOnFoot(false)
  }

  // Indicators: the arrow keys (or the arrows beside the wheel on a phone) switch one on, again
  // to switch it off; like a real stalk it cancels itself once you've turned and straightened up.
  const toggleIndicator = (dir) => {
    if (footRef.current.on || interiorRef.current) return
    const ind = indicatorRef.current
    ind.dir = ind.dir === dir ? 'off' : dir
    ind.armed = false
    setIndicator(ind.dir)
  }

  // Talk to the person you're standing next to, if they're one of the people who chat.
  const talkToNearest = () => {
    if (interiorRef.current) { talkToKeeper(); return }
    const ped = promptRef.current.near
    const foot = footRef.current
    if (!foot.on || !ped || chatRef.current || guideRef.current.busy) return
    const persona = ped.persona
    ped.talking = true
    ped.face = { ...(ped.face || {}), open: 0 }
    const phrases = persona.lines.map((text) => ({ text, pause: 450 }))
    const chat = { ped, mouth: 0 }
    chatRef.current = chat
    chat.talk = speak(phrases, {
      female: persona.female,
      pitch: persona.female ? 1.08 : 0.94,
      muted: mutedRef.current, // sound off means people's voices too (subtitles still show)
      onPhrase: (i) => setSubtitle({ name: `${persona.name} · ${persona.role}`, text: phrases[i].text }),
      onWord: () => { chat.mouth = 0.18 },
    })
    chat.talk.done.then(() => { if (chatRef.current === chat) endChat() })
  }

  // Every frame: the guide at the edge of the map, chats, the camera turning to whoever talks,
  // and the "press E / T" hints.
  const updatePeople = (dt, now, world, traffic, car, look) => {
    const foot = footRef.current
    const player = foot.on ? foot.walker : car
    const guide = guideRef.current
    const chat = chatRef.current
    if (chat) {
      chat.mouth = Math.max(0, chat.mouth - dt)
      const face = chat.ped.face
      face.open += ((chat.mouth > 0 ? 0.4 + Math.random() * 0.6 : 0) - face.open) * Math.min(1, dt * 14)
      if (!interiorRef.current && Math.hypot(chat.ped.x - player.x, chat.ped.z - player.z) > (chat.ped.confront ? 30 : 6)) endChat()
    }
    const ins = interiorRef.current
    if (ins) {
      // indoors: the counter, your bed, the way out
      const spot = ins.held || ins.passing || ins.drive ? null : interiorSpot(ins.walker, ins.room)
      const kp = ins.room.keeper
      if (kp) kp.explain = approach(kp.explain || 0, chat?.ped === kp ? 1 : 0, dt * 3)
      const carHere = spot?.startsWith('car:') ? VEHICLES.find((v) => `car:${v.id}` === spot) : null
      const text = spot === 'serve' ? `Press T to talk to the ${kp?.role.toLowerCase() || 'shopkeeper'}`
        : spot === 'bed' ? 'Press Q to sleep'
          : spot === 'wardrobe' ? (account ? 'Press Q to open your wardrobe' : 'Press Q to sign in and open your wardrobe')
            : ins.drive ? (ins.door && ins.door.want < 0.5 ? 'Press O to raise the shutter' : 'Drive out through the shutter (O lowers it)')
            : carHere ? (garageRef.current.vehicle === carHere.id ? `The ${carHere.label}: your vehicle now - press Q to drive it out`
              : account || carHere.builtIn ? `Press Q to get in the ${carHere.label} and drive it out` : `Press Q to sign in and drive the ${carHere.label}`)
              : spot === 'door' ? (ins.door && ins.door.want < 0.5 ? 'Press O to open the door' : 'Walk out through the door to leave (O closes it)') : ''
      econUiRef.current.action = null
      promptRef.current.near = null
      if (text !== promptRef.current.text) { promptRef.current.text = text; setPrompt(text) }
      return
    }
    // reaching the edge of the map (or walking up to a closed road) brings the guide over
    // stopping (0 km/h) in front of a road vehnicate hasn't mapped brings the guide over -
    // once per player, ever
    const still = foot.on ? Math.abs(foot.walker.v || 0) < 0.05 : Math.abs(car.speed) < 0.5
    const pr = promptRef.current
    pr.stillFor = still ? (pr.stillFor || 0) + dt : 0
    // on a road inside the explored hexagons that nobody has driven with the app yet
    if (now - (pr.mapCheck || 0) > 300) {
      pr.mapCheck = now
      const road = world.coverage && !foot.on ? world.roadAt(car.x, car.z, car.y)?.road : null
      const off = Boolean(road && road.mapped === false)
      if (off !== pr.unmapped) { pr.unmapped = off; setUnmapped(off) }
    }
    if (world.coverage && !guide.busy && !guide.done && pr.stillFor > 0.8 && now - (pr.guideCheck || 0) > 400) {
      pr.guideCheck = now
      if (!chatRef.current && guide.closedAhead(world, player)) guide.start(world, player)
    }
    guide.update(dt, world, player, !foot.on, {
      muted: mutedRef.current,
      onSubtitle: (sub) => setSubtitle(sub),
    })
    if (traffic) traffic.extras = guide.person ? [guide.person] : []
    audioRef.current?.duck(guide.state === 'talk' || !!chatRef.current)
    // turn to face whoever is talking to you
    const speaker = (guide.person && (guide.state === 'walk' || guide.state === 'talk' || guide.state === 'wave')) ? guide.person : chat?.ped
    look.held = false
    if (speaker) {
      const want = Math.atan2(-(speaker.x - player.x), speaker.z - player.z)
      if (foot.on) {
        if (guide.state === 'talk' || chat) foot.walker.heading += clamp(wrapAngle(want - foot.walker.heading), -2.5 * dt, 2.5 * dt)
      } else if (!look.dragging && Math.hypot(speaker.x - player.x, speaker.z - player.z) < 25) {
        look.held = true
        look.yaw = approach(look.yaw, clamp(wrapAngle(want - car.heading), -1.9, 1.9), 2.2 * dt)
        look.pitch = approach(look.pitch, guide.state === 'talk' ? 0.08 : 0, dt)
      }
    }
    // hints
    if (now - promptRef.current.at > 200) {
      promptRef.current.at = now
      let text = ''
      let near = null
      if (foot.on) {
        const w = foot.walker
        if (!car.garaged && Math.hypot(w.x - car.x, w.z - car.z) < 3.4) text = 'Press E to get back in the car'
        if (!chatRef.current && traffic) {
          let best = 2.8
          traffic.peds.forEach((p) => {
            if (!p.persona || p.state !== 'walk') return
            const d = Math.hypot(p.x - w.x, p.z - w.z)
            if (d < best) { best = d; near = p }
          })
          if (near) text = `Press T to talk to ${near.persona.name}`
        }
        let action = null
        if (!near) {
          const home = world.homeItem
          const garageDoor = world.garageItem
          if (home && Math.hypot(w.x - home.x, w.z - home.z) < 2.6) action = { type: 'home' }
          else if (garageDoor && Math.hypot(w.x - garageDoor.x, w.z - garageDoor.z) < 3.2) action = { type: 'garage' }
          else {
            const shop = world.shopNear(w.x, w.z)
            if (shop) action = { type: 'shop', shop }
          }
          // the door in front of you: shut, Q opens it first; any door at all, O opens or shuts it
          const door = doorNear(world, w.x, w.z, 3.2)
          const shut = door && doorState(world, door).want < 0.5
          const what = door ? (door.kind === 'shop' || door.kind === 'garage' ? 'shutter' : 'door') : ''
          if (action) {
            action.door = door
            text = shut ? `Press Q to open the ${what}`
              : action.type === 'home' ? 'Press Q to go into your home' : action.type === 'garage' ? 'Press Q to go into your garage' : `Press Q to enter the ${action.shop.name}`
          } else if (door && !text) text = `Press O to ${shut ? 'open' : 'close'} the ${what}`
        }
        econUiRef.current.action = action
      } else {
        econUiRef.current.action = null
        if (Math.abs(car.speed) < 3) text = 'Press E to get out and walk'
        if (Math.abs(car.speed) < 1 && world.inFuelArea(car.x, car.z)) {
          econUiRef.current.action = { type: 'fuel' }
          text = 'Press Q to refuel'
        }
      }
      promptRef.current.near = near
      if (text !== promptRef.current.text) {
        promptRef.current.text = text
        setPrompt(text)
      }
    }
  }

  const resetCar = () => {
    if (footRef.current.on) leaveFoot()
    guideRef.current.finish()
    guideRef.current.cooldown = 0
    setSubtitle(null)
    const world = worldRef.current
    carRef.current = createCar(world?.spawn)
    keysRef.current.clear()
    gearRef.current = 'F'
    setGear('F')
    bufferingRef.current = false
    setBuffering(false)
    setHud({ speed: 0 })
    if (world) {
      syncMap(world, carRef.current, mapInstanceRef.current, markerRef.current, mapFrameRef.current, expandedRef.current)
    }
  }

  // Tilt steering: hold the phone like a steering wheel and turn it. Reads gravity from the motion
  // sensor, in screen axes so it works in portrait and landscape.
  const tiltRef = useRef({ listening: false })
  const phoneTurnRef = useRef({ tilt: 0, yaw: 0 })
  // the phone's turning, handed to a walker for this frame (busy: talking, so it's used up unspent)
  const applyPhoneTurn = (w, busy = false) => {
    const phone = phoneTurnRef.current
    if (!w) return
    if (!busy) w.heading += phone.yaw
    phone.yaw = 0
    w.tiltTurn = busy ? 0 : phone.tilt
  }
  const [tilt, setTilt] = useState('off') // off | on | unavailable
  // the "tilt to steer" note: shown for a few seconds when the drive starts (and on getting out)
  const [tiltHint, setTiltHint] = useState(false)
  useEffect(() => {
    if (!running || tilt !== 'on') { setTiltHint(false); return undefined }
    setTiltHint(true)
    const id = window.setTimeout(() => setTiltHint(false), 5000)
    return () => window.clearTimeout(id)
  }, [running, tilt, onFoot])
  const startTilt = async () => {
    if (!isTouch || tiltRef.current.listening || typeof window === 'undefined') return
    setTilt('off')
    if (typeof window.DeviceMotionEvent === 'undefined') { setTilt('unavailable'); return }
    try {
      // iOS asks the user first; this must run inside the tap on "Start driving"
      if (typeof window.DeviceMotionEvent.requestPermission === 'function') {
        const answer = await window.DeviceMotionEvent.requestPermission()
        if (answer !== 'granted') { setTilt('unavailable'); return }
      }
    } catch {
      setTilt('unavailable')
      return
    }
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    let seen = false
    let last = 0
    const onMotion = (event) => {
      const g = event.accelerationIncludingGravity
      if (!g || g.x === null) return
      if (!seen) { seen = true; setTilt('on') }
      const steer = tiltSteering(g.x, g.y, g.z || 0, window.screen?.orientation?.angle ?? window.orientation ?? 0, ios)
      carRef.current.tiltSteer = steer
      const phone = phoneTurnRef.current
      phone.tilt = steer
      // on foot, turning the phone like turning your head turns you; the new way stays when the
      // phone comes back (it's how far it turned that counts, not where it points)
      const t = performance.now()
      const dt = last ? Math.min(0.1, (t - last) / 1000) : 0
      last = t
      if (footRef.current.on || interiorRef.current?.walker) phone.yaw += (headTurnRate(event.rotationRate, g.x, g.y, g.z || 0, ios) * Math.PI / 180) * dt
      else phone.yaw = 0
    }
    window.addEventListener('devicemotion', onMotion)
    tiltRef.current = { listening: true, stop: () => window.removeEventListener('devicemotion', onMotion) }
    window.setTimeout(() => { if (!seen) setTilt('unavailable') }, 1500)
  }
  useEffect(() => () => tiltRef.current.stop?.(), [])

  // fromStory: the story just ended; story: play the story first (the start screen's "Watch story")
  const startDrive = (fromStory = false, story = false) => {
    // (called from the frame loop when the story ends, so it checks the world itself, not state)
    if (!worldRef.current) return
    if (isTouch && portraitRef.current) return
    if (isTouch && !fromStory) {
      // full screen and landscape, where the phone allows it
      const el = canvasRef.current?.closest('section')
      el?.requestFullscreen?.().then(() => window.screen?.orientation?.lock?.('landscape')).catch(() => {})
    }
    // (the motion sensor is asked for here, inside the tap: iPhones refuse it from anywhere else,
    // so after the story it is already running)
    startTilt()
    if (!fromStory && story) { beginStory(); return }
    if (!fromStory) resetCar()
    placeHome()
    legendRef.current = { movedAt: 0, hidden: false }
    setLegendHidden(false)
    setRunning(true)
    canvasRef.current?.focus()
  }

  // The opening story: the voiceover plays while the game films the city around the car.
  const beginStory = () => {
    const world = worldRef.current
    if (!world) return
    resetCar()
    if (muted) toggleMute()
    const audio = new window.Audio(STORY_AUDIO)
    const story = storyRef.current
    // the everyday traffic steps aside: the story has its own (continuous, scripted by a simulation)
    trafficRef.current?.holdForStory(true)
    Object.assign(story, { active: true, t: 0, cue: -1, anchors: storyAnchors(world, carRef.current), audio, audioOk: true })
    // the overlay starts black; keep the ref in step so the first frame's fade always lands
    storyFadeRef.current = 1
    setStoryFadeUi(1)
    audio.play().catch(() => { story.audioOk = false })
    // the story is filmed in the morning light your first day begins in
    clockRef.current.hours = econRef.current?.clockHours ?? 7.5
    clockRef.current.shown = -1
    setStoryCue(-1)
    setStoryOn(true)
  }
  const endStory = () => {
    const story = storyRef.current
    if (!story.active) return
    story.active = false
    clearStoryActors(story.anchors, trafficRef.current)
    trafficRef.current?.holdForStory(false)
    if (story.mapOn) { story.mapOn = false; setStoryMap(false) }
    story.audio?.pause()
    story.audio = null
    setStoryOn(false)
    setStoryCue(-1)
    audioRef.current?.duck(false)
    const econ = econRef.current
    if (econ) { econ.state.storySeen = true; econ.save(true) }
    startDrive(true)
  }

  const watchStory = () => startDrive(false, true)
  useEffect(() => () => storyRef.current.audio?.pause(), [])
  // the piano plays while you drive (never over the story, which has its own score)
  useEffect(() => { audioRef.current?.setMusic(running && !storyOn) }, [running, storyOn, muted])
  // pause the voice while the phone is upright
  useEffect(() => {
    const audio = storyRef.current.audio
    if (!audio || !storyOn) return
    if (portrait) audio.pause()
    else if (storyRef.current.audioOk) audio.play().catch(() => {})
  }, [portrait, storyOn])

  // Your home: picked once near where you start, a small house on a proper street.
  const placeHome = () => {
    const world = worldRef.current
    const econ = econRef.current
    if (!world || !econ) return
    let home = econ.state.home
    // only a house you can drive to (an old save may have one outside the driven hexagons)
    if (home && (!home.nx || !world.homeOk(home))) home = null
    if (!home || Math.hypot(home.x - carRef.current.x, home.z - carRef.current.z) > 3000) {
      const car = carRef.current
      home = world.pickHome(car.x, car.z, (door) => {
        const route = findRoute(world, car.x, car.z, door.x + door.nx * 5, door.z + door.nz * 5)
        if (!route) return false
        const end = route.pts[route.pts.length - 1]
        return Math.hypot(end.x - door.x, end.z - door.z) < 22
      })
      econ.state.home = home
      econ.save(true)
    }
    world.setHome(home)
    const map = mapInstanceRef.current
    homeMarkerRef.current?.remove()
    homeMarkerRef.current = null
    if (home && map) {
      const { lat, lon } = world.toLatLon(home.x, home.z)
      homeMarkerRef.current = L.marker([lat, lon], { icon: L.divIcon({ className: 'ellar-home-pin', html: '<span>⌂</span>', iconSize: [18, 18] }), interactive: false }).addTo(map)
    }
    // your garage, a few doors from home
    world.setGarage(world.pickGarage(home))
    garageMarkerRef.current?.remove()
    garageMarkerRef.current = null
    if (world.garageItem && map) {
      const { lat, lon } = world.toLatLon(world.garageItem.x, world.garageItem.z)
      garageMarkerRef.current = L.marker([lat, lon], { icon: L.divIcon({ className: 'ellar-home-pin is-garage', html: '<span>G</span>', iconSize: [18, 18] }), interactive: false }).addTo(map)
    }
    setWallet(walletSnapshot(econ))
  }

  // Q: whatever is at hand - a shop counter, your bed, the petrol pump.
  const doAction = () => {
    // indoors, Q by the bed sleeps (there is no street action in there)
    const ins = interiorRef.current
    if (ins) {
      const spot = running && !ins.held && !ins.passing && !ins.drive ? interiorSpot(ins.walker, ins.room) : null
      if (spot === 'door') {
        toggleNearDoor()
      } else if (spot === 'bed') {
        keysRef.current.clear()
        sleepNow()
      } else if (spot === 'wardrobe') {
        keysRef.current.clear()
        setAccountError('')
        setAccountPanel(account ? 'wardrobe' : 'signin')
      } else if (spot?.startsWith('car:')) {
        keysRef.current.clear()
        const v = VEHICLES.find((x) => `car:${x.id}` === spot)
        if (!v) return
        // the standard car is everyone's; the rest of the garage needs an account
        if (!account && !v.builtIn) { setAccountError(''); setAccountPanel('signin'); return }
        pickGarage({ vehicle: v.id })
        const bay = ins.room.cars.find((c) => c.id === v.id)
        if (ins.gl && bay) {
          // in you get: drive it out through the shutter
          ins.drive = { id: v.id, x: bay.cx, z: bay.cz, heading: bay.heading, v: 0, steer: 0, len: bay.len, hw: bay.hw }
          lookRef.current.yaw = 0
          lookRef.current.pitch = 0
          pushToast({ kind: 'info', text: `In the ${v.label}: W to drive, S to reverse, A / D to steer - out through the shutter.` })
        } else pushToast({ kind: 'info', text: `You're driving the ${v.label} now. It's waiting outside.` })
      }
      return
    }
    const action = econUiRef.current.action
    const econ = econRef.current
    if (!action || !econ || !running) return
    keysRef.current.clear()
    // a shut door or shutter: open it first
    if (action.door && doorState(worldRef.current, action.door).want < 0.5) { toggleNearDoor(); return }
    if (action.type === 'fuel') callAttendant()
    else if (action.type === 'shop') {
      // shops that sell food, drink and medicine have an inside to walk into
      const kind = menuFor(action.shop.name)?.kind
      if (kind === 'food' || kind === 'care') enterPlace(action.shop)
      else setShopPanel({ ...action.shop, menu: menuFor(action.shop.name), message: '' })
    } else if (action.type === 'home') enterPlace('home')
    else if (action.type === 'garage') enterPlace('garage')
  }

  // O (or Q at a shut door): opens or shuts the door in front of you - out on the street, or the
  // one you came in by, from inside.
  const toggleNearDoor = () => {
    const ins = interiorRef.current
    if (ins) {
      // (in a vehicle in your garage, O works the shutter from the seat)
      if (!ins.door || (!ins.drive && interiorSpot(ins.walker, ins.room) !== 'door')) return
      ins.door.want = ins.door.want > 0.5 ? 0 : 1
      if (ins.worldDoor && worldRef.current) doorState(worldRef.current, ins.worldDoor).want = ins.door.want
      audioRef.current?.door(ins.doorKind, ins.door.want > 0.5)
      return
    }
    const foot = footRef.current
    const world = worldRef.current
    if (!foot.on || !foot.walker || !world) return
    const door = doorNear(world, foot.walker.x, foot.walker.z, 3.2)
    if (!door) return
    const opening = toggleDoor(world, door)
    audioRef.current?.door(door.kind, opening)
  }

  // Walking in through a door: the room for that place, you just inside, facing in.
  const enterPlace = (place) => {
    const foot = footRef.current
    if (!foot.on) return
    const w = foot.walker
    const home = place === 'home' || place === 'garage' // your own places: no shopkeeper, no menu
    const name = home ? place : place.name
    const room = makeInterior(name, home ? place : String(place.id))
    if (room.keeper) room.keeper.role = room.kind === 'restaurant' ? 'Cashier' : 'Shopkeeper'
    interiorRef.current = {
      room, place, walker: { x: 0, z: 0.7, heading: 0, v: 0, phase: 0 }, entry: { x: w.x, z: w.z, heading: w.heading },
      held: null, passing: null, menu: home ? [] : (menuFor(name)?.items || []).map((i) => `${i.name} · ${i.price}`),
      // the way you came in: open (O shuts it); what you see out of it, refreshed while open
      door: { open: 1, want: 1 }, doorKind: place === 'home' ? 'home' : place === 'garage' ? 'garage' : 'shop',
      outside: null, outsideAt: 0,
      // the street door you came in by (its state follows yours from inside)
      worldDoor: worldRef.current ? doorNear(worldRef.current, w.x, w.z, 3.6) : null,
    }
    keysRef.current.clear()
    lookRef.current.yaw = 0
    lookRef.current.pitch = 0
    setInside({ name: place === 'home' ? 'Home' : place === 'garage' ? 'Garage' : name })
    audioRef.current?.footstep(false, 0, 'tile')
  }
  // Through the garage shutter in the vehicle you picked: out on the street in front of your garage,
  // still rolling, in the vehicle (it replaces the car you left parked).
  const driveOutOfGarage = () => {
    const ins = interiorRef.current
    if (!ins?.drive) return
    const dv = ins.drive
    const car = carRef.current
    const out = ins.entry.heading + Math.PI // facing away from the door
    const ofx = -Math.sin(out)
    const ofz = Math.cos(out)
    // across the door: room +x is on your right as you face in
    const rx = Math.cos(ins.entry.heading)
    const rz = Math.sin(ins.entry.heading)
    car.x = ins.entry.x + ofx * 2.4 + rx * clamp(dv.x, -1.5, 1.5)
    car.z = ins.entry.z + ofz * 2.4 + rz * clamp(dv.x, -1.5, 1.5)
    car.y = 0
    car.heading = out + (dv.heading - Math.PI)
    car.speed = Math.max(0, dv.v) * 3.6
    car.steeringAngle = 0
    car.garaged = false
    garage3dRef.current?.setDrive(null)
    footRef.current.on = false
    footRef.current.walker = null
    trafficRef.current?.unpark()
    setOnFoot(false)
    interiorRef.current = null
    setShopPanel(null)
    setInside(null)
    camRef.current.rig.init = false
    gearRef.current = 'F'
    setGear('F')
    pushToast({ kind: 'info', text: `Out on the road in the ${VEHICLES.find((v) => v.id === dv.id)?.label || 'car'}.` })
  }
  // ...and back out onto the street, facing away from the door.
  const leavePlace = () => {
    const ins = interiorRef.current
    if (!ins) return
    if (chatRef.current) endChat()
    const w = footRef.current.walker
    if (w) {
      w.heading = ins.entry.heading + Math.PI
      w.x = ins.entry.x - Math.sin(w.heading) * 0.5
      w.z = ins.entry.z + Math.cos(w.heading) * 0.5
      w.v = 0
    }
    interiorRef.current = null
    keysRef.current.clear()
    setShopPanel(null)
    setInside(null)
  }
  // At the counter: they greet you, then show you what there is.
  const talkToKeeper = () => {
    const ins = interiorRef.current
    if (!ins?.room.keeper || ins.held || ins.passing || chatRef.current) return
    if (interiorSpot(ins.walker, ins.room) !== 'serve') return
    const kp = ins.room.keeper
    const greet = ins.room.kind === 'restaurant'
      ? ['Vanakkam! Come, come.', 'What will you have? The menu is up on the board.']
      : ['Vanakkam! What do you need?']
    keysRef.current.clear()
    sayAs(kp, greet, () => {
      if (interiorRef.current === ins) setShopPanel({ ...ins.place, menu: menuFor(ins.place.name), message: '' })
    })
  }
  // They hand it over across the counter; then it's in your hands.
  const handOver = (item) => {
    const ins = interiorRef.current
    if (!ins) return
    const kp = ins.room.keeper
    ins.passing = { start: performance.now() / 1000, item }
    if (kp) sayAs(kp, [ins.room.kind === 'restaurant' ? 'Here you are. Enjoy!' : 'Here you go.'])
  }
  // Every frame indoors: the handover finishing, the bites and sips (with their sounds), and
  // the meters going up as you eat.
  const stepHeld = (ins, nowS) => {
    if (ins.passing && nowS - ins.passing.start >= 0.9) {
      const item = ins.passing.item
      ins.passing = null
      ins.held = { name: item.name, shape: holdShape(item.name), start: nowS, item, eaten: 0, lastAt: '', lastBite: -1 }
    }
    const held = ins.held
    if (!held) return
    const st = heldState(held, nowS)
    const audio = audioRef.current
    const crunchy = /biscuit|puff|samosa|chips|bajji|vada|toast/i.test(held.name) ? 0.85 : /idli|cake|banana|pongal|ice|cone|jangiri/i.test(held.name) ? 0.15 : 0.45
    if (st.at !== held.lastAt || st.bite !== held.lastBite) {
      if (st.at === 'chew') { audio?.mouth('bite', crunchy); window.setTimeout(() => audio?.mouth('chew', crunchy), 220) }
      if (st.at === 'sip') audio?.mouth(held.shape === 'pills' ? 'gulp' : 'sip')
      if (st.at === 'down' && st.drink) audio?.mouth('gulp')
      held.lastAt = st.at
      held.lastBite = st.bite
    }
    // what's been eaten so far goes into the meters, bit by bit
    const eaten = 1 - st.amount
    if (eaten > held.eaten) {
      econRef.current?.consume(held.item, eaten - held.eaten)
      held.eaten = eaten
      setWallet(walletSnapshot(econRef.current))
    }
    if (st.done) {
      ins.held = null
      const it = held.item
      pushToast({ kind: 'info', text: `${it.name}${it.food ? ` · Food +${it.food}` : ''}${it.energy ? ` · Energy +${it.energy}` : ''}` })
    }
  }
  // Going to bed: the night passes (the scene), you wake at 6 with your energy back.
  const sleepNow = () => {
    const econ = econRef.current
    if (!econ || sleeping) return
    setShopPanel(null)
    setSleeping(true)
    const from = { ...econ.state }
    const fromHours = econ.clockHours
    econ.sleep()
    showScene({ kind: 'sleep', from, fromHours, toHours: 6, day: econ.dayOfMonth })
  }

  const showScene = (next) => {
    keysRef.current.clear()
    sceneRef.current = next
    setScene(next)
  }
  // when a scene ends: the world catches up with it (the clock after sleeping, the attendant's
  // goodbye after filling up)
  const finishScene = useCallback(() => {
    const done = sceneRef.current
    if (!done) return
    sceneRef.current = null
    setScene(null)
    const econ = econRef.current
    if (econ) setWallet(walletSnapshot(econ))
    if (done.kind === 'sleep') {
      clockRef.current.hours = econ.clockHours
      clockRef.current.shown = -1
      window.setTimeout(() => setSleeping(false), 300)
    }
    if (done.kind === 'fuel') {
      const att = attendantRef.current
      if (att) {
        sayAsRef.current(att, ['Done, sir.', `That's ${done.cost.toLocaleString('en-IN')} Gold coins.`, 'Thank you, come again!'], () => { att.leave = true })
      }
    }
  }, [])

  // People who speak to you at a place (the bunk attendant): captions, their mouth moving.
  const sayAs = (ped, lines, then) => {
    if (chatRef.current) endChat()
    const phrases = lines.map((text, i) => ({ text, pause: i === lines.length - 1 ? 0 : 260 + Math.random() * 200 }))
    ped.face = { ...(ped.face || {}), open: 0 }
    const chat = { ped, mouth: 0 }
    chatRef.current = chat
    chat.talk = speak(phrases, {
      female: !!ped.female,
      pitch: ped.female ? 1.06 : 0.95,
      muted: mutedRef.current,
      onPhrase: (i) => setSubtitle({ name: ped.role || '', text: phrases[i].text }),
      onWord: () => { chat.mouth = 0.18 },
    })
    chat.talk.done.then(() => {
      if (chatRef.current === chat) endChat()
      then?.()
    })
  }

  const sayAsRef = useRef(null)
  sayAsRef.current = sayAs

  // Pulling in at a pump: the attendant walks over from his island, asks, and you choose.
  const callAttendant = () => {
    const world = worldRef.current
    const traffic = trafficRef.current
    const car = carRef.current
    if (!world || !traffic) { setRefuel({ result: null }); return }
    let island = null
    let best = 30
    world.grid.fill.query(car.x, car.z, 30).forEach((item) => {
      if (item.type !== 'fuelIsland' || item.dead) return
      const d = Math.hypot(item.x - car.x, item.z - car.z)
      if (d < best) { best = d; island = item }
    })
    const from = island ? { x: island.x + island.uz * 1.2, z: island.z - island.ux * 1.2 } : { x: car.x + 6, z: car.z }
    const att = traffic.callAttendant(from.x, from.z, car.y)
    attendantRef.current = att
    let opened = false
    const open = () => { if (!opened) { opened = true; setRefuel({ result: null }) } }
    const greet = () => sayAs(att, ['Vanakkam, sir!', 'Petrol-aa? Full tank pannattuma?'], open)
    // greet once he reaches the window (or after a moment if something's in his way)
    const started = performance.now()
    const wait = () => {
      if (att.gone) { open(); return }
      if (att.arrived || performance.now() - started > 6000) greet()
      else window.setTimeout(wait, 150)
    }
    wait()
  }
  const buyItem = (item, useEllars) => {
    const econ = econRef.current
    if (!econ || !shopPanel) return
    const before = { hunger: econ.state.hunger, energy: econ.state.energy, carHealth: econ.state.carHealth }
    const indoorsKind = shopPanel.menu?.kind
    if (interiorRef.current && (indoorsKind === 'food' || indoorsKind === 'care') && item.action !== 'sleep') {
      // pay at the counter; they hand it over and you eat (or drink) it right there
      const paid = econ.buy(item, shopPanel.ellar, useEllars, true)
      setWallet(walletSnapshot(econ))
      if (!paid.ok) { setShopPanel({ ...shopPanel, message: paid.reason }); return }
      setShopPanel(null)
      handOver(item)
      return
    }
    const result = econ.buy(item, shopPanel.ellar, useEllars)
    setWallet(walletSnapshot(econ))
    if (!result.ok) { setShopPanel({ ...shopPanel, message: result.reason }); return }
    const paid = `${result.bill.gold.toLocaleString('en-IN')} Gold${result.bill.ellars ? ` + ${result.bill.ellars} Ellars` : ''}`
    if (item.action === 'sleep') { sleepNow(); return }
    setShopPanel({ ...shopPanel, message: `${item.name} - paid ${paid}.` })
    const kind = shopPanel.menu?.kind
    if (kind === 'service') showScene({ kind: 'service', item, ...(item.repair ? { from: before, to: { carHealth: econ.state.carHealth } } : {}) })
    else if (item.food > 0 || item.energy > 0) showScene({ kind: 'eat', item, from: before, to: { hunger: econ.state.hunger, energy: econ.state.energy } })
  }
  const fillUp = () => {
    const econ = econRef.current
    if (!econ) return
    const fromFuel = econ.state.fuel
    const result = econ.refuel()
    setWallet(walletSnapshot(econ))
    if (result.litres <= 0) { setRefuel({ result }); return }
    setRefuel(null)
    showScene({ kind: 'fuel', litres: result.litres, cost: result.cost, from: { fuel: fromFuel }, to: { fuel: econ.state.fuel } })
  }

  const retryWorld = () => {
    setRunning(false)
    keysRef.current.clear()
    setLoadAttempt((attempt) => attempt + 1)
  }

  const stopDrive = () => {
    setRunning(false)
    resetCar()
    // (phones: out of the browser's full screen too)
    if (isTouch && document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
  }

  // Phones: while you drive the game takes the whole screen. The browser's own full screen isn't
  // always there (iPhones have none for a page), so the game also covers the window itself,
  // sized to what the browser really shows (its address bar and toolbars left out).
  const phoneFull = isTouch && (running || storyOn)
  useEffect(() => {
    if (!phoneFull) return undefined
    const html = document.documentElement
    const before = [html.style.overflow, document.body.style.overflow]
    html.style.overflow = 'hidden'
    document.body.style.overflow = 'hidden'
    window.scrollTo(0, 0)
    return () => { html.style.overflow = before[0]; document.body.style.overflow = before[1] }
  }, [phoneFull])

  const selectGear = (nextGear) => {
    gearRef.current = nextGear
    setGear(nextGear)
  }

  const setKeyPressed = (key, pressed) => {
    if (pressed) keysRef.current.add(key)
    else keysRef.current.delete(key)
  }

  // horn (H or the horn button, held) and headlights (L or the beam button: off, dipped, high)
  const setHorn = (on) => {
    if (on && (footRef.current.on || interiorRef.current)) return // (no horn on foot)
    if (hornRef.current === on) return
    hornRef.current = on
    carRef.current.horn = on
    audioRef.current?.playerHorn(on)
    if (on) trafficRef.current?.playerHorn(carRef.current)
  }
  const cycleBeam = () => {
    setBeam((current) => {
      const next = current === 'off' ? 'low' : current === 'low' ? 'high' : 'off'
      carRef.current.beam = next
      return next
    })
  }
  const signIn = async (how, email, password) => {
    setAccountBusy(true)
    setAccountError('')
    try {
      const user = how === 'google' ? await signInWithGoogle() : await signInWithEmail(email, password)
      setAccount(user)
      followAccount(setAccount).catch(() => {})
      setAccountPanel('garage')
    } catch (error) {
      setAccountError(error.message)
    } finally {
      setAccountBusy(false)
    }
  }
  const signOut = async () => {
    setAccountPanel(null)
    setAccount(null)
    try { await signOutAccount() } catch { /* already signed out */ }
  }
  const pickGarage = (change) => {
    const next = { ...garageRef.current, ...change }
    if (!account) {
      // signed out: only the standard car (nothing is saved)
      if (!change.vehicle || !VEHICLES.find((x) => x.id === change.vehicle)?.builtIn || Object.keys(change).length > 1) return
      garageRef.current = next
      setGarage(next)
      return
    }
    saveGarage(account.uid, next)
    setGarage(next)
  }
  const cycleCamera = () => {
    const cam = camRef.current
    const next = CAMERA_MODES[(CAMERA_MODES.indexOf(cam.mode) + 1) % CAMERA_MODES.length]
    cam.mode = next
    cam.rig.init = false
    lookRef.current.yaw = 0
    lookRef.current.pitch = 0
    saveCameraMode(next)
    setCameraMode(next)
  }
  const toggleMute = () => {
    if (!audioRef.current) audioRef.current = new DriveAudio()
    const next = !muted
    audioRef.current.setMuted(next)
    mutedRef.current = next
    if (next) window.speechSynthesis?.cancel() // whoever is talking falls silent at once
    setMuted(next)
  }
  useEffect(() => () => {
    audioRef.current?.close()
    // leaving the game: nobody keeps talking, and the dev handle doesn't keep the world alive
    window.speechSynthesis?.cancel()
    if (import.meta.env.DEV) delete window.__drive
  }, [])
  // a fresh car (reset, fast travel) keeps the chosen headlights
  carRef.current.beam = beam

  const setTime = (hours) => {
    const econ = econRef.current
    if (econ && running) {
      const ahead = ((hours - econ.clockHours) + 24) % 24
      econ.tick(ahead * 60)
      hours = econ.clockHours
    }
    clockRef.current.hours = hours
    clockRef.current.shown = -1
  }

  const statusMessage = worldState.status === 'loading'
    ? 'Loading Chennai roads and buildings…'
    : worldState.status === 'error'
      ? worldState.error
      : 'Open-world drive in Chennai'
  const phase = phaseOf(clockUi.hours)

  return (
    <section className={`drive-game-section${storyOn ? ' is-story' : ''}${storyMap ? ' is-story-map' : ''}${isTouch && portrait ? ' is-portrait' : ''}${isTouch ? ' is-touch' : ''}${phoneFull ? ' is-phone-full' : ''}`} aria-label="First-person driving game set in Chennai">
      <canvas ref={canvas3dRef} className="drive-game-canvas drive-game-canvas3d" aria-hidden="true" />
      <canvas
        ref={canvasRef}
        className="drive-game-canvas"
        role="img"
        aria-label="Driving view of Chennai's real roads, buildings, traffic and pedestrians. Drag to look around, press C to change the camera."
        onPointerDown={onLookDown}
        onPointerMove={onLookMove}
        onPointerUp={onLookUp}
        onPointerCancel={onLookUp}
      />
      <div className="drive-game-grade" aria-hidden="true" />
      {inside && <div className="drive-inside-tag">{inside.name}</div>}
      <div className="drive-game-vignette" aria-hidden="true" />

      <div ref={clusterRef} className="drive-wheel-hud drive-cluster-lcd">
        <span className={`drive-ind is-left${indicator === 'left' ? ' is-on' : ''}`} aria-hidden="true">◀</span>
        <span className={`drive-ind is-right${indicator === 'right' ? ' is-on' : ''}`} aria-hidden="true">▶</span>
        <div className="drive-speed" aria-label="Speed 0 kilometres per hour">
          <strong ref={speedRef}>0<small>km/h</small></strong>
        </div>
        <div className="drive-gear-picker" aria-label="Drive direction">
          <button type="button" className={gear === 'F' ? 'is-selected' : ''} aria-label="Forward gear, press F" aria-pressed={gear === 'F'} onClick={() => selectGear('F')}>F</button>
          <button type="button" className={gear === 'R' ? 'is-selected' : ''} aria-label="Reverse gear, press R" aria-pressed={gear === 'R'} onClick={() => selectGear('R')}>R</button>
        </div>
      </div>
      <div ref={wheelLayerRef} className="drive-wheel-layer">
        <div className={`drive-controls-legend${running && legendHidden ? ' is-hidden' : ''}`} aria-hidden={running && legendHidden}>
          {isTouch
            ? <><b>Accelerate</b> · <b>Brake</b> · {tilt === 'on' ? 'tilt to steer' : <><b>‹</b> <b>›</b> to steer</>} · <b>F / R</b> lever to reverse</>
            : <><kbd>W</kbd> accelerate <kbd>A</kbd> left <kbd>D</kbd> right <kbd>S</kbd> brake <kbd>C</kbd> camera</>}
        </div>
        <div className="drive-stalks">
          <button
            type="button"
            className="drive-horn"
            aria-label="Horn, hold H"
            title="Horn (H)"
            onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); setHorn(true) }}
            onPointerUp={() => setHorn(false)}
            onPointerCancel={() => setHorn(false)}
            onLostPointerCapture={() => setHorn(false)}
            onContextMenu={(event) => event.preventDefault()}
          ><Megaphone size={16} aria-hidden="true" /><small>Horn</small></button>
          <button
            type="button"
            className={`drive-beam is-${beam}`}
            aria-label={`Headlights ${beam === 'off' ? 'off' : beam === 'low' ? 'dipped' : 'high beam'}, press L to change`}
            title="Headlights (L)"
            onClick={cycleBeam}
          >{beam === 'off' ? <LightbulbOff size={16} aria-hidden="true" /> : <Lightbulb size={16} aria-hidden="true" />}<small>{beam === 'off' ? 'Off' : beam === 'low' ? 'Low' : 'High'}</small></button>
          <button
            type="button"
            className={`drive-gfx${pixelArt ? ' is-pixel' : ''}`}
            aria-label={pixelArt ? 'Pixel-art look on, press P for the detailed look' : 'Detailed look on, press P for the pixel-art look'}
            aria-pressed={pixelArt}
            title="Graphics: pixel art / detailed (P)"
            onClick={() => setPixelArt((on) => !on)}
          ><Grid2x2 size={16} aria-hidden="true" /><small>{pixelArt ? 'Pixel' : 'HD'}</small></button>
        </div>
      </div>

      <div className="drive-time" aria-label="Time of day">
        <span className="drive-time-clock">{formatClock(clockUi.hours)}</span>
        <div className="drive-time-picker">
          {isTouch ? (() => {
            // a phone has room for one button: the time of day now, tapped to go to the next
            const at = Math.max(0, PRESETS.findIndex((p) => p.id === phase))
            const next = PRESETS[(at + 1) % PRESETS.length]
            const { Icon: NowIcon, label } = PRESETS[at]
            return <button type="button" className="is-selected" aria-label={`${label}. Tap for ${next.label.toLowerCase()}`} onClick={() => setTime(next.hours)}><NowIcon size={14} aria-hidden="true" /></button>
          })() : PRESETS.map(({ id, label, hours, Icon }) => (
            <button
              key={id}
              type="button"
              className={phase === id ? 'is-selected' : ''}
              aria-label={`Set time to ${label.toLowerCase()}`}
              aria-pressed={phase === id}
              title={label}
              onClick={() => setTime(hours)}
            ><Icon size={14} aria-hidden="true" /></button>
          ))}
        </div>
      </div>

      <h2 className="drive-title">vehnicate economy</h2>
      {isTouch && !storyOn && (
        <button type="button" className={`drive-menu-button${menuOpen ? ' is-on' : ''}`} aria-label={menuOpen ? 'Close menu' : 'Menu'} aria-expanded={menuOpen} onClick={() => setMenuOpen((on) => !on)}>
          {menuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
        </button>
      )}
      {isTouch && !storyOn && menuOpen && (
        <>
          <div className="drive-menu-shade" onPointerDown={() => setMenuOpen(false)} aria-hidden="true" />
          <div className="drive-menu" role="group" aria-label="Menu">
            <button type="button" onClick={cycleCamera}><Camera size={17} aria-hidden="true" /><span>Camera</span><b>{(onFoot ? WALK_LABELS : CAMERA_LABELS)[cameraMode]}</b></button>
            <button type="button" aria-pressed={!muted} onClick={toggleMute}>{muted ? <VolumeX size={17} aria-hidden="true" /> : <Volume2 size={17} aria-hidden="true" />}<span>Sound</span><b>{muted ? 'Off' : 'On'}</b></button>
            <button type="button" onClick={cycleBeam}>{beam === 'off' ? <LightbulbOff size={17} aria-hidden="true" /> : <Lightbulb size={17} aria-hidden="true" />}<span>Headlights</span><b>{beam === 'off' ? 'Off' : beam === 'low' ? 'Low' : 'High'}</b></button>
            <button type="button" aria-pressed={pixelArt} onClick={() => setPixelArt((on) => !on)}><Grid2x2 size={17} aria-hidden="true" /><span>Graphics</span><b>{pixelArt ? 'Pixel' : 'HD'}</b></button>
            <button type="button" onClick={() => {
              setMenuOpen(false)
              setAccountError('')
              if (account) { directionsToGarage(); setAccountPanel('garage') } else setAccountPanel('signin')
            }}>{account ? <Car size={17} aria-hidden="true" /> : <LogIn size={17} aria-hidden="true" />}<span>{account ? 'Garage' : 'Sign in'}</span></button>
          </div>
        </>
      )}
      {!storyOn && <button
        type="button"
        className="drive-camview"
        aria-label={`Camera: ${(onFoot ? WALK_LABELS : CAMERA_LABELS)[cameraMode]}. Press C to change`}
        title={`Camera: ${(onFoot ? WALK_LABELS : CAMERA_LABELS)[cameraMode]} (C)`}
        onClick={cycleCamera}
      ><Camera size={15} aria-hidden="true" /><small>{(onFoot ? WALK_LABELS : CAMERA_LABELS)[cameraMode]}</small></button>}
      {!storyOn && <button
        type="button"
        className={`drive-account${account ? ' is-in' : ''}`}
        aria-label={account ? `Directions to ${account.name}'s garage` : 'Sign in with your vehnicate account'}
        title={account ? 'Directions to your garage (your vehicles are parked there)' : 'Sign in with your vehnicate account'}
        onClick={() => {
          setAccountError('')
          if (account) { directionsToGarage(); setAccountPanel('garage') } else setAccountPanel('signin')
        }}
      >{account ? <><Car size={15} aria-hidden="true" /><small>Garage</small></> : <><LogIn size={15} aria-hidden="true" /><small>Sign in</small></>}</button>}
      {accountPanel && (
        <div className="drive-account-panel" role="dialog" aria-modal="true" aria-label={accountPanel === 'signin' ? 'Sign in' : accountPanel === 'wardrobe' ? 'Wardrobe' : 'Garage'} onKeyDown={(e) => e.stopPropagation()}>
          <button type="button" className="drive-account-close" aria-label="Close" onClick={() => setAccountPanel(null)}><X size={16} aria-hidden="true" /></button>
          {accountPanel === 'signin' ? (
            <>
              <h3>Sign in with your vehnicate account</h3>
              <p>The same account you use for the vehnicate dashboard. Signed-in drivers get the garage: pick the vehicle you drive and how you look on foot.</p>
              <button type="button" className="drive-account-google" disabled={accountBusy} onClick={() => signIn('google')}>Continue with Google</button>
              <form onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); signIn('email', String(f.get('email') || ''), String(f.get('password') || '')) }}>
                <label>E-mail<input name="email" type="email" autoComplete="email" required /></label>
                <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
                <button type="submit" disabled={accountBusy}>{accountBusy ? 'Signing in…' : 'Sign in'}</button>
              </form>
              {accountError && <p className="drive-account-error" role="alert">{accountError}</p>}
              <p className="drive-account-note">No account? Get the vehnicate app and sign up, then come back here.</p>
            </>
          ) : (
            <>
              {accountPanel === 'wardrobe' ? (
                <>
                  <h3>Wardrobe</h3>
                  <WardrobePreview skins={SKINS} current={garage.skin} focus={wardrobeFocus} />
                  <div className="drive-garage-list" onMouseLeave={() => setWardrobeFocus(null)}>
                    {SKINS.map((k) => (
                      <button key={k.id} type="button" className={garage.skin === k.id ? 'is-on' : ''} aria-pressed={garage.skin === k.id} onMouseEnter={() => setWardrobeFocus(k.id)} onFocus={() => setWardrobeFocus(k.id)} onClick={() => pickGarage({ skin: k.id })}>
                        <span className="drive-garage-swatch" style={{ background: `rgb(${k.shirt.join(',')})` }} aria-hidden="true" />{k.label}
                      </button>
                    ))}
                  </div>
                  <p className="drive-account-note">Walk outside and press C to see yourself.</p>
                </>
              ) : (
                <>
                  <h3>{account ? `${account.name}'s garage` : 'Garage'}</h3>
                  <p>Directions to your garage are on: follow the green line (the orange marker is over its shutter). Your vehicles are parked inside: walk in and press Q next to the one you want to drive. Your clothes are in the wardrobe at home.</p>
                  <p className="drive-account-note">Now driving: {VEHICLES.find((v) => v.id === garage.vehicle)?.label || 'Standard car'}</p>
                  <button type="button" className="drive-account-google" onClick={() => { directionsToGarage(); setAccountPanel(null) }}>Directions to the garage</button>
                </>
              )}
              <details className="drive-garage-credits">
                <summary>3D model credits</summary>
                <ul>
                  {CREDITS.map((c) => <li key={c.url}><a href={c.url} target="_blank" rel="noreferrer">{c.title}</a> by {c.author}, licensed under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>; modified (makers' badges and names removed, compressed and simplified)</li>)}
                </ul>
              </details>
              <button type="button" className="drive-account-signout" onClick={signOut}>Sign out</button>
            </>
          )}
        </div>
      )}
      <button
        type="button"
        className={`drive-mute${muted ? '' : ' is-on'}`}
        aria-label={muted ? 'Unmute sound' : 'Mute sound'}
        aria-pressed={!muted}
        title={muted ? 'Sound off' : 'Sound on'}
        onClick={toggleMute}
      >{muted ? <VolumeX size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}</button>

      <div className="drive-top">
        {worldState.status === 'ready' && (location.road || location.area) && (
          <div className="drive-location" aria-live="polite">
            {location.road && <strong>{location.road}</strong>}
            <span>{location.area ? `${location.area}, Chennai` : 'Chennai'}</span>
          </div>
        )}
      </div>

      {running && !storyOn && !mapExpanded && <Wallet w={wallet} />}
      <Toasts toasts={toasts} />
      {storyOn && <StoryOverlay cue={storyCue} fade={storyFadeUi} onSkip={endStory} />}
      {running && slip && <PaySlip slip={slip} onClose={() => setSlip(null)} />}
      {running && shopPanel && (
        <ShopPanel shop={shopPanel} wallet={wallet} quote={(p, e, u) => econRef.current.quote(p, e, u)} onBuy={buyItem} onClose={() => setShopPanel(null)} />
      )}
      {running && refuel && <Refuel wallet={wallet} result={refuel.result} onFill={fillUp} onClose={() => setRefuel(null)} />}
      <SleepFade on={sleeping && !scene} />
      {running && <NavBanner nav={nav} onStop={stopDirections} />}
      <ActionScene scene={scene} onDone={finishScene} />
      {isTouch && portrait && <RotateGate />}
      {running && buffering && <div className="drive-buffering" role="status">Loading nearby map…</div>}
      {travel.status === 'loading' && <div className="drive-buffering" role="status">Heading to {travel.place}…</div>}
      {running && onFoot && !subtitle && (
        <div className="drive-foot-legend" aria-hidden="true">
          {isTouch
            ? <>Hold <b>Forward</b> to walk · tap twice and hold to run · {tilt === 'on' ? 'tilt or turn your phone to turn' : <><b>‹</b> <b>›</b> to turn</>} · <b>Jump</b> · drag to look</>
            : <><kbd>W</kbd> walk <kbd>Shift</kbd> run <kbd>A</kbd><kbd>D</kbd> turn · drag to look · <kbd>E</kbd> car</>}
        </div>
      )}
      {running && subtitle && (
        <div className="drive-subtitle" role="status" aria-live="polite">
          <b>{subtitle.name}</b>
          <span>{subtitle.text}</span>
        </div>
      )}
      {running && prompt && !subtitle && (
        <button type="button" className="drive-prompt" onClick={() => (prompt.includes('talk') ? talkToNearest() : prompt.includes('Press Q') ? doAction() : toggleFoot())}>
          {isTouch ? prompt.replace(/^Press [ETQ] to /, 'Tap to ') : prompt}
        </button>
      )}
      {running && unmapped && !onFoot && !subtitle && !limitWarning && (
        <div className="drive-unmapped" role="status">
          <b>These roads haven't been mapped yet.</b>
          <span>Drive them in real life with the vehnicate app to map them!</span>
        </div>
      )}
      {running && limitWarning && !guideRef.current.busy && (
        <div className="drive-buffering is-warning drive-nodata" role="status">
          {coverageRef.current ? NO_DATA_MESSAGE : 'Chennai city limits. Turn back.'}
        </div>
      )}

      <div
        className={`drive-map-context${mapExpanded ? ' is-expanded' : ''}`}
        aria-label="Map of Chennai at the current drive location"
        {...(mapExpanded ? {} : {
          role: 'button',
          tabIndex: 0,
          onClick: () => expandMap(false),
          onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); expandMap(false) } },
        })}
      >
        <div ref={mapFrameRef} className="drive-map-frame">
          <div ref={mapRef} className="drive-osm-map" />
        </div>
        {!mapExpanded && (
          <>
            <span className="drive-map-label">{location.area || 'vehnicate roads'}</span>
            <button
              type="button"
              className="drive-map-lens"
              aria-label="Search places"
              title="Search places"
              onClick={(event) => { event.stopPropagation(); expandMap(true) }}
            ><Search size={12} aria-hidden="true" /></button>
          </>
        )}
        <span className="drive-map-credit">
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a>
          {' · '}
          <a href="https://carto.com/attributions" target="_blank" rel="noreferrer">CARTO</a>
          {' · '}
          <a href="https://overturemaps.org" target="_blank" rel="noreferrer">Overture</a>
        </span>

        {mapExpanded && (
          <div className="drive-map-panel">
            <form className="drive-map-search" onSubmit={runSearch} role="search">
              <Search size={16} aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search an area, road or landmark"
                aria-label="Search a place to drive to"
              />
              <button type="submit" disabled={search.status === 'loading'}>{search.status === 'loading' ? 'Searching…' : 'Search'}</button>
              <button type="button" className="drive-map-close" aria-label="Close map" onClick={collapseMap}><X size={16} aria-hidden="true" /></button>
            </form>
            {search.status === 'done' && (
              <ul className="drive-map-results">
                {search.results.map((result) => (
                  <li key={result.id}>
                    <button type="button" onClick={() => travelTo({ lat: result.lat, lon: result.lon, name: result.short })}>
                      <strong>{result.short}</strong>
                      <span>{result.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {search.status !== 'done' && <PlaceChips active={placeKind} onPick={setPlaceKind} />}
            {placeKind && search.status !== 'done' && <PlaceList places={placeList} onPick={(p) => setPin({ lat: p.lat, lon: p.lon, name: p.name })} />}
            {search.status !== 'done' && !placeKind && (
              <div className="drive-map-places" aria-label="Places with vehnicate data">
                {(coverageRef.current ? places : CITY.places).map((place) => (
                  <button key={place.id} type="button" title={place.note} onClick={() => travelTo(place)}>
                    <MapPin size={12} aria-hidden="true" />{place.name}
                  </button>
                ))}
              </div>
            )}
            {search.status === 'empty' && <p className="drive-map-note">Nothing found. Try a nearby landmark or area name.</p>}
            {search.status === 'error' && <p className="drive-map-note is-error">{search.error}</p>}
            {travel.status === 'error' && <p className="drive-map-note is-error">{travel.error}</p>}
            {!pin && !placeKind && search.status !== 'done' && <p className="drive-map-note">Pick a place, search, or tap a green road on the map to drop a pin. Only roads vehnicate users have driven are in the game.</p>}
          </div>
        )}
        {mapExpanded && pin && (
          <div className="drive-map-pin-card">
            {pin.name && <strong>{pin.name}</strong>}
            <button type="button" onClick={startDirections}>Start directions</button>
            <button type="button" className="is-quiet" onClick={travelToPin}>Drive from here</button>
            <button type="button" className="is-quiet" onClick={() => setPin(null)}>Clear pin</button>
          </div>
        )}
      </div>

      {!running && !storyOn && (
        <div className={`drive-start-panel ${worldState.status === 'error' ? 'has-error' : ''}`} role="status" aria-live="polite">
          <span>{statusMessage}</span>
          {worldState.status === 'ready' && (
            <p><kbd>W</kbd> accelerate <i /> <kbd>A</kbd> steer left <i /> <kbd>D</kbd> steer right <i /> <kbd>S</kbd> brake <i /> <kbd>F</kbd> forward <i /> <kbd>R</kbd> reverse <i /> <kbd>H</kbd> horn <i /> <kbd>L</kbd> headlights <i /> <kbd>←</kbd><kbd>→</kbd> indicators <i /> <kbd>E</kbd> walk <i /> <kbd>Q</kbd> shop / sleep / refuel <i /> <kbd>C</kbd> camera <i /> <kbd>Drag</kbd> look around</p>
          )}
          {worldState.status === 'error'
            ? <button type="button" onClick={retryWorld}><RotateCcw size={15} />Retry map loading</button>
            : <button type="button" onClick={() => startDrive()} disabled={worldState.status !== 'ready' || (isTouch && portrait)}><RotateCcw size={15} />Play now</button>}
          {/* the story is there for anyone who wants it, but never stands between you and the game */}
          {worldState.status !== 'error' && (
            <button type="button" className="drive-start-secondary" onClick={watchStory} disabled={worldState.status !== 'ready' || (isTouch && portrait)}>
              {econRef.current?.state.storySeen ? 'Watch the story again' : 'Watch story'}
            </button>
          )}
        </div>
      )}
      {running && isTouch && !onFoot && (
        <div className="drive-ind-buttons" aria-label="Indicators">
          {[['left', '◀', 'Left indicator'], ['right', '▶', 'Right indicator']].map(([dir, glyph, label]) => (
            <button key={dir} type="button" className={`drive-ind-button is-${dir}${indicator === dir ? ' is-on' : ''}`}
              aria-label={label} aria-pressed={indicator === dir} onClick={() => toggleIndicator(dir)}
            >{glyph}</button>
          ))}
        </div>
      )}
      {running && isTouch && (() => {
        // driving: Brake, the F/R lever, Accelerate. Walking: Backward, Jump, Forward (tap Forward
        // twice and hold to run)
        const pedal = (key, letter, label, cls) => (
          <button key={key} type="button" className={`drive-pedal ${cls}`} aria-label={label}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId)
              if (key === 'w' && onFoot) {
                const t = performance.now()
                if (t - lastForwardTapRef.current < 350) keysRef.current.add('shift')
                lastForwardTapRef.current = t
              }
              setKeyPressed(key, true)
            }}
            onPointerUp={() => { setKeyPressed(key, false); if (key === 'w') keysRef.current.delete('shift') }}
            onPointerCancel={() => { setKeyPressed(key, false); if (key === 'w') keysRef.current.delete('shift') }}
            onLostPointerCapture={() => { setKeyPressed(key, false); if (key === 'w') keysRef.current.delete('shift') }}
            onContextMenu={(event) => event.preventDefault()}
          ><span>{letter}</span><small>{label}</small></button>
        )
        return (
          <div className={`drive-pedals${onFoot ? ' is-walking' : ''}`} aria-label={onFoot ? 'Walking' : 'Pedals'}>
            <div className="drive-pedal-group">
              {onFoot ? pedal('s', '↓', 'Backward', 'is-brake') : pedal('s', 'B', 'Brake', 'is-brake')}
              {onFoot ? (
                <button type="button" className="drive-pedal is-jump" aria-label="Jump"
                  onPointerDown={() => jumpWalker(footRef.current.walker, keysRef.current)}
                  onContextMenu={(event) => event.preventDefault()}
                ><span>⤒</span><small>Jump</small></button>
              ) : (
                <button type="button" className={`drive-gear-lever is-${gear === 'R' ? 'r' : 'f'}`}
                  aria-label={gear === 'R' ? 'In reverse: tap for forward' : 'In forward: tap for reverse'}
                  onClick={() => selectGear(gear === 'R' ? 'F' : 'R')}
                  onContextMenu={(event) => event.preventDefault()}
                ><b>F</b><span className="drive-gear-slot"><i /></span><b>R</b></button>
              )}
            </div>
            {onFoot ? pedal('w', '↑', 'Forward', 'is-accelerator') : pedal('w', 'A', 'Accelerate', 'is-accelerator')}
          </div>
        )
      })()}
      {running && isTouch && tilt === 'unavailable' && (
        // no motion sensor (or permission refused): steer with on-screen arrows instead
        <div className="drive-steer-fallback" aria-label="Steering">
          {[['a', '‹', 'Steer left'], ['d', '›', 'Steer right']].map(([key, glyph, label]) => (
            <button key={key} type="button" aria-label={label}
              onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); setKeyPressed(key, true) }}
              onPointerUp={() => setKeyPressed(key, false)}
              onPointerCancel={() => setKeyPressed(key, false)}
              onLostPointerCapture={() => setKeyPressed(key, false)}
            >{glyph}</button>
          ))}
        </div>
      )}
      {running && isTouch && tilt === 'on' && tiltHint && <div className="drive-tilt-hint" role="status">{onFoot ? 'Tilt or turn your phone to turn' : 'Tilt your phone to steer'}</div>}
      <div className="drive-game-footer">
        <button type="button" onClick={stopDrive}>Exit drive</button>
      </div>
    </section>
  )
}

export default HomeDrivingGame
