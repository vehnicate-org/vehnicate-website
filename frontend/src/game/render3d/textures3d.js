// Textures the 3D layer paints for itself (canvas, no downloads): Chennai facades, roof concrete,
// rolling shutters, leaf clusters, the soft glow of a lamp, and an atlas for signboard text.
import * as THREE from 'three'

const rand = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 4294967296
}

function canvas(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function texture(c, { repeat = true, color = true, mips = true } = {}) {
  const t = new THREE.CanvasTexture(c)
  if (repeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping }
  if (color) t.colorSpace = THREE.SRGBColorSpace
  t.generateMipmaps = mips
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter
  t.anisotropy = 4
  return t
}

// fine grain over whatever is in the rectangle (plaster, concrete)
function grain(ctx, x, y, w, h, rnd, amount, count) {
  for (let i = 0; i < count; i += 1) {
    const v = rnd() < 0.5 ? 0 : 255
    ctx.fillStyle = `rgba(${v},${v},${v},${rnd() * amount})`
    ctx.fillRect(x + rnd() * w, y + rnd() * h, 1 + rnd() * 2.5, 1 + rnd() * 2.5)
  }
}

/* ------------------------------------------------------------------ facades */

// Each 512 px cell is one bay of one floor (3 m wide, one storey high), the way Chennai's
// plastered RCC blocks are built: a grilled window under a concrete sunshade ("chajja"), rain
// streaks below the ledge. Four kinds, one per building. Plaster is near white (the wall colour
// is multiplied in by the shader); glass is marked by alpha 200 so it keeps its own colour and
// can light up at night.
export const FACADE_WINDOW = { x0: 0.5 - 0.55 / 3, x1: 0.5 + 0.55 / 3, y0: 0.9 / 3.1, y1: (0.9 + 1.35) / 3.1 }
export function facadeAtlas() {
  const S = 512
  const c = canvas(S * 2, S * 2)
  const ctx = c.getContext('2d')
  const rnd = rand(91)
  for (let k = 0; k < 4; k += 1) {
    const ox = (k % 2) * S
    const oy = (1 - Math.floor(k / 2)) * S // row 0 of the atlas is the bottom of the texture
    ctx.save()
    ctx.translate(ox, oy)
    // plaster
    ctx.fillStyle = 'rgb(238,236,232)'
    ctx.fillRect(0, 0, S, S)
    grain(ctx, 0, 0, S, S, rnd, 0.06, 2600)
    // canvas y runs down: floor bottom is y = S
    const Y = (v) => S - v * S
    const X = (u) => u * S
    const w = FACADE_WINDOW
    const big = k === 2
    const x0 = big ? X(0.12) : X(w.x0)
    const x1 = big ? X(0.88) : X(w.x1)
    const y0 = Y(big ? 0.22 : w.y0)
    const y1 = Y(big ? 0.78 : w.y1)
    // rain streaks under the sunshade
    for (let i = 0; i < 26; i += 1) {
      const sx = x0 - 20 + rnd() * (x1 - x0 + 40)
      const len = 40 + rnd() * 160
      const g = ctx.createLinearGradient(0, y1 - 18, 0, y1 - 18 + len)
      g.addColorStop(0, `rgba(60,58,52,${0.05 + rnd() * 0.08})`)
      g.addColorStop(1, 'rgba(60,58,52,0)')
      ctx.fillStyle = g
      ctx.fillRect(sx, y1 - 18, 2 + rnd() * 5, len)
    }
    // frame (painted: green, blue or brown wood/steel), glass, grille
    const frame = ['rgb(54,96,76)', 'rgb(52,78,120)', 'rgb(74,62,52)', 'rgb(64,68,72)'][k]
    ctx.fillStyle = frame
    ctx.fillRect(x0 - 10, y1 - 10, x1 - x0 + 20, y0 - y1 + 20)
    const glass = ctx.createLinearGradient(0, y1, 0, y0)
    glass.addColorStop(0, 'rgba(96,116,128,0.784)') // the sky caught in the top of the pane
    glass.addColorStop(0.5, 'rgba(52,66,78,0.784)')
    glass.addColorStop(1, 'rgba(36,44,52,0.784)')
    ctx.clearRect(x0, y1, x1 - x0, y0 - y1)
    ctx.fillStyle = glass
    ctx.fillRect(x0, y1, x1 - x0, y0 - y1)
    // mullions and the grille (alpha kept at 200 so the grille counts as part of the window)
    // (source-atop paints over the glass without changing its alpha)
    ctx.globalCompositeOperation = 'source-atop'
    ctx.fillStyle = 'rgb(40,42,44)'
    const bars = big ? 9 : 5
    for (let i = 1; i < bars; i += 1) ctx.fillRect(x0 + ((x1 - x0) * i) / bars - 2, y1, 4, y0 - y1)
    ctx.fillRect(x0, y1 + (y0 - y1) * 0.48, x1 - x0, 5)
    if (k !== 2) for (let i = 1; i < 6; i += 1) ctx.fillRect(x0, y1 + ((y0 - y1) * i) / 6 - 1, x1 - x0, 2)
    ctx.globalCompositeOperation = 'source-over'
    // the chajja: a concrete ledge over the window, with its shadow on the wall
    const ledge = big ? 0 : 1
    if (ledge) {
      const sh = ctx.createLinearGradient(0, y1 - 22, 0, y1 + 16)
      sh.addColorStop(0, 'rgba(30,28,26,0.35)')
      sh.addColorStop(1, 'rgba(30,28,26,0)')
      ctx.fillStyle = sh
      ctx.fillRect(x0 - 46, y1 - 22, x1 - x0 + 92, 38)
      ctx.fillStyle = 'rgb(214,212,206)'
      ctx.fillRect(x0 - 46, y1 - 40, x1 - x0 + 92, 18)
      ctx.fillStyle = 'rgba(0,0,0,0.12)'
      ctx.fillRect(x0 - 46, y1 - 24, x1 - x0 + 92, 3)
    }
    if (k === 1) {
      // a balcony parapet along the bottom of the floor
      ctx.fillStyle = 'rgba(0,0,0,0.16)'
      ctx.fillRect(0, Y(0.3), S, 6)
      ctx.fillStyle = 'rgb(228,226,220)'
      ctx.fillRect(0, Y(0.3) + 6, S, S - Y(0.3) - 6)
      grain(ctx, 0, Y(0.3), S, S - Y(0.3), rnd, 0.08, 500)
    }
    if (k === 3) {
      // a small ventilator beside the window
      ctx.fillStyle = 'rgb(70,72,72)'
      ctx.fillRect(X(0.08), Y(0.82), X(0.1), Y(0.72) - Y(0.82))
    }
    // floor slab line
    ctx.fillStyle = 'rgba(0,0,0,0.07)'
    ctx.fillRect(0, S - 6, S, 6)
    ctx.restore()
  }
  return texture(c, { repeat: false })
}

/* ------------------------------------------------------------------ plain surfaces */

export function concreteTexture() {
  const S = 256
  const c = canvas(S, S)
  const ctx = c.getContext('2d')
  const rnd = rand(7)
  ctx.fillStyle = 'rgb(222,220,214)'
  ctx.fillRect(0, 0, S, S)
  for (let i = 0; i < 40; i += 1) {
    ctx.fillStyle = `rgba(${rnd() < 0.5 ? '40,38,34' : '255,255,250'},${0.03 + rnd() * 0.05})`
    ctx.beginPath()
    ctx.arc(rnd() * S, rnd() * S, 8 + rnd() * 40, 0, Math.PI * 2)
    ctx.fill()
  }
  grain(ctx, 0, 0, S, S, rnd, 0.12, 3000)
  return texture(c)
}

// a rolling steel shutter: slats every 8 cm (the texture spans 1 m)
export function shutterTexture() {
  const c = canvas(64, 256)
  const ctx = c.getContext('2d')
  ctx.fillStyle = 'rgb(214,218,220)'
  ctx.fillRect(0, 0, 64, 256)
  for (let y = 0; y < 256; y += 20.48) {
    ctx.fillStyle = 'rgba(0,0,0,0.22)'
    ctx.fillRect(0, y, 64, 4)
    ctx.fillStyle = 'rgba(255,255,255,0.25)'
    ctx.fillRect(0, y + 4, 64, 3)
  }
  return texture(c)
}

// A clump of leaves on a transparent card (alpha-tested), painted from hundreds of small leaves.
export function leafTexture() {
  const S = 256
  const c = canvas(S, S)
  const ctx = c.getContext('2d')
  const rnd = rand(3)
  for (let i = 0; i < 900; i += 1) {
    const a = rnd() * Math.PI * 2
    const r = Math.sqrt(rnd()) * S * 0.46
    const x = S / 2 + Math.cos(a) * r
    const y = S / 2 + Math.sin(a) * r
    const shade = 150 + rnd() * 105
    ctx.fillStyle = `rgb(${shade * 0.86 | 0},${shade | 0},${shade * 0.72 | 0})`
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(rnd() * Math.PI)
    ctx.beginPath()
    ctx.ellipse(0, 0, 3 + rnd() * 5, 1.6 + rnd() * 2.2, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }
  return texture(c, { repeat: false })
}

export function glowTexture() {
  const S = 128
  const c = canvas(S, S)
  const ctx = c.getContext('2d')
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2)
  g.addColorStop(0, 'rgba(255,255,255,1)')
  g.addColorStop(0.15, 'rgba(255,255,255,0.55)')
  g.addColorStop(0.45, 'rgba(255,255,255,0.12)')
  g.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, S, S)
  return texture(c, { repeat: false, color: false })
}

/* ------------------------------------------------------------------ signboard text */

// Shop names are painted into one big atlas as they're first needed (white or red letters on a
// clear background); each board quad maps onto its entry.
const ROW_H = 64
const ATLAS = 2048
export class TextAtlas {
  constructor() {
    this.canvas = canvas(ATLAS, ATLAS)
    this.ctx = this.canvas.getContext('2d')
    this.entries = new Map()
    this.x = 0
    this.y = 0
    this.texture = texture(this.canvas, { repeat: false })
    this.dirty = false
  }

  // -> { u0, v0, u1, v1, aspect } (aspect = text width / height)
  get(text, rgb, weight = 800) {
    const key = `${text}|${rgb.join(',')}|${weight}`
    let e = this.entries.get(key)
    if (e) return e
    const ctx = this.ctx
    ctx.font = `${weight} ${ROW_H * 0.72}px "Segoe UI", system-ui, sans-serif`
    const w = Math.min(ATLAS, Math.ceil(ctx.measureText(text).width) + 12)
    if (this.x + w > ATLAS) { this.x = 0; this.y += ROW_H }
    if (this.y + ROW_H > ATLAS) {
      // full (hundreds of names): start over
      ctx.clearRect(0, 0, ATLAS, ATLAS)
      this.entries.clear()
      this.x = 0
      this.y = 0
    }
    ctx.fillStyle = `rgb(${rgb.join(',')})`
    ctx.textBaseline = 'middle'
    ctx.fillText(text, this.x + 6, this.y + ROW_H / 2 + 2, w - 12)
    e = {
      u0: this.x / ATLAS,
      u1: (this.x + w) / ATLAS,
      v1: 1 - this.y / ATLAS,
      v0: 1 - (this.y + ROW_H) / ATLAS,
      aspect: w / ROW_H,
    }
    this.entries.set(key, e)
    this.x += w
    this.dirty = true
    return e
  }

  flush() {
    if (this.dirty) { this.texture.needsUpdate = true; this.dirty = false }
  }
}

/* ------------------------------------------------------------------ roadside planting */

// One atlas of foliage cards for the street layer, 4 x 2 cells of 256 px, painted in their own
// colours (the vertex colour only varies the brightness):
//   0 neem / rain-tree leaf cluster      1 oleander: narrow leaves, pink and white flowers
//   2 bougainvillea: magenta bracts      3 tall roadside grass (blades from the bottom edge)
//   4 coconut palm leaflets on a frond   5 dry scrub: thin twigs, a few grey-green leaves
//   6 ixora / hibiscus hedge: red        7 young green shrub (dense small leaves)
export const FOLIAGE_CELLS = 8
export function foliageAtlas() {
  const S = 256
  const c = canvas(S * 4, S * 2)
  const ctx = c.getContext('2d')
  const rnd = rand(11)
  const cell = (i, draw) => {
    ctx.save()
    ctx.translate((i % 4) * S, Math.floor(i / 4) * S)
    ctx.beginPath()
    ctx.rect(0, 0, S, S)
    ctx.clip()
    draw()
    ctx.restore()
  }
  const leaf = (x, y, len, wid, ang, fill) => {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(ang)
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.moveTo(-len / 2, 0)
    ctx.quadraticCurveTo(0, -wid, len / 2, 0)
    ctx.quadraticCurveTo(0, wid, -len / 2, 0)
    ctx.fill()
    ctx.restore()
  }
  const green = (dark, light) => {
    const t = rnd()
    const r = dark[0] + (light[0] - dark[0]) * t
    const g = dark[1] + (light[1] - dark[1]) * t
    const b = dark[2] + (light[2] - dark[2]) * t
    return `rgb(${r | 0},${g | 0},${b | 0})`
  }
  // a rounded clump: leaves thick in the middle, thinning to ragged edges
  const clump = (count, len, wid, dark, light, spread = 0.46) => {
    for (let i = 0; i < count; i += 1) {
      const a = rnd() * Math.PI * 2
      const r = Math.pow(rnd(), 0.7) * S * spread
      leaf(S / 2 + Math.cos(a) * r, S / 2 + Math.sin(a) * r, len * (0.7 + rnd() * 0.6), wid * (0.7 + rnd() * 0.6), rnd() * Math.PI, green(dark, light))
    }
  }
  const blossoms = (count, size, colours, spread = 0.42) => {
    for (let i = 0; i < count; i += 1) {
      const a = rnd() * Math.PI * 2
      const r = Math.pow(rnd(), 0.6) * S * spread
      const x = S / 2 + Math.cos(a) * r
      const y = S / 2 + Math.sin(a) * r
      const col = colours[Math.floor(rnd() * colours.length)]
      for (let p = 0; p < 5; p += 1) {
        const pa = (p / 5) * Math.PI * 2 + rnd()
        ctx.fillStyle = col
        ctx.beginPath()
        ctx.ellipse(x + Math.cos(pa) * size * 0.5, y + Math.sin(pa) * size * 0.5, size * 0.55, size * 0.38, pa, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.fillStyle = 'rgba(250,236,170,0.9)'
      ctx.beginPath()
      ctx.arc(x, y, size * 0.22, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  cell(0, () => clump(1300, 13, 4.2, [38, 70, 28], [104, 150, 60]))
  cell(1, () => {
    clump(700, 26, 3.2, [34, 72, 34], [88, 132, 66], 0.44)
    blossoms(60, 9, ['rgb(236,110,160)', 'rgb(248,150,190)', 'rgb(250,246,240)', 'rgb(214,60,110)'])
  })
  cell(2, () => {
    clump(500, 12, 6, [40, 84, 34], [96, 140, 62], 0.45)
    for (let i = 0; i < 520; i += 1) {
      const a = rnd() * Math.PI * 2
      const r = Math.pow(rnd(), 0.55) * S * 0.44
      const pink = rnd()
      const col = pink < 0.7 ? `rgb(${210 + rnd() * 40 | 0},${30 + rnd() * 40 | 0},${120 + rnd() * 50 | 0})` : pink < 0.9 ? 'rgb(240,120,60)' : 'rgb(250,240,235)'
      leaf(S / 2 + Math.cos(a) * r, S / 2 + Math.sin(a) * r, 10 + rnd() * 5, 6 + rnd() * 3, rnd() * Math.PI, col)
    }
  })
  cell(3, () => {
    for (let i = 0; i < 260; i += 1) {
      const x0 = S * (0.08 + rnd() * 0.84)
      const h = S * (0.45 + rnd() * 0.53)
      const lean = (rnd() - 0.5) * S * 0.5
      const dry = rnd() < 0.35
      ctx.strokeStyle = dry ? green([150, 140, 86], [200, 186, 120]) : green([60, 96, 40], [130, 160, 76])
      ctx.lineWidth = 1.5 + rnd() * 2.5
      ctx.beginPath()
      ctx.moveTo(x0, S)
      ctx.quadraticCurveTo(x0 + lean * 0.3, S - h * 0.6, x0 + lean, S - h)
      ctx.stroke()
    }
  })
  cell(4, () => {
    // one frond seen flat: the midrib from left to right, leaflets hanging off both sides
    ctx.strokeStyle = 'rgb(120,110,60)'
    ctx.lineWidth = 4
    ctx.beginPath()
    ctx.moveTo(4, S / 2)
    ctx.quadraticCurveTo(S / 2, S / 2 - 18, S - 4, S / 2 + 10)
    ctx.stroke()
    for (let i = 0; i < 70; i += 1) {
      const t = i / 70
      const x = 8 + t * (S - 16)
      const y = S / 2 - 18 * Math.sin(t * Math.PI) + t * 10
      const len = 70 * Math.sin(Math.PI * (0.15 + t * 0.85)) + 14
      ;[-1, 1].forEach((s) => {
        ctx.strokeStyle = green([46, 90, 30], [120, 156, 60])
        ctx.lineWidth = 3
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.quadraticCurveTo(x + len * 0.35, y + s * len * 0.4, x + len * 0.55, y + s * len * 0.95)
        ctx.stroke()
      })
    }
  })
  cell(5, () => {
    ctx.lineCap = 'round'
    for (let i = 0; i < 90; i += 1) {
      const x0 = S * (0.3 + rnd() * 0.4)
      let x = x0
      let y = S
      let a = -Math.PI / 2 + (rnd() - 0.5) * 1.4
      ctx.strokeStyle = green([90, 74, 56], [150, 130, 100])
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.moveTo(x, y)
      for (let k = 0; k < 6; k += 1) {
        a += (rnd() - 0.5) * 0.8
        x += Math.cos(a) * 22
        y += Math.sin(a) * 22
        ctx.lineTo(x, y)
        if (rnd() < 0.6) leaf(x, y, 9, 3.5, rnd() * Math.PI, green([90, 110, 70], [150, 160, 110]))
      }
      ctx.stroke()
    }
  })
  cell(6, () => {
    clump(900, 11, 5, [28, 66, 26], [80, 122, 50], 0.45)
    blossoms(70, 8, ['rgb(220,40,40)', 'rgb(240,80,40)', 'rgb(250,130,40)'])
  })
  cell(7, () => clump(1600, 9, 4, [44, 88, 34], [120, 168, 70]))
  return texture(c, { repeat: false })
}

// Black-and-white kerb paint: half black, half white along u (one period = 2 kerb stones).
export function stripeTexture() {
  const c = canvas(64, 8)
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#ececE4'
  ctx.fillRect(0, 0, 64, 8)
  ctx.fillStyle = '#1e1e20'
  ctx.fillRect(32, 0, 32, 8)
  // a little grime along the joints
  ctx.fillStyle = 'rgba(0,0,0,0.25)'
  ctx.fillRect(30, 0, 2, 8)
  ctx.fillRect(62, 0, 2, 8)
  const t = texture(c, { repeat: true })
  t.wrapT = THREE.ClampToEdgeWrapping
  return t
}

// Wall posters: a strip of film posters, political and event posters in the Chennai style (big
// blocks of colour, a face-shaped blob, Tamil-looking lettering bars). 8 posters across.
export function posterAtlas() {
  const W = 128
  const H = 176
  const c = canvas(W * 8, H)
  const ctx = c.getContext('2d')
  const rnd = rand(29)
  const palettes = [
    ['#d81b2c', '#ffd400', '#1a1a1a'], ['#0b4ea2', '#ffffff', '#e8a317'], ['#f2e8cf', '#c0392b', '#2c3e50'],
    ['#1b5e20', '#ffeb3b', '#ffffff'], ['#6a1b9a', '#ff80ab', '#fff176'], ['#000000', '#ff3d00', '#ffffff'],
    ['#ffeb3b', '#d50000', '#000000'], ['#00838f', '#ffffff', '#ff6f00'],
  ]
  for (let i = 0; i < 8; i += 1) {
    const [bg, a, b] = palettes[i]
    const x0 = i * W
    ctx.fillStyle = bg
    ctx.fillRect(x0 + 3, 3, W - 6, H - 6)
    // a portrait: head and shoulders
    ctx.fillStyle = 'rgb(150,100,70)'
    ctx.beginPath()
    ctx.ellipse(x0 + W * (0.3 + rnd() * 0.4), H * 0.38, W * 0.15, W * 0.19, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = a
    ctx.fillRect(x0 + W * 0.15, H * 0.52, W * 0.7, H * 0.12)
    // headline and small print as bars of "letters"
    ctx.fillStyle = b
    for (let r = 0; r < 3; r += 1) {
      let x = x0 + 10
      const y = H * (0.7 + r * 0.08)
      while (x < x0 + W - 14) {
        const w = 4 + rnd() * 10
        ctx.fillRect(x, y, w, r === 0 ? 9 : 5)
        x += w + 3
      }
    }
    ctx.fillStyle = a
    ctx.fillRect(x0 + 8, 8, W - 16, 16)
    // torn, faded corner
    ctx.fillStyle = 'rgba(230,226,214,0.85)'
    ctx.beginPath()
    ctx.moveTo(x0 + W - 3, H - 3)
    ctx.lineTo(x0 + W - 3 - rnd() * 40, H - 3)
    ctx.lineTo(x0 + W - 3, H - 3 - rnd() * 50)
    ctx.fill()
  }
  return texture(c, { repeat: false })
}
