// Your own vehicle as a 3D model (a signed-in vehnicate user's pick from the garage), in place of
// the built-in car body, whenever the camera is outside the car. The model is fetched when
// chosen, scaled to the vehicle's real length, turned to face along the car and set on the
// ground, then follows the car's pose every frame (heading, pitch, roll).
//
// Game space: x = east, z = north, y = up; three space z = -north. The car's frame faces -Z.

import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'

// Fetches and sets up a garage vehicle's model: which = 'load' (the one you drive) or 'lite' (the
// small copy parked in your garage). Resolves to a group with the model scaled to the vehicle's
// real size, its middle at the origin, wheels on y = 0 and its nose to -Z.
export async function loadVehicleModel(entry, which = 'load') {
  const url = (await entry[which]()).default
  const response = await fetch(url)
  if (!response.ok) throw new Error(`model ${response.status}`)
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const gltf = await loader.parseAsync(repairGlb(await response.arrayBuffer()), '')
  const inner = gltf.scene
  const holder = new THREE.Group()
  holder.add(inner)
  // glTF models face +Z; the car's frame faces -Z (and a model lying along X is turned too)
  holder.updateMatrixWorld(true) // (the model's own node transforms: Z-up exports, cm units)
  hidePlanes(inner)
  let box = bodyBox(inner)
  const size = box.getSize(new THREE.Vector3())
  holder.rotation.y = Math.PI + (size.x > size.z * 1.15 ? -Math.PI / 2 : 0) + (entry.yaw || 0)
  holder.updateMatrixWorld(true)
  const wrap = new THREE.Group()
  wrap.add(holder)
  box = bodyBox(holder)
  const s = box.getSize(new THREE.Vector3())
  const k = entry.len / Math.max(s.x, s.z)
  // (models with toy proportions are brought to the real width and height too)
  if (entry.size) wrap.scale.set(entry.size[0] / s.x, entry.size[1] / s.y, k)
  else wrap.scale.setScalar(k)
  const c = box.getCenter(new THREE.Vector3())
  holder.position.set(-c.x, -box.min.y, -c.z)
  inner.traverse((o) => {
    if (!o.isMesh) return
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals() // (a garage copy stored without them)
    o.castShadow = true
    o.receiveShadow = true
    const mats = Array.isArray(o.material) ? o.material : [o.material]
    mats.forEach((m) => {
      // there's no environment map in this scene: fully metallic paint would render black
      if (m && m.metalness !== undefined) m.metalness = Math.min(m.metalness, 0.35)
    })
  })
  wrap.updateMatrixWorld(true)
  if (entry.cut) cutBadges(wrap, entry)
  return wrap
}

// Takes out the triangles of a badge moulded into a bigger part: every triangle lying wholly inside
// one of entry.cut's boxes (the model already scaled, nose to -Z, wheels on y = 0).
function cutBadges(wrap, entry) {
  const v = new THREE.Vector3()
  const nose = -entry.len / 2
  wrap.traverse((o) => {
    if (!o.isMesh) return
    const boxes = entry.cut.filter((c) => !c.mesh || o.name === c.mesh)
    if (!boxes.length) return
    const g = o.geometry
    const pos = g.attributes.position
    const inside = new Uint8Array(pos.count)
    for (let i = 0; i < pos.count; i += 1) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld)
      inside[i] = boxes.some((c) => Math.abs(v.x) < c.x && v.y > c.y[0] && v.y < c.y[1] && v.z > nose - 0.2 && v.z < nose + c.depth) ? 1 : 0
    }
    const index = g.index ? g.index.array : null
    const count = index ? index.length : pos.count
    const keep = []
    for (let t = 0; t < count; t += 3) {
      const a = index ? index[t] : t
      const b = index ? index[t + 1] : t + 1
      const c = index ? index[t + 2] : t + 2
      if (inside[a] && inside[b] && inside[c]) continue
      keep.push(a, b, c)
    }
    if (keep.length < count) g.setIndex(keep)
  })
}

export class PlayerCar3D {
  constructor(scene) {
    this.scene = scene
    this.group = new THREE.Group()
    this.group.visible = false
    this.group.renderOrder = 10
    scene.add(this.group)
    this.model = null
    this.id = null
    this.token = 0
    this.e = new THREE.Euler()
    this.clip = new THREE.Plane()
    this.clipN = new THREE.Vector3()
    this.clipP = new THREE.Vector3()
  }

  get ready() { return Boolean(this.model) }

  // entry: a garage vehicle ({ id, len, yaw, load }); null or a built-in one goes back to the
  // standard body. Resolves when the model is in (or rejects if it couldn't be loaded).
  async set(entry) {
    if (!entry || entry.builtIn || !entry.load) { this.clear(); this.id = entry?.id || null; return }
    if (entry.id === this.id && this.model) return
    const token = ++this.token
    const wrap = await loadVehicleModel(entry, 'load')
    if (token !== this.token) { disposeTree(wrap); return }
    this.clear()
    this.id = entry.id
    wrap.traverse((o) => { if (o.isMesh) o.renderOrder = 10 }) // drawn with the rest of what stands on the ground (after the road layers)
    // For the cockpit view of a model with no cabin: a bonnet camera. From the body's height
    // profile along the middle (nose to tail): the eye at about 0.86 of the roof's height,
    // placed where the body below it (bonnet or windscreen base) is just under the eye, so the
    // bonnet stretches out ahead and nothing of the car is in front of the camera.
    wrap.updateMatrixWorld(true)
    const ray = new THREE.Raycaster()
    const heightAt = (f) => {
      let top = null
      ;[-0.2, 0.2].forEach((x) => {
        ray.set(new THREE.Vector3(x, 10, -(entry.len / 2) + entry.len * f), new THREE.Vector3(0, -1, 0))
        const hit = ray.intersectObject(wrap, true)[0]
        if (hit && (top === null || hit.point.y > top)) top = hit.point.y
      })
      return top
    }
    const profile = []
    for (let f = 0.02; f <= 0.7; f += 0.02) profile.push([f, heightAt(f)])
    const roof = Math.max(...profile.map(([, h]) => h ?? 0))
    const eye = roof * 0.86
    const at = profile.find(([, h]) => h !== null && h >= eye - 0.1)
    this.hood = roof > 0.8 && at ? { fwd: entry.len / 2 - entry.len * Math.max(0.04, at[0] - 0.02), eye } : null
    this.model = wrap
    this.group.add(wrap)
  }

  clear() {
    this.token += 1
    if (this.model) {
      this.group.remove(this.model)
      disposeTree(this.model)
    }
    this.model = null
    this.mode = undefined
    this.group.visible = false
  }

  // v: the self car; inside: the camera is in its cabin (faces seen from inside are drawn too:
  // most models are single-sided shells)
  // belt: in the cabin, cut the model away above this height (metres; null = keep it all)
  update(v, inside = false, belt = null) {
    if (!this.model || !v) { this.group.visible = false; return }
    const cut = inside && belt ? 1 : 0
    const mode = (inside ? 1 : 0) + cut
    if (mode !== this.mode) {
      this.mode = mode
      this.model.traverse((o) => {
        if (!o.isMesh) return
        o.castShadow = !cut // a cut-away body would cast a roofless shadow
        ;(Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
          if (!m) return
          if (m.userData.side === undefined) m.userData.side = m.side
          // a full cabin is drawn from inside too
          m.side = inside && !cut ? THREE.DoubleSide : m.userData.side
          m.clippingPlanes = cut ? [this.clip] : null
          m.needsUpdate = true
        })
      })
    }
    this.group.visible = true
    this.group.position.set(v.x, v.y || 0, -v.z)
    this.e.set(Math.atan(v.pitch || 0), v.heading + (v.yaw || 0), Math.atan(v.roll || 0), 'YXZ')
    this.group.quaternion.setFromEuler(this.e)
    if (cut) {
      // keep what is below the beltline (tilting with the body): n . p + c >= 0 is kept
      this.clipN.set(0, -1, 0).applyQuaternion(this.group.quaternion)
      this.clipP.set(0, belt, 0).applyQuaternion(this.group.quaternion).add(this.group.position)
      this.clip.setFromNormalAndCoplanarPoint(this.clipN, this.clipP)
    }
  }

  dispose() {
    this.clear()
    this.scene.remove(this.group)
  }
}

// Some of the uploaded models (the separated Bus Simulator India cars) leave out each
// bufferView's "buffer" (always 0 in a .glb, which has one binary chunk); three's loader needs it.
// Patches the JSON chunk in memory; anything else passes through untouched.
function repairGlb(data) {
  const view = new DataView(data)
  if (data.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) return data // 'glTF'
  const jsonLength = view.getUint32(12, true)
  if (view.getUint32(16, true) !== 0x4e4f534a) return data // 'JSON'
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, jsonLength)))
  let fixed = false
  ;(json.bufferViews || []).forEach((bv) => { if (bv.buffer === undefined) { bv.buffer = 0; fixed = true } })
  if (!fixed) return data
  let text = new TextEncoder().encode(JSON.stringify(json))
  const padded = Math.ceil(text.length / 4) * 4
  if (padded !== text.length) {
    const t = new Uint8Array(padded).fill(0x20)
    t.set(text)
    text = t
  }
  const rest = new Uint8Array(data, 20 + jsonLength)
  const out = new Uint8Array(20 + padded + rest.length)
  const o = new DataView(out.buffer)
  o.setUint32(0, 0x46546c67, true)
  o.setUint32(4, 2, true)
  o.setUint32(8, out.length, true)
  o.setUint32(12, padded, true)
  o.setUint32(16, 0x4e4f534a, true)
  out.set(text, 20)
  out.set(rest, 20 + padded)
  return out.buffer
}

// Some models come with a flat ground plane under them (a baked shadow, a showroom floor): it
// would set the model's size and which way it lies, and the game draws real shadows anyway.
function hidePlanes(root) {
  const b = new THREE.Box3()
  const sz = new THREE.Vector3()
  root.traverse((o) => {
    if (!o.isMesh) return
    b.setFromObject(o).getSize(sz)
    if (sz.y < 0.03 * Math.max(sz.x, sz.z)) o.visible = false
  })
}

// The vehicle's bounds: its biggest part (the body shell) and every part whose middle is inside
// that; anything else (a loose part, a key or a plate left beside the model) is hidden, so it
// can't push the model off-centre or change its size.
function bodyBox(root) {
  root.updateMatrixWorld(true)
  const parts = []
  root.traverse((o) => {
    if (!o.isMesh) return
    for (let p = o; p; p = p.parent) if (!p.visible) return
    const b = new THREE.Box3().setFromObject(o)
    const sz = b.getSize(new THREE.Vector3())
    parts.push({ o, b, area: sz.x * sz.z })
  })
  if (!parts.length) return new THREE.Box3().setFromObject(root)
  parts.sort((a, b) => b.area - a.area)
  const main = parts[0].b.clone().expandByScalar(0.05 * Math.max(...parts[0].b.getSize(new THREE.Vector3()).toArray()))
  const box = new THREE.Box3()
  const c = new THREE.Vector3()
  parts.forEach(({ o, b }) => {
    if (main.containsPoint(b.getCenter(c))) box.union(b)
    else o.visible = false
  })
  return box
}

export function disposeTree(root) {
  root.traverse((o) => {
    if (!o.isMesh) return
    o.geometry?.dispose()
    const mats = Array.isArray(o.material) ? o.material : [o.material]
    mats.forEach((m) => {
      if (!m) return
      Object.values(m).forEach((val) => { if (val && val.isTexture) val.dispose() })
      m.dispose()
    })
  })
}
