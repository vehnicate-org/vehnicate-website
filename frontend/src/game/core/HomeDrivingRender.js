// Canvas renderer for the first-person driving view.
//
// Everything is drawn as world-space polygons that are clipped against the camera's near plane
// before projection. The camera has a yaw/pitch "look" offset, an eye height that follows the car
// over flyovers, and the whole scene is lit by a time-of-day model (sky, tint, haze, sun/moon,
// stars, street lamps, window lights and headlights).

import { signalTiming } from './HomeDrivingWorld'
import { CANOPY_Y0, CANOPY_Y1 } from './driveTolls'
import { PED_DRAWN, VEHICLE_DRAWN } from './HomeDrivingTraffic'
import { depthGrey } from '../render3d/Composite'
import { BAYS, HALL, PARTS, inHall } from './garageHall'

const EYE_HEIGHT = 1.25 // a driver sitting in a car
const NEAR = 0.6
const BUILDING_DISTANCE = 300
const TREE_DISTANCE = 150
const WINDOW_DISTANCE = 90
const EDGE_DISTANCE = 120
const DASH_DISTANCE = 150
const BUMP_DISTANCE = 130
const MARKING_DISTANCE = 120
const POTHOLE_DISTANCE = 85
const LAMP_DISTANCE = 150
const SIGNAL_DISTANCE = 140
const DECK_DISTANCE = 260
const BARRIER_DISTANCE = 110
const SIGN_DISTANCE = 75
const AREA_ORDER = { residential: 0, commercial: 0, industrial: 0, farm: 1, grass: 2, scrub: 3, forest: 4, sand: 5, water: 6 }

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const lerp = (a, b, t) => a + (b - a) * t
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
const roadDistance = (priority) => (priority <= 1 ? 130 : priority === 2 ? 190 : 280)
// RANGE: how much further than usual this frame draws (the story's drone shots see the city)
let RANGE = 1
const fogFactor = (distance) => clamp((distance / RANGE - 70) / 230, 0, 0.8)
const wrapAngle = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle))

/* ------------------------------------------------------------------ time of day */

const NIGHT = { night: 1, tint: [0.2, 0.25, 0.42], top: [8, 12, 28], mid: [14, 20, 40], bot: [28, 36, 58], haze: [30, 38, 60] }
const KEYS = [
  { h: 0, ...NIGHT },
  { h: 5, ...NIGHT },
  { h: 6.2, night: 0.65, tint: [0.62, 0.55, 0.62], top: [70, 92, 138], mid: [190, 150, 140], bot: [236, 170, 120], haze: [210, 170, 150] },
  { h: 7.5, night: 0.1, tint: [1.0, 0.93, 0.84], top: [130, 176, 210], mid: [222, 224, 214], bot: [240, 206, 170], haze: [225, 214, 196] },
  { h: 10, night: 0, tint: [1.0, 1.0, 0.98], top: [100, 164, 208], mid: [196, 224, 230], bot: [222, 232, 226], haze: [208, 222, 218] },
  { h: 13, night: 0, tint: [1.05, 1.04, 1.0], top: [84, 152, 204], mid: [186, 216, 230], bot: [220, 232, 230], haze: [210, 224, 222] },
  { h: 16.5, night: 0, tint: [1.04, 0.98, 0.88], top: [104, 160, 200], mid: [212, 222, 220], bot: [236, 224, 196], haze: [226, 218, 196] },
  { h: 18.1, night: 0.15, tint: [1.12, 0.88, 0.68], top: [92, 120, 170], mid: [240, 170, 120], bot: [250, 150, 90], haze: [238, 176, 128] },
  { h: 19, night: 0.6, tint: [0.62, 0.5, 0.62], top: [36, 46, 92], mid: [120, 86, 110], bot: [210, 110, 80], haze: [150, 100, 110] },
  { h: 20.2, ...NIGHT },
  { h: 24, ...NIGHT },
]

let LIGHT = null

function computeLight(hours) {
  const h = ((hours % 24) + 24) % 24
  let i = 0
  while (i < KEYS.length - 2 && h >= KEYS[i + 1].h) i += 1
  const a = KEYS[i]
  const b = KEYS[i + 1]
  const t = clamp((h - a.h) / (b.h - a.h), 0, 1)
  const night = lerp(a.night, b.night, t)
  const late = h >= 1 && h < 5.5
  return {
    hours: h,
    night,
    tint: lerp3(a.tint, b.tint, t),
    top: lerp3(a.top, b.top, t),
    mid: lerp3(a.mid, b.mid, t),
    bot: lerp3(a.bot, b.bot, t),
    haze: lerp3(a.haze, b.haze, t),
    windowLit: night * (late ? 0.15 : 0.5),
    ...sunFor(h),
  }
}

// Where the sun is (same path the sky draws it on): a world-space unit vector towards it, and
// how strongly it lights things (0 below the horizon, full once it's clear of the haze).
function sunFor(h) {
  const bearing = Math.PI / 2 + (Math.PI * (h - 6)) / 12
  const elevation = 1.2 * Math.sin((Math.PI * (h - 6)) / 12)
  const ce = Math.cos(elevation)
  const sun = [Math.sin(bearing) * ce, Math.sin(elevation), Math.cos(bearing) * ce]
  const day = clamp((elevation + 0.02) / 0.22, 0, 1)
  // shadow cast per metre of height (long at dawn and dusk, capped so they stay sane)
  const up = Math.max(sun[1], 0.12)
  let sx = -sun[0] / up
  let sz = -sun[2] / up
  const len = Math.hypot(sx, sz)
  if (len > 4.5) { sx *= 4.5 / len; sz *= 4.5 / len }
  return { sun, sunBearing: bearing, sunElevation: elevation, day, shadowX: sx, shadowZ: sz }
}

// Brightness of a surface with normal n: soft skylight everywhere, plus direct sun on the faces
// that turn towards it. Faces away from the sun sit in shade, which is what gives shape.
function sunK(nx, ny, nz) {
  const L = LIGHT
  const direct = Math.max(0, nx * L.sun[0] + ny * L.sun[1] + nz * L.sun[2]) * L.day
  return 0.56 + 0.08 * Math.max(0, ny) + 0.55 * direct + 0.1 * (1 - L.day)
}
const sunlit = (rgb, n) => {
  const k = sunK(n[0], n[1], n[2])
  return [Math.min(255, rgb[0] * k), Math.min(255, rgb[1] * k), Math.min(255, rgb[2] * k)]
}

// raw = skip the time-of-day tint (for things that emit their own light)
function css(rgb, fog, raw) {
  const tr = raw ? 1 : LIGHT.tint[0]
  const tg = raw ? 1 : LIGHT.tint[1]
  const tb = raw ? 1 : LIGHT.tint[2]
  const r = rgb[0] * tr
  const g = rgb[1] * tg
  const b = rgb[2] * tb
  const H = LIGHT.haze
  return grade(r + (H[0] - r) * fog, g + (H[1] - g) * fog, b + (H[2] - b) * fog)
}
// the cinematic grade: more saturation and contrast, a little brighter
function grade(r, g, b) {
  const l = 0.299 * r + 0.587 * g + 0.114 * b
  const k = (v) => {
    const x = l + (v - l) * 1.3 // saturation
    return Math.max(0, Math.min(255, ((x - 128) * 1.13 + 128) * 1.03)) | 0 // contrast, brightness
  }
  return `rgb(${k(r)},${k(g)},${k(b)})`
}
const tinted = (rgb) => grade(rgb[0] * LIGHT.tint[0], rgb[1] * LIGHT.tint[1], rgb[2] * LIGHT.tint[2])

const STARS = (() => {
  let seed = 1234567
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return Array.from({ length: 110 }, () => ({ b: rand() * Math.PI * 2, e: 0.04 + rand() * 1.2, m: 0.4 + rand() * 0.6 }))
})()

/* ------------------------------------------------------------------ camera & polygons */

// Fair-weather cumulus over the city: each cloud is a cluster of soft puffs at a bearing and
// elevation, drifting slowly with the sea breeze.
const CLOUDS = (() => {
  let r = 4242
  const rnd = () => { r = (r * 1664525 + 1013904223) >>> 0; return r / 4294967296 }
  return Array.from({ length: 34 }, () => {
    const size = 0.05 + rnd() * 0.09
    return {
      b: rnd() * Math.PI * 2,
      e: 0.05 + rnd() ** 1.6 * 0.42,
      size,
      drift: 0.0012 + rnd() * 0.0016,
      puffs: Array.from({ length: 5 + Math.floor(rnd() * 5) }).map((_, i, all) => ({
        x: (i / Math.max(all.length - 1, 1) - 0.5) * 2.2 + (rnd() - 0.5) * 0.4,
        y: -rnd() * 0.55,
        r: 0.45 + rnd() * 0.45,
      })),
    }
  })
})()
let SKY_T = 0

const camBuf = []
const clipBuf = []
const scrX = []
const scrY = []
const quadBuf = new Array(12).fill(0)
const discBuf = new Array(24).fill(0)
const DISC_COS = Array.from({ length: 8 }, (_, i) => Math.cos((i / 8) * Math.PI * 2))
const DISC_SIN = Array.from({ length: 8 }, (_, i) => Math.sin((i / 8) * Math.PI * 2))
const ROUND_COS = Array.from({ length: 48 }, (_, i) => Math.cos((i / 48) * Math.PI * 2))
const ROUND_SIN = Array.from({ length: 48 }, (_, i) => Math.sin((i / 48) * Math.PI * 2))
const roundBuf = new Array(48 * 3).fill(0)
const P1 = { x: 0, y: 0, s: 0 }
const P2 = { x: 0, y: 0, s: 0 }
const P3 = { x: 0, y: 0, s: 0 }

function makeCamera(car, width, height, env) {
  const heading = car.heading + env.yaw + (env.shakeYaw || 0)
  const fx = -Math.sin(heading)
  const fz = Math.cos(heading)
  const focal = height * 0.9 * (env.zoom || 1)
  const pitch = clamp(env.pitch, -0.7, 0.7)
  // the driver's eye is in the right-hand seat, not the middle of the car
  // (env.seat: where the driver sits in your garage vehicle - an auto's driver sits in the middle)
  const seat = env.mirror || env.foot ? 0 : env.seat ? env.seat.side : 0.37
  const fwd = env.mirror || env.foot || !env.seat ? 0 : env.seat.fwd
  const rx0 = Math.cos(car.heading)
  const rz0 = Math.sin(car.heading)
  const fx0 = -Math.sin(car.heading)
  const fz0 = Math.cos(car.heading)
  return {
    x: car.x + rx0 * seat + fx0 * fwd, z: car.z + rz0 * seat + fz0 * fwd,
    eye: car.y + (env.foot ? 1.62 : env.seat && !env.mirror ? env.seat.eye : EYE_HEIGHT) + (env.heave || 0), fx, fz, rx: fz, rz: -fx,
    focal, width, height, halfW: width / 2, horizon: height * 0.38 + focal * Math.tan(pitch) + (env.shakeY || 0),
    tanHalf: (width / 2 / focal) * 1.15, bearing: -heading,
  }
}

function inView(cam, x, z, rad) {
  const dx = x - cam.x
  const dz = z - cam.z
  const f = dx * cam.fx + dz * cam.fz
  if (f + rad < NEAR) return false
  const s = Math.abs(dx * cam.rx + dz * cam.rz)
  return s - rad <= Math.max(f, 0) * cam.tanHalf
}

function project(cam, x, y, z, out) {
  const dx = x - cam.x
  const dz = z - cam.z
  const cz = dx * cam.fx + dz * cam.fz
  if (cz < NEAR) return false
  out.s = cam.focal / cz
  out.x = cam.halfW + (dx * cam.rx + dz * cam.rz) * out.s
  out.y = cam.horizon - (y - cam.eye) * out.s
  return true
}

// pts: flat [x, y, z, ...] in world space.
function fillPoly(ctx, cam, pts, fill, stroke, path) {
  const n = pts.length / 3
  let m = 0
  for (let i = 0; i < n; i += 1) {
    const dx = pts[i * 3] - cam.x
    const dz = pts[i * 3 + 2] - cam.z
    camBuf[m++] = dx * cam.rx + dz * cam.rz
    camBuf[m++] = pts[i * 3 + 1] - cam.eye
    camBuf[m++] = dx * cam.fx + dz * cam.fz
  }
  let k = 0
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n
    const ax = camBuf[i * 3]; const ay = camBuf[i * 3 + 1]; const az = camBuf[i * 3 + 2]
    const bx = camBuf[j * 3]; const by = camBuf[j * 3 + 1]; const bz = camBuf[j * 3 + 2]
    const aIn = az >= NEAR
    const bIn = bz >= NEAR
    if (aIn) { clipBuf[k++] = ax; clipBuf[k++] = ay; clipBuf[k++] = az }
    if (aIn !== bIn) {
      const t = (NEAR - az) / (bz - az)
      clipBuf[k++] = ax + (bx - ax) * t
      clipBuf[k++] = ay + (by - ay) * t
      clipBuf[k++] = NEAR
    }
  }
  const count = k / 3
  if (count < 3) return false
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity
  for (let i = 0; i < count; i += 1) {
    const cz = clipBuf[i * 3 + 2]
    const sx = clamp(cam.halfW + (cam.focal * clipBuf[i * 3]) / cz, -30000, 30000)
    const sy = clamp(cam.horizon - (cam.focal * clipBuf[i * 3 + 1]) / cz, -30000, 30000)
    scrX[i] = sx
    scrY[i] = sy
    if (sx < minX) minX = sx
    if (sx > maxX) maxX = sx
    if (sy < minY) minY = sy
    if (sy > maxY) maxY = sy
  }
  if (maxX < 0 || minX > cam.width || maxY < 0 || minY > cam.height) return false
  if (path) {
    path.moveTo(scrX[0], scrY[0])
    for (let i = 1; i < count; i += 1) path.lineTo(scrX[i], scrY[i])
    path.closePath()
    if (!fill) return true
  }
  ctx.beginPath()
  ctx.moveTo(scrX[0], scrY[0])
  for (let i = 1; i < count; i += 1) ctx.lineTo(scrX[i], scrY[i])
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
  if (stroke) {
    ctx.strokeStyle = stroke
    ctx.lineWidth = 0.8
    ctx.stroke()
  }
  return true
}

function glow(ctx, x, y, radius, rgb, alpha) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius)
  g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`)
  g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`)
  ctx.fillStyle = g
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2)
}

/* ------------------------------------------------------------------ sky */

function bodyScreen(cam, bearing, elevation) {
  const diff = wrapAngle(bearing - cam.bearing)
  if (Math.abs(diff) > 1.3) return null
  return {
    x: cam.halfW + cam.focal * Math.tan(diff),
    y: cam.horizon - (cam.focal * Math.tan(elevation)) / Math.cos(diff),
  }
}

function drawSky(ctx, cam, width, height) {
  const hz = clamp(cam.horizon, 1, height - 1)
  const sky = ctx.createLinearGradient(0, 0, 0, hz)
  sky.addColorStop(0, `rgb(${LIGHT.top.map((c) => c | 0).join(',')})`)
  sky.addColorStop(0.62, `rgb(${LIGHT.mid.map((c) => c | 0).join(',')})`)
  sky.addColorStop(1, `rgb(${LIGHT.bot.map((c) => c | 0).join(',')})`)
  ctx.fillStyle = sky
  ctx.fillRect(-width * 0.1, -height * 0.1, width * 1.2, hz + 1 + height * 0.1)

  const night = LIGHT.night
  if (night > 0.35) {
    ctx.fillStyle = '#fff'
    STARS.forEach((star) => {
      const p = bodyScreen(cam, star.b, star.e)
      if (!p || p.y > cam.horizon - 2) return
      ctx.globalAlpha = clamp((night - 0.35) * 1.5, 0, 1) * star.m
      ctx.fillRect(p.x, p.y, 1.4, 1.4)
    })
    ctx.globalAlpha = 1
  }

  const sunBearing = LIGHT.sunBearing
  const sunElevation = LIGHT.sunElevation
  if (sunElevation > -0.08) {
    const p = bodyScreen(cam, sunBearing, Math.max(sunElevation, -0.05))
    if (p) {
      const low = 1 - clamp(sunElevation / 0.6, 0, 1)
      glow(ctx, p.x, p.y, cam.focal * (0.28 + low * 0.2), [255, 190 - low * 40, 120 - low * 50], 0.5 + low * 0.2)
      ctx.fillStyle = low > 0.5 ? 'rgb(255,214,160)' : 'rgb(255,247,222)'
      ctx.beginPath()
      ctx.arc(p.x, p.y, cam.focal * 0.032, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  drawClouds(ctx, cam)
  const moonElevation = -0.9 * sunElevation
  if (moonElevation > 0.03 && night > 0.4) {
    const p = bodyScreen(cam, sunBearing + Math.PI, moonElevation)
    if (p) {
      glow(ctx, p.x, p.y, cam.focal * 0.12, [190, 205, 235], 0.25 * night)
      ctx.fillStyle = 'rgb(236,238,226)'
      ctx.beginPath()
      ctx.arc(p.x, p.y, cam.focal * 0.022, 0, Math.PI * 2)
      ctx.fill()
    }
  }
}

// Each cloud is painted once into its own little canvas from dozens of soft, overlapping puffs:
// bright where the sun catches the tops, grey-blue and flat along the base, frayed at the edges.
// Repainted only when the light changes enough (dawn, noon, dusk) to need new colours.
const CLOUD_ART = { key: '', sprites: [] }
function cloudSprites() {
  const night = LIGHT.night
  const key = `${Math.round(LIGHT.hours * 2)}`
  if (CLOUD_ART.key === key) return CLOUD_ART.sprites
  CLOUD_ART.key = key
  if (typeof document === 'undefined') return []
  const lit = lerp3(lerp3([255, 252, 246], LIGHT.bot, 0.25), LIGHT.haze, night * 0.7)
  const shade = lerp3(lerp3([150, 160, 178], LIGHT.mid, 0.3), [40, 46, 70], night * 0.8)
  let r = 9091
  const rnd = () => { r = (r * 1664525 + 1013904223) >>> 0; return r / 4294967296 }
  CLOUD_ART.sprites = CLOUDS.map(() => {
    const W = 256
    const Hc = 128
    const c = texCanvas()
    c.width = W
    c.height = Hc
    const g = c.getContext('2d')
    const base = Hc * 0.78
    const puffs = Array.from({ length: 34 + Math.floor(rnd() * 20) }, () => {
      const x = W * (0.12 + rnd() * 0.76)
      const mid = 1 - Math.abs(x / W - 0.5) * 2 // taller in the middle
      return { x, y: base - Hc * (0.06 + rnd() * 0.5 * mid), rad: Hc * (0.1 + rnd() * 0.17) * (0.6 + mid * 0.6) }
    })
    const puff = (p, rgb, a, k = 1, dy = 0) => {
      const grad = g.createRadialGradient(p.x, p.y + dy, 0, p.x, p.y + dy, p.rad * k)
      grad.addColorStop(0, `rgba(${rgb.map((v) => v | 0).join(',')},${a})`)
      grad.addColorStop(0.55, `rgba(${rgb.map((v) => v | 0).join(',')},${a * 0.7})`)
      grad.addColorStop(1, `rgba(${rgb.map((v) => v | 0).join(',')},0)`)
      g.fillStyle = grad
      g.fillRect(p.x - p.rad * k, p.y + dy - p.rad * k, p.rad * 2 * k, p.rad * 2 * k)
    }
    puffs.forEach((p) => puff(p, shade, 0.55, 1.15, p.rad * 0.15))
    puffs.forEach((p) => puff(p, lerp3(shade, lit, 0.6), 0.5, 0.95, -p.rad * 0.05))
    puffs.forEach((p) => puff(p, lit, 0.55, 0.62, -p.rad * 0.28))
    // flat, soft base
    g.globalCompositeOperation = 'destination-in'
    const fade = g.createLinearGradient(0, base - Hc * 0.1, 0, base + Hc * 0.08)
    fade.addColorStop(0, 'rgba(0,0,0,1)')
    fade.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = fade
    g.fillRect(0, 0, W, Hc)
    g.globalCompositeOperation = 'source-over'
    return c
  })
  return CLOUD_ART.sprites
}

function drawClouds(ctx, cam) {
  const sprites = cloudSprites()
  if (!sprites.length) return
  const night = LIGHT.night
  const alpha = 0.95 - night * 0.6
  CLOUDS.forEach((cloud, i) => {
    const p = bodyScreen(cam, cloud.b + SKY_T * cloud.drift, cloud.e)
    if (!p || p.y > cam.horizon + 4) return
    // nearer the horizon a cloud is further away: smaller and flatter
    const w = cam.focal * cloud.size * (0.45 + cloud.e * 1.6) * 4.4
    const h = w * 0.5 * (0.55 + cloud.e * 0.7)
    ctx.globalAlpha = alpha * clamp((cam.horizon - p.y) / 30, 0, 1)
    ctx.drawImage(sprites[i], p.x - w / 2, p.y - h * 0.78, w, h)
  })
  ctx.globalAlpha = 1
}

function drawGround(ctx, cam, width, height) {
  const hz = clamp(cam.horizon, 0, height)
  const ground = ctx.createLinearGradient(0, hz, 0, height)
  // bare, dusty Chennai earth wherever nothing else covers the ground
  ground.addColorStop(0, css([186, 164, 136], 0.35))
  ground.addColorStop(0.24, tinted([164, 134, 100]))
  ground.addColorStop(1, tinted([146, 114, 82]))
  ctx.fillStyle = ground
  ctx.fillRect(-width * 0.1, hz, width * 1.2, height * 1.1 - hz)
  const tex = !cam.lite ? textures() : null
  if (tex && hz < height) {
    const path = new Path2D()
    path.rect(-width * 0.1, hz, width * 1.2, height * 1.1 - hz)
    groundTexture(ctx, cam, path, tex.dirt, 10, 70, 0.07, 1.05, 0.6)
  }
  drawHorizonHaze(ctx, height, width, hz)
}

// The band of haze where the ground meets the sky (also drawn over the 3D ground).
function drawHorizonHaze(ctx, height, width, hz) {
  const haze = ctx.createLinearGradient(0, hz - height * 0.09, 0, hz + height * 0.12)
  const H = LIGHT.haze.map((c) => c | 0).join(',')
  haze.addColorStop(0, `rgba(${H},0)`)
  haze.addColorStop(0.48, `rgba(${H},.5)`)
  haze.addColorStop(1, `rgba(${H},0)`)
  ctx.fillStyle = haze
  ctx.fillRect(0, hz - height * 0.09, width, height * 0.21)
}

/* ------------------------------------------------------------------ ground-level layers */

function segQuad(seg, half) {
  const ext = 0.2 // slight overlap so anti-aliasing never leaves hairline seams between segments
  const ax = seg.ax - seg.ux * ext
  const az = seg.az - seg.uz * ext
  const bx = seg.bx + seg.ux * ext
  const bz = seg.bz + seg.uz * ext
  const nx = seg.uz * half
  const nz = -seg.ux * half
  quadBuf[0] = ax - nx; quadBuf[1] = 0; quadBuf[2] = az - nz
  quadBuf[3] = bx - nx; quadBuf[4] = 0; quadBuf[5] = bz - nz
  quadBuf[6] = bx + nx; quadBuf[7] = 0; quadBuf[8] = bz + nz
  quadBuf[9] = ax + nx; quadBuf[10] = 0; quadBuf[11] = az + nz
  return quadBuf
}

function disc(x, z, r, y = 0) {
  for (let i = 0; i < 8; i += 1) {
    discBuf[i * 3] = x + DISC_COS[i] * r
    discBuf[i * 3 + 1] = y
    discBuf[i * 3 + 2] = z + DISC_SIN[i] * r
  }
  return discBuf
}

// A true-looking circle on the ground (48 sides), for light pools.
function roundDisc(x, z, r, y = 0) {
  for (let i = 0; i < 48; i += 1) {
    roundBuf[i * 3] = x + ROUND_COS[i] * r
    roundBuf[i * 3 + 1] = y
    roundBuf[i * 3 + 2] = z + ROUND_SIN[i] * r
  }
  return roundBuf
}

// Water texture, drawn once: tileable wave crests (bright, where the sky reflects) over troughs
// (dark), and a second sheet of small glints. Two sheets drifting different ways interfere, so
// the surface shimmers and moves like liquid instead of sitting there as a flat colour.
let WATER
function waterTextures() {
  if (WATER !== undefined) return WATER
  if (typeof document === 'undefined') { WATER = null; return WATER }
  const rnd = seeded(77031)
  const make = (draw) => {
    const c = texCanvas()
    c.width = 256
    c.height = 256
    draw(c.getContext('2d'))
    return c
  }
  const waves = make((g) => {
    for (let row = 0; row < 22; row += 1) {
      const y0 = (row / 22) * 256 + rnd() * 6
      const k1 = 1 + Math.floor(rnd() * 3) // whole waves across the tile, so it tiles
      const k2 = 3 + Math.floor(rnd() * 4)
      const a1 = 2 + rnd() * 4
      const a2 = 0.6 + rnd() * 1.4
      const p1 = rnd() * 6.28
      const p2 = rnd() * 6.28
      const line = (dy, style, width) => {
        g.beginPath()
        for (let x = 0; x <= 256; x += 4) {
          const y = y0 + dy + Math.sin((x / 256) * 6.283 * k1 + p1) * a1 + Math.sin((x / 256) * 6.283 * k2 + p2) * a2
          if (x === 0) g.moveTo(x, y); else g.lineTo(x, y)
        }
        g.strokeStyle = style
        g.lineWidth = width
        g.stroke()
      }
      line(4, 'rgba(10,40,60,0.32)', 3.2) // the trough behind each crest
      line(0, `rgba(235,248,255,${0.28 + rnd() * 0.3})`, 1.3) // the crest catching the sky
    }
  })
  const glints = make((g) => {
    for (let i = 0; i < 70; i += 1) {
      const x = rnd() * 256
      const y = rnd() * 256
      const w = 2 + rnd() * 7
      g.fillStyle = `rgba(255,255,250,${0.35 + rnd() * 0.55})`
      ;[0, -256, 256].forEach((ox) => [0, -256, 256].forEach((oy) => {
        g.beginPath()
        g.ellipse(x + ox, y + oy, w, 0.9, 0, 0, 6.283)
        g.fill()
      }))
    }
  })
  WATER = { waves, glints }
  return WATER
}

// Paints moving water into a path of water polygons already filled with the base colour.
function waterSurface(ctx, cam, path) {
  if (cam.lite || !path) return
  const tex = waterTextures()
  if (!tex) return
  const t = SKY_T
  const day = clamp((LIGHT.tint[0] + LIGHT.tint[1] + LIGHT.tint[2]) / 3, 0.25, 1)
  // a drifting camera only moves the texture (the clip and the horizon stay where they are)
  const drift = (dx, dz) => ({ ...cam, x: cam.x - dx, z: cam.z - dz })
  groundTexture(ctx, drift(t * 0.55, t * 0.22), path, tex.waves, 7, 160, 0.75 * day, 1.12)
  groundTexture(ctx, drift(-t * 0.35, t * 0.48), path, tex.waves, 4.3, 90, 0.55 * day, 1.12)
  // glints flicker as the two sheets slide over each other
  const flicker = 0.6 + 0.4 * Math.sin(t * 2.3)
  groundTexture(ctx, drift(t * 0.9, -t * 0.3), path, tex.glints, 5.5, 70, 0.5 * day * flicker, 1.12)
  groundTexture(ctx, drift(-t * 0.7, -t * 0.65), path, tex.glints, 3.1, 45, 0.45 * day * (1.6 - flicker), 1.12)
  // far out the water reflects the sky: lighter towards the horizon
  ctx.save()
  ctx.clip(path)
  const grad = ctx.createLinearGradient(0, cam.horizon, 0, cam.horizon + cam.height * 0.25)
  const sky = LIGHT.haze
  grad.addColorStop(0, `rgba(${sky[0] | 0},${sky[1] | 0},${sky[2] | 0},0.55)`)
  grad.addColorStop(1, `rgba(${sky[0] | 0},${sky[1] | 0},${sky[2] | 0},0)`)
  ctx.fillStyle = grad
  ctx.fillRect(0, cam.horizon - 4, cam.width, cam.height * 0.25 + 4)
  ctx.restore()
}

// The sea: every coastline segment pushed out to the right (OSM puts the water on the right).
function drawSea(ctx, cam, world) {
  const fill = css([60, 118, 150], 0.3)
  const path = new Path2D()
  let any = false
  world.grid.coast.query(cam.x, cam.z, 900).forEach((seg) => {
    const rx = seg.uz * 4000
    const rz = -seg.ux * 4000
    quadBuf[0] = seg.ax; quadBuf[1] = 0; quadBuf[2] = seg.az
    quadBuf[3] = seg.bx; quadBuf[4] = 0; quadBuf[5] = seg.bz
    quadBuf[6] = seg.bx + rx; quadBuf[7] = 0; quadBuf[8] = seg.bz + rz
    quadBuf[9] = seg.ax + rx; quadBuf[10] = 0; quadBuf[11] = seg.az + rz
    if (fillPoly(ctx, cam, quadBuf, fill, null, path) !== false) any = true
  })
  if (any) waterSurface(ctx, cam, path)
}

function drawAreas(ctx, cam, world) {
  const water = new Path2D()
  let any = false
  world.grid.area.query(cam.x, cam.z, 320 * RANGE)
    .filter((area) => Math.hypot(area.x - cam.x, area.z - cam.z) - area.r < 320 * RANGE)
    .sort((a, b) => AREA_ORDER[a.kind] - AREA_ORDER[b.kind])
    .forEach((area) => {
      if (area.kind === 'water') {
        // lakes, tanks, rivers and canals: deeper blue, with the moving surface on top
        if (fillPoly(ctx, cam, area.flat, css([70, 128, 158], 0.12), null, water) !== false) any = true
        return
      }
      fillPoly(ctx, cam, area.flat, css(area.rgb, 0.12), null)
    })
  if (any) waterSurface(ctx, cam, water)
}

function drawRoads(ctx, cam, world, under3d = false) {
  if (under3d) {
    // the 3D layer has the surfaces and the painted lines: only the wear and kerbs go on top
    if (!cam.lite) drawRoadDetails(ctx, cam, world, true)
    return
  }
  const items = world.grid.road.query(cam.x, cam.z, 290 * RANGE).filter((item) => {
    const x = item.v ? item.x : item.mx
    const z = item.v ? item.z : item.mz
    if (Math.hypot(x - cam.x, z - cam.z) > roadDistance(item.road.priority) * RANGE) return false
    return inView(cam, x, z, item.v ? item.road.curb : item.len / 2 + item.road.curb)
  })
  items.sort((a, b) => a.road.priority - b.road.priority)

  const tex = cam.lite ? null : textures()
  const paint = (halfOf, rgbOf, path) => {
    items.forEach((item) => {
      const x = item.v ? item.x : item.mx
      const z = item.v ? item.z : item.mz
      const d = Math.hypot(x - cam.x, z - cam.z)
      const fog = fogFactor(d)
      const half = halfOf(item.road)
      const poly = item.v ? disc(item.x, item.z, half) : segQuad(item, half)
      fillPoly(ctx, cam, poly, css(rgbOf(item.road), fog), null, path && d < 90 ? path : null)
    })
  }
  const walkPath = tex ? new Path2D() : null
  const tarPath = tex ? new Path2D() : null
  paint((road) => road.curb, (road) => road.walkRgb, walkPath) // sidewalks / shoulders first
  // interlocking paver blocks on the footpaths, as on every Chennai main road
  if (tex) groundTexture(ctx, cam, walkPath, tex.paver, 2.4, 30, 0.75, 1.12)
  paint((road) => road.half, (road) => road.asphaltRgb, tarPath) // then asphalt over the top, so junctions merge
  // toll plazas: the carriageway widened into the toll lanes, in the road's own tarmac
  world.grid.toll?.query(cam.x, cam.z, 290 * RANGE).forEach((item) => {
    const d = Math.hypot(item.x - cam.x, item.z - cam.z)
    if (d - item.r > 290 * RANGE || !inView(cam, item.x, item.z, item.r)) return
    fillPoly(ctx, cam, item.p, css(item.rgb, fogFactor(d)), null, tarPath && d < 90 ? tarPath : null)
  })
  if (tex) {
    // the tar itself: big blotches of wear and repair far out, then grain and aggregate up close
    groundTexture(ctx, cam, tarPath, tex.blotch, 36, 110, 0.34, 1.2)
    groundTexture(ctx, cam, tarPath, tex.asphalt, 3.2, 40, 0.3, 1.1)
  }
  if (!cam.lite) drawRoadDetails(ctx, cam, world)

  world.grid.dash.query(cam.x, cam.z, DASH_DISTANCE).forEach((dash) => {
    const d = Math.hypot(dash.x - cam.x, dash.z - cam.z)
    if (d > DASH_DISTANCE || !inView(cam, dash.x, dash.z, 3)) return
    fillPoly(ctx, cam, dash.p, css([236, 233, 222], fogFactor(d)), null)
  })
  world.grid.marking.query(cam.x, cam.z, MARKING_DISTANCE).forEach((mark) => {
    const d = Math.hypot(mark.x - cam.x, mark.z - cam.z)
    if (d > MARKING_DISTANCE + (mark.r || 0) || !inView(cam, mark.x, mark.z, mark.r || 4)) return
    fillPoly(ctx, cam, mark.p, css(mark.rgb || [238, 236, 228], fogFactor(d)), null)
  })
}

/* ------------------------------------------------------------------ road surface */

// Small seeded random numbers, so the same stretch of road always has the same cracks.
const hash32 = (text) => {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}
const seeded = (seed) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Textures drawn once from seeded noise (no image files): tar grain with aggregate chips, broad
// blotches of wear and patching, paver blocks for footpaths, and plaster grain for walls.
let TEX
function textures() {
  if (TEX !== undefined) return TEX
  if (typeof document === 'undefined') { TEX = null; return TEX }
  const rnd = seeded(20240611)
  const canvas = (n) => {
    const c = texCanvas()
    c.width = n
    c.height = n
    return c
  }
  const speckle = (n, strength, bias = 0) => {
    const c = canvas(n)
    const g = c.getContext('2d')
    const img = g.createImageData(n, n)
    for (let i = 0; i < n * n; i += 1) {
      const v = (rnd() + rnd() + rnd()) / 3 - 0.5 + bias
      const light = v > 0
      img.data[i * 4] = light ? 235 : 8
      img.data[i * 4 + 1] = light ? 232 : 9
      img.data[i * 4 + 2] = light ? 224 : 10
      img.data[i * 4 + 3] = Math.min(255, Math.abs(v) * strength)
    }
    g.putImageData(img, 0, 0)
    return { c, g }
  }
  // tar: 3.2 m square. A coarse grain smoothed up (~4 cm), not per-pixel static: fine noise
  // shimmers like a dead TV channel as the eye moves; this reads as aggregate and stays calm.
  const asphalt = (() => {
    const small = speckle(72, 230)
    const c = canvas(256)
    const g = c.getContext('2d')
    g.imageSmoothingEnabled = true
    g.imageSmoothingQuality = 'high'
    g.drawImage(small.c, 0, 0, 256, 256)
    return { c, g }
  })()
  for (let i = 0; i < 420; i += 1) {
    const x = rnd() * 256
    const y = rnd() * 256
    const r = 1.2 + rnd() * 2
    asphalt.g.fillStyle = rnd() < 0.55 ? `rgba(226,220,206,${0.12 + rnd() * 0.2})` : `rgba(12,12,12,${0.12 + rnd() * 0.18})`
    asphalt.g.fillRect(x, y, r, r * (0.6 + rnd() * 0.8))
  }
  // broad wear: smooth value noise (periodic), lighter where it's worn and dusty, darker where oily
  const blotch = canvas(128)
  {
    const g = blotch.getContext('2d')
    const img = g.createImageData(128, 128)
    const N = 8
    const grid = Array.from({ length: N * N }, () => rnd())
    const at = (x, y) => grid[((y + N) % N) * N + ((x + N) % N)]
    const smooth = (t) => t * t * (3 - 2 * t)
    for (let y = 0; y < 128; y += 1) {
      for (let x = 0; x < 128; x += 1) {
        const gx = (x / 128) * N
        const gy = (y / 128) * N
        const ix = Math.floor(gx)
        const iy = Math.floor(gy)
        const fx = smooth(gx - ix)
        const fy = smooth(gy - iy)
        const v = lerp(lerp(at(ix, iy), at(ix + 1, iy), fx), lerp(at(ix, iy + 1), at(ix + 1, iy + 1), fx), fy) - 0.5
        const k = (y * 128 + x) * 4
        const light = v > 0
        img.data[k] = light ? 214 : 10
        img.data[k + 1] = light ? 206 : 12
        img.data[k + 2] = light ? 190 : 14
        img.data[k + 3] = Math.min(255, Math.abs(v) * 190)
      }
    }
    g.putImageData(img, 0, 0)
  }
  // pavers: 2.4 m square of 0.2 x 0.1 m bricks in herringbone-ish rows, grey with red bands
  const paver = canvas(192)
  {
    const g = paver.getContext('2d')
    g.fillStyle = 'rgb(118,112,104)'
    g.fillRect(0, 0, 192, 192)
    const bw = 16
    const bh = 8
    for (let row = 0; row < 192 / bh; row += 1) {
      const red = row % 8 === 3 || row % 8 === 4
      for (let col = -1; col < 192 / bw + 1; col += 1) {
        const x = col * bw + (row % 2 ? bw / 2 : 0)
        const t = rnd() * 22 - 11
        const base = red ? [168 + t, 92 + t * 0.5, 74 + t * 0.4] : [176 + t, 172 + t, 162 + t]
        g.fillStyle = `rgb(${base[0] | 0},${base[1] | 0},${base[2] | 0})`
        g.fillRect(x + 1, row * bh + 1, bw - 2, bh - 2)
      }
    }
    for (let i = 0; i < 260; i += 1) {
      g.fillStyle = `rgba(40,36,30,${rnd() * 0.18})`
      g.fillRect(rnd() * 192, rnd() * 192, 2 + rnd() * 10, 1 + rnd() * 6)
    }
  }
  const plaster = speckle(128, 200, 0.02)
  // bare earth: brown mud with brown noise in it - several octaves of smooth noise (big damp
  // patches down to grain), all in shades of the same brown, plus a few soft brown stones.
  // No bright or coloured specks: those shimmer like glitter once the texture is far away.
  const dirt = canvas(256)
  {
    const g = dirt.getContext('2d')
    const img = g.createImageData(256, 256)
    const octave = (N) => {
      const grid = Array.from({ length: N * N }, () => rnd())
      const at = (x, y) => grid[((y + N) % N) * N + ((x + N) % N)]
      const smooth = (t) => t * t * (3 - 2 * t)
      return (x, y) => {
        const gx = (x / 256) * N
        const gy = (y / 256) * N
        const ix = Math.floor(gx)
        const iy = Math.floor(gy)
        const fx = smooth(gx - ix)
        const fy = smooth(gy - iy)
        return lerp(lerp(at(ix, iy), at(ix + 1, iy), fx), lerp(at(ix, iy + 1), at(ix + 1, iy + 1), fx), fy)
      }
    }
    const o = [octave(4), octave(8), octave(16), octave(32), octave(64)]
    const w = [0.34, 0.26, 0.18, 0.13, 0.09]
    for (let y = 0; y < 256; y += 1) {
      for (let x = 0; x < 256; x += 1) {
        let v = 0
        for (let k = 0; k < 5; k += 1) v += o[k](x, y) * w[k]
        const damp = clamp((0.42 - o[0](x + 37, y + 91)) * 2.2, 0, 1) // darker, wetter patches
        const k = (0.5 + (v - 0.5) * 1.6) * (1 - damp * 0.35)
        const i = (y * 256 + x) * 4
        img.data[i] = clamp(255 * k, 0, 255)
        img.data[i + 1] = clamp(255 * k, 0, 255)
        img.data[i + 2] = clamp(255 * k, 0, 255)
        img.data[i + 3] = 255
      }
    }
    g.putImageData(img, 0, 0)
    for (let i = 0; i < 160; i += 1) { // soft stones and clods, brown on brown
      const x = rnd() * 256
      const y = rnd() * 256
      const r = 1.2 + rnd() * 3.2
      const k = 0.7 + rnd() * 0.45
      const grad = g.createRadialGradient(x, y, 0, x, y, r)
      grad.addColorStop(0, `rgba(${(150 * k) | 0},${(150 * k) | 0},${(150 * k) | 0},0.7)`)
      grad.addColorStop(1, `rgba(${(150 * k) | 0},${(150 * k) | 0},${(150 * k) | 0},0)`)
      g.fillStyle = grad
      g.fillRect(x - r, y - r, r * 2, r * 2)
    }
  }
  // foliage: overlapping leaves, light on top and dark underneath (tinted by the tree's colour)
  const leaves = canvas(96)
  {
    const g = leaves.getContext('2d')
    for (let i = 0; i < 900; i += 1) {
      const x = rnd() * 96
      const y = rnd() * 96
      const light = rnd()
      g.fillStyle = light < 0.45 ? `rgba(0,10,0,${0.25 + rnd() * 0.3})` : `rgba(255,255,220,${0.12 + rnd() * 0.22})`
      g.save()
      g.translate(x, y)
      g.rotate(rnd() * Math.PI)
      g.beginPath()
      g.ellipse(0, 0, 1.2 + rnd() * 2.2, 0.6 + rnd(), 0, 0, Math.PI * 2)
      g.fill()
      g.restore()
    }
  }
  TEX = {
    asphalt: asphalt.c, blotch, paver, plaster: plaster.c, dirt, leaves,
    patterns: new WeakMap(),
  }
  return TEX
}

function patternFor(ctx, image) {
  let map = TEX.patterns.get(ctx)
  if (!map) { map = new Map(); TEX.patterns.set(ctx, map) }
  let pattern = map.get(image)
  if (!pattern) { pattern = ctx.createPattern(image, 'repeat'); map.set(image, pattern) }
  return pattern
}

// Lays a texture flat on the ground (y = 0), inside `path`, out to maxDist metres. On a flat
// ground plane every screen row is one depth, so the picture is drawn in thin horizontal bands,
// each with the exact affine mapping for its depth: the texture stays put on the road as you
// drive instead of swimming. metres: size of one tile of the texture on the ground.
// Inside a band the sideways scale is taken at the band's middle depth, so a tall band shears the
// picture at its edges (and the shear slides about as you turn). step caps a band's depth in
// metres: thin bands near the eye, where the big features of a coarse texture are seen.
function groundTexture(ctx, cam, path, image, metres, maxDist, alpha, ratio, step = Infinity, minDist = 0) {
  if (!path || cam.eye < 0.3) return
  const pattern = patternFor(ctx, image)
  if (!pattern || !pattern.setTransform) return
  const H = cam.eye
  const bottom = cam.height
  if (bottom <= cam.horizon + 2) return
  let f0 = (H * cam.focal) / (bottom - cam.horizon)
  f0 = Math.max(f0, NEAR, minDist)
  const m = metres / image.width
  const fade0 = maxDist * 0.55
  ctx.save()
  ctx.clip(path)
  for (let f = f0, f1; f < maxDist; f = f1) {
    f1 = Math.min(f * ratio, f + Math.max(step, f * 0.035))
    const fb = Math.sqrt(f * f1)
    const yTop = cam.horizon + (H * cam.focal) / f1
    const yBot = cam.horizon + (H * cam.focal) / f
    if (yBot < 0) break
    const sb = cam.focal / fb
    const yb = cam.horizon + H * sb
    const k = (-H * cam.focal) / (fb * fb)
    const a = clamp(1 - (fb - fade0) / (maxDist - fade0), 0, 1) * alpha * (1 - fogFactor(fb))
    if (a <= 0.01) continue
    pattern.setTransform(new DOMMatrix([
      sb * cam.rx * m, k * cam.fx * m, sb * cam.rz * m, k * cam.fz * m,
      cam.halfW - sb * (cam.rx * cam.x + cam.rz * cam.z),
      yb - k * fb - k * (cam.fx * cam.x + cam.fz * cam.z),
    ]))
    ctx.globalAlpha = a
    ctx.fillStyle = pattern
    // each band covers whole rows from its rounded top to its rounded bottom: the next band starts
    // exactly where this one ends, so no row is painted twice (that drew faint lines)
    const r0 = Math.max(0, Math.round(yTop))
    const r1 = Math.min(cam.height, Math.round(yBot))
    if (r1 > r0) ctx.fillRect(-cam.width * 0.2, r0, cam.width * 1.4, r1 - r0)
  }
  ctx.restore()
}

// Everything painted on or worn into one stretch of road: tyre-polished wheel tracks, dust along
// the kerbs, repair patches, cracks, oil stains, manhole covers, cement slab joints, lane and edge
// lines and the black-and-white kerb stones. Worked out once per segment from its own seed.
function segDetails(world, seg) {
  if (seg.deco) return seg.deco
  const road = seg.road
  const rnd = seeded(hash32(`${road.id}:${seg.i}`))
  const polys = [] // [flat xyz, rgb, alpha, maxDistance]
  const lines = [] // [flat xz, width (m), rgb, alpha]
  const kerbs = []
  const pts = road.pts
  const s0 = pts[seg.i].s || 0
  // trim back from a junction so nothing is painted across the other road
  const trimAt = (node) => {
    if (!node || (world.nodeUse.get(node) || 0) < 2) return 0
    let w = 0
    ;(world.nodeRoads.get(node) || []).forEach(({ road: other }) => { if (other !== road) w = Math.max(w, other.half) })
    return w + 1.2
  }
  const t0 = trimAt(pts[seg.i].node)
  const t1 = seg.len - trimAt(pts[seg.i + 1].node)
  const nx = seg.uz
  const nz = -seg.ux
  const at = (u, l, y = 0.012) => [seg.ax + seg.ux * u + nx * l, y, seg.az + seg.uz * u + nz * l]
  const quad = (u0, u1, l0, l1, y = 0.012) => [...at(u0, l0, y), ...at(u1, l0, y), ...at(u1, l1, y), ...at(u0, l1, y)]
  const half = road.half
  const tar = !road.cement
  const minor = road.priority <= 2
  const base = road.asphaltRgb

  // lanes: where the lane lines go, from the centre outwards
  let inner = 0
  if (road.metroHalf) inner = road.metroHalf + 0.3
  else if (road.centerMedian) inner = 0.6
  const laneEdges = []
  if (road.oneway) {
    const n = Math.max(1, Math.round(road.width / 3.3))
    for (let k = 1; k < n; k += 1) laneEdges.push(-half + (k * road.width) / n)
  } else {
    const n = Math.max(1, Math.round((half - inner) / 3.3))
    for (let k = 1; k < n; k += 1) {
      const l = inner + (k * (half - inner)) / n
      laneEdges.push(l, -l)
    }
  }
  const laneCentres = []
  {
    const edges = road.oneway ? [-half, ...laneEdges, half] : [inner, ...laneEdges.filter((l) => l > 0), half]
    for (let k = 0; k < edges.length - 1; k += 1) {
      const c = (edges[k] + edges[k + 1]) / 2
      laneCentres.push(c)
      if (!road.oneway) laneCentres.push(-c)
    }
  }

  if (t1 - t0 > 0.5) {
    // wheel tracks: tyres polish two darker bands in every lane of a busy road
    if (tar && road.priority >= 3) {
      laneCentres.forEach((c) => {
        ;[-0.8, 0.8].forEach((o) => polys.push([quad(t0, t1, c + o - 0.28, c + o + 0.28, 0.006), [20, 22, 24], 0.1, 90]))
      })
    }
    // dust and sand blown against the kerbs
    if (!road.unpaved) {
      ;[1, -1].forEach((side) => {
        polys.push([quad(t0, t1, side * (half - 0.55), side * half, 0.007), road.walkRgb, tar ? 0.2 : 0.12, 80])
        polys.push([quad(t0, t1, side * (half - 0.35), side * half, 0.008), [196, 184, 160], 0.25, 60])
      })
    }
    // cement roads: slabs every 4 m with dark joints, and a joint down the middle
    if (road.cement) {
      for (let u = Math.ceil((s0 + t0) / 4) * 4 - s0; u < t1; u += 4) lines.push([[...at(u, -half).filter((_, i) => i !== 1), ...at(u, half).filter((_, i) => i !== 1)], 0.03, [70, 68, 64], 0.55])
      lines.push([[...at(t0, 0).filter((_, i) => i !== 1), ...at(t1, 0).filter((_, i) => i !== 1)], 0.025, [80, 78, 72], 0.45])
    }
    // lane lines (3 m dashes, 4.5 m gaps), a little faded on lesser roads
    if (!road.unpaved && road.priority >= 3) {
      const fade = road.priority >= 5 ? 0.9 : 0.6 + rnd() * 0.25
      laneEdges.forEach((l) => {
        for (let u = Math.ceil((s0 + t0) / 7.5) * 7.5 - s0; u < t1; u += 7.5) {
          const e = Math.min(t1, u + 3)
          if (e - Math.max(u, t0) > 0.4) polys.push([quad(Math.max(u, t0), e, l - 0.075, l + 0.075, 0.015), [236, 234, 224], fade, 120])
        }
      })
    }
    // solid edge lines on the main roads
    if (!road.unpaved && road.priority >= 4) {
      ;[1, -1].forEach((side) => polys.push([quad(t0, t1, side * (half - 0.42), side * (half - 0.28), 0.015), [236, 234, 224], 0.8, 120]))
    }
    // kerb stones painted black and white (yellow and black on some), a metre each, along every
    // paved main road (secondary and up); the same run is solid (DrivingWorld.kerbSpan)
    if (!road.unpaved && road.priority >= 3 && !road.elevated) {
      const yellow = hash32(`${road.id}:kerb`) % 4 === 0
      for (let u = Math.ceil(s0 + t0) - s0; u < t1 - 0.2; u += 1) {
        const k = Math.round(s0 + u) % 2
        const rgb = k ? [28, 28, 28] : yellow ? [232, 196, 50] : [228, 228, 218]
        kerbs.push([u, Math.min(t1, u + 1), rgb])
      }
    }
    // repair patches: fresh black tar or old grey, roughly cut rectangles
    const patchChance = (minor ? 0.55 : 0.3) * (road.smoothness === 'bad' || road.smoothness === 'very_bad' ? 1.8 : 1)
    for (let u = t0; u < t1 - 1; u += 22) {
      if (rnd() > patchChance || road.unpaved) continue
      const len = 1.2 + rnd() * 4
      const wid = 0.8 + rnd() * Math.min(2.4, half)
      const c = (rnd() * 2 - 1) * (half - wid / 2 - 0.3)
      const a = u + rnd() * 18
      const e = Math.min(t1, a + len)
      if (e - a < 0.5) continue
      const fresh = rnd() < 0.5
      const rgb = road.cement ? [92, 92, 90] : fresh ? scaled(base, 0.62) : mix(base, [150, 146, 136], 0.35)
      const j = () => (rnd() - 0.5) * 0.3
      polys.push([[...at(a + j(), c - wid / 2 + j(), 0.01), ...at(e + j(), c - wid / 2 + j(), 0.01), ...at(e + j(), c + wid / 2 + j(), 0.01), ...at(a + j(), c + wid / 2 + j(), 0.01)], rgb, 0.95, 70])
    }
    // cracks: long ones along the wheel tracks and lane edges, short ones across, and the odd
    // patch of crazed "alligator" cracking
    const crackChance = minor ? 0.8 : 0.45
    for (let u = t0; u < t1 - 1; u += 12) {
      if (rnd() > crackChance) continue
      const kind = rnd()
      const pts2 = []
      if (kind < 0.45) {
        let l = (rnd() * 2 - 1) * (half - 0.5)
        let a = u + rnd() * 8
        const n = 4 + Math.floor(rnd() * 6)
        for (let k = 0; k < n && a < t1; k += 1) {
          pts2.push(...at(a, l).filter((_, i) => i !== 1))
          a += 0.6 + rnd() * 1.4
          l = clamp(l + (rnd() - 0.5) * 0.35, -half + 0.2, half - 0.2)
        }
      } else if (kind < 0.8) {
        let a = u + rnd() * 8
        let l = -half * (0.2 + rnd() * 0.8)
        const end = half * (rnd() * 1.6 - 0.6)
        while (l < end && a < t1) {
          pts2.push(...at(a, l).filter((_, i) => i !== 1))
          l += 0.3 + rnd() * 0.7
          a += (rnd() - 0.5) * 0.4
        }
      } else {
        const ca = u + rnd() * 8
        const cl = (rnd() * 2 - 1) * (half - 1.2)
        for (let k = 0; k < 7; k += 1) {
          const net = []
          let a = ca + (rnd() - 0.5) * 1.6
          let l = cl + (rnd() - 0.5) * 1.6
          for (let q = 0; q < 4; q += 1) {
            if (a > t0 && a < t1) net.push(...at(a, l).filter((_, i) => i !== 1))
            a += (rnd() - 0.5) * 0.7
            l += (rnd() - 0.5) * 0.7
          }
          if (net.length >= 4) lines.push([net, 0.022, [24, 24, 24], 0.65])
        }
      }
      if (pts2.length >= 4) lines.push([pts2, 0.02 + rnd() * 0.025, [22, 22, 22], 0.7])
    }
    // oil drips down the middle of each lane, darkest where traffic waits
    if (road.priority >= 3 && tar) {
      for (let u = t0; u < t1 - 1; u += 9) {
        if (rnd() > 0.45 || !laneCentres.length) continue
        const c = laneCentres[Math.floor(rnd() * laneCentres.length)] + (rnd() - 0.5) * 0.5
        const a = u + rnd() * 8
        const len = 0.6 + rnd() * 1.6
        polys.push([quad(a, Math.min(t1, a + len), c - 0.25 - rnd() * 0.2, c + 0.25 + rnd() * 0.2, 0.009), [14, 14, 16], 0.22, 50])
      }
    }
    // manhole covers and drain gratings
    if (road.priority >= 2 && !road.unpaved) {
      for (let u = t0 + 5; u < t1 - 1; u += 45) {
        if (rnd() > 0.55) continue
        const a = u + rnd() * 30
        if (a > t1 - 1) continue
        const c = (rnd() * 2 - 1) * (half - 1)
        const ring = []
        const sunk = rnd() < 0.4
        for (let k = 0; k < 12; k += 1) {
          const ang = (k / 12) * Math.PI * 2
          ring.push(...at(a + Math.cos(ang) * 0.42, c + Math.sin(ang) * 0.42, 0.016))
        }
        polys.push([ring, sunk ? [44, 44, 44] : mix(base, [120, 116, 110], 0.5), 1, 45])
        const cover = []
        for (let k = 0; k < 12; k += 1) {
          const ang = (k / 12) * Math.PI * 2
          cover.push(...at(a + Math.cos(ang) * 0.33, c + Math.sin(ang) * 0.33, 0.018))
        }
        polys.push([cover, [58, 56, 52], 1, 45])
      }
    }
  }
  seg.deco = { polys, lines, kerbs, t0, t1 }
  return seg.deco
}

function drawRoadDetails(ctx, cam, world, kerbs3d = false) {
  const segs = world.grid.road.query(cam.x, cam.z, 95).filter((item) => (
    !item.v && !item.road.elevated && Math.hypot(item.mx - cam.x, item.mz - cam.z) - item.len / 2 < 90
    && inView(cam, item.mx, item.mz, item.len / 2 + item.road.curb)
  ))
  segs.sort((a, b) => a.road.priority - b.road.priority)
  const P = { x: 0, y: 0, s: 0 }
  segs.forEach((seg) => {
    const deco = segDetails(world, seg)
    const d = Math.max(0, Math.hypot(seg.mx - cam.x, seg.mz - cam.z) - seg.len / 2)
    const fog = fogFactor(d)
    deco.polys.forEach(([poly, rgb, alpha, reach]) => {
      if (d > reach) return
      ctx.globalAlpha = alpha * clamp((reach - d) / 15, 0, 1)
      fillPoly(ctx, cam, poly, css(rgb, fog), null)
    })
    ctx.globalAlpha = 1
    if (d < 45) {
      deco.lines.forEach(([line, w, rgb, alpha]) => {
        ctx.beginPath()
        let ok = 0
        let width = 0
        for (let i = 0; i < line.length; i += 2) {
          if (!project(cam, line[i], 0.014, line[i + 1], P)) { ok = 0; continue }
          if (ok) ctx.lineTo(P.x, P.y)
          else ctx.moveTo(P.x, P.y)
          ok += 1
          width = Math.max(width, w * P.s)
        }
        if (width < 0.35) return
        ctx.globalAlpha = alpha * clamp((45 - d) / 12, 0, 1)
        ctx.strokeStyle = css(rgb, fog)
        ctx.lineWidth = Math.min(width, 3)
        ctx.lineJoin = 'round'
        ctx.stroke()
      })
      ctx.globalAlpha = 1
    }
    // raised kerb stones: top and the face towards the road
    if (!kerbs3d && deco.kerbs.length && d < 55) {
      const half = seg.road.half
      const nx = seg.uz
      const nz = -seg.ux
      ;[1, -1].forEach((side) => {
        const camSide = ((cam.x - seg.ax) * nx + (cam.z - seg.az) * nz) * side
        const gaps = world.kerbGaps(seg).filter((g) => g.side === side)
        deco.kerbs.forEach(([u0, u1, rgb]) => {
          if (gaps.some((g) => u1 > g.t0 && u0 < g.t1)) return // a driveway
          const l0 = side * half
          const l1 = side * (half + 0.22)
          const x0 = seg.ax + seg.ux * u0
          const z0 = seg.az + seg.uz * u0
          const x1 = seg.ax + seg.ux * u1
          const z1 = seg.az + seg.uz * u1
          if (camSide < half) {
            quadBuf[0] = x0 + nx * l0; quadBuf[1] = 0; quadBuf[2] = z0 + nz * l0
            quadBuf[3] = x1 + nx * l0; quadBuf[4] = 0; quadBuf[5] = z1 + nz * l0
            quadBuf[6] = x1 + nx * l0; quadBuf[7] = 0.16; quadBuf[8] = z1 + nz * l0
            quadBuf[9] = x0 + nx * l0; quadBuf[10] = 0.16; quadBuf[11] = z0 + nz * l0
            fillPoly(ctx, cam, quadBuf, css(scaled(rgb, 0.85), fog), null)
          }
          quadBuf[0] = x0 + nx * l0; quadBuf[1] = 0.16; quadBuf[2] = z0 + nz * l0
          quadBuf[3] = x1 + nx * l0; quadBuf[4] = 0.16; quadBuf[5] = z1 + nz * l0
          quadBuf[6] = x1 + nx * l1; quadBuf[7] = 0.16; quadBuf[8] = z1 + nz * l1
          quadBuf[9] = x0 + nx * l1; quadBuf[10] = 0.16; quadBuf[11] = z0 + nz * l1
          fillPoly(ctx, cam, quadBuf, css(rgb, fog), null)
        })
      })
    }
  })
}

const quadPot = []
function drawPotholes(ctx, cam, world) {
  world.grid.pothole.query(cam.x, cam.z, POTHOLE_DISTANCE).forEach((p) => {
    const d = Math.hypot(p.x - cam.x, p.z - cam.z)
    if (d > POTHOLE_DISTANCE || !inView(cam, p.x, p.z, 2)) return
    const fog = fogFactor(d)
    // broken edge of the tar and loose gravel, the far inside wall (lit), then the dark hole -
    // pulled towards the camera so the near lip hides part of it, as a real hole would
    fillPoly(ctx, cam, p.rim, css([104, 98, 88], fog), null)
    fillPoly(ctx, cam, p.inner, css([66, 58, 48], fog), null)
    if (!p.deep) {
      p.deep = p.inner.map((v, i) => {
        if (i % 3 === 1) return 0.025
        const c = i % 3 === 0 ? p.x : p.z
        return c + (v - c) * 0.78
      })
    }
    const tx = cam.x - p.x
    const tz = cam.z - p.z
    const tl = Math.hypot(tx, tz) || 1
    const sx = (tx / tl) * p.r * 0.22
    const sz = (tz / tl) * p.r * 0.22
    for (let i = 0; i < p.deep.length; i += 3) {
      quadPot[i] = p.deep[i] + sx
      quadPot[i + 1] = 0.025
      quadPot[i + 2] = p.deep[i + 2] + sz
    }
    quadPot.length = p.deep.length
    const wet = (Math.round(p.x * 7 + p.z * 3) & 3) === 0
    fillPoly(ctx, cam, quadPot, wet ? css(mix([60, 66, 64], LIGHT.haze, 0.35), fog) : css([20, 18, 16], fog), null)
  })
}

function bumpQuad(b, u0, u1, s0, s1, y) {
  const corners = [[u0, s0], [u1, s0], [u1, s1], [u0, s1]]
  corners.forEach(([u, s], i) => {
    quadBuf[i * 3] = b.x + b.ux * u + b.rx * s
    quadBuf[i * 3 + 1] = y
    quadBuf[i * 3 + 2] = b.z + b.uz * u + b.rz * s
  })
  return quadBuf
}

function drawBumps(ctx, cam, world) {
  world.grid.bump.query(cam.x, cam.z, BUMP_DISTANCE).forEach((b) => {
    const d = Math.hypot(b.x - cam.x, b.z - cam.z)
    if (d > BUMP_DISTANCE || !inView(cam, b.x, b.z, b.hw + 1)) return
    const fog = fogFactor(d)
    if (b.worn) {
      // unpainted hump: dark asphalt with a slightly lighter ridge
      fillPoly(ctx, cam, bumpQuad(b, -0.7, 0.7, -b.hw, b.hw, 0), css([64, 66, 66], fog), null)
      fillPoly(ctx, cam, bumpQuad(b, -0.45, 0.45, -b.hw, b.hw, 0.13), css([82, 84, 83], fog), null)
      return
    }
    fillPoly(ctx, cam, bumpQuad(b, -0.62, 0.62, -b.hw, b.hw, 0), css([212, 210, 200], fog), null)
    const count = Math.max(2, Math.round((b.hw * 2) / 0.8))
    const step = (b.hw * 2) / count
    for (let i = 0; i < count; i += 1) {
      const rgb = i % 2 ? [26, 28, 30] : [244, 242, 234]
      fillPoly(ctx, cam, bumpQuad(b, -0.45, 0.45, -b.hw + i * step, -b.hw + (i + 1) * step, 0.14), css(rgb, fog), null)
    }
  })
}

const POOL_RINGS = [[11, 0.03, 186, 104], [9, 0.03, 190, 110], [7.2, 0.035, 196, 118], [5.5, 0.04, 200, 124], [3.9, 0.045, 206, 132], [2.4, 0.05, 212, 142]]

// Warm light pools under working street lamps, and the car's headlights (additive blending).
function drawNightLighting(ctx, cam, world, car, foot = false, layers = null, traffic = null) {
  const night = LIGHT.night
  if (night < 0.2) return
  // under the 3D layer the ground's own shader lights it (render3d/nightLights.js): one smooth
  // cone per headlight and a soft pool per lamp, so only where they are is worked out here
  if (layers?.night) { nightLightsFor3d(layers.night, cam, world, car, foot, traffic, night); return }
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  // soft round pools: stacked circles whose alphas add up to a smooth radial falloff
  const pool = (cx, cz, y, fade) => {
    POOL_RINGS.forEach(([radius, alpha, g, b]) => {
      fillPoly(ctx, cam, roundDisc(cx, cz, radius, y + 0.02), `rgba(255,${g},${b},${alpha * fade})`, null)
    })
  }
  const lampPools = (lamp) => {
    if (!lamp.lit) return
    const d = Math.hypot(lamp.x - cam.x, lamp.z - cam.z)
    if (d > 110 || !inView(cam, lamp.x, lamp.z, 12)) return
    const fade = (1 - d / 110) * night
    pool(lamp.x + lamp.ax * 3, lamp.z + lamp.az * 3, lamp.y, fade)
    if (lamp.twin) pool(lamp.x - lamp.ax * 3, lamp.z - lamp.az * 3, lamp.y, fade)
  }
  world.grid.lamp.query(cam.x, cam.z, 110).forEach(lampPools)
  world.grid.deckLamp.query(cam.x, cam.z, 110).forEach(lampPools)

  const fx = -Math.sin(car.heading)
  const fz = Math.cos(car.heading)
  const rx = fz
  const rz = -fx
  // a person on foot carries no headlights (the parked car is switched off too)
  const beam = foot ? 'off' : car.beam || 'low'
  if (beam !== 'off') {
    // Each lamp throws a fan of light that opens out in a V from the lamp itself: brightest
    // straight ahead and close in, fading towards the edges of the fan and with distance. The
    // fan is built from nested wedges (narrow ones on top of wide ones, so the alphas add up to
    // a soft falloff across it) cut into distance bands. Dipped beams spread wide and short and
    // lean a little to the left kerb (we drive on the left); main beams reach far and narrower.
    const high = beam === 'high'
    const reach = high ? 85 : 38
    const lean = high ? 0 : 0.05
    // many thin steps, so no edge between them shows
    const spread = high ? 0.42 : 0.56
    const wedges = [1, 0.84, 0.68, 0.53, 0.39, 0.26, 0.14].map((k) => [spread * k, 1 / 7])
    const bands = [[0, 0.08, 0.17], [0.08, 0.16, 0.16], [0.16, 0.26, 0.14], [0.26, 0.38, 0.115], [0.38, 0.52, 0.09], [0.52, 0.68, 0.065], [0.68, 0.84, 0.04], [0.84, 1, 0.02]]
    const y = car.y + 0.03
    const yaw = Math.atan2(fz, fx) // world angle of straight ahead (x east, z north)
    ;[-0.62, 0.62].forEach((side) => {
      const lx = car.x + fx * 1.9 + rx * side
      const lz = car.z + fz * 1.9 + rz * side
      wedges.forEach(([half, wa]) => {
        bands.forEach(([f0, f1, ba]) => {
          const d0 = Math.max(0.15, f0 * reach)
          const d1 = f1 * reach
          const steps = 10
          const poly = []
          for (let i = 0; i <= steps; i += 1) {
            const a = yaw + lean + half * (i / steps * 2 - 1)
            poly.push(lx + Math.cos(a) * d1, y, lz + Math.sin(a) * d1)
          }
          for (let i = steps; i >= 0; i -= 1) {
            const a = yaw + lean + half * (i / steps * 2 - 1)
            poly.push(lx + Math.cos(a) * d0, y, lz + Math.sin(a) * d0)
          }
          fillPoly(ctx, cam, poly, `rgba(255,236,190,${wa * ba * night * 1.3})`, null)
        })
      })
    })
  }
  ctx.restore()
}

// Headlights and lit street lamps near the camera, for the 3D ground's shader. Your two lamps
// (dipped: wide and short, leaning a little to the left kerb; main beam: long and narrower), then
// one beam each from the nearest vehicles coming with their lamps on, and the nearest lamps.
function nightLightsFor3d(out, cam, world, car, foot, traffic, night) {
  out.on = true
  const beam = foot ? 'off' : car.beam || 'low'
  if (beam !== 'off') {
    const fx = -Math.sin(car.heading)
    const fz = Math.cos(car.heading)
    const high = beam === 'high'
    const lean = high ? 0 : 0.05
    const a = Math.atan2(fz, fx) + lean
    ;[-0.62, 0.62].forEach((side) => {
      out.beams.push({
        x: car.x + fx * 1.9 + fz * side, y: car.y || 0, z: car.z + fz * 1.9 - fx * side,
        fx: Math.cos(a), fz: Math.sin(a), reach: high ? 85 : 40, half: high ? 0.36 : 0.52, k: (high ? 1.15 : 1.3) * night, // (brighter washed the road around the beam out to flat white)
      })
    })
  }
  if (traffic && night > 0.3) {
    const near = []
    traffic.vehicles.forEach((v) => {
      if (v.self || v.empty || v.parked) return
      const d = Math.hypot(v.x - cam.x, v.z - cam.z)
      if (d < 70) near.push([d, v])
    })
    near.sort((p, q) => p[0] - q[0])
    for (let i = 0; i < near.length && out.beams.length < 8; i += 1) {
      const v = near[i][1]
      const h = v.heading + (v.yaw || 0)
      const fx = -Math.sin(h)
      const fz = Math.cos(h)
      const front = (v.type?.len || 4) / 2
      out.beams.push({ x: v.x + fx * front, y: v.y || 0, z: v.z + fz * front, fx, fz, reach: v.kind === 'bike' ? 18 : 28, half: 0.5, k: 0.85 * night })
    }
  }
  const lamps = []
  const take = (lamp) => {
    if (!lamp.lit) return
    const d = Math.hypot(lamp.x - cam.x, lamp.z - cam.z)
    if (d > 110 || !inView(cam, lamp.x, lamp.z, 12)) return
    const k = (1 - d / 110) * night * 0.72
    lamps.push([d, { x: lamp.x + lamp.ax * 3, y: lamp.y || 0, z: lamp.z + lamp.az * 3, k }])
    if (lamp.twin) lamps.push([d, { x: lamp.x - lamp.ax * 3, y: lamp.y || 0, z: lamp.z - lamp.az * 3, k }])
  }
  world.grid.lamp.query(cam.x, cam.z, 110).forEach(take)
  world.grid.deckLamp.query(cam.x, cam.z, 110).forEach(take)
  lamps.sort((p, q) => p[0] - q[0])
  for (let i = 0; i < lamps.length && i < 24; i += 1) out.lamps.push(lamps[i][1])
}

/* ------------------------------------------------------------------ text painted on things */

// Paints text on a flat rectangle in the world (a signboard, a number plate, a bus side).
// corner(u, v) gives the world point u metres along and v metres up the board (W x H metres).
// The text always reads left to right, whichever side it is seen from.
// Where lettering goes: the objects layer's text is moved to the full-resolution text layer in the
// pixel-art look (set per frame by the renderer), so it stays readable
const TEXT = { ctx: null, objects: null }
const textCtx = (ctx) => (TEXT.ctx && ctx === TEXT.objects ? TEXT.ctx : ctx)

function boardText(ctx0, cam, corner, W, H, text, rgb, fog, weight = 700, minPx = 16) {
  const ctx = textCtx(ctx0)
  const a = corner(0, 0)
  const b = corner(W, 0)
  if (!project(cam, a[0], a[1], a[2], P1) || !project(cam, b[0], b[1], b[2], P2)) return
  const flip = P2.x < P1.x
  const l = flip ? { x: P2.x, y: P2.y } : { x: P1.x, y: P1.y }
  const r = flip ? { x: P1.x, y: P1.y } : { x: P2.x, y: P2.y }
  if (Math.hypot(r.x - l.x, r.y - l.y) < minPx) return
  const o = corner(flip ? W : 0, H)
  if (!project(cam, o[0], o[1], o[2], P3)) return
  const k = 100
  ctx.save()
  ctx.transform((r.x - l.x) / (W * k), (r.y - l.y) / (W * k), (l.x - P3.x) / (H * k), (l.y - P3.y) / (H * k), P3.x, P3.y)
  ctx.fillStyle = css(rgb, fog)
  ctx.font = `${weight} ${Math.round(H * k * 0.66)}px "Space Grotesk", Inter, system-ui, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, W * k / 2, H * k * 0.54, W * k * 0.92)
  ctx.restore()
}

/* ------------------------------------------------------------------ raised decks (bridges, flyovers) */

function poly4(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz) {
  return [ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz]
}

function drawDeck(ctx, cam, seg, distance) {
  const fog = fogFactor(distance)
  const half = seg.road.half
  const ext = 0.2
  const ax = seg.ax - seg.ux * ext
  const az = seg.az - seg.uz * ext
  const bx = seg.bx + seg.ux * ext
  const bz = seg.bz + seg.uz * ext
  const nx = seg.uz
  const nz = -seg.ux
  // the overlap is extended along the slope, so neighbouring pieces of a ramp meet flush
  const slope = (seg.yb - seg.ya) / Math.max(seg.len || Math.hypot(seg.bx - seg.ax, seg.bz - seg.az), 0.01)
  const YA = seg.ya - slope * ext
  const YB = seg.yb + slope * ext
  // whether the camera sees the deck's top: compare with the deck height right beside the
  // camera, not the segment's midpoint, or a long climbing segment flips faces part-way up
  const along = (cam.x - seg.ax) * seg.ux + (cam.z - seg.az) * seg.uz
  const yCam = seg.ya + slope * along
  // girder depth and parapet height follow the deck height at each end, so a ramp's sides
  // taper smoothly into the ground instead of stepping segment by segment
  const ga = clamp(YA * 0.6, 0, 1.3)
  const gb = clamp(YB * 0.6, 0, 1.3)
  const pa = clamp(YA * 0.8, 0, 0.9)
  const pb = clamp(YB * 0.8, 0, 0.9)
  const above = cam.eye > yCam + 0.05
  const concrete = [168, 166, 158]

  if (seg.pillar) {
    const p = seg.pillar
    fillPoly(ctx, cam, poly4(
      p.x - cam.rx * 0.6, 0, p.z - cam.rz * 0.6,
      p.x + cam.rx * 0.6, 0, p.z + cam.rz * 0.6,
      p.x + cam.rx * 0.6, p.y - 1, p.z + cam.rz * 0.6,
      p.x - cam.rx * 0.6, p.y - 1, p.z - cam.rz * 0.6,
    ), css([138, 136, 130], fog), null)
  }

  const edge = (offset, y0a, y0b, y1a, y1b, rgb) => {
    fillPoly(ctx, cam, poly4(
      ax + nx * offset, y0a, az + nz * offset,
      bx + nx * offset, y0b, bz + nz * offset,
      bx + nx * offset, y1b, bz + nz * offset,
      ax + nx * offset, y1a, az + nz * offset,
    ), css(rgb, fog), null)
  }
  const cap = (o, i) => fillPoly(ctx, cam, poly4(
    ax + nx * o, YA + pa, az + nz * o,
    bx + nx * o, YB + pb, bz + nz * o,
    bx + nx * i, YB + pb, bz + nz * i,
    ax + nx * i, YA + pa, az + nz * i,
  ), css([196, 194, 186], fog), null)

  // Each crash wall is decided on its own: from beside the bridge you see its outer face (down to
  // the girder), from on the deck you see its inner face. Choosing one "near side" per 4 m piece
  // flipped walls left/right along a curving ramp and drew outer faces over the road - stairs.
  const lateral = (cam.x - seg.ax) * nx + (cam.z - seg.az) * nz
  const walls = pa + pb > 0.05
  // per side: where the wall stands (halfway to a neighbouring carriageway) and whether it is
  // open (this deck merges with another there)
  const wallAt = (sign) => (seg.wall ? seg.wall[sign > 0 ? 1 : '-1'] : { offset: half, open: false })
  const outside = (sign) => sign * lateral > wallAt(sign).offset
  const median = seg.road.deckMedian && walls

  if (above) {
    // walls the camera is inside of: inner faces behind the road surface edge come first
    const tex = !cam.lite && distance < 45 ? textures() : null
    const surface = tex ? new Path2D() : null
    fillPoly(ctx, cam, poly4(
      ax - nx * half, YA, az - nz * half,
      bx - nx * half, YB, bz - nz * half,
      bx + nx * half, YB, bz + nz * half,
      ax + nx * half, YA, az + nz * half,
    ), css(seg.road.asphaltRgb, fog), null, surface)
    if (tex) {
      // the same tar grain as the roads below: laid on the deck's plane (its mid height), only
      // over the depths this piece covers
      const deckCam = { ...cam, eye: cam.eye - (YA + YB) / 2 }
      const reach = seg.len / 2 + half + 2
      const depth = (seg.mx - cam.x) * cam.fx + (seg.mz - cam.z) * cam.fz // along the view, as the bands are
      groundTexture(ctx, deckCam, surface, tex.blotch, 36, Math.min(110, depth + reach), 0.34, 1.2, Infinity, Math.max(0, depth - reach))
      groundTexture(ctx, deckCam, surface, tex.asphalt, 3.2, Math.min(40, depth + reach), 0.3, 1.1, Infinity, Math.max(0, depth - reach))
    }
    seg.dashes.forEach((dash) => fillPoly(ctx, cam, dash, css([236, 233, 222], fog), null))
    if (median) {
      // a striped New Jersey divider down the middle of a two-way deck
      drawJersey(ctx, cam, seg.ax, seg.ya, seg.az, seg.bx, seg.yb, seg.bz, distance)
    }
    if (walls) {
      ;[-1, 1].forEach((sign) => {
        const w = wallAt(sign)
        if (w.open || outside(sign)) return
        edge(sign * w.offset, YA, YB, YA + pa, YB + pb, [150, 148, 142]) // inner face
        cap(sign * w.offset, sign * (w.offset - 0.3))
      })
    }
  } else {
    fillPoly(ctx, cam, poly4(
      ax - nx * half, YA - ga, az - nz * half,
      bx - nx * half, YB - gb, bz - nz * half,
      bx + nx * half, YB - gb, bz + nz * half,
      ax + nx * half, YA - ga, az + nz * half,
    ), css([84, 84, 82], fog), null)
  }
  // outer faces of the walls the camera is beyond (girder plus wall, in concrete)
  ;[-1, 1].forEach((sign) => {
    const w = wallAt(sign)
    if (!outside(sign) || ga + gb + pa + pb <= 0.05) return
    if (w.open) {
      // merging into the next deck: only the girder edge shows
      if (!above && ga + gb > 0.05) edge(sign * half, YA - ga, YB - gb, YA, YB, concrete)
      return
    }
    // a divider shared with the next carriageway has no girder face of its own to show
    edge(sign * w.offset, w.offset < half - 0.05 ? YA : YA - ga, w.offset < half - 0.05 ? YB : YB - gb, YA + pa, YB + pb, concrete)
    if (above && walls) cap(sign * w.offset, sign * (w.offset - 0.3))
  })
}

/* ------------------------------------------------------------------ poles, signals, buildings, trees */

function drawLamp(ctx, cam, lamp, distance) {
  if (!project(cam, lamp.x, lamp.y, lamp.z, P1) || !project(cam, lamp.x, lamp.y + 7.5, lamp.z, P2)) return
  const fog = fogFactor(distance)
  ctx.strokeStyle = css([112, 116, 118], fog)
  ctx.lineWidth = Math.max(1, 0.14 * P1.s)
  ctx.beginPath()
  ctx.moveTo(P1.x, P1.y)
  ctx.lineTo(P2.x, P2.y)
  ctx.stroke()
  const on = lamp.lit && LIGHT.night > 0.2
  const arms = lamp.twin ? [1, -1] : [1]
  arms.forEach((sign) => {
    if (!project(cam, lamp.x + lamp.ax * 1.5 * sign, lamp.y + 7.6, lamp.z + lamp.az * 1.5 * sign, P3)) return
    ctx.strokeStyle = css([112, 116, 118], fog)
    ctx.lineWidth = Math.max(1, 0.08 * P1.s)
    ctx.beginPath()
    ctx.moveTo(P2.x, P2.y)
    ctx.lineTo(P3.x, P3.y)
    ctx.stroke()
    ctx.fillStyle = on ? css([255, 232, 180], 0, true) : css([190, 190, 184], fog)
    ctx.beginPath()
    ctx.ellipse(P3.x, P3.y, Math.max(1.2, 0.3 * P3.s), Math.max(0.8, 0.1 * P3.s), 0, 0, Math.PI * 2)
    ctx.fill()
    if (on) {
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      glow(ctx, P3.x, P3.y, clamp(2.4 * P3.s, 6, 70), [255, 205, 130], 0.75 * LIGHT.night * (1 - fog))
      ctx.restore()
    }
  })
}

const SIGNAL_COLORS = { red: [255, 52, 40], yellow: [255, 196, 40], green: [60, 236, 122] }

function drawSignal(ctx, cam, head, distance, seconds) {
  // the head faces away from the junction; only drivers on that side can see it
  if ((cam.x - head.x) * head.fx + (cam.z - head.z) * head.fz <= 0) return
  if (!project(cam, head.x, 0, head.z, P1) || !project(cam, head.x, 5.5, head.z, P2)) return
  const fog = fogFactor(distance)
  const { state, remaining } = signalTiming(head, seconds)
  ctx.strokeStyle = css([96, 100, 102], fog)
  ctx.lineWidth = Math.max(1, 0.16 * P1.s)
  ctx.beginPath()
  ctx.moveTo(P1.x, P1.y)
  ctx.lineTo(P2.x, P2.y)
  ctx.stroke()

  const w = 0.42 * P1.s
  const h = 1.15 * P1.s
  ctx.fillStyle = css([28, 30, 32], fog * 0.5)
  ctx.fillRect(P2.x - w / 2, P2.y - h * 0.1, w, h)
  const lamps = ['red', 'yellow', 'green']
  lamps.forEach((name, i) => {
    const cy = P2.y - h * 0.1 + h * (0.2 + i * 0.3)
    const lit = state === name
    ctx.fillStyle = lit ? css(SIGNAL_COLORS[name], 0, true) : css([46, 38, 38], fog * 0.4)
    ctx.beginPath()
    ctx.arc(P2.x, cy, Math.max(1.2, 0.13 * P1.s), 0, Math.PI * 2)
    ctx.fill()
    if (lit) {
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      glow(ctx, P2.x, cy, clamp(0.7 * P1.s * (1 + LIGHT.night), 5, 60), SIGNAL_COLORS[name], 0.8 * (1 - fog))
      ctx.restore()
    }
  })

  // countdown display under the lights, in the colour of the current light
  const bw = 0.62 * P1.s
  const bh = 0.42 * P1.s
  const bx = P2.x - bw / 2
  const by = P2.y - h * 0.1 + h + 0.08 * P1.s
  ctx.fillStyle = css([14, 15, 16], fog * 0.5)
  ctx.fillRect(bx, by, bw, bh)
  const size = 0.34 * P1.s
  if (size >= 4) {
    const text = String(Math.max(1, Math.ceil(remaining))).padStart(2, '0')
    ctx.save()
    const tc = textCtx(ctx)
    tc.save()
    tc.font = `700 ${size.toFixed(1)}px ui-monospace, "Cascadia Mono", Consolas, monospace`
    tc.textAlign = 'center'
    tc.textBaseline = 'middle'
    tc.fillStyle = css(SIGNAL_COLORS[state], fog * 0.6, true)
    tc.fillText(text, P2.x, by + bh * 0.55)
    tc.restore()
    if (LIGHT.night > 0.3) {
      ctx.globalCompositeOperation = 'lighter'
      glow(ctx, P2.x, by + bh / 2, bw, SIGNAL_COLORS[state], 0.25 * (1 - fog))
    }
    ctx.restore()
  }
}

// Median barrier piece: a low painted concrete kerb with a steel railing on top.
// A concrete New Jersey divider, painted in black and white bands, from A to B (base heights
// ay, by). Cross-section (half-width, height): a short upright toe, a slope out at the bottom,
// then nearly straight up to a narrow flat top - the shape of the barriers on Chennai's main
// roads and flyovers. The bands run on across pieces (they're laid out along the world line).
const JERSEY = [[0.3, 0], [0.3, 0.08], [0.16, 0.33], [0.1, 0.82]]
const JERSEY_FACES = [ // [profile point a, b, outward normal (sideways, up)]
  [0, 1, 1, 0],
  [1, 2, 0.87, 0.49],
  [2, 3, 0.99, 0.12],
]
const JERSEY_BAND = 0.5
const JERSEY_WHITE = [234, 234, 228]
const JERSEY_BLACK = [30, 30, 32]
function drawJersey(ctx, cam, ax, ay, az, bx, by, bz, distance) {
  const fog = fogFactor(distance)
  const len = Math.hypot(bx - ax, bz - az)
  if (len < 0.05) return
  const ux = (bx - ax) / len
  const uz = (bz - az) / len
  const nx = uz
  const nz = -ux
  const side = (cam.x - ax) * nx + (cam.z - az) * nz >= 0 ? 1 : -1
  const at = (t, lat, h) => {
    const y = ay + (by - ay) * (t / len)
    return [ax + ux * t + nx * lat * side, y + h, az + uz * t + nz * lat * side]
  }
  const quad = (t0, t1, l0, h0, l1, h1, rgb, n) => {
    const p = at(t0, l0, h0); const q = at(t1, l0, h0); const r = at(t1, l1, h1); const s = at(t0, l1, h1)
    fillPoly(ctx, cam, [...p, ...q, ...r, ...s], css(sunlit(rgb, n), fog), null)
  }
  // detail by distance: all three side faces near, one slab far
  const faces = distance < 40 ? JERSEY_FACES : distance < 110 ? [[0, 3, 0.96, 0.27]] : null
  const topY = JERSEY[3][1]
  const camAbove = cam.eye > Math.max(ay, by) + topY
  // where the black bands fall on this piece (fixed to the world, so they line up piece to piece)
  const start = ax * ux + az * uz
  const bands = []
  if (distance < 160) {
    const first = Math.floor(start / JERSEY_BAND)
    for (let k = first; k * JERSEY_BAND < start + len; k += 1) {
      if (((k % 2) + 2) % 2 !== 0) continue
      const t0 = Math.max(0, k * JERSEY_BAND - start)
      const t1 = Math.min(len, (k + 1) * JERSEY_BAND - start)
      if (t1 - t0 > 0.02) bands.push([t0, t1])
    }
  }
  const sideN = (s, up) => [nx * side * s, up, nz * side * s]
  if (!faces) {
    quad(0, len, 0.3, 0, 0.1, topY, [150, 150, 146], sideN(0.96, 0.27))
    return
  }
  faces.forEach(([i, j, s, up]) => {
    const n = sideN(s, up)
    const [l0, h0] = JERSEY[i]
    const [l1, h1] = JERSEY[j]
    quad(0, len, l0, h0, l1, h1, JERSEY_WHITE, n)
    bands.forEach(([t0, t1]) => quad(t0, t1, l0, h0, l1, h1, JERSEY_BLACK, n))
  })
  if (camAbove) {
    quad(0, len, 0.1, topY, -0.1, topY, JERSEY_WHITE, [0, 1, 0])
    if (distance < 60) bands.forEach(([t0, t1]) => quad(t0, t1, 0.1, topY, -0.1, topY, JERSEY_BLACK, [0, 1, 0]))
  }
  if (distance < 40) {
    // the end facing the camera (hidden under the next piece where they join)
    const t = (cam.x - ax) * ux + (cam.z - az) * uz < 0 ? 0 : len
    const k = Math.floor((start + Math.min(t, len - 0.01)) / JERSEY_BAND)
    const rgb = ((k % 2) + 2) % 2 === 0 ? JERSEY_BLACK : JERSEY_WHITE
    // the far half of the end mirrors the near half across the centre line
    const mirrored = []
    for (let m = 0; m < JERSEY.length; m += 1) {
      const [l, h] = JERSEY[m]
      const y = ay + (by - ay) * (t / len)
      mirrored.push([ax + ux * t - nx * l * side, y + h, az + uz * t - nz * l * side])
    }
    const endRing = []
    JERSEY.forEach(([l, h]) => endRing.push(...at(t, l, h)))
    for (let m = mirrored.length - 1; m >= 0; m -= 1) endRing.push(...mirrored[m])
    fillPoly(ctx, cam, endRing, css(sunlit(rgb, [ux * (t ? 1 : -1), 0, uz * (t ? 1 : -1)]), fog), null)
  }
}

// A planted median without the 3D layer: kerb faces in black and white, earth on top, shrubs.
function drawPlantedMedian(ctx, cam, piece, distance) {
  const fog = fogFactor(distance)
  const { sx, sz, len } = piece
  const lo = -piece.back
  const hi = piece.fwd
  const H = 0.24
  const at = (t, l, y) => [piece.ax + piece.ux * t + sx * l, y, piece.az + piece.uz * t + sz * l]
  const quad = (t0, t1, l0, y0, l1, y1, rgb) => fillPoly(ctx, cam, [...at(t0, l0, y0), ...at(t1, l0, y0), ...at(t1, l1, y1), ...at(t0, l1, y1)], css(rgb, fog), null)
  quad(0, len, lo, H, hi, H, [120, 100, 70])
  const camLat = (cam.x - piece.ax) * sx + (cam.z - piece.az) * sz
  const faces = [lo]
  if (piece.both) faces.push(hi)
  faces.forEach((l) => {
    if ((l === lo && camLat > lo) || (l === hi && camLat < hi)) return
    for (let t = 0; t < len; t += 1) {
      const k = Math.floor((piece.s || 0) + t) % 2
      quad(t, Math.min(len, t + 1), l, 0, l, H, k ? JERSEY_BLACK : JERSEY_WHITE)
    }
  })
  if (distance > 90 || !project(cam, piece.mx, 0.9, piece.mz, P1)) return
  const greens = [[60, 104, 50], [84, 126, 62], [200, 60, 130]]
  for (let t = 0.7; t < len; t += 1.4) {
    const p = at(t, (lo + hi) / 2, 0.8)
    if (!project(cam, p[0], p[1], p[2], P1)) continue
    const r = 0.55 * P1.s
    if (r < 0.8) continue
    ctx.fillStyle = css(greens[Math.floor((piece.s || 0) + t) % 3], fog)
    ctx.beginPath()
    ctx.ellipse(P1.x, P1.y, r, r * 0.8, 0, 0, Math.PI * 2)
    ctx.fill()
  }
}

function drawBarrier(ctx, cam, piece, distance) {
  if (piece.closed) { drawBarricade(ctx, cam, piece, fogFactor(distance), distance); return }
  if (piece.style === 'planted') { drawPlantedMedian(ctx, cam, piece, distance); return }
  drawJersey(ctx, cam, piece.ax, 0, piece.az, piece.bx, 0, piece.bz, distance)
}


// "Road closed" barricade where a driven road meets one vehnicate hasn't been on yet:
// red-and-white striped boards on two trestles, with a small board.
// The edge of vehnicate's map: a tall pane of tinted glass across the closed road (and its
// footpaths), a little behind the barricade, so the road beyond stays visible through it.
function drawGlassWall(ctx, cam, piece, fog, distance) {
  const inX = piece.uz // into the closed road
  const inZ = -piece.ux
  const half = (piece.road?.curb || piece.len / 2) + 2.5
  const cx = piece.mx + inX * 1.6
  const cz = piece.mz + inZ * 1.6
  const ax = cx - piece.ux * half
  const az = cz - piece.uz * half
  const bx = cx + piece.ux * half
  const bz = cz + piece.uz * half
  const H = 4.2
  ctx.save()
  ctx.globalAlpha = 0.2 * (1 - fog * 0.6)
  fillPoly(ctx, cam, poly4(ax, 0, az, bx, 0, bz, bx, H, bz, ax, H, az), 'rgb(150, 214, 255)', null)
  ctx.globalAlpha = 0.55 * (1 - fog * 0.6)
  ctx.strokeStyle = 'rgb(200, 236, 255)'
  // frame, mullions and a sheen line
  const line = (x0, y0, z0, x1, y1, z1, w) => {
    if (!project(cam, x0, y0, z0, P1) || !project(cam, x1, y1, z1, P2)) return
    ctx.lineWidth = Math.max(0.6, w * Math.min(P1.s, P2.s))
    ctx.beginPath(); ctx.moveTo(P1.x, P1.y); ctx.lineTo(P2.x, P2.y); ctx.stroke()
  }
  line(ax, H, az, bx, H, bz, 0.08)
  line(ax, 0.05, az, bx, 0.05, bz, 0.08)
  const panes = Math.max(2, Math.round((half * 2) / 2.4))
  for (let k = 0; k <= panes; k += 1) {
    const f = k / panes
    const x = ax + (bx - ax) * f
    const z = az + (bz - az) * f
    line(x, 0, z, x, H, z, 0.05)
  }
  ctx.globalAlpha = 0.18 * (1 - fog * 0.6)
  ctx.strokeStyle = 'rgb(255, 255, 255)'
  line(ax + (bx - ax) * 0.1, 3.4, az + (bz - az) * 0.1, ax + (bx - ax) * 0.35, 0.6, az + (bz - az) * 0.35, 0.12)
  ctx.restore()
  if (distance > 70) return
  // etched message across the glass, readable from the driven side
  const tl = { x: 0, y: 0, s: 0 }
  const tr = { x: 0, y: 0, s: 0 }
  const bl = { x: 0, y: 0, s: 0 }
  const front = (cam.x - cx) * inX + (cam.z - cz) * inZ < 0
  const [lx, lz, rx, rz] = front ? [ax, az, bx, bz] : [bx, bz, ax, az]
  if (!project(cam, lx, 3.3, lz, tl) || !project(cam, rx, 3.3, rz, tr) || !project(cam, lx, 2.6, lz, bl)) return
  if (Math.hypot(tr.x - tl.x, tr.y - tl.y) < 60) return
  const W = 400
  const Hh = 40
  ctx.save()
  const tc = textCtx(ctx)
  tc.save()
  tc.transform((tr.x - tl.x) / W, (tr.y - tl.y) / W, (bl.x - tl.x) / Hh, (bl.y - tl.y) / Hh, tl.x, tl.y)
  tc.globalAlpha = 0.6 * (1 - fog)
  tc.fillStyle = '#ffffff'
  tc.textAlign = 'center'
  tc.textBaseline = 'middle'
  tc.font = '700 22px "Space Grotesk", Inter, system-ui, sans-serif'
  tc.fillText("vehnicate hasn't been here yet", W / 2, Hh / 2)
  tc.restore()
  ctx.restore()
}

// One 12 m pane of the glass wall round the explored hexagons: tinted, framed, with a sheen.
const HEX_WALL_DISTANCE = 260
const HEX_WALL_H = 5
function drawHexPane(ctx, cam, pane, distance) {
  const { wall, s0, s1 } = pane
  const fog = fogFactor(distance)
  const ax = wall.ax + wall.ux * s0
  const az = wall.az + wall.uz * s0
  const bx = wall.ax + wall.ux * s1
  const bz = wall.az + wall.uz * s1
  const H = HEX_WALL_H
  const fade = 1 - fog * 0.7
  ctx.save()
  ctx.globalAlpha = 0.26 * fade
  fillPoly(ctx, cam, poly4(ax, 0, az, bx, 0, bz, bx, H, bz, ax, H, az), 'rgb(120, 196, 255)', null)
  // a brighter band along the foot of the glass, so where it stands reads on the ground
  ctx.globalAlpha = 0.22 * fade
  fillPoly(ctx, cam, poly4(ax, 0, az, bx, 0, bz, bx, 0.6, bz, ax, 0.6, az), 'rgb(200, 236, 255)', null)
  ctx.globalAlpha = 0.5 * fade
  ctx.strokeStyle = 'rgb(205, 238, 255)'
  const line = (x0, y0, z0, x1, y1, z1, w) => {
    if (!project(cam, x0, y0, z0, P1) || !project(cam, x1, y1, z1, P2)) return
    ctx.lineWidth = Math.max(0.6, w * Math.min(P1.s, P2.s))
    ctx.beginPath(); ctx.moveTo(P1.x, P1.y); ctx.lineTo(P2.x, P2.y); ctx.stroke()
  }
  line(ax, H, az, bx, H, bz, 0.08)
  line(ax, 0.04, az, bx, 0.04, bz, 0.1)
  line(ax, 0, az, ax, H, az, 0.07)
  line((ax + bx) / 2, 0, (az + bz) / 2, (ax + bx) / 2, H, (az + bz) / 2, 0.04)
  line(ax, H * 0.55, az, bx, H * 0.55, bz, 0.03)
  if (distance < 60) {
    ctx.globalAlpha = 0.16 * fade
    ctx.strokeStyle = 'rgb(255, 255, 255)'
    line(ax + (bx - ax) * 0.15, H * 0.82, az + (bz - az) * 0.15, ax + (bx - ax) * 0.45, H * 0.15, az + (bz - az) * 0.45, 0.14)
  }
  ctx.restore()
}

// "Explore these regions with the vehnicate app to unlock" on a board that turns to face
// whoever looks at it, so it reads from any angle (and for every player, in a shared world).
const HEX_MESSAGE = 'Explore these regions with the vehnicate app to unlock'
function drawHexMessage(ctx, cam, item, distance) {
  const fog = fogFactor(distance)
  const W = 7.4
  const H = 0.62
  const y0 = 1.25 // about eye height: below the rear-view mirror from the driver's seat
  // a little in front of the glass, on the explored side, facing the camera
  const x = item.mx - item.wall.nx * 0.25
  const z = item.mz - item.wall.nz * 0.25
  const corner = (u, v) => [x + cam.rx * (u - W / 2), y0 + v, z + cam.rz * (u - W / 2)]
  const a = corner(-0.25, -0.18)
  const b = corner(W + 0.25, -0.18)
  const c = corner(W + 0.25, H + 0.18)
  const d = corner(-0.25, H + 0.18)
  ctx.save()
  ctx.globalAlpha = 0.55 * (1 - fog)
  fillPoly(ctx, cam, [...a, ...b, ...c, ...d], 'rgb(10, 34, 48)', null)
  ctx.globalAlpha = 1 - fog * 0.8
  boardText(ctx, cam, corner, W, H, HEX_MESSAGE, [255, 255, 255], 0, 700, 30)
  ctx.restore()
}

function drawBarricade(ctx, cam, piece, fog, distance) {
  drawGlassWall(ctx, cam, piece, fog, distance)
  const legs = [0.12, 0.88]
  const at = (f, y) => [piece.ax + (piece.bx - piece.ax) * f, y, piece.az + (piece.bz - piece.az) * f]
  ctx.strokeStyle = css([60, 60, 62], fog)
  legs.forEach((f) => {
    const [x, , z] = at(f, 0)
    if (project(cam, x, 0, z, P1) && project(cam, x, 1.1, z, P2)) {
      ctx.lineWidth = Math.max(1, 0.06 * P1.s)
      ctx.beginPath(); ctx.moveTo(P1.x, P1.y); ctx.lineTo(P2.x, P2.y); ctx.stroke()
    }
  })
  const stripes = Math.max(4, Math.round(piece.len / 0.6))
  ;[[0.62, 0.84], [0.28, 0.46]].forEach(([y0, y1]) => {
    for (let k = 0; k < stripes; k += 1) {
      const f0 = k / stripes
      const f1 = (k + 1) / stripes
      const a = at(f0, y0); const b = at(f1, y0); const c = at(f1, y1); const d = at(f0, y1)
      fillPoly(ctx, cam, poly4(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]),
        css(k % 2 ? [236, 236, 232] : [206, 34, 30], fog), null)
    }
  })
  if (distance > 60) return
  const [x, , z] = at(0.5, 0)
  if (project(cam, x, 1.25, z, P1)) {
    const w = 2.0 * P1.s
    const h = 0.42 * P1.s
    if (w < 14) return
    ctx.fillStyle = css([250, 214, 40], fog)
    ctx.fillRect(P1.x - w / 2, P1.y - h, w, h)
    ctx.fillStyle = css([20, 20, 20], fog)
    const tc = textCtx(ctx)
    tc.save()
    tc.fillStyle = ctx.fillStyle
    tc.font = `700 ${Math.max(6, h * 0.5)}px system-ui, sans-serif`
    tc.textAlign = 'center'
    tc.textBaseline = 'middle'
    tc.fillText('NO DATA YET', P1.x, P1.y - h / 2)
    tc.restore()
  }
}

// Bilingual street-name board on a post (Tamil above English), readable from both sides.
function drawSign(ctx, cam, sign, distance) {
  const fog = fogFactor(distance)
  if (!project(cam, sign.x, 0, sign.z, P1) || !project(cam, sign.x, 2.35, sign.z, P2)) return
  ctx.strokeStyle = css([90, 94, 96], fog)
  ctx.lineWidth = Math.max(1, 0.08 * P1.s)
  ctx.beginPath()
  ctx.moveTo(P1.x, P1.y)
  ctx.lineTo(P2.x, P2.y)
  ctx.stroke()
  const hw = 1.3
  const front = (cam.x - sign.x) * sign.uz - (cam.z - sign.z) * sign.ux >= 0
  const ux = front ? sign.ux : -sign.ux
  const uz = front ? sign.uz : -sign.uz
  const lx = sign.x - ux * hw
  const lz = sign.z - uz * hw
  const rx = sign.x + ux * hw
  const rz = sign.z + uz * hw
  const top = 3.05
  const bottom = 2.3
  if (!fillPoly(ctx, cam, poly4(lx, bottom, lz, rx, bottom, rz, rx, top, rz, lx, top, lz), css([28, 96, 62], fog), css([236, 240, 232], fog))) return
  const tl = { x: 0, y: 0, s: 0 }
  const tr = { x: 0, y: 0, s: 0 }
  const bl = { x: 0, y: 0, s: 0 }
  if (!project(cam, lx, top, lz, tl) || !project(cam, rx, top, rz, tr) || !project(cam, lx, bottom, lz, bl)) return
  const widthPx = Math.hypot(tr.x - tl.x, tr.y - tl.y)
  if (widthPx < 46) return
  const W = 260
  const H = 75
  const tc = textCtx(ctx)
  tc.save()
  tc.transform((tr.x - tl.x) / W, (tr.y - tl.y) / W, (bl.x - tl.x) / H, (bl.y - tl.y) / H, tl.x, tl.y)
  tc.fillStyle = css([246, 246, 240], fog, true)
  tc.textAlign = 'center'
  tc.textBaseline = 'middle'
  const fit = (text, weight, size, y) => {
    tc.font = `${weight} ${size}px "Noto Sans Tamil", "Nirmala UI", Inter, system-ui, sans-serif`
    const measured = tc.measureText(text).width
    if (measured > W - 16) tc.font = `${weight} ${Math.floor((size * (W - 16)) / measured)}px "Noto Sans Tamil", "Nirmala UI", Inter, system-ui, sans-serif`
    tc.fillText(text, W / 2, y)
  }
  if (sign.nameTa) {
    fit(sign.nameTa, 600, 22, 23)
    fit(sign.name, 700, 24, 54)
  } else {
    fit(sign.name, 700, 30, H / 2 + 1)
  }
  tc.restore()
}

/* ------------------------------------------------------------------ traffic & pedestrians */

// Vehicles are built from a few tapered blocks (so windscreens slope and bonnets round off) plus
// round wheels, lamps and number plates; pedestrians are drawn as jointed figures that walk.

const GLASS = [50, 66, 78]
const TRIM = [42, 44, 46]
const TYRE = [22, 22, 24]
const HUB = [150, 152, 156]
const scaled = (rgb, k) => [rgb[0] * k, rgb[1] * k, rgb[2] * k]
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

// A tapered block along the vehicle: rear f0 to front f1, half-widths w0 (rear) / w1 (front),
// heights y0..y1, top face pulled in by t = [back, front, side], centred c metres to the right.
// `skip` lists faces that would show through other blocks (e.g. the back of a windscreen).
const part = (f0, f1, w0, w1, y0, y1, key, layer = 0, t = [0, 0, 0], c = 0, skip = '') => ({ f0, f1, w0, w1, y0, y1, key, layer, t, c, skip })
// [f, lateral, radius, half-thickness]
const tyres = (wheels) => wheels.map(([f, c, R, w]) => part(f - R * 0.92, f + R * 0.92, w, w, 0, R * 2, 'tyre', -1, [R * 0.35, R * 0.35, 0], c))
// flat details on the front (+1) or back (-1) face: [end, f, lateral centre, half width, y0, y1, key]
export const VEHICLE_MODELS = {
  car: (() => {
    const wheels = [[1.32, -0.75, 0.31, 0.11], [1.32, 0.75, 0.31, 0.11], [-1.3, -0.75, 0.31, 0.11], [-1.3, 0.75, 0.31, 0.11]]
    return {
      wheels,
      parts: [
        ...tyres(wheels),
        part(-2.1, 2.1, 0.86, 0.86, 0.26, 0.8, 'body', 0, [0.08, 0.18, 0.03]),
        part(-2.0, 1.98, 0.83, 0.83, 0.8, 0.95, 'body', 0, [0.16, 0.44, 0.05]),
        part(-2.17, -1.99, 0.85, 0.85, 0.24, 0.45, 'trim', 0),
        part(1.99, 2.17, 0.85, 0.85, 0.24, 0.45, 'trim', 0),
        part(-1.62, 0.98, 0.78, 0.78, 0.95, 1.42, 'glass', 1, [0.44, 0.62, 0.12]),
        part(-1.18, 0.36, 0.66, 0.66, 1.42, 1.46, 'body', 2, [0.04, 0.06, 0.03]),
      ],
      decals: [
        [1, 2.11, -0.6, 0.17, 0.58, 0.7, 'lamp'], [1, 2.11, 0.6, 0.17, 0.58, 0.7, 'lamp'],
        [1, 2.18, 0, 0.26, 0.28, 0.4, 'plate'], [1, 2.0, 0, 0.4, 0.5, 0.58, 'grille'],
        [-1, -2.11, -0.62, 0.16, 0.6, 0.74, 'tail'], [-1, -2.11, 0.62, 0.16, 0.6, 0.74, 'tail'],
        [-1, -2.18, 0, 0.26, 0.28, 0.4, 'plate'],
      ],
      lightY: 0.64,
      lights: [-0.6, 0.6],
    }
  })(),
  auto: (() => {
    const wheels = [[1.0, 0, 0.24, 0.07], [-0.85, -0.6, 0.24, 0.08], [-0.85, 0.6, 0.24, 0.08]]
    return {
      wheels,
      parts: [
        ...tyres(wheels),
        part(-1.36, 1.12, 0.69, 0.38, 0.26, 0.92, 'body', 0, [0.04, 0.14, 0.02]),
        part(-1.3, -0.1, 0.66, 0.6, 0.92, 1.22, 'seat', 1),
        part(0.72, 1.16, 0.44, 0.3, 0.92, 1.46, 'glass', 1, [0, 0.16, 0.02], 0, 'back'),
        part(-1.34, 1.02, 0.71, 0.5, 1.46, 1.84, 'canopy', 2, [0.08, 0.3, 0.06]),
        part(-1.34, -1.2, 0.7, 0.7, 0.92, 1.5, 'canopy', 2),
        part(0.1, 0.5, 0.2, 0.2, 0.95, 1.45, 'driver', 1, [0.05, 0.05, 0.04]),
      ],
      decals: [
        [1, 1.13, 0, 0.12, 0.62, 0.74, 'lamp'], [1, 1.13, 0, 0.18, 0.3, 0.4, 'plate'],
        [-1, -1.37, -0.55, 0.08, 0.5, 0.62, 'tail'], [-1, -1.37, 0.55, 0.08, 0.5, 0.62, 'tail'],
        [-1, -1.37, 0, 0.22, 0.36, 0.48, 'plate'],
      ],
      lightY: 0.68,
      lights: [0],
    }
  })(),
  bike: (() => {
    const wheels = [[0.66, 0, 0.3, 0.05], [-0.66, 0, 0.3, 0.06]]
    return {
      wheels,
      parts: [
        ...tyres(wheels),
        part(-0.45, 0.5, 0.15, 0.15, 0.3, 0.68, 'body', 0, [0.1, 0.18, 0.02]),
        part(-0.68, 0.2, 0.13, 0.13, 0.68, 0.84, 'seat', 0, [0.08, 0.02, 0.02]),
        part(0.18, 0.52, 0.16, 0.16, 0.66, 0.92, 'body', 0, [0.1, 0.02, 0.03]),
        part(0.46, 0.54, 0.38, 0.38, 0.98, 1.02, 'trim', 1),
      ],
      rider: true,
      decals: [
        [1, 0.53, 0, 0.08, 0.86, 0.96, 'lamp'],
        [-1, -0.69, 0, 0.07, 0.72, 0.8, 'tail'],
      ],
      lightY: 0.9,
      lights: [0],
    }
  })(),
  bus: (() => {
    const wheels = [[3.9, -1.08, 0.5, 0.16], [3.9, 1.08, 0.5, 0.16], [-3.2, -1.08, 0.5, 0.2], [-3.2, 1.08, 0.5, 0.2]]
    return {
      wheels,
      parts: [
        ...tyres(wheels),
        part(-5.5, 5.5, 1.25, 1.25, 0.4, 3.02, 'body', 0, [0.06, 0.12, 0.06]),
        part(-5.52, 5.54, 1.27, 1.27, 1.5, 2.55, 'glass', 1, [0, 0, 0], 0, 'top'),
        part(-5.56, -5.4, 1.24, 1.24, 0.36, 0.62, 'trim', 0),
        part(5.4, 5.58, 1.24, 1.24, 0.36, 0.62, 'trim', 0),
      ],
      decals: [
        [1, 5.56, 0, 0.8, 2.62, 2.88, 'board'],
        [1, 5.56, -0.95, 0.18, 0.75, 0.92, 'lamp'], [1, 5.56, 0.95, 0.18, 0.75, 0.92, 'lamp'],
        [1, 5.6, 0, 0.3, 0.42, 0.56, 'plate'],
        [-1, -5.56, -1.0, 0.14, 0.8, 1.05, 'tail'], [-1, -5.56, 1.0, 0.14, 0.8, 1.05, 'tail'],
        [-1, -5.58, 0, 0.3, 0.42, 0.56, 'plate'],
      ],
      sides: [[-4.6, 4.4, 2.62, 2.84, 'stripe']],
      lightY: 0.84,
      lights: [-0.95, 0.95],
    }
  })(),
  // An MTC low-floor city bus (the electric and diesel ones Chennai has run since 2025): a flat
  // fronted box on two axles, the front axle set back behind the front door, a pod on the roof
  // (batteries / AC), mirrors on stalks. The livery, windows and doors are painted on (Vehicles3D
  // mtcLivery) and the destination board is a dot-matrix LED display (Vehicles3D LED).
  mtc: (() => {
    const wheels = [[3.55, -1.06, 0.5, 0.15], [3.55, 1.06, 0.5, 0.15], [-2.45, -1.06, 0.5, 0.2], [-2.45, 1.06, 0.5, 0.2]]
    return {
      wheels,
      parts: [
        ...tyres(wheels),
        part(-5.5, 5.5, 1.27, 1.27, 0.32, 3.1, 'body', 0, [0.03, 0, 0]),
        part(-4.3, 2.4, 0.98, 0.98, 3.1, 3.44, 'canopy', 0, [0.25, 0.25, 0.12]),
        part(5.42, 5.57, 1.26, 1.26, 0.28, 0.58, 'trim', 0),
        part(-5.57, -5.42, 1.26, 1.26, 0.28, 0.58, 'trim', 0),
        part(5.25, 5.4, 0.05, 0.05, 1.75, 2.6, 'trim', 0, [0, 0, 0], 1.44),
        part(5.25, 5.4, 0.05, 0.05, 1.75, 2.6, 'trim', 0, [0, 0, 0], -1.44),
      ],
      decals: [
        [1, 5.5, 0, 1.08, 2.74, 3.03, 'board'],
        [1, 5.5, -0.98, 0.17, 0.62, 0.8, 'lamp'], [1, 5.5, 0.98, 0.17, 0.62, 0.8, 'lamp'],
        [1, 5.57, 0, 0.3, 0.36, 0.5, 'plate'],
        [-1, -5.5, -1.02, 0.12, 0.72, 1.12, 'tail'], [-1, -5.5, 1.02, 0.12, 0.72, 1.12, 'tail'],
        [-1, -5.57, 0, 0.3, 0.36, 0.5, 'plate'],
        [-1, -5.5, 0, 0.42, 2.74, 2.98, 'board'],
      ],
      sides: [],
      lightY: 0.71,
      lights: [-0.98, 0.98],
      mtc: true,
    }
  })(),
  truck: (() => {
    const wheels = [[2.7, -1.04, 0.5, 0.17], [2.7, 1.04, 0.5, 0.17], [-1.5, -1.04, 0.5, 0.22], [-1.5, 1.04, 0.5, 0.22], [-2.7, -1.04, 0.5, 0.22], [-2.7, 1.04, 0.5, 0.22]]
    return {
      wheels,
      parts: [
        ...tyres(wheels),
        part(-3.8, 1.55, 1.1, 1.1, 0.5, 0.95, 'trim', 0),
        part(1.6, 3.8, 1.2, 1.2, 0.5, 2.75, 'body', 0, [0.06, 0.3, 0.06]),
        part(3.35, 3.83, 1.14, 1.14, 1.55, 2.5, 'glass', 1, [0, 0.2, 0.02], 0, 'back top'),
        part(-3.8, 1.5, 1.2, 1.2, 0.95, 2.95, 'cargo', 0, [0, 0, 0.02]),
        part(3.72, 3.88, 1.18, 1.18, 0.46, 0.72, 'trim', 0),
      ],
      decals: [
        [1, 3.86, -0.92, 0.18, 0.8, 0.96, 'lamp'], [1, 3.86, 0.92, 0.18, 0.8, 0.96, 'lamp'],
        [1, 3.9, 0, 0.3, 0.5, 0.64, 'plate'],
        [-1, -3.82, -1.0, 0.14, 0.62, 0.82, 'tail'], [-1, -3.82, 1.0, 0.14, 0.62, 0.82, 'tail'],
        [-1, -3.83, 0, 0.3, 1.2, 1.36, 'plate'],
      ],
      sides: [[-3.6, 1.3, 2.2, 2.6, 'stripe']],
      lightY: 0.88,
      lights: [-0.92, 0.92],
    }
  })(),
}


// Real Indian cars and bikes, each to its own proportions (metres): which one a vehicle is comes
// from v.model, picked in HomeDrivingTraffic with the matching length and width.
const carLike = ({ L, W = 0.86, wheelF, wheelR, R, tw = 0.75, parts, decals, lights = [-0.6, 0.6], lightY = 0.66 }) => {
  const wheels = [[wheelF, -tw, R, 0.12], [wheelF, tw, R, 0.12], [wheelR, -tw, R, 0.12], [wheelR, tw, R, 0.12]]
  return {
    wheels,
    parts: [...tyres(wheels), part(-L - 0.04, -L + 0.14, W, W, 0.22, 0.45, 'trim', 0), part(L - 0.14, L + 0.04, W, W, 0.22, 0.45, 'trim', 0), ...parts],
    decals: [
      [1, L + 0.05, 0, 0.26, 0.26, 0.38, 'plate'], [-1, -L - 0.05, 0, 0.26, 0.28, 0.4, 'plate'],
      ...decals,
    ],
    lightY,
    lights,
  }
}
const bikeLike = ({ wheels, parts, decals, lightY = 0.92 }) => ({ wheels, parts: [...tyres(wheels), ...parts], rider: true, decals, lightY, lights: [0] })
Object.assign(VEHICLE_MODELS, {
  // Compact sedan: the compact three-box sedan (and half the taxis)
  dzire: carLike({
    L: 2.0, wheelF: 1.24, wheelR: -1.24, R: 0.29,
    parts: [
      part(-2.0, 2.0, 0.86, 0.86, 0.26, 0.8, 'body', 0, [0.12, 0.22, 0.03]),
      part(-1.94, 1.9, 0.84, 0.84, 0.8, 0.94, 'body', 0, [0.1, 0.44, 0.05]),
      part(-1.22, 0.84, 0.78, 0.78, 0.94, 1.42, 'glass', 1, [0.42, 0.58, 0.12]),
      part(-0.8, 0.26, 0.66, 0.66, 1.42, 1.47, 'body', 2, [0.05, 0.05, 0.03]),
    ],
    decals: [[1, 2.01, -0.6, 0.18, 0.6, 0.72, 'lamp'], [1, 2.01, 0.6, 0.18, 0.6, 0.72, 'lamp'], [1, 2.0, 0, 0.36, 0.48, 0.58, 'chrome'],
      [-1, -2.01, -0.6, 0.2, 0.66, 0.8, 'tail'], [-1, -2.01, 0.6, 0.2, 0.66, 0.8, 'tail']],
  }),
  // Mid sedan: long, low sedan with the thick chrome bar over the grille
  city: carLike({
    L: 2.27, W: 0.87, wheelF: 1.36, wheelR: -1.34, R: 0.31,
    parts: [
      part(-2.27, 2.27, 0.87, 0.87, 0.26, 0.78, 'body', 0, [0.14, 0.26, 0.03]),
      part(-2.2, 2.16, 0.85, 0.85, 0.78, 0.92, 'body', 0, [0.14, 0.52, 0.05]),
      part(-1.46, 0.94, 0.79, 0.79, 0.92, 1.4, 'glass', 1, [0.52, 0.66, 0.13]),
      part(-0.94, 0.28, 0.66, 0.66, 1.4, 1.45, 'body', 2, [0.05, 0.05, 0.03]),
    ],
    decals: [[1, 2.28, -0.62, 0.2, 0.6, 0.7, 'lamp'], [1, 2.28, 0.62, 0.2, 0.6, 0.7, 'lamp'], [1, 2.28, 0, 0.42, 0.64, 0.7, 'chrome'], [1, 2.27, 0, 0.36, 0.46, 0.62, 'grille'],
      [-1, -2.28, -0.58, 0.26, 0.66, 0.76, 'tail'], [-1, -2.28, 0.58, 0.26, 0.66, 0.76, 'tail'], [-1, -2.28, 0, 0.3, 0.7, 0.74, 'chrome']],
  }),
  // Compact SUV: compact SUV - black wheel-arch cladding, roof rails, big grille
  creta: carLike({
    L: 2.15, W: 0.9, wheelF: 1.3, wheelR: -1.3, R: 0.34, tw: 0.77, lightY: 0.82,
    parts: [
      part(-2.15, 2.15, 0.9, 0.9, 0.22, 0.52, 'cladding', 0, [0.05, 0.1, 0]),
      part(-2.12, 2.12, 0.89, 0.89, 0.52, 0.97, 'body', 0, [0.06, 0.26, 0.03]),
      part(-1.96, 0.94, 0.84, 0.84, 0.97, 1.5, 'glass', 1, [0.18, 0.55, 0.1]),
      part(-1.86, 0.42, 0.74, 0.74, 1.5, 1.56, 'body', 2, [0.03, 0.05, 0.02]),
      part(-1.6, 0.25, 0.035, 0.035, 1.56, 1.62, 'trim', 3, [0, 0, 0], 0.62),
      part(-1.6, 0.25, 0.035, 0.035, 1.56, 1.62, 'trim', 3, [0, 0, 0], -0.62),
    ],
    decals: [[1, 2.16, -0.62, 0.2, 0.84, 0.9, 'lamp'], [1, 2.16, 0.62, 0.2, 0.84, 0.9, 'lamp'], [1, 2.16, 0, 0.46, 0.5, 0.8, 'grille'],
      [-1, -2.16, -0.62, 0.2, 0.82, 0.94, 'tail'], [-1, -2.16, 0.62, 0.2, 0.82, 0.94, 'tail']],
  }),
  // Big SUV: tall, square, upright SUV
  scorpio: carLike({
    L: 2.23, W: 0.92, wheelF: 1.4, wheelR: -1.35, R: 0.37, tw: 0.78, lightY: 0.98, lights: [-0.66, 0.66],
    parts: [
      part(-2.23, 2.23, 0.92, 0.92, 0.3, 0.56, 'cladding', 0),
      part(-2.2, 2.2, 0.91, 0.91, 0.56, 1.12, 'body', 0, [0, 0.32, 0.02]),
      part(-2.16, 0.96, 0.88, 0.88, 1.12, 1.78, 'glass', 1, [0, 0.34, 0.05]),
      part(-2.16, 0.62, 0.83, 0.83, 1.78, 1.85, 'body', 2, [0.02, 0.02, 0.02]),
      part(-2.0, 0.4, 0.035, 0.035, 1.85, 1.92, 'trim', 3, [0, 0, 0], 0.7),
      part(-2.0, 0.4, 0.035, 0.035, 1.85, 1.92, 'trim', 3, [0, 0, 0], -0.7),
    ],
    decals: [[1, 2.21, -0.66, 0.2, 0.92, 1.06, 'lamp'], [1, 2.21, 0.66, 0.2, 0.92, 1.06, 'lamp'], [1, 2.21, 0, 0.42, 0.66, 1.02, 'grille'], [1, 2.22, 0, 0.42, 0.98, 1.02, 'chrome'],
      [-1, -2.24, -0.82, 0.08, 0.9, 1.6, 'tail'], [-1, -2.24, 0.82, 0.08, 0.9, 1.6, 'tail']],
  }),
  // Off-roader: boxy off-roader - upright windscreen, black hard top, flared arches, spare wheel
  thar: carLike({
    L: 1.99, W: 0.9, wheelF: 1.2, wheelR: -1.22, R: 0.38, tw: 0.8, lightY: 0.98, lights: [-0.64, 0.64],
    parts: [
      part(0.7, 1.7, 0.95, 0.95, 0.55, 0.86, 'cladding', 0, [0.15, 0.15, 0.02]),
      part(-1.72, -0.72, 0.95, 0.95, 0.55, 0.86, 'cladding', 0, [0.15, 0.15, 0.02]),
      part(-1.99, 1.99, 0.88, 0.88, 0.42, 1.08, 'body', 0, [0, 0.08, 0]),
      part(-1.92, 0.5, 0.86, 0.86, 1.08, 1.62, 'glass', 1, [0, 0.1, 0.02]),
      part(-1.95, 0.46, 0.88, 0.88, 1.62, 1.86, 'hardtop', 2, [0.02, 0.03, 0.02]),
      part(-2.24, -1.99, 0.34, 0.34, 0.6, 1.3, 'tyre', 1, [0, 0, 0.08]),
    ],
    decals: [[1, 2.0, -0.62, 0.13, 0.9, 1.04, 'lamp'], [1, 2.0, 0.62, 0.13, 0.9, 1.04, 'lamp'], [1, 2.0, 0, 0.42, 0.72, 1.04, 'grille'],
      [-1, -1.99, -0.8, 0.07, 0.72, 0.92, 'tail'], [-1, -1.99, 0.8, 0.07, 0.72, 0.92, 'tail']],
  }),
  // Micro car: tiny, tall, egg-shaped
  nano: carLike({
    L: 1.55, W: 0.75, wheelF: 1.02, wheelR: -1.02, R: 0.25, tw: 0.66, lights: [-0.5, 0.5], lightY: 0.78,
    parts: [
      part(-1.55, 1.5, 0.75, 0.75, 0.24, 0.86, 'body', 0, [0.1, 0.38, 0.04]),
      part(-1.5, 0.92, 0.72, 0.72, 0.86, 1.46, 'glass', 1, [0.22, 0.78, 0.12]),
      part(-1.34, 0.02, 0.6, 0.6, 1.46, 1.6, 'body', 2, [0.12, 0.22, 0.06]),
    ],
    decals: [[1, 1.4, -0.5, 0.16, 0.72, 0.86, 'lamp'], [1, 1.4, 0.5, 0.16, 0.72, 0.86, 'lamp'],
      [-1, -1.56, -0.55, 0.1, 0.6, 0.8, 'tail'], [-1, -1.56, 0.55, 0.1, 0.6, 0.8, 'tail']],
  }),
  // Tall-boy hatchback: the tall-boy hatchback
  wagonr: carLike({
    L: 1.83, W: 0.81, wheelF: 1.2, wheelR: -1.2, R: 0.28, tw: 0.7, lights: [-0.58, 0.58], lightY: 0.8,
    parts: [
      part(-1.83, 1.83, 0.81, 0.81, 0.26, 0.9, 'body', 0, [0.04, 0.32, 0.03]),
      part(-1.78, 1.05, 0.79, 0.79, 0.9, 1.56, 'glass', 1, [0.04, 0.55, 0.08]),
      part(-1.76, 0.44, 0.7, 0.7, 1.56, 1.63, 'body', 2, [0.02, 0.05, 0.02]),
    ],
    decals: [[1, 1.84, -0.58, 0.18, 0.74, 0.88, 'lamp'], [1, 1.84, 0.58, 0.18, 0.74, 0.88, 'lamp'], [1, 1.84, 0, 0.3, 0.6, 0.72, 'grille'],
      [-1, -1.84, -0.7, 0.08, 0.8, 1.2, 'tail'], [-1, -1.84, 0.7, 0.08, 0.8, 1.2, 'tail']],
  }),
  // MPV: the long MPV every family trip and taxi stand has
  innova: carLike({
    L: 2.37, W: 0.91, wheelF: 1.46, wheelR: -1.44, R: 0.33, tw: 0.77, lights: [-0.64, 0.64], lightY: 0.82,
    parts: [
      part(-2.37, 2.37, 0.91, 0.91, 0.28, 0.96, 'body', 0, [0.05, 0.32, 0.03]),
      part(-2.3, 1.0, 0.88, 0.88, 0.96, 1.62, 'glass', 1, [0.1, 0.62, 0.1]),
      part(-2.25, 0.38, 0.78, 0.78, 1.62, 1.7, 'body', 2, [0.03, 0.05, 0.02]),
    ],
    decals: [[1, 2.38, -0.64, 0.2, 0.76, 0.88, 'lamp'], [1, 2.38, 0.64, 0.2, 0.76, 0.88, 'lamp'], [1, 2.38, 0, 0.4, 0.5, 0.82, 'grille'], [1, 2.39, 0, 0.4, 0.8, 0.84, 'chrome'],
      [-1, -2.38, -0.8, 0.08, 0.84, 1.4, 'tail'], [-1, -2.38, 0.8, 0.08, 0.84, 1.4, 'tail']],
  }),
  // Classic motorcycle: round lamp, teardrop tank, big fenders, chrome and a thump
  enfield: bikeLike({
    wheels: [[0.72, 0, 0.34, 0.06], [-0.72, 0, 0.34, 0.07]],
    parts: [
      part(-0.22, 0.34, 0.15, 0.15, 0.25, 0.58, 'engine', 0, [0.04, 0.04, 0.02]),
      part(-0.8, 0.1, 0.035, 0.035, 0.3, 0.38, 'chrome', 0, [0, 0, 0], 0.18),
      part(0.0, 0.52, 0.15, 0.12, 0.66, 0.9, 'body', 0, [0.12, 0.14, 0.05]),
      part(-0.58, 0.02, 0.13, 0.13, 0.7, 0.83, 'seat', 0, [0.05, 0.05, 0.03]),
      part(-1.0, -0.42, 0.1, 0.1, 0.56, 0.74, 'body', 0, [0.12, 0.08, 0.02]),
      part(0.48, 0.98, 0.075, 0.075, 0.56, 0.7, 'body', 0, [0.1, 0.12, 0.02]),
      part(0.5, 0.68, 0.1, 0.1, 0.9, 1.06, 'chrome', 0, [0.03, 0.03, 0.03]),
      part(0.44, 0.52, 0.38, 0.38, 1.06, 1.1, 'chrome', 1),
    ],
    decals: [[1, 0.69, 0, 0.08, 0.93, 1.03, 'lamp'], [-1, -1.01, 0, 0.06, 0.66, 0.72, 'tail']],
    lightY: 0.98,
  }),
  // Commuter motorcycle: the slim commuter, black with stickers and a luggage carrier
  splendor: bikeLike({
    wheels: [[0.63, 0, 0.3, 0.05], [-0.63, 0, 0.3, 0.05]],
    parts: [
      part(-0.24, 0.24, 0.12, 0.12, 0.28, 0.5, 'engine', 0),
      part(-0.75, 0.0, 0.03, 0.03, 0.32, 0.38, 'chrome', 0, [0, 0, 0], 0.15),
      part(-0.06, 0.42, 0.14, 0.11, 0.64, 0.84, 'body', 0, [0.08, 0.12, 0.03]),
      part(-0.46, -0.04, 0.12, 0.12, 0.5, 0.68, 'body', 0),
      part(-0.72, 0.06, 0.13, 0.13, 0.7, 0.8, 'seat', 0, [0.03, 0.03, 0.02]),
      part(-0.92, -0.58, 0.12, 0.12, 0.78, 0.81, 'trim', 0),
      part(0.44, 0.58, 0.1, 0.1, 0.86, 0.98, 'body', 0, [0.02, 0.04, 0.02]),
      part(0.44, 0.52, 0.36, 0.36, 0.98, 1.02, 'trim', 1),
    ],
    decals: [[1, 0.59, 0, 0.07, 0.88, 0.96, 'lamp'], [-1, -0.93, 0, 0.06, 0.7, 0.76, 'tail']],
  }),
  // Sports commuter: sporty - tank shrouds, split seat, sharp headlamp, raised tail
  pulsar: bikeLike({
    wheels: [[0.68, 0, 0.3, 0.06], [-0.68, 0, 0.31, 0.08]],
    parts: [
      part(-0.25, 0.3, 0.13, 0.13, 0.28, 0.52, 'engine', 0),
      part(-0.4, 0.15, 0.06, 0.06, 0.2, 0.28, 'chrome', 0),
      part(-0.04, 0.46, 0.2, 0.15, 0.62, 0.88, 'body', 0, [0.1, 0.12, 0.06]),
      part(-0.6, -0.04, 0.12, 0.12, 0.72, 0.82, 'seat', 0, [0.03, 0.03, 0.02]),
      part(-0.86, -0.56, 0.11, 0.11, 0.78, 0.9, 'seat', 0, [0.03, 0.03, 0.02]),
      part(-0.98, -0.5, 0.1, 0.07, 0.66, 0.82, 'body', 0, [0.06, 0.1, 0.02]),
      part(0.46, 0.64, 0.13, 0.1, 0.82, 1.02, 'body', 0, [0, 0.1, 0.03]),
      part(0.42, 0.5, 0.32, 0.32, 0.96, 1.0, 'trim', 1),
    ],
    decals: [[1, 0.6, 0, 0.09, 0.86, 0.96, 'lamp'], [-1, -0.99, 0, 0.07, 0.72, 0.78, 'tail']],
  }),
  // Scooter: the scooter - step-through floor, front apron, rounded rear body
  activa: bikeLike({
    wheels: [[0.6, 0, 0.25, 0.06], [-0.58, 0, 0.25, 0.07]],
    parts: [
      part(-0.22, 0.4, 0.19, 0.19, 0.24, 0.37, 'body', 0),
      part(0.36, 0.62, 0.2, 0.17, 0.28, 1.0, 'body', 0, [0, 0.08, 0.03]),
      part(-0.86, -0.1, 0.2, 0.18, 0.3, 0.72, 'body', 0, [0.16, 0.1, 0.04]),
      part(-0.76, -0.06, 0.15, 0.15, 0.72, 0.82, 'seat', 0, [0.05, 0.05, 0.03]),
      part(0.42, 0.62, 0.3, 0.3, 0.98, 1.07, 'body', 1, [0.02, 0.02, 0.06]),
    ],
    decals: [[1, 0.63, 0, 0.1, 0.62, 0.74, 'lamp'], [-1, -0.87, 0, 0.1, 0.56, 0.62, 'tail']],
    lightY: 0.68,
  }),
})

const corner = (v, fx, fz, f0, r0, y, out, k) => {
  let f = f0
  let r = r0
  if (v.kind === 'bike') {
    // the forks, wheel, headlamp and bars turn about the steering head; the whole bike leans
    if (v.steer && f > 0.36) {
      const df = f - 0.5
      const c = Math.cos(v.steer)
      const sn = Math.sin(v.steer)
      f = 0.5 + df * c + r * sn
      r = -df * sn + r * c
    }
    if (v.lean) r += y * v.lean
  }
  out[k] = v.x + fx * f + fz * r
  // pitch: + raises the nose (metres per metre along); roll: + raises the right side
  out[k + 1] = v.y + y + (v.pitch ? f * v.pitch : 0) + (v.roll ? r * v.roll : 0)
  out[k + 2] = v.z + fz * f - fx * r
}
const faceBuf = new Array(12).fill(0)
// bottom: rear-left, front-left, front-right, rear-right; then the same four on top
const FACES = [['front', [1, 2, 6, 5]], ['back', [3, 0, 4, 7]], ['left', [0, 1, 5, 4]], ['right', [2, 3, 7, 6]], ['top', [4, 5, 6, 7]]]

function partColour(key, v) {
  switch (key) {
    case 'body': return v.color
    case 'glass': return GLASS
    case 'trim': return TRIM
    case 'tyre': return TYRE
    case 'canopy': return v.kind === 'auto' && v.color[1] > v.color[0] ? [236, 196, 40] : [30, 32, 30]
    case 'seat': return [34, 32, 32]
    case 'driver': return v.shirt
    case 'shirt': return v.shirt
    case 'pants': return v.pants
    case 'helmet': return v.color[0] > 180 && v.color[1] > 180 ? [190, 30, 30] : [236, 236, 232]
    case 'cargo': return mix([214, 150, 58], v.color, 0.3) // painted wooden lorry body
    case 'cladding': return [34, 34, 36]
    case 'hardtop': return [26, 26, 28]
    case 'chrome': return [206, 208, 212]
    case 'engine': return [72, 74, 78]
    default: return v.color
  }
}

function drawWheelDisc(ctx, cam, v, fx, fz, f, r, R, fog) {
  const steps = 12
  const buf = []
  for (let i = 0; i < steps; i += 1) {
    const a = (i / steps) * Math.PI * 2
    buf.push(v.x + fx * (f + Math.cos(a) * R) + fz * r, v.y + R + Math.sin(a) * R, v.z + fz * (f + Math.cos(a) * R) - fx * r)
  }
  fillPoly(ctx, cam, buf, css(TYRE, fog), null)
  const hub = []
  for (let i = 0; i < steps; i += 1) {
    const a = (i / steps) * Math.PI * 2
    hub.push(v.x + fx * (f + Math.cos(a) * R * 0.52) + fz * r, v.y + R + Math.sin(a) * R * 0.52, v.z + fz * (f + Math.cos(a) * R * 0.52) - fx * r)
  }
  fillPoly(ctx, cam, hub, css(HUB, fog), null)
}

const DECAL_RGB = {
  lamp: [236, 236, 222], tail: [196, 30, 28], chrome: [214, 216, 220], plate: [238, 238, 232], grille: [30, 32, 34], board: [22, 22, 24], stripe: [244, 244, 236],
}

function drawVehicle(ctx, cam, v, distance) {
  const fog = fogFactor(distance)
  const model = VEHICLE_MODELS[v.model] || VEHICLE_MODELS[v.kind] || VEHICLE_MODELS.car
  const heading = v.heading + v.yaw
  const fx = -Math.sin(heading)
  const fz = Math.cos(heading)
  const L = v.type.len / 2
  const W = v.type.wid / 2
  const camF = (cam.x - v.x) * fx + (cam.z - v.z) * fz
  const camR = (cam.x - v.x) * fz - (cam.z - v.z) * fx

  // soft contact shadow
  corner(v, fx, fz, -L * 1.04, -W * 1.12, 0.03, faceBuf, 0)
  corner(v, fx, fz, L * 1.04, -W * 1.12, 0.03, faceBuf, 3)
  corner(v, fx, fz, L * 1.04, W * 1.12, 0.03, faceBuf, 6)
  corner(v, fx, fz, -L * 1.04, W * 1.12, 0.03, faceBuf, 9)
  fillPoly(ctx, cam, faceBuf, `rgba(10,12,14,${0.38 * (1 - fog)})`, null)

  // collect the visible faces of every block, then paint layer by layer, far faces first
  const faces = []
  model.parts.forEach((p) => {
    const [tb, tf, ts] = p.t
    const pts = [
      [p.f0, p.c - p.w0, p.y0], [p.f1, p.c - p.w1, p.y0], [p.f1, p.c + p.w1, p.y0], [p.f0, p.c + p.w0, p.y0],
      [p.f0 + tb, p.c - p.w0 + ts, p.y1], [p.f1 - tf, p.c - p.w1 + ts, p.y1], [p.f1 - tf, p.c + p.w1 - ts, p.y1], [p.f0 + tb, p.c + p.w0 - ts, p.y1],
    ]
    let cf = 0; let cr = 0; let cy = 0
    pts.forEach(([f, r, y]) => { cf += f / 8; cr += r / 8; cy += y / 8 })
    FACES.forEach(([name, idx]) => {
      if (p.skip && p.skip.includes(name)) return
      // face normal in vehicle space (Newell), pointed away from the block's centre
      let nf = 0; let nr = 0; let ny = 0; let mf = 0; let mr = 0; let my = 0
      for (let i = 0; i < 4; i += 1) {
        const a = pts[idx[i]]
        const b = pts[idx[(i + 1) % 4]]
        nf += (a[1] - b[1]) * (a[2] + b[2])
        nr += (a[2] - b[2]) * (a[0] + b[0])
        ny += (a[0] - b[0]) * (a[1] + b[1])
        mf += a[0] / 4; mr += a[1] / 4; my += a[2] / 4
      }
      if (nf * (mf - cf) + nr * (mr - cr) + ny * (my - cy) < 0) { nf = -nf; nr = -nr; ny = -ny }
      const len = Math.hypot(nf, nr, ny) || 1
      nf /= len; nr /= len; ny /= len
      // seen from the camera?
      if ((camF - mf) * nf + (camR - mr) * nr + (cam.eye - v.y - my) * ny <= 0) return
      const dist = (camF - mf) ** 2 + (camR - mr) ** 2 + (cam.eye - v.y - my) ** 2
      faces.push({ p, idx, pts, dist, nf, nr, ny })
    })
  })
  faces.sort((a, b) => (a.p.layer - b.p.layer) || (b.dist - a.dist))
  const edge = distance < 50 ? 'rgba(16,16,16,.3)' : null
  const glassRgb = (ny) => mix(GLASS, [150, 176, 190], clamp(ny * 0.6 + 0.1, 0, 0.5)) // sky reflection on raked glass
  const paint = ({ p, idx, pts, nf, nr, ny }) => {
    idx.forEach((k, i) => corner(v, fx, fz, pts[k][0], pts[k][1], pts[k][2], faceBuf, i * 3))
    // world-space normal for the light
    const wx = fx * nf + fz * nr
    const wz = fz * nf - fx * nr
    const rgb = p.key === 'glass' ? glassRgb(ny) : partColour(p.key, v)
    fillPoly(ctx, cam, faceBuf, css(scaled(rgb, shadeFactor(wx, ny, wz)), fog), p.key === 'tyre' ? null : edge)
  }
  // the body and glass first, then the people inside seen through the glass, then the roof
  let k = 0
  while (k < faces.length && faces[k].p.layer <= 1) paint(faces[k++])
  if (SEATS[v.kind] && !v.empty && distance < 48) drawOccupants(ctx, cam, v, fx, fz, faces.filter((f) => f.p.key === 'glass'), fog, glassRgb)
  while (k < faces.length) paint(faces[k++])

  if (model.rider && distance < 120) drawRider(ctx, cam, v, fx, fz, camR, fog)

  // wheels: round discs on the side facing the camera
  if (distance < 140) {
    model.wheels.forEach(([f, c, R, w]) => {
      const side = camR > c ? 1 : -1
      if (Math.abs(camR - c) < w + 0.05) return
      if (c !== 0 && side * c < 0) return // inner face: hidden by the body
      if (c === 0 && v.kind !== 'bike') return
      drawWheelDisc(ctx, cam, v, fx, fz, f, c + side * (w + 0.01), R, fog)
    })
  }

  // lamps, plates, grilles, route boards on whichever end faces the camera; side stripes
  if (distance < 110) {
    model.decals.forEach(([end, f, c, hw, y0, y1, key]) => {
      if ((camF - f) * end <= 0) return
      corner(v, fx, fz, f, c - hw, y0, faceBuf, 0)
      corner(v, fx, fz, f, c + hw, y0, faceBuf, 3)
      corner(v, fx, fz, f, c + hw, y1, faceBuf, 6)
      corner(v, fx, fz, f, c - hw, y1, faceBuf, 9)
      let rgb = DECAL_RGB[key]
      if (key === 'plate' && v.plate === 'yellow') rgb = [240, 206, 40]
      if (key === 'tail' && v.braking) rgb = [255, 60, 46]
      if (key === 'board' && v.operator === 'MTC') rgb = [16, 18, 20]
      fillPoly(ctx, cam, faceBuf, css(rgb, fog), null)
      const at = (u, y) => {
        const out = [0, 0, 0]
        corner(v, fx, fz, f + end * 0.01, c - hw + u, y0 + y, out, 0)
        return out
      }
      if (key === 'plate' && distance < 32) boardText(ctx, cam, at, hw * 2, y1 - y0, v.player ? 'PLAYER' : 'NPC', [20, 20, 22], fog, 800, v.player ? 7 : 9)
      if (key === 'board' && v.operator && distance < 70) {
        const text = v.operator === 'MTC' ? `${v.route || ''}  MTC` : v.operator
        boardText(ctx, cam, at, hw * 2, y1 - y0, text, v.operator === 'MTC' ? [255, 150, 40] : [250, 240, 200], fog, 700, 12)
      }
    })
    if (v.kind === 'truck' && camF < -3.8 && distance < 40) {
      // painted on the back of every lorry
      const at = (u, y) => {
        const out = [0, 0, 0]
        corner(v, fx, fz, -3.82, -1.1 + u, 1.55 + y, out, 0)
        return out
      }
      boardText(ctx, cam, at, 2.2, 0.36, 'HORN OK PLEASE', [200, 30, 30], fog, 800, 14)
    }
    if (v.kind === 'bus' && v.operator && Math.abs(camR) > W && distance < 70) {
      const side = camR > 0 ? 1 : -1
      const at = (u, y) => {
        const out = [0, 0, 0]
        corner(v, fx, fz, -4.2 + u, side * (W + 0.03), 0.82 + y, out, 0)
        return out
      }
      boardText(ctx, cam, at, 8.2, 0.5, v.operator === 'MTC' ? 'Metropolitan Transport Corporation' : v.operator, v.operator === 'MTC' ? [250, 236, 200] : scaled(v.color, 0.35), fog, 700, 20)
    }
    ;(model.sides || []).forEach(([f0, f1, y0, y1, key]) => {
      const side = camR > 0 ? 1 : -1
      const r = side * (W + 0.02)
      corner(v, fx, fz, f0, r, y0, faceBuf, 0)
      corner(v, fx, fz, f1, r, y0, faceBuf, 3)
      corner(v, fx, fz, f1, r, y1, faceBuf, 6)
      corner(v, fx, fz, f0, r, y1, faceBuf, 9)
      fillPoly(ctx, cam, faceBuf, css(key === 'stripe' ? mix(v.color, [250, 250, 244], 0.7) : DECAL_RGB[key], fog), null)
    })
  }

  // head and tail light glow (always at night; brake lights by day too)
  const night = LIGHT.night
  // flashing their headlights at you (on-off-on), day or night
  const flashing = v.flashT > 0 && Math.floor(v.flashT * 7) % 2 === 0
  if (v.empty || distance > 160 || (night < 0.25 && !v.braking && !flashing)) return
  const front = camF > 0
  if (!front || night >= 0.25 || flashing) {
    const rgb = front ? [255, 244, 210] : [255, 40, 30]
    const strength = front ? (flashing ? 1 : 0.85) : v.braking ? 0.9 : 0.45
    model.lights.forEach((r) => {
      const f = front ? L + 0.04 : -L - 0.04
      if (!project(cam, v.x + fx * f + fz * r, v.y + model.lightY, v.z + fz * f - fx * r, P1)) return
      ctx.fillStyle = css(rgb, 0, true)
      ctx.beginPath()
      ctx.arc(P1.x, P1.y, Math.max(0.8, 0.09 * P1.s), 0, Math.PI * 2)
      ctx.fill()
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      glow(ctx, P1.x, P1.y, clamp((front ? 1.3 : 0.7) * P1.s * (flashing ? 1.6 : 0.4 + night), 3, 90), rgb, strength * (1 - fog))
      ctx.restore()
    })
  }
}

// Where people sit, in the vehicle's frame [forward, right, head height]. Indian vehicles are
// right-hand drive.
const SEATS = {
  car: { driver: [-0.22, 0.38, 1.2], mate: [-0.22, -0.38, 1.18], back: [-1.05, 0, 1.17] },
  truck: { driver: [2.95, 0.5, 2.18], mate: [2.95, -0.45, 2.15] },
  bus: { driver: [4.6, 0.72, 2.08] },
}

// The driver (and whoever else is aboard) seen through the glass: drawn clipped to the visible
// window panes, then the glass tint and reflection laid back over them.
function drawOccupants(ctx, cam, v, fx, fz, glassFaces, fog, glassRgb) {
  if (!glassFaces.length) return
  const clip = new Path2D()
  let any = false
  glassFaces.forEach(({ idx, pts }) => {
    const sp = []
    for (const k of idx) {
      corner(v, fx, fz, pts[k][0], pts[k][1], pts[k][2], faceBuf, 0)
      if (!project(cam, faceBuf[0], faceBuf[1], faceBuf[2], P1)) return
      sp.push(P1.x, P1.y)
    }
    clip.moveTo(sp[0], sp[1])
    for (let i = 2; i < sp.length; i += 2) clip.lineTo(sp[i], sp[i + 1])
    clip.closePath()
    any = true
  })
  if (!any) return
  const seats = SEATS[v.kind]
  const people = [{ at: seats.driver, skin: v.skin, shirt: v.shirt, face: v.face }]
  const f = v.face || {}
  if (seats.mate && f.eyeGap > 0.36) people.push({ at: seats.mate, skin: v.pants[0] > 100 ? [140, 98, 70] : [120, 82, 58], shirt: v.pants, face: null })
  if (seats.back && f.nose > 0.3) people.push({ at: seats.back, skin: [130, 90, 64], shirt: [200, 200, 196], face: null })
  ;(v.passengers || []).forEach((ps, i) => people.push({
    at: [-4.4 + ps.seat * 8, i % 2 ? 0.66 : -0.66, 2.02], skin: ps.skin, shirt: ps.shirt, face: { hair: 'short', hairRgb: ps.hair, jaw: 1, eyeGap: 0.34, eyeY: 0, eyeSize: 0.1, brow: 0.6, browTilt: 0, nose: 0.2, mouthW: 0.3, smile: 0 },
  }))
  const placed = people.map((person) => {
    const [pf, pr, py] = person.at
    const x = v.x + fx * pf + fz * pr
    const z = v.z + fz * pf - fx * pr
    return { ...person, x, y: v.y + py, z, d: (x - cam.x) ** 2 + (z - cam.z) ** 2 }
  }).sort((a, b) => b.d - a.d)
  ctx.save()
  ctx.clip(clip)
  const screenDir = (fx * cam.rx + fz * cam.rz) >= 0 ? 1 : -1
  placed.forEach((person) => {
    if (!project(cam, person.x, person.y, person.z, P2)) return
    const s = P2.s
    if (s * 0.1 < 1.2) return
    const head = { x: P2.x, y: P2.y }
    const tx = cam.x - person.x
    const tz = cam.z - person.z
    const toward = (fx * tx + fz * tz) / (Math.hypot(tx, tz) || 1)
    // shoulders and seat back
    ctx.fillStyle = css([28, 28, 30], fog)
    ctx.fillRect(head.x - 0.22 * s, head.y + 0.08 * s, 0.44 * s, 0.6 * s)
    ctx.fillStyle = css(person.shirt, fog)
    ctx.beginPath()
    ctx.ellipse(head.x, head.y + 0.36 * s, 0.22 * s, 0.16 * s, 0, Math.PI, Math.PI * 2)
    ctx.rect(head.x - 0.22 * s, head.y + 0.36 * s, 0.44 * s, 0.4 * s)
    ctx.fill()
    ctx.fillStyle = css(person.skin, fog)
    ctx.fillRect(head.x - 0.045 * s, head.y + 0.06 * s, 0.09 * s, 0.16 * s)
    drawHead(ctx, head.x, head.y, 0.1 * s, person.face, person.skin, toward, screenDir, fog)
  })
  ctx.restore()
  // glass over them: tint and reflections, so they read as behind the windows
  glassFaces.forEach(({ idx, pts, ny }) => {
    idx.forEach((k, i) => corner(v, fx, fz, pts[k][0], pts[k][1], pts[k][2], faceBuf, i * 3))
    const g = glassRgb(ny)
    fillPoly(ctx, cam, faceBuf, `rgba(${g[0] | 0},${g[1] | 0},${g[2] | 0},${0.42 + (1 - LIGHT.night) * 0.12})`, null)
  })
}

// A head with its own face: skin, hair style, eyes, brows, nose, mouth, moustache or beard,
// bindi or forehead marks, glasses. toward: 1 facing the camera, 0 in profile, -1 from behind.
const PLAIN_FACE = { hair: 'short', hairRgb: [22, 20, 20], jaw: 1, eyeGap: 0.34, eyeY: 0, eyeSize: 0.1, brow: 0.7, browTilt: 0, nose: 0.2, mouthW: 0.3, smile: 0 }
function drawHead(ctx, x, y, R, faceIn, skinRgb, toward, screenDir, fog) {
  const f = faceIn || PLAIN_FACE
  const rx = R * 0.92 * (f.jaw || 1)
  const ry = R * 1.1
  const side = Math.sqrt(Math.max(0, 1 - toward * toward))
  const shift = R * 0.32 * side * screenDir * (toward >= 0 ? 1 : -1)
  const hair = css(f.hairRgb || HAIR, fog)
  const skin = css(skinRgb, fog)
  ctx.fillStyle = skin
  ctx.beginPath()
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
  ctx.fill()
  if (R > 3 && side > 0.5) {
    // ear
    ctx.fillStyle = css(scaled(skinRgb, 0.9), fog)
    ctx.beginPath()
    ctx.ellipse(x - shift * 0.6, y + ry * 0.05, R * 0.14, R * 0.22, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.fillStyle = hair
  ctx.beginPath()
  if (toward < -0.3) {
    // from behind
    if (f.hair === 'bald') ctx.ellipse(x, y + ry * 0.35, rx * 0.96, ry * 0.5, 0, 0, Math.PI)
    else ctx.ellipse(x, y - ry * 0.04, rx * 1.03, ry * (f.hair === 'long' ? 1.08 : 1.0), 0, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  if (f.hair === 'bald') {
    // a fringe of hair over the ears only
    ;[-1, 1].forEach((sign) => {
      const ex = x - shift * 0.3 + sign * rx * 0.9
      ctx.moveTo(ex + rx * 0.16, y - ry * 0.12)
      ctx.ellipse(ex, y - ry * 0.12, rx * 0.16, ry * 0.32, 0, 0, Math.PI * 2)
    })
  } else {
    const thick = f.hair === 'curly' ? 0.55 : f.hair === 'long' ? 0.45 : 0.38
    ctx.ellipse(x - shift * 0.4, y - ry * thick, rx * 1.04, ry * 0.78, 0, Math.PI, Math.PI * 2)
    if (f.hair === 'curly' && R > 4) {
      for (let i = -2; i <= 2; i += 1) {
        ctx.moveTo(x + i * rx * 0.42 + R * 0.22, y - ry * 0.85)
        ctx.arc(x + i * rx * 0.42, y - ry * 0.85, R * 0.22, 0, Math.PI * 2)
      }
    }
    if (f.hair === 'side') {
      ctx.moveTo(x + rx, y - ry * 0.4)
      ctx.ellipse(x + rx * 0.35, y - ry * 0.52, rx * 0.7, ry * 0.3, -0.3, 0, Math.PI * 2)
    }
    if (f.hair === 'long') {
      // hair framing the face down to the jaw, centre parting
      ctx.rect(x - rx * 1.04, y - ry * 0.45, rx * 0.22, ry * 1.05)
      ctx.rect(x + rx * 0.82, y - ry * 0.45, rx * 0.22, ry * 1.05)
    }
  }
  ctx.fill()
  if (R < 3.2 || toward < -0.05) return
  const show = clamp((toward + 0.05) / 0.4, 0, 1)
  const alpha0 = ctx.globalAlpha
  ctx.globalAlpha = alpha0 * (0.4 + show * 0.6)
  const cx = x + shift
  const eyeY = y - ry * 0.06 + (f.eyeY || 0) * ry
  const eyeR = Math.max(0.55, (f.eyeSize || 0.1) * R)
  const dark = css([26, 20, 18], fog)
  ;[-1, 1].forEach((sign) => {
    if (side > 0.72 && sign !== screenDir * (toward >= 0 ? 1 : -1)) return // far eye hidden in profile
    const ex = cx + sign * (f.eyeGap || 0.34) * rx * (1 - side * 0.55)
    if (R > 8) {
      ctx.fillStyle = css([240, 236, 228], fog)
      ctx.beginPath()
      ctx.ellipse(ex, eyeY, eyeR * 1.6, eyeR, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = dark
      ctx.beginPath()
      ctx.arc(ex + shift * 0.08, eyeY, eyeR * 0.85, 0, Math.PI * 2)
      ctx.fill()
    } else {
      ctx.fillStyle = dark
      ctx.beginPath()
      ctx.arc(ex, eyeY, eyeR, 0, Math.PI * 2)
      ctx.fill()
    }
    // brow
    ctx.strokeStyle = hair
    ctx.lineWidth = Math.max(0.6, R * 0.06 * (f.brow || 0.7))
    ctx.beginPath()
    ctx.moveTo(ex - R * 0.16, eyeY - R * 0.2 + sign * (f.browTilt || 0) * R * 0.1)
    ctx.lineTo(ex + R * 0.16, eyeY - R * 0.2 - sign * (f.browTilt || 0) * R * 0.1)
    ctx.stroke()
    if (f.glasses && R > 4) {
      ctx.strokeStyle = css([30, 30, 34], fog)
      ctx.lineWidth = Math.max(0.6, R * 0.04)
      ctx.beginPath()
      ctx.arc(ex, eyeY, eyeR * 2.3, 0, Math.PI * 2)
      ctx.stroke()
    }
  })
  if (R > 5) {
    // nose
    ctx.strokeStyle = css(scaled(skinRgb, 0.72), fog)
    ctx.lineWidth = Math.max(0.6, R * 0.05)
    ctx.beginPath()
    ctx.moveTo(cx, eyeY + R * 0.08)
    ctx.lineTo(cx + screenDir * side * R * 0.14, eyeY + R * (0.12 + (f.nose || 0.2)))
    ctx.lineTo(cx - R * 0.05, eyeY + R * (0.14 + (f.nose || 0.2)))
    ctx.stroke()
  }
  const mouthY = y + ry * 0.5
  const mw = (f.mouthW || 0.3) * rx * (1 - side * 0.5)
  if (f.beard === 'full') {
    ctx.fillStyle = hair
    ctx.beginPath()
    ctx.ellipse(x + shift * 0.5, y + ry * 0.35, rx * 0.98, ry * 0.68, 0, 0.05 * Math.PI, 0.95 * Math.PI)
    ctx.fill()
  } else if (f.beard === 'stubble') {
    ctx.fillStyle = `rgba(30,24,20,${0.28 * (1 - fog)})`
    ctx.beginPath()
    ctx.ellipse(x + shift * 0.5, y + ry * 0.32, rx * 0.95, ry * 0.65, 0, 0.05 * Math.PI, 0.95 * Math.PI)
    ctx.fill()
  }
  if (f.moustache) {
    ctx.fillStyle = hair
    ctx.beginPath()
    ctx.ellipse(cx, mouthY - R * 0.13, mw * 1.15, Math.max(0.6, R * 0.075), 0, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.strokeStyle = css([120, 52, 46], fog)
  ctx.lineWidth = Math.max(0.6, R * 0.055)
  ctx.beginPath()
  ctx.moveTo(cx - mw, mouthY)
  ctx.quadraticCurveTo(cx, mouthY + (f.smile || 0) * R, cx + mw, mouthY)
  ctx.stroke()
  if (f.open > 0.05 && toward > -0.2) {
    // talking: the mouth opens with each word
    ctx.fillStyle = css([74, 24, 26], fog)
    ctx.beginPath()
    ctx.ellipse(cx, mouthY + R * 0.03 * f.open, mw * 0.78, Math.max(0.6, R * 0.17 * f.open), 0, 0, Math.PI * 2)
    ctx.fill()
    if (R > 6) {
      ctx.fillStyle = css([238, 234, 224], fog)
      ctx.fillRect(cx - mw * 0.5, mouthY - R * 0.11 * f.open, mw, Math.max(0.5, R * 0.05 * f.open))
    }
  }
  if (f.bindi) {
    ctx.fillStyle = css([200, 20, 30], fog)
    ctx.beginPath()
    ctx.arc(cx, y - ry * 0.4, Math.max(0.6, R * 0.065), 0, Math.PI * 2)
    ctx.fill()
  }
  if (f.mark && R > 4) {
    // three white lines of vibhuti across the forehead
    ctx.fillStyle = css([236, 232, 222], fog)
    for (let i = 0; i < 3; i += 1) ctx.fillRect(cx - rx * 0.45, y - ry * (0.58 - i * 0.09), rx * 0.9, Math.max(0.5, R * 0.035))
  }
  ctx.globalAlpha = alpha0
}

// A seated rider: joints placed in the bike's frame and projected, so the pose holds from any angle.
export const RIDER_JOINTS = {
  hip: [-0.2, 0, 0.9], knee: [0.22, 0.2, 0.86], foot: [0.12, 0.22, 0.38],
  shoulder: [-0.12, 0.19, 1.42], elbow: [0.14, 0.25, 1.2], hand: [0.47, 0.34, 1.02],
  neck: [-0.1, 0, 1.47], head: [-0.08, 0, 1.6],
}
// the left leg at a stop: knee out, foot on the ground a little ahead of the hip
export const RIDER_DOWN = { knee: [0.04, 0.3, 0.52], foot: [0.0, 0.4, 0.04] }
function drawRider(ctx, cam, v, fx, fz, camR, fog) {
  const jointBuf = [0, 0, 0]
  const down = v.footDown || 0
  const at = (key, sign, out) => {
    let [f, r, y] = RIDER_JOINTS[key]
    if (down > 0.01 && sign < 0 && RIDER_DOWN[key]) {
      // the left leg swings off the peg to a foot flat on the road beside the bike
      const d = RIDER_DOWN[key]
      const k = down * down * (3 - 2 * down)
      f += (d[0] - f) * k; r += (d[1] - r) * k; y += (d[2] - y) * k
    }
    corner(v, fx, fz, f, r * sign, y, jointBuf, 0)
    return project(cam, jointBuf[0], jointBuf[1], jointBuf[2], out)
  }
  const pt = (key, sign) => {
    const out = { x: 0, y: 0, s: 0 }
    return at(key, sign, out) ? out : null
  }
  const near = camR >= 0 ? 1 : -1
  const pants = css(v.pants, fog)
  const shirt = css(v.shirt, fog)
  const skin = css(v.skin, fog)
  const side = (sign, dark) => {
    const hip = pt('hip', sign); const knee = pt('knee', sign); const foot = pt('foot', sign)
    const sh = pt('shoulder', sign); const el = pt('elbow', sign); const hand = pt('hand', sign)
    if (!hip || !knee || !foot || !sh || !el || !hand) return
    const s = hip.s
    const shade = (rgb) => (dark ? css(scaled(rgb, 0.8), fog) : css(rgb, fog))
    limb(ctx, hip.x, hip.y, knee.x, knee.y, 0.09 * s, 0.07 * s, dark ? shade(v.pants) : pants)
    limb(ctx, knee.x, knee.y, foot.x, foot.y, 0.065 * s, 0.05 * s, dark ? shade(v.pants) : pants)
    ctx.fillStyle = css(SHOE, fog)
    ctx.beginPath()
    ctx.arc(foot.x, foot.y, 0.06 * s, 0, Math.PI * 2)
    ctx.fill()
    limb(ctx, sh.x, sh.y, el.x, el.y, 0.06 * s, 0.05 * s, dark ? shade(v.shirt) : shirt)
    limb(ctx, el.x, el.y, hand.x, hand.y, 0.045 * s, 0.04 * s, dark ? shade(v.skin) : skin)
  }
  side(-near, true)
  // torso between the shoulders and hips
  const sl = pt('shoulder', -1); const sr = pt('shoulder', 1); const hip = pt('hip', 1); const hipL = pt('hip', -1)
  const neck = pt('neck', 1); const head = pt('head', 1)
  if (sl && sr && hip && hipL && neck && head) {
    const s = neck.s
    const hw = 0.17 * s
    const mid = { x: (hip.x + hipL.x) / 2, y: (hip.y + hipL.y) / 2 }
    const minX = Math.min(sl.x, sr.x) - 0.05 * s
    const maxX = Math.max(sl.x, sr.x) + 0.05 * s
    ctx.fillStyle = shirt
    ctx.beginPath()
    ctx.moveTo(minX, Math.min(sl.y, sr.y))
    ctx.lineTo(maxX, Math.min(sl.y, sr.y))
    ctx.lineTo(Math.max(mid.x + hw * 0.8, maxX - 0.08 * s), mid.y)
    ctx.lineTo(Math.min(mid.x - hw * 0.8, minX + 0.08 * s), mid.y)
    ctx.closePath()
    ctx.fill()
    ctx.fillStyle = skin
    ctx.fillRect(neck.x - 0.04 * s, neck.y - 0.04 * s, 0.08 * s, 0.08 * s)
    // full-face helmet with a dark visor on the front
    const helmet = v.color[0] > 180 && v.color[1] > 180 ? [190, 30, 30] : [236, 236, 232]
    ctx.fillStyle = css(helmet, fog)
    ctx.beginPath()
    ctx.ellipse(head.x, head.y, 0.14 * s, 0.155 * s, 0, 0, Math.PI * 2)
    ctx.fill()
    const front = (cam.x - v.x) * fx + (cam.z - v.z) * fz
    if (front > -0.5) {
      const vis = pt('head', 1)
      const visorF = { x: 0, y: 0, s: 0 }
      if (vis && project(cam, v.x + fx * 0.06, v.y + 1.6, v.z + fz * 0.06, visorF)) {
        ctx.fillStyle = css([24, 28, 34], fog)
        ctx.beginPath()
        ctx.ellipse((head.x + visorF.x * 2) / 3, head.y + 0.01 * s, 0.09 * s, 0.05 * s, 0, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }
  side(near, false)
}

const shadeFactor = (nx, ny, nz) => sunK(nx, ny, nz)

/* pedestrians */

const HAIR = [22, 20, 20]
const SHOE = [36, 30, 28]

function limb(ctx, x0, y0, x1, y1, w0, w1, fill) {
  // a tapered limb (a quad with round ends) from (x0, y0) to (x1, y1)
  const dx = x1 - x0
  const dy = y1 - y0
  const len = Math.hypot(dx, dy) || 1
  const nx = -dy / len
  const ny = dx / len
  ctx.fillStyle = fill
  ctx.beginPath()
  ctx.moveTo(x0 + nx * w0, y0 + ny * w0)
  ctx.lineTo(x1 + nx * w1, y1 + ny * w1)
  ctx.lineTo(x1 - nx * w1, y1 - ny * w1)
  ctx.lineTo(x0 - nx * w0, y0 - ny * w0)
  ctx.closePath()
  ctx.fill()
  ctx.beginPath()
  ctx.arc(x1, y1, w1, 0, Math.PI * 2)
  ctx.arc(x0, y0, w0, 0, Math.PI * 2)
  ctx.fill()
}

function drawPed(ctx, cam, p, distance) {
  const fog = fogFactor(distance)
  const shirt = css(p.shirt, fog)
  const skin = css(p.skin, fog)
  if (p.state === 'down' || (p.state === 'getup' && p.timer > 0.5)) {
    const y = p.y + p.hop + 0.15
    const hx = p.x + p.fallX * p.height
    const hz = p.z + p.fallZ * p.height
    if (!project(cam, p.x, y, p.z, P1) || !project(cam, hx, y, hz, P2)) return
    const mx = (P1.x + P2.x) / 2
    const my = (P1.y + P2.y) / 2
    limb(ctx, P1.x, P1.y, mx, my, Math.max(1, 0.12 * P1.s), Math.max(1, 0.14 * P1.s), css(p.saree ? p.shirt : p.dhoti ? [232, 230, 220] : p.pants, fog))
    limb(ctx, mx, my, P2.x, P2.y, Math.max(1, 0.18 * P1.s), Math.max(1, 0.16 * P2.s), shirt)
    ctx.fillStyle = skin
    ctx.beginPath()
    ctx.arc(P2.x, P2.y, Math.max(1, 0.11 * P2.s), 0, Math.PI * 2)
    ctx.fill()
    return
  }
  const crouch = p.state === 'getup' ? 0.75 : 1
  const h = p.height * crouch
  if (!project(cam, p.x, p.y + p.hop, p.z, P1)) return
  const s = P1.s
  if (s * h < 3) return
  const px = (m) => m * s

  // how we see them: toward = facing the camera, side = in profile (1) or square on (0)
  const tx = cam.x - p.x
  const tz = cam.z - p.z
  const td = Math.hypot(tx, tz) || 1
  const toward = (p.fx * tx + p.fz * tz) / td
  const side = Math.sqrt(Math.max(0, 1 - toward * toward))
  // which way their front points on screen while in profile
  const screenDir = (p.fx * cam.rx + p.fz * cam.rz) >= 0 ? 1 : -1
  const walking = p.walking
  const swing = walking ? Math.sin(p.phase) : 0
  const bob = walking ? Math.abs(Math.cos(p.phase)) * 0.025 : 0
  const x = P1.x
  const base = P1.y
  const Y = (m) => base - px(m + bob)

  // shadow
  ctx.fillStyle = `rgba(10,12,14,${0.28 * (1 - fog)})`
  ctx.beginPath()
  ctx.ellipse(x, base, px(0.3 + side * 0.08), px(0.09), 0, 0, Math.PI * 2)
  ctx.fill()

  const width = 1 - side * 0.38 // shoulders narrow in profile
  const bend = p.bend || 0 // bending down to a car window
  const hipY = Y(h * 0.52 - bend * 0.04)
  const kneeY = Y(h * 0.28)
  const footY = base - px(0.02)
  const shoulderY = Y(h * 0.8 - bend * 0.36)
  const waistY = Y(h * 0.6 - bend * 0.14)
  const stride = 0.32 * swing * (0.25 + 0.75 * side) * screenDir
  const legSpread = 0.075 * (1 - side * 0.7)
  const lowerRgb = p.dhoti ? [234, 232, 222] : p.pants

  // legs (far leg first, a touch darker); saree and dhoti hide most of them
  const leg = (sign, dark) => {
    const k = sign * stride
    const lift = walking ? Math.max(0, -sign * swing) * 0.08 : 0 // the trailing knee bends
    const hipX = x + px(sign * legSpread * (side > 0.6 ? 0.3 : 1))
    const kneeX = x + px(sign * legSpread + k * 0.55 + lift * 0.4 * screenDir)
    const footX = x + px(sign * legSpread * 1.1 + k)
    const rgb = dark ? scaled(lowerRgb, 0.82) : lowerRgb
    limb(ctx, hipX, hipY, kneeX, kneeY - px(lift), px(0.075), px(0.06), css(rgb, fog))
    limb(ctx, kneeX, kneeY - px(lift), footX, footY - px(lift * 0.6), px(0.06), px(0.045), css(p.saree || p.dhoti ? scaled(p.skin, dark ? 0.85 : 1) : rgb, fog))
    ctx.fillStyle = css(SHOE, fog)
    ctx.beginPath()
    ctx.ellipse(footX + px(0.04 * screenDir * side), footY - px(lift * 0.6), px(0.06 + 0.04 * side), px(0.035), 0, 0, Math.PI * 2)
    ctx.fill()
  }
  leg(-1, true)
  leg(1, false)

  if (p.saree) {
    // the saree falls from the waist to the ankles, flaring as she walks
    const flare = 0.22 + Math.abs(stride) * 0.25
    ctx.fillStyle = shirt
    ctx.beginPath()
    ctx.moveTo(x - px(0.16 * width), waistY)
    ctx.lineTo(x + px(0.16 * width), waistY)
    ctx.lineTo(x + px(flare * width + stride * 0.3), footY - px(0.05))
    ctx.lineTo(x - px(flare * width - stride * 0.3), footY - px(0.05))
    ctx.closePath()
    ctx.fill()
    ctx.fillStyle = css(scaled(p.shirt, 0.78), fog)
    ctx.fillRect(x - px(flare * width * 0.9), footY - px(0.16), px(flare * width * 1.8), px(0.05)) // border
  } else if (p.dhoti) {
    ctx.fillStyle = css(lowerRgb, fog)
    ctx.beginPath()
    ctx.moveTo(x - px(0.17 * width), waistY)
    ctx.lineTo(x + px(0.17 * width), waistY)
    ctx.lineTo(x + px(0.2 * width + stride * 0.2), kneeY + px(0.12))
    ctx.lineTo(x - px(0.2 * width - stride * 0.2), kneeY + px(0.12))
    ctx.closePath()
    ctx.fill()
  }

  // arms swing against the legs; the far arm is drawn before the body
  // which arm waves or points: the right hand (as we see it, the near one in profile)
  const gestureSign = side > 0.5 ? screenDir : -1
  // Pointing, worked out in the world like a real arm: the arm on the target's side swings up
  // from his side and reaches out along the line to the target, a little below shoulder height
  // (pointing down the road), elbow almost straight. Then it's seen through the camera.
  let pointArm = null
  if (p.pointX !== null && p.pointX !== undefined && (p.pointAmt || 0) > 0.01) {
    const rx = Math.cos(p.heading)
    const rz = Math.sin(p.heading)
    const tdx = p.pointX - p.x
    const tdz = p.pointZ - p.z
    const tl = Math.hypot(tdx, tdz) || 1
    const ux = tdx / tl
    const uz = tdz / tl
    const armSide = ux * rx + uz * rz >= 0 ? 1 : -1
    const a = p.pointAmt * p.pointAmt * (3 - 2 * p.pointAmt) // ease in and out
    const shY = p.y + h * 0.8 - bend * 0.36
    const shX = p.x + rx * 0.19 * armSide
    const shZ = p.z + rz * 0.19 * armSide
    const dip = 0.22 // radians below horizontal
    const reach = (k, out, drop) => [shX + ux * k * Math.cos(dip) * a + rx * armSide * out, shY - k * Math.sin(dip) * a - drop * (1 - a), shZ + uz * k * Math.cos(dip) * a + rz * armSide * out]
    const elbowW = reach(0.3, 0.03, 0.29)
    const handW = reach(0.6, 0.02, 0.55)
    const tipW = reach(0.7, 0.02, 0.62)
    const S = { x: 0, y: 0, s: 0 }
    const E = { x: 0, y: 0, s: 0 }
    const Hh = { x: 0, y: 0, s: 0 }
    const T = { x: 0, y: 0, s: 0 }
    if (project(cam, shX, shY, shZ, S) && project(cam, ...elbowW, E) && project(cam, ...handW, Hh) && project(cam, ...tipW, T)) {
      pointArm = { screenSign: S.x >= x ? 1 : -1, S, E, H: Hh, T }
    }
  }
  const arm = (sign, dark) => {
    const swingArm = -sign * stride * 0.7
    const sx = x + px(sign * 0.19 * width)
    let ex = sx + px(swingArm * 0.5 + sign * 0.02 * (1 - side))
    let ey = Y(h * 0.63 - bend * 0.3)
    let hx = sx + px(swingArm + sign * 0.03 * (1 - side))
    let hy = Y(h * 0.47 - bend * 0.22)
    if (sign === gestureSign && p.wave > 0) {
      // hand up by the head, waving side to side
      const w = Math.sin(p.phase * 3) * 0.12
      ex = sx + px(sign * 0.2)
      ey = shoulderY - px(0.12)
      hx = ex + px(sign * 0.06 + w)
      hy = ey - px(0.3)
    } else if ((p.explain || 0) > 0.01 && !(pointArm && sign === pointArm.screenSign) && (sign !== gestureSign || !pointArm)) {
      // talking with the hands: forearm raised in front, open palm moving on the stressed words
      const e = p.explain * p.explain * (3 - 2 * p.explain)
      const lift = e * (0.16 + (p.beat || 0) * 0.07 * (sign === gestureSign ? 1 : 0.6))
      const out = e * (0.07 + (p.beat || 0) * 0.04) * (sign === gestureSign ? 1 : 0.7)
      ex = sx + px(sign * (0.04 + out * 0.4)) + (ex - sx) * (1 - e)
      ey = ey - px(e * 0.03)
      hx = sx + px(sign * (0.06 + out)) + (hx - sx) * (1 - e)
      hy = Y(h * 0.47 - bend * 0.22 + lift + 0.04 * e)
    } else if (pointArm && sign === pointArm.screenSign) {
      // the pointing arm, attached at this shoulder
      const ox = sx - pointArm.S.x
      const oy = shoulderY + px(0.04) - pointArm.S.y
      ex = pointArm.E.x + ox
      ey = pointArm.E.y + oy
      hx = pointArm.H.x + ox
      hy = pointArm.H.y + oy
      const sleeve = css(dark ? scaled(p.shirt, 0.8) : p.shirt, fog)
      const arms = css(dark ? scaled(p.skin, 0.85) : p.skin, fog)
      limb(ctx, sx, shoulderY + px(0.04), ex, ey, px(0.058), px(0.046), sleeve)
      limb(ctx, ex, ey, hx, hy, px(0.044), px(0.036), arms)
      ctx.fillStyle = arms
      ctx.beginPath()
      ctx.arc(hx, hy, px(0.04), 0, Math.PI * 2)
      ctx.fill()
      // the index finger, out along the arm
      limb(ctx, hx, hy, pointArm.T.x + ox, pointArm.T.y + oy, px(0.018), px(0.014), arms)
      return
    }
    const sleeve = css(dark ? scaled(p.shirt, 0.8) : p.shirt, fog)
    const arms = css(dark ? scaled(p.skin, 0.85) : p.skin, fog)
    limb(ctx, sx, shoulderY + px(0.04), ex, ey, px(0.055), px(0.045), p.saree ? arms : sleeve)
    limb(ctx, ex, ey, hx, hy, px(0.042), px(0.035), arms)
    ctx.fillStyle = arms
    ctx.beginPath()
    ctx.arc(hx, hy + px(0.02), px(0.04), 0, Math.PI * 2)
    ctx.fill()
  }
  const farSign = side > 0.5 ? -screenDir : -1
  arm(farSign, true)

  // torso: broad shoulders, narrower waist
  ctx.fillStyle = p.saree ? css(scaled(p.shirt, 0.86), fog) : shirt
  ctx.beginPath()
  ctx.moveTo(x - px(0.21 * width), shoulderY + px(0.02))
  ctx.quadraticCurveTo(x, shoulderY - px(0.03), x + px(0.21 * width), shoulderY + px(0.02))
  ctx.lineTo(x + px(0.16 * width), waistY)
  ctx.lineTo(x + px(0.17 * width), hipY + px(0.02))
  ctx.lineTo(x - px(0.17 * width), hipY + px(0.02))
  ctx.lineTo(x - px(0.16 * width), waistY)
  ctx.closePath()
  ctx.fill()
  // side shading gives the body some roundness
  ctx.fillStyle = `rgba(0,0,0,${0.14 * (1 - fog)})`
  ctx.beginPath()
  ctx.moveTo(x + px(0.06 * width), shoulderY)
  ctx.lineTo(x + px(0.21 * width), shoulderY + px(0.02))
  ctx.lineTo(x + px(0.17 * width), hipY + px(0.02))
  ctx.lineTo(x + px(0.05 * width), hipY + px(0.02))
  ctx.closePath()
  ctx.fill()
  if (p.saree) {
    // the pallu across the chest, over the left shoulder
    ctx.fillStyle = shirt
    ctx.beginPath()
    ctx.moveTo(x - px(0.21 * width), shoulderY)
    ctx.lineTo(x - px(0.05 * width), shoulderY)
    ctx.lineTo(x + px(0.17 * width), waistY + px(0.04))
    ctx.lineTo(x + px(0.02 * width), waistY + px(0.06))
    ctx.closePath()
    ctx.fill()
  }
  if (p.bag && toward < 0.3) {
    ctx.fillStyle = css([60, 50, 44], fog)
    ctx.fillRect(x - px(0.15 * width), shoulderY + px(0.05), px(0.3 * width), px(0.3))
  }

  if (p.logo && s * h > 40) {
    // the vehnicate T-shirt: name across the chest (and across the back)
    ctx.save()
    ctx.fillStyle = css([16, 16, 18], fog, true)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `800 ${Math.max(5, px(0.068))}px "Space Grotesk", Inter, system-ui, sans-serif`
    ctx.translate(x + px(0.02 * side * screenDir), shoulderY + px(toward > -0.3 ? 0.13 : 0.1))
    ctx.scale(Math.max(0.2, width - side * 0.3), 1)
    ctx.fillText(p.logo, 0, 0)
    ctx.restore()
  }

  arm(-farSign, false)

  // neck, head and hair
  const headY = Y(h * 0.915 - bend * 0.4 - (p.nod || 0) * 0.025)
  const headR = h * 0.063
  ctx.fillStyle = skin
  ctx.fillRect(x - px(0.04), headY + px(headR * 0.6), px(0.08), shoulderY - headY - px(headR * 0.4))
  drawHead(ctx, x + px(0.02 * side * screenDir), headY, px(headR), p.face, p.skin, toward, screenDir, fog)
  if (p.longHair) {
    if (toward < 0.3) {
      // a plait down the back
      const back = toward < -0.5 ? 0 : -screenDir * px(headR * 1.35) * side
      limb(ctx, x + back, headY + px(headR * 0.6), x + back * 1.2, Y(h * 0.62), px(0.035), px(0.022), css(HAIR, fog))
    }
    if (toward < 0.5) {
      // a bun at the back of the head (behind it in profile, centred from behind)
      const back = toward < -0.5 ? 0 : -screenDir * px(headR * 0.85) * side
      ctx.fillStyle = css(HAIR, fog)
      ctx.beginPath()
      ctx.arc(x + back, headY + px(headR * 0.35), px(headR * 0.45), 0, Math.PI * 2)
      ctx.fill()
    }
  }
}

function drawWindows(ctx, cam, w, glass, fog) {
  const count = Math.max(1, Math.floor((w.len - 1.2) / 3))
  const spacing = w.len / count
  const sx = [0, 0, 0, 0]
  const sy = [0, 0, 0, 0]
  const dark = new Path2D()
  const lit = new Path2D()
  const warm = new Path2D()
  let darkCount = 0
  let litCount = 0
  let warmCount = 0
  for (let floor = 0; floor < w.floors; floor += 1) {
    const y0 = w.y0 + floor * w.floorH + 0.9
    const y1 = y0 + Math.min(1.35, w.floorH - 1.3)
    if (y1 - y0 < 0.6) continue
    for (let i = 0; i < count; i += 1) {
      const u0 = (i + 0.5) * spacing - 0.55
      const us = [u0, u0 + 1.1, u0 + 1.1, u0]
      const ys = [y0, y0, y1, y1]
      let valid = true
      for (let c = 0; c < 4; c += 1) {
        const dx = w.ax + w.ux * us[c] - cam.x
        const dz = w.az + w.uz * us[c] - cam.z
        const cz = dx * cam.fx + dz * cam.fz
        if (cz < NEAR) { valid = false; break }
        sx[c] = cam.halfW + (cam.focal * (dx * cam.rx + dz * cam.rz)) / cz
        sy[c] = cam.horizon - (cam.focal * (ys[c] - cam.eye)) / cz
      }
      if (!valid) continue
      if ((sx[0] < -40 && sx[1] < -40) || (sx[0] > cam.width + 40 && sx[1] > cam.width + 40)) continue

      let hash = Math.imul(w.seed ^ Math.imul(floor + 1, 2654435761), 1597334677) ^ Math.imul(i + 1, 3812015801)
      hash = (hash ^ (hash >>> 15)) >>> 0
      const roll = hash / 4294967296
      const isLit = LIGHT.windowLit > 0.02 && roll < LIGHT.windowLit
      const path = isLit ? (hash & 1 ? lit : warm) : dark
      if (isLit) { if (hash & 1) litCount += 1; else warmCount += 1 } else darkCount += 1
      path.moveTo(sx[0], sy[0])
      path.lineTo(sx[1], sy[1])
      path.lineTo(sx[2], sy[2])
      path.lineTo(sx[3], sy[3])
      path.closePath()
    }
  }
  if (darkCount) { ctx.fillStyle = glass; ctx.fill(dark) }
  if (litCount) { ctx.fillStyle = css([255, 222, 150], fog * 0.5, true); ctx.fill(lit) }
  if (warmCount) { ctx.fillStyle = css([255, 244, 214], fog * 0.5, true); ctx.fill(warm) }
}

function drawBuilding(ctx, cam, b, distance) {
  const fog = fogFactor(distance)
  const visible = []
  b.faces.forEach((face) => {
    const vx = face.c[0] - cam.x
    const vy = face.c[1] - cam.eye
    const vz = face.c[2] - cam.z
    if (vx * face.n[0] + vy * face.n[1] + vz * face.n[2] >= 0) return // back-facing
    visible.push([vx * vx + vy * vy + vz * vz, face])
  })
  visible.sort((a, c) => c[0] - a[0])
  const edge = distance < EDGE_DISTANCE ? 'rgba(40,36,32,.28)' : null
  const glass = css([52, 68, 80], fog)
  // black plastic water tanks (and the stair room) on flat roofs - on nearly every Chennai building
  if (b.tanks === undefined) b.tanks = roofTanks(b)
  const tanksFirst = b.tanks && cam.eye < b.height
  if (tanksFirst && distance < 160) drawTanks(ctx, cam, b, fog)
  const tex = distance < 48 && !cam.lite ? textures() : null
  visible.forEach(([, face]) => {
    const drawn = fillPoly(ctx, cam, face.p, css(face.base ? sunlit(face.base, face.n) : face.rgb, fog), edge)
    if (cam.lite) return // the mirror's small view: plain walls are enough
    if (drawn && tex && face.win) weatherWall(ctx, cam, face, tex, fog, distance)
    if (face.win && distance < WINDOW_DISTANCE) drawWindows(ctx, cam, face.win, glass, fog)
    if (face.win?.shop && distance < 110) drawShop(ctx, cam, face.win, fog, distance)
  })
  if (b.tanks && !tanksFirst && distance < 160) drawTanks(ctx, cam, b, fog)
}

export function roofTanks(b) {
  if (b.height > 45 || b.r < 3.5) return null
  const flat = b.faces.some((f) => f.n[1] > 0.97 && Math.abs(f.c[1] - b.height) < 0.6)
  if (!flat) return null
  const rnd = seeded(hash32(String(b.id)))
  const reach = Math.min(b.r * 0.28, 4)
  const list = []
  const room = rnd() < 0.55 // the stair-head room ("mumty") with the tank on top of it
  const ox = (rnd() - 0.5) * reach * 2
  const oz = (rnd() - 0.5) * reach * 2
  if (room) list.push({ room: true, x: b.x + ox, z: b.z + oz, y: b.height })
  const n = 1 + Math.floor(rnd() * 2.4)
  for (let i = 0; i < n; i += 1) {
    const tx = room && i === 0 ? b.x + ox : b.x + (rnd() - 0.5) * reach * 2
    const tz = room && i === 0 ? b.z + oz : b.z + (rnd() - 0.5) * reach * 2
    list.push({ x: tx, z: tz, y: b.height + (room && i === 0 ? 2.4 : 0), r: 0.55 + rnd() * 0.25, h: 1 + rnd() * 0.4, blue: rnd() < 0.12 })
  }
  return list
}

function drawTanks(ctx, cam, b, fog) {
  b.tanks.forEach((t) => {
    if (t.room) {
      drawBox(ctx, cam, t.x, t.z, 1, 0, 1.3, 1.3, t.y, t.y + 2.4, b.faces[0]?.rgb || [200, 196, 186], fog)
      return
    }
    drawColumn(ctx, cam, t.x, t.z, t.y, t.y + t.h, t.r, t.blue ? [40, 90, 160] : [34, 36, 38], fog, true)
  })
}

// Weathering on a plaster wall: grain in the paint, a band of dirt splashed up from the street,
// dark rain streaks running down from the parapet and the sunshade ledge over each row of windows.
// The wall's own outline is still the current path (just filled by fillPoly).
function weatherWall(ctx, cam, face, tex, fog, distance) {
  const w = face.win
  let yMin = Infinity
  let yMax = -Infinity
  for (let i = 1; i < face.p.length; i += 3) { yMin = Math.min(yMin, face.p[i]); yMax = Math.max(yMax, face.p[i]) }
  const mx = w.ax + w.ux * w.len * 0.5
  const mz = w.az + w.uz * w.len * 0.5
  if (!project(cam, mx, yMin, mz, P1) || !project(cam, mx, yMax, mz, P2)) return
  const fade = clamp((75 - distance) / 25, 0, 1) * (1 - fog)
  ctx.save()
  ctx.clip()
  const pattern = patternFor(ctx, tex.plaster)
  if (pattern?.setTransform) {
    const k = P1.s * 0.02
    pattern.setTransform(new DOMMatrix([k, 0, 0, k, P1.x, P1.y]))
    ctx.globalAlpha = 0.55 * fade
    ctx.fillStyle = pattern
    ctx.fillRect(Math.min(P1.x, P2.x) - cam.width, P2.y - 2, cam.width * 2, P1.y - P2.y + 4)
  }
  const span = P1.y - P2.y
  if (span > 2) {
    const g = ctx.createLinearGradient(0, P1.y, 0, P2.y)
    const per = 1 / Math.max(yMax - yMin, 1)
    g.addColorStop(0, 'rgba(60,46,32,.42)')
    g.addColorStop(clamp(1.3 * per, 0, 0.5), 'rgba(60,46,32,0)')
    g.addColorStop(clamp(1 - 2 * per, 0.5, 1), 'rgba(30,30,30,0)')
    g.addColorStop(1, 'rgba(30,30,30,.32)')
    ctx.globalAlpha = fade
    ctx.fillStyle = g
    ctx.fillRect(Math.min(P1.x, P2.x) - cam.width, P2.y - 2, cam.width * 2, span + 4)
  }
  // streaks and ledges, in world space so they stay on the wall
  const rnd = seeded(w.seed >>> 0)
  ctx.globalAlpha = 0.16 * fade
  const streak = css([26, 24, 22], fog)
  const n = Math.min(8, Math.floor(w.len / 2.5))
  for (let i = 0; i < n; i += 1) {
    const u = rnd() * w.len
    const width = 0.2 + rnd() * 0.5
    const len = 1 + rnd() * Math.min(5, yMax - yMin - 1)
    const y0 = yMax - 0.1
    quadBuf[0] = w.ax + w.ux * u; quadBuf[1] = y0; quadBuf[2] = w.az + w.uz * u
    quadBuf[3] = w.ax + w.ux * (u + width); quadBuf[4] = y0; quadBuf[5] = w.az + w.uz * (u + width)
    quadBuf[6] = w.ax + w.ux * (u + width * 0.6); quadBuf[7] = y0 - len; quadBuf[8] = w.az + w.uz * (u + width * 0.6)
    quadBuf[9] = w.ax + w.ux * (u + width * 0.4); quadBuf[10] = y0 - len; quadBuf[11] = w.az + w.uz * (u + width * 0.4)
    fillPoly(ctx, cam, quadBuf, streak, null)
  }
  if (w.floors > 0 && distance < 60) {
    ctx.globalAlpha = 0.3 * fade
    const ledge = css([30, 28, 26], fog)
    for (let floor = 0; floor < w.floors; floor += 1) {
      const y = w.y0 + floor * w.floorH + 0.9 + Math.min(1.35, w.floorH - 1.3) + 0.12
      if (y > yMax - 0.3) break
      quadBuf[0] = w.ax; quadBuf[1] = y; quadBuf[2] = w.az
      quadBuf[3] = w.ax + w.ux * w.len; quadBuf[4] = y; quadBuf[5] = w.az + w.uz * w.len
      quadBuf[6] = w.ax + w.ux * w.len; quadBuf[7] = y + 0.14; quadBuf[8] = w.az + w.uz * w.len
      quadBuf[9] = w.ax; quadBuf[10] = y + 0.14; quadBuf[11] = w.az
      fillPoly(ctx, cam, quadBuf, ledge, null)
    }
  }
  ctx.restore()
}

/* ------------------------------------------------------------------ metro: works and viaducts */

// An upright cylinder (pier, tank): a rectangle shaded round, with its top showing if below eye.
function drawColumn(ctx, cam, x, z, y0, y1, r, rgb, fog, lid = false) {
  if (!project(cam, x, y0, z, P1) || !project(cam, x, y1, z, P2)) return
  const w = r * P1.s
  if (w < 0.4) return
  const g = ctx.createLinearGradient(P1.x - w, 0, P1.x + w, 0)
  g.addColorStop(0, css(scaled(rgb, 0.62), fog))
  g.addColorStop(0.32, css(scaled(rgb, 1.08), fog))
  g.addColorStop(0.7, css(scaled(rgb, 0.86), fog))
  g.addColorStop(1, css(scaled(rgb, 0.55), fog))
  ctx.fillStyle = g
  ctx.fillRect(P1.x - w, P2.y, w * 2, P1.y - P2.y)
  const e = Math.abs(cam.eye - y1) * P2.s * r / Math.max(1, Math.hypot(x - cam.x, z - cam.z))
  ctx.fillStyle = css(scaled(rgb, cam.eye > y1 ? 1.15 : 0.7), fog)
  ctx.beginPath()
  ctx.ellipse(P2.x, P2.y, w, Math.max(0.5, e), 0, 0, Math.PI * 2)
  ctx.fill()
  if (lid && cam.eye > y1) {
    ctx.fillStyle = css(scaled(rgb, 0.8), fog)
    ctx.beginPath()
    ctx.ellipse(P2.x, P2.y, w * 0.35, Math.max(0.4, e * 0.35), 0, 0, Math.PI * 2)
    ctx.fill()
  }
}

// A box: centre (cx, cz), along (ux, uz), half length hu, half width hn, from y0 to y1.
function drawBox(ctx, cam, cx, cz, ux, uz, hu, hn, y0, y1, rgb, fog, under = null) {
  const nx = uz
  const nz = -ux
  const cu = (cam.x - cx) * ux + (cam.z - cz) * uz
  const cn = (cam.x - cx) * nx + (cam.z - cz) * nz
  const pt = (a, b, y, i) => {
    quadBuf[i] = cx + ux * a + nx * b
    quadBuf[i + 1] = y
    quadBuf[i + 2] = cz + uz * a + nz * b
  }
  const face = (corners, k, base = rgb) => {
    corners.forEach(([a, b, y], i) => pt(a, b, y, i * 3))
    fillPoly(ctx, cam, quadBuf, css(scaled(base, k), fog), null)
  }
  if (cam.eye < y0) face([[-hu, -hn, y0], [hu, -hn, y0], [hu, hn, y0], [-hu, hn, y0]], under ? 1 : 0.62, under || rgb)
  if (cu > hu) face([[hu, -hn, y0], [hu, hn, y0], [hu, hn, y1], [hu, -hn, y1]], 0.9)
  if (cu < -hu) face([[-hu, -hn, y0], [-hu, hn, y0], [-hu, hn, y1], [-hu, -hn, y1]], 0.82)
  if (cn > hn) face([[-hu, hn, y0], [hu, hn, y0], [hu, hn, y1], [-hu, hn, y1]], 0.96)
  if (cn < -hn) face([[-hu, -hn, y0], [hu, -hn, y0], [hu, -hn, y1], [-hu, -hn, y1]], 0.78)
  if (cam.eye > y1) face([[-hu, -hn, y1], [hu, -hn, y1], [hu, hn, y1], [-hu, hn, y1]], 1.08)
}

const HOARDING = [36, 92, 170]
function drawWorks(ctx, cam, w, distance) {
  const fog = fogFactor(distance)
  const nx = w.uz
  const nz = -w.ux
  const cn = (cam.x - w.ax) * nx + (cam.z - w.az) * nz
  const at = (u, l, y, out, i) => {
    out[i] = w.ax + w.ux * u + nx * l
    out[i + 1] = y
    out[i + 2] = w.az + w.uz * u + nz * l
  }
  const wallQuad = (u0, u1, l0, l1, y0, y1, rgb) => {
    at(u0, l0, y0, quadBuf, 0); at(u1, l1, y0, quadBuf, 3); at(u1, l1, y1, quadBuf, 6); at(u0, l0, y1, quadBuf, 9)
    fillPoly(ctx, cam, quadBuf, css(rgb, fog), null)
  }
  // dug-up ground inside
  at(0, -w.hw, 0.02, quadBuf, 0); at(w.len, -w.hw, 0.02, quadBuf, 3); at(w.len, w.hw, 0.02, quadBuf, 6); at(0, w.hw, 0.02, quadBuf, 9)
  fillPoly(ctx, cam, quadBuf, css([138, 116, 90], fog), null)
  const hoarding = (side) => {
    const l = side * w.hw
    wallQuad(0, w.len, l, l, 0, 2.5, scaled(HOARDING, side * cn > 0 ? 1 : 0.8))
    wallQuad(0, w.len, l, l, 2.12, 2.5, [236, 236, 230])
    wallQuad(0, w.len, l, l, 0, 0.32, [228, 190, 44])
    // a supporting post every 3 m
    for (let u = 0; u <= w.len; u += 3) wallQuad(u - 0.04, u + 0.04, l, l, 0, 2.5, [200, 200, 196])
    if (distance < 55 && side * cn > 0) {
      for (let u = 2; u + 8 < w.len; u += 12) {
        boardText(ctx, cam, (a, b) => {
          const out = [0, 0, 0]
          at(u + a, l + side * 0.02, 0.6 + b, out, 0)
          return out
        }, 8, 1.1, 'CHENNAI METRO RAIL', [255, 255, 255], fog, 700, 18)
      }
    }
  }
  const ends = () => {
    ;[0, w.len].forEach((u) => {
      wallQuad(u, u, -w.hw, w.hw, 0, 1.2, [232, 196, 46])
      for (let k = -w.hw + 0.3; k < w.hw; k += 0.9) wallQuad(u, u, k, k + 0.4, 0, 1.2, [24, 24, 24])
    })
  }
  const inside = () => {
    w.piers.forEach((pier) => {
      const x = w.ax + w.ux * pier.t + nx * (pier.l || 0)
      const z = w.az + w.uz * pier.t + nz * (pier.l || 0)
      const concrete = [176, 172, 164]
      if (pier.stage === 0) {
        // the rebar cage sticking out of a new footing
        drawColumn(ctx, cam, x, z, 0, 1.4, 1.0, concrete, fog)
        if (project(cam, x, 1.4, z, P1) && project(cam, x, 1.4 + pier.h * 0.6, z, P2)) {
          ctx.strokeStyle = css([128, 70, 44], fog)
          ctx.lineWidth = Math.max(0.6, 0.03 * P1.s)
          ctx.beginPath()
          for (let k = -3; k <= 3; k += 1) {
            ctx.moveTo(P1.x + k * 0.13 * P1.s, P1.y)
            ctx.lineTo(P2.x + k * 0.13 * P2.s, P2.y)
          }
          ctx.stroke()
        }
      } else if (pier.stage === 1) {
        // half poured, in its steel formwork
        drawColumn(ctx, cam, x, z, 0, pier.h * 0.6, 0.95, concrete, fog)
        drawColumn(ctx, cam, x, z, pier.h * 0.6, pier.h * 0.6 + 3, 1.05, [206, 170, 52], fog)
      } else {
        drawColumn(ctx, cam, x, z, 0, 10, 0.95, concrete, fog)
        if (pier.stage === 3) drawBox(ctx, cam, x, z, w.ux, w.uz, 1.1, 3.6, 10, 11.6, concrete, fog)
      }
    })
    if (w.crane) {
      // a mobile crane: yellow body, lattice boom up over the pier
      const u = w.len * 0.5
      const x = w.ax + w.ux * u
      const z = w.az + w.uz * u
      drawBox(ctx, cam, x, z, w.ux, w.uz, 2.2, 1.2, 0.4, 2.6, [232, 180, 40], fog)
      const tipU = u + 7
      const tip = [w.ax + w.ux * tipU, 19, w.az + w.uz * tipU]
      if (project(cam, x, 2.6, z, P1) && project(cam, tip[0], tip[1], tip[2], P2)) {
        ctx.strokeStyle = css([226, 176, 36], fog)
        ctx.lineWidth = Math.max(1, 0.5 * P1.s)
        ctx.beginPath()
        ctx.moveTo(P1.x, P1.y)
        ctx.lineTo(P2.x, P2.y)
        ctx.stroke()
        if (project(cam, tip[0], 9, tip[2], P3)) {
          ctx.strokeStyle = css([40, 40, 40], fog)
          ctx.lineWidth = Math.max(0.5, 0.04 * P2.s)
          ctx.beginPath()
          ctx.moveTo(P2.x, P2.y)
          ctx.lineTo(P3.x, P3.y)
          ctx.stroke()
        }
      }
    }
  }
  const near = cn > 0 ? 1 : -1
  hoarding(-near)
  inside()
  ends()
  hoarding(near)
}

// An elevated metro viaduct piece: box girder under a deck slab, with parapets (and on the metro
// the overhead-wire masts).
function drawViaduct(ctx, cam, v, distance) {
  const fog = fogFactor(distance)
  const concrete = [186, 182, 174]
  const nx = v.uz
  const nz = -v.ux
  drawBox(ctx, cam, v.mx, v.mz, v.ux, v.uz, v.len / 2 + 0.03, v.half * 0.62, v.y - 2.3, v.y - 0.45, scaled(concrete, 0.92), fog)
  drawBox(ctx, cam, v.mx, v.mz, v.ux, v.uz, v.len / 2 + 0.03, v.half, v.y - 0.45, v.y, concrete, fog)
  ;[1, -1].forEach((side) => {
    const o = side * (v.half - 0.12)
    drawBox(ctx, cam, v.mx + nx * o, v.mz + nz * o, v.ux, v.uz, v.len / 2 + 0.03, 0.12, v.y, v.y + 1.1, concrete, fog)
  })
  if (v.metro && distance < 160) {
    const o = -(v.half - 0.4)
    const x = v.mx + nx * o
    const z = v.mz + nz * o
    if (project(cam, x, v.y, z, P1) && project(cam, x, v.y + 5.5, z, P2) && project(cam, v.mx, v.y + 5.2, v.mz, P3)) {
      ctx.strokeStyle = css([120, 124, 128], fog)
      ctx.lineWidth = Math.max(0.6, 0.18 * P1.s)
      ctx.beginPath()
      ctx.moveTo(P1.x, P1.y)
      ctx.lineTo(P2.x, P2.y)
      ctx.lineTo(P3.x, P3.y)
      ctx.stroke()
    }
  }
}

function drawViaductPier(ctx, cam, p, distance) {
  const fog = fogFactor(distance)
  const concrete = [184, 180, 172]
  const top = p.y - 2.3
  drawColumn(ctx, cam, p.x, p.z, 0, top - 1.4, p.metro ? 1.0 : 0.8, concrete, fog)
  drawBox(ctx, cam, p.x, p.z, p.ux, p.uz, 1.1, p.half * 0.85, top - 1.4, top, concrete, fog)
}

// Ground-floor shops on a wall facing the road: a row of small ones, or one wide front for a
// restaurant, bank, supermarket, hotel. Each is open and lit (goods on display) or shuttered,
// with a painted signboard above and sometimes a striped awning. The big ones get a glass front
// and a tall fascia board running the width of the building.
function drawShop(ctx, cam, w, fog, distance) {
  const nx = w.uz
  const nz = -w.ux
  const at = (u, y, out = 0.04) => [w.ax + w.ux * u + nx * out, w.y0 + y, w.az + w.uz * u + nz * out]
  const quad = (u0, u1, y0, y1, out = 0.04, out1 = out) => {
    const a = at(u0, y0, out); const b = at(u1, y0, out); const c = at(u1, y1, out1); const d = at(u0, y1, out1)
    return [...a, ...b, ...c, ...d]
  }
  const night = LIGHT.night
  w.shop.units.forEach((shop, k) => {
    const { u0, u1 } = shop
    if (u1 - u0 < 1.2) return
    const big = shop.size || 0
    const top = big ? Math.min(w.floorH, 4.2) : Math.min(w.floorH, 3.4)
    const boardH = big === 2 ? 1.25 : big === 1 ? 0.95 : 0.75
    const front = top - boardH - 0.2
    if (big && shop.open) {
      // a glass shop front with mullions, bright inside after dark
      fillPoly(ctx, cam, quad(u0, u1, 0, front), css(lerp3([70, 96, 108], [255, 226, 170], night * 0.6), fog), null)
      if (distance < 70) {
        const n = Math.max(2, Math.round((u1 - u0) / 2.2))
        for (let i = 1; i < n; i += 1) {
          const u = u0 + ((u1 - u0) * i) / n
          fillPoly(ctx, cam, quad(u - 0.05, u + 0.05, 0, front, 0.05), css([60, 62, 66], fog), null)
        }
        fillPoly(ctx, cam, quad(u0, u1, front - 0.08, front, 0.05), css([60, 62, 66], fog), null)
      }
    } else if (shop.open) {
      fillPoly(ctx, cam, quad(u0, u1, 0, front), css(lerp3([46, 40, 34], [255, 214, 150], night * 0.55), fog), null)
      if (distance < 60) {
        // goods: shelves of colour inside
        const n = Math.max(2, Math.floor((u1 - u0) / 0.9))
        for (let i = 0; i < n; i += 1) {
          const a = u0 + ((u1 - u0) * i) / n + 0.1
          const b = u0 + ((u1 - u0) * (i + 1)) / n - 0.1
          const rgb = SHOP_GOODS[(w.seed + k * 5 + i * 7) % SHOP_GOODS.length]
          fillPoly(ctx, cam, quad(a, b, 0.5, Math.min(1.5, front - 0.2), 0.05), css(rgb, fog), null)
        }
      }
    } else {
      fillPoly(ctx, cam, quad(u0, u1, 0, front), css([118, 124, 128], fog), null)
      if (distance < 45) {
        for (let y = 0.25; y < front - 0.05; y += 0.25) fillPoly(ctx, cam, quad(u0, u1, y, y + 0.04, 0.05), css([90, 96, 100], fog), null)
      }
    }
    // signboard
    const b0 = top - boardH - 0.15
    const b1 = top - 0.15
    fillPoly(ctx, cam, quad(u0 - 0.1, u1 + 0.1, b0, b1, 0.08), css(shop.board, fog), distance < 40 ? 'rgba(0,0,0,.25)' : null)
    if (distance < (big ? 90 : 65)) {
      const light = shop.board[0] + shop.board[1] + shop.board[2] > 540
      const textW = Math.min(u1 - u0, big ? 4 + (u1 - u0) * 0.5 : u1 - u0)
      const pad = (u1 - u0 - textW) / 2
      boardText(ctx, cam, (u, y) => at(u0 + pad + u, b0 + 0.04 + y, 0.1), textW, boardH - 0.08, shop.name, light ? [180, 24, 30] : [255, 250, 236], fog, 800, 18)
    }
    if (shop.ellar) {
      // a special shop: a green strip under the board - half the bill can be paid in Ellars
      fillPoly(ctx, cam, quad(u0, u1, b0 - 0.26, b0 - 0.02, 0.09), css([18, 150, 84], fog), null)
      if (distance < 35) boardText(ctx, cam, (u, y) => at(u0 + 0.1 + u, b0 - 0.24 + y, 0.11), u1 - u0 - 0.2, 0.2, 'ELLARS ACCEPTED', [240, 255, 240], fog, 800, 10)
    }
    if (shop.awning && !big) {
      // striped awning sloping out over the footpath
      const n = Math.max(3, Math.floor((u1 - u0) / 0.6))
      for (let i = 0; i < n; i += 1) {
        const a = u0 + ((u1 - u0) * i) / n
        const b = u0 + ((u1 - u0) * (i + 1)) / n
        fillPoly(ctx, cam, quad(a, b, b0 - 0.05, b0 - 0.55, 0.1, 1.2), css(i % 2 ? [236, 232, 220] : shop.board, fog), null)
      }
    }
  })
}
const SHOP_GOODS = [[200, 60, 50], [230, 180, 50], [60, 120, 190], [70, 150, 90], [220, 120, 160], [240, 236, 220], [150, 90, 50]]

// A tree: a forked trunk under a canopy of leaf clumps. Each clump is darker underneath and lit
// on the side facing the sun; near ones get a leaf texture so they read as foliage, not blobs.
function treeShape(tree) {
  if (tree.clumps) return tree.clumps
  let seed = (Math.floor(tree.x * 7.31) * 73856093) ^ (Math.floor(tree.z * 5.17) * 19349663)
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
  const n = 5 + Math.floor(rnd() * 4)
  tree.clumps = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2 + rnd() * 0.8
    const out = i === 0 ? 0 : 0.45 + rnd() * 0.45
    return { x: Math.cos(a) * out, y: 0.72 + (i === 0 ? 0.1 : (rnd() - 0.4) * 0.28), r: i === 0 ? 0.7 : 0.42 + rnd() * 0.3 }
  })
  tree.lean = (rnd() - 0.5) * 0.25
  return tree.clumps
}

function drawTree(ctx, cam, tree, distance) {
  const dx = tree.x - cam.x
  const dz = tree.z - cam.z
  const f = dx * cam.fx + dz * cam.fz
  if (f < NEAR) return
  const scale = cam.focal / f
  const sx = cam.halfW + (dx * cam.rx + dz * cam.rz) * scale
  if (sx < -tree.r * 2 * scale || sx > cam.width + tree.r * 2 * scale) return
  const fog = fogFactor(distance)
  const baseY = cam.horizon + cam.eye * scale
  const clumps = treeShape(tree)
  const R = tree.r * scale
  const H = tree.h * scale
  // which way the sun is on screen (lit side of the canopy)
  const sunSide = (LIGHT.sun[0] * cam.rx + LIGHT.sun[2] * cam.rz) * LIGHT.day
  // trunk and two main branches
  const topX = sx + tree.lean * H
  ctx.fillStyle = css([92, 72, 56], fog)
  ctx.beginPath()
  ctx.moveTo(sx - 0.2 * scale, baseY)
  ctx.lineTo(topX - 0.09 * scale, baseY - H * 0.62)
  ctx.lineTo(topX + 0.09 * scale, baseY - H * 0.62)
  ctx.lineTo(sx + 0.2 * scale, baseY)
  ctx.fill()
  if (scale > 3) {
    ctx.strokeStyle = css([80, 62, 48], fog)
    ctx.lineWidth = Math.max(1, 0.1 * scale)
    ctx.beginPath()
    ctx.moveTo(topX, baseY - H * 0.5); ctx.lineTo(topX - R * 0.55, baseY - H * 0.7)
    ctx.moveTo(topX, baseY - H * 0.55); ctx.lineTo(topX + R * 0.5, baseY - H * 0.74)
    ctx.stroke()
  }
  const at = (c) => [topX + c.x * R, baseY - c.y * H]
  const layer = (k, dxk, dyk, rk) => {
    ctx.fillStyle = css(scaled(tree.rgb, k), fog)
    ctx.beginPath()
    clumps.forEach((c) => {
      const [x, y] = at(c)
      const r = c.r * R * rk
      ctx.moveTo(x + dxk * r + r, y + dyk * r)
      ctx.ellipse(x + dxk * r, y + dyk * r, r, r * 0.86, 0, 0, Math.PI * 2)
    })
    ctx.fill()
  }
  layer(0.58, 0, 0.12, 1) // shaded underside
  layer(0.84 + 0.12 * LIGHT.day, sunSide * 0.16, -0.1, 0.84)
  if (LIGHT.day > 0.2) layer(1.02 + 0.18 * LIGHT.day, sunSide * 0.34, -0.26, 0.5)
  const tex = distance < 60 && !cam.lite ? textures() : null
  if (tex && R > 12) {
    const pattern = patternFor(ctx, tex.leaves)
    if (pattern?.setTransform) {
      const k = clamp(scale / 40, 0.25, 2.5)
      pattern.setTransform(new DOMMatrix([k, 0, 0, k, topX, baseY]))
      ctx.save()
      ctx.beginPath()
      clumps.forEach((c) => {
        const [x, y] = at(c)
        const r = c.r * R
        ctx.moveTo(x + r, y)
        ctx.ellipse(x, y, r, r * 0.86, 0, 0, Math.PI * 2)
      })
      ctx.globalAlpha = 0.75 * (1 - fog)
      ctx.fillStyle = pattern
      ctx.fill()
      ctx.restore()
    }
  }
}

// Whether the sight line from (ax, az) to (bx, bz) passes through vehicle v's footprint
// (scaled by k) before reaching (bx, bz). Slab test in the vehicle's own frame.
function sightThroughBox(ax, az, bx, bz, v, k) {
  const fx = v.fx
  const fz = v.fz
  const L = (v.type.len / 2) * k
  const W = (v.type.wid / 2) * k
  const f0 = (ax - v.x) * fx + (az - v.z) * fz
  const r0 = (ax - v.x) * fz - (az - v.z) * fx
  const f1 = (bx - v.x) * fx + (bz - v.z) * fz
  const r1 = (bx - v.x) * fz - (bz - v.z) * fx
  if (Math.abs(f1) < L && Math.abs(r1) < W) return false // the target is inside it (touching)
  let t0 = 0
  let t1 = 1
  const slab = (p0, p1, lim) => {
    const d = p1 - p0
    if (Math.abs(d) < 1e-9) return Math.abs(p0) <= lim
    let ta = (-lim - p0) / d
    let tb = (lim - p0) / d
    if (ta > tb) [ta, tb] = [tb, ta]
    t0 = Math.max(t0, ta)
    t1 = Math.min(t1, tb)
    return t0 <= t1
  }
  return slab(f0, f1, L) && slab(r0, r1, W) && t1 < 1
}

// Whether (px, pz) lies within r of the sight line from (ax, az) to (bx, bz), on the near side.
function sightNear(ax, az, bx, bz, px, pz, r) {
  const dx = bx - ax
  const dz = bz - az
  const l2 = dx * dx + dz * dz || 1e-9
  const t = ((px - ax) * dx + (pz - az) * dz) / l2
  if (t <= 0 || t >= 1) return false
  return Math.hypot(ax + dx * t - px, az + dz * t - pz) < r
}

// Whether the sight line from (ax, az) to (bx, bz) crosses a building footprint.
function sightHits(ring, ax, az, bx, bz) {
  const n = ring.length
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const p = ring[i]
    const q = ring[j]
    const d1 = (bx - ax) * (p.z - az) - (bz - az) * (p.x - ax)
    const d2 = (bx - ax) * (q.z - az) - (bz - az) * (q.x - ax)
    if ((d1 > 0) === (d2 > 0)) continue
    const d3 = (q.x - p.x) * (az - p.z) - (q.z - p.z) * (ax - p.x)
    const d4 = (q.x - p.x) * (bz - p.z) - (q.z - p.z) * (bx - p.x)
    if ((d3 > 0) !== (d4 > 0)) return true
  }
  return false
}

// Empty plots by the road: compound walls (plastered and painted, or bare brick, stained at the
// foot, now and then a poster), gate pillars, bushes and heaps of rubble, sand, bricks or rubbish.
const FILL_DISTANCE = 140
const tintRgb = (rgb, k) => [Math.min(255, rgb[0] * k), Math.min(255, rgb[1] * k), Math.min(255, rgb[2] * k)]
const HEAP_RGB = { rubble: [150, 146, 138], sand: [196, 170, 128], bricks: [160, 84, 60], garbage: [96, 92, 80] }
const POSTER_RGB = [[230, 40, 40], [250, 210, 30], [30, 110, 200], [250, 250, 245], [30, 150, 70]]
// Street furniture Mapillary saw in its photos (driveMapillary.js), where it really stands.
function drawFurniture(ctx, cam, item, distance) {
  const fog = fogFactor(distance)
  const { x, z, nx, nz, ux, uz } = item // n: towards the road, u: along it
  const post = (h, w, rgb) => {
    if (!project(cam, x, 0, z, P1) || !project(cam, x, h, z, P2)) return
    ctx.strokeStyle = css(rgb, fog)
    ctx.lineWidth = Math.max(1, w * P1.s)
    ctx.beginPath(); ctx.moveTo(P1.x, P1.y); ctx.lineTo(P2.x, P2.y); ctx.stroke()
  }
  // a flat board facing the road: u0..u1 along, y0..y1 up, set back by back from the post
  const board = (u0, u1, y0, y1, back, rgb) => fillPoly(ctx, cam, poly4(
    x + ux * u0 - nx * back, y0, z + uz * u0 - nz * back,
    x + ux * u1 - nx * back, y0, z + uz * u1 - nz * back,
    x + ux * u1 - nx * back, y1, z + uz * u1 - nz * back,
    x + ux * u0 - nx * back, y1, z + uz * u0 - nz * back,
  ), css(rgb, fog), null)
  if (item.type === 'pole') {
    // a grey concrete electric pole with a cross-arm
    post(8.5, 0.22, [150, 148, 140])
    if (distance < 90) {
      const a = [x - ux * 0.8, 7.9, z - uz * 0.8]
      const b = [x + ux * 0.8, 7.9, z + uz * 0.8]
      if (project(cam, a[0], a[1], a[2], P1) && project(cam, b[0], b[1], b[2], P2)) {
        ctx.strokeStyle = css([70, 70, 72], fog)
        ctx.lineWidth = Math.max(1, 0.1 * P1.s)
        ctx.beginPath(); ctx.moveTo(P1.x, P1.y); ctx.lineTo(P2.x, P2.y); ctx.stroke()
      }
    }
    return
  }
  if (item.type === 'billboard') {
    // a hoarding up on two steel legs: a printed advert in blocks of colour, no brand
    const legs = [-2.4, 2.4]
    legs.forEach((u) => {
      if (project(cam, x + ux * u, 0, z + uz * u, P1) && project(cam, x + ux * u, 4, z + uz * u, P2)) {
        ctx.strokeStyle = css([80, 82, 86], fog)
        ctx.lineWidth = Math.max(1, 0.16 * P1.s)
        ctx.beginPath(); ctx.moveTo(P1.x, P1.y); ctx.lineTo(P2.x, P2.y); ctx.stroke()
      }
    })
    const palette = [[214, 40, 48], [250, 196, 20], [20, 96, 180], [30, 140, 80], [240, 120, 20], [120, 40, 140]]
    const a = palette[item.seed % palette.length]
    const b = palette[(item.seed >>> 4) % palette.length]
    board(-3, 3, 4, 7, 0, [236, 234, 226])
    board(-2.85, 0.4, 4.15, 6.85, -0.02, a)
    board(0.4, 2.85, 4.15, 6.85, -0.02, b)
    board(-2.85, 2.85, 4.15, 4.7, -0.03, [250, 250, 246])
    return
  }
  if (item.type === 'bench') {
    board(-0.9, 0.9, 0.42, 0.48, 0, [120, 86, 52])
    board(-0.9, 0.9, 0.5, 0.85, 0.22, [120, 86, 52])
    board(-0.85, -0.75, 0, 0.42, 0, [70, 70, 72])
    board(0.75, 0.85, 0, 0.42, 0, [70, 70, 72])
    return
  }
  if (item.type === 'bin') {
    board(-0.3, 0.3, 0, 0.9, 0, (item.seed % 2) ? [40, 120, 60] : [30, 90, 170])
    return
  }
  if (item.type === 'tsign') {
    post(2.6, 0.06, [150, 150, 150])
    if (distance > 70 || !project(cam, x, 2.4, z, P1)) return
    const r = Math.max(2, 0.32 * P1.s)
    ctx.save()
    ctx.translate(P1.x, P1.y)
    if (item.sign === 'regulatory') {
      // round, red ring on white (speed limit, no entry, no parking...)
      ctx.fillStyle = css([210, 30, 36], fog); ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = css([248, 248, 244], fog); ctx.beginPath(); ctx.arc(0, 0, r * 0.74, 0, Math.PI * 2); ctx.fill()
    } else if (item.sign === 'warning') {
      // triangle, red border on white (school, speed breaker, curve...)
      const tri = (k, rgb) => {
        ctx.fillStyle = css(rgb, fog)
        ctx.beginPath(); ctx.moveTo(0, -r * 1.15 * k); ctx.lineTo(r * k, r * 0.7 * k); ctx.lineTo(-r * k, r * 0.7 * k); ctx.closePath(); ctx.fill()
      }
      tri(1, [210, 30, 36]); tri(0.66, [248, 248, 244])
    } else {
      // information: blue rectangle
      ctx.fillStyle = css([24, 80, 170], fog); ctx.fillRect(-r * 1.2, -r * 0.8, r * 2.4, r * 1.6)
      ctx.fillStyle = css([248, 248, 244], fog); ctx.fillRect(-r * 0.7, -r * 0.15, r * 1.4, r * 0.3)
    }
    ctx.restore()
  }
}

// A petrol bunk: the canopy (a white roof on a coloured fascia, "PETROL" on the road side, lit
// underneath after dark), the pump islands with their dispensers and columns, and the tall price
// sign at the road corner. Plain colours only: no company marks.
function drawFuelCanopy(ctx, cam, s, distance) {
  const fog = fogFactor(distance)
  const y0 = 5
  const y1 = 5.9
  const under = lerp3([214, 214, 208], [255, 248, 226], LIGHT.night)
  drawBox(ctx, cam, s.x, s.z, s.ux, s.uz, s.hu, s.hn, y0, y1, s.colour, fog, under)
  // a white band along the middle of the fascia, with the word on the side facing the road
  if (distance > 110) return
  const nx = s.uz
  const nz = -s.ux
  const toRoad = (s.nx * nx + s.nz * nz) > 0 ? -1 : 1 // which side of the box faces the road
  const side = toRoad * (s.hn + 0.03)
  const facing = ((cam.x - s.x) * nx + (cam.z - s.z) * nz) * toRoad > s.hn
  if (!facing) return
  const at = (u, y) => [s.x + s.ux * (u - s.hu) + nx * side, y, s.z + s.uz * (u - s.hu) + nz * side]
  const band = [...at(0, 5.3), ...at(s.hu * 2, 5.3), ...at(s.hu * 2, 5.6), ...at(0, 5.6)]
  fillPoly(ctx, cam, band, css([246, 246, 240], fog), null)
  const w = Math.min(7, s.hu)
  boardText(ctx, cam, (u, y) => at(s.hu - w / 2 + u, 5.3 + y), w, 0.3, 'PETROL', s.colour, fog, 800, 14)
}

function drawFuelIsland(ctx, cam, it, distance) {
  if (distance > 100) return
  const fog = fogFactor(distance)
  const { x, z, ux, uz } = it
  // raised kerb with black-and-yellow ends, the column up to the canopy, two dispensers
  drawBox(ctx, cam, x, z, ux, uz, 3.2, 0.7, 0, 0.22, [196, 192, 182], fog)
  drawBox(ctx, cam, x + ux * 3.05, z + uz * 3.05, ux, uz, 0.15, 0.71, 0, 0.24, [236, 196, 30], fog)
  drawBox(ctx, cam, x - ux * 3.05, z - uz * 3.05, ux, uz, 0.15, 0.71, 0, 0.24, [236, 196, 30], fog)
  drawBox(ctx, cam, x, z, ux, uz, 0.22, 0.22, 0.22, it.top, [226, 226, 222], fog)
  ;[-1.7, 1.7].forEach((u) => {
    const px = x + ux * u
    const pz = z + uz * u
    drawBox(ctx, cam, px, pz, ux, uz, 0.42, 0.32, 0.22, 1.75, [240, 240, 236], fog)
    drawBox(ctx, cam, px, pz, ux, uz, 0.43, 0.33, 1.75, 2.05, it.colour, fog)
    if (distance < 45) drawBox(ctx, cam, px, pz, ux, uz, 0.3, 0.335, 1.05, 1.45, [40, 44, 50], fog) // the meter
  })
}

function drawFuelTotem(ctx, cam, it, distance) {
  const fog = fogFactor(distance)
  const { x, z, ux, uz } = it
  drawBox(ctx, cam, x, z, ux, uz, 0.18, 0.18, 0, 1.2, [150, 150, 146], fog)
  drawBox(ctx, cam, x, z, ux, uz, 0.75, 0.2, 1.2, 6.6, it.colour, fog)
  if (distance > 70) return
  // the white price panels facing the road, both ways
  ;[1, -1].forEach((k) => {
    const nx = it.nx * k * 0.21
    const nz = it.nz * k * 0.21
    for (let row = 0; row < 3; row += 1) {
      const y = 2 + row * 0.75
      fillPoly(ctx, cam, poly4(
        x - ux * 0.6 + nx, y, z - uz * 0.6 + nz,
        x + ux * 0.6 + nx, y, z + uz * 0.6 + nz,
        x + ux * 0.6 + nx, y + 0.55, z + uz * 0.6 + nz,
        x - ux * 0.6 + nx, y + 0.55, z - uz * 0.6 + nz,
      ), css(row === 2 ? [246, 246, 240] : [30, 30, 34], fog), null)
    }
  })
}

// Your home: a wooden front door with a lit "HOME" plate on the house, and a soft marker
// bobbing above it so you can find it from the street.
function drawHome(ctx, cam, it, distance) {
  const fog = fogFactor(distance)
  const at = (u, y, out = 0.05) => [it.x + it.ux * u + it.nx * out, y, it.z + it.uz * u + it.nz * out]
  const quad = (u0, u1, y0, y1, out = 0.05) => [...at(u0, y0, out), ...at(u1, y0, out), ...at(u1, y1, out), ...at(u0, y1, out)]
  const facing = (cam.x - it.x) * it.nx + (cam.z - it.z) * it.nz > 0
  if (facing && distance < 120) {
    // (with the 3D layer the door is a real one that opens: Doors3D)
    if (!it.door3d) fillPoly(ctx, cam, quad(-0.65, 0.65, 0, 2.25, 0.04), css([70, 50, 34], fog), null) // frame
    if (!it.door3d) fillPoly(ctx, cam, quad(-0.55, 0.55, 0, 2.15, 0.06), css([128, 82, 44], fog), null) // door
    if (distance < 40 && !it.door3d) {
      fillPoly(ctx, cam, quad(-0.45, 0.45, 1.2, 2.0, 0.07), css([110, 70, 38], fog), null)
      fillPoly(ctx, cam, quad(-0.45, 0.45, 0.15, 1.05, 0.07), css([110, 70, 38], fog), null)
      fillPoly(ctx, cam, quad(0.36, 0.44, 1.0, 1.1, 0.09), css([220, 190, 90], fog), null) // handle
    }
    const lit = lerp3([240, 236, 220], [255, 236, 170], LIGHT.night)
    fillPoly(ctx, cam, quad(0.8, 1.6, 1.8, 2.15, 0.07), css(lit, fog), null)
    if (distance < 50) boardText(ctx, cam, (u, y) => at(0.84 + u, 1.83 + y, 0.09), 0.72, 0.29, 'HOME', [30, 60, 120], fog, 800, 10)
  }
  // the marker: a blue diamond over the door
  const bob = Math.sin(SKY_T * 2) * 0.15
  const y = 3.4 + bob
  if (!project(cam, it.x + it.nx * 0.6, y, it.z + it.nz * 0.6, P1)) return
  const r = Math.max(5, 0.35 * P1.s)
  ctx.save()
  ctx.globalAlpha = 0.9 * (1 - fog * 0.6)
  ctx.fillStyle = '#3d8bff'
  ctx.strokeStyle = 'rgba(255,255,255,.9)'
  ctx.lineWidth = Math.max(1, r * 0.12)
  ctx.beginPath()
  ctx.moveTo(P1.x, P1.y - r); ctx.lineTo(P1.x + r * 0.7, P1.y); ctx.lineTo(P1.x, P1.y + r); ctx.lineTo(P1.x - r * 0.7, P1.y); ctx.closePath()
  ctx.fill(); ctx.stroke()
  ctx.restore()
}

// Your garage (garageHall.js): an orange marker over it. The hall itself is 3D; without WebGL it is
// painted here, box by box, furthest first.
function drawGarage(ctx, cam, it, distance) {
  if (!it.door3d) {
    const fog = fogFactor(distance)
    const at = (u, y, z) => [it.x + it.ux * u + it.nx * z, y, it.z + it.uz * u + it.nz * z]
    const cu = (cam.x - it.x) * it.ux + (cam.z - it.z) * it.uz
    const cz = (cam.x - it.x) * it.nx + (cam.z - it.z) * it.nz
    const floor = (u0, u1, z0, z1, rgb) => fillPoly(ctx, cam, [...at(u0, 0, z0), ...at(u1, 0, z0), ...at(u1, 0, z1), ...at(u0, 0, z1)], css(rgb, fog), null)
    floor(-HALL.hw, HALL.hw, -HALL.d, it.edge, [160, 158, 152])
    const boxes = PARTS.map(([u0, u1, y0, y1, z0, z1, what]) => [u0, u1, y0, y1, z0, z1, what === 'wall' ? [226, 224, 218] : what === 'post' ? [226, 116, 30] : [70, 72, 78]])
    it.shutters.forEach((s) => { if (s.open < 0.98) boxes.push([s.u - s.half, s.u + s.half, HALL.openH * s.open, HALL.openH, -0.2, 0, [176, 180, 184]]) })
    if (distance < 60) BAYS.forEach((b) => { if (b.id !== it.current) boxes.push([b.u - b.hw, b.u + b.hw, 0.3, b.hgt, b.z - b.len / 2, b.z + b.len / 2, [120, 130, 142]]) })
    boxes.map((b) => [Math.hypot((b[0] + b[1]) / 2 - cu, (b[4] + b[5]) / 2 - cz), b]).sort((p, q) => q[0] - p[0]).forEach(([, [u0, u1, y0, y1, z0, z1, rgb]]) => {
      const side = (a, b, k) => fillPoly(ctx, cam, [...at(a[0], y0, a[1]), ...at(b[0], y0, b[1]), ...at(b[0], y1, b[1]), ...at(a[0], y1, a[1])], css(scaled(rgb, k), fog), null)
      if (cz > z1) side([u0, z1], [u1, z1], 0.95)
      if (cz < z0) side([u0, z0], [u1, z0], 0.85)
      if (cu < u0) side([u0, z0], [u0, z1], 0.78)
      if (cu > u1) side([u1, z0], [u1, z1], 0.8)
      if (cam.eye < y0) fillPoly(ctx, cam, [...at(u0, y0, z0), ...at(u1, y0, z0), ...at(u1, y0, z1), ...at(u0, y0, z1)], css(scaled(rgb, 0.7), fog), null)
    })
    if (cz > 0 && distance < 120) boardText(ctx, cam, (u, y) => at(-2.5 + u, HALL.h + 0.5 + y, 0.4), 5, 0.9, 'GARAGE', [255, 176, 102], fog, 800, 10)
  }
  const bob = Math.sin(SKY_T * 2 + 1) * 0.15
  if (inHall(it, cam.x, cam.z) || !project(cam, it.x + it.nx * 0.6, HALL.h + 3.2 + bob, it.z + it.nz * 0.6, P1)) return
  const r = Math.max(5, 0.35 * P1.s)
  ctx.save()
  ctx.globalAlpha = 0.9 * (1 - fogFactor(distance) * 0.6)
  ctx.fillStyle = '#ff8a2a'
  ctx.strokeStyle = 'rgba(255,255,255,.9)'
  ctx.lineWidth = Math.max(1, r * 0.12)
  ctx.beginPath()
  ctx.moveTo(P1.x, P1.y - r); ctx.lineTo(P1.x + r * 0.7, P1.y); ctx.lineTo(P1.x, P1.y + r); ctx.lineTo(P1.x - r * 0.7, P1.y); ctx.closePath()
  ctx.fill(); ctx.stroke()
  ctx.restore()
}

function drawFill(ctx, cam, item, distance) {
  if (item.type === 'home') { drawHome(ctx, cam, item, distance); return }
  if (item.type === 'garage') { drawGarage(ctx, cam, item, distance); return }
  if (item.type === 'fuel') { drawFuelCanopy(ctx, cam, item, distance); return }
  if (item.type === 'fuelIsland') { drawFuelIsland(ctx, cam, item, distance); return }
  if (item.type === 'fuelTotem') { drawFuelTotem(ctx, cam, item, distance); return }
  if (item.type === 'tollIsland') { drawTollIsland(ctx, cam, item, distance); return }
  if (item.type === 'tollCanopy') { drawTollCanopy(ctx, cam, item, distance); return }
  if (item.type === 'tollBoom') { drawTollBoom(ctx, cam, item, distance); return }
  if (item.type === 'tollSign') { drawTollSign(ctx, cam, item, distance); return }
  if (item.type === 'pole' || item.type === 'billboard' || item.type === 'bench' || item.type === 'bin' || item.type === 'tsign') {
    drawFurniture(ctx, cam, item, distance)
    return
  }
  const fog = fogFactor(distance)
  if (item.type === 'wall') {
    const { ax, az, bx, bz, h } = item
    const facing = (cam.x - item.mx) * item.nx + (cam.z - item.mz) * item.nz < 0 // seen from the road
    const rgb = facing ? item.rgb : mix(item.rgb, [120, 116, 108], 0.3)
    fillPoly(ctx, cam, poly4(ax, 0, az, bx, 0, bz, bx, h, bz, ax, h, az), css(tintRgb(rgb, facing ? 0.92 : 0.78), fog), null)
    // coping along the top
    fillPoly(ctx, cam, poly4(ax, h, az, bx, h, bz, bx, h + 0.1, bz, ax, h + 0.1, az), css(tintRgb(rgb, 1.05), fog), null)
    if (distance > 70) return
    // grime splashed up from the road along the foot of the wall
    fillPoly(ctx, cam, poly4(ax, 0, az, bx, 0, bz, bx, 0.35, bz, ax, 0.35, az), css(tintRgb(rgb, 0.62), fog), null)
    if (!item.plaster) {
      // brick courses
      ctx.strokeStyle = css(tintRgb(rgb, 0.7), fog)
      ctx.lineWidth = 1
      for (let y = 0.3; y < h; y += 0.3) {
        if (project(cam, ax, y, az, P1) && project(cam, bx, y, bz, P2)) {
          ctx.beginPath(); ctx.moveTo(P1.x, P1.y); ctx.lineTo(P2.x, P2.y); ctx.stroke()
        }
      }
    }
    if (item.poster && facing && item.len > 3) {
      // a couple of stuck-on posters, half torn
      const n = 1 + (item.poster % 3)
      for (let i = 0; i < n; i += 1) {
        const t = (0.2 + i * 0.25 + ((item.poster >>> (i * 3)) % 10) / 60) * item.len
        const w = 0.9
        const x0 = ax + item.ux * t
        const z0 = az + item.uz * t
        const x1 = x0 + item.ux * w
        const z1 = z0 + item.uz * w
        const y0 = 0.55
        const y1 = Math.min(h - 0.1, 1.45)
        fillPoly(ctx, cam, poly4(x0 - item.nx * 0.01, y0, z0 - item.nz * 0.01, x1 - item.nx * 0.01, y0, z1 - item.nz * 0.01, x1 - item.nx * 0.01, y1, z1 - item.nz * 0.01, x0 - item.nx * 0.01, y1, z0 - item.nz * 0.01),
          css(mix(POSTER_RGB[(item.poster >>> i) % POSTER_RGB.length], rgb, 0.25), fog), null)
      }
    }
    return
  }
  if (item.type === 'gate') {
    // two square pillars either side of the opening, a rusty gate between them
    ;[-1, 1].forEach((sgn) => {
      const x = item.x + item.ux * 2 * sgn
      const z = item.z + item.uz * 2 * sgn
      const r = 0.22
      fillPoly(ctx, cam, poly4(x - item.ux * r, 0, z - item.uz * r, x + item.ux * r, 0, z + item.uz * r, x + item.ux * r, item.h, z + item.uz * r, x - item.ux * r, item.h, z - item.uz * r), css([196, 190, 178], fog), null)
    })
    if (distance < 60) {
      ctx.strokeStyle = css([70, 54, 44], fog)
      ctx.lineWidth = 1
      for (let t = -1.7; t <= 1.71; t += 0.34) {
        const x = item.x + item.ux * t
        const z = item.z + item.uz * t
        if (project(cam, x, 0.1, z, P1) && project(cam, x, item.h - 0.3, z, P2)) {
          ctx.beginPath(); ctx.moveTo(P1.x, P1.y); ctx.lineTo(P2.x, P2.y); ctx.stroke()
        }
      }
    }
    return
  }
  if (!project(cam, item.x, 0, item.z, P1)) return
  const size = item.r * P1.s
  if (size < 1) return
  if (item.type === 'bush') {
    // a few overlapping blobs of leaves in different greens
    const greens = [[78, 116, 58], [96, 132, 66], [66, 100, 52], [110, 140, 72]]
    const n = 3
    for (let i = 0; i < n; i += 1) {
      const hb = (item.k >>> (i * 4)) & 15
      const ox = ((hb % 5) - 2) * 0.22 * size
      const oy = (item.h * (0.55 + (i % 2) * 0.25)) * P1.s
      ctx.fillStyle = css(greens[(item.k + i) % greens.length], fog)
      ctx.beginPath()
      ctx.ellipse(P1.x + ox, P1.y - oy, size * (0.75 - i * 0.12), Math.max(1, item.h * P1.s * 0.55), 0, 0, Math.PI * 2)
      ctx.fill()
    }
    return
  }
  // heaps: a low mound with a few lumps on it
  const rgb = HEAP_RGB[item.kind] || HEAP_RGB.rubble
  const hh = item.h * P1.s
  ctx.fillStyle = css(rgb, fog)
  ctx.beginPath()
  ctx.ellipse(P1.x, P1.y, size, Math.max(1, size * 0.28), 0, Math.PI, 0)
  ctx.quadraticCurveTo(P1.x + size * 0.3, P1.y - hh * 1.4, P1.x - size * 0.1, P1.y - hh)
  ctx.quadraticCurveTo(P1.x - size * 0.5, P1.y - hh * 0.9, P1.x - size, P1.y)
  ctx.fill()
  if (distance > 45) return
  for (let i = 0; i < 6; i += 1) {
    const hb = (item.k >>> (i * 3)) & 31
    const lx = P1.x + ((hb % 9) - 4) / 5 * size * 0.8
    const ly = P1.y - ((hb >>> 2) % 5) / 6 * hh
    ctx.fillStyle = css(item.kind === 'garbage' ? POSTER_RGB[hb % POSTER_RGB.length] : tintRgb(rgb, 0.75 + (hb % 4) * 0.12), fog)
    ctx.fillRect(lx, ly, Math.max(1, size * 0.14), Math.max(1, size * 0.08))
  }
}

/* ------------------------------------------------------------------ sun shadows */

const shadowBuf = []
// Adds a ground polygon (flat x, z pairs) to the shadow path, always wound the same way so
// overlapping shadows merge into one even shade instead of cancelling out.
function shadowPoly(ctx, cam, path, xz, y = 0.03) {
  const n = xz.length / 2
  let area = 0
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n
    area += xz[i * 2] * xz[j * 2 + 1] - xz[j * 2] * xz[i * 2 + 1]
  }
  shadowBuf.length = n * 3
  for (let i = 0; i < n; i += 1) {
    const k = area >= 0 ? i : n - 1 - i
    shadowBuf[i * 3] = xz[k * 2]
    shadowBuf[i * 3 + 1] = y
    shadowBuf[i * 3 + 2] = xz[k * 2 + 1]
  }
  fillPoly(ctx, cam, shadowBuf, null, null, path)
}

// Everything standing in the sun throws a shadow on the ground, away from it.
// real3d: the WebGL layer's shadow maps already shade the ground for buildings, trees, decks and
// vehicles, so only the 2D things (people) are painted here.
function drawShadows(ctx, cam, world, traffic, real3d = false) {
  if (cam.lite || LIGHT.day < 0.05 || cam.eye < 0.3) return
  const ox = LIGHT.shadowX
  const oz = LIGHT.shadowZ
  const path = new Path2D()
  if (!real3d) world.grid.building.query(cam.x, cam.z, 130).forEach((b) => {
    const d = Math.hypot(b.x - cam.x, b.z - cam.z)
    if (d - b.r > (b.r < 7 ? 80 : 130) || !b.ring || !inView(cam, b.x + ox * b.height * 0.5, b.z + oz * b.height * 0.5, b.r + Math.hypot(ox, oz) * b.height)) return
    const h = b.height
    const ring = b.ring
    for (let i = 0; i < ring.length; i += 1) {
      const p = ring[i]
      const q = ring[(i + 1) % ring.length]
      shadowPoly(ctx, cam, path, [p.x, p.z, q.x, q.z, q.x + ox * h, q.z + oz * h, p.x + ox * h, p.z + oz * h])
    }
  })
  if (!real3d) world.grid.tree.query(cam.x, cam.z, 90).forEach((t) => {
    const cx = t.x + ox * t.h * 0.72
    const cz = t.z + oz * t.h * 0.72
    if (!inView(cam, cx, cz, t.r * 2)) return
    const xz = []
    const stretch = 1 + Math.hypot(ox, oz) * 0.25
    const ang = Math.atan2(oz, ox)
    for (let i = 0; i < 10; i += 1) {
      const a = (i / 10) * Math.PI * 2
      const u = Math.cos(a) * t.r * stretch
      const v = Math.sin(a) * t.r * 0.9
      xz.push(cx + u * Math.cos(ang) - v * Math.sin(ang), cz + u * Math.sin(ang) + v * Math.cos(ang))
    }
    shadowPoly(ctx, cam, path, xz)
    shadowPoly(ctx, cam, path, [t.x - 0.15, t.z, t.x + 0.15, t.z, cx + 0.1, cz, cx - 0.1, cz]) // trunk
  })
  // flyover decks shade the road beneath them
  if (!real3d) world.grid.deck.query(cam.x, cam.z, 170).forEach((seg) => {
    const y = ((seg.ya || 0) + (seg.yb || 0)) / 2
    if (y < 1.5) return
    const hw = seg.road.half + 0.6
    const nx = seg.uz * hw
    const nz = -seg.ux * hw
    const sx = ox * y
    const sz = oz * y
    shadowPoly(ctx, cam, path, [seg.ax - nx + sx, seg.az - nz + sz, seg.bx - nx + sx, seg.bz - nz + sz, seg.bx + nx + sx, seg.bz + nz + sz, seg.ax + nx + sx, seg.az + nz + sz])
  })
  if (traffic) {
    if (!real3d) traffic.vehicles.forEach((v) => {
      if (Math.abs(v.x - cam.x) > 70 || Math.abs(v.z - cam.z) > 70 || (v.y || 0) > 1) return
      const hl = v.type.len / 2
      const hw = v.type.wid / 2
      const h = v.kind === 'bus' || v.kind === 'truck' ? 1.6 : v.kind === 'bike' ? 0.5 : 0.75
      const rx = v.fz
      const rz = -v.fx
      const xz = []
      ;[[1, 1], [1, -1], [-1, -1], [-1, 1]].forEach(([a, b]) => xz.push(v.x + v.fx * hl * a + rx * hw * b + ox * h, v.z + v.fz * hl * a + rz * hw * b + oz * h))
      shadowPoly(ctx, cam, path, xz)
    })
    ;[...traffic.peds, ...(traffic.extras || [])].forEach((p) => {
      if (Math.abs(p.x - cam.x) > 45 || Math.abs(p.z - cam.z) > 45 || p.state === 'down') return
      shadowPoly(ctx, cam, path, [p.x - 0.18, p.z, p.x + 0.18, p.z, p.x + ox * 1.6 + 0.12, p.z + oz * 1.6, p.x + ox * 1.6 - 0.12, p.z + oz * 1.6])
    })
  }
  ctx.fillStyle = `rgba(28, 30, 48, ${0.34 * LIGHT.day})`
  ctx.fill(path, 'nonzero')
}

// The ground under a flyover never sees sun or a broom: packed mud, puddle stains and debris.
function drawUnderDecks(ctx, cam, world) {
  if (cam.lite) return
  const path = new Path2D()
  let any = false
  world.grid.deck.query(cam.x, cam.z, 160).forEach((seg) => {
    const y = Math.min(seg.ya || 0, seg.yb || 0)
    if (y < 2.2) return
    const hw = seg.road.half + 3
    const nx = seg.uz * hw
    const nz = -seg.ux * hw
    quadBuf[0] = seg.ax - nx; quadBuf[1] = 0; quadBuf[2] = seg.az - nz
    quadBuf[3] = seg.bx - nx; quadBuf[4] = 0; quadBuf[5] = seg.bz - nz
    quadBuf[6] = seg.bx + nx; quadBuf[7] = 0; quadBuf[8] = seg.bz + nz
    quadBuf[9] = seg.ax + nx; quadBuf[10] = 0; quadBuf[11] = seg.az + nz
    if (fillPoly(ctx, cam, quadBuf, null, null, path)) any = true
  })
  if (!any) return
  ctx.fillStyle = css([112, 98, 80], 0.1)
  ctx.fill(path)
  const tex = textures()
  if (tex) {
    groundTexture(ctx, cam, path, tex.dirt, 6, 70, 0.08, 1.05, 0.6)
    groundTexture(ctx, cam, path, tex.blotch, 9, 70, 0.5, 1.2)
  }
  // never sees the sun: darker, damp mud
  ctx.fillStyle = 'rgba(36, 28, 20, 0.28)'
  ctx.fill(path)
}


/* ------------------------------------------------------------------ 2D objects over the 3D layer */

// Where a 2D object stands, for the WebGL composite: its footprint (corners on the ground, for
// the screen box it may cover) with its height range, and the line its depth is read along (its
// length, on the side facing the camera) or a single point.
function rectAround(ax, az, bx, bz, r, along = r) {
  let ux = bx - ax
  let uz = bz - az
  const l = Math.hypot(ux, uz)
  if (l < 1e-3) { ux = 1; uz = 0 } else { ux /= l; uz /= l }
  const nx = uz * r
  const nz = -ux * r
  const ex = ux * along
  const ez = uz * along
  return [[ax - ex - nx, az - ez - nz], [ax - ex + nx, az - ez + nz], [bx + ex + nx, bz + ez + nz], [bx + ex - nx, bz + ez - nz]]
}

function objectShape(kind, o, cam) {
  if (kind === 7) {
    const hl = o.type.len / 2
    const hw = o.type.wid / 2
    const rx = o.fz
    const rz = -o.fx
    const side = (cam.x - o.x) * rx + (cam.z - o.z) * rz > 0 ? 1 : -1
    const sx = o.x + rx * hw * side
    const sz = o.z + rz * hw * side
    const tall = o.kind === 'bus' || o.kind === 'truck' ? 4.2 : o.type.len > 6 ? 3.6 : 2.4
    return {
      ax: sx - o.fx * hl, az: sz - o.fz * hl, bx: sx + o.fx * hl, bz: sz + o.fz * hl,
      foot: rectAround(o.x - o.fx * hl, o.z - o.fz * hl, o.x + o.fx * hl, o.z + o.fz * hl, hw + 0.45, 0.4),
      y0: (o.y || 0) - 0.2, h: tall + 0.4, r: hw,
    }
  }
  if (kind === 13) {
    const w = o.wall
    const ax = w.ax + w.ux * o.s0
    const az = w.az + w.uz * o.s0
    const bx = w.ax + w.ux * o.s1
    const bz = w.az + w.uz * o.s1
    return { ax, az, bx, bz, foot: rectAround(ax, az, bx, bz, 0.6, 0.3), y0: -0.3, h: HEX_WALL_H + 0.8, r: 0.5 }
  }
  const x = o.mx ?? o.x
  const z = o.mz ?? o.z
  const y0 = (o.y || 0) - 0.3
  if (o.ax !== undefined && o.bx !== undefined) {
    // walls, barriers, road works, toll pieces laid along a line
    const r = (o.hw || o.half || 0.6) + 0.8
    const h = kind === 5 ? 2.2 : kind === 12 && o.type === 'wall' ? (o.h || 2.4) + 1.2 : 9
    // off: how far its faces stand out either side of the line (the depth is taken at the face
    // nearer the camera, or a person standing beside a wide hoarding is drawn through it)
    return { ax: o.ax, az: o.az, bx: o.bx, bz: o.bz, foot: rectAround(o.ax, o.az, o.bx, o.bz, r, 0.8), y0, h, r, off: r - 0.8 }
  }
  let r = 2.5
  let h = 7.5
  // bias: how much nearer than its centre its depth is taken. Thin things (a pole, a sign post)
  // only stand a few centimetres out, or a pole just behind a vehicle is drawn through it
  let bias = null
  if (kind === 8) { r = 0.7; h = 2.4 }
  else if (kind === 4) { r = 1; h = 7 }
  else if (kind === 6) { r = 2.2; h = 6.5; bias = 0.25 }
  else if (kind === 14) { r = 4; h = 7 }
  else if (kind === 12) {
    if (o.type === 'bush') { r = (o.r || 1) + 0.4; h = (o.h || 1) + 0.6 }
    else if (o.type === 'heap') { r = (o.r || 1.5) + 0.6; h = 2 }
    else if (o.type === 'gate') { r = 3.5; h = (o.h || 2.5) + 1 }
    else if (o.type === 'pole' || o.type === 'tsign' || o.type === 'bin') { r = 1.2; h = 9.5; bias = 0.2 }
    else if (o.type === 'bench') { r = 1.6; h = 2; bias = 0.4 }
    else { r = o.len ? o.len / 2 + 2 : Math.max(4, (o.r || 0) + 2); h = 10 }
  }
  return { ax: x, az: z, bx: x, bz: z, foot: rectAround(x, z, x, z, r), y0, h, r, point: true, bias }
}

const forward = (cam, x, z) => (x - cam.x) * cam.fx + (z - cam.z) * cam.fz
const screenX = (cam, x, z) => cam.halfW + (cam.focal * ((x - cam.x) * cam.rx + (z - cam.z) * cam.rz)) / forward(cam, x, z)

// Paints one object through env.layers: straight onto the objects layer, and its depth onto
// the depth layer as the outline of its box on screen (the convex hull of the box's corners -
// boxy things like vehicles fill it almost exactly), nearer objects over farther ones.
const HULL = Array.from({ length: 8 }, () => [0, 0])
function hull(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower = []
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop()
    lower.push(p)
  }
  const upper = []
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop()
    upper.push(p)
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1))
}

function paintLayered(layers, ctx, cam, kind, o, alpha, draw) {
  const sh = objectShape(kind, o, cam)
  // the box's corners on screen; corners behind the camera are pulled up to the near plane
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity
  let n = 0
  for (let i = 0; i < 4; i += 1) {
    const [px, pz] = sh.foot[i]
    const dx = px - cam.x
    const dz = pz - cam.z
    const cz = Math.max(NEAR, dx * cam.fx + dz * cam.fz)
    const s = cam.focal / cz
    const sx = cam.halfW + (dx * cam.rx + dz * cam.rz) * s
    for (let k = 0; k < 2; k += 1) {
      const sy = cam.horizon - ((k ? sh.y0 + sh.h : sh.y0) - cam.eye) * s
      HULL[n][0] = sx
      HULL[n][1] = sy
      n += 1
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx)
      y0 = Math.min(y0, sy); y1 = Math.max(y1, sy)
    }
  }
  if (x1 < -4 || x0 > cam.width + 4 || y1 < -4 || y0 > cam.height + 4) return // off screen
  if (alpha < 1) ctx.globalAlpha = alpha
  draw(ctx)
  ctx.globalAlpha = 1
  const d = layers.depth
  d.setTransform(ctx.getTransform())
  d.fillStyle = depthStyle(d, cam, kind, sh)
  d.beginPath()
  hull(HULL).forEach(([x, y], i) => (i ? d.lineTo(x, y) : d.moveTo(x, y)))
  d.closePath()
  d.fill()
}

// the object's distance as a fill: one grey for a compact thing, a gradient along a long one
// (depth along a line is exact at the stops; perspective keeps the stops in order)
function depthStyle(c, cam, kind, sh) {
  const near = NEAR + 0.4
  let fa = forward(cam, sh.ax, sh.az)
  let fb = forward(cam, sh.bx, sh.bz)
  if (sh.point || Math.hypot(sh.bx - sh.ax, sh.bz - sh.az) < 0.5) {
    return depthGrey(Math.max(near, fa - (sh.bias ?? (kind === 8 ? 0.3 : sh.r * 0.35))))
  }
  if (sh.off > 0.05) {
    // move the line out to the face on the camera's side (never past the camera itself)
    const len = Math.hypot(sh.bx - sh.ax, sh.bz - sh.az)
    const nx = (sh.bz - sh.az) / len
    const nz = -(sh.bx - sh.ax) / len
    const cn = (cam.x - sh.ax) * nx + (cam.z - sh.az) * nz
    const k = Math.sign(cn) * Math.min(sh.off, Math.abs(cn))
    sh = { ...sh, ax: sh.ax + nx * k, az: sh.az + nz * k, bx: sh.bx + nx * k, bz: sh.bz + nz * k }
    fa = forward(cam, sh.ax, sh.az)
    fb = forward(cam, sh.bx, sh.bz)
  }
  if (fa < near && fb < near) return depthGrey(near)
  let ta = 0
  let tb = 1
  if (fa < near) ta = (near - fa) / (fb - fa)
  if (fb < near) tb = (near - fa) / (fb - fa)
  const at = (t) => [sh.ax + (sh.bx - sh.ax) * t, sh.az + (sh.bz - sh.az) * t]
  const [pax, paz] = at(ta)
  const [pbx, pbz] = at(tb)
  const sa = screenX(cam, pax, paz)
  const sb = screenX(cam, pbx, pbz)
  if (!Number.isFinite(sa) || !Number.isFinite(sb) || Math.abs(sb - sa) < 2) {
    return depthGrey(Math.max(near, Math.min(forward(cam, pax, paz), forward(cam, pbx, pbz)) - 0.3))
  }
  const g = c.createLinearGradient(sa, 0, sb, 0)
  for (let i = 0; i <= 8; i += 1) {
    const t = ta + ((tb - ta) * i) / 8
    const [px, pz] = at(t)
    g.addColorStop(clamp((screenX(cam, px, pz) - sa) / (sb - sa), 0, 1), depthGrey(Math.max(near, forward(cam, px, pz) - 0.3)))
  }
  return g
}

function drawObjects(ctx, cam, world, seconds, traffic, layers = null) {
  const objects = []
  const far = cam.lite ? 0.5 : RANGE // the mirror only needs what's near
  // with the 3D layer, buildings, trees, decks, lamps and viaducts are drawn there instead
  if (!layers) world.grid.building.query(cam.x, cam.z, BUILDING_DISTANCE * far).forEach((b) => {
    const d = Math.hypot(b.x - cam.x, b.z - cam.z)
    // small houses drop out sooner than big blocks, which keeps dense neighbourhoods fast
    const reach = (b.r < 7 ? 170 : b.r < 14 ? 240 : BUILDING_DISTANCE) * far
    if (d - b.r > reach || !inView(cam, b.x, b.z, b.r)) return
    objects.push([d - b.r * 0.5, 0, b, d])
  })
  if (!layers) world.grid.tree.query(cam.x, cam.z, TREE_DISTANCE * far).forEach((tree) => {
    const d = Math.hypot(tree.x - cam.x, tree.z - cam.z)
    if (d <= TREE_DISTANCE * far && inView(cam, tree.x, tree.z, tree.r + 1)) objects.push([d, 1, tree, d])
  })
  if (!layers) world.grid.deck.query(cam.x, cam.z, DECK_DISTANCE).forEach((seg) => {
    const d = Math.hypot(seg.mx - cam.x, seg.mz - cam.z)
    if (d > DECK_DISTANCE || !inView(cam, seg.mx, seg.mz, seg.len / 2 + seg.road.half + 1)) return
    objects.push([d, 2, seg, d])
  })
  const addLamp = (lamp) => {
    const d = Math.hypot(lamp.x - cam.x, lamp.z - cam.z)
    if (d <= LAMP_DISTANCE && inView(cam, lamp.x, lamp.z, 2)) objects.push([d, 3, lamp, d])
  }
  if (!layers) {
    world.grid.lamp.query(cam.x, cam.z, LAMP_DISTANCE).forEach(addLamp)
    world.grid.deckLamp.query(cam.x, cam.z, LAMP_DISTANCE).forEach(addLamp)
  }
  world.grid.signal.query(cam.x, cam.z, SIGNAL_DISTANCE).forEach((head) => {
    const d = Math.hypot(head.x - cam.x, head.z - cam.z)
    if (d <= SIGNAL_DISTANCE && inView(cam, head.x, head.z, 2)) objects.push([d, 4, head, d])
  })
  world.grid.barrier.query(cam.x, cam.z, BARRIER_DISTANCE).forEach((piece) => {
    if (layers && !piece.closed) return // the 3D street layer has the medians
    const d = Math.hypot(piece.mx - cam.x, piece.mz - cam.z)
    if (d <= BARRIER_DISTANCE && inView(cam, piece.mx, piece.mz, 3)) objects.push([d, 5, piece, d])
  })
  world.grid.works?.query(cam.x, cam.z, 180).forEach((w) => {
    const d = Math.hypot(w.mx - cam.x, w.mz - cam.z)
    if (d <= 180 && inView(cam, w.mx, w.mz, w.len / 2 + 4)) objects.push([d, 9, w, d])
  })
  if (!layers) world.grid.viaduct?.query(cam.x, cam.z, 320).forEach((v) => {
    const d = Math.hypot(v.mx - cam.x, v.mz - cam.z)
    if (d <= 320 && inView(cam, v.mx, v.mz, v.len / 2 + v.half)) objects.push([d + 6, 10, v, d])
  })
  if (!layers) world.grid.vpillar?.query(cam.x, cam.z, 260).forEach((p) => {
    const d = Math.hypot(p.x - cam.x, p.z - cam.z)
    if (d <= 260 && inView(cam, p.x, p.z, p.half)) objects.push([d, 11, p, d])
  })
  world.grid.sign.query(cam.x, cam.z, cam.lite ? 40 : SIGN_DISTANCE).forEach((sign) => {
    const d = Math.hypot(sign.x - cam.x, sign.z - cam.z)
    if (d <= SIGN_DISTANCE && inView(cam, sign.x, sign.z, 2)) objects.push([d, 6, sign, d])
  })
  if (!cam.lite) world.grid.fill?.query(cam.x, cam.z, FILL_DISTANCE).forEach((item) => {
    if (layers && (item.type === 'wall' || item.type === 'gate' || item.type === 'bush' || item.type === 'heap' || item.type === 'litter')) return // in 3D
    if (item.type === 'litter') return // (too small for the 2D-only picture)
    if (item.type === 'home' || item.type === 'garage') item.door3d = Boolean(layers)
    const x = item.mx ?? item.x
    const z = item.mz ?? item.z
    const d = Math.hypot(x - cam.x, z - cam.z)
    const reach = item.type === 'wall' || item.far ? FILL_DISTANCE : 80
    if (d <= reach && inView(cam, x, z, item.len ? item.len / 2 + 1 : 2)) objects.push([d, 12, item, d])
  })
  // the glass at the edge of the explored hexagons, in 12 m panes (so whatever stands beside it
  // sorts properly), with the message on boards that always face you
  if (world.grid.hexWall && !cam.lite) {
    world.grid.hexWall.query(cam.x, cam.z, HEX_WALL_DISTANCE).forEach((wall) => {
      if (!world.wallLive(wall)) return
      const n = Math.max(1, Math.round(wall.len / 12))
      const step = wall.len / n
      for (let k = 0; k < n; k += 1) {
        const mx = wall.ax + wall.ux * (k + 0.5) * step
        const mz = wall.az + wall.uz * (k + 0.5) * step
        const d = Math.hypot(mx - cam.x, mz - cam.z)
        if (d > HEX_WALL_DISTANCE || !inView(cam, mx, mz, step / 2 + 1)) continue
        objects.push([d, 13, { wall, s0: k * step, s1: (k + 1) * step, mx, mz, first: k === 0 }, d])
        if (k % 3 === 1 && d < 75) objects.push([d - 0.05, 14, { wall, mx, mz }, d])
      }
    })
  }
  if (traffic) {
    const agents = []
    if (!layers?.vehicles3d) traffic.vehicles.forEach((v) => {
      const d = Math.hypot(v.x - cam.x, v.z - cam.z)
      if (d <= VEHICLE_DRAWN && inView(cam, v.x, v.z, v.type.len)) agents.push([d, 7, v, d])
    })
    if (!layers?.people3d) [...traffic.peds, ...(traffic.extras || [])].forEach((p) => {
      const d = Math.hypot(p.x - cam.x, p.z - cam.z)
      if (d <= PED_DRAWN && d > 0.4 && inView(cam, p.x, p.z, 2)) agents.push([d, 8, p, d])
    })
    // Sorting by centre distance alone lets a big building beside the road be painted over the
    // people and cars standing in front of it, so they seem to vanish. An agent is drawn after
    // every building that can't hide it (the sight line from the camera misses the footprint).
    if (agents.length) {
      const buildings = objects.filter((o) => o[1] === 0)
      agents.forEach((agent) => {
        const a = agent[2]
        let key = agent[0]
        let floor = -Infinity
        const minX = Math.min(cam.x, a.x); const maxX = Math.max(cam.x, a.x)
        const minZ = Math.min(cam.z, a.z); const maxZ = Math.max(cam.z, a.z)
        buildings.forEach((o) => {
          if (o[0] >= agent[0]) return // already drawn before the agent
          const b = o[2]
          if (b.maxX < minX || b.minX > maxX || b.maxZ < minZ || b.minZ > maxZ || !sightHits(b.ring, cam.x, cam.z, a.x, a.z)) {
            key = Math.min(key, o[0] - 0.01)
          } else {
            floor = Math.max(floor, o[0] + 0.01)
          }
        })
        agent[0] = Math.max(key, floor)
      })
      // Vehicles are solid: someone walking behind a car (or a car behind a bus) - the sight
      // line from the camera to them passes through the vehicle's footprint - is painted before
      // it; someone standing in front of it is painted after it.
      const bodies = agents.filter((o) => o[1] === 7)
      for (let pass = 0; pass < 2; pass += 1) {
        agents.forEach((agent) => {
          const t = agent[2]
          bodies.forEach((o) => {
            if (o === agent) return
            const v = o[2]
            if (Math.abs(v.x - t.x) > 16 || Math.abs(v.z - t.z) > 16) return
            if (sightThroughBox(cam.x, cam.z, t.x, t.z, v, 0.92)) agent[0] = Math.max(agent[0], o[0] + 0.01)
            else if (agent[1] === 8 && sightNear(cam.x, cam.z, v.x, v.z, t.x, t.z, 0.45)) agent[0] = Math.min(agent[0], o[0] - 0.01)
          })
        })
      }
      agents.forEach((agent) => objects.push(agent))
    }
  }
  // A deck is solid: anything on its far side from the camera - a truck or tree under the
  // flyover seen from on top, a car on the deck seen from below - is painted before the deck
  // piece that covers it, so the deck hides it instead of it showing through the road.
  const deckKey = new Map()
  objects.forEach((o) => { if (o[1] === 2) deckKey.set(o[2], o[0]) })
  if (deckKey.size) {
    // standing or driving on a deck: everything below its level beside it (trees, houses, the
    // traffic underneath) is seen over its edge, so the deck is in front of it
    const onDeck = world.grid.deck.query(cam.x, cam.z, 4).some((seg) => {
      const dx = cam.x - seg.ax
      const dz = cam.z - seg.az
      const along = dx * seg.ux + dz * seg.uz
      if (along < -0.5 || along > seg.len + 0.5 || Math.abs(dx * seg.uz - dz * seg.ux) > seg.road.half + 0.5) return false
      return cam.eye - (seg.ya + (seg.yb - seg.ya) * clamp(along / seg.len, 0, 1)) < 2.5
    })
    objects.forEach((o) => {
      const kind = o[1]
      if (kind === 2) return
      if (kind === 0 && !onDeck) return
      const thing = o[2]
      const x = thing.mx ?? thing.x
      const z = thing.mz ?? thing.z
      const y = thing.y || 0
      const top = kind === 0 ? thing.height || 6 : kind === 1 ? thing.h : y + 2.2
      const side = onDeck ? (kind === 0 ? thing.r + 14 : 16) : 0.6
      world.grid.deck.query(x, z, onDeck ? side + 6 : 9).forEach((seg) => {
        const key = deckKey.get(seg)
        if (key === undefined || key + 0.01 <= o[0]) return
        const dx = x - seg.ax
        const dz = z - seg.az
        const along = dx * seg.ux + dz * seg.uz
        if (along < -0.3 - (onDeck ? side : 0) || along > seg.len + 0.3 + (onDeck ? side : 0)) return
        const lateral = Math.abs(dx * seg.uz - dz * seg.ux)
        if (lateral > seg.road.half + side) return
        const h = seg.ya + (seg.yb - seg.ya) * clamp(along / seg.len, 0, 1)
        if (h < 1.5) return
        if (lateral > seg.road.half + 0.6) {
          // beside the deck: only things that stay below its edge, seen from on top of it
          if (cam.eye > h + 0.05 && top < h + 0.3) o[0] = key + 0.01
          return
        }
        const camAbove = cam.eye > h + 0.05
        const under = y < h - 1
        if (camAbove === under) o[0] = key + 0.01
      })
    })
  }
  objects.sort((a, b) => b[0] - a[0]) // far to near
  if (layers) {
    objects.forEach(([, kind, object, distance]) => {
      let alpha = 1
      if (kind === 7 || kind === 8) {
        alpha = clamp(((kind === 7 ? VEHICLE_DRAWN : PED_DRAWN) - distance) / 20, 0, 1)
        if (alpha <= 0) return
      }
      paintLayered(layers, ctx, cam, kind, object, alpha, (c) => drawObject(c, cam, kind, object, distance, seconds))
    })
    return
  }
  objects.forEach(([, kind, object, distance]) => {
    if (kind === 7 || kind === 8) {
      // fade out over the last 20 m of drawing range instead of popping
      const edge = clamp(((kind === 7 ? VEHICLE_DRAWN : PED_DRAWN) - distance) / 20, 0, 1)
      if (edge <= 0) return
      ctx.globalAlpha = edge
      if (kind === 7) drawVehicle(ctx, cam, object, distance)
      else drawPed(ctx, cam, object, distance)
      ctx.globalAlpha = 1
      return
    }
    if (kind === 0) drawBuilding(ctx, cam, object, distance)
    else if (kind === 1) drawTree(ctx, cam, object, distance)
    else if (kind === 2) drawDeck(ctx, cam, object, distance)
    else if (kind === 3) drawLamp(ctx, cam, object, distance)
    else if (kind === 4) drawSignal(ctx, cam, object, distance, seconds)
    else if (kind === 5) drawBarrier(ctx, cam, object, distance)
    else if (kind === 6) drawSign(ctx, cam, object, distance)
    else if (kind === 9) drawWorks(ctx, cam, object, distance)
    else if (kind === 10) drawViaduct(ctx, cam, object, distance)
    else if (kind === 12) drawFill(ctx, cam, object, distance)
    else if (kind === 13) drawHexPane(ctx, cam, object, distance)
    else if (kind === 14) drawHexMessage(ctx, cam, object, distance)
    else drawViaductPier(ctx, cam, object, distance)
  })
}

// one object of the kinds the 2D renderer still paints over the 3D layer
function drawObject(ctx, cam, kind, object, distance, seconds) {
  if (kind === 7) drawVehicle(ctx, cam, object, distance)
  else if (kind === 8) drawPed(ctx, cam, object, distance)
  else if (kind === 4) drawSignal(ctx, cam, object, distance, seconds)
  else if (kind === 5) drawBarrier(ctx, cam, object, distance)
  else if (kind === 6) drawSign(ctx, cam, object, distance)
  else if (kind === 9) drawWorks(ctx, cam, object, distance)
  else if (kind === 12) drawFill(ctx, cam, object, distance)
  else if (kind === 13) drawHexPane(ctx, cam, object, distance)
  else if (kind === 14) drawHexMessage(ctx, cam, object, distance)
}


/* ------------------------------------------------------------------ toll plazas (driveTolls.js) */

// An island between two toll lanes: a raised kerb with yellow-and-black noses, the booth (for the
// lane on its left - the driver's side), and the columns holding up the canopy.
function drawTollIsland(ctx, cam, it, distance) {
  if (distance > 260) return
  const fog = fogFactor(distance)
  const { x, z, ux, uz, hu, hn } = it
  const parts = []
  const add = (u, fn) => {
    const px = x + ux * u
    const pz = z + uz * u
    parts.push([Math.hypot(px - cam.x, pz - cam.z), () => fn(px, pz)])
  }
  drawBox(ctx, cam, x, z, ux, uz, hu, hn, 0, 0.26, [204, 200, 190], fog)
  ;[-1, 1].forEach((e) => add(e * (hu - 0.6), (px, pz) => {
    drawBox(ctx, cam, px, pz, ux, uz, 0.6, hn + 0.01, 0, 0.27, [236, 190, 30], fog)
    if (distance < 70) drawBox(ctx, cam, px, pz, ux, uz, 0.18, hn + 0.02, 0, 0.28, [26, 26, 28], fog)
  }))
  if (it.booth !== null) add(it.booth, (px, pz) => {
    const bh = Math.min(hn - 0.1, 0.7)
    drawBox(ctx, cam, px, pz, ux, uz, 1.3, bh, 0.26, 1.1, [232, 232, 226], fog)
    drawBox(ctx, cam, px, pz, ux, uz, 1.32, bh + 0.02, 1.1, 2.2, [70, 96, 116], fog) // glass all round
    drawBox(ctx, cam, px, pz, ux, uz, 1.45, bh + 0.12, 2.2, 2.5, [28, 84, 156], fog) // roof
  })
  it.cols.forEach((u) => add(u, (px, pz) => drawBox(ctx, cam, px, pz, ux, uz, 0.28, 0.28, 0.26, CANOPY_Y0, [214, 214, 208], fog)))
  parts.sort((a, b) => b[0] - a[0]).forEach(([, fn]) => fn())
}

// A piece of the canopy over the booth line: white with a blue fascia, TOLL PLAZA on the middle
// piece, and over each lane its signal (green arrow when the boom is up, red cross when down)
// and the FASTag board.
function drawTollCanopy(ctx, cam, it, distance) {
  const fog = fogFactor(distance)
  const under = lerp3([206, 206, 200], [255, 246, 220], LIGHT.night)
  drawBox(ctx, cam, it.x, it.z, it.ux, it.uz, it.hu, it.hn, CANOPY_Y0, CANOPY_Y1, [238, 240, 242], fog, under)
  if (distance > 160) return
  const nx = it.uz // across the road (right of travel)
  const nz = -it.ux
  const cu = (cam.x - it.x) * it.ux + (cam.z - it.z) * it.uz
  const face = cu < -it.hu ? -1 : cu > it.hu ? 1 : 0 // the fascia facing the camera, if any
  if (!face) return
  const fu = face * (it.hu + 0.03)
  // across the fascia, reading left to right for someone looking at it
  const at = (n, y) => [it.x + it.ux * fu + nx * n * -face, y, it.z + it.uz * fu + nz * n * -face]
  const band = [...at(-it.hn, CANOPY_Y0 + 0.25), ...at(it.hn, CANOPY_Y0 + 0.25), ...at(it.hn, CANOPY_Y1 - 0.15), ...at(-it.hn, CANOPY_Y1 - 0.15)]
  fillPoly(ctx, cam, band, css([24, 72, 156], fog), null)
  if (it.title && face < 0) boardText(ctx, cam, (u, y) => at(-it.hn - 2.5 + u, CANOPY_Y0 + 0.3 + y), it.hn * 2 + 5, 0.65, 'TOLL PLAZA', [250, 250, 246], fog, 800, 14)
  if (it.title && face > 0) boardText(ctx, cam, (u, y) => at(-it.hn - 2.5 + u, CANOPY_Y0 + 0.3 + y), it.hn * 2 + 5, 0.65, 'HAPPY JOURNEY', [250, 250, 246], fog, 700, 14)
  if (face > 0 || !it.boom || distance > 110) return
  // over the lane: the signal lamp and the FASTag board, hung under the fascia
  const boom = it.boom
  const go = boom.open > 0.6
  const lamp = (n0, n1, y0, y1, rgb) => fillPoly(ctx, cam, [...at(n0, y0), ...at(n1, y0), ...at(n1, y1), ...at(n0, y1)], css(rgb, fog), null)
  const c = it.laneN ?? 0 // the lane's centre across this piece (edge pieces carry extra width)
  lamp(c - 0.45, c + 0.45, CANOPY_Y0 - 0.85, CANOPY_Y0 - 0.05, [24, 26, 28])
  lamp(c - 0.36, c + 0.36, CANOPY_Y0 - 0.77, CANOPY_Y0 - 0.13, go ? [40, 210, 90] : LAMP_RED)
  boardText(ctx, cam, (u, y) => at(c - 0.36 + u, CANOPY_Y0 - 0.77 + y), 0.72, 0.64, go ? '↓' : '✕', [255, 255, 255], fog, 900, 6)
  lamp(c - 0.9 + 1.0, c + 0.9 + 1.0, CANOPY_Y0 - 0.6, CANOPY_Y0 - 0.12, [236, 196, 40])
  boardText(ctx, cam, (u, y) => at(c + 0.1 + u, CANOPY_Y0 - 0.6 + y), 1.8, 0.48, 'FASTag', [24, 24, 28], fog, 800, 10)
}
const LAMP_RED = [220, 40, 30]

// The boom: a yellow post and a red-and-white arm across the lane, swinging up to open.
function drawTollBoom(ctx, cam, it, distance) {
  if (distance > 140) return
  const fog = fogFactor(distance)
  const { x, z, ux, uz, rx, rz } = it
  drawBox(ctx, cam, x, z, ux, uz, 0.22, 0.22, 0.26, 1.15, [236, 190, 30], fog)
  const theta = it.open * 1.4
  const ca = Math.cos(theta)
  const sa = Math.sin(theta)
  const y = 1.0
  const L = it.armLen
  const h = 0.12
  // arm direction: across the lane (to the left of travel = -right) and up as it opens
  const p = (s, off) => [x - rx * (ca * s - sa * off), y + sa * s + ca * off, z - rz * (ca * s - sa * off)]
  const bands = 7
  for (let i = 0; i < bands; i += 1) {
    const s0 = (i / bands) * L
    const s1 = ((i + 1) / bands) * L
    fillPoly(ctx, cam, [...p(s0, -h / 2), ...p(s1, -h / 2), ...p(s1, h / 2), ...p(s0, h / 2)], css(i % 2 ? [246, 244, 238] : [214, 40, 34], fog), null)
  }
}

// The blue board on the approach.
function drawTollSign(ctx, cam, it, distance) {
  if (distance > 220) return
  const fog = fogFactor(distance)
  const { x, z, ux, uz, rx, rz } = it
  ;[-2.2, 2.2].forEach((n) => drawBox(ctx, cam, x + rx * n, z + rz * n, ux, uz, 0.1, 0.1, 0, 3.4, [150, 152, 150], fog))
  drawBox(ctx, cam, x, z, ux, uz, 0.06, 2.7, 3.4, 5.4, [24, 72, 156], fog)
  if (distance > 120) return
  const facing = (cam.x - x) * ux + (cam.z - z) * uz < 0
  if (!facing) return
  const at = (u, yy) => [x - ux * 0.08 + rx * (u - 2.6), yy, z - uz * 0.08 + rz * (u - 2.6)]
  boardText(ctx, cam, (u, yy) => at(u, 4.55 + yy), 5.2, 0.7, 'TOLL PLAZA AHEAD', [250, 250, 246], fog, 800, 12)
  boardText(ctx, cam, (u, yy) => at(u, 3.7 + yy), 5.2, 0.6, 'FASTag lanes · slow down', [236, 196, 40], fog, 700, 12)
}

/* ------------------------------------------------------------------ cockpit & scene */

// The inside of the car, seen from the driver's seat (on the right, as in India). Everything is
// modelled in metres relative to the driver's eye - x forward (f), right (r), up (y) - and
// projected with the same lens as the world, so turning your head swings the cabin round.
const SEAT_RIGHT = 0.37 // the driver sits this far right of the car's centre line
const CL = -SEAT_RIGHT // the centre line, seen from the driver
const PLAYER_PAINT = [176, 180, 184] // silver
const MIRROR = { canvas: null, ctx: null, frame: 0, ready: false }

// A cached picture's canvas: if Chrome drops it (a graphics-process crash), every cache is
// rebuilt once it comes back, instead of drawing from a blank texture for the rest of the visit.
function texCanvas() {
  const c = document.createElement('canvas')
  c.addEventListener('contextrestored', () => resetRenderCaches())
  c.addEventListener('contextlost', () => resetRenderCaches())
  return c
}

export function resetRenderCaches() {
  TEX = undefined
  WATER = undefined
  CLOUD_ART.key = ''
  MIRROR.canvas = null
  MIRROR.ready = false
}

function cabinView(width, height, env, bounce) {
  const focal = height * 0.9
  const yaw = env.yaw
  const cy = Math.cos(yaw)
  const sy = Math.sin(yaw)
  const horizon = height * 0.38 + focal * Math.tan(clamp(env.lookPitch || 0, -0.7, 0.7)) + bounce
  const cam = { focal, cy, sy, horizon, halfW: width / 2, width, height }
  // car space -> camera space [x right, y up, z depth]
  cam.toCam = (f, r, y) => [f * sy + r * cy, y, f * cy - r * sy]
  cam.pt = (f, r, y, out) => {
    const [x, yy, z] = cam.toCam(f, r, y)
    if (z < 0.04) return false
    out.x = cam.halfW + (x * focal) / z
    out.y = horizon - (yy * focal) / z
    out.s = focal / z
    return true
  }
  return cam
}

// A cabin polygon ([f, r, y] corners), clipped at the near plane.
function cabinPoly(ctx, cab, pts, fill) {
  const camPts = pts.map(([f, r, y]) => cab.toCam(f, r, y))
  const out = []
  for (let i = 0; i < camPts.length; i += 1) {
    const a = camPts[i]
    const b = camPts[(i + 1) % camPts.length]
    const aIn = a[2] >= 0.04
    const bIn = b[2] >= 0.04
    if (aIn) out.push(a)
    if (aIn !== bIn) {
      const t = (0.04 - a[2]) / (b[2] - a[2])
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0.04])
    }
  }
  if (out.length < 3) return false
  ctx.beginPath()
  out.forEach(([x, y, z], i) => {
    const sx = clamp(cab.halfW + (x * cab.focal) / z, -20000, 20000)
    const sy = clamp(cab.horizon - (y * cab.focal) / z, -20000, 20000)
    if (i) ctx.lineTo(sx, sy)
    else ctx.moveTo(sx, sy)
  })
  ctx.closePath()
  if (fill) {
    ctx.fillStyle = fill
    ctx.fill()
  }
  return true
}

// Where the cluster's digital panel is on screen (the HTML speed / gear readout sits on it).
export const COCKPIT_LCD = { on: false, x: 0, y: 0, w: 0, h: 0 }

const night = (rgb, k = 1) => {
  // the cabin is lit by the sky: dim at night, a little warm at dusk
  const t = LIGHT.tint
  return `rgb(${(rgb[0] * t[0] * k) | 0},${(rgb[1] * t[1] * k) | 0},${(rgb[2] * t[2] * k) | 0})`
}

// What's behind the car, for the mirrors: the scene rendered looking backwards, a few times a
// second, into a small canvas.
function renderMirror(car, world, now, env, traffic) {
  if (typeof document === 'undefined' || !world) return
  if (!MIRROR.canvas) {
    MIRROR.canvas = texCanvas()
    MIRROR.canvas.width = 360
    MIRROR.canvas.height = 110
    MIRROR.ctx = MIRROR.canvas.getContext('2d')
  }
  MIRROR.frame += 1
  if (MIRROR.ready && MIRROR.frame % 4) return
  const back = { x: car.x, y: car.y, z: car.z, heading: car.heading + Math.PI, beam: 'off', steeringAngle: 0, speed: 0, impactFlash: 0 }
  MIRROR.ctx.clearRect(0, 0, 360, 110)
  drawScene(MIRROR.ctx, 360, 110, back, world, now, {
    hours: env.hours, yaw: 0, pitch: -0.02, heave: env.heave * 0.5, roll: 0, mirror: true, zoom: 1.85,
  }, traffic)
  MIRROR.ready = true
}

// Fills a rounded mirror glass at (x0, y0, w, h) with columns sx0..sx0+sw of the view behind,
// flipped left to right as a mirror shows it, cropped to the glass's shape.
function mirrorGlass(ctx, x0, y0, w, h, radius, sx0, sw) {
  ctx.save()
  ctx.beginPath()
  if (ctx.roundRect) ctx.roundRect(x0, y0, w, h, radius)
  else ctx.rect(x0, y0, w, h)
  ctx.clip()
  ctx.fillStyle = '#7d8a92'
  ctx.fillRect(x0, y0, w, h)
  if (MIRROR.ready && w > 2 && h > 2) {
    const H = MIRROR.canvas.height
    let cropW = sw
    let cropH = (sw * h) / w
    if (cropH > H) { cropH = H; cropW = (H * w) / h }
    const cx = sx0 + (sw - cropW) / 2
    const cy = (H - cropH) * 0.45
    ctx.translate(x0 + w, y0)
    ctx.scale(-1, 1)
    ctx.drawImage(MIRROR.canvas, cx, cy, cropW, cropH, 0, 0, w, h)
  }
  ctx.restore()
  // a glint across the glass
  ctx.fillStyle = 'rgba(255,255,255,.06)'
  ctx.fillRect(x0, y0, w, h * 0.3)
}

function drawCockpit(ctx, width, height, car, now, env, world, traffic) {
  // the driver's head lags the body: the cabin moves against the heave, plus engine idle shiver
  const bounce = -(env.heave || 0) * height * 0.22 + Math.sin(now * 0.012) * (Math.abs(car.speed) > 5 ? 0.6 : 0) + (env.shakeY || 0) * 0.5
  const cab = cabinView(width, height, env, bounce)
  const P = { x: 0, y: 0, s: 0 }
  const Q = { x: 0, y: 0, s: 0 }
  renderMirror(car, world, now, env, traffic)

  // ---- the bonnet, out beyond the windscreen: silver paint with the sky in it
  // it curves down at the front and over the wings, so its edge is a gentle arc
  const bonnet = [[1.05, CL - 0.7, -0.36], [1.05, CL + 0.7, -0.36], [1.9, CL + 0.8, -0.45], [2.35, CL + 0.66, -0.53], [2.46, CL + 0.3, -0.55], [2.5, CL, -0.555], [2.46, CL - 0.3, -0.55], [2.35, CL - 0.66, -0.53], [1.9, CL - 0.8, -0.45]]
  if (cabinPoly(ctx, cab, bonnet, null)) {
    const top = cab.pt(2.5, CL, -0.555, P) ? P.y : height * 0.5
    const bot = cab.pt(1.05, CL, -0.36, Q) ? Q.y : height * 0.7
    const g = ctx.createLinearGradient(0, top, 0, bot)
    const sky = LIGHT.haze
    g.addColorStop(0, night(mix(PLAYER_PAINT, [70, 74, 80], 0.35)))
    g.addColorStop(0.25, `rgb(${mix(PLAYER_PAINT, sky, 0.55).map((c) => c | 0).join(',')})`)
    g.addColorStop(0.6, night(PLAYER_PAINT, 0.95))
    g.addColorStop(1, night(PLAYER_PAINT, 0.7))
    ctx.fillStyle = g
    ctx.fill()
    // the sky's highlight down the middle, darker over the wings
    if (cab.pt(1.6, CL - 0.8, -0.42, P) && cab.pt(1.6, CL + 0.8, -0.42, Q)) {
      const side = ctx.createLinearGradient(P.x, 0, Q.x, 0)
      side.addColorStop(0, 'rgba(20,24,28,.35)')
      side.addColorStop(0.5, 'rgba(255,255,255,.12)')
      side.addColorStop(1, 'rgba(20,24,28,.35)')
      ctx.fillStyle = side
      ctx.fill()
    }
    // the two creases down the bonnet
    ctx.strokeStyle = 'rgba(40,44,48,.25)'
    ctx.lineWidth = 1.2
    ;[-0.32, 0.32].forEach((o) => {
      if (cab.pt(1.1, CL + o, -0.365, P) && cab.pt(2.4, CL + o * 0.8, -0.54, Q)) {
        ctx.beginPath()
        ctx.moveTo(P.x, P.y)
        ctx.lineTo(Q.x, Q.y)
        ctx.stroke()
      }
    })
  }
  // the windscreen: faint reflection of the dashboard on the glass, a little tint at the top
  if (cab.pt(1.05, CL, -0.36, P)) {
    const g = ctx.createLinearGradient(0, P.y - height * 0.07, 0, P.y)
    g.addColorStop(0, 'rgba(190,196,200,0)')
    g.addColorStop(1, 'rgba(190,196,200,.10)')
    ctx.fillStyle = g
    ctx.fillRect(0, P.y - height * 0.07, width, height * 0.07)
  }
  const shade = ctx.createLinearGradient(0, 0, 0, height * 0.16)
  shade.addColorStop(0, 'rgba(20, 40, 46, .28)')
  shade.addColorStop(1, 'rgba(20, 40, 46, 0)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, width, height * 0.16)

  // ---- wipers parked at the bottom of the glass (they park towards the left on a right-hand drive)
  ctx.strokeStyle = night([16, 17, 18])
  ctx.lineCap = 'round'
  ;[[CL + 0.38, CL - 0.42], [CL - 0.22, CL - 0.95]].forEach(([r0, r1]) => {
    if (cab.pt(1.03, r0, -0.345, P) && cab.pt(1.03, r1, -0.338, Q)) {
      ctx.lineWidth = Math.max(1.2, 0.009 * P.s)
      ctx.beginPath()
      ctx.moveTo(P.x, P.y)
      ctx.lineTo(Q.x, Q.y)
      ctx.stroke()
    }
  })

  // ---- the dashboard: top surface (catching the sky), then the face towards the driver
  cabinPoly(ctx, cab, [[1.06, CL - 0.95, -0.362], [1.06, CL + 0.78, -0.362], [0.6, CL + 0.78, -0.3], [0.6, CL - 0.95, -0.3]], night([62, 63, 64]))
  // the binnacle over the instruments
  cabinPoly(ctx, cab, [[0.84, -0.24, -0.33], [0.84, 0.24, -0.33], [0.62, 0.26, -0.235], [0.62, -0.26, -0.235]], night([44, 45, 47]))
  cabinPoly(ctx, cab, [[0.62, CL - 0.95, -0.3], [0.62, CL + 0.78, -0.3], [0.5, CL + 0.78, -0.9], [0.5, CL - 0.95, -0.9]], night([30, 31, 33]))
  // instrument cluster: speedometer and rev counter, needles alive
  cabinPoly(ctx, cab, [[0.68, -0.21, -0.255], [0.68, 0.21, -0.255], [0.66, 0.21, -0.36], [0.66, -0.21, -0.36]], '#07090a')
  const kmh = Math.abs(car.speed)
  const gearTop = [0, 18, 36, 58, 86, 130, 220]
  let gear = 1
  while (gear < gearTop.length - 1 && kmh > gearTop[gear]) gear += 1
  const revs = Math.abs(car.speed) < 0.5 ? 0.85 : 1 + ((kmh - gearTop[gear - 1]) / (gearTop[gear] - gearTop[gear - 1])) * 3.6
  // the digital panel between the dials: the HTML speed / F-R readout is laid over it exactly
  {
    const lcd = [[0.668, -0.058, -0.272], [0.668, 0.058, -0.272], [0.664, 0.058, -0.338], [0.664, -0.058, -0.338]]
    const pts = lcd.map(([f, r, y]) => { const o = { x: 0, y: 0, s: 0 }; return cab.pt(f, r, y, o) ? o : null })
    COCKPIT_LCD.on = false
    if (!pts.some((q) => !q)) {
      const x0 = Math.min(...pts.map((q) => q.x))
      const x1 = Math.max(...pts.map((q) => q.x))
      const y0 = Math.min(...pts.map((q) => q.y))
      const y1 = Math.max(...pts.map((q) => q.y))
      const g = ctx.createLinearGradient(0, y0, 0, y1)
      g.addColorStop(0, '#0b1a22')
      g.addColorStop(1, '#050c10')
      ctx.fillStyle = g
      ctx.beginPath()
      if (ctx.roundRect) ctx.roundRect(x0, y0, x1 - x0, y1 - y0, (y1 - y0) * 0.14)
      else ctx.rect(x0, y0, x1 - x0, y1 - y0)
      ctx.fill()
      ctx.strokeStyle = 'rgba(120,170,190,.18)'
      ctx.lineWidth = 1
      ctx.stroke()
      // a soft sky reflection across the top of the glass
      ctx.fillStyle = 'rgba(200,225,240,.05)'
      ctx.fillRect(x0, y0, x1 - x0, (y1 - y0) * 0.35)
      Object.assign(COCKPIT_LCD, { on: true, x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 })
    }
  }
  ;[[-0.115, kmh / 200, 'km/h'], [0.115, revs / 8, 'x1000']].forEach(([r, t, label]) => {
    if (!cab.pt(0.665, r, -0.305, P)) return
    const R = 0.05 * P.s
    ctx.fillStyle = '#0c1012'
    ctx.beginPath()
    ctx.arc(P.x, P.y, R, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = 'rgba(200,220,235,.75)'
    ctx.lineWidth = Math.max(1, R * 0.05)
    ctx.beginPath()
    ctx.arc(P.x, P.y, R * 0.92, Math.PI * 0.75, Math.PI * 2.25)
    ctx.stroke()
    for (let i = 0; i <= 10; i += 1) {
      const a = Math.PI * 0.75 + (i / 10) * Math.PI * 1.5
      ctx.beginPath()
      ctx.moveTo(P.x + Math.cos(a) * R * 0.92, P.y + Math.sin(a) * R * 0.92)
      ctx.lineTo(P.x + Math.cos(a) * R * 0.78, P.y + Math.sin(a) * R * 0.78)
      ctx.stroke()
    }
    const a = Math.PI * 0.75 + clamp(t, 0, 1) * Math.PI * 1.5
    ctx.strokeStyle = '#ff5a2a'
    ctx.lineWidth = Math.max(1.5, R * 0.07)
    ctx.beginPath()
    ctx.moveTo(P.x, P.y)
    ctx.lineTo(P.x + Math.cos(a) * R * 0.85, P.y + Math.sin(a) * R * 0.85)
    ctx.stroke()
    if (R > 14) {
      ctx.fillStyle = 'rgba(200,220,235,.7)'
      ctx.font = `600 ${Math.round(R * 0.2)}px Inter, system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.fillText(label, P.x, P.y + R * 0.5)
    }
  })
  // centre console: the AC vents (no screen on the dash)
  ;[CL - 0.08, CL + 0.08, 0.3, CL - 0.82].forEach((r) => {
    cabinPoly(ctx, cab, [[0.61, r - 0.055, -0.335], [0.61, r + 0.055, -0.335], [0.6, r + 0.055, -0.385], [0.6, r - 0.055, -0.385]], night([14, 15, 16]))
    ctx.strokeStyle = night([60, 62, 64])
    ctx.lineWidth = 1
    for (let k = 1; k < 4; k += 1) {
      const y = -0.335 - k * 0.0125
      if (cab.pt(0.605, r - 0.05, y, P) && cab.pt(0.605, r + 0.05, y, Q)) {
        ctx.beginPath()
        ctx.moveTo(P.x, P.y)
        ctx.lineTo(Q.x, Q.y)
        ctx.stroke()
      }
    }
  })
  // ---- the right door below the window line, beyond the pillar
  cabinPoly(ctx, cab, [[1.0, 0.33, -0.36], [0.2, 0.37, -0.2], [0.2, 0.37, -1.0], [1.0, 0.33, -1.0]], night([40, 41, 43]))
  cabinPoly(ctx, cab, [[1.0, -1.07, -0.36], [0.2, -1.1, -0.2], [0.2, -1.1, -1.0], [1.0, -1.07, -1.0]], night([40, 41, 43]))

  // ---- wing mirrors on both doors, at the front corner of the window just behind the A-pillar
  // (the left one shows when you look left)
  ;[[0.45, 1, 0.355], [-1.18, -1, -1.09]].forEach(([rIn, side, door]) => {
    const corners = [[0.86, rIn, -0.15], [0.86, rIn + side * 0.2, -0.15], [0.86, rIn + side * 0.2, -0.28], [0.86, rIn, -0.28]]
    // the mount: a wedge from the door skin out to the mirror housing
    cabinPoly(ctx, cab, [[0.9, door, -0.3], [0.8, door, -0.3], [0.84, rIn + side * 0.02, -0.25], [0.88, rIn + side * 0.02, -0.22]], night([26, 27, 29]))
    if (!cabinPoly(ctx, cab, corners.map(([f, rr, y]) => [f + 0.05, rr + side * 0.01, y + 0.008]), night([PLAYER_PAINT[0] * 0.6, PLAYER_PAINT[1] * 0.6, PLAYER_PAINT[2] * 0.6]))) return
    const pts = corners.map(([f, rr, y]) => { const o = { x: 0, y: 0, s: 0 }; return cab.pt(f, rr, y, o) ? o : null })
    if (pts.some((q) => !q)) return
    const x0 = Math.min(...pts.map((q) => q.x))
    const x1 = Math.max(...pts.map((q) => q.x))
    const y0 = Math.min(...pts.map((q) => q.y))
    const y1 = Math.max(...pts.map((q) => q.y))
    if (x1 < 0 || x0 > width) return
    const w = x1 - x0
    // each wing mirror shows its own side of the road behind
    const cw = MIRROR.canvas ? MIRROR.canvas.width : 360
    mirrorGlass(ctx, x0 + w * 0.06, y0 + (y1 - y0) * 0.08, w * 0.88, (y1 - y0) * 0.84, Math.min(10, w * 0.12), side > 0 ? 0 : cw * 0.55, cw * 0.45)
    // our own car's flank along the inner edge of the glass
    ctx.fillStyle = night(PLAYER_PAINT, 0.8)
    const inner = side > 0 ? x0 + w * 0.06 : x1 - w * 0.06 - w * 0.13
    ctx.fillRect(inner, y0 + (y1 - y0) * 0.35, w * 0.13, (y1 - y0) * 0.57)
  })

  // ---- A-pillars and the roof edge
  const pillar = (r0, r1, k) => [[1.04, r0 - k * 0.05, -0.37], [1.04, r0 + k * 0.05, -0.37], [0.3, r1 + k * 0.07, 0.36], [0.3, r1 - k * 0.07, 0.36]]
  cabinPoly(ctx, cab, pillar(0.34, 0.3, 1), night([34, 35, 37]))
  cabinPoly(ctx, cab, pillar(-1.08, -1.04, 1), night([34, 35, 37]))
  cabinPoly(ctx, cab, [[0.32, CL - 0.75, 0.33], [0.32, CL + 0.75, 0.33], [0.1, CL + 0.75, 0.5], [0.1, CL - 0.75, 0.5]], night([52, 52, 50]))

  // ---- rear-view mirror on the glass, left of the driver
  {
    // left of the driver; on a narrow screen it hangs a little nearer the middle so it stays in view
    const MC = Math.max(CL + 0.1, (-0.18 * width * 0.6) / cab.focal)
    const mc = [[0.6, MC - 0.11, 0.1], [0.6, MC + 0.11, 0.1], [0.6, MC + 0.11, 0.04], [0.6, MC - 0.11, 0.04]]
    if (cab.pt(0.6, MC, 0.1, P) && cab.pt(0.42, MC, 0.36, Q)) {
      ctx.strokeStyle = night([30, 31, 32])
      ctx.lineWidth = Math.max(2, 0.018 * P.s)
      ctx.beginPath()
      ctx.moveTo(P.x, P.y)
      ctx.lineTo(Q.x, Q.y)
      ctx.stroke()
    }
    if (cabinPoly(ctx, cab, mc.map(([f, r, y]) => [f + 0.01, r + Math.sign(r - MC) * 0.012, y + Math.sign(y - 0.07) * 0.01]), night([26, 27, 28]))) {
      const pts = mc.map(([f, r, y]) => { const o = { x: 0, y: 0, s: 0 }; return cab.pt(f, r, y, o) ? o : null })
      if (!pts.some((q) => !q)) {
        const x0 = Math.min(...pts.map((q) => q.x))
        const x1 = Math.max(...pts.map((q) => q.x))
        const y0 = Math.min(...pts.map((q) => q.y))
        const y1 = Math.max(...pts.map((q) => q.y))
        const cw = MIRROR.canvas ? MIRROR.canvas.width : 360
        mirrorGlass(ctx, x0, y0, x1 - x0, y1 - y0, Math.min(12, (y1 - y0) * 0.3), cw * 0.18, cw * 0.64)
        // the rear window frame and the back headrests, seen in the mirror
        ctx.save()
        ctx.beginPath()
        if (ctx.roundRect) ctx.roundRect(x0, y0, x1 - x0, y1 - y0, Math.min(12, (y1 - y0) * 0.3))
        else ctx.rect(x0, y0, x1 - x0, y1 - y0)
        ctx.clip()
        const w = x1 - x0
        const h = y1 - y0
        ctx.fillStyle = 'rgba(22,22,24,.9)'
        ctx.beginPath()
        ctx.moveTo(x0, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y1); ctx.lineTo(x1 - w * 0.06, y1)
        ctx.lineTo(x1 - w * 0.12, y0 + h * 0.18); ctx.lineTo(x0 + w * 0.12, y0 + h * 0.18); ctx.lineTo(x0 + w * 0.06, y1); ctx.lineTo(x0, y1)
        ctx.closePath()
        ctx.fill()
        ctx.fillStyle = 'rgba(30,30,32,.95)'
        ;[0.27, 0.73].forEach((t) => {
          ctx.beginPath()
          if (ctx.roundRect) ctx.roundRect(x0 + w * t - w * 0.09, y1 - h * 0.38, w * 0.18, h * 0.45, h * 0.12)
          else ctx.rect(x0 + w * t - w * 0.09, y1 - h * 0.38, w * 0.18, h * 0.45)
          ctx.fill()
        })
        ctx.restore()
      }
    }
  }

  // ---- the steering wheel, in front of the driver, and the hands on it
  const turn = clamp(car.steeringAngle * 2.4, -2.6, 2.6)
  const C = [0.5, 0, -0.44]
  const R = 0.185
  const tilt = 0.42 // the top of the rim leans away from the driver
  const rimPoint = (angle, radius = R) => {
    const a = angle + turn
    const lat = Math.cos(a) * radius
    const up = Math.sin(a) * radius
    return [C[0] + up * tilt, C[1] + lat, C[2] + up * 0.906]
  }
  const ring = (radius, steps = 40) => {
    const pts = []
    for (let i = 0; i <= steps; i += 1) {
      const o = { x: 0, y: 0, s: 0 }
      const [f, r, y] = rimPoint((i / steps) * Math.PI * 2, radius)
      if (cab.pt(f, r, y, o)) pts.push(o)
    }
    return pts
  }
  const stroke = (pts, w, colour) => {
    if (pts.length < 2) return
    ctx.strokeStyle = colour
    ctx.lineWidth = w
    ctx.lineJoin = 'round'
    ctx.beginPath()
    pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)))
    ctx.stroke()
  }
  cab.pt(C[0], C[1], C[2], P)
  const s = P.s
  // spokes (3, 9 and 6 o'clock) and the airbag hub
  ;[0, Math.PI, -Math.PI / 2].forEach((a) => {
    const pts = []
    for (let k = 0; k <= 4; k += 1) {
      const o = { x: 0, y: 0, s: 0 }
      const [f, r, y] = rimPoint(a, 0.06 + (k / 4) * (R - 0.06))
      if (cab.pt(f, r, y, o)) pts.push(o)
    }
    stroke(pts, 0.045 * s, night([30, 31, 33]))
  })
  const hub = ring(0.07, 24)
  if (hub.length > 3) {
    ctx.fillStyle = night([24, 25, 27])
    ctx.beginPath()
    hub.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)))
    ctx.fill()
  }
  // the rim: dark leather with a sheen along the top
  const rim = ring(R)
  stroke(rim, 0.034 * s, night([20, 20, 22]))
  stroke(ring(R + 0.006), 0.01 * s, night([70, 70, 74]))
  drawHands(ctx, cab, C, R, tilt, turn)
}

// Both hands on the top of the rim at about ten-thirty and half past one, as a driver holds it:
// the backs of the hands towards you, knuckles over the rim, the fingers wrapped round it with
// the fingertips showing on the inside, thumbs along the inner edge, bare forearms coming up
// from below and outside. Modelled on the wheel's own plane, so it turns and foreshortens with it.
const SKIN = [178, 124, 92]
function drawHands(ctx, cab, C, R, tilt, turn) {
  // past about 55 degrees of lock the hands stop following the rim (the wheel slides through them)
  const held = clamp(turn, -0.95, 0.95)
  const up = [tilt, 0.906]
  // theta round the rim (0 = right, pi/2 = top), rho out from the centre, lift towards the driver
  const wp = (theta, rho, lift) => {
    const u = Math.sin(theta) * rho
    return [C[0] + u * up[0] - lift * 0.906, C[1] + Math.cos(theta) * rho, C[2] + u * up[1] + lift * 0.42]
  }
  const pt = (p) => { const o = { x: 0, y: 0, s: 0 }; return cab.pt(p[0], p[1], p[2], o) ? o : null }
  const tone = (k) => night(SKIN.map((c) => Math.min(255, c * k)))
  const capsule = (a, b, w, colour) => {
    if (!a || !b) return
    ctx.strokeStyle = colour
    ctx.lineWidth = w
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.stroke()
  }
  ;[[Math.PI * 0.74, -1], [Math.PI * 0.26, 1]].forEach(([base, side]) => {
    const t0 = base + held
    const out = -side // round the rim towards the outside (down the side the forearm comes from)
    const g = pt(wp(t0, R, 0.02))
    if (!g) return
    const m = g.s // pixels per metre here

    // forearm: from the elbow (low, outside, near the seat) up to the wrist, which is on the
    // driver's side of the rim, a little inside it
    const wrist = pt(wp(t0 + out * 0.46, R - 0.04, 0.085))
    const elbow = pt([0.08, side * 0.5, -0.84])
    if (wrist && elbow) {
      const dx = wrist.x - elbow.x
      const dy = wrist.y - elbow.y
      const len = Math.hypot(dx, dy) || 1
      const nx = -dy / len
      const ny = dx / len
      // a strong forearm: thick at the elbow, the muscle bulging over the top third, then
      // tapering into a broad wrist
      const we = 0.088 * elbow.s
      const ww = 0.054 * wrist.s
      const at = (t, k) => [elbow.x + dx * t + nx * k, elbow.y + dy * t + ny * k]
      const bulge = we * 1.32
      const grad = ctx.createLinearGradient(elbow.x - nx * we, elbow.y - ny * we, elbow.x + nx * we, elbow.y + ny * we)
      grad.addColorStop(0, tone(0.55))
      grad.addColorStop(0.3, tone(0.86))
      grad.addColorStop(0.55, tone(1.0))
      grad.addColorStop(1, tone(0.62))
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.moveTo(...at(0, -we))
      ctx.bezierCurveTo(...at(0.22, -bulge), ...at(0.55, -we * 1.02), ...at(1, -ww))
      ctx.lineTo(...at(1, ww))
      ctx.bezierCurveTo(...at(0.6, we * 0.95), ...at(0.28, we * 1.18), ...at(0, we))
      ctx.closePath()
      ctx.fill()
      // muscle definition: a shaded groove between the two muscle groups, and a highlight
      ctx.strokeStyle = 'rgba(60,30,16,.22)'
      ctx.lineWidth = Math.max(1, we * 0.12)
      ctx.beginPath()
      ctx.moveTo(...at(0.08, we * 0.15))
      ctx.quadraticCurveTo(...at(0.35, we * 0.32), ...at(0.7, ww * 0.1))
      ctx.stroke()
      ctx.strokeStyle = tone(1.06)
      ctx.globalAlpha = 0.5
      ctx.lineWidth = Math.max(1, we * 0.3)
      ctx.beginPath()
      ctx.moveTo(...at(0.12, -we * 0.55))
      ctx.quadraticCurveTo(...at(0.3, -we * 0.85), ...at(0.62, -we * 0.45))
      ctx.stroke()
      ctx.globalAlpha = 1
      // a vein or two and a little arm hair
      ctx.strokeStyle = 'rgba(90,50,40,.12)'
      ctx.lineWidth = Math.max(0.7, we * 0.05)
      ctx.beginPath()
      ctx.moveTo(...at(0.5, -we * 0.1))
      ctx.bezierCurveTo(...at(0.65, -we * 0.35), ...at(0.8, -ww * 0.1), ...at(0.97, -ww * 0.4))
      ctx.stroke()
      ctx.strokeStyle = 'rgba(30,18,12,.18)'
      ctx.lineWidth = Math.max(0.5, we * 0.02)
      for (let h = 0; h < 14; h += 1) {
        const t = 0.15 + ((h * 37) % 70) / 100
        const k = (((h * 53) % 100) / 100 - 0.5) * we * 1.4
        const [x0, y0] = at(t, k)
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.lineTo(x0 + dx / len * we * 0.18, y0 + dy / len * we * 0.18)
        ctx.stroke()
      }
    }

    // fingers: the bit you see past the knuckles as they curl over the top of the rim and away
    const spread = [-0.2, -0.067, 0.067, 0.198]
    // the curled fingers form one solid, fleshy mass over the rim (no gaps between them)
    {
      const top = []
      const low = []
      for (let k = 0; k <= 8; k += 1) {
        const d = -0.235 + (k / 8) * 0.47
        top.push(pt(wp(t0 - d * side, R + 0.012, 0.034)))
        low.push(pt(wp(t0 - d * side + out * 0.015, R + 0.03, 0.006)))
      }
      if (top.every(Boolean) && low.every(Boolean)) {
        ctx.fillStyle = tone(0.84)
        ctx.beginPath()
        top.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)))
        for (let i = low.length - 1; i >= 0; i -= 1) ctx.lineTo(low[i].x, low[i].y)
        ctx.closePath()
        ctx.fill()
      }
    }
    spread.forEach((d, k) => {
      const th = t0 - d * side
      const small = (k === 3 && side > 0) || (k === 0 && side < 0)
      const w = small ? 0.03 : 0.037
      const knuckle = pt(wp(th, R + 0.008, 0.03))
      const over = pt(wp(th + out * 0.015, R + (small ? 0.022 : 0.027), 0.008))
      capsule(knuckle, over, w * m, tone(0.86))
      // the middle joint's crease
      if (over && knuckle) {
        ctx.strokeStyle = 'rgba(70,36,20,.35)'
        ctx.lineWidth = Math.max(0.6, 0.0016 * m)
        ctx.beginPath()
        ctx.moveTo(over.x + (knuckle.x - over.x) * 0.35 - w * 0.3 * m, over.y + (knuckle.y - over.y) * 0.35)
        ctx.lineTo(over.x + (knuckle.x - over.x) * 0.35 + w * 0.3 * m, over.y + (knuckle.y - over.y) * 0.35)
        ctx.stroke()
      }
    })

    // thumb: along the inside of the rim, pointing up towards the fingers, nail showing
    const thumbBase = pt(wp(t0 + out * 0.2, R - 0.035, 0.05))
    const thumbTip = pt(wp(t0 - out * 0.1, R - 0.018, 0.032))
    capsule(thumbBase, thumbTip, 0.038 * m, tone(0.9))
    if (thumbTip && thumbBase) {
      const a = Math.atan2(thumbTip.y - thumbBase.y, thumbTip.x - thumbBase.x)
      ctx.fillStyle = night([212, 168, 148])
      ctx.beginPath()
      ctx.ellipse(thumbTip.x - Math.cos(a) * 0.003 * m, thumbTip.y - Math.sin(a) * 0.003 * m, 0.0075 * m, 0.0055 * m, a, 0, Math.PI * 2)
      ctx.fill()
    }

    // back of the hand: from the knuckle ridge on top of the rim down to the wrist
    const kA = pt(wp(t0 + 0.275 * side, R + 0.012, 0.032))
    const kB = pt(wp(t0 - 0.275 * side, R + 0.012, 0.032))
    const wA = pt(wp(t0 + out * 0.46 + side * 0.2, R - 0.035, 0.085))
    const wB = pt(wp(t0 + out * 0.46 - side * 0.2, R - 0.035, 0.085))
    const crown = pt(wp(t0, R + 0.016, 0.034))
    if (kA && kB && wA && wB && crown) {
      const mx = (wA.x + wB.x) / 2
      const my = (wA.y + wB.y) / 2
      const grad = ctx.createLinearGradient(mx, my, crown.x, crown.y)
      grad.addColorStop(0, tone(0.8))
      grad.addColorStop(0.55, tone(1.0))
      grad.addColorStop(0.9, tone(1.06))
      grad.addColorStop(1, tone(0.92))
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.moveTo(kA.x, kA.y)
      ctx.quadraticCurveTo(crown.x * 2 - (kA.x + kB.x) / 2, crown.y * 2 - (kA.y + kB.y) / 2, kB.x, kB.y)
      // the sides bow out a little (the hand is wider across the knuckles than at the wrist)
      const bow = 0.18
      ctx.quadraticCurveTo(kB.x + (wB.x - kB.x) * 0.5 + (kB.x - kA.x) * bow, kB.y + (wB.y - kB.y) * 0.5 + (kB.y - kA.y) * bow, wB.x, wB.y)
      ctx.lineTo(wA.x, wA.y)
      ctx.quadraticCurveTo(kA.x + (wA.x - kA.x) * 0.5 + (kA.x - kB.x) * bow, kA.y + (wA.y - kA.y) * 0.5 + (kA.y - kB.y) * bow, kA.x, kA.y)
      ctx.closePath()
      ctx.fill()
      // knuckles as soft highlights along the ridge, faint tendons down to the wrist
      // knuckles: soft rounded bumps in the skin's own colour (no pale lines)
      spread.forEach((d) => {
        const kn = pt(wp(t0 - d * side, R + 0.012, 0.033))
        if (!kn) return
        ctx.fillStyle = tone(1.03)
        ctx.beginPath()
        ctx.ellipse(kn.x, kn.y, 0.014 * m, 0.008 * m, 0, 0, Math.PI * 2)
        ctx.fill()
      })
      // the outer edge of the hand in shadow
      ctx.strokeStyle = 'rgba(40,20,10,.22)'
      ctx.lineWidth = Math.max(1, 0.003 * m)
      ctx.beginPath()
      ctx.moveTo(kB.x, kB.y)
      ctx.lineTo(wB.x, wB.y)
      ctx.stroke()
    }
  })
}

// env = { hours, yaw, pitch, heave, roll, shakeY, shakeYaw }: time of day (0-24), the player's look
// offset, and the car body's motion (bumps, potholes, impacts) in metres / radians / pixels.
/* ---------------------------------------------------------------- inside places */

const hash2 = (a, b) => {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

// A room you have walked into (see driveInterior): lit by its own tube light, the street bright
// through the door. viewer: { x, z, heading } in room space. extras: { hours, menu: [names],
// passing: { x, y, z, rgb } (something being handed to you) }.
// A picture fitted into the door opening (x -dw..dw, y 0..2.25, z -0.05): clipped to the
// opening's outline on screen and stretched over it.
function drawInOpening(ctx, cam, img, dw) {
  const corners = [[-dw, 0], [dw, 0], [dw, 2.25], [-dw, 2.25]]
  const pts = []
  for (const [x, y] of corners) {
    if (!project(cam, x, y, -0.05, P1)) return
    pts.push([P1.x, P1.y])
  }
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  const bw = Math.max(...xs) - x0
  const bh = Math.max(...ys) - y0
  if (bw < 2 || bh < 2) return
  ctx.save()
  ctx.beginPath()
  pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])))
  ctx.closePath()
  ctx.clip()
  // the picture is wider than the door: show its middle, kept in proportion to the opening's height
  const sw = Math.min(img.width, img.height * (bw / bh))
  ctx.drawImage(img, (img.width - sw) / 2, 0, sw, img.height, x0, y0, bw, bh)
  ctx.restore()
}

export function drawInterior(ctx, width, height, room, viewer, now, env, extras = {}) {
  const outside = computeLight(extras.hours ?? 12)
  LIGHT = computeLight(12.5) // indoors: the room's own steady light
  RANGE = 1
  const cam = makeCamera({ x: viewer.x, z: viewer.z, y: 0, heading: viewer.heading }, width, height, { ...env, foot: true })
  const { w, d, h } = room
  const lampAt = (x, z) => clamp(1.08 - Math.hypot(x - room.lamp.x, z - room.lamp.z) / (Math.max(w, d) * 1.6), 0.62, 1.05)
  const lit = (rgb, k) => css([Math.min(255, rgb[0] * k), Math.min(255, rgb[1] * k), Math.min(255, rgb[2] * k)], 0, true)
  const quad = (pts, rgb, k) => fillPoly(ctx, cam, pts, lit(rgb, k), null)
  ctx.fillStyle = lit(room.wallRgb, 0.5)
  ctx.fillRect(0, 0, width, height)

  // floor: tiles (a mosaic at home), each catching a little more or less of the light
  const size = room.floor === 'stone' ? 0.8 : room.floor === 'mosaic' ? 0.5 : 0.6
  for (let x = -w / 2; x < w / 2 - 1e-3; x += size) {
    for (let z = 0; z < d - 1e-3; z += size) {
      const x1 = Math.min(w / 2, x + size)
      const z1 = Math.min(d, z + size)
      const cx = (x + x1) / 2
      const cz = (z + z1) / 2
      if (!inView(cam, cx, cz, size)) continue
      const n = hash2(Math.round(x * 10), Math.round(z * 10))
      const base = room.floor === 'mosaic' ? mix(room.floorRgb, room.floorRgb2, n < 0.5 ? 0.15 : 0.85)
        : (Math.round(x / size) + Math.round(z / size)) % 2 ? room.floorRgb : room.floorRgb2
      quad([x, 0, z, x1, 0, z, x1, 0, z1, x, 0, z1], base, lampAt(cx, cz) * (0.94 + n * 0.08))
    }
  }
  // grout lines
  ctx.strokeStyle = 'rgba(60,50,40,0.18)'
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let x = -w / 2; x <= w / 2 + 1e-3; x += size) segmentLine(ctx, cam, x, 0, 0, x, 0, d)
  for (let z = 0; z <= d + 1e-3; z += size) segmentLine(ctx, cam, -w / 2, 0, z, w / 2, 0, z)
  ctx.stroke()

  // ceiling and its tube light
  quad([-w / 2, h, 0, w / 2, h, 0, w / 2, h, d, -w / 2, h, d], [240, 240, 236], 0.86)
  quad([room.lamp.x - 0.6, h - 0.02, room.lamp.z - 0.05, room.lamp.x + 0.6, h - 0.02, room.lamp.z - 0.05, room.lamp.x + 0.6, h - 0.02, room.lamp.z + 0.05, room.lamp.x - 0.6, h - 0.02, room.lamp.z + 0.05], [255, 255, 250], 1.3)

  // the street through the door: daylight (or the night) outside
  const sky = outside.night > 0.5 ? [40, 48, 70] : mix(outside.mid, [255, 250, 236], 0.35)
  const dw = room.door / 2
  fillPoly(ctx, cam, [-dw, 0, -0.05, dw, 0, -0.05, dw, 2.25, -0.05, -dw, 2.25, -0.05], css(sky, 0, true), null)
  fillPoly(ctx, cam, [-dw, 0, -0.04, dw, 0, -0.04, dw, 0.9, -0.04, -dw, 0.9, -0.04], css(outside.night > 0.5 ? [30, 30, 34] : [150, 146, 136], 0, true), null)
  // the real street outside (a picture the 3D layer took out of this door), set in the opening
  if (extras.outside) drawInOpening(ctx, cam, extras.outside, dw)
  const door = extras.door || { open: 1 }

  // walls, a darker skirting at the bottom
  const wall = room.wallRgb
  const skirt = scaled(wall, 0.62)
  const walls = [
    [[-w / 2, d, w / 2, d], 0.96], // back
    [[-w / 2, 0, -w / 2, d], 0.86], // left
    [[w / 2, d, w / 2, 0], 0.88], // right
    [[-w / 2, 0, -dw, 0], 0.92], // front, either side of the door
    [[dw, 0, w / 2, 0], 0.92],
  ]
  walls.forEach(([[ax, az, bx, bz], k]) => {
    quad([ax, 0, az, bx, 0, bz, bx, h, bz, ax, h, az], wall, k * lampAt((ax + bx) / 2, (az + bz) / 2))
    quad([ax, 0, az, bx, 0, bz, bx, 0.14, bz, ax, 0.14, az], skirt, k)
  })
  quad([-dw, 2.25, 0, dw, 2.25, 0, dw, h, 0, -dw, h, 0], wall, 0.9) // over the door
  // the door itself: a shutter that rolls down from its drum, or a door that swings in on its hinge
  if (door.open < 0.99) {
    if (extras.doorKind === 'shop') {
      const y = 2.25 * door.open
      quad([-dw, y, 0.02, dw, y, 0.02, dw, 2.25, 0.02, -dw, 2.25, 0.02], [176, 180, 184], 0.9)
      for (let s = 2.25 - 0.17; s > y; s -= 0.17) quad([-dw, s, 0.025, dw, s, 0.025, dw, s + 0.04, 0.025, -dw, s + 0.04, 0.025], [120, 124, 130], 0.9)
      quad([-dw, y, 0.03, dw, y, 0.03, dw, y + 0.08, 0.03, -dw, y + 0.08, 0.03], [80, 82, 86], 1)
    } else {
      // hinged on the left as you face out (the street's right jamb), swinging into the room
      const a = door.open * 1.7
      const hx = dw
      const ex = hx - Math.cos(a) * dw * 2
      const ez = Math.sin(a) * dw * 2
      quad([hx, 0, 0.02, ex, 0, ez + 0.02, ex, 2.2, ez + 0.02, hx, 2.2, 0.02], [128, 82, 44], 0.85)
      const kx = hx + (ex - hx) * 0.9
      const kz = ez * 0.9
      quad([kx, 1.0, kz + 0.04, kx + (ex - hx) * 0.04, 1.0, kz + 0.04 + ez * 0.04, kx + (ex - hx) * 0.04, 1.06, kz + 0.04 + ez * 0.04, kx, 1.06, kz + 0.04], [220, 190, 90], 1)
    }
  }
  if (room.window) {
    const win = room.window
    fillPoly(ctx, cam, [-w / 2 + 0.01, win.y0, win.z0, -w / 2 + 0.01, win.y0, win.z1, -w / 2 + 0.01, win.y1, win.z1, -w / 2 + 0.01, win.y1, win.z0], css(sky, 0, true), null)
    for (let k = 0; k <= 4; k += 1) {
      const z = win.z0 + ((win.z1 - win.z0) * k) / 4
      quad([-w / 2 + 0.02, win.y0, z - 0.02, -w / 2 + 0.02, win.y0, z + 0.02, -w / 2 + 0.02, win.y1, z + 0.02, -w / 2 + 0.02, win.y1, z - 0.02], [60, 64, 70], 1)
    }
  }
  if (room.hatch) {
    const t = room.hatch
    quad([t.x0, t.y0, d - 0.01, t.x1, t.y0, d - 0.01, t.x1, t.y1, d - 0.01, t.x0, t.y1, d - 0.01], [70, 56, 44], 1)
  }
  // the signboard / menu on the back wall
  if (room.board) {
    const b = room.board
    quad([b.x - b.w / 2, b.y - b.h / 2, d - 0.015, b.x + b.w / 2, b.y - b.h / 2, d - 0.015, b.x + b.w / 2, b.y + b.h / 2, d - 0.015, b.x - b.w / 2, b.y + b.h / 2, d - 0.015], room.kind === 'restaurant' ? [34, 52, 40] : [180, 40, 40], 1)
    if (project(cam, b.x, b.y, d - 0.02, P1) && P1.s > 8) {
      ctx.fillStyle = '#fff6dc'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      const menu = extras.menu || []
      if (room.kind === 'restaurant' && menu.length) {
        ctx.font = `700 ${Math.max(6, P1.s * 0.13) | 0}px system-ui, sans-serif`
        ctx.fillText(b.title.toUpperCase(), P1.x, P1.y - P1.s * 0.3)
        ctx.font = `500 ${Math.max(5, P1.s * 0.085) | 0}px system-ui, sans-serif`
        menu.slice(0, 4).forEach((line, i) => ctx.fillText(line, P1.x, P1.y - P1.s * 0.12 + i * P1.s * 0.12))
      } else {
        ctx.font = `800 ${Math.max(6, P1.s * 0.22) | 0}px system-ui, sans-serif`
        ctx.fillText(b.title.toUpperCase(), P1.x, P1.y)
      }
    }
  }

  // furniture, goods and people, far to near (shelves first: their goods sit on their faces)
  const items = []
  room.boxes.forEach((b) => {
    const cx = (b.x0 + b.x1) / 2
    const cz = (b.z0 + b.z1) / 2
    if (!inView(cam, cx, cz, Math.hypot(b.x1 - b.x0, b.z1 - b.z0) / 2 + 0.5)) return
    const dist = Math.hypot(cx - cam.x, cz - cam.z)
    items.push([b.kind === 'shelf' || b.kind === 'cupboard' ? 1e6 - dist : dist - b.y0 * 0.6, 'box', b])
  })
  room.goods.forEach((g) => {
    const cx = (g.x0 + g.x1) / 2
    const cz = (g.z0 + g.z1) / 2
    if (!inView(cam, cx, cz, 0.3)) return
    items.push([Math.hypot(cx - cam.x, cz - cam.z) - 0.2, 'box', g])
  })
  if (room.keeper) items.push([Math.hypot(room.keeper.x - cam.x, room.keeper.z - cam.z), 'ped', room.keeper])
  if (extras.passing) items.push([0.05, 'pass', extras.passing])
  items.sort((p, q) => q[0] - p[0])
  items.forEach(([dist, type, o]) => {
    if (type === 'box') drawRoomBox(ctx, cam, o, lit, lampAt)
    else if (type === 'ped') drawPed(ctx, cam, o, Math.max(dist, 0.5))
    else if (type === 'pass' && project(cam, o.x, o.y, o.z, P1)) {
      ctx.fillStyle = css(o.rgb, 0, true)
      const r = Math.max(2, P1.s * 0.09)
      ctx.beginPath()
      ctx.roundRect ? ctx.roundRect(P1.x - r, P1.y - r * 1.2, r * 2, r * 2.4, r * 0.4) : ctx.rect(P1.x - r, P1.y - r * 1.2, r * 2, r * 2.4)
      ctx.fill()
    }
  })

  drawRoomLabels(ctx, cam, room, extras)

  // warm, slightly dim corners
  const g = ctx.createRadialGradient(width / 2, height * 0.45, height * 0.25, width / 2, height * 0.5, height * 0.95)
  g.addColorStop(0, 'rgba(255,214,150,0)')
  g.addColorStop(1, 'rgba(40,22,10,0.38)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, width, height)
}

// Name tags in a room (your wardrobe): pixel letters with a dark outline.
function drawRoomLabels(ctx, cam, room, extras) {
  ;(room.labels || []).forEach((t) => {
    if (!project(cam, t.x, t.y, t.z, P1) || P1.s < 6) return
    const size = clamp(P1.s * 0.16, 9, 30) | 0
    ctx.font = `600 ${size}px "Pixelify Sans", system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.lineWidth = Math.max(2, size * 0.18)
    ctx.strokeStyle = '#1b1712'
    ctx.strokeText(t.text, P1.x, P1.y)
    ctx.fillStyle = extras.current && t.text === extras.current ? '#ffd75e' : '#fffaf0'
    ctx.fillText(t.text, P1.x, P1.y)
  })
}

// A line on the floor (clipped at the near plane), added to the current path.
function segmentLine(ctx, cam, ax, ay, az, bx, by, bz) {
  const a = [ax - cam.x, az - cam.z]
  const b = [bx - cam.x, bz - cam.z]
  let fa = a[0] * cam.fx + a[1] * cam.fz
  let fb = b[0] * cam.fx + b[1] * cam.fz
  if (fa < NEAR && fb < NEAR) return
  let sa = a[0] * cam.rx + a[1] * cam.rz
  let sb = b[0] * cam.rx + b[1] * cam.rz
  if (fa < NEAR) { const t = (NEAR - fa) / (fb - fa); sa += (sb - sa) * t; fa = NEAR }
  if (fb < NEAR) { const t = (NEAR - fb) / (fa - fb); sb += (sa - sb) * t; fb = NEAR }
  ctx.moveTo(cam.halfW + (sa * cam.focal) / fa, cam.horizon - ((ay - cam.eye) * cam.focal) / fa)
  ctx.lineTo(cam.halfW + (sb * cam.focal) / fb, cam.horizon - ((by - cam.eye) * cam.focal) / fb)
}

function drawRoomBox(ctx, cam, b, lit, lampAt) {
  const { x0, x1, z0, z1, y0, y1, rgb } = b
  const k = lampAt((x0 + x1) / 2, (z0 + z1) / 2)
  const face = (pts, shade) => fillPoly(ctx, cam, pts, lit(rgb, k * shade), null)
  if (cam.x < x0) face([x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0], 0.78)
  if (cam.x > x1) face([x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1], 0.8)
  if (cam.z < z0) face([x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0], 0.9)
  if (cam.z > z1) face([x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1], 0.86)
  if (cam.eye > y1) face([x0, y1, z0, x1, y1, z0, x1, y1, z1, x0, y1, z1], 1.04)
  else if (cam.eye < y0) face([x0, y0, z1, x1, y0, z1, x1, y0, z0, x0, y0, z0], 0.6)
  if (b.kind === 'tv' && cam.z < z0) {
    fillPoly(ctx, cam, [x1 - 0.04, y0 + 0.04, z0 - 0.005, x0 + 0.04, y0 + 0.04, z0 - 0.005, x0 + 0.04, y1 - 0.04, z0 - 0.005, x1 - 0.04, y1 - 0.04, z0 - 0.005], 'rgb(70,110,150)', null)
  }
}

/* ---------------------------------------------------------------- first person: in your hands */

const FOOD_LOOK = [
  [/tea|coffee/, { liquid: [150, 96, 52], cup: 'steel' }],
  [/lime/, { liquid: [214, 236, 170], cup: 'glass' }],
  [/juice/, { liquid: [244, 150, 40], cup: 'glass' }],
  [/ors/, { liquid: [236, 226, 200], cup: 'glass' }],
  [/water/, { liquid: [200, 226, 240], bottle: [150, 200, 230] }],
  [/soft drink|soda/, { liquid: [90, 40, 20], bottle: [60, 140, 70] }],
  [/biryani/, { food: [[214, 150, 60], [236, 200, 120]], plate: 'steel' }],
  [/dosa/, { food: [[214, 156, 70], [240, 236, 220]], plate: 'leaf', roll: true }],
  [/idli/, { food: [[246, 244, 236], [196, 150, 70]], plate: 'leaf', discs: true }],
  [/meal|tiffin|combo/, { food: [[248, 246, 238], [214, 150, 50], [150, 70, 40], [90, 140, 60]], plate: 'leaf' }],
  [/pongal|sundal/, { food: [[236, 214, 150], [120, 150, 60]], plate: 'steel' }],
  [/bajji/, { food: [[214, 150, 50]], plate: 'paper' }],
  [/samosa|sandwich|cake/, { snack: [214, 160, 70], tri: true }],
  [/puff|bread|bun/, { snack: [206, 140, 60], rect: true }],
  [/banana/, { snack: [240, 214, 60], banana: true }],
  [/chips|pack|sachet/, { snack: [214, 60, 50], packet: true }],
  [/burger|roll/, { snack: [196, 130, 60], rect: true }],
  [/mysore|jangiri|sweet/, { snack: [236, 170, 40], rect: true }],
  [/biscuit/, { snack: [222, 180, 110], round: true }],
  [/cone|ice/, { snack: [250, 226, 236] }],
  [/fruit/, { snack: [236, 90, 80], round: true }],
]
const lookFor = (name) => (FOOD_LOOK.find(([re]) => re.test(name.toLowerCase())) || [null, { snack: [214, 170, 90], round: true }])[1]

// What you're holding, eating or drinking, from your own eyes: your hands and arms come up from
// the bottom of the view, bring it to your mouth, and it gets smaller with every bite or sip.
// st: heldState(...) from driveInterior. skin / sleeve: your colours.
export function drawHeld(ctx, width, height, held, st, skin = [150, 104, 74], sleeve = [40, 96, 170]) {
  if (!st || st.show <= 0.001) return
  const W = width
  const H = height
  const S = H * 0.13
  const look = lookFor(held.name)
  const drop = (1 - st.show) * H * 0.5
  const plate = held.shape === 'plate'
  // the hand with the item (for a plate: the eating hand) moves from chest height to the mouth
  const lift = st.lift
  const hx = plate ? lerp(W * 0.58, W * 0.52, lift) : lerp(W * 0.64, W * 0.52, lift)
  const hy = (plate ? lerp(H * 0.86, H * 0.74, lift) : lerp(H * 0.82, H * 0.66, lift)) + drop
  const sc = plate ? 1 : lerp(1, 1.45, lift)
  const tilt = st.drink ? -lift * 1.0 : -lift * 0.15
  const skinCss = `rgb(${skin.map((v) => v | 0).join(',')})`
  const sleeveCss = `rgb(${sleeve.map((v) => v | 0).join(',')})`
  const arm = (x0, y0, x1, y1, wd) => {
    ctx.strokeStyle = sleeveCss
    ctx.lineCap = 'round'
    ctx.lineWidth = wd
    ctx.beginPath()
    ctx.moveTo(x0, y0)
    ctx.quadraticCurveTo((x0 + x1) / 2 + wd * 0.4, (y0 + y1) / 2 + wd * 0.6, x1, y1)
    ctx.stroke()
    ctx.strokeStyle = skinCss
    ctx.lineWidth = wd * 0.72
    ctx.beginPath()
    const fx = x0 + (x1 - x0) * 0.72
    const fy = y0 + (y1 - y0) * 0.72
    ctx.moveTo(fx, fy)
    ctx.lineTo(x1, y1)
    ctx.stroke()
  }
  const hand = (x, y, r, rot) => {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(rot)
    ctx.fillStyle = skinCss
    ctx.beginPath()
    ctx.ellipse(0, 0, r * 0.95, r * 0.75, 0, 0, Math.PI * 2)
    ctx.fill()
    // fingers wrapped round
    ctx.strokeStyle = `rgba(0,0,0,0.18)`
    ctx.lineWidth = Math.max(1, r * 0.08)
    for (let i = -1; i <= 1; i += 1) {
      ctx.beginPath()
      ctx.moveTo(-r * 0.5, i * r * 0.28)
      ctx.lineTo(r * 0.55, i * r * 0.3)
      ctx.stroke()
    }
    ctx.restore()
  }

  if (plate) {
    // the other hand holds the plate (or leaf) low in front of you
    const px = W * 0.47
    const py = H * 0.93 + drop + Math.sin(st.u * Math.PI * 2 || 0) * 2
    arm(W * 0.1, H * 1.1 + drop, px - S * 1.4, py + S * 0.1, S * 0.7)
    ctx.fillStyle = look.plate === 'leaf' ? '#3f8a3a' : look.plate === 'paper' ? '#e8dcc0' : '#c8ccd0'
    ctx.beginPath()
    ctx.ellipse(px, py, S * 2.2, S * 0.62, 0, 0, Math.PI * 2)
    ctx.fill()
    if (look.plate === 'leaf') {
      ctx.strokeStyle = 'rgba(220,255,200,0.35)'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(px - S * 2, py)
      ctx.lineTo(px + S * 2, py)
      ctx.stroke()
    }
    // the food, less of it with every mouthful
    const a = 0.25 + 0.75 * st.amount
    look.food.forEach((rgb, i) => {
      ctx.fillStyle = `rgb(${rgb.join(',')})`
      const ox = (i - (look.food.length - 1) / 2) * S * 0.95
      ctx.beginPath()
      if (look.roll && i === 0) ctx.ellipse(px, py - S * 0.12, S * 1.6 * a, S * 0.26, -0.08, 0, Math.PI * 2)
      else if (look.discs && i === 0) { for (let k = 0; k < Math.ceil(3 * st.amount); k += 1) ctx.ellipse(px - S * 0.9 + k * S * 0.7, py - S * 0.1, S * 0.36, S * 0.16, 0, 0, Math.PI * 2) }
      else ctx.ellipse(px + ox, py - S * 0.1 * a, S * 0.55 * a, S * 0.26 * a, 0, 0, Math.PI * 2)
      ctx.fill()
    })
    // the eating hand, with a morsel on the way up
    arm(W * 0.92, H * 1.1 + drop, hx, hy, S * 0.7)
    hand(hx, hy, S * 0.42, -0.4)
    if (lift > 0.05 && st.at !== 'chew') {
      ctx.fillStyle = `rgb(${look.food[0].join(',')})`
      ctx.beginPath()
      ctx.ellipse(hx - S * 0.25, hy - S * 0.3, S * 0.22, S * 0.14, 0, 0, Math.PI * 2)
      ctx.fill()
    }
    return
  }

  // the arm, then the item, then the fingers over it
  arm(W * 0.95, H * 1.12 + drop, hx + S * 0.3, hy + S * 0.5, S * 0.7 * sc)
  ctx.save()
  ctx.translate(hx, hy)
  ctx.rotate(tilt)
  ctx.scale(sc, sc)
  const left = st.amount
  if (held.shape === 'glass') {
    const steel = look.cup === 'steel'
    const gw = S * 0.62
    const gh = S * 1.2
    ctx.fillStyle = steel ? '#b9c0c6' : 'rgba(220,236,240,0.55)'
    ctx.beginPath()
    ctx.moveTo(-gw * 0.5, -gh * 0.5)
    ctx.lineTo(gw * 0.5, -gh * 0.5)
    ctx.lineTo(gw * 0.4, gh * 0.5)
    ctx.lineTo(-gw * 0.4, gh * 0.5)
    ctx.closePath()
    ctx.fill()
    if (!steel && left > 0) {
      const top = -gh * 0.5 + gh * (1 - left) * 0.9 + gh * 0.08
      ctx.fillStyle = `rgba(${look.liquid.join(',')},0.9)`
      ctx.fillRect(-gw * 0.42, top, gw * 0.84, gh * 0.5 - top)
    }
    if (left > 0) {
      ctx.fillStyle = `rgb(${look.liquid.join(',')})`
      ctx.beginPath()
      ctx.ellipse(0, -gh * 0.5 + gh * (1 - left) * (steel ? 0.6 : 0.9) + gh * 0.06, gw * 0.46, gw * 0.12, 0, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.strokeStyle = steel ? '#eef2f4' : 'rgba(255,255,255,0.7)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.ellipse(0, -gh * 0.5, gw * 0.5, gw * 0.13, 0, 0, Math.PI * 2)
    ctx.stroke()
  } else if (held.shape === 'bottle' || held.shape === 'coconut') {
    if (held.shape === 'coconut') {
      ctx.fillStyle = '#5c9a3a'
      ctx.beginPath()
      ctx.arc(0, 0, S * 0.7, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#f2f2f2'
      ctx.lineWidth = S * 0.08
      ctx.beginPath()
      ctx.moveTo(S * 0.1, -S * 0.5)
      ctx.lineTo(S * 0.35, -S * 1.2)
      ctx.stroke()
    } else {
      const bw = S * 0.5
      const bh = S * 1.6
      ctx.fillStyle = `rgba(${look.bottle.join(',')},0.6)`
      ctx.beginPath()
      ctx.roundRect ? ctx.roundRect(-bw / 2, -bh * 0.3, bw, bh * 0.8, bw * 0.2) : ctx.rect(-bw / 2, -bh * 0.3, bw, bh * 0.8)
      ctx.fill()
      ctx.fillRect(-bw * 0.18, -bh * 0.55, bw * 0.36, bh * 0.28)
      ctx.fillStyle = '#d23c32'
      ctx.fillRect(-bw * 0.2, -bh * 0.6, bw * 0.4, bh * 0.07)
      ctx.fillStyle = `rgba(${look.liquid.join(',')},0.85)`
      const top = -bh * 0.3 + bh * 0.8 * (1 - left * 0.9)
      ctx.fillRect(-bw / 2 + 2, top, bw - 4, bh * 0.5 - top)
    }
  } else if (held.shape === 'pills') {
    ctx.fillStyle = '#dfe4e8'
    ctx.fillRect(-S * 0.5, -S * 0.25, S, S * 0.5)
    ctx.fillStyle = '#fff'
    for (let i = 0; i < Math.ceil(4 * left); i += 1) { ctx.beginPath(); ctx.arc(-S * 0.3 + i * S * 0.2, 0, S * 0.07, 0, Math.PI * 2); ctx.fill() }
  } else {
    // something to bite: smaller with every bite, with bite marks out of its top
    const a = 0.35 + 0.65 * left
    const rgb = look.snack
    const bitePath = new Path2D()
    bitePath.rect(-S * 2, -S * 2, S * 4, S * 4)
    const bites = (1 - left) * 4
    for (let i = 0; i < bites; i += 1) bitePath.arc(-S * 0.25 + i * S * 0.22, -S * 0.55 * a, S * 0.2, 0, Math.PI * 2)
    ctx.save()
    ctx.clip(bitePath, 'evenodd')
    ctx.fillStyle = `rgb(${rgb.join(',')})`
    ctx.beginPath()
    if (look.tri) { ctx.moveTo(-S * 0.6 * a, S * 0.4); ctx.lineTo(S * 0.6 * a, S * 0.4); ctx.lineTo(0, -S * 0.7 * a) }
    else if (look.banana) ctx.ellipse(0, 0, S * 0.25, S * 0.9 * a, 0.3, 0, Math.PI * 2)
    else if (look.packet) ctx.rect(-S * 0.45, -S * 0.65 * a, S * 0.9, S * 1.2 * a)
    else if (look.round) ctx.arc(0, 0, S * 0.5 * a, 0, Math.PI * 2)
    else if (held.name.toLowerCase().includes('cone')) {
      ctx.fillStyle = '#d29a52'
      ctx.moveTo(-S * 0.35, -S * 0.2); ctx.lineTo(S * 0.35, -S * 0.2); ctx.lineTo(0, S * 0.8); ctx.closePath(); ctx.fill()
      ctx.beginPath(); ctx.fillStyle = `rgb(${rgb.join(',')})`; ctx.arc(0, -S * 0.35, S * 0.4 * a, 0, Math.PI * 2)
    } else ctx.rect(-S * 0.55 * a, -S * 0.5 * a, S * 1.1 * a, S * 0.9 * a)
    ctx.fill()
    ctx.restore()
  }
  ctx.restore()
  hand(hx + S * 0.25, hy + S * 0.35, S * 0.42 * sc, tilt - 0.3)
}

export function drawScene(ctx, width, height, car, world, now, env, traffic) {
  LIGHT = computeLight(env.hours)
  SKY_T = now / 1000
  RANGE = env.mirror ? 1 : env.range || 1
  const cam = makeCamera(car, width, height, env)
  cam.lite = Boolean(env.mirror)
  // env.under3d: the WebGL ground layer behind this canvas draws the ground, areas, water, roads
  // and road paint, so they're left out here (and the canvas is cleared to let it show through)
  const under3d = Boolean(env.under3d && env.layers) && !env.mirror
  // env.layers: the WebGL layer's canvases for what this renderer still paints (sky, marks on
  // the ground, and the objects it hasn't taken over), merged into its picture with depth
  const layers = under3d ? env.layers : null
  if (!env.mirror) { env.cam = cam; env.light = LIGHT; env.drawRange = RANGE }
  if (under3d) ctx.clearRect(-width, -height, width * 3, height * 3)
  // the lettering layer (pixel-art look): text painted on the objects layer goes there instead,
  // at full resolution; the other layers may be drawn smaller (layers.scale)
  TEXT.ctx = layers?.text || null
  TEXT.objects = layers ? layers.objects : null
  const roll = (c) => {
    c.save()
    if (layers && c !== ctx) {
      const m = ctx.getTransform()
      const k = c === layers.text ? 1 : layers.scale || 1
      c.setTransform(m.a * k, m.b * k, m.c * k, m.d * k, m.e * k, m.f * k)
    }
    if (env.roll) {
      // the world rolls around the driver's eye when one side of the car drops into a pothole
      c.translate(width / 2, height * 0.6)
      c.rotate(env.roll)
      c.translate(-width / 2, -height * 0.6)
    }
  }
  const skyCtx = layers ? layers.sky : ctx
  const groundCtx = layers ? layers.ground : ctx
  const objectCtx = layers ? layers.objects : ctx
  const used = layers ? [ctx, skyCtx, groundCtx, objectCtx, ...(layers.text ? [layers.text] : [])] : [ctx]
  used.forEach(roll)
  drawSky(skyCtx, cam, width, height)
  if (under3d) drawHorizonHaze(groundCtx, height, width, clamp(cam.horizon, 0, height))
  else drawGround(ctx, cam, width, height)

  if (world && width > 0 && height > 0) {
    if (!under3d) {
      drawSea(ctx, cam, world)
      drawAreas(ctx, cam, world)
    }
    drawUnderDecks(groundCtx, cam, world)
    drawRoads(groundCtx, cam, world, under3d)
    drawPotholes(groundCtx, cam, world)
    if (!layers) drawBumps(groundCtx, cam, world) // under the 3D layer the speed breakers are 3D
    drawShadows(groundCtx, cam, world, traffic, Boolean(under3d && layers?.shadows3d))
    // from outside the car (env.beamCar) its headlights still light the road ahead of it
    drawNightLighting(groundCtx, cam, world, env.beamCar || car, env.beamCar ? false : !!env.foot, layers, traffic)
    drawObjects(objectCtx, cam, world, now / 1000, traffic, layers)
  }
  used.forEach((c) => c.restore())

  if (env.mirror || env.foot || env.noCabin) return // (noCabin: your garage vehicle's own 3D cabin)
  drawCockpit(ctx, width, height, car, now, env, world, traffic)
  if (car.impactFlash > 0) {
    ctx.fillStyle = `rgba(255,255,255,${car.impactFlash * 0.25})`
    ctx.fillRect(0, 0, width, height)
  }
}
