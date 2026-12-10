// People in WebGL: everyone on foot (the pedestrians, the story's cast, the vehnicate guide, and
// you, when the camera is behind you on foot) as a jointed body - pelvis, torso, neck and head,
// shoulders, elbows and hands, hips, knees and feet - posed every frame from the simulation's own
// state: a walk or run cycle from their stride phase (legs swinging from the hip, the knee
// bending as the foot passes under, arms swinging against the legs, the body bobbing and leaning
// into a run), the hop of a jump, bending to a car window, waving and pointing, lying in the road
// after being hit and getting up again. Saris and veshtis drape from the waist over the legs.
//
// Every body part of one shape is one InstancedMesh (spheres, limbs, boxes, drapes), coloured per
// instance, so the whole crowd is a handful of draw calls.
//
// Game space: x = east, z = north, y = up; three space z = -north. A body's local frame faces -Z.

import * as THREE from 'three'
import { Pool } from './Vehicles3D'

const DRAWN = 140
const DETAIL = 45 // nearer than this: hands, joints and hair
const SHOE = [38, 34, 30]
const HAIR = [24, 20, 18]

const lin = (rgb) => new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace)
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

// a turned shape from a profile of [radius, y] points, top to bottom
function lathe(profile, segments) {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments)
  g.computeVertexNormals()
  return g
}
// a limb, from the joint (y = 0) to the far end (y = -1): rounded at both ends, fullest a little
// below the joint (the thigh, the upper arm, the calf) and slimmer towards the far end
function limbGeometry() {
  return lathe([[0, 0.06], [0.55, 0.045], [0.9, 0.0], [1, -0.18], [0.95, -0.4], [0.82, -0.75], [0.76, -0.95], [0.5, -1.03], [0, -1.05]], 10)
}
// the trunk, from the base of the neck (y = 0) down to the waist (y = -1): sloping, rounded
// shoulders, the chest, and in to the waist (radius 1 = half the shoulder width; scaled flatter
// front to back)
function trunkGeometry() {
  return lathe([[0, 0.02], [0.3, 0.015], [0.62, -0.02], [0.88, -0.07], [0.99, -0.15], [1, -0.26], [0.95, -0.45], [0.84, -0.7], [0.8, -0.88], [0.82, -1.0], [0, -1.02]], 16)
}
// the hips, from the waist (y = 0) down to the top of the legs (y = -1)
function hipsGeometry() {
  return lathe([[0, 0.02], [0.84, 0], [0.97, -0.35], [1, -0.6], [0.9, -0.88], [0.55, -1.0], [0, -1.02]], 14)
}
// a box from y = 0 down to y = -1 (torso, pelvis), or centred (feet)
function boxGeometry(down) {
  const g = new THREE.BoxGeometry(1, 1, 1)
  if (down) g.translate(0, -0.5, 0)
  return g
}
// a drape (sari / veshti): an open cone, narrow at the waist (y = 0), wide at the hem (y = -1)
function drapeGeometry() {
  const g = new THREE.CylinderGeometry(0.62, 1, 1, 12, 1, true)
  g.translate(0, -0.5, 0)
  return g
}

export class People3D {
  constructor(scene) {
    this.scene = scene
    const mat = () => new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 })
    this.mats = { body: mat(), drape: new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0, side: THREE.DoubleSide }) }
    this.geos = { sphere: new THREE.SphereGeometry(1, 10, 8), limb: limbGeometry(), box: boxGeometry(true), foot: boxGeometry(false), drape: drapeGeometry(), trunk: trunkGeometry(), hips: hipsGeometry() }
    this.pools = {
      sphere: new Pool(scene, this.geos.sphere, this.mats.body, { color: true, cast: true }),
      limb: new Pool(scene, this.geos.limb, this.mats.body, { color: true, cast: true }),
      box: new Pool(scene, this.geos.box, this.mats.body, { color: true, cast: true }),
      foot: new Pool(scene, this.geos.foot, this.mats.body, { color: true, cast: true }),
      drape: new Pool(scene, this.geos.drape, this.mats.drape, { color: true, cast: true }),
      trunk: new Pool(scene, this.geos.trunk, this.mats.body, { color: true, cast: true }),
      hips: new Pool(scene, this.geos.hips, this.mats.body, { color: true, cast: true }),
    }
    this.sunShadows = true
    // scratch
    this.m = new THREE.Matrix4()
    this.root = new THREE.Matrix4()
    this.tmp = new THREE.Matrix4()
    this.joint = new THREE.Matrix4()
    this.q = new THREE.Quaternion()
    this.e = new THREE.Euler()
    this.v = new THREE.Vector3()
    this.s = new THREE.Vector3()
    this.colors = new Map()
    this.mp = []
    this.mi = 0
  }

  // scratch matrices for one body's joints, reused for every body
  mat() {
    if (this.mi >= this.mp.length) this.mp.push(new THREE.Matrix4())
    return this.mp[this.mi++]
  }

  color(rgb) {
    const key = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2]
    let c = this.colors.get(key)
    if (!c) { c = lin(rgb); this.colors.set(key, c) }
    return c
  }

  // M = parent x translate(x, y, z) x rotate(euler XYZ: pitch about the side axis first)
  at(parent, x, y, z, rx = 0, ry = 0, rz = 0, out = this.mat()) {
    this.e.set(rx, ry, rz, 'YXZ')
    this.tmp.compose(this.v.set(x, y, z), this.q.setFromEuler(this.e), this.s.set(1, 1, 1))
    return out.multiplyMatrices(parent, this.tmp)
  }

  // a part of shape `pool` in frame M, scaled (sx, sy, sz)
  part(pool, M, sx, sy, sz, rgb) {
    this.tmp.makeScale(sx, sy, sz)
    this.m.multiplyMatrices(M, this.tmp)
    this.pools[pool].add(this.m, this.color(rgb))
  }

  update(people, cam) {
    Object.values(this.pools).forEach((p) => p.begin())
    if (cam) {
      const cfx = -Math.sin(cam.heading || 0)
      const cfz = Math.cos(cam.heading || 0)
      people.forEach((p) => {
        if (!p || p.gone || p.hidden) return
        const dx = p.x - cam.x
        const dz = p.z - cam.z
        const d = Math.hypot(dx, dz)
        if (d > DRAWN) return
        if (d > 6 && (dx * cfx + dz * cfz) / d < -0.35) return // well behind the camera
        this.body(p, d)
      })
    }
    Object.values(this.pools).forEach((p) => p.end())
  }

  // A vendor's push cart in front of them: a wooden bed on two cycle wheels under a big umbrella,
  // loaded with what they sell.
  cart(p, root, dist) {
    const wood = [122, 80, 46]
    const box = (x, y0, y1, z, sx, sz, rgb) => this.part('box', this.at(root, x, y1, z), sx, y1 - y0, sz, rgb)
    const ball = (x, y, z, r, rgb) => this.part('sphere', this.at(root, x, y, z), r, r, r, rgb)
    const cz = -0.95
    box(0, 0.74, 0.86, cz, 1.6, 0.85, wood) // the bed
    box(0, 0.86, 0.98, cz - 0.42, 1.6, 0.04, [96, 62, 36]) // its rim, roadside
    ;[-0.72, 0.72].forEach((x) => {
      this.part('sphere', this.at(root, x, 0.34, cz), 0.06, 0.34, 0.34, [30, 30, 30]) // wheel
      box(x * 0.9, 0, 0.74, cz + 0.36, 0.05, 0.05, wood) // leg
    })
    // the umbrella, striped in two colours
    box(0.62, 0.86, 2.15, cz + 0.3, 0.05, 0.05, [70, 70, 70])
    const shade = p.shadeCol || (p.shadeCol = [[200, 40, 40], [30, 90, 170], [230, 170, 30], [40, 140, 70]][Math.floor((p.phase || 0) * 10) % 4])
    this.part('sphere', this.at(root, 0.62, 2.2, cz + 0.3), 1.05, 0.22, 1.05, shade)
    this.part('sphere', this.at(root, 0.62, 2.24, cz + 0.3), 0.6, 0.2, 0.6, [236, 232, 220])
    if (dist > 70) return
    const goods = {
      fruit: [[236, 140, 30], [200, 40, 30], [120, 170, 40], [240, 210, 60]],
      flowers: [[245, 245, 238], [250, 190, 40], [230, 70, 120], [250, 130, 40]],
      coconut: [[70, 130, 50], [90, 150, 60]],
      corn: [[230, 190, 60], [90, 140, 50]],
      tea: [[200, 202, 206]],
    }[p.hawker] || [[200, 200, 200]]
    if (p.hawker === 'tea') {
      box(-0.35, 0.86, 1.3, cz, 0.45, 0.45, [190, 192, 196]) // the steel urn
      ball(0.25, 0.98, cz, 0.12, [150, 150, 154]) // kettle
      return
    }
    const r = p.hawker === 'coconut' ? 0.16 : p.hawker === 'flowers' ? 0.07 : 0.1
    for (let i = 0; i < 12; i += 1) {
      const gx = -0.6 + (i % 6) * 0.24
      const gz = cz - 0.2 + Math.floor(i / 6) * 0.36
      ball(gx, 0.86 + r, gz, r, goods[i % goods.length])
    }
  }

  body(p, dist) {
    this.mi = 0
    const H = p.height || 1.65
    const near = dist < DETAIL
    const female = !!p.longHair
    const skin = p.skin || [150, 106, 76]
    const shirt = p.shirt || [90, 110, 140]
    const pants = p.pants || [50, 54, 66]
    const drape = p.saree ? shirt : p.dhoti ? [236, 234, 224] : null
    const heading = p.heading !== undefined && !(p.fx || p.fz) ? p.heading : Math.atan2(-(p.fx || 0), p.fz === undefined ? 1 : p.fz)
    // (people at street level stand on a speed breaker as they cross it, not in it)
    const bump = this.world && !(p.y > 0.3) && !p.walkerSelf ? this.world.bumpLift(p.x, p.z) : 0
    const y0 = (p.y || 0) + bump + (p.hop || 0) + (p.jump || 0)

    // lying in the road (hit), or getting up again
    let lie = 0
    if (p.state === 'down') lie = 1
    else if (p.state === 'getup') lie = clamp((p.timer || 0) / 1.2, 0, 1)
    const root = this.root
    if (lie > 0) {
      const fh = Math.atan2(-(p.fallX || 1), p.fallZ || 0)
      this.at(this.joint.identity(), p.x, (p.y || 0) + 0.12 * lie, -p.z, -lie * Math.PI / 2 * 0.98, fh, 0, root)
    } else {
      this.at(this.joint.identity(), p.x, y0, -p.z, 0, heading, 0, root)
    }
    if (p.hawker && lie === 0) {
      const base = this.at(this.joint.identity(), p.x, p.y || 0, -p.z, 0, heading, 0, this.mat())
      this.cart(p, base, dist)
    }

    // gait: 0 standing, 1 walking, up to 2 running; the phase is the stride (pi per step)
    const speed = Math.abs(p.v ?? p.speed ?? 0)
    const moving = (p.walking || speed > 0.05) && lie === 0
    const run = moving && (p.run || speed > 2.4)
    const amp = moving ? (run ? 1.6 : clamp(0.5 + speed * 0.4, 0.6, 1)) : 0
    const ph = p.phase || 0
    const sw = Math.sin(ph)
    const bob = moving ? Math.abs(Math.cos(ph)) * 0.03 * amp - 0.01 * amp : Math.sin(performance.now() / 900 + (p.x || 0)) * 0.004
    const lean = run ? 0.16 : moving ? 0.04 : 0
    const bend = clamp(p.bend || 0, 0, 1)
    const airborne = (p.jump || 0) > 0.02

    const hipH = H * 0.52
    const thigh = H * 0.245
    const shin = H * 0.245
    const torsoH = H * 0.29
    const shoulderW = H * (female ? 0.12 : 0.135)
    const hipW = H * (female ? 0.075 : 0.065)

    // pelvis
    const pelvis = this.at(root, 0, hipH + bob, 0, -lean * 0.3, moving ? sw * 0.08 : 0, 0, this.mat())
    this.part('hips', this.at(pelvis, 0, 0.1, 0), hipW * 1.5, 0.16, H * 0.062, drape && !p.saree ? drape : pants)

    // legs
    ;[1, -1].forEach((side) => {
      const s = side * sw
      let hipA = moving ? s * (run ? 0.75 : 0.42) * Math.min(amp, 1.2) : 0
      let knee = moving ? (0.12 + Math.max(0, Math.sin(ph * 1 + (side > 0 ? 0 : Math.PI) - 1.3)) * (run ? 1.3 : 0.65)) * Math.min(amp, 1.3) : 0.04
      if (airborne) { hipA = side > 0 ? 0.5 : 0.1; knee = side > 0 ? 0.9 : 0.5 }
      if (bend > 0) knee += bend * 0.2
      const hip = this.at(pelvis, side * hipW, -0.02, 0, hipA, 0, side * 0.02, this.mat())
      const legRgb = drape ? skin : pants
      this.part('limb', hip, H * 0.058, thigh, H * 0.06, legRgb)
      const kneeM = this.at(hip, 0, -thigh, 0, -knee, 0, 0, this.mat())
      if (near && !drape) this.part('sphere', kneeM, H * 0.045, H * 0.045, H * 0.045, legRgb)
      this.part('limb', kneeM, H * 0.045, shin, H * 0.047, drape ? skin : pants)
      // the foot stays level with the ground as the shin swings
      const ankle = this.at(kneeM, 0, -shin, 0, knee - hipA + (moving ? Math.max(0, -s) * 0.3 : 0), 0, 0, this.mat())
      this.part('foot', this.at(ankle, 0, -H * 0.025, -H * 0.04), H * 0.06, H * 0.05, H * 0.155, SHOE)
    })

    // the drape over the legs: a sari to the ankles, a veshti to the shins
    if (drape) {
      const hem = p.saree ? hipH - 0.04 : hipH - H * 0.14
      const flare = moving ? 1 + Math.abs(sw) * 0.25 * amp : 1
      this.part('drape', this.at(pelvis, 0, 0.1, 0, -lean * 0.2), H * 0.13 * flare, hem + 0.1, H * 0.12 * flare, drape)
    }

    // torso: leaning into a run, bending to a window, twisting against the hips
    const chest = this.at(pelvis, 0, 0.12, 0, -(lean + bend * 0.85), moving ? -sw * 0.14 : 0, 0, this.mat())
    const top = this.at(chest, 0, torsoH, 0, 0, 0, 0, this.mat())
    this.part('trunk', this.at(top, 0, H * 0.012, 0), shoulderW * (female ? 1.02 : 1.1), torsoH + 0.02, H * (female ? 0.064 : 0.07), p.saree ? shirt.map((c) => c * 0.88) : shirt)
    if (female) {
      // the bust
      ;[1, -1].forEach((sd) => this.part('sphere', this.at(top, sd * shoulderW * 0.4, -torsoH * 0.33, -H * 0.04), H * 0.042, H * 0.04, H * 0.035, p.saree ? shirt.map((c) => c * 0.88) : shirt))
    }
    if (p.saree) {
      // the pallu: the end of the sari over the left shoulder, across the chest
      this.part('box', this.at(top, shoulderW * 0.35, 0.02, -H * 0.068, 0, 0, 0.45), H * 0.09, torsoH * 1.05, 0.02, shirt)
    }
    if (p.bag && near) this.part('foot', this.at(top, -shoulderW * 0.9, -torsoH * 0.75, 0.02), H * 0.05, H * 0.17, H * 0.13, [92, 64, 44])

    // neck and head (looking where they go; the guide looks at you)
    const neck = this.at(top, 0, 0, 0, bend * 0.5, (p.look || 0), 0, this.mat())
    this.part('limb', this.at(neck, 0, H * 0.045, 0), H * 0.03, H * 0.045, H * 0.03, skin)
    const head = this.at(neck, 0, H * 0.105, -H * 0.005, 0, 0, 0, this.mat())
    this.part('sphere', head, H * 0.058, H * 0.07, H * 0.064, skin)
    if (near) {
      if (female) {
        this.part('sphere', this.at(head, 0, H * 0.012, H * 0.008), H * 0.062, H * 0.066, H * 0.066, HAIR)
        this.part('sphere', this.at(head, 0, -H * 0.02, H * 0.06), H * 0.03, H * 0.03, H * 0.03, HAIR) // the bun
        this.part('limb', this.at(head, 0, -H * 0.03, H * 0.062), H * 0.016, H * 0.18, H * 0.012, HAIR) // the plait
      } else {
        this.part('sphere', this.at(head, 0, H * 0.022, H * 0.006), H * 0.06, H * 0.055, H * 0.064, HAIR)
      }
      // a nose, so you can tell which way they face
      this.part('sphere', this.at(head, 0, -H * 0.005, -H * 0.06), H * 0.012, H * 0.016, H * 0.014, skin.map((c) => c * 0.92))
    }

    // arms: swinging against the legs, bent at the elbow; gestures take over one or both
    ;[1, -1].forEach((side) => {
      let sh = moving ? -side * sw * (run ? 0.7 : 0.38) * Math.min(amp, 1.2) : 0.04
      let out = 0.08
      let elbow = moving ? (run ? 1.3 : 0.3 + Math.max(0, side * sw) * 0.25) : 0.12
      let twist = 0
      if (airborne) { sh = -0.6; out = 0.5; elbow = 0.6 }
      if (side > 0 && (p.wave || 0) > 0) {
        // waving: the arm up, the forearm rocking
        sh = -2.6 * p.wave
        out = 0.35
        elbow = 0.4 + Math.sin(performance.now() / 120) * 0.35
      } else if (side > 0 && (p.pointAmt || 0) > 0.01 && p.pointX !== undefined && p.pointX !== null) {
        const a = p.pointAmt * p.pointAmt * (3 - 2 * p.pointAmt)
        const want = Math.atan2(-(p.pointX - p.x), p.pointZ - p.z)
        twist = clamp(Math.atan2(Math.sin(want - heading), Math.cos(want - heading)), -1.4, 1.4) * a
        sh = -1.45 * a
        elbow = 0.1
      } else if ((p.explain || 0) > 0.01) {
        const e = p.explain * p.explain * (3 - 2 * p.explain)
        sh = -0.5 * e - (p.beat || 0) * 0.2 * e
        elbow = 1.3 * e
        out = 0.15
      } else if (bend > 0) {
        sh = -0.6 * bend
        elbow = 0.5 * bend
      }
      const shoulder = this.at(top, side * shoulderW * 0.94, -H * 0.035, 0, sh, twist, side * out, this.mat())
      const sleeve = p.saree ? skin : shirt
      if (near) this.part('sphere', shoulder, H * 0.04, H * 0.04, H * 0.04, p.saree ? shirt : shirt)
      this.part('limb', shoulder, H * 0.036, H * 0.17, H * 0.038, sleeve)
      const el = this.at(shoulder, 0, -H * 0.17, 0, -elbow, 0, 0, this.mat())
      if (near) this.part('sphere', el, H * 0.03, H * 0.03, H * 0.03, skin)
      this.part('limb', el, H * 0.029, H * 0.15, H * 0.03, skin)
      if (near) this.part('sphere', this.at(el, 0, -H * 0.165, 0), H * 0.03, H * 0.042, H * 0.022, skin)
    })
  }

  dispose() {
    Object.values(this.pools).forEach((p) => p.dispose())
    Object.values(this.geos).forEach((g) => g.dispose())
    Object.values(this.mats).forEach((m) => m.dispose())
  }
}
