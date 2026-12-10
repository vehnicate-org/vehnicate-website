// MTC city buses in WebGL (Vehicles3D draws them on the 'mtc' model from HomeDrivingRender):
//   - the liveries, painted on canvases: the blue buses (purple-blue with a cyan sweep along the
//     skirt), the red electric AC buses (red over a dark grey sweep) and the bronze premium buses,
//     each with its black window band, glass doors on the kerb (left) side, wheel arches and
//     lettering; the front with its tall windscreen and the back with its small window
//   - the destination board: a dot-matrix LED display of amber dots, the route number fixed on
//     the left and the ends and stops sliding past on the right, in English and in Tamil, as on
//     the real boards. A shader draws it, on the full-resolution text layer so the dots stay sharp.

import * as THREE from 'three'
import { TEXT_LAYER } from './Composite'

const LEN = 11 // body length (m), front at +5.5
const TOP = 3.1
const BOT = 0.32
const SW = 1024 // side canvas
const SH = 256
const FW = 256 // front / back canvas

const LIVERY = {
  blue: { top: '#2f3f9e', base: '#2c48a8', sweep: '#3ec7da', sweep2: '#6a3fa0', line: '#ffffff', text: '#ffffff', word: 'Metropolitan Transport Corporation' },
  'blue-e': { top: '#2f3f9e', base: '#2c48a8', sweep: '#3ec7da', sweep2: '#6a3fa0', line: '#ffffff', text: '#ffffff', word: 'Metropolitan Transport Corporation', tag: 'ELECTRIC' },
  red: { top: '#b81e28', base: '#c0222c', sweep: '#2a2c30', sweep2: '#8e1820', line: '#f2f2f2', text: '#ffffff', word: 'Metropolitan Transport Corporation', tag: 'ELECTRIC  AC' },
  premium: { top: '#9c6c3c', base: '#a87442', sweep: '#6e4626', sweep2: '#c89a5c', line: '#f4e6c8', text: '#fff6e6', word: 'Metropolitan Transport Corporation', tag: 'PREMIUM' },
}

const canvas = (w, h) => {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}
const tex = (c) => {
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

// one side of the bus, 11 m x 2.78 m. kerb: the left side, with the doors. The canvas runs
// front -> back on the kerb side and back -> front on the other (how the quads face).
function paintSide(L, kerb) {
  const c = canvas(SW, SH)
  const g = c.getContext('2d')
  const X = (f) => (kerb ? (LEN / 2 - f) : (f + LEN / 2)) * (SW / LEN) // body f -> canvas x
  const Y = (y) => (TOP - y) * (SH / (TOP - BOT))
  const rect = (f0, f1, y0, y1) => { const a = X(f0); const b = X(f1); g.fillRect(Math.min(a, b), Y(y1), Math.abs(b - a), Y(y0) - Y(y1)) }
  // body colour, the roof band above the windows
  g.fillStyle = L.base
  g.fillRect(0, 0, SW, SH)
  g.fillStyle = L.top
  g.fillRect(0, 0, SW, Y(2.7))
  // the sweep along the skirt: from low at the front rising towards the back, a second colour
  // tucked in under it and a thin light line along its top edge
  const sweep = (lift, colour, line) => {
    g.beginPath()
    const steps = 40
    for (let i = 0; i <= steps; i += 1) {
      const f = LEN / 2 - (i / steps) * LEN
      const k = i / steps
      const y = 0.75 + lift + 0.55 * k * k + 0.08 * Math.sin(k * 7)
      const x = X(f)
      if (i === 0) g.moveTo(x, Y(y)); else g.lineTo(x, Y(y))
    }
    g.lineTo(X(-LEN / 2), SH)
    g.lineTo(X(LEN / 2), SH)
    g.closePath()
    g.fillStyle = colour
    g.fill()
    if (line) {
      g.strokeStyle = line
      g.lineWidth = 3
      g.beginPath()
      for (let i = 0; i <= steps; i += 1) {
        const f = LEN / 2 - (i / steps) * LEN
        const k = i / steps
        const y = 0.75 + lift + 0.55 * k * k + 0.08 * Math.sin(k * 7) + 0.03
        if (i === 0) g.moveTo(X(f), Y(y)); else g.lineTo(X(f), Y(y))
      }
      g.stroke()
    }
  }
  sweep(0.12, L.sweep, L.line)
  sweep(-0.18, L.sweep2, null)
  // the black window band, glass a little lighter than its frame, pillars between the panes
  g.fillStyle = '#121418'
  rect(-5.4, 5.45, 1.42, 2.7)
  g.fillStyle = '#26323c'
  const panes = kerb
    ? [[4.0, 5.38], [1.3, 3.0], [-1.1, 0.2], [-2.6, -1.1], [-4.0, -2.6], [-5.35, -4.0]]
    : [[4.4, 5.38], [2.9, 4.4], [1.4, 2.9], [-0.1, 1.4], [-1.6, -0.1], [-3.1, -1.6], [-4.4, -3.1], [-5.35, -4.4]]
  panes.forEach(([a, b]) => rect(a + 0.05, b - 0.05, 1.5, 2.62))
  // a sky sheen across the upper glass
  g.fillStyle = 'rgba(160,190,210,0.16)'
  panes.forEach(([a, b]) => rect(a + 0.05, b - 0.05, 2.25, 2.62))
  if (kerb) {
    // the doors: the front one ahead of the front wheel, the middle one between the axles
    ;[[4.05, 5.15], [0.25, 1.25]].forEach(([a, b]) => {
      g.fillStyle = '#0e1012'
      rect(a, b, 0.38, 2.68)
      g.fillStyle = '#2a3640'
      rect(a + 0.06, (a + b) / 2 - 0.02, 0.45, 2.6)
      rect((a + b) / 2 + 0.02, b - 0.06, 0.45, 2.6)
      g.fillStyle = '#d8dade'
      rect((a + b) / 2 - 0.02, (a + b) / 2 + 0.02, 0.45, 2.6)
    })
  } else {
    // the driver's window, a little taller
    g.fillStyle = '#26323c'
    rect(4.45, 5.38, 1.3, 2.62)
  }
  // wheel arches and the black skirt
  g.fillStyle = '#0c0d0f'
  rect(-5.5, 5.5, BOT, 0.42)
  ;[3.55, -2.45].forEach((f) => {
    g.beginPath()
    g.ellipse(X(f), Y(0.5), 0.66 * (SW / LEN), 0.64 * (SH / (TOP - BOT)), 0, Math.PI, 0)
    g.lineTo(X(f) + 0.66 * (SW / LEN), SH)
    g.lineTo(X(f) - 0.66 * (SW / LEN), SH)
    g.fill()
  })
  // lettering: the corporation's name along the roof band, the bus's kind on the skirt
  g.fillStyle = L.text
  g.textBaseline = 'middle'
  g.font = '700 22px "Segoe UI", system-ui, sans-serif'
  g.textAlign = 'center'
  g.fillText(L.word, X(-0.6), Y(2.9))
  if (L.tag) {
    g.font = `800 ${L.tag === 'PREMIUM' ? 34 : 26}px "Segoe UI", system-ui, sans-serif`
    g.fillText(L.tag, X(-3.9), Y(1.08))
  }
  g.font = '700 16px "Segoe UI", system-ui, sans-serif'
  g.fillText('மாநகர் போக்குவரத்துக் கழகம்', X(2.2), Y(1.12))
  return tex(c)
}

// the front: tall windscreen, the livery below it (the LED board and lamps are decals on top)
function paintFront(L) {
  const c = canvas(FW, FW)
  const g = c.getContext('2d')
  const Y = (y) => (TOP - y) * (FW / (TOP - BOT))
  const X = (r) => (r + 1.27) * (FW / 2.54)
  g.fillStyle = L.base
  g.fillRect(0, 0, FW, FW)
  g.fillStyle = '#101214'
  g.fillRect(0, 0, FW, Y(2.7))
  g.fillStyle = '#0e1012'
  g.fillRect(X(-1.22), Y(2.7), X(1.22) - X(-1.22), Y(1.18) - Y(2.7))
  g.fillStyle = '#2a3844'
  g.fillRect(X(-1.16), Y(2.64), X(1.16) - X(-1.16), Y(1.24) - Y(2.64))
  g.fillStyle = 'rgba(170,200,220,0.18)'
  g.fillRect(X(-1.16), Y(2.64), X(1.16) - X(-1.16), (Y(1.24) - Y(2.64)) * 0.4)
  // a band of the sweep colour under the screen and the black bumper zone
  g.fillStyle = L.sweep
  g.fillRect(0, Y(1.1), FW, Y(0.92) - Y(1.1))
  g.fillStyle = L.line
  g.fillRect(0, Y(1.1), FW, 2)
  g.fillStyle = '#121316'
  g.fillRect(0, Y(0.58), FW, FW - Y(0.58))
  return tex(c)
}

function paintBack(L) {
  const c = canvas(FW, FW)
  const g = c.getContext('2d')
  const Y = (y) => (TOP - y) * (FW / (TOP - BOT))
  const X = (r) => (r + 1.27) * (FW / 2.54)
  g.fillStyle = L.top
  g.fillRect(0, 0, FW, FW)
  g.fillStyle = '#121418'
  g.fillRect(X(-1.0), Y(2.66), X(1.0) - X(-1.0), Y(1.75) - Y(2.66))
  g.fillStyle = '#26323c'
  g.fillRect(X(-0.94), Y(2.6), X(0.94) - X(-0.94), Y(1.8) - Y(2.6))
  g.fillStyle = L.sweep
  g.fillRect(0, Y(1.35), FW, Y(0.95) - Y(1.35))
  g.fillStyle = '#121316'
  g.fillRect(0, Y(0.58), FW, FW - Y(0.58))
  return tex(c)
}

/* ------------------------------------------------------------------ LED destination board */

const ROWS = 16
const TW = 2048 // the text strip's canvas width
const NUM_W = 30 // dot columns for the route number

// The text for one route and direction, drawn 16 dots tall: the number in columns 0..29, then
// the sliding message from column 32 on. -> { texture, len }
function ledText(route, toward) {
  const c = canvas(TW, ROWS)
  const g = c.getContext('2d')
  g.fillStyle = '#fff'
  g.textBaseline = 'middle'
  g.font = '700 15px "Consolas", "Lucida Console", monospace'
  g.textAlign = 'center'
  g.fillText(route.no, NUM_W / 2, ROWS / 2 + 1, NUM_W - 1)
  const [from, to] = toward === 'b' ? [route.a, route.b] : [route.b, route.a]
  const msg = [`${from[0]} - ${to[0]}`, `${from[1]} - ${to[1]}`, `VIA ${route.via}`]
  g.textAlign = 'left'
  let x = 32
  msg.forEach((m, i) => {
    const tamil = i === 1
    g.font = tamil ? '700 13px "Nirmala UI", "Latha", sans-serif' : '700 14px "Consolas", "Lucida Console", monospace'
    g.fillText(m, x, ROWS / 2 + 1)
    x += Math.ceil(g.measureText(m).width) + 28
  })
  // hard dots: each texel either on or off
  const img = g.getImageData(0, 0, TW, ROWS)
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = img.data[i] > 110 ? 255 : 0
  g.putImageData(img, 0, 0)
  const t = new THREE.CanvasTexture(c)
  t.magFilter = THREE.NearestFilter
  t.minFilter = THREE.NearestFilter
  t.generateMipmaps = false
  return { texture: t, len: Math.min(TW - 32, x - 32) }
}

function ledMaterial(text) {
  return new THREE.ShaderMaterial({
    uniforms: { tText: { value: text.texture }, uTime: { value: 0 }, uLen: { value: text.len } },
    vertexShader: `
      attribute vec4 ledInfo;
      varying vec2 vUv;
      varying vec4 vInfo;
      void main() {
        vUv = uv;
        vInfo = ledInfo;
        vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * p;
      }`,
    fragmentShader: `
      uniform sampler2D tText;
      uniform float uTime;
      uniform float uLen;
      varying vec2 vUv;
      varying vec4 vInfo; // phase, dot columns, number only, brightness
      void main() {
        float cols = vInfo.y;
        vec2 g = vec2(vUv.x * cols, (1.0 - vUv.y) * ${ROWS}.0);
        vec2 cell = floor(g);
        float px = -1.0;
        if (vInfo.z > 0.5) {
          float c = cell.x - floor((cols - ${NUM_W}.0) * 0.5);
          if (c >= 0.0 && c < ${NUM_W}.0) px = c;
        } else if (cell.x < ${NUM_W}.0) {
          px = cell.x;
        } else if (cell.x > ${NUM_W}.0) {
          float span = cols - ${NUM_W + 1}.0;
          float s = mod(uTime * 14.0 + vInfo.x, uLen + span);
          float c = cell.x - ${NUM_W + 1}.0 + s - span;
          if (c >= 0.0 && c < uLen) px = 32.0 + c;
        }
        float on = 0.0;
        if (px >= 0.0) on = texture2D(tText, vec2((px + 0.5) / ${TW}.0, (${ROWS}.0 - cell.y - 0.5) / ${ROWS}.0)).a;
        // round dots once each one is a few screen pixels across; solid letters when far off
        float perDot = 1.0 / max(fwidth(g.x), 1e-4);
        float dotMask = 1.0 - smoothstep(0.3, 0.46, length(fract(g) - 0.5));
        float dot = mix(1.0, dotMask, smoothstep(2.0, 4.5, perDot));
        vec3 amber = vec3(1.0, 0.52, 0.06) * (1.1 + vInfo.w);
        vec3 off = vec3(0.09, 0.06, 0.035);
        vec3 col = mix(vec3(0.015), mix(off, amber, on), dot);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
  })
}

export class MtcBuses {
  constructor(scene, Pool, quad) {
    this.scene = scene
    this.Pool = Pool
    this.quad = quad
    this.liveries = new Map() // livery -> { side, kerb, front, back } pools
    this.boards = new Map() // route|toward -> { pool, mat, texture }
    this.time = 0
  }

  livery(name) {
    let set = this.liveries.get(name)
    if (!set) {
      const L = LIVERY[name] || LIVERY.blue
      const mat = (map) => new THREE.MeshStandardMaterial({ map, roughness: 0.45, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })
      set = {}
      ;[['kerb', paintSide(L, true)], ['off', paintSide(L, false)], ['front', paintFront(L)], ['back', paintBack(L)]].forEach(([k, map]) => {
        set[k] = new this.Pool(this.scene, this.quad, mat(map), { order: 11 })
      })
      this.liveries.set(name, set)
    }
    return set
  }

  board(route, toward) {
    const key = `${route.no}|${toward}`
    let b = this.boards.get(key)
    if (!b) {
      const text = ledText(route, toward)
      const mat = ledMaterial(text)
      // (a geometry of its own: the pool puts its per-instance attribute on it)
      const pool = new this.Pool(this.scene, this.quad.clone(), mat, { order: 13, extra: ['ledInfo', 4], layer: TEXT_LAYER })
      b = { pool, mat, texture: text.texture }
      this.boards.set(key, b)
    }
    return b
  }

  begin(dt) {
    this.time += dt
    this.liveries.forEach((set) => Object.values(set).forEach((p) => p.begin()))
    this.boards.forEach((b) => { b.pool.begin(); b.mat.uniforms.uTime.value = this.time })
  }

  // v: the bus; place(f, r, y, rotY, sx, sy) -> world matrix (Vehicles3D.place on the body frame)
  add(v, place, night) {
    const set = this.livery(v.mtc.livery)
    const W = 1.27 + 0.008
    const H = TOP - BOT
    const mid = (TOP + BOT) / 2
    set.kerb.add(place(0, -W, mid, -Math.PI / 2, LEN, H))
    set.off.add(place(0, W, mid, Math.PI / 2, LEN, H))
    // (a quad faces back along the bus until it is turned: the front one gets the half turn)
    set.front.add(place(LEN / 2 + 0.008, 0, mid, Math.PI, 2.54, H))
    set.back.add(place(-LEN / 2 - 0.008, 0, mid, 0, 2.54, H))
    const b = this.board(v.mtc.route, v.mtc.toward)
    const phase = v.mtc.phase || 0
    const glow = 0.4 + night * 0.9
    b.pool.add(place(LEN / 2 + 0.02, 0, 2.885, Math.PI, 2.12, 0.27), null, [phase, 120, 0, glow])
    b.pool.add(place(-LEN / 2 - 0.02, 0, 2.86, 0, 0.8, 0.22), null, [0, 54, 1, glow])
  }

  end() {
    this.liveries.forEach((set) => Object.values(set).forEach((p) => p.end()))
    this.boards.forEach((b) => b.pool.end())
  }

  dispose() {
    this.liveries.forEach((set) => Object.values(set).forEach((p) => { p.material.map?.dispose(); p.material.dispose(); p.dispose() }))
    this.boards.forEach((b) => { b.pool.dispose(); b.pool.geometry.dispose(); b.mat.dispose(); b.texture.dispose() })
  }
}
