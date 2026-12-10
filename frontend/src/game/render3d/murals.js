// Street murals: bright pixel-art paintings about the city on compound walls, the blank side
// walls of tall buildings and the piers of the metro and the flyovers - the sea at Marina with
// its catamarans and lighthouse, an auto, a kolam, a temple tower at sunset, lotus and jasmine, a
// fish and net piece, filter coffee, a flower seller, a dancer, a peacock, and loud abstract
// ones. All original, painted here pixel by pixel on a small canvas (no smoothing anywhere), so
// every edge is a hard block of one colour, like the rest of the pixel-art look.
//
// Atlas: 512 x 256. Top half: 8 wide murals of 128 x 64 (4 a row); bottom half: 8 tall ones of
// 64 x 128. muralCell(kind, k) gives a cell's UV rectangle; muralOn(x, z) picks the piers that
// carry one (StreetLayer leaves its posters off those).

import * as THREE from 'three'

const W = 512
const H = 256

// a few hand-picked loud palettes
const C = {
  ink: [24, 20, 34], white: [246, 240, 228], cream: [250, 226, 180], gold: [246, 190, 40],
  yellow: [252, 214, 44], orange: [244, 120, 34], red: [214, 40, 50], pink: [238, 92, 150],
  magenta: [190, 40, 130], purple: [110, 60, 170], violet: [150, 100, 220], blue: [40, 90, 200],
  sky: [90, 170, 230], teal: [30, 160, 160], sea: [20, 110, 150], green: [50, 160, 70],
  leaf: [30, 110, 60], lime: [160, 210, 60], brown: [120, 70, 40], skin: [150, 90, 60],
  skinD: [110, 62, 40], grey: [170, 174, 180], steel: [200, 206, 212], black: [16, 16, 20],
}

class Pix {
  constructor(img, x0, y0, w, h) { Object.assign(this, { img, x0, y0, w, h }) }
  set(x, y, c) {
    x = Math.floor(x); y = Math.floor(y)
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return
    const i = ((this.y0 + y) * W + this.x0 + x) * 4
    const d = this.img.data
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255
  }
  rect(x, y, w, h, c) { for (let j = y; j < y + h; j += 1) for (let i = x; i < x + w; i += 1) this.set(i, j, c) }
  fill(c) { this.rect(0, 0, this.w, this.h, c) }
  ellipse(cx, cy, rx, ry, c) {
    for (let j = Math.floor(cy - ry); j <= cy + ry; j += 1) {
      for (let i = Math.floor(cx - rx); i <= cx + rx; i += 1) {
        const dx = (i + 0.5 - cx) / rx
        const dy = (j + 0.5 - cy) / ry
        if (dx * dx + dy * dy <= 1) this.set(i, j, c)
      }
    }
  }
  circle(cx, cy, r, c) { this.ellipse(cx, cy, r, r, c) }
  ring(cx, cy, r, t, c) {
    for (let j = Math.floor(cy - r); j <= cy + r; j += 1) {
      for (let i = Math.floor(cx - r); i <= cx + r; i += 1) {
        const d = Math.hypot(i + 0.5 - cx, j + 0.5 - cy)
        if (d <= r && d >= r - t) this.set(i, j, c)
      }
    }
  }
  poly(pts, c) {
    let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity
    pts.forEach(([x, y]) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) })
    for (let j = Math.floor(y0); j <= y1; j += 1) {
      for (let i = Math.floor(x0); i <= x1; i += 1) {
        const px = i + 0.5
        const py = j + 0.5
        let inside = false
        for (let a = 0, b = pts.length - 1; a < pts.length; b = a, a += 1) {
          const [xa, ya] = pts[a]
          const [xb, yb] = pts[b]
          if ((ya > py) !== (yb > py) && px < ((xb - xa) * (py - ya)) / (yb - ya) + xa) inside = !inside
        }
        if (inside) this.set(i, j, c)
      }
    }
  }
  line(xa, ya, xb, yb, t, c) {
    const n = Math.ceil(Math.hypot(xb - xa, yb - ya) * 2) + 1
    for (let k = 0; k <= n; k += 1) {
      const x = xa + ((xb - xa) * k) / n
      const y = ya + ((yb - ya) * k) / n
      if (t <= 1) this.set(x, y, c)
      else this.circle(x, y, t / 2, c)
    }
  }
  bands(colors, y0 = 0, y1 = this.h) {
    const step = (y1 - y0) / colors.length
    colors.forEach((c, k) => this.rect(0, Math.round(y0 + k * step), this.w, Math.ceil(step) + 1, c))
  }
}

/* ---- the wide ones (128 x 64) */

function marina(p) {
  p.bands([C.purple, C.magenta, C.pink, C.orange, C.gold], 0, 34)
  p.circle(44, 30, 11, C.yellow)
  p.bands([C.sea, C.teal, C.sea, C.blue], 34, 64)
  for (let y = 38; y < 64; y += 5) for (let x = (y * 7) % 9; x < 128; x += 9) p.rect(x, y, 4, 1, C.sky)
  // catamaran with its sail
  p.poly([[20, 44], [52, 44], [48, 49], [24, 49]], C.brown)
  p.poly([[36, 43], [36, 22], [50, 42]], C.cream)
  p.line(36, 22, 36, 44, 1, C.ink)
  p.poly([[60, 50], [80, 50], [77, 54], [63, 54]], C.brown)
  // the lighthouse
  for (let k = 0; k < 6; k += 1) p.rect(100 - Math.floor(k / 2), 14 + k * 6, 10 + Math.floor(k / 2) * 2, 6, k % 2 ? C.white : C.red)
  p.rect(100, 9, 10, 5, C.yellow)
  p.poly([[98, 9], [112, 9], [105, 3]], C.red)
  p.rect(92, 50, 26, 14, C.cream)
}

function auto(p) {
  p.fill(C.pink)
  for (let k = 0; k < 12; k += 1) p.poly([[64, 34], [k * 11 - 4, 0], [k * 11 + 2, 0]], k % 2 ? C.magenta : C.pink)
  for (let k = 0; k < 18; k += 1) p.circle((k * 37) % 128, (k * 23) % 64, 1.5, C.yellow)
  // the auto: black hood, yellow top, green lower body
  p.poly([[30, 26], [40, 10], [92, 10], [100, 26]], C.black)
  p.poly([[26, 26], [104, 26], [106, 48], [24, 48]], C.yellow)
  p.rect(24, 40, 82, 8, C.green)
  p.poly([[32, 27], [44, 27], [44, 40], [30, 40]], C.sky)
  p.rect(58, 27, 30, 12, C.sky)
  p.circle(38, 50, 7, C.black)
  p.circle(38, 50, 3, C.grey)
  p.circle(92, 50, 7, C.black)
  p.circle(92, 50, 3, C.grey)
  p.circle(105, 34, 2.5, C.white)
}

function kolam(p) {
  p.fill([120, 24, 40])
  p.rect(0, 0, 128, 4, C.gold)
  p.rect(0, 60, 128, 4, C.gold)
  for (let x = 0; x < 128; x += 8) { p.rect(x, 4, 4, 2, C.red); p.rect(x + 4, 58, 4, 2, C.red) }
  for (let gy = 0; gy < 3; gy += 1) {
    for (let gx = 0; gx < 8; gx += 1) {
      const cx = 8 + gx * 16
      const cy = 16 + gy * 16
      p.ring(cx, cy, 7.5, 1.2, C.white)
      p.circle(cx, cy, 1.4, C.white)
      if ((gx + gy) % 2 === 0) p.ring(cx + 8, cy + 8, 4.5, 1, C.yellow)
    }
  }
}

function funk(p) {
  p.fill(C.ink)
  const cols = [C.orange, C.teal, C.yellow, C.violet, C.pink, C.lime, C.blue, C.red]
  for (let k = 0; k < 7; k += 1) p.circle(10 + k * 18, 20 + (k % 3) * 8, 9 + (k % 2) * 3, cols[k])
  for (let k = 0; k < 7; k += 1) p.circle(10 + k * 18, 20 + (k % 3) * 8, 4, cols[(k + 3) % 8])
  for (let x = 0; x < 128; x += 8) p.poly([[x, 52], [x + 4, 44], [x + 8, 52]], cols[(x / 8) % 8])
  p.rect(0, 52, 128, 4, C.white)
  for (let x = 0; x < 128; x += 6) p.poly([[x, 64], [x + 3, 57], [x + 6, 64]], x % 12 ? C.gold : C.magenta)
}

function gopuram(p) {
  p.bands([C.orange, C.gold, C.yellow, C.cream], 0, 64)
  p.circle(98, 22, 10, C.red)
  // the temple tower: tiers narrowing upward, with sculpture dots
  for (let k = 0; k < 7; k += 1) {
    const w = 44 - k * 5
    const y = 60 - k * 7
    p.poly([[52 - w / 2, y], [52 + w / 2, y], [52 + w / 2 - 2, y - 7], [52 - w / 2 + 2, y - 7]], k % 2 ? [150, 70, 60] : [180, 96, 70])
    for (let x = 52 - w / 2 + 3; x < 52 + w / 2 - 2; x += 4) p.set(x, y - 4, C.cream)
  }
  p.poly([[46, 11], [58, 11], [55, 6], [49, 6]], C.gold)
  p.rect(51, 2, 2, 4, C.gold)
  // palms
  ;[[12, 64], [118, 64], [108, 64]].forEach(([x, y]) => {
    p.line(x, y, x + 2, y - 26, 2, C.brown)
    for (let a = 0; a < 6; a += 1) p.line(x + 2, y - 26, x + 2 + Math.cos(a) * 9, y - 26 + Math.sin(a) * 4 - 2, 1, C.leaf)
  })
  for (let k = 0; k < 4; k += 1) { p.set(80 + k * 6, 10 + (k % 2) * 3, C.ink); p.set(81 + k * 6, 9 + (k % 2) * 3, C.ink); p.set(79 + k * 6, 9 + (k % 2) * 3, C.ink) }
}

function lotus(p) {
  p.fill(C.blue)
  for (let k = 0; k < 6; k += 1) p.ellipse(10 + k * 24, 54, 14, 6, k % 2 ? C.leaf : C.green)
  ;[[24, 34], [64, 28], [104, 36]].forEach(([x, y], k) => {
    const c = k === 1 ? C.pink : C.magenta
    p.poly([[x, y - 16], [x + 6, y], [x - 6, y]], c)
    p.poly([[x - 6, y], [x - 16, y - 10], [x - 4, y - 3]], c)
    p.poly([[x + 6, y], [x + 16, y - 10], [x + 4, y - 3]], c)
    p.poly([[x - 9, y + 2], [x + 9, y + 2], [x + 5, y + 5], [x - 5, y + 5]], C.gold)
    p.line(x, y + 5, x, 64, 1, C.leaf)
  })
  for (let x = 4; x < 128; x += 5) p.circle(x, 6 + Math.round(Math.sin(x / 9) * 3), 1.3, C.white)
}

function fishNet(p) {
  p.bands([C.teal, C.sea, C.teal, C.sea, C.blue], 0, 64)
  for (let y = 4; y < 64; y += 8) for (let x = 0; x < 128; x += 2) p.set(x, y + Math.round(Math.sin(x / 6 + y) * 2), C.sky)
  ;[[20, 20, C.orange], [56, 40, C.yellow], [90, 18, C.red], [104, 46, C.orange], [36, 50, C.pink]].forEach(([x, y, c]) => {
    p.ellipse(x, y, 9, 5, c)
    p.poly([[x - 8, y], [x - 15, y - 5], [x - 15, y + 5]], c)
    p.circle(x + 5, y - 1, 1.2, C.ink)
  })
  for (let k = 0; k < 9; k += 1) { p.line(70 + k * 6, 0, 60 + k * 7, 64, 1, C.cream); p.line(60, k * 8, 128, k * 8 + 6, 1, C.cream) }
}

function coffee(p) {
  p.fill(C.orange)
  for (let k = 0; k < 8; k += 1) p.ring(64, 70, 20 + k * 9, 4, k % 2 ? C.gold : C.red)
  // the steel tumbler in its dabara
  p.poly([[48, 58], [80, 58], [86, 50], [42, 50]], C.steel)
  p.rect(42, 49, 44, 2, C.white)
  p.poly([[52, 50], [76, 50], [73, 20], [55, 20]], C.steel)
  p.rect(55, 20, 18, 3, C.white)
  p.rect(60, 24, 3, 24, C.white)
  ;[56, 64, 72].forEach((x, k) => { for (let y = 4; y < 18; y += 1) p.set(x + Math.round(Math.sin(y / 2 + k) * 2), y, C.cream) })
  p.poly([[96, 56], [124, 56], [110, 30]], C.gold) // a dosa cone
  p.poly([[100, 54], [120, 54], [110, 36]], C.yellow)
  p.ellipse(18, 52, 12, 5, C.white) // idli
  p.ellipse(18, 46, 10, 4, C.cream)
}

/* ---- the tall ones (64 x 128) */

function flowerSeller(p) {
  p.fill(C.purple)
  for (let k = 0; k < 6; k += 1) p.ring(54, 20 + k * 22, 16, 3, k % 2 ? C.violet : C.magenta)
  p.circle(32, 26, 9, C.skin)
  p.ellipse(32, 18, 10, 6, C.black)
  p.circle(41, 16, 4, C.black)
  p.set(32, 24, C.red)
  for (let k = -4; k <= 4; k += 1) p.circle(42, 13 + k, 1, C.white) // jasmine in her hair
  p.poly([[20, 36], [44, 36], [52, 110], [12, 110]], C.orange)
  p.poly([[20, 36], [36, 36], [48, 80], [30, 92]], C.teal)
  for (let x = 24; x <= 40; x += 2) p.set(x, 38 + Math.abs(x - 32) / 2, C.gold)
  p.ellipse(32, 72, 16, 7, C.brown)
  p.ellipse(32, 70, 13, 4, C.cream)
  for (let k = 0; k < 8; k += 1) p.circle(22 + k * 3, 69 + (k % 2), 1.2, C.white)
  p.rect(0, 110, 64, 18, C.gold)
  for (let x = 0; x < 64; x += 6) p.rect(x, 113, 3, 3, C.red)
}

function dancer(p) {
  p.fill(C.teal)
  for (let k = 0; k < 10; k += 1) p.poly([[32, 40], [k * 7 - 3, 0], [k * 7 + 1, 0]], k % 2 ? C.sky : C.teal)
  p.circle(32, 22, 8, C.skin)
  p.ellipse(32, 15, 8, 4, C.black)
  for (let x = 24; x <= 40; x += 2) p.set(x, 13, C.gold)
  p.poly([[24, 32], [40, 32], [42, 60], [22, 60]], C.red)
  // the pleated fan of the costume, spread in the half-sitting pose
  for (let k = 0; k < 9; k += 1) p.poly([[32, 60], [8 + k * 6, 100], [14 + k * 6, 100]], k % 2 ? C.gold : C.red)
  p.line(24, 36, 10, 48, 2, C.skin)
  p.line(40, 36, 54, 48, 2, C.skin)
  p.line(10, 48, 18, 30, 2, C.skin)
  p.line(54, 48, 46, 30, 2, C.skin)
  p.rect(14, 100, 36, 4, C.skinD)
  p.rect(0, 108, 64, 20, C.ink)
  for (let x = 2; x < 64; x += 8) p.rect(x, 116, 4, 4, C.white)
}

function peacock(p) {
  p.fill([20, 60, 70])
  for (let a = 0; a < 15; a += 1) {
    const ang = Math.PI * (0.05 + (a / 14) * 0.9)
    const x = 32 - Math.cos(ang) * 28
    const y = 76 - Math.sin(ang) * 56
    p.line(32, 76, x, y, 2, C.leaf)
    p.circle(x, y, 4, C.green)
    p.circle(x, y, 2.4, C.blue)
    p.circle(x, y, 1, C.gold)
  }
  p.ellipse(32, 84, 6, 12, C.blue)
  p.circle(32, 68, 4, C.blue)
  p.poly([[35, 68], [40, 69], [35, 70]], C.gold)
  for (let k = 0; k < 3; k += 1) p.line(32 - 2 + k * 2, 64, 32 - 3 + k * 3, 59, 1, C.blue)
  p.line(29, 96, 28, 110, 1, C.brown)
  p.line(35, 96, 36, 110, 1, C.brown)
  p.rect(0, 110, 64, 18, C.lime)
  for (let x = 0; x < 64; x += 4) p.rect(x, 110 + (x % 8 ? 0 : 2), 2, 6, C.green)
}

function lotusTall(p) {
  p.bands([C.pink, C.magenta, C.purple, C.blue], 0, 128)
  ;[[32, 30, C.white], [20, 70, C.yellow], [44, 100, C.cream]].forEach(([x, y, c]) => {
    p.poly([[x, y - 14], [x + 6, y], [x - 6, y]], c)
    p.poly([[x - 6, y], [x - 15, y - 9], [x - 4, y - 3]], c)
    p.poly([[x + 6, y], [x + 15, y - 9], [x + 4, y - 3]], c)
    p.rect(x - 8, y, 16, 3, C.gold)
  })
  for (let y = 0; y < 128; y += 9) p.circle(4 + ((y * 5) % 56), y, 1.2, C.white)
}

function stripes(p) {
  const cols = [C.yellow, C.red, C.blue, C.white, C.orange, C.teal, C.pink, C.ink]
  for (let k = -8; k < 20; k += 1) p.poly([[k * 8, 128], [k * 8 + 8, 128], [k * 8 + 72, 0], [k * 8 + 64, 0]], cols[(k + 16) % 8])
  p.circle(32, 40, 14, C.ink)
  p.circle(32, 40, 10, C.yellow)
  p.circle(32, 40, 4, C.red)
  p.rect(10, 84, 44, 20, C.ink)
  for (let x = 12; x < 52; x += 6) p.rect(x, 88, 4, 12, cols[(x / 6) % 8])
}

function gopuramTall(p) {
  p.bands([C.sky, C.sky, C.cream, C.gold], 0, 128)
  for (let k = 0; k < 9; k += 1) {
    const w = 52 - k * 5
    const y = 120 - k * 11
    p.poly([[32 - w / 2, y], [32 + w / 2, y], [32 + w / 2 - 2, y - 11], [32 - w / 2 + 2, y - 11]], k % 2 ? [196, 120, 90] : [232, 170, 110])
    for (let x = 32 - w / 2 + 3; x < 32 + w / 2 - 2; x += 4) { p.set(x, y - 5, k % 3 ? C.red : C.blue); p.set(x, y - 6, C.green) }
  }
  p.poly([[26, 21], [38, 21], [35, 15], [29, 15]], C.gold)
  for (let x = 28; x <= 36; x += 4) p.rect(x, 10, 1, 5, C.gold)
  p.rect(0, 120, 64, 8, C.ink)
}

function tumblerTall(p) {
  p.fill(C.red)
  for (let y = 0; y < 128; y += 16) for (let x = (y / 16) % 2 ? 8 : 0; x < 64; x += 16) p.rect(x, y, 8, 8, [196, 30, 40])
  p.poly([[16, 110], [48, 110], [54, 100], [10, 100]], C.steel)
  p.poly([[20, 100], [44, 100], [41, 50], [23, 50]], C.steel)
  p.rect(23, 50, 18, 3, C.white)
  p.rect(28, 56, 3, 40, C.white)
  ;[24, 32, 40].forEach((x, k) => { for (let y = 14; y < 46; y += 1) p.set(x + Math.round(Math.sin(y / 3 + k) * 3), y, C.cream) })
  p.rect(0, 116, 64, 12, C.gold)
}

const WIDE = [marina, auto, kolam, funk, gopuram, lotus, fishNet, coffee]
const TALL = [flowerSeller, dancer, peacock, lotusTall, stripes, gopuramTall, tumblerTall, funkTall]

function funkTall(p) {
  p.fill(C.violet)
  const cols = [C.yellow, C.orange, C.teal, C.pink, C.lime, C.red]
  for (let k = 0; k < 8; k += 1) p.circle(k % 2 ? 44 : 20, 10 + k * 15, 10, cols[k % 6])
  for (let k = 0; k < 8; k += 1) p.ring(k % 2 ? 44 : 20, 10 + k * 15, 10, 2, C.ink)
  for (let y = 0; y < 128; y += 6) p.poly([[0, y], [6, y + 3], [0, y + 6]], C.white)
}

let atlas = null

export function muralTexture() {
  if (atlas) return atlas
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  const img = ctx.createImageData(W, H)
  WIDE.forEach((draw, i) => draw(new Pix(img, (i % 4) * 128, Math.floor(i / 4) * 64, 128, 64)))
  TALL.forEach((draw, i) => draw(new Pix(img, i * 64, 128, 64, 128)))
  ctx.putImageData(img, 0, 0)
  atlas = new THREE.CanvasTexture(canvas)
  atlas.colorSpace = THREE.SRGBColorSpace
  atlas.magFilter = THREE.NearestFilter
  atlas.minFilter = THREE.NearestFilter
  atlas.generateMipmaps = false
  return atlas
}

// UV rectangle of a mural: kind 'wide' or 'tall', k any number (picked by it). v runs upward.
export function muralCell(kind, k) {
  const e = 0.5 / W // half a texel in, so a neighbour never bleeds in
  if (kind === 'wide') {
    const i = k % WIDE.length
    const u0 = (i % 4) * 128 / W
    const vTop = 1 - Math.floor(i / 4) * 64 / H
    return { u0: u0 + e, u1: u0 + 128 / W - e, v0: vTop - 64 / H + e * 2, v1: vTop - e * 2 }
  }
  const i = k % TALL.length
  return { u0: (i * 64) / W + e, u1: ((i + 1) * 64) / W - e, v0: e * 2, v1: 128 / H - e * 2 }
}

const hash2 = (x, z, salt) => {
  let h = (Math.floor(x * 10) * 73856093) ^ (Math.floor(z * 10) * 19349663) ^ (salt * 83492791)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return (h ^ (h >>> 16)) >>> 0
}

// does the pier standing at (x, z) carry a mural? (about two in five); and which one
export function muralOn(x, z) { return hash2(x, z, 7) % 100 < 40 }
export function muralPick(x, z, salt = 0) { return hash2(x, z, 31 + salt) }
