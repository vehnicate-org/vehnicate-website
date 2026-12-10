// Sound for the driving game, all synthesised with Web Audio (no files to download):
// horns for every kind of vehicle (cars, autos' bulb horns, bikes, bus and lorry air horns),
// the player's engine (a quiet modern petrol, tyres and wind) and a low city hum. Starts muted; the context is only created when the
// player unmutes, so the browser's autoplay rules are met by that click.

// Horns are rendered once, sample by sample, into short audio buffers, then played back.
// Rendering lets them be built like the real thing instead of from clean oscillators (which is
// what made them sound like electronic beeps):
//  - an electric horn is a steel diaphragm slapped back and forth by an electromagnet through a
//    contact breaker. Every cycle is a sharp pulse whose timing and strength wander a little
//    (jitter / shimmer), and each pulse sets the diaphragm and the horn's trumpet ringing at their
//    own resonances (the modes below), which is where the brassy, rattly colour comes from.
//  - two such horns a third apart make a car's "honk"; a bike has one small, thin one;
//  - bus and lorry air horns are reeds driven by air, smoother and lower, with a "blat" as the
//    air arrives; an auto's rubber bulb horn swoops with the squeeze and breathes.
//   freqs: Hz of each horn; duty: share of the cycle the contact is closed; jitter / shimmer:
//   cycle-to-cycle wander of period / strength; modes: [Hz, bandwidth Hz, gain] resonances;
//   direct: how much of the raw diaphragm motion is heard; drive: clipping; buzz: contact noise
// Every horn is pitched low and kept mellow: low fundamentals, body resonances below ~1.6 kHz,
// little clipping or contact buzz, so nothing sounds like an electronic beep.
const HORN_VOICES = {
  car: { freqs: [262, 330], duty: 0.42, jitter: 0.005, shimmer: 0.07, modes: [[540, 120, 0.8], [880, 160, 1], [1350, 220, 0.45]], direct: 0.85, drive: 1.3, buzz: 0.01, gain: 0.2, attack: 0.02, rise: 0.035 },
  bike: { freqs: [294], duty: 0.4, jitter: 0.007, shimmer: 0.09, modes: [[620, 140, 0.8], [1000, 180, 1], [1500, 240, 0.35]], direct: 0.8, drive: 1.4, buzz: 0.015, gain: 0.13, attack: 0.015, rise: 0.03 },
  auto: { freqs: [233], duty: 0.48, jitter: 0.01, shimmer: 0.1, modes: [[520, 160, 0.9], [900, 200, 1], [1400, 260, 0.35]], direct: 0.9, drive: 1.2, buzz: 0.01, gain: 0.15, attack: 0.035, rise: 0.06, bulb: true },
  bus: { freqs: [175, 220], duty: 0.5, jitter: 0.004, shimmer: 0.05, modes: [[380, 110, 1], [760, 150, 0.9], [1150, 200, 0.45]], direct: 1, drive: 1.3, buzz: 0.008, gain: 0.26, attack: 0.07, rise: 0.09, air: true },
  truck: { freqs: [147, 185], duty: 0.5, jitter: 0.004, shimmer: 0.05, modes: [[320, 100, 1], [640, 140, 0.9], [1000, 180, 0.4]], direct: 1, drive: 1.4, buzz: 0.008, gain: 0.28, attack: 0.09, rise: 0.11, air: true },
  player: { freqs: [247, 311], duty: 0.42, jitter: 0.004, shimmer: 0.06, modes: [[520, 120, 0.8], [850, 160, 1], [1300, 220, 0.45]], direct: 0.85, drive: 1.3, buzz: 0.01, gain: 0.24, attack: 0.02, rise: 0.035 },
}
const HORN_SECONDS = 1.6
// Real horns, cut from recordings of Chennai traffic (public/audio/horns): each file is the honk's
// own attack, its steady middle spliced on to ~2.4 s (so a long press or a held horn rings on),
// then its own release. The synthesised voices above only stand in until these have loaded.
const HORN_FILES = {
  car: ['car_0', 'car_1', 'car_2', 'car_3'],
  player: ['car_1'],
  bike: ['bike_0', 'bike_1', 'scooty_0'],
  auto: [['scooty_0', 0.84], ['bike_1', 0.86]],
  bus: ['truck_0', 'truck_2'],
  truck: ['truck_0', 'truck_1', 'truck_2', 'truck_3'],
}
const HORN_LOOPS = {
  truck_0: [0.569, 2.828], truck_1: [0.316, 2.579], truck_2: [0.409, 2.74], truck_3: [0.187, 2.434],
  car_0: [0.184, 2.395], car_1: [0.167, 2.369], car_2: [0.169, 2.375], car_3: [0.169, 2.374],
  bike_0: [0.176, 2.379], bike_1: [0.175, 2.395], scooty_0: [0.179, 2.389],
}
const HORN_TAKES = 3 // recordings per kind, so the same horn type doesn't sound identical every time

function seededRandom(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Renders HORN_SECONDS of one horn at full blast (the envelope is applied when it's played).
function renderHorn(ctx, kind, take) {
  const v = HORN_VOICES[kind]
  const rate = ctx.sampleRate
  const n = Math.floor(rate * HORN_SECONDS)
  const out = new Float32Array(n)
  const rnd = seededRandom(take * 7919 + kind.length * 104729 + v.freqs[0])
  v.freqs.forEach((f0, h) => {
    const base = f0 * (0.985 + rnd() * 0.03)
    // resonators (two-pole band-pass) for the diaphragm + trumpet modes, slightly different per horn
    const modes = v.modes.map(([f, bw, g]) => {
      const fm = f * (0.96 + rnd() * 0.08)
      const r = Math.exp((-Math.PI * bw) / rate)
      return { c1: 2 * r * Math.cos((2 * Math.PI * fm) / rate), c2: -r * r, g: g * (1 - r), y1: 0, y2: 0 }
    })
    let phase = rnd()
    let period = 1
    let strength = 1
    let x = 0 // diaphragm position, a leaky follower of the coil force
    let lp = 0
    const vibRate = 4 + rnd() * 3
    for (let i = 0; i < n; i += 1) {
      const t = i / rate
      // the pitch settles up to speed as the diaphragm (or the air column) gets going
      let pitch = 1 - (1 - (v.air ? 0.86 : 0.93)) * Math.exp(-t / v.rise)
      if (v.bulb) pitch = 0.82 + 0.34 * Math.sin(Math.min(1, t / 0.9) * Math.PI) - 0.1 * Math.max(0, t - 0.9)
      if (v.air) pitch *= 1 + Math.sin(t * vibRate * 2 * Math.PI) * 0.003
      phase += (base * pitch * period) / rate
      if (phase >= 1) {
        phase -= 1
        period = 1 + (rnd() - 0.5) * 2 * v.jitter
        strength = 1 + (rnd() - 0.5) * 2 * v.shimmer
      }
      // coil force: on for `duty` of the cycle (an air reed is a softer, rounded pulse)
      let force
      if (v.air || v.bulb) force = Math.sin(phase * Math.PI * 2) + 0.35 * Math.sin(phase * Math.PI * 4 + 0.6)
      else force = phase < v.duty ? 1 : -0.35
      force *= strength
      x += (force - x) * (v.air ? 0.22 : 0.5)
      // contact-breaker crackle: noise bursts at the switching edges
      const edge = !v.air && (phase < 0.02 || Math.abs(phase - v.duty) < 0.02) ? (rnd() * 2 - 1) * v.buzz * 6 : (rnd() * 2 - 1) * v.buzz * 0.3
      const excite = x + edge
      let y = excite * v.direct
      for (let m = 0; m < modes.length; m += 1) {
        const md = modes[m]
        const ym = md.c1 * md.y1 + md.c2 * md.y2 + excite * md.g * 8
        md.y2 = md.y1
        md.y1 = ym
        y += ym
      }
      lp += (y - lp) * 0.6 // trim the very top
      out[i] += lp / v.freqs.length * (h ? 0.9 : 1)
    }
  })
  if (v.bulb) {
    // breath of air through the reed
    const rnd2 = seededRandom(take + 99)
    let b = 0
    for (let i = 0; i < n; i += 1) {
      b += ((rnd2() * 2 - 1) - b) * 0.25
      out[i] += b * 0.12 * Math.sin(Math.min(1, i / rate / 0.9) * Math.PI)
    }
  }
  // mellow it: two passes of a gentle low-pass (~1.7 kHz) take the fizz off the pulse edges
  const k = 1 - Math.exp((-2 * Math.PI * 1700) / rate)
  for (let pass = 0; pass < 2; pass += 1) {
    let y = 0
    for (let i = 0; i < n; i += 1) { y += (out[i] - y) * k; out[i] = y }
  }
  // level it, then clip softly (the trumpet throat saturating), not into a square wave
  let raw = 0
  for (let i = 0; i < n; i += 1) raw = Math.max(raw, Math.abs(out[i]))
  let peak = 0
  const norm = Math.tanh(v.drive)
  for (let i = 0; i < n; i += 1) {
    out[i] = Math.tanh((out[i] / (raw || 1)) * v.drive) / norm
    peak = Math.max(peak, Math.abs(out[i]))
  }
  const buffer = ctx.createBuffer(1, n, rate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < n; i += 1) data[i] = (out[i] / (peak || 1)) * 0.9
  // a steady stretch to loop while the player holds the horn, cut at rising zero crossings
  const zero = (from) => {
    for (let i = from; i < n - 1; i += 1) if (data[i] <= 0 && data[i + 1] > 0) return i
    return from
  }
  buffer.loopFrom = zero(Math.floor(rate * 0.35)) / rate
  buffer.loopTo = zero(Math.floor(rate * 1.45)) / rate
  return buffer
}

export class DriveAudio {
  constructor() {
    this.ctx = null
    this.muted = true
    this.engine = null
  }

  ensure() {
    if (this.ctx) return this.ctx
    const AudioContext = window.AudioContext || window.webkitAudioContext
    if (!AudioContext) return null
    const ctx = new AudioContext()
    this.ctx = ctx
    this.master = ctx.createGain()
    this.master.gain.value = 0
    this.master.connect(ctx.destination)
    // gentle limiter so a jam full of horns doesn't clip
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -14
    limiter.ratio.value = 6
    limiter.connect(this.master)
    // two levels under the limiter, so the music can take over:
    //  - fxBus: what happens (horns, crashes, the indicator, doors, footsteps): turned down
    //    under the music, but always heard
    //  - ambBus: the steady noise (your engine and tyres, the city's hiss): cut off with music
    this.fxBus = ctx.createGain()
    this.fxBus.connect(limiter)
    this.ambBus = ctx.createGain()
    this.ambBus.connect(limiter)
    this.bus = this.fxBus
    this.hornBus = this.fxBus
    // the street's echo: a short, dense stereo tail, as off building fronts on both sides
    const reverb = ctx.createConvolver()
    const len = Math.floor(ctx.sampleRate * 1.4)
    const ir = ctx.createBuffer(2, len, ctx.sampleRate)
    for (let ch = 0; ch < 2; ch += 1) {
      const d = ir.getChannelData(ch)
      for (let i = 0; i < len; i += 1) {
        const t = i / ctx.sampleRate
        // a few strong early reflections, then a diffuse decay
        const early = [0.017, 0.031, 0.047, 0.066, 0.089].some((e) => Math.abs(t - e - ch * 0.004) < 0.0008) ? 0.6 : 0
        d[i] = ((Math.random() * 2 - 1) * Math.exp(-t * 4.2) * 0.5 + early * Math.exp(-t * 6)) * (t < 0.008 ? t / 0.008 : 1)
      }
    }
    reverb.buffer = ir
    const wet = ctx.createGain()
    wet.gain.value = 0.55
    reverb.connect(wet)
    wet.connect(this.fxBus)
    this.reverb = reverb
    this.hornBuffers = {}

    // engine: a modern petrol four, heard from inside a well-sealed cabin. Mostly a soft, round
    // hum at the firing frequency (sines, no buzzy saws), a hint of the second order and a sub,
    // a faint intake whoosh with the throttle, plus tyre roar and wind that grow with speed.
    const engineGain = ctx.createGain()
    engineGain.gain.value = 0
    const tone = ctx.createBiquadFilter()
    tone.type = 'lowpass'
    tone.frequency.value = 520
    tone.Q.value = 0.5
    tone.connect(engineGain)
    engineGain.connect(this.engineBus = ctx.createGain())
    this.engineBus.connect(this.ambBus)
    const partials = [[1, 1], [2, 0.32], [0.5, 0.22], [3, 0.08], [4, 0.05]].map(([order, amp]) => {
      const osc = ctx.createOscillator()
      osc.type = 'sine'
      osc.frequency.value = 30 * order
      const g = ctx.createGain()
      g.gain.value = amp
      osc.connect(g)
      g.connect(tone)
      osc.start()
      return { osc, order }
    })
    // a slow, gentle unevenness in the hum, as a real engine has
    const flutter = ctx.createOscillator()
    flutter.frequency.value = 0.7
    const flutterDepth = ctx.createGain()
    flutterDepth.gain.value = 6
    flutter.connect(flutterDepth)
    partials.forEach(({ osc }) => flutterDepth.connect(osc.detune))
    flutter.start()
    const noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
    const nd = noiseBuffer.getChannelData(0)
    let brown = 0
    for (let i = 0; i < nd.length; i += 1) {
      brown = (brown + (Math.random() * 2 - 1) * 0.02) * 0.995
      nd[i] = brown * 3.5
    }
    this.noiseBus = ctx.createGain() // (tyre roar, wind, intake: the hiss of driving)
    this.noiseBus.connect(this.ambBus)
    const noiseLayer = (type, freq, q) => {
      const src = ctx.createBufferSource()
      src.buffer = noiseBuffer
      src.loop = true
      src.playbackRate.value = 0.9 + Math.random() * 0.2
      const f = ctx.createBiquadFilter()
      f.type = type
      f.frequency.value = freq
      f.Q.value = q
      const g = ctx.createGain()
      g.gain.value = 0
      src.connect(f)
      f.connect(g)
      g.connect(this.noiseBus)
      src.start()
      return { filter: f, gain: g }
    }
    this.engine = {
      gain: engineGain,
      filter: tone,
      partials,
      intake: noiseLayer('bandpass', 700, 0.8),
      tyres: noiseLayer('lowpass', 260, 0.7),
      wind: noiseLayer('bandpass', 1400, 0.4),
      rpm: 850,
    }

    // city hum: filtered noise, always there under everything
    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
    const data = noise.getChannelData(0)
    let last = 0
    for (let i = 0; i < data.length; i += 1) {
      last = last * 0.97 + (Math.random() * 2 - 1) * 0.03
      data[i] = last * 6
    }
    const hum = ctx.createBufferSource()
    hum.buffer = noise
    hum.loop = true
    const humFilter = ctx.createBiquadFilter()
    humFilter.type = 'bandpass'
    humFilter.frequency.value = 300
    humFilter.Q.value = 0.4
    const humGain = ctx.createGain()
    humGain.gain.value = 0.016 // (kept low: a steady hiss under everything tires the ear)
    this.humGain = humGain
    hum.connect(humFilter)
    humFilter.connect(humGain)
    humGain.connect(this.ambBus)
    hum.start()
    return ctx
  }

  setMuted(muted) {
    this.muted = muted
    if (!muted) {
      const ctx = this.ensure()
      if (!ctx) return
      if (ctx.state === 'suspended') ctx.resume().catch(() => {}) // (a resume still waiting for a click is rejected when the game closes the context)
      this.prerender()
      if (this.musicWanted) this.setMusic(true)
    }
    this.applyLevel()
  }

  applyLevel() {
    if (!this.ctx) return
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.ducked ? 0.16 : 0.9, this.ctx.currentTime, this.ducked ? 0.12 : 0.4)
    // with the music on: the steady noise (city hiss, tyres, wind) goes, your engine is a murmur,
    // and horns, crashes and the indicator stay clear but under the music
    const music = this.musicWanted && !this.muted
    const t = this.ctx.currentTime
    this.fxBus?.gain.setTargetAtTime(music ? 0.32 : 1, t, 0.5)
    this.noiseBus?.gain.setTargetAtTime(music ? 0 : 1, t, 0.6)
    this.humGain?.gain.setTargetAtTime(music ? 0 : 0.016, t, 0.6)
    this.engineBus?.gain.setTargetAtTime(music ? 0.3 : 1, t, 0.6)
    if (this.musicGain) {
      const level = this.muted || !this.musicWanted ? 0 : this.ducked ? 0.05 : 0.2
      this.musicGain.gain.setTargetAtTime(level, this.ctx.currentTime, level ? 1.2 : 0.5)
    }
  }

  // The background music while you drive: an original piano piece in the story score's style
  // (public/audio/drive-piano.mp3, written to loop). It sits under the engine and traffic on its
  // own gain straight to the speakers, fades out for the story (which has its own score) and
  // drops right down while someone talks to you.
  setMusic(on) {
    this.musicWanted = !!on
    if (on && !this.musicSource && this.ctx && !this.musicLoading) {
      this.musicLoading = true
      const ctx = this.ctx
      fetch('/audio/drive-piano.mp3')
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('music'))))
        .then((data) => (ctx.state === 'closed' ? Promise.reject(new Error('closed')) : ctx.decodeAudioData(data)))
        .then((buffer) => {
          if (this.ctx !== ctx || this.musicSource) return
          this.musicGain = ctx.createGain()
          this.musicGain.gain.value = 0
          this.musicGain.connect(ctx.destination)
          const src = ctx.createBufferSource()
          src.buffer = buffer
          src.loop = true
          src.connect(this.musicGain)
          src.start()
          this.musicSource = src
          this.applyLevel()
        })
        .catch(() => {})
        .finally(() => { if (this.ctx === ctx) this.musicLoading = false })
    }
    this.applyLevel()
  }

  // while someone is talking to you everything else (engine, traffic, horns) drops right down
  duck(on) {
    if (this.ducked === !!on) return
    this.ducked = !!on
    this.applyLevel()
  }

  // speedKmh: signed speed; throttle 0..1. Revs move smoothly (like a CVT / automatic): they
  // rise with throttle and speed and never scream; the cabin keeps it all hushed.
  updateEngine(speedKmh, throttle) {
    if (!this.ctx || this.muted || !this.engine) return
    const e = this.engine
    // twenty updates a second are plenty (each one schedules nine parameter ramps, and the ramps
    // smooth the steps); revs follow at the same pace whatever the frame rate
    const now = performance.now()
    const dt = e.lastSet ? (now - e.lastSet) / 1000 : 0.05
    if (dt < 0.05) return
    e.lastSet = now
    const t = this.ctx.currentTime
    const speed = Math.abs(speedKmh)
    const target = Math.min(3600, 850 + speed * 16 + throttle * (900 + speed * 6))
    e.rpm += (target - e.rpm) * (1 - Math.exp(-Math.min(dt, 0.3) * 5))
    const firing = (e.rpm / 60) * 2 // four cylinders: two firings per revolution
    e.partials.forEach(({ osc, order }) => osc.frequency.setTargetAtTime(firing * order, t, 0.06))
    e.filter.frequency.setTargetAtTime(380 + e.rpm * 0.12 + throttle * 160, t, 0.12)
    e.gain.gain.setTargetAtTime(0.028 + throttle * 0.03 + (e.rpm - 850) / 2750 * 0.018, t, 0.15)
    e.intake.filter.frequency.setTargetAtTime(500 + e.rpm * 0.25, t, 0.1)
    e.intake.gain.gain.setTargetAtTime(throttle * 0.012, t, 0.12)
    e.tyres.gain.gain.setTargetAtTime(Math.min(1, speed / 70) * 0.04, t, 0.3)
    e.tyres.filter.frequency.setTargetAtTime(180 + speed * 2.2, t, 0.3)
    e.wind.gain.gain.setTargetAtTime(Math.min(1, (speed / 90) ** 2) * 0.03, t, 0.4)
  }

  // Renders every horn take in the background, one every quarter second, so the first honk of
  // each kind doesn't stall a frame (each take is ~50 ms of work).
  prerender() {
    if (this.prerendering) return
    this.prerendering = true
    this.loadHornFiles()
    const jobs = []
    Object.keys(HORN_VOICES).forEach((kind) => { for (let k = 0; k < HORN_TAKES; k += 1) jobs.push([kind, k]) })
    const next = () => {
      if (!this.ctx || !jobs.length || this.hornSamples) return
      const [kind, k] = jobs.shift()
      if (!this.hornBuffers[kind]) this.hornBuffers[kind] = []
      if (!this.hornBuffers[kind][k]) this.hornBuffers[kind][k] = renderHorn(this.ctx, kind, k)
      window.setTimeout(next, 250)
    }
    window.setTimeout(next, 300)
  }

  // Fetches and decodes the recorded horns; each buffer gets loop points on rising zero
  // crossings inside its steady middle.
  loadHornFiles() {
    if (this.hornLoading || !this.ctx) return
    this.hornLoading = true
    const ctx = this.ctx
    const bank = {}
    const names = Object.keys(HORN_LOOPS)
    Promise.all(names.map((name) => fetch(`/audio/horns/${name}.mp3`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(name))))
      // the promise form, so a decode cut short by leaving the game (context closed) is caught below
      .then((data) => (ctx.state === 'closed' ? Promise.reject(new Error('closed')) : ctx.decodeAudioData(data)))
      .then((buffer) => {
        const d = buffer.getChannelData(0)
        const rate = buffer.sampleRate
        const zero = (from) => {
          for (let i = from; i < d.length - 1; i += 1) if (d[i] <= 0 && d[i + 1] > 0) return i
          return from
        }
        const [a, b] = HORN_LOOPS[name]
        buffer.loopFrom = zero(Math.floor(a * rate)) / rate
        buffer.loopTo = zero(Math.floor(b * rate)) / rate
        bank[name] = buffer
      })
      .catch(() => {})))
      .then(() => { if (Object.keys(bank).length) this.hornSamples = bank })
  }

  // A recorded horn for this kind of vehicle: { buffer, rate } (null until they've loaded).
  hornSample(kind) {
    if (!this.hornSamples) return null
    const list = (HORN_FILES[kind] || HORN_FILES.car).map((e) => (Array.isArray(e) ? e : [e, 1])).filter(([n]) => this.hornSamples[n])
    if (!list.length) return null
    const [name, rate] = list[Math.floor(Math.random() * list.length)]
    return { buffer: this.hornSamples[name], rate }
  }

  // One of the pre-rendered takes of a horn kind (rendered the first time it's needed).
  hornBuffer(kind) {
    const name = HORN_VOICES[kind] ? kind : 'car'
    if (!this.hornBuffers[name]) this.hornBuffers[name] = []
    const takes = this.hornBuffers[name]
    const k = Math.floor(Math.random() * HORN_TAKES)
    if (!takes[k]) takes[k] = renderHorn(this.ctx, name, k)
    return takes[k]
  }

  // A buffer source for a horn into `out`, with the air's damping of distant sound.
  hornSource(kind, out, distance) {
    const ctx = this.ctx
    const src = ctx.createBufferSource()
    const sample = this.hornSample(kind)
    src.buffer = sample ? sample.buffer : this.hornBuffer(kind)
    src.playbackRate.value = (sample ? sample.rate : 1) * (kind === 'player' ? 1 : 0.97 + Math.random() * 0.06)
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 9000 / (1 + distance / 50)
    src.connect(lp)
    lp.connect(out)
    return src
  }

  // Sends `out` to the listener: panned, with more of the street's echo the further away it is.
  route(out, pan, distance) {
    const ctx = this.ctx
    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null
    const dry = panner || ctx.createGain()
    if (panner) panner.pan.value = pan
    out.connect(dry)
    dry.connect(this.hornBus || this.bus)
    const send = ctx.createGain()
    send.gain.value = 0.25 + Math.min(0.75, distance / 60)
    out.connect(send)
    send.connect(this.reverb)
  }

  // A horn at (dx, dz) relative to the listener; heading is the listener's heading.
  horn(kind, dx, dz, heading, beeps = 1, length = 0.3) {
    if (!this.ctx || this.muted) return
    const ctx = this.ctx
    const voice = HORN_VOICES[kind] || HORN_VOICES.car
    const distance = Math.hypot(dx, dz)
    // falls away steeply: a horn a street away is faint, not a honk in your ear
    const level = voice.gain / (1 + (distance / 12) ** 1.6)
    if (level < 0.006) return
    // pan from the listener's point of view (right of heading = positive)
    const rx = Math.cos(heading)
    const rz = Math.sin(heading)
    const pan = distance > 0.5 ? Math.max(-1, Math.min(1, (dx * rx + dz * rz) / distance)) * 0.85 : 0
    const out = ctx.createGain()
    out.gain.value = 0
    this.route(out, pan, distance)
    let t0 = ctx.currentTime + 0.01 + distance / 340 // sound takes time to arrive
    for (let i = 0; i < beeps; i += 1) {
      // drivers never honk evenly: each press a little different
      const src = this.hornSource(kind, out, distance)
      const most = (src.buffer.loopTo || HORN_SECONDS - 0.1) / src.playbackRate.value
      const len = Math.min(most, length * (0.75 + Math.random() * 0.5) * (voice.bulb ? 2.2 : 1))
      // every press starts from the beginning: the diaphragm (or air) gets going each time
      src.start(t0, 0, len + 0.05)
      out.gain.setValueAtTime(0, t0)
      out.gain.linearRampToValueAtTime(level, t0 + voice.attack)
      out.gain.setValueAtTime(level, t0 + Math.max(voice.attack, len - 0.025))
      out.gain.linearRampToValueAtTime(0, t0 + len + 0.03)
      t0 += len + 0.07 + Math.random() * 0.08
    }
  }

  // The player's own horn sounds for as long as it is held (the steady part loops).
  playerHorn(on) {
    if (!this.ctx || this.muted) {
      if (!on && this.held) this.held = null
      return
    }
    const ctx = this.ctx
    const t = ctx.currentTime
    if (on && !this.held) {
      const voice = HORN_VOICES.player
      const out = ctx.createGain()
      out.gain.value = 0
      out.gain.setValueAtTime(0, t)
      out.gain.linearRampToValueAtTime(voice.gain, t + voice.attack)
      this.route(out, 0, 0)
      const src = this.hornSource('player', out, 0)
      src.playbackRate.value = 1
      src.loop = true
      src.loopStart = src.buffer.loopFrom
      src.loopEnd = src.buffer.loopTo
      src.start(t)
      this.held = { out, src }
    } else if (!on && this.held) {
      const { out, src } = this.held
      out.gain.cancelScheduledValues(t)
      out.gain.setValueAtTime(out.gain.value, t)
      out.gain.linearRampToValueAtTime(0, t + 0.035)
      src.playbackRate.setTargetAtTime(0.95, t, 0.02) // the diaphragm sags as the current goes
      src.stop(t + 0.1)
      this.held = null
    }
  }

  // A bright two-note coin chime when Ellars come in.
  chime() {
    if (this.muted) return
    const ctx = this.ensure()
    if (!ctx || !this.bus) return
    const t = ctx.currentTime
    ;[[1318.5, 0], [1975.5, 0.09]].forEach(([freq, delay]) => {
      const osc = ctx.createOscillator()
      osc.type = 'triangle'
      osc.frequency.setValueAtTime(freq, t + delay)
      const g = ctx.createGain()
      g.gain.setValueAtTime(0, t + delay)
      g.gain.linearRampToValueAtTime(this.musicWanted ? 0.035 : 0.07, t + delay + 0.01)
      g.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.45)
      osc.connect(g)
      g.connect(this.bus)
      osc.start(t + delay)
      osc.stop(t + delay + 0.5)
    })
  }

  // The indicator relay: a crisp "tick" as the lamp comes on, a softer "tock" as it goes off.
  tick(on = true) {
    if (this.muted) return
    const ctx = this.ensure()
    if (!ctx || !this.bus) return
    const t = ctx.currentTime
    const osc = ctx.createOscillator()
    osc.type = 'square'
    osc.frequency.setValueAtTime(on ? 2100 : 1500, t)
    const band = ctx.createBiquadFilter()
    band.type = 'bandpass'
    band.frequency.value = on ? 2400 : 1700
    band.Q.value = 3
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, t)
    g.gain.linearRampToValueAtTime(on ? 0.16 : 0.1, t + 0.002)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.03)
    osc.connect(band)
    band.connect(g)
    g.connect(this.bus)
    osc.start(t)
    osc.stop(t + 0.04)
  }

  // shared noise: plain, and "grit" (sparse crackles, for gravel, leaves, crunchy food)
  noiseBuffers(ctx) {
    if (this.stepNoise) return
    const sr = ctx.sampleRate
    const n = Math.floor(sr * 0.4)
    this.stepNoise = ctx.createBuffer(1, n, sr)
    const d = this.stepNoise.getChannelData(0)
    for (let i = 0; i < n; i += 1) d[i] = Math.random() * 2 - 1
    this.stepGrit = ctx.createBuffer(1, n, sr)
    const g = this.stepGrit.getChannelData(0)
    for (let i = 0; i < n; i += 1) g[i] = Math.random() < 0.012 ? (Math.random() * 2 - 1) * (0.5 + Math.random()) : (Math.random() * 2 - 1) * 0.06
  }

  // One footstep: soft, and it sounds like what you walk on - a heel then the ball of the foot,
  // each a short burst of shaped noise (no tonal thump, which is what slapped). surface:
  // asphalt | paving | gravel | dirt | grass | sand | leaves | tile | wood.
  footstep(run = false, foot = 0, surface = 'asphalt') {
    if (this.muted) return
    const ctx = this.ensure()
    if (!ctx || !this.bus) return
    this.noiseBuffers(ctx)
    //            [filter, freq, Q, length s, level, grit, toe level]
    const S = {
      asphalt: ['bandpass', 700, 0.7, 0.07, 0.11, 0, 0.5],
      paving: ['bandpass', 1500, 0.9, 0.06, 0.1, 0, 0.6],
      gravel: ['bandpass', 2600, 0.6, 0.14, 0.16, 1, 0.8],
      dirt: ['lowpass', 1300, 0.7, 0.1, 0.11, 0.5, 0.6],
      grass: ['highpass', 2400, 0.5, 0.15, 0.05, 0.3, 0.7],
      sand: ['lowpass', 520, 0.6, 0.15, 0.13, 0, 0.6],
      leaves: ['bandpass', 3800, 0.5, 0.2, 0.09, 1, 0.9],
      tile: ['bandpass', 2600, 1.6, 0.035, 0.07, 0, 0.45],
      wood: ['bandpass', 380, 2.2, 0.08, 0.13, 0, 0.5],
    }[surface] || ['bandpass', 700, 0.7, 0.07, 0.11, 0, 0.5]
    const [type, freq, q, len, level, grit, toe] = S
    const t = ctx.currentTime + 0.005
    const loud = level * (run ? 1.45 : 1) * (0.85 + Math.random() * 0.3)
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null
    const out = pan || ctx.createGain()
    if (pan) pan.pan.value = foot ? 0.1 : -0.1
    out.connect(this.bus)
    const part = (at, gain, length) => {
      const src = ctx.createBufferSource()
      src.buffer = grit && Math.random() < grit ? this.stepGrit : this.stepNoise
      src.playbackRate.value = 0.85 + Math.random() * 0.3
      const f = ctx.createBiquadFilter()
      f.type = type
      f.frequency.value = freq * (0.9 + Math.random() * 0.2) * (foot ? 0.96 : 1.04)
      f.Q.value = q
      const g = ctx.createGain()
      g.gain.setValueAtTime(0, at)
      g.gain.linearRampToValueAtTime(gain, at + Math.min(0.012, length * 0.25)) // a soft onset, never a slap
      g.gain.exponentialRampToValueAtTime(0.0008, at + length)
      src.connect(f).connect(g).connect(out)
      src.start(at, Math.random() * 0.2, length + 0.02)
    }
    // a little body under it (low, muffled), then heel, then toe
    const body = ctx.createBufferSource()
    body.buffer = this.stepNoise
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = surface === 'wood' ? 260 : 180
    const bg = ctx.createGain()
    bg.gain.setValueAtTime(0, t)
    bg.gain.linearRampToValueAtTime(loud * (surface === 'grass' || surface === 'sand' ? 0.5 : 0.9), t + 0.01)
    bg.gain.exponentialRampToValueAtTime(0.0008, t + 0.07)
    body.connect(lp).connect(bg).connect(out)
    body.start(t, Math.random() * 0.2, 0.09)
    part(t, loud, len)
    part(t + (run ? 0.045 : 0.07) + Math.random() * 0.015, loud * toe, len * 0.8)
  }

  // Eating and drinking, close to your ears: kind 'bite' | 'chew' | 'sip' | 'gulp'.
  mouth(kind = 'bite', crunchy = 0.5) {
    if (this.muted) return
    const ctx = this.ensure()
    if (!ctx || !this.bus) return
    this.noiseBuffers(ctx)
    const t = ctx.currentTime + 0.005
    const burst = (at, type, freq, q, len, level, buf = this.stepNoise, rate = 1) => {
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.playbackRate.value = rate
      const f = ctx.createBiquadFilter()
      f.type = type
      f.frequency.value = freq
      f.Q.value = q
      const g = ctx.createGain()
      g.gain.setValueAtTime(0, at)
      g.gain.linearRampToValueAtTime(level, at + Math.min(0.01, len * 0.3))
      g.gain.exponentialRampToValueAtTime(0.0008, at + len)
      src.connect(f).connect(g).connect(this.bus)
      src.start(at, Math.random() * 0.2, len + 0.02)
      return f
    }
    if (kind === 'bite') {
      burst(t, 'bandpass', 2200 + crunchy * 1800, 0.8, 0.07 + crunchy * 0.05, 0.12 + crunchy * 0.1, crunchy > 0.4 ? this.stepGrit : this.stepNoise)
      burst(t, 'lowpass', 400, 0.7, 0.06, 0.08)
    } else if (kind === 'chew') {
      for (let i = 0; i < 3; i += 1) burst(t + i * 0.16 + Math.random() * 0.03, 'bandpass', 900 + crunchy * 900, 0.9, 0.07, 0.05 + crunchy * 0.04, crunchy > 0.5 ? this.stepGrit : this.stepNoise)
    } else if (kind === 'sip') {
      const f = burst(t, 'bandpass', 1400, 3, 0.38, 0.06)
      f.frequency.setValueAtTime(900, t)
      f.frequency.linearRampToValueAtTime(2100, t + 0.3) // a little slurp
    } else if (kind === 'gulp') {
      const o = ctx.createOscillator()
      o.frequency.setValueAtTime(180, t)
      o.frequency.exponentialRampToValueAtTime(90, t + 0.1)
      const g = ctx.createGain()
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(0.05, t + 0.015)
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.13)
      o.connect(g).connect(this.bus)
      o.start(t)
      o.stop(t + 0.15)
      burst(t, 'lowpass', 300, 0.7, 0.1, 0.05)
    }
  }

  // A car blowing up: a deep boom that rolls off through the reverb, and the roar of the fire.
  // A door: a rolling shutter rattles up or down (a burst of metallic clatter); a wooden door
  // creaks as it swings and lands with a soft knock when it shuts.
  door(kind, opening) {
    if (this.muted) return
    const ctx = this.ensure()
    if (!ctx || !this.bus) return
    this.noiseBuffers(ctx)
    const t = ctx.currentTime
    if (kind === 'shop' || kind === 'garage') {
      const len = kind === 'garage' ? 1.9 : 1.3
      const src = ctx.createBufferSource()
      src.buffer = this.stepGrit
      src.loop = true
      src.playbackRate.value = 0.7
      const f = ctx.createBiquadFilter()
      f.type = 'bandpass'
      f.frequency.value = opening ? 1500 : 1200
      f.Q.value = 1.2
      const g = ctx.createGain()
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(0.5, t + 0.08)
      // the slats clattering past the guides, in quick waves
      for (let k = 0.1; k < len; k += 0.07) g.gain.setValueAtTime(0.28 + 0.25 * Math.random(), t + k)
      g.gain.linearRampToValueAtTime(0, t + len + 0.05)
      src.connect(f).connect(g).connect(this.bus)
      src.start(t)
      src.stop(t + len + 0.1)
      if (!opening) this.crash(0.12) // down onto the step
      return
    }
    // the creak: a rough low tone gliding as the hinge turns
    const o = ctx.createOscillator()
    o.type = 'sawtooth'
    o.frequency.setValueAtTime(opening ? 210 : 260, t)
    o.frequency.linearRampToValueAtTime(opening ? 290 : 190, t + 0.45)
    const lp = ctx.createBiquadFilter()
    lp.type = 'bandpass'
    lp.frequency.value = 900
    lp.Q.value = 6
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, t)
    g.gain.linearRampToValueAtTime(0.05, t + 0.05)
    g.gain.linearRampToValueAtTime(0.0001, t + 0.5)
    o.connect(lp).connect(g).connect(this.bus)
    o.start(t)
    o.stop(t + 0.55)
    if (!opening) {
      const knock = ctx.createOscillator()
      knock.type = 'sine'
      knock.frequency.setValueAtTime(120, t + 0.6)
      knock.frequency.exponentialRampToValueAtTime(60, t + 0.75)
      const kg = ctx.createGain()
      kg.gain.setValueAtTime(0, t + 0.6)
      kg.gain.linearRampToValueAtTime(0.35, t + 0.61)
      kg.gain.exponentialRampToValueAtTime(0.0001, t + 0.8)
      knock.connect(kg).connect(this.bus)
      knock.start(t + 0.6)
      knock.stop(t + 0.85)
    }
  }

  explosion() {
    if (this.muted) return
    const ctx = this.ensure()
    if (!ctx || !this.bus) return
    const t = ctx.currentTime + 0.005
    const out = ctx.createGain()
    out.gain.value = 1
    out.connect(this.bus)
    const verb = ctx.createGain()
    verb.gain.value = 0.8
    out.connect(verb)
    verb.connect(this.reverb)
    const boom = ctx.createOscillator()
    boom.frequency.setValueAtTime(70, t)
    boom.frequency.exponentialRampToValueAtTime(22, t + 1.1)
    const bg = ctx.createGain()
    bg.gain.setValueAtTime(0, t)
    bg.gain.linearRampToValueAtTime(1, t + 0.01)
    bg.gain.exponentialRampToValueAtTime(0.001, t + 1.4)
    boom.connect(bg).connect(out)
    boom.start(t)
    boom.stop(t + 1.5)
    const n = Math.floor(ctx.sampleRate * 2.5)
    const buf = ctx.createBuffer(1, n, ctx.sampleRate)
    const d = buf.getChannelData(0)
    for (let i = 0; i < n; i += 1) d[i] = Math.random() * 2 - 1
    const roar = ctx.createBufferSource()
    roar.buffer = buf
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.setValueAtTime(2400, t)
    lp.frequency.exponentialRampToValueAtTime(180, t + 2.4)
    const rg = ctx.createGain()
    rg.gain.setValueAtTime(0, t)
    rg.gain.linearRampToValueAtTime(0.9, t + 0.015)
    rg.gain.exponentialRampToValueAtTime(0.001, t + 2.5)
    roar.connect(lp).connect(rg).connect(out)
    roar.start(t)
  }

  // A crash: the thump of the body, the crunch of metal and plastic and, on a big hit, glass.
  // intensity 0..1.
  crash(intensity = 0.5) {
    if (this.muted) return
    const ctx = this.ensure()
    if (!ctx || !this.bus) return
    const k = Math.max(0.15, Math.min(1, intensity))
    const t = ctx.currentTime + 0.005
    if (!this.crashNoise) {
      const n = Math.floor(ctx.sampleRate * 1.2)
      this.crashNoise = ctx.createBuffer(1, n, ctx.sampleRate)
      const d = this.crashNoise.getChannelData(0)
      // crackly noise: bursts of different sizes, like panels folding
      let burst = 1
      for (let i = 0; i < n; i += 1) {
        if (i % 400 === 0) burst = 0.3 + Math.random() * 0.7
        d[i] = (Math.random() * 2 - 1) * burst
      }
    }
    const out = ctx.createGain()
    out.gain.value = 0.9
    out.connect(this.bus)
    const verb = ctx.createGain()
    verb.gain.value = 0.35
    out.connect(verb)
    verb.connect(this.reverb)
    // the body: a deep thud
    const thud = ctx.createOscillator()
    thud.frequency.setValueAtTime(85, t)
    thud.frequency.exponentialRampToValueAtTime(32, t + 0.28)
    const tg = ctx.createGain()
    tg.gain.setValueAtTime(0, t)
    tg.gain.linearRampToValueAtTime(0.9 * k, t + 0.008)
    tg.gain.exponentialRampToValueAtTime(0.001, t + 0.4)
    thud.connect(tg).connect(out)
    thud.start(t)
    thud.stop(t + 0.45)
    // metal: a low crunch and a scrape that rings a little
    const crunch = ctx.createBufferSource()
    crunch.buffer = this.crashNoise
    crunch.playbackRate.value = 0.55 + Math.random() * 0.2
    const lp = ctx.createBiquadFilter()
    lp.type = 'bandpass'
    lp.frequency.value = 700 + Math.random() * 300
    lp.Q.value = 0.9
    const cg = ctx.createGain()
    const ring = 0.25 + k * 0.45
    cg.gain.setValueAtTime(0, t)
    cg.gain.linearRampToValueAtTime(0.75 * k, t + 0.01)
    cg.gain.exponentialRampToValueAtTime(0.001, t + ring)
    crunch.connect(lp).connect(cg).connect(out)
    crunch.start(t, Math.random() * 0.3, ring + 0.05)
    const clang = ctx.createOscillator()
    clang.type = 'triangle'
    clang.frequency.value = 180 + Math.random() * 90
    const clg = ctx.createGain()
    clg.gain.setValueAtTime(0.12 * k, t)
    clg.gain.exponentialRampToValueAtTime(0.001, t + 0.5)
    clang.connect(clg).connect(out)
    clang.start(t)
    clang.stop(t + 0.55)
    // glass: little bright pieces falling, only on a hard hit
    if (k > 0.55) {
      for (let i = 0; i < 7; i += 1) {
        const at = t + 0.04 + Math.random() * 0.45
        const g = ctx.createBufferSource()
        g.buffer = this.crashNoise
        g.playbackRate.value = 1.6 + Math.random()
        const hp = ctx.createBiquadFilter()
        hp.type = 'bandpass'
        hp.frequency.value = 3500 + Math.random() * 3000
        hp.Q.value = 12
        const gg = ctx.createGain()
        gg.gain.setValueAtTime(0, at)
        gg.gain.linearRampToValueAtTime(0.5 * k, at + 0.002)
        gg.gain.exponentialRampToValueAtTime(0.001, at + 0.08 + Math.random() * 0.1)
        g.connect(hp).connect(gg).connect(out)
        g.start(at, Math.random(), 0.2)
      }
    }
  }

  // Someone knocked down screams: a voice (a woman's or a man's) on an open "aaah", the pitch
  // jumping up in shock and breaking as it falls. Synthesised: a buzzing glottal source through
  // the vowel's formants, with breath, vibrato and a strained edge.
  // Someone hit by a car crying out: a human voice, not a siren. A soft glottal pulse (harmonics
  // falling off like a real voice, not a buzzy saw) at a speaking-to-shouting pitch - about 190 Hz
  // for a man, 350 Hz for a woman - that scoops up into the cry, wavers with the jitter of a
  // strained throat, and falls away at the end, often with a second, shorter gasp. It is shaped
  // by the broad formants of an open "aah" and carries some breath, louder as it trails off.
  scream(female, dx, dz, heading) {
    if (this.muted) return
    const ctx = this.ensure()
    if (!ctx || !this.bus) return
    const distance = Math.hypot(dx, dz)
    const rx = Math.cos(heading)
    const rz = Math.sin(heading)
    const pan = distance > 0.5 ? Math.max(-1, Math.min(1, (dx * rx + dz * rz) / distance)) * 0.7 : 0
    const level = 0.6 / (1 + distance / 10)
    const t0 = ctx.currentTime + 0.02 + distance / 340
    const out = ctx.createGain()
    out.gain.value = level
    this.route(out, pan, distance)
    // the glottal pulse: harmonic n at about 1/n^1.9, a little uneven (a real throat)
    if (!this.glottal) {
      const N = 40
      const real = new Float32Array(N)
      const imag = new Float32Array(N)
      for (let n = 1; n < N; n += 1) imag[n] = (1 / n ** 1.9) * (n % 3 === 0 ? 0.8 : 1)
      this.glottal = ctx.createPeriodicWave(real, imag)
    }
    if (!this.breath) {
      const n = Math.floor(ctx.sampleRate * 0.5)
      this.breath = ctx.createBuffer(1, n, ctx.sampleRate)
      const d = this.breath.getChannelData(0)
      for (let i = 0; i < n; i += 1) d[i] = Math.random() * 2 - 1
    }
    const base = (female ? 340 : 185) * (0.9 + Math.random() * 0.2)
    // one or two cries: "AAAH!" and sometimes a shorter "ah" after a catch of breath
    const cries = [{ at: 0, dur: 0.75 + Math.random() * 0.45, peak: 1.18, loud: 1 }]
    if (Math.random() < 0.6) cries.push({ at: cries[0].dur + 0.12 + Math.random() * 0.1, dur: 0.35 + Math.random() * 0.25, peak: 1.05, loud: 0.7 })
    // the mouth: an open "aah" (a smaller throat for a woman: formants a little higher), broad
    // enough to sound like a voice rather than a whistle
    const formants = female
      ? [[880, 6, 1], [1280, 7, 0.55], [2850, 9, 0.25], [3800, 10, 0.08]]
      : [[720, 6, 1], [1150, 7, 0.55], [2500, 9, 0.22], [3400, 10, 0.07]]
    const mouth = ctx.createGain()
    mouth.gain.value = 1
    const tone = ctx.createBiquadFilter()
    tone.type = 'lowpass'
    tone.frequency.value = female ? 4200 : 3600
    formants.forEach(([f, q, g]) => {
      const bp = ctx.createBiquadFilter()
      bp.type = 'bandpass'
      bp.frequency.value = f
      bp.Q.value = q
      const fg = ctx.createGain()
      fg.gain.value = g * 2.4
      mouth.connect(bp)
      bp.connect(fg).connect(tone)
    })
    // a little of the raw voice straight through, for body
    const body = ctx.createGain()
    body.gain.value = 0.12
    mouth.connect(body).connect(tone)
    tone.connect(out)
    let end = t0
    cries.forEach((c) => {
      const t = t0 + c.at
      const dur = c.dur
      end = t + dur
      const voice = ctx.createGain()
      voice.gain.setValueAtTime(0.0001, t)
      voice.gain.exponentialRampToValueAtTime(0.5 * c.loud, t + 0.05)
      voice.gain.setValueAtTime(0.5 * c.loud, t + dur * 0.6)
      voice.gain.exponentialRampToValueAtTime(0.0001, t + dur)
      voice.connect(mouth)
      const osc = ctx.createOscillator()
      osc.setPeriodicWave(this.glottal)
      // scoop up into the cry, hold (sagging), then fall away
      osc.frequency.setValueAtTime(base * 0.72, t)
      osc.frequency.exponentialRampToValueAtTime(base * c.peak, t + 0.11)
      osc.frequency.exponentialRampToValueAtTime(base * (c.peak - 0.12), t + dur * 0.6)
      osc.frequency.exponentialRampToValueAtTime(base * 0.6, t + dur)
      // jitter and a strained waver: slow random noise and a 5-6 Hz tremble on the pitch
      const jitter = ctx.createBufferSource()
      jitter.buffer = this.breath
      jitter.loop = true
      jitter.playbackRate.value = 0.05
      const slow = ctx.createBiquadFilter()
      slow.type = 'lowpass'
      slow.frequency.value = 22
      const jg = ctx.createGain()
      jg.gain.value = base * 0.09
      jitter.connect(slow).connect(jg).connect(osc.frequency)
      const lfo = ctx.createOscillator()
      lfo.frequency.value = 5 + Math.random() * 1.5
      const lg = ctx.createGain()
      lg.gain.value = base * 0.018
      lfo.connect(lg).connect(osc.frequency)
      osc.connect(voice)
      // breath: rises as the voice trails off (and makes the catch between the cries)
      const air = ctx.createBufferSource()
      air.buffer = this.breath
      air.loop = true
      air.loopStart = Math.random() * 0.3
      const hp = ctx.createBiquadFilter()
      hp.type = 'highpass'
      hp.frequency.value = 900
      const ag = ctx.createGain()
      ag.gain.setValueAtTime(0.0001, t)
      ag.gain.exponentialRampToValueAtTime(0.05 * c.loud, t + 0.06)
      ag.gain.exponentialRampToValueAtTime(0.11 * c.loud, t + dur * 0.85)
      ag.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.12)
      air.connect(hp).connect(ag).connect(mouth)
      ;[osc, lfo, jitter, air].forEach((node) => { node.start(t); node.stop(t + dur + 0.15) })
    })
    out.gain.setValueAtTime(level, end)
    out.gain.linearRampToValueAtTime(0, end + 0.2)
  }

  // Closes the audio context and forgets every node made on it (engine, buses, loops), so a later
  // ensure() builds everything again on a fresh context. Keeping any of them would play into the
  // closed context (React's development double mount closes and then reuses this object).
  close() {
    // (it may already be closed: Chrome throws on closing twice)
    if (this.ctx && this.ctx.state !== 'closed') {
      try { this.ctx.close().catch(() => {}) } catch { /* already closing */ }
    }
    const muted = this.muted
    const musicWanted = this.musicWanted
    Object.keys(this).forEach((key) => { delete this[key] })
    this.ctx = null
    this.muted = muted
    this.musicWanted = musicWanted
    this.engine = null
  }
}
