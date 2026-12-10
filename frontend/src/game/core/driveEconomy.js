// The Ellar Universe economy: what the player earns, spends and needs.
//
// You are a driver. Every game month you are paid 25,000 Gold; rent and insurance come out of it
// on pay day, and the rest is for food, fuel and savings. Most shops take only Gold; a few
// special shops (green "Ellars accepted" strip) let you pay half the bill in Ellars.
//
// Ellars are earned only by responsible driving, on the real potholes and speed breakers that
// vehnicate users have mapped:
//   discover one nobody has found yet           +4
//   drive over one found by someone else        +2  (once per defect per game day)
//   someone else drives over one you discovered +1  (once per vehicle)
//
// Game time runs one game minute per real second. Everything is saved in localStorage.

const SAVE_KEY = 'ellar-universe-v1'
export const SALARY = 25000
export const RENT = 8500
export const INSURANCE = 1500
export const PETROL = 102 // Gold per litre
export const TANK = 35 // litres
const KM_PER_LITRE = 14
export const ELLAR_VALUE = 10 // Gold one Ellar is worth at a special shop
const DAY = 24 * 60 // game minutes
const MONTH_DAYS = 30
const HUNGER_PER_MIN = 100 / (14 * 60) // empty after ~14 game hours without food
const ENERGY_PER_MIN = 100 / (18 * 60) // and worn out after ~18 awake
const UNDISCOVERED_SHARE = 30 // % of the mapped defects nobody in the game has found yet

const hashString = (text) => {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}
export const defectId = (d) => `${Math.round(d.x)}:${Math.round(d.z)}`

// What each kind of shop sells (Gold prices, like rupees) and what it does for you.
const FOOD = (items) => ({ kind: 'food', items })
const MENUS = {
  Restaurant: FOOD([['South Indian meals', 220, 55], ['Chicken biryani', 280, 70], ['Fresh lime soda', 60, 8]]),
  Mess: FOOD([['Full meals (unlimited)', 120, 60], ['Mini tiffin', 70, 30]]),
  'Tiffin Centre': FOOD([['Idli and vada', 50, 25], ['Masala dosa', 70, 35], ['Pongal', 60, 30]]),
  'Tea Stall': FOOD([['Tea', 15, 4, 8], ['Coffee', 20, 4, 10], ['Biscuits', 10, 6]]),
  'Tea Shop': FOOD([['Tea', 15, 4, 8], ['Bun butter jam', 35, 15]]),
  'Tea & Coffee': FOOD([['Filter coffee', 25, 4, 12], ['Samosa', 20, 12]]),
  'Coffee Shop': FOOD([['Filter coffee', 30, 4, 12], ['Sandwich', 90, 25]]),
  Bakery: FOOD([['Veg puff', 25, 14], ['Cake slice', 60, 12], ['Bread loaf', 45, 20]]),
  'Sweet Shop': FOOD([['Mysore pak (250 g)', 180, 18], ['Jangiri', 40, 8]]),
  'Fast Food': FOOD([['Chicken roll', 120, 35], ['Veg burger', 110, 30]]),
  'Juice Shop': FOOD([['Fresh juice', 50, 10, 6], ['Tender coconut', 60, 8, 6]]),
  'Food Court': FOOD([['Combo meal', 250, 60]]),
  'Food Stall': FOOD([['Bajji (4 pcs)', 30, 15], ['Sundal', 25, 12]]),
  'Ice Cream': FOOD([['Cone', 60, 6]]),
  'Grocery Store': { kind: 'food', items: [['Water bottle', 20, 2, 4], ['Snack pack', 30, 10], ['Bananas (dozen)', 60, 25]] },
  Supermarket: { kind: 'food', items: [['Water bottle', 20, 2, 4], ['Ready-to-eat meal', 150, 45], ['Fruit box', 120, 25]] },
  'Department Store': { kind: 'food', items: [['Water bottle', 20, 2, 4], ['Biscuit pack', 35, 10]] },
  'Fancy Store': { kind: 'food', items: [['Soft drink', 40, 4, 4], ['Chips', 20, 8]] },
  'Petty Shop': { kind: 'food', items: [['Soda', 20, 2, 3], ['Banana', 10, 6]] },
  Pharmacy: { kind: 'care', items: [['ORS sachet', 25, 0, 15], ['Pain relief tablets', 40, 0, 10]] },
  // [name, price, food, energy, action, vehicle health restored]
  Mechanic: { kind: 'service', items: [['Car wash and check-up', 350, 0, 0, null, 8], ['Dent and scratch repair', 1500, 0, 0, null, 35], ['Wheel alignment', 600, 0, 0, null, 12], ['Oil change', 1800, 0, 0, null, 20], ['Full service and body repair', 4200, 0, 0, null, 100]] },
  'Bike Mechanic': { kind: 'service', items: [['Puncture repair', 80, 0, 0, null, 4], ['Chain lube and check', 150, 0, 0, null, 6]] },
  'Spare Parts': { kind: 'service', items: [['Wiper blades', 450], ['Car air freshener', 120]] },
  Hotel: { kind: 'stay', items: [['Room for the night', 1800, 0, 0, 'sleep'], ['Hotel dinner', 450, 70]] },
  Lodge: { kind: 'stay', items: [['Room for the night', 900, 0, 0, 'sleep'], ['Tea', 20, 4, 8]] },
}
export function menuFor(label) {
  const m = MENUS[label]
  if (!m) return null
  return {
    kind: m.kind,
    items: m.items.map(([name, price, food = 0, energy = 0, action = null, repair = 0]) => ({ name, price, food, energy, action, repair })),
  }
}

const fresh = () => ({
  gold: 0,
  ellars: 0,
  minutes: 7.5 * 60, // day 1, 07:30
  paidMonth: -1,
  hunger: 80, // 100 = full
  energy: 90, // 100 = rested
  fuel: 18, // litres
  carHealth: 100, // the car's condition: crashes knock it down, a garage service brings it back
  discovered: [], // defect ids you found first
  credited: {}, // defect id -> game day you were paid +2 for it
  storySeen: false,
  home: null, // { x, z }
  stats: { found: 0, crossed: 0, passive: 0, km: 0 },
})

export class Economy {
  constructor(onEvent = () => {}) {
    this.onEvent = onEvent
    this.state = fresh()
    try {
      const saved = JSON.parse(window.localStorage.getItem(SAVE_KEY) || 'null')
      if (saved && typeof saved === 'object') this.state = { ...fresh(), ...saved, stats: { ...fresh().stats, ...(saved.stats || {}) } }
    } catch { /* first visit, or storage blocked */ }
    this.mine = new Set(this.state.discovered)
    this.npcSeen = new Map() // defect id -> Set of vehicle ids already counted
    this.savedAt = 0
  }

  save(force = false) {
    const now = Date.now()
    if (!force && now - this.savedAt < 3000) return
    this.savedAt = now
    this.state.discovered = [...this.mine]
    try { window.localStorage.setItem(SAVE_KEY, JSON.stringify(this.state)) } catch { /* storage full or blocked */ }
  }

  get day() { return Math.floor(this.state.minutes / DAY) + 1 }
  get month() { return Math.floor((this.day - 1) / MONTH_DAYS) }
  get dayOfMonth() { return ((this.day - 1) % MONTH_DAYS) + 1 }
  get clockHours() { return (this.state.minutes % DAY) / 60 }

  emit(type, data = {}) { this.onEvent({ type, ...data }) }

  // Pay day: the salary in, rent and insurance out. Runs at the start of each game month.
  payday() {
    if (this.state.paidMonth >= this.month) return
    this.state.paidMonth = this.month
    this.state.gold += SALARY - RENT - INSURANCE
    this.emit('payday', { month: this.month + 1, salary: SALARY, rent: RENT, insurance: INSURANCE, gold: this.state.gold })
    this.save(true)
  }

  // Time passes (game minutes) and you move (metres driven).
  tick(minutes, drivenMetres = 0) {
    const s = this.state
    const day = this.day
    s.minutes += minutes
    s.hunger = Math.max(0, s.hunger - minutes * HUNGER_PER_MIN)
    s.energy = Math.max(0, s.energy - minutes * ENERGY_PER_MIN)
    if (drivenMetres > 0) {
      s.fuel = Math.max(0, s.fuel - drivenMetres / (KM_PER_LITRE * 1000))
      s.stats.km += drivenMetres / 1000
    }
    if (this.day !== day) this.emit('day', { day: this.day })
    this.payday()
    this.warn('hunger', s.hunger, 20, 'You are getting hungry. Find a mess, tea stall or restaurant.')
    this.warn('energy', s.energy, 15, 'You are exhausted. Go home and sleep.')
    this.warn('fuel', s.fuel, 3, 'Fuel is low. Find a petrol bunk.')
    this.save()
  }

  warn(key, value, below, text) {
    this.warned ||= {}
    if (value < below && !this.warned[key]) { this.warned[key] = true; this.emit('warn', { key, text }) }
    if (value > below + 10) this.warned[key] = false
  }

  // Is this mapped defect one nobody in the game has found yet?
  undiscovered(d) {
    const id = defectId(d)
    return !this.mine.has(id) && hashString(`find:${id}`) % 100 < UNDISCOVERED_SHARE
  }
  isMine(d) { return this.mine.has(defectId(d)) }

  // You drove over a pothole / speed breaker.
  crossed(d, kind) {
    const id = defectId(d)
    const what = kind === 'bump' ? 'speed breaker' : 'pothole'
    if (this.mine.has(id)) return
    if (this.undiscovered(d)) {
      this.mine.add(id)
      this.state.ellars += 4
      this.state.stats.found += 1
      this.emit('ellars', { amount: 4, text: `You discovered a ${what}!` })
      this.save(true)
      return
    }
    if (this.state.credited[id] === this.day) return
    this.state.credited[id] = this.day
    this.state.ellars += 2
    this.state.stats.crossed += 1
    this.emit('ellars', { amount: 2, text: `Drove over a ${what} found by someone else` })
    this.save()
  }

  // Someone else drove over one you discovered.
  npcCrossed(d, vehicleId, kind) {
    const id = defectId(d)
    if (!this.mine.has(id)) return
    let seen = this.npcSeen.get(id)
    if (!seen) { seen = new Set(); this.npcSeen.set(id, seen) }
    if (seen.has(vehicleId)) return
    seen.add(vehicleId)
    this.state.ellars += 1
    this.state.stats.passive += 1
    this.emit('ellars', { amount: 1, text: `Someone drove over the ${kind === 'bump' ? 'speed breaker' : 'pothole'} you discovered` })
    this.save()
  }

  // The bill for an item: all Gold, or (at a special shop) up to half in Ellars.
  quote(price, ellarShop, useEllars) {
    if (!ellarShop || !useEllars) return { gold: price, ellars: 0 }
    const ellars = Math.min(this.state.ellars, Math.floor(price / 2 / ELLAR_VALUE))
    return { gold: price - ellars * ELLAR_VALUE, ellars }
  }

  // later: you pay now, and eat it (consume) when the food is in your hands
  buy(item, ellarShop = false, useEllars = false, later = false) {
    const bill = this.quote(item.price, ellarShop, useEllars)
    if (bill.gold > this.state.gold) return { ok: false, reason: 'Not enough Gold' }
    this.state.gold -= bill.gold
    this.state.ellars -= bill.ellars
    if (!later) this.consume(item)
    if (item.repair) this.state.carHealth = Math.min(100, this.state.carHealth + item.repair)
    this.save(true)
    return { ok: true, bill }
  }

  // eating or drinking it: k of the whole (0..1), so the meters rise mouthful by mouthful
  consume(item, k = 1) {
    this.state.hunger = Math.min(100, this.state.hunger + item.food * k)
    this.state.energy = Math.min(100, this.state.energy + item.energy * k)
    this.save()
  }

  // A fine in Ellars for hurting someone on the road: 10 for hitting a person or a vehicle, 100 for
  // a crash hard enough to kill. The balance can go below zero (paid back from the next shop bill).
  fine(amount, text) {
    this.state.ellars -= amount
    this.emit('ellars', { amount: -amount, text })
    this.save(true)
  }

  // A crash (or anything the car hits hard) dents it. amount: health points lost.
  damage(amount) {
    if (!(amount > 0)) return
    const s = this.state
    s.carHealth = Math.max(0, s.carHealth - amount)
    this.warn('car', s.carHealth, 30, 'Your car is badly damaged. Take it to a garage for a service.')
    this.save()
  }

  // Fill up (or as much as the Gold allows). Returns litres bought.
  refuel() {
    const want = TANK - this.state.fuel
    const litres = Math.max(0, Math.min(want, this.state.gold / PETROL))
    if (litres < 0.1) return { litres: 0, cost: 0 }
    const cost = Math.round(litres * PETROL)
    this.state.gold -= cost
    this.state.fuel += litres
    this.save(true)
    return { litres, cost }
  }

  // Sleep until 06:00 tomorrow (or the next 06:00 if it is before dawn). Returns the new hour.
  sleep() {
    const s = this.state
    const h = this.clockHours
    const until = h < 4 ? 6 - h : 24 - h + 6
    const minutes = until * 60
    s.minutes += minutes
    s.hunger = Math.max(0, s.hunger - minutes * HUNGER_PER_MIN * 0.35)
    s.energy = 100
    this.emit('day', { day: this.day })
    this.payday()
    this.save(true)
    return 6
  }
}

// What the map can list around you, and which shop types are in each.
export const PLACE_KINDS = [
  { id: 'food', label: 'Restaurants', names: ['Restaurant', 'Mess', 'Tiffin Centre', 'Tea Stall', 'Tea Shop', 'Tea & Coffee', 'Coffee Shop', 'Bakery', 'Sweet Shop', 'Fast Food', 'Juice Shop', 'Food Court', 'Food Stall', 'Ice Cream'] },
  { id: 'fuel', label: 'Fuel', names: ['Petrol Bunk'] },
  { id: 'garage', label: 'Garages', names: ['Mechanic', 'Bike Mechanic', 'Spare Parts'] },
  { id: 'grocery', label: 'Groceries', names: ['Grocery Store', 'Supermarket', 'Department Store', 'Fancy Store', 'Petty Shop'] },
  { id: 'stay', label: 'Hotels', names: ['Hotel', 'Lodge'] },
  { id: 'care', label: 'Pharmacy', names: ['Pharmacy'] },
]
