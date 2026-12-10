// Talking in the driving game: the vehnicate guide who meets you at the edge of the map, and the
// few townspeople you can stop and chat with when you're out of the car.
//
// Voice: if a recorded line exists in /public/audio (see GUIDE_AUDIO) it is played - a real
// person's recording is the only way to sound exactly human. Otherwise the browser's speech
// engine is used, picking its most natural neural voice (Edge/Windows "Natural" voices, then
// Google's), and the line is spoken phrase by phrase with small pauses and pitch changes, the way
// people talk, instead of one flat sentence. Subtitles follow the phrase being spoken and the
// speaker's mouth moves with each word.

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))

export const GUIDE_LINES = [
  { text: "vehnicate still hasn't seen those regions.", point: true, pause: 300, pitch: 1.02 },
  { text: 'Download the vehnicate app', pause: 120, pitch: 1.04 },
  { text: 'and drive through those roads', point: true, pause: 80 },
  { text: 'to put them on the map.', pause: 0, pitch: 1.08 },
]
// The guide's own recorded voice (cleaned of noise). When it plays, his mouth follows the
// loudness of the recording itself, his hands move on the stressed syllables, and the captions
// change at the pauses. Speech synthesis (GUIDE_LINES) is only the fallback if it can't play.
const GUIDE_AUDIO = '/audio/vehnicate-guide.mp3'
// [start s, end s, caption, [from, to] s: pointing at the closed road] - transcribed (Whisper)
// and timed from the recording itself
export const GUIDE_RECORDED = [
  [0.0, 2.62, "vehnicate still hasn't seen those regions.", [1.15, 2.75]],
  [2.72, 7.1, 'Download the vehnicate app and drive through those roads to put them on the map.', [4.2, 5.5]],
]
// how open the mouth is, 25 times a second (0-z), measured from the recording's speech band
const GUIDE_FPS = 25
const GUIDE_MOUTH = '00byxxwowtzzr0qkmpntzvvtuujttqgkezxvxpwzwmfd7yxlszspmmmm00a89ceb0000qzuutwxwhpvuxxws0uxzvmwuuta0nyttyvsslpyxwyvh00przzzdzzrajozyxxs9koqo0jjd000un0izv00vtrwytqswnrtrm0068100000000'
const mouthAt = (t) => {
  const i = Math.max(0, Math.floor(t * GUIDE_FPS))
  const c = GUIDE_MOUTH[i]
  return c ? parseInt(c, 36) / 35 : 0
}

// People you can talk to when on foot (a few of the pedestrians get one of these).
export const PERSONAS = [
  {
    name: 'Murugan', role: 'tea master', female: false,
    lines: ['Vanakkam! Tea venuma? Ten rupees only, best in the area.', 'Signal-la full traffic today. Go slowly, okay?'],
  },
  {
    name: 'Selvam', role: 'auto driver', female: false,
    lines: ['Where to, sir? Meter? Ha, meter is under repair.', 'Careful, there is a big pothole near the bus stop.'],
  },
  {
    name: 'Divya', role: 'college student', female: true,
    lines: ['Hi! I keep vehnicate running every day on my way to college.', 'Every pothole I go over ends up on the map. Pretty cool, no?'],
  },
  {
    name: 'Lakshmi', role: 'neighbour', female: true,
    lines: ['Aiyo, these speed breakers are breaking my back!', 'Drive slowly da, children cross here.'],
  },
  {
    name: 'Kumar', role: 'traffic constable', female: false,
    lines: ['Keep left and follow the signal, please.', 'If you see a bad road, drive it with vehnicate. Then they will fix it.'],
  },
]

/* ------------------------------------------------------------------ recorded lines */

// Real voices for the townspeople: drop a recording of a sentence into src/game/voice/, named
// after the sentence (voiceSlug - see voice/DIALOGUES.md for every line and its file name), and
// it is played instead of the speech engine. "<name>.f.mp3" / "<name>.m.mp3" are used for a
// woman / a man speaking it (the people who stop you on the road can be either), "<name>.mp3"
// for anyone. They are bundled with the site at build time, so a deploy carries them.
const VOICE_FILES = import.meta.glob('../voice/*.{mp3,m4a,ogg,wav,webm}', { eager: true, query: '?url', import: 'default' })
const VOICE_URLS = new Map(Object.entries(VOICE_FILES).map(([path, url]) => [path.split('/').pop().replace(/\.[a-z0-9]+$/i, '').toLowerCase(), url]))

// "Anna, excuse me." -> "anna-excuse-me"
export function voiceSlug(text) {
  return text.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '')
}
function voiceClip(text, female) {
  if (!VOICE_URLS.size) return null
  const slug = voiceSlug(text)
  return VOICE_URLS.get(`${slug}.${female ? 'f' : 'm'}`) || VOICE_URLS.get(slug) || null
}

/* ------------------------------------------------------------------ voices */

let voices = []
const loadVoices = () => {
  if (typeof window === 'undefined' || !window.speechSynthesis) return
  voices = window.speechSynthesis.getVoices()
}
if (typeof window !== 'undefined' && window.speechSynthesis) {
  loadVoices()
  window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices)
}

const FEMALE_NAMES = /neerja|swara|heera|kalpana|zira|aria|jenny|sonia|libby|natasha|female|woman|samantha|karen|moira|tessa|veena|google uk english female|google us english/i
const MALE_NAMES = /prabhat|madhur|ravi|hemant|guy|davis|ryan|william|thomas|male|man\b|daniel|rishi|google uk english male/i

// The most human-sounding voice the browser has, for a man or a woman.
function bestVoice(female) {
  if (!voices.length) loadVoices()
  const english = voices.filter((v) => /^en/i.test(v.lang))
  const score = (v) => {
    let s = 0
    if (/natural/i.test(v.name)) s += 60 // neural voices: by far the least robotic
    if (/online/i.test(v.name)) s += 15
    if (/google/i.test(v.name)) s += 25
    if (/en[-_]IN/i.test(v.lang)) s += 20 // an Indian English accent fits the city
    if (/en[-_](GB|AU)/i.test(v.lang)) s += 4
    if (female ? FEMALE_NAMES.test(v.name) : MALE_NAMES.test(v.name)) s += 30
    if (female ? MALE_NAMES.test(v.name) : FEMALE_NAMES.test(v.name)) s -= 40
    if (/desktop|espeak|robot/i.test(v.name)) s -= 30
    return s
  }
  return english.sort((a, b) => score(b) - score(a))[0] || voices[0] || null
}

let recorded = null // null = unknown, false = no file, Audio = the recording
async function guideRecording() {
  if (recorded !== null) return recorded
  try {
    const res = await fetch(GUIDE_AUDIO, { method: 'HEAD' })
    const type = res.headers.get('content-type') || ''
    recorded = res.ok && /audio/.test(type) ? new Audio(GUIDE_AUDIO) : false
  } catch {
    recorded = false
  }
  return recorded
}

/* ------------------------------------------------------------------ a conversation */

// Plays a list of phrases. onPhrase(i) when each starts, onWord() on every word (for the mouth),
// resolves when done or cancelled. muted: subtitles only, timed as if spoken.
export function speak(phrases, { female = false, pitch = 1, rate = 1, muted = false, recording = null, onPhrase, onWord } = {}) {
  let cancelled = false
  let timer = 0
  let clip = null // a recorded sentence playing
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : null
  const wait = (ms) => new Promise((resolve) => { timer = window.setTimeout(resolve, ms) })
  const chatter = (ms) => {
    // no word events (muted, a recording, or a voice without boundaries): move the mouth anyway
    const end = performance.now() + ms
    const tick = () => {
      if (cancelled || performance.now() > end) return
      onWord?.()
      timer = window.setTimeout(tick, 150 + Math.random() * 120)
    }
    tick()
  }
  const run = async () => {
    if (recording && !muted) {
      // a recorded line: subtitles paced by phrase length across the recording
      try {
        recording.currentTime = 0
        await recording.play()
        const total = (recording.duration && Number.isFinite(recording.duration) ? recording.duration * 1000 : 9000)
        const chars = phrases.reduce((n, p) => n + p.text.length, 0)
        for (let i = 0; i < phrases.length && !cancelled; i += 1) {
          onPhrase?.(i)
          const ms = (phrases[i].text.length / chars) * total
          chatter(ms * 0.9)
          await wait(ms)
        }
        return
      } catch { /* autoplay refused: fall through to speech */ }
    }
    // the voice list can still be empty on the first call (Chrome fills it in asynchronously):
    // wait a moment for it, and speak with the browser's default voice rather than not at all
    if (!muted && synth && !voices.length) { loadVoices(); if (!voices.length) await wait(400); loadVoices() }
    const voice = !muted && synth ? bestVoice(female) : null
    const speaking = !muted && !!synth
    if (speaking) { synth.cancel(); synth.resume?.() }
    for (let i = 0; i < phrases.length && !cancelled; i += 1) {
      const phrase = phrases[i]
      onPhrase?.(i)
      // this sentence recorded by a real person: play that
      const url = !muted ? voiceClip(phrase.text, female) : null
      if (url) {
        const played = await new Promise((resolve) => {
          const a = new Audio(url)
          clip = a
          a.onended = () => resolve(true)
          a.onerror = () => resolve(false)
          a.onloadedmetadata = () => { if (!cancelled) chatter((Number.isFinite(a.duration) ? a.duration : 2) * 900) }
          a.play().catch(() => resolve(false))
          timer = window.setTimeout(() => resolve(true), 15000)
        })
        clip = null
        if (played) {
          if (!cancelled && phrase.pause) await wait(phrase.pause)
          continue
        }
      }
      if (!speaking) {
        const ms = 380 + phrase.text.length * 62
        chatter(ms * 0.92)
        await wait(ms + (phrase.pause || 150))
        continue
      }
      await new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(phrase.text)
        if (voice) { u.voice = voice; u.lang = voice.lang } else u.lang = 'en-IN'
        u.volume = 1
        // a little variation phrase to phrase, like a person - never the same flat tone
        u.pitch = clamp(pitch * (phrase.pitch || 1) + (Math.random() - 0.5) * 0.04, 0.6, 1.6)
        u.rate = clamp(rate * (0.98 + Math.random() * 0.06), 0.7, 1.3)
        let words = false
        u.onboundary = (e) => { if (e.name === 'word' || e.name === undefined) { words = true; onWord?.() } }
        u.onstart = () => { window.setTimeout(() => { if (!words) chatter(phrase.text.length * 60) }, 260) }
        u.onend = () => resolve()
        u.onerror = () => resolve()
        synth.speak(u)
        // some engines never fire onend if interrupted
        timer = window.setTimeout(resolve, 2500 + phrase.text.length * 110)
      })
      if (!cancelled && phrase.pause) await wait(phrase.pause)
    }
  }
  const done = run()
  return {
    done,
    cancel() {
      cancelled = true
      window.clearTimeout(timer)
      synth?.cancel()
      if (recording) recording.pause()
      clip?.pause()
    },
  }
}

/* ------------------------------------------------------------------ the vehnicate guide */

const GUIDE_FACE = { hair: 'short', hairRgb: [20, 18, 18], jaw: 1, eyeGap: 0.34, eyeY: 0, eyeSize: 0.1, brow: 0.7, browTilt: 0.05, nose: 0.2, mouthW: 0.32, smile: 0.06, open: 0 }

// A friendly man in a white vehnicate T-shirt and bottle-green trousers who walks up to you when
// you reach the edge of what vehnicate has mapped, waves, points at the closed road and explains.
const MET_KEY = 'vehnicate-guide-met'
const alreadyMet = () => { try { return window.localStorage.getItem(MET_KEY) === '1' } catch { return false } }
const rememberMet = () => { try { window.localStorage.setItem(MET_KEY, '1') } catch { /* private mode: fine */ } }

export class Guide {
  constructor() {
    this.person = null
    this.state = 'off' // off | wave | walk | talk | bye | leave
    this.cooldown = 0
    this.subtitle = null
    this.talk = null
  }

  get busy() { return this.state !== 'off' }

  // Starts the scene at the closed road nearest the player (a barricade within 45 m).
  // He only ever comes once per player, and only when you've stopped in front of a closed road.
  get done() { return alreadyMet() }

  // The closed road right in front of a player (within 22 m, roughly straight ahead), if any.
  closedAhead(world, player) {
    const fx = -Math.sin(player.heading)
    const fz = Math.cos(player.heading)
    let best = null
    let bestD = 22
    world.grid.barrier.query(player.x, player.z, 22).forEach((piece) => {
      if (!piece.closed || piece.dead) return
      const dx = piece.mx - player.x
      const dz = piece.mz - player.z
      const d = Math.hypot(dx, dz)
      if (d > bestD || (dx * fx + dz * fz) < d * 0.6) return
      bestD = d
      best = piece
    })
    // the glass round the explored hexagons: the nearest point of a pane right ahead of you
    world.grid.hexWall?.query(player.x, player.z, 22).forEach((wall) => {
      if (!world.wallLive(wall)) return
      const along = Math.max(0, Math.min(wall.len, (player.x - wall.ax) * wall.ux + (player.z - wall.az) * wall.uz))
      const mx = wall.ax + wall.ux * along
      const mz = wall.az + wall.uz * along
      const dx = mx - player.x
      const dz = mz - player.z
      const d = Math.hypot(dx, dz)
      // looking at the glass (not along it): the way you face crosses it within ~10 m
      const toward = fx * wall.nx + fz * wall.nz
      if (d > bestD || toward < 0.45 || (dx * fx + dz * fz) < d * 0.5) return
      const reach = ((mx - player.x) * wall.nx + (mz - player.z) * wall.nz) / toward
      const hx = player.x + fx * reach
      const hz = player.z + fz * reach
      const hit = Math.max(0, Math.min(wall.len, (hx - wall.ax) * wall.ux + (hz - wall.az) * wall.uz))
      bestD = d
      // as a barrier piece: (ux, uz) along the glass, (uz, -ux) pointing out of the map
      const flip = wall.uz * wall.nx - wall.ux * wall.nz < 0
      best = {
        mx: wall.ax + wall.ux * hit, mz: wall.az + wall.uz * hit,
        ux: flip ? -wall.ux : wall.ux, uz: flip ? -wall.uz : wall.uz, road: { half: 3 }, hexWall: true,
      }
    })
    return best
  }

  start(world, player) {
    if (this.busy || this.cooldown > 0 || alreadyMet()) return false
    const best = this.closedAhead(world, player)
    if (!best) return false
    const inX = best.uz
    const inZ = -best.ux
    // he waits on the open side of the barricade, at the edge of the road
    const side = Math.max(2, (best.road?.half || 3) + 0.8)
    const sideSign = ((player.x - best.mx) * best.ux + (player.z - best.mz) * best.uz) > 0 ? 1 : -1
    const x = best.mx - inX * 3 + best.ux * side * sideSign
    const z = best.mz - inZ * 3 + best.uz * side * sideSign
    this.barrier = best
    this.pointAt = { x: best.mx + inX * 14, z: best.mz + inZ * 14 }
    this.person = {
      x, y: 0, z, heading: 0, fx: 0, fz: 1, height: 1.74, hop: 0,
      shirt: [244, 244, 240], pants: [0, 106, 78], skin: [146, 100, 72],
      face: { ...GUIDE_FACE }, logo: 'vehnicate',
      phase: 0, walking: false, state: 'walk', bend: 0, wave: 0, pointX: null, pointZ: null, pointAmt: 0,
      guide: true,
    }
    this.face(player)
    this.state = 'wave'
    this.timer = 1.8
    return true
  }

  face(target) {
    const p = this.person
    p.heading = Math.atan2(-(target.x - p.x), target.z - p.z)
    p.fx = -Math.sin(p.heading)
    p.fz = Math.cos(p.heading)
  }

  // Where he stands to talk: in front of you on foot, at the driver's window (right side) in a car.
  spot(player, inCar) {
    if (inCar) {
      const rx = Math.cos(player.heading)
      const rz = Math.sin(player.heading)
      const fx = -Math.sin(player.heading)
      const fz = Math.cos(player.heading)
      return { x: player.x + rx * 1.55 + fx * 0.15, z: player.z + rz * 1.55 + fz * 0.15 }
    }
    const p = this.person
    const dx = p.x - player.x
    const dz = p.z - player.z
    const d = Math.hypot(dx, dz) || 1
    return { x: player.x + (dx / d) * 2.3, z: player.z + (dz / d) * 2.3 }
  }

  update(dt, world, player, inCar, options) {
    this.cooldown = Math.max(0, this.cooldown - dt)
    const p = this.person
    if (!p) return
    if (this.rec && this.state === 'talk') {
      // lip sync and body language from the recording itself
      const t = this.rec.currentTime
      const open = mouthAt(t + 0.03) // a frame early: the lips move just before the sound
      p.face.open += (open * 0.85 - p.face.open) * Math.min(1, dt * 22)
      const rise = Math.max(0, open - mouthAt(t - 0.12)) // a syllable starting hard
      p.beat = Math.max((p.beat || 0) * Math.exp(-dt * 6), Math.min(1, rise * 1.6))
      const speaking = mouthAt(t) > 0.2 || mouthAt(t - 0.25) > 0.2
      p.explain = clamp((p.explain || 0) + (speaking ? 2.2 : -1.2) * dt, 0, 1)
      p.nod = p.beat * 0.8
    } else {
      const mouthTarget = this.mouth > 0 ? 1 : 0
      p.face.open += (mouthTarget * (0.4 + Math.random() * 0.6) - p.face.open) * Math.min(1, dt * 14)
      p.beat = 0
      p.nod = 0
      p.explain = clamp((p.explain || 0) - 2 * dt, 0, 1)
    }
    this.mouth = Math.max(0, (this.mouth || 0) - dt)
    p.wave = 0
    const far = Math.hypot(p.x - player.x, p.z - player.z)
    if ((this.state === 'wave' || this.state === 'walk') && far > 60) { this.finish(); return }
    if (this.state === 'wave') {
      this.face(player)
      p.walking = false
      p.wave = 1
      p.phase += dt * 3
      this.timer -= dt
      if (this.timer <= 0) this.state = 'walk'
    } else if (this.state === 'walk') {
      const target = this.spot(player, inCar)
      const dx = target.x - p.x
      const dz = target.z - p.z
      const d = Math.hypot(dx, dz)
      if (d < 0.25) {
        this.state = 'talk'
        this.beginTalk(options)
      } else {
        const step = Math.min(d, (d > 6 ? 2.4 : 1.5) * dt)
        const want = Math.atan2(-dx, dz)
        p.heading += clamp(wrap(want - p.heading), -4 * dt, 4 * dt)
        p.fx = -Math.sin(p.heading)
        p.fz = Math.cos(p.heading)
        p.x += (dx / d) * step
        p.z += (dz / d) * step
        p.walking = true
        p.phase += dt * (d > 6 ? 11 : 7.5)
        // keep waving for the first few steps
        if (far > 8 && Math.sin(p.phase * 0.2) > 0.2) p.wave = 0.8
      }
    } else if (this.state === 'talk') {
      p.walking = false
      const target = this.spot(player, inCar)
      p.x += (target.x - p.x) * Math.min(1, dt * 3)
      p.z += (target.z - p.z) * Math.min(1, dt * 3)
      p.bend += ((inCar ? 1 : 0) - p.bend) * Math.min(1, dt * 3)
      // while he says "those roads" he raises his arm towards them over about a third of a
      // second, turning his shoulders part of the way round, then lowers it again
      const pointing = this.phrase !== undefined && (this.rec
        ? GUIDE_RECORDED.some((line) => line[3] && this.rec.currentTime >= line[3][0] && this.rec.currentTime < line[3][1])
        : GUIDE_LINES[this.phrase]?.point)
      p.pointAmt = clamp((p.pointAmt || 0) + (pointing ? 3 : -2.5) * dt, 0, 1)
      p.pointX = p.pointAmt > 0 ? this.pointAt.x : null
      p.pointZ = p.pointAmt > 0 ? this.pointAt.z : null
      const toPlayer = Math.atan2(-(player.x - p.x), player.z - p.z)
      const toTarget = Math.atan2(-(this.pointAt.x - p.x), this.pointAt.z - p.z)
      const want = toPlayer + wrap(toTarget - toPlayer) * 0.4 * p.pointAmt
      p.heading += clamp(wrap(want - p.heading), -3 * dt, 3 * dt)
      p.fx = -Math.sin(p.heading)
      p.fz = Math.cos(p.heading)
    } else if (this.state === 'bye') {
      p.bend += (0 - p.bend) * Math.min(1, dt * 3)
      p.wave = 1
      p.phase += dt * 3
      p.pointX = null
      this.timer -= dt
      if (this.timer <= 0) { this.state = 'leave'; this.timer = 7 }
    } else if (this.state === 'leave') {
      const dx = this.barrier.mx - p.x
      const dz = this.barrier.mz - p.z
      const d = Math.hypot(dx, dz) || 1
      const want = Math.atan2(-dx, dz)
      p.heading += clamp(wrap(want - p.heading), -4 * dt, 4 * dt)
      p.fx = -Math.sin(p.heading)
      p.fz = Math.cos(p.heading)
      if (d > 1) { p.x += (dx / d) * 1.4 * dt; p.z += (dz / d) * 1.4 * dt }
      p.walking = d > 1
      p.phase += dt * 7.5
      this.timer -= dt
      if (this.timer <= 0) this.finish()
    }
  }

  async beginTalk(options = {}) {
    const recording = options.muted ? null : await guideRecording()
    if (this.state !== 'talk') return
    if (recording && await this.playRecording(recording, options)) return
    this.talk = speak(GUIDE_LINES, {
      female: false,
      pitch: 1.0,
      rate: 1.0,
      muted: options.muted,
      recording: recording || null,
      onPhrase: (i) => {
        this.phrase = i
        this.subtitle = { name: 'vehnicate', text: GUIDE_LINES[i].text }
        options.onSubtitle?.(this.subtitle)
      },
      onWord: () => { this.mouth = 0.18 },
    })
    await this.talk.done
    if (this.state !== 'talk') return
    this.phrase = undefined
    this.subtitle = null
    options.onSubtitle?.(null)
    rememberMet() // he's said his piece: he won't come again
    this.state = 'bye'
    this.timer = 1.4
  }

  // Plays his recorded line, captions changing at its pauses. false if it couldn't play.
  async playRecording(audio, options) {
    try {
      audio.currentTime = 0
      await audio.play()
    } catch { return false }
    if (this.state !== 'talk') { audio.pause(); return true }
    this.rec = audio
    this.talk = { cancel: () => audio.pause() }
    await new Promise((resolve) => {
      const step = () => {
        if (this.rec !== audio || this.state !== 'talk') { resolve(); return }
        const t = audio.currentTime
        let i = -1
        GUIDE_RECORDED.forEach((line, k) => { if (t >= line[0] - 0.1) i = k })
        if (i !== this.phrase) {
          this.phrase = i
          const text = GUIDE_RECORDED[i]?.[2]
          this.subtitle = text ? { name: 'vehnicate', text } : null
          options.onSubtitle?.(this.subtitle)
        }
        if (audio.ended || audio.paused) { resolve(); return }
        requestAnimationFrame(step)
      }
      step()
    })
    this.rec = null
    if (this.state !== 'talk') return true
    this.phrase = undefined
    this.subtitle = null
    options.onSubtitle?.(null)
    rememberMet()
    this.state = 'bye'
    this.timer = 1.4
    return true
  }

  finish() {
    this.rec?.pause()
    this.rec = null
    this.talk?.cancel()
    this.talk = null
    this.person = null
    this.state = 'off'
    this.subtitle = null
    this.phrase = undefined
    this.cooldown = 45
  }
}
