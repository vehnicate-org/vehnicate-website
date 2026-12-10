// The open wardrobe: every outfit on a figure standing in the cupboard, drawn by the same body code
// as the people in the game (People3D), so what you see is how you will look on foot. The view
// slides to the outfit you point at or pick; the one you wear turns slowly on a lit spot.

import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { People3D } from '../render3d/People3D'

const GAP = 0.85 // metres between the figures
const SHOWN = 3.6 // metres of the rail in view

export default function WardrobePreview({ skins, current, focus }) {
  const canvasRef = useRef(null)
  const stateRef = useRef({ current, focus })
  stateRef.current.current = current
  stateRef.current.focus = focus

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    let renderer
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false })
    } catch {
      return undefined // no WebGL: the list of outfits still works
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x2a1d14)
    scene.add(new THREE.HemisphereLight(0xfff2e0, 0x3a2a1c, 1.6))
    const key = new THREE.DirectionalLight(0xffffff, 1.6)
    key.position.set(1.5, 3, 4)
    scene.add(key)
    const camera = new THREE.PerspectiveCamera(30, 2, 0.1, 40)

    // the cupboard round them: back panel, floor, rail and hangers above each figure
    const width = skins.length * GAP + 0.8
    const x0 = -((skins.length - 1) * GAP) / 2
    const wood = new THREE.MeshStandardMaterial({ color: 0x7a5232, roughness: 0.8 })
    const dark = new THREE.MeshStandardMaterial({ color: 0x5c3c24, roughness: 0.85 })
    const steel = new THREE.MeshStandardMaterial({ color: 0xb8bcc2, roughness: 0.35, metalness: 0.7 })
    const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); scene.add(m); return m }
    add(new THREE.BoxGeometry(width, 2.3, 0.05), wood, 0, 1.15, -0.45)
    add(new THREE.BoxGeometry(width, 0.05, 1.0), dark, 0, -0.025, 0)
    add(new THREE.BoxGeometry(width, 0.05, 1.0), dark, 0, 2.3, 0)
    const rail = add(new THREE.CylinderGeometry(0.015, 0.015, width, 8), steel, 0, 2.05, -0.1)
    rail.rotation.z = Math.PI / 2
    const hook = new THREE.TorusGeometry(0.04, 0.008, 6, 12, Math.PI * 1.4)
    const bar = new THREE.CylinderGeometry(0.008, 0.008, 0.4, 6)
    skins.forEach((_, i) => {
      const h = add(hook, steel, x0 + i * GAP, 2.05, -0.1)
      h.rotation.z = -Math.PI * 0.2
      const b = add(bar, steel, x0 + i * GAP, 1.95, -0.1)
      b.rotation.z = Math.PI / 2
    })
    // the lit spot under the outfit you wear
    const spot = add(new THREE.CircleGeometry(0.34, 32), new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.35 }), 0, 0.003, 0)
    spot.rotation.x = -Math.PI / 2

    const people = new People3D(scene)
    const figures = skins.map((k, i) => ({
      x: x0 + i * GAP, y: 0, z: 0, heading: Math.PI, phase: 0, walking: false,
      skin: k.skin, shirt: k.shirt, pants: k.pants, longHair: k.longHair, saree: k.saree, dhoti: k.dhoti, height: k.height,
    }))
    const cam = { x: 0, z: -10, heading: 0 }

    let viewX = null
    let raf = 0
    let last = performance.now()
    const frame = (now) => {
      raf = requestAnimationFrame(frame)
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const w = canvas.clientWidth || 1
      const h = canvas.clientHeight || 1
      if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) {
        renderer.setSize(w, h, false)
        camera.aspect = w / h
        camera.updateProjectionMatrix()
      }
      const { current: cur, focus: foc } = stateRef.current
      const ci = Math.max(0, skins.findIndex((k) => k.id === cur))
      const fi = foc ? Math.max(0, skins.findIndex((k) => k.id === foc)) : ci
      const target = x0 + fi * GAP
      viewX = viewX === null ? target : viewX + (target - viewX) * Math.min(1, dt * 6)
      // far enough back to fit SHOWN metres of the rail across
      const dist = Math.max(SHOWN / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / camera.aspect, 3.2)
      camera.position.set(viewX, 1.15, dist)
      camera.lookAt(viewX, 1.0, 0)
      figures.forEach((f, i) => {
        // the outfit you wear turns slowly; the others face you
        f.heading = i === ci ? Math.PI + Math.sin(now / 1100) * 0.9 : Math.PI
      })
      spot.position.x = x0 + ci * GAP
      people.update(figures, cam)
      renderer.render(scene, camera)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      people.dispose()
      scene.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose?.() } })
      renderer.dispose()
      renderer.forceContextLoss?.()
    }
  }, [skins])

  return <canvas ref={canvasRef} className="drive-wardrobe-view" aria-label="Your outfits, in the open wardrobe" />
}
