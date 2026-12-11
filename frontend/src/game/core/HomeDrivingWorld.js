// World data layer for the driving game.
//
// The game has one city, Chennai (see chennaiCity.js). The world origin is fixed there and
// OpenStreetMap tiles stream in around the car:
//   - every road is kept as its own polyline (so junctions/turns are real), with its name
//   - bridges and flyovers are solved as connected chains so their decks are smooth
//   - dual carriageways and wide two-way roads get solid median barriers
//   - buildings come from OSM plus Microsoft/Google ML footprints baked from Overture Maps
//   - water (incl. multipolygon rivers), the Bay of Bengal coastline, beaches and parks
//   - lamps, signal poles, sign posts, barriers, trees, pillars and buildings are solid

import { CITY } from './chennaiCity'
import { buildTollPlazas, isPlazaLink, noteTollPoints, tollSolid } from './driveTolls'
import { latLngToCell, gridDisk, cellsToDirectedEdge, directedEdgeToBoundary, cellToLatLng } from 'h3-js'
import { gpsPointsIn, COVERAGE_RES } from './driveCoverage'
import { mapillaryEnabled, mapillaryFeatures } from './driveMapillary'

const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
]
const OSM_API = 'https://api.openstreetmap.org/api/0.6'
const OSM_MAP_URL = `${OSM_API}/map`
const BAKED_URL = '/chennai/buildings'
const PLACES_URL = '/chennai/places' // Overture Places: position + category only (scripts/bake-chennai-places.mjs)

export const TILE_SIZE = 600
const TILE_PAD = 12
const LOAD_RADIUS = 5000 // metres of map kept loaded around the car
const EVICT_RADIUS = 10000 // buildings and trees further than this from the car are dropped (they reload if you come back)
const LOAD_SLOTS = 4 // tiles fetched at once, spread over the healthy Overpass mirrors
const BIG_PAD = 700 // bridges/flyovers are fetched from further out so their chains are complete
const CELL = 64
const LAT_METERS = 110540
const LEVEL_HEIGHT = 3.1
const PIECE = 4 // metres per median barrier piece
const AVENUE_TREES = ['neem', 'rain', 'gulmohar', 'neem', 'palm', 'ashoka', 'rain', 'neem']
const JUNCTION_GAP = 10 // metres of opening in a median around a junction
const UTURN_GAP = 16 // metres of opening for a U-turn (room for a car to swing round)

const HIGHWAY_PATTERN = [
  'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link',
  'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'unclassified',
  'residential', 'living_street', 'service', 'road',
].join('|')
const ROAD_RE = new RegExp(`^(${HIGHWAY_PATTERN})$`)
const METRO_RE = /arcot road|poonamallee|rajiv gandhi salai|old mahabalipuram|kodambakkam high|radhakrishnan salai|royapettah high|luz church|lattice bridge|velachery main|medavakkam|porur|vadapalani|taramani|thoraipakkam|sholinganallur|madhavaram|periyar e\.?v\.?r|sardar patel|tiruvottiyur high|kaliamman koil/i
const UNPAVED_RE = /unpaved|dirt|ground|gravel|sand|earth|mud|grass|compacted/

// w = default carriageway width (m) of a two-way road, ow = of one carriageway of a dual road
// (a one-way way), p = draw priority, walk = sidewalk/shoulder width per side (m).
// Chennai's roads are narrow: 3 m city lanes, 4-5 m residential streets, 3.5 m service lanes.
const ROAD_STYLE = {
  motorway: { w: 15, ow: 7.5, p: 6, walk: 0.8 },
  motorway_link: { w: 6, ow: 5, p: 5, walk: 0.5 },
  trunk: { w: 10.5, ow: 7.5, p: 6, walk: 1.2 },
  trunk_link: { w: 6, ow: 5, p: 5, walk: 0.8 },
  primary: { w: 9, ow: 7, p: 5, walk: 1.5 },
  primary_link: { w: 5.5, ow: 4.5, p: 4, walk: 1 },
  secondary: { w: 7.5, ow: 6.5, p: 4, walk: 1.4 },
  secondary_link: { w: 5.5, ow: 4.5, p: 3, walk: 1 },
  tertiary: { w: 6.5, ow: 5.5, p: 3, walk: 1.2 },
  tertiary_link: { w: 5, ow: 4.5, p: 3, walk: 1 },
  unclassified: { w: 5, ow: 4, p: 2, walk: 1 },
  residential: { w: 4.6, ow: 3.8, p: 2, walk: 1 },
  living_street: { w: 4, ow: 3.5, p: 2, walk: 0.8 },
  service: { w: 3.6, ow: 3.2, p: 1, walk: 0.5 },
  road: { w: 5, ow: 4, p: 2, walk: 1 },
}

const AREA_STYLE = {
  residential: { rgb: [196, 192, 180], solid: false },
  commercial: { rgb: [200, 190, 184], solid: false },
  industrial: { rgb: [186, 184, 182], solid: false },
  farm: { rgb: [205, 211, 160], solid: false },
  grass: { rgb: [168, 196, 143], solid: false },
  scrub: { rgb: [157, 181, 133], solid: false },
  forest: { rgb: [143, 176, 122], solid: false },
  sand: { rgb: [226, 210, 168], solid: false },
  water: { rgb: [118, 168, 190], solid: true },
}

const PITCHED_DEFAULT = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'farm', 'cabin'])
const TYPE_LEVELS = {
  house: 2, detached: 2, semidetached_house: 2, terrace: 2, bungalow: 1, residential: 3, apartments: 5,
  dormitory: 4, commercial: 4, retail: 2, office: 6, school: 3, hospital: 5, hotel: 6, temple: 2,
  church: 2, mosque: 2, garage: 1, garages: 1, shed: 1, hut: 1, service: 1, kiosk: 1,
}
const TYPE_HEIGHT = {
  industrial: 8, warehouse: 9, garage: 3, garages: 3, shed: 2.8, hut: 2.8, kiosk: 2.8, service: 4,
  church: 10, temple: 9, mosque: 11,
}
// Chennai: painted concrete in pastel tones, lots of off-white, cream, pale yellow and blue.
const WALL_PALETTE = [
  [226, 218, 200], [214, 196, 160], [232, 214, 170], [208, 214, 210], [196, 206, 220], [222, 200, 186],
  [190, 204, 178], [234, 230, 222], [204, 178, 150], [218, 206, 182], [176, 192, 206], [236, 224, 196],
  // the brighter paints you see on every Chennai street: turquoise, pink, lime, saffron, lavender
  [126, 196, 196], [226, 156, 170], [186, 214, 120], [236, 190, 90], [180, 168, 214], [120, 170, 214],
  [232, 132, 96], [150, 206, 160],
]
// Shop signboards along busy roads say what the shop is, never a name: the real kind from the
// OpenStreetMap shop / amenity point at that shop front where there is one, else a common kind.
const SHOP_KIND = ['Grocery Store', 'Tea Stall', 'Mobile Shop', 'Textiles', 'Pharmacy', 'Restaurant', 'Bakery', 'Clothing Store', 'Electricals', 'Hardware Shop', 'Jewellery Shop', 'Tiffin Centre', 'Xerox', 'Opticals', 'Sweet Shop', 'Fancy Store', 'Mess']
const POI_LABEL = {
  bakery: 'Bakery', hardware: 'Hardware Shop', doityourself: 'Hardware Shop', paint: 'Paint Shop', trade: 'Building Materials',
  supermarket: 'Supermarket', convenience: 'Grocery Store', general: 'Grocery Store', grocery: 'Grocery Store', department_store: 'Department Store',
  greengrocer: 'Vegetable Shop', butcher: 'Meat Shop', seafood: 'Fish Shop', dairy: 'Milk Booth', beverages: 'Juice Shop',
  mobile_phone: 'Mobile Shop', electronics: 'Electronics Shop', computer: 'Computer Shop', electrical: 'Electricals', appliance: 'Home Appliances',
  clothes: 'Clothing Store', fabric: 'Textiles', boutique: 'Boutique', tailor: 'Tailor', shoes: 'Footwear', bag: 'Bag Shop',
  jewelry: 'Jewellery Shop', watches: 'Watch Shop', optician: 'Opticals', chemist: 'Pharmacy', medical_supply: 'Medical Supplies',
  confectionery: 'Sweet Shop', pastry: 'Sweet Shop', ice_cream: 'Ice Cream', tea: 'Tea Shop', coffee: 'Coffee Shop',
  stationery: 'Stationery', copyshop: 'Xerox', books: 'Book Shop', gift: 'Gift Shop', florist: 'Flower Shop', toys: 'Toy Shop',
  furniture: 'Furniture Shop', interior_decoration: 'Interiors', houseware: 'Household Items', variety_store: 'Fancy Store',
  hairdresser: 'Salon', beauty: 'Beauty Parlour', laundry: 'Laundry', dry_cleaning: 'Dry Cleaners',
  car: 'Car Showroom', car_repair: 'Mechanic', car_parts: 'Spare Parts', motorcycle: 'Bike Showroom', motorcycle_repair: 'Bike Mechanic',
  tyres: 'Tyre Shop', bicycle: 'Cycle Shop', sports: 'Sports Shop', pet: 'Pet Shop', alcohol: 'Wine Shop', tobacco: 'Petty Shop', kiosk: 'Petty Shop',
  restaurant: 'Restaurant', cafe: 'Tea & Coffee', fast_food: 'Fast Food', pharmacy: 'Pharmacy', bank: 'Bank', atm: 'ATM',
  clinic: 'Clinic', doctors: 'Clinic', dentist: 'Dental Clinic', hospital: 'Hospital', fuel: 'Petrol Bunk', bar: 'Bar', food_court: 'Food Court',
}
// Overture Places basic categories that are shop fronts, as a Chennai signboard would say them.
// (Schools, temples, offices, parks and the like are not shop fronts and get no board.)
const OVERTURE_LABEL = {
  electronics_store: 'Electronics Shop', fashion_and_apparel_store: 'Clothing Store', shopping: 'Shop', pharmacy_and_drug_store: 'Pharmacy',
  hardware_home_and_garden_store: 'Hardware Shop', bank_or_credit_union: 'Bank', atm: 'ATM', gas_station: 'Petrol Bunk', fueling_station: 'Petrol Bunk',
  dental_clinic: 'Dental Clinic', diagnostics_imaging_or_lab_service: 'Scan & Lab', hospital: 'Hospital', primary_care_or_general_clinic: 'Clinic',
  restaurant: 'Restaurant', casual_eatery: 'Mess', fast_food_restaurant: 'Fast Food', cafe: 'Tea & Coffee', coffee_shop: 'Coffee Shop',
  food_and_beverage_store: 'Grocery Store', convenience_store: 'Grocery Store', discount_store: 'Fancy Store', department_store: 'Department Store',
  superstore: 'Supermarket', warehouse_club_store: 'Wholesale Store', market: 'Market', farmers_market: 'Vegetable Market',
  automotive_service: 'Mechanic', vehicle_service: 'Mechanic', vehicle_dealer: 'Showroom', auto_dealer: 'Car Showroom', vehicle_parts_store: 'Spare Parts',
  personal_or_beauty_service: 'Salon', personal_care_and_beauty_store: 'Beauty Store', laundry_service: 'Laundry', printing_service: 'Xerox & Printing',
  flowers_and_gifts_store: 'Flowers & Gifts', books_music_and_video_store: 'Book Shop', toys_and_games_store: 'Toy Shop', sporting_goods_store: 'Sports Shop',
  arts_crafts_and_hobby_store: 'Craft Shop', office_supply_store: 'Stationery', animal_and_pet_store: 'Pet Shop', specialty_store: 'Shop',
  second_hand_store: 'Second-hand Shop', musical_instrument_and_pro_audio_store: 'Music Store', smoothie_juice_bar: 'Juice Shop',
  non_alcoholic_beverage_venue: 'Juice Shop', bar: 'Bar', food_court: 'Food Court', food_service: 'Catering', food_truck_stand: 'Food Stall',
  telecommunications_service: 'Mobile & Recharge', real_estate_service: 'Real Estate', travel_service: 'Travels', financial_service: 'Finance',
  vision_or_eye_care_clinic: 'Eye Clinic', pediatric_clinic: "Children's Clinic", medical_service: 'Clinic', health_care: 'Clinic',
  gym: 'Gym', fitness_studio: 'Fitness Studio', hotel: 'Hotel', lodging: 'Lodge', inn: 'Lodge', tutoring_service: 'Tuition Centre',
  rental_service: 'Rentals', shipping_or_delivery_service: 'Courier', technical_service: 'Service Centre', home_service: 'Home Services',
  building_or_construction_service: 'Building Materials', supplier_or_distributor: 'Traders', wholesaler: 'Wholesale Traders', event_or_party_service: 'Decorators',
  animal_or_pet_service: 'Pet Clinic', astrological_advising: 'Astrologer', design_service: 'Interiors', legal_service: 'Advocate', attorney_or_law_firm: 'Advocate',
  movie_theater: 'Cinema', shopping_mall: 'Mall', ev_charging_station: 'EV Charging',
}

const poiLabel = (tags) => {
  const kind = tags.shop || tags.amenity
  if (!kind || kind === 'yes' || kind === 'vacant') return null
  if (POI_LABEL[kind]) return POI_LABEL[kind]
  if (!tags.shop) return null // schools, temples, toilets... are not shop fronts
  const words = String(kind).split(/[_;]/)[0].replace(/\b\w/g, (c) => c.toUpperCase())
  return tags.shop ? `${words} Shop` : words
}
// How much street frontage a business takes. A petrol bunk is a forecourt of its own (size 3);
// malls, hotels, hospitals, supermarkets and showrooms want a long front (2); restaurants, banks
// and the bigger stores a fair one (1); everything else is a 3-5 m shop in a row (0).
const FUEL_LABELS = new Set(['Petrol Bunk'])
const BIG_LABELS = new Set(['Mall', 'Hotel', 'Hospital', 'Supermarket', 'Department Store', 'Wholesale Store', 'Car Showroom', 'Bike Showroom', 'Showroom', 'Cinema', 'Market', 'Vegetable Market', 'Food Court'])
const MID_LABELS = new Set(['Restaurant', 'Bank', 'Fast Food', 'Gym', 'Fitness Studio', 'Lodge', 'Furniture Shop', 'Textiles', 'Jewellery Shop', 'Electronics Shop', 'Home Appliances', 'Scan & Lab', 'Bar', 'Building Materials', 'Wholesale Traders'])
const placeSize = (label) => (FUEL_LABELS.has(label) ? 3 : BIG_LABELS.has(label) ? 2 : MID_LABELS.has(label) ? 1 : 0)
const MIN_FRONT = [3, 6, 10] // metres of wall each size needs
const MAX_FRONT = [5, 12, 30] // and the most it takes
const SHOP_UNIT = 4.5 // a row of small shops: one every ~4.5 m
// petrol bunk canopy fascias: plain colour bands, no company marks
const FUEL_CANOPY = [[24, 84, 168], [214, 40, 40], [30, 128, 70], [236, 176, 24]]
const SHOP_BOARDS = [[200, 30, 36], [240, 196, 30], [24, 90, 170], [30, 130, 70], [236, 236, 230], [120, 30, 120], [230, 100, 20], [20, 20, 24]]
const ROOF_FLAT = [[150, 146, 138], [136, 132, 126], [160, 152, 140], [124, 120, 116]]
const ROOF_PITCHED = [[158, 86, 66], [120, 76, 64], [96, 98, 104], [132, 92, 70]]
const TREE_COLORS = [[84, 128, 70], [96, 140, 78], [72, 116, 66], [110, 146, 84]]
const NAMED_COLORS = {
  white: [236, 234, 228], grey: [150, 150, 150], gray: [150, 150, 150], red: [170, 80, 70],
  brown: [140, 100, 75], beige: [214, 196, 165], yellow: [222, 196, 110], green: [120, 150, 110],
  blue: [110, 135, 170], orange: [205, 140, 85], pink: [205, 150, 150], cream: [230, 220, 195],
  black: [60, 60, 60], tan: [200, 170, 130], lightgrey: [190, 190, 190], lightgray: [190, 190, 190],
}

const SUN = (() => {
  const v = [0.45, 0.8, -0.4]
  const l = Math.hypot(...v)
  return v.map((c) => c / l)
})()

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
// flyover geometry: approaches climb ~1 m in 25 m; a deck over a road stands 7.5 m up (a 4.5 m
// lorry, the girder, and a clear gap), and each level of a stacked interchange 6.5 m above that
const RAMP_RUN = 25
const deckTarget = (layer) => 7.5 + 6.5 * Math.max(0, Math.min(layer || 1, 3) - 1)
const smooth = (t) => {
  const f = clamp(t, 0, 1)
  return f * f * (3 - 2 * f)
}
const num = (value) => {
  const parsed = Number.parseFloat(String(value ?? '').replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : Number.NaN
}
const hashString = (value) => {
  const text = String(value)
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/* ------------------------------------------------------------------ network */

async function fetchResponse(url, options, signal, timeoutMs, serviceName) {
  const controller = new AbortController()
  const abortWithParent = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', abortWithParent, { once: true })
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    let response
    try {
      response = await fetch(url, { ...options, signal: controller.signal })
    } catch (error) {
      if (signal?.aborted) throw error
      if (controller.signal.aborted || error.name === 'AbortError') {
        throw new Error(`${serviceName} request timed out. Please retry.`)
      }
      throw new Error(`${serviceName} is unavailable. Please check your connection and retry.`)
    }
    if (!response.ok) throw new Error(`${serviceName} request failed (${response.status}).`)
    return response
  } finally {
    window.clearTimeout(timer)
    signal?.removeEventListener('abort', abortWithParent)
  }
}

const fetchJson = async (...args) => (await fetchResponse(...args)).json()
const fetchText = async (...args) => (await fetchResponse(...args)).text()

const bboxText = ({ south, west, north, east }) => (
  `(${south.toFixed(6)},${west.toFixed(6)},${north.toFixed(6)},${east.toFixed(6)})`
)

function buildQuery(box, big, places) {
  const b = bboxText(box)
  const g = bboxText(big)
  return `
    [out:json][timeout:30];
    (
      way["highway"~"^(${HIGHWAY_PATTERN})$"]${b};
      way["highway"~"^(${HIGHWAY_PATTERN})$"]["bridge"]${g};
      way["highway"~"^(${HIGHWAY_PATTERN})$"]["layer"~"^[1-5]$"]${g};
      way["building"]${b};
      way["railway"~"^(subway|light_rail|monorail|rail)$"]["bridge"]${b};
      way["railway"="construction"]["construction"~"^(subway|light_rail|monorail)$"]["bridge"]${b};
      way["natural"~"^(water|wood|scrub|beach|sand|coastline)$"]${b};
      rel["natural"="water"]${b};
      way["leisure"~"^(park|garden|pitch|playground|golf_course|recreation_ground|nature_reserve)$"]${b};
      way["landuse"~"^(grass|forest|meadow|recreation_ground|cemetery|village_green|farmland|orchard|residential|commercial|retail|industrial)$"]${b};
      node["natural"="tree"]${b};
      node["traffic_calming"]${b};
      node["shop"]${b};
      node["amenity"~"^(restaurant|cafe|fast_food|pharmacy|bank|atm|clinic|doctors|dentist|hospital|fuel|ice_cream|bar|food_court)$"]${b};
      node["highway"="traffic_signals"]${b};
      node["barrier"="toll_booth"]${g};
      way["barrier"="toll_booth"]${g};
      node["place"~"^(suburb|neighbourhood|quarter)$"]${bboxText(places)};
    );
    out geom;
  `
}

// How each Overpass mirror has been doing: a mirror that keeps failing (timeouts, CORS) is
// rested for a while, and healthy ones are tried fastest first.
const MIRROR_HEALTH = new Map(OVERPASS_URLS.map((url) => [url, { fails: 0, restUntil: 0, ms: 2000 }]))

async function fetchOverpass(query, signal, mirror = 0) {
  const body = new URLSearchParams({ data: query }).toString()
  let lastError = null
  const now = performance.now()
  const rested = (url) => MIRROR_HEALTH.get(url).restUntil > now
  // spread concurrent requests over the healthy mirrors, quickest first
  const healthy = OVERPASS_URLS.filter((url) => !rested(url)).sort((a, b) => MIRROR_HEALTH.get(a).ms - MIRROR_HEALTH.get(b).ms)
  const rotated = healthy.map((_, i) => healthy[(i + mirror) % healthy.length])
  const urls = [...rotated, ...OVERPASS_URLS.filter(rested)]
  for (const url of urls) {
    const health = MIRROR_HEALTH.get(url)
    const started = performance.now()
    try {
      const data = await fetchJson(
        url,
        { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body },
        signal,
        30000,
        'OpenStreetMap road data',
      )
      if (data.remark && /error|timed out|out of memory/i.test(data.remark)) {
        throw new Error('Overpass returned an incomplete map response.')
      }
      health.fails = 0
      health.ms = health.ms * 0.7 + (performance.now() - started) * 0.3
      return Array.isArray(data.elements) ? data.elements : []
    } catch (error) {
      if (signal?.aborted) throw error
      health.fails += 1
      if (health.fails >= 2) health.restUntil = performance.now() + 90000 * Math.min(health.fails - 1, 4)
      lastError = error
    }
  }
  throw lastError || new Error('OpenStreetMap road data is unavailable.')
}

function readTags(element) {
  const tags = {}
  Array.from(element.children).forEach((child) => {
    if (child.tagName === 'tag') tags[child.getAttribute('k')] = child.getAttribute('v')
  })
  return tags
}

// Converts the classic OSM /map XML into the same shape Overpass `out geom` returns.
function parseOsmXml(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('OpenStreetMap returned invalid map data.')
  const nodes = new Map()
  const elements = []
  Array.from(doc.getElementsByTagName('node')).forEach((node) => {
    const id = node.getAttribute('id')
    const lat = Number(node.getAttribute('lat'))
    const lon = Number(node.getAttribute('lon'))
    nodes.set(id, { lat, lon })
    const tags = readTags(node)
    if (Object.keys(tags).length) elements.push({ type: 'node', id, lat, lon, tags })
  })
  Array.from(doc.getElementsByTagName('way')).forEach((way) => {
    const tags = readTags(way)
    // (the same kinds of way the Overpass query asks for: metro viaducts and toll plazas too)
    const viaduct = (/^(subway|light_rail|monorail|rail)$/.test(tags.railway || '')
      || (tags.railway === 'construction' && /^(subway|light_rail|monorail)$/.test(tags.construction || ''))) && tags.bridge
    if (!tags.highway && !tags.building && !tags.natural && !tags.leisure && !tags.landuse && !viaduct && tags.barrier !== 'toll_booth') return
    const refs = Array.from(way.getElementsByTagName('nd'), (nd) => nd.getAttribute('ref'))
    const geometry = refs.map((ref) => nodes.get(ref))
    if (geometry.some((point) => !point)) return
    elements.push({ type: 'way', id: way.getAttribute('id'), tags, nodes: refs, geometry })
  })
  return elements
}

/* ------------------------------------------------------------------ geometry */

function distToSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax
  const dz = bz - az
  const l2 = dx * dx + dz * dz || 1e-9
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1)
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t))
}

function pointInRing(ring, x, z) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i]
    const b = ring[j]
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside
  }
  return inside
}

// Circle vs polygon. Returns the outward push (normal + depth) or null.
function circleVsRing(ring, cx, cz, r) {
  let best = Infinity
  let bx = 0
  let bz = 0
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i]
    const q = ring[(i + 1) % ring.length]
    const dx = q.x - p.x
    const dz = q.z - p.z
    const l2 = dx * dx + dz * dz || 1e-9
    const t = clamp(((cx - p.x) * dx + (cz - p.z) * dz) / l2, 0, 1)
    const qx = p.x + dx * t
    const qz = p.z + dz * t
    const d2 = (cx - qx) ** 2 + (cz - qz) ** 2
    if (d2 < best) { best = d2; bx = qx; bz = qz }
  }
  const d = Math.sqrt(best)
  const inside = pointInRing(ring, cx, cz)
  if (!inside && d >= r) return null
  if (d < 1e-6) return { nx: 1, nz: 0, push: r }
  if (inside) return { nx: (bx - cx) / d, nz: (bz - cz) / d, push: d + r }
  return { nx: (cx - bx) / d, nz: (cz - bz) / d, push: r - d }
}

function cleanRing(points) {
  let ring = points.map((p) => ({ x: p.x, z: p.z }))
  if (ring.length > 1 && Math.hypot(ring[0].x - ring[ring.length - 1].x, ring[0].z - ring[ring.length - 1].z) < 0.05) ring.pop()
  ring = ring.filter((p, i) => {
    const q = ring[(i + 1) % ring.length]
    return Math.hypot(p.x - q.x, p.z - q.z) > 0.05
  })
  const out = []
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[(i + ring.length - 1) % ring.length]
    const b = ring[i]
    const c = ring[(i + 1) % ring.length]
    const abx = b.x - a.x
    const abz = b.z - a.z
    const bcx = c.x - b.x
    const bcz = c.z - b.z
    const l = Math.hypot(abx, abz) * Math.hypot(bcx, bcz)
    if (l > 0 && Math.abs(abx * bcz - abz * bcx) / l < 0.03 && abx * bcx + abz * bcz > 0) continue
    out.push(b)
  }
  return out.length >= 3 ? out : ring
}

function isRectangle(ring) {
  if (ring.length !== 4) return false
  for (let i = 0; i < 4; i += 1) {
    const a = ring[i]
    const b = ring[(i + 1) % 4]
    const c = ring[(i + 2) % 4]
    const abx = b.x - a.x
    const abz = b.z - a.z
    const bcx = c.x - b.x
    const bcz = c.z - b.z
    const cos = (abx * bcx + abz * bcz) / Math.max(Math.hypot(abx, abz) * Math.hypot(bcx, bcz), 1e-9)
    if (Math.abs(cos) > 0.22) return false
  }
  return true
}

function isConvex(ring) {
  let sign = 0
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const c = ring[(i + 2) % ring.length]
    const cross = (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x)
    if (Math.abs(cross) < 1e-6) continue
    const s = Math.sign(cross)
    if (sign && s !== sign) return false
    sign = s
  }
  return true
}

function newellNormal(pts) {
  let nx = 0
  let ny = 0
  let nz = 0
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    nx += (a[1] - b[1]) * (a[2] + b[2])
    ny += (a[2] - b[2]) * (a[0] + b[0])
    nz += (a[0] - b[0]) * (a[1] + b[1])
  }
  const l = Math.hypot(nx, ny, nz) || 1
  return [nx / l, ny / l, nz / l]
}

function shade(rgb, n) {
  const d = Math.max(0, n[0] * SUN[0] + n[1] * SUN[1] + n[2] * SUN[2])
  const k = 0.52 + 0.55 * d
  return [clamp(rgb[0] * k, 0, 255), clamp(rgb[1] * k, 0, 255), clamp(rgb[2] * k, 0, 255)]
}

function parseColor(value) {
  if (!value) return null
  const text = String(value).trim().toLowerCase()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text)
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1]
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
  }
  return NAMED_COLORS[text] || null
}

// Joins the member ways of a multipolygon into closed outer rings (lat/lon points).
function assembleRings(members) {
  const pieces = members
    .filter((m) => m.type === 'way' && m.role !== 'inner' && Array.isArray(m.geometry) && m.geometry.length > 1)
    .map((m) => m.geometry.slice())
  const same = (a, b) => Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lon - b.lon) < 1e-7
  const rings = []
  while (pieces.length) {
    let ring = pieces.shift()
    let guard = 0
    while (!same(ring[0], ring[ring.length - 1]) && guard < 500) {
      guard += 1
      const end = ring[ring.length - 1]
      const index = pieces.findIndex((p) => same(p[0], end) || same(p[p.length - 1], end))
      if (index < 0) break
      const next = pieces.splice(index, 1)[0]
      ring = ring.concat(same(next[0], end) ? next.slice(1) : next.reverse().slice(1))
    }
    if (ring.length >= 4 && same(ring[0], ring[ring.length - 1])) rings.push(ring)
  }
  return rings
}

/* ------------------------------------------------------------------ spatial grid */

// A polyline resampled every `step` metres (ends kept).
function resamplePath(pts, step) {
  const out = [{ x: pts[0].x, z: pts[0].z }]
  let carry = 0
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i]
    const b = pts[i + 1]
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    if (len < 1e-6) continue
    let t = step - carry
    while (t < len) { out.push({ x: a.x + (b.x - a.x) * (t / len), z: a.z + (b.z - a.z) * (t / len) }); t += step }
    carry = len - (t - step)
  }
  const e = pts[pts.length - 1]
  const l = out[out.length - 1]
  if (Math.hypot(e.x - l.x, e.z - l.z) > step * 0.3) out.push({ x: e.x, z: e.z })
  else out[out.length - 1] = { x: e.x, z: e.z }
  return out
}

// Rounds the corners of a polyline: resampled every 5 m, then each point eased towards its
// neighbours `iters` times (ends fixed). A metro viaduct curves on a wide radius; the mapped way
// often turns on a single node, which drew a kink (Line 5 at Nandambakkam).
function smoothPath(pts, iters) {
  if (pts.length < 3) return pts
  let p = resamplePath(pts, 5)
  for (let k = 0; k < iters; k += 1) {
    const q = p.map((v) => ({ x: v.x, z: v.z }))
    for (let i = 1; i < p.length - 1; i += 1) {
      q[i].x = (p[i - 1].x + p[i].x * 2 + p[i + 1].x) / 4
      q[i].z = (p[i - 1].z + p[i].z * 2 + p[i + 1].z) / 4
    }
    p = q
  }
  p.forEach((v, i) => { v.s = i ? p[i - 1].s + Math.hypot(v.x - p[i - 1].x, v.z - p[i - 1].z) : 0 })
  return p
}

// which metro line a one-way way belongs to, the same for both directions
function metroLineKey(t) {
  const name = (t['name:en'] || t.name || '').replace(/\s*\([^)]*\)\s*$/, '')
  const m = name.match(/^(.*?):\s*(.+?)\s*(?:→|->|-)\s*(.+)$/)
  return [t.network || '', t.line || t.ref || '', m ? m[1] : name, m ? [m[2], m[3]].sort().join('|') : ''].join('#')
}

class Grid {
  constructor() {
    this.cells = new Map()
    this.stamp = 0
  }

  static key(cx, cz) {
    return (cx + 30000) * 60000 + (cz + 30000)
  }

  insertBox(item, minX, minZ, maxX, maxZ) {
    const x0 = Math.floor(minX / CELL)
    const x1 = Math.floor(maxX / CELL)
    const z0 = Math.floor(minZ / CELL)
    const z1 = Math.floor(maxZ / CELL)
    for (let cx = x0; cx <= x1; cx += 1) {
      for (let cz = z0; cz <= z1; cz += 1) {
        const key = Grid.key(cx, cz)
        const list = this.cells.get(key)
        if (list) list.push(item)
        else this.cells.set(key, [item])
      }
    }
  }

  query(x, z, r) {
    const out = []
    this.stamp += 1
    const x0 = Math.floor((x - r) / CELL)
    const x1 = Math.floor((x + r) / CELL)
    const z0 = Math.floor((z - r) / CELL)
    const z1 = Math.floor((z + r) / CELL)
    for (let cx = x0; cx <= x1; cx += 1) {
      for (let cz = z0; cz <= z1; cz += 1) {
        const list = this.cells.get(Grid.key(cx, cz))
        if (!list) continue
        for (let i = 0; i < list.length; i += 1) {
          const item = list[i]
          if (item.stamp === this.stamp || item.dead) continue
          item.stamp = this.stamp
          out.push(item)
        }
      }
    }
    return out
  }
}

const tileIndex = (value) => Math.floor((value + TILE_SIZE / 2) / TILE_SIZE)

function tileBounds(tx, tz, pad = TILE_PAD) {
  const half = TILE_SIZE / 2
  return {
    minX: tx * TILE_SIZE - half - pad,
    maxX: tx * TILE_SIZE + half + pad,
    minZ: tz * TILE_SIZE - half - pad,
    maxZ: tz * TILE_SIZE + half + pad,
  }
}

/* ------------------------------------------------------------------ world */

export class DrivingWorld {
  // origin: the lat/lon at world (0, 0). Chennai uses CITY.origin (its baked buildings are keyed
  // to it); other cities with vehnicate data get their own origin. coverage: see driveCoverage.js.
  constructor(signal, origin = CITY.origin, coverage = null) {
    this.location = { lat: origin.lat, lon: origin.lon, city: CITY.name, countryCode: CITY.countryCode }
    this.signal = signal
    this.origin = {
      lat: origin.lat,
      lon: origin.lon,
      lonScale: 111320 * Math.cos((origin.lat * Math.PI) / 180),
    }
    this.home = origin.lat === CITY.origin.lat && origin.lon === CITY.origin.lon
    this.grid = {
      road: new Grid(),
      dash: new Grid(),
      building: new Grid(),
      area: new Grid(),
      coast: new Grid(),
      tree: new Grid(),
      bump: new Grid(),
      deck: new Grid(),
      marking: new Grid(),
      pothole: new Grid(),
      lamp: new Grid(),
      deckLamp: new Grid(),
      signal: new Grid(),
      pillar: new Grid(),
      barrier: new Grid(),
      sign: new Grid(),
      place: new Grid(),
      works: new Grid(), // metro rail construction zones down the middle of roads
      uturn: new Grid(), // U-turn openings: both carriageways open at the same place, the same width
      viaduct: new Grid(), // elevated metro / MRTS viaducts
      vpillar: new Grid(),
      covered: new Grid(), // real vehnicate GPS / event points: roads near them count as mapped
      hexWall: new Grid(), // glass walls along the edge of the hexagons vehnicate has data in
      defect: new Grid(), // potholes and speed breakers from the hexagons table, not yet on a road
      fill: new Grid(), // what fills empty plots by the road: compound walls, bushes, debris
      poi: new Grid(), // shops and eateries from OSM (their kind only - signboards carry no names)
      toll: new Grid(), // toll plaza carriageway (see driveTolls.js)
    }
    // a speed breaker found to sit in a junction (once the crossing road has loaded) is dropped:
    // marked dead, and left out of every search
    const bumpQuery = this.grid.bump.query.bind(this.grid.bump)
    this.grid.bump.query = (x, z, r) => bumpQuery(x, z, r).filter((b) => !b.dead)
    // (and so is a sign board found standing in a carriageway, or under a deck)
    const signQuery = this.grid.sign.query.bind(this.grid.sign)
    this.grid.sign.query = (x, z, r) => signQuery(x, z, r).filter((o) => !o.dead)
    // (and compound walls and gates taken out, like the stretch in front of your garage)
    const fillQuery = this.grid.fill.query.bind(this.grid.fill)
    this.grid.fill.query = (x, z, r) => fillQuery(x, z, r).filter((o) => !o.dead)
    this.coverage = null
    if (coverage) this.setCoverage(coverage)
    this.tileIds = new Map() // tile key -> ids of the buildings and trees it brought in
    this.tag = null
    this.seen = new Set()
    this.nodeUse = new Map() // node id -> number of road ways through it
    this.nodeMajor = new Map() // same, ignoring service roads (driveways don't open medians)
    this.nodePos = new Map()
    this.nodeRoads = new Map() // node id -> [{ road, i }], the road graph used by traffic
    this.elevatedPool = new Map()
    this.chainAsked = new Set()
    this.decksDirty = false
    this.signalClusters = []
    this.tiles = new Map()
    this.focus = { x: 0, z: 0 }
    this.running = 0
    this.focusDir = { x: 0, z: 1 }
    this.lastTile = ''
    this.spawn = null
    this.traffic = null
    this.bakedIndex = !this.home ? Promise.resolve(new Set()) : fetch(`${BAKED_URL}/index.json`)
      .then((response) => (response.ok ? response.json() : { tiles: [] }))
      .then((data) => new Set(data.tiles || []))
      .catch(() => new Set())
  }

  toWorld(point) {
    return {
      x: (point.lon - this.origin.lon) * this.origin.lonScale,
      z: (point.lat - this.origin.lat) * LAT_METERS,
    }
  }

  toLatLon(x, z) {
    return { lat: this.origin.lat + z / LAT_METERS, lon: this.origin.lon + x / this.origin.lonScale }
  }

  /* ---- vehnicate coverage: the game world is every H3 hexagon vehnicate has data in ---- */

  // Inside the explored hexagons everything is open (roads nobody has mapped yet included - the
  // HUD just says so); the hexagons with no data at all are walled off with glass.
  cellAt(x, z) {
    const { lat, lon } = this.toLatLon(x, z)
    try { return latLngToCell(lat, lon, COVERAGE_RES) } catch { return '' }
  }

  inCoverage(x, z) {
    return !this.coverage || this.coverage.cells.has(this.cellAt(x, z))
  }

  // Shops, petrol bunks and homes only exist where you can drive to them.
  reachable(x, z) {
    return !this.coverage?.cells || this.coverage.cells.has(this.cellAt(x, z))
  }

  // Each road point remembers its hexagon; out = outside the explored ones. Traffic never drives
  // to an out point (it turns round at the wall), and a road with no point inside isn't used.
  markCoverage(road) {
    const cells = this.coverage?.cells
    road.pts.forEach((p) => {
      if (!cells) { p.out = false; return }
      if (p.cell === undefined) p.cell = this.cellAt(p.x, p.z)
      p.out = !cells.has(p.cell)
    })
    road.driven = !cells || road.pts.some((p) => !p.out)
  }

  refreshCoverage() {
    // petrol bunks that were outside the driven hexagons get another look
    if (this.fuelOutside?.length) { (this.fuelPending ||= []).push(...this.fuelOutside); this.fuelOutside = [] }
    const roads = new Set()
    this.nodeRoads.forEach((list) => list.forEach(({ road }) => roads.add(road)))
    this.elevatedPool.forEach((road) => roads.add(road))
    roads.forEach((road) => this.markCoverage(road))
  }

  // Glass walls along every edge between an explored hexagon and an unexplored one, for the
  // explored hexagons in a box (world metres).
  addHexWalls(minX, minZ, maxX, maxZ) {
    if (!this.coverage) return
    const cells = this.coverage.cells
    const looked = new Set()
    for (let x = minX; x <= maxX; x += 100) {
      for (let z = minZ; z <= maxZ; z += 100) {
        const c = this.cellAt(x, z)
        if (!c || looked.has(c)) continue
        looked.add(c)
        if (cells.has(c)) this.wallCell(c)
      }
    }
  }

  wallCell(c) {
    this.walled = this.walled || new Set()
    if (this.walled.has(c)) return
    this.walled.add(c)
    const cells = this.coverage.cells
    const [clat, clon] = cellToLatLng(c)
    const centre = this.toWorld({ lat: clat, lon: clon })
    gridDisk(c, 1).forEach((nb) => {
      if (nb === c || cells.has(nb)) return
      let edge
      try { edge = directedEdgeToBoundary(cellsToDirectedEdge(c, nb)) } catch { return }
      if (!edge || edge.length < 2) return
      const a = this.toWorld({ lat: edge[0][0], lon: edge[0][1] })
      const b = this.toWorld({ lat: edge[edge.length - 1][0], lon: edge[edge.length - 1][1] })
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1
      const ux = (b.x - a.x) / len
      const uz = (b.z - a.z) / len
      const mx = (a.x + b.x) / 2
      const mz = (a.z + b.z) / 2
      // outward: away from the explored hexagon's centre
      let nx = uz
      let nz = -ux
      if ((mx - centre.x) * nx + (mz - centre.z) * nz < 0) { nx = -nx; nz = -nz }
      this.grid.hexWall.insertBox(
        { ax: a.x, az: a.z, bx: b.x, bz: b.z, mx, mz, ux, uz, nx, nz, len, inner: c, outer: nb },
        Math.min(a.x, b.x) - 1, Math.min(a.z, b.z) - 1, Math.max(a.x, b.x) + 1, Math.max(a.z, b.z) + 1,
      )
    })
  }

  // Is this wall still the edge of the map? (its outer hexagon may have been explored since)
  wallLive(wall) {
    return !!this.coverage && !this.coverage.cells.has(wall.outer)
  }

  setCoverage(coverage) {
    this.coverage = coverage
    const near = (lat, lon) => Math.abs(lat - this.origin.lat) < 0.8 && Math.abs(lon - this.origin.lon) < 0.8
    coverage.points.forEach(([lat, lon]) => {
      if (!near(lat, lon)) return
      this.addCovered(this.toWorld({ lat, lon }))
    })
    coverage.defects.forEach((d) => {
      if (!near(d.lat, d.lon)) return
      const p = this.toWorld(d)
      this.grid.defect.insertBox({ ...p, id: d.id, kind: d.kind, confidence: d.confidence }, p.x, p.z, p.x, p.z)
    })
  }

  addCovered(p) {
    if (this.grid.covered.query(p.x, p.z, 4).length) return
    this.grid.covered.insertBox({ x: p.x, z: p.z }, p.x, p.z, p.x, p.z)
  }

  // A road is in the game if vehnicate recorded it by OSM id, or real GPS/event points lie on it.
  roadDriven(road) {
    if (!this.coverage) return true
    if (this.coverage.wayIds.has(String(road.id))) return true
    const pts = road.pts
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i]
      const b = pts[i + 1]
      const r = Math.hypot(b.x - a.x, b.z - a.z) / 2 + road.half + 10
      const hit = this.grid.covered.query((a.x + b.x) / 2, (a.z + b.z) / 2, r)
        .some((c) => distToSegment(c.x, c.z, a.x, a.z, b.x, b.z) < road.half + 7)
      if (hit) return true
    }
    return false
  }

  // Short links between driven roads (slip roads, the bit across a junction) come in too, and
  // every way off a driven road into undriven land gets a "road closed" barricade.
  settleCoverage(roads) {
    // the edge of the map is the hexagon walls now: no "road closed" barricades on the roads
    if (!this.coverage || this.coverage.cells) return
    const drivenAt = (node, except) => (this.nodeRoads.get(node) || []).some((e) => e.road !== except && e.road.driven)
    roads.forEach((road) => {
      if (road.driven || road.length > 120) return
      if (drivenAt(road.first, road) && drivenAt(road.last, road)) road.driven = true
    })
    roads.forEach((road) => {
      road.pts.forEach((p, i) => {
        if (!p.node) return
        ;(this.nodeRoads.get(p.node) || []).forEach((e) => {
          if (e.road === road || e.road.driven === road.driven) return
          const closed = road.driven ? e.road : road
          const open = road.driven ? road : e.road
          this.barricade(closed, closed === road ? i : e.i, open)
        })
      })
    })
  }

  barricade(road, i, open) {
    if (!road.placed || road.elevated || road.pts.length < 2) return
    road.closedAt = road.closedAt || new Set()
    if (road.closedAt.has(i)) return
    road.closedAt.add(i)
    const p = road.pts[i]
    const dirs = []
    if (i < road.pts.length - 1) dirs.push(road.pts[i + 1])
    if (i > 0) dirs.push(road.pts[i - 1])
    dirs.forEach((q) => {
      const len = Math.hypot(q.x - p.x, q.z - p.z) || 1
      const ux = (q.x - p.x) / len
      const uz = (q.z - p.z) / len
      const d = Math.min(open.half + 2.5, len * 0.8)
      const cx = p.x + ux * d
      const cz = p.z + uz * d
      const hw = road.half + 0.3
      const ax = cx + uz * hw
      const az = cz - ux * hw
      const bx = cx - uz * hw
      const bz = cz + ux * hw
      this.grid.barrier.insertBox(
        { ax, az, bx, bz, mx: cx, mz: cz, ux: -uz, uz: ux, len: hw * 2, k: 1, closed: true, road },
        Math.min(ax, bx) - 1, Math.min(az, bz) - 1, Math.max(ax, bx) + 1, Math.max(az, bz) + 1,
      )
    })
  }

  // Can the car be at (x, z, height y)? On (or just beside) a driven road: yes.
  isDriven(x, z, y = 0) {
    if (!this.coverage || !this.hasTile(x, z)) return true
    if (this.coverage.cells) return this.inCoverage(x, z)
    let near = false
    let onRoad = false
    const check = (seg, h) => {
      if (seg.v || Math.abs(h - y) > 2) return
      const d = distToSegment(x, z, seg.ax, seg.az, seg.bx, seg.bz)
      if (d < seg.road.half + 1.2) {
        onRoad = true
        if (seg.road.driven) near = true
      } else if (seg.road.driven && d < seg.road.curb + 8) near = near || 'beside'
    }
    this.grid.road.query(x, z, 30).forEach((seg) => check(seg, 0))
    this.grid.deck.query(x, z, 30).forEach((seg) => {
      const along = clamp((x - seg.ax) * seg.ux + (z - seg.az) * seg.uz, 0, seg.len)
      check(seg, seg.ya + (seg.yb - seg.ya) * (along / seg.len))
    })
    // on an undriven road: no, even if a driven one runs close by
    if (near === 'beside' && onRoad) return false
    return Boolean(near)
  }

  // Puts the hexagons' potholes / speed breakers that lie in (x, z, r) onto their road.
  placeDefects(x, z, r) {
    this.grid.defect.query(x, z, r).forEach((d) => {
      let best = null
      let bestD = Infinity
      this.grid.road.query(d.x, d.z, 30).forEach((seg) => {
        if (seg.v) return
        const dist = distToSegment(d.x, d.z, seg.ax, seg.az, seg.bx, seg.bz) - (seg.road.driven ? 6 : 0)
        if (dist < bestD) { bestD = dist; best = seg }
      })
      if (!best || bestD > 30) return
      d.dead = true
      const seg = best
      const along = clamp((d.x - seg.ax) * seg.ux + (d.z - seg.az) * seg.uz, 0, seg.len)
      const px = seg.ax + seg.ux * along
      const pz = seg.az + seg.uz * along
      const seed = hashString(d.id)
      // speed breaker : pothole by road type - inner streets 80:20; on a main road, a highway, a
      // divided road, a flyover or a junction it is always a pothole (a speed breaker across a main
      // road reads as a stray divider lying in the traffic). Fixed per hexagon row.
      const hw = String(seg.road.hw || '').replace(/_link$/, '')
      const inner = /^(residential|living_street|service|unclassified|road)$/.test(hw)
      const bumpShare = !inner || seg.road.oneway || seg.road.elevated || seg.road.priority >= 3
        || this.nearJunction(seg.road, px, pz, 12) ? 0 : 80
      d.kind = hashString(`${d.id}:kind`) % 100 < bumpShare ? 'bump' : 'pothole'
      if (d.kind === 'bump') {
        this.addBump(px, pz, seg.ux, seg.uz, seg.road.half, seed % 3 === 0, d.id, seg.road)
        return
      }
      // the pothole sits in a wheel track of a lane, as they do; bigger with more confidence
      const lane = seg.road.oneway ? 0 : seg.road.half * 0.5
      const lateral = clamp(lane + (((seed >>> 3) % 100) / 100 - 0.5) * seg.road.half * 0.6, -seg.road.half + 0.6, seg.road.half - 0.6)
      const radius = 0.28 + (d.confidence / 100) * 0.3 + ((seed >>> 9) % 100) / 100 * 0.12
      const road = seg.road
      const s = (road.pts[seg.i]?.s || 0) + along
      this.placePothole(road, road.pts, s, -lateral, radius, seed, d.id)
    })
  }

  /* ---- tile streaming ---- */

  hasTile(x, z) {
    return this.tiles.get(`${tileIndex(x)},${tileIndex(z)}`)?.state === 'ready'
  }

  // the map within about 60 m of (x, z) has all loaded
  areaLoaded(x, z) {
    return [[0, 0], [60, 0], [-60, 0], [0, 60], [0, -60]].every(([dx, dz]) => this.hasTile(x + dx, z + dz))
  }

  boundsToLatLon(bounds) {
    return {
      south: this.origin.lat + bounds.minZ / LAT_METERS,
      north: this.origin.lat + bounds.maxZ / LAT_METERS,
      west: this.origin.lon + bounds.minX / this.origin.lonScale,
      east: this.origin.lon + bounds.maxX / this.origin.lonScale,
    }
  }

  // A tile that came from the OSM API fallback (all Overpass mirrors busy) lacks what only the
  // Overpass query brings: metro viaducts' surroundings, flyovers reaching in from neighbouring
  // tiles, toll plazas. Asked for again a little later; whatever the tile already has is skipped
  // by ingest (by OSM id), so only the missing pieces go in.
  repairTile(tx, tz, key, attempt = 0) {
    if (attempt > 5) return
    window.setTimeout(async () => {
      if (this.signal?.aborted || !this.tiles.has(key)) return
      try {
        const box = this.boundsToLatLon(tileBounds(tx, tz))
        const elements = await fetchOverpass(
          buildQuery(box, this.boundsToLatLon(tileBounds(tx, tz, BIG_PAD)), this.boundsToLatLon(tileBounds(tx, tz, 1500))),
          this.signal,
          attempt,
        )
        if (this.signal?.aborted) return
        this.tag = key
        try { this.ingest(elements) } finally { this.tag = null }
      } catch {
        if (!this.signal?.aborted) this.repairTile(tx, tz, key, attempt + 1)
      }
    }, 12000 * (attempt + 1))
  }

  async fetchElements(tx, tz, mirror = 0) {
    const box = this.boundsToLatLon(tileBounds(tx, tz))
    try {
      const elements = await fetchOverpass(
        buildQuery(box, this.boundsToLatLon(tileBounds(tx, tz, BIG_PAD)), this.boundsToLatLon(tileBounds(tx, tz, 1500))),
        this.signal,
        mirror,
      )
      this.lastSource = 'overpass'
      return elements
    } catch (overpassError) {
      if (this.signal?.aborted) throw overpassError
      try {
        const bbox = [box.west, box.south, box.east, box.north].map((v) => v.toFixed(6)).join(',')
        const xml = await fetchText(
          `${OSM_MAP_URL}?bbox=${bbox}`,
          { headers: { Accept: 'application/xml' } },
          this.signal,
          20000,
          'OpenStreetMap area data',
        )
        const elements = parseOsmXml(xml)
        this.lastSource = 'osm'
        // only this tile's own box: no bridges reaching in from round about, no place names.
        // The tile is filled in from Overpass later (repairTile)
        elements.partial = true
        return elements
      } catch (fallbackError) {
        if (this.signal?.aborted) throw fallbackError
        throw new Error(`Chennai map data could not be loaded. ${fallbackError.message}`)
      }
    }
  }

  // Mapillary's detected street furniture, put where it really stands. A real street light
  // replaces the guessed lamps around it; poles, billboards, benches, bins and traffic signs go
  // beside their road; a detected zebra crossing is painted across the road.
  // Where Mapillary has photographed (any detection marks a 25 m cell as seen), and the shop
  // signboards it found, which the shop fronts read (see shopFor).
  noteMapillary(features) {
    this.mlyCells ||= new Set()
    features.forEach((f) => {
      const p = this.toWorld(f)
      this.mlyCells.add(`${Math.floor(p.x / 25)},${Math.floor(p.z / 25)}`)
      if (f.kind === 'store') this.grid.poi.insertBox({ x: p.x, z: p.z, store: true }, p.x, p.z, p.x, p.z)
    })
  }

  addMapillary(features) {
    features.forEach((f) => {
      if (f.kind === 'store') return
      const p = this.toWorld(f)
      // the road it belongs to (nearest), and which side of it
      let seg = null
      let best = Infinity
      this.grid.road.query(p.x, p.z, 25).forEach((s) => {
        if (s.v) return
        const d = distToSegment(p.x, p.z, s.ax, s.az, s.bx, s.bz)
        if (d < best) { best = d; seg = s }
      })
      if (!seg || best > 25) return
      const along = clamp((p.x - seg.ax) * seg.ux + (p.z - seg.az) * seg.uz, 0, seg.len)
      const cx = seg.ax + seg.ux * along
      const cz = seg.az + seg.uz * along
      const lateral = (p.x - seg.ax) * seg.uz - (p.z - seg.az) * seg.ux
      const side = lateral >= 0 ? 1 : -1
      const nx = seg.uz * side // away from the road, towards the thing
      const nz = -seg.ux * side
      const road = seg.road
      if (f.kind === 'zebra') {
        if (best > road.half + 1) return
        const half = road.half
        for (let off = -half + 0.5; off < half - 0.3; off += 1) {
          const x = cx + seg.uz * off
          const z = cz - seg.ux * off
          const poly = [
            x - seg.ux * 1.5 - seg.uz * 0.25, 0.015, z - seg.uz * 1.5 + seg.ux * 0.25,
            x + seg.ux * 1.5 - seg.uz * 0.25, 0.015, z + seg.uz * 1.5 + seg.ux * 0.25,
            x + seg.ux * 1.5 + seg.uz * 0.25, 0.015, z + seg.uz * 1.5 - seg.ux * 0.25,
            x - seg.ux * 1.5 + seg.uz * 0.25, 0.015, z - seg.uz * 1.5 - seg.ux * 0.25,
          ]
          this.grid.marking.insertBox({ p: poly, x, z }, x - 3, z - 3, x + 3, z + 3)
        }
        return
      }
      // furniture stands off the carriageway, at the kerb or where it was seen beyond it
      const out = Math.max(road.half + 0.5, Math.min(Math.abs(lateral), road.curb + 1.5))
      const x = cx + nx * out
      const z = cz + nz * out
      if (f.kind === 'lamp') {
        if (this.grid.lamp.query(x, z, 3).some((l) => l.real)) return
        this.grid.lamp.query(x, z, 14).forEach((l) => { if (!l.real && l.road === road) l.dead = true })
        const lamp = { x, z, y: 0, ax: -nx, az: -nz, lit: true, twin: false, road, real: true }
        this.grid.lamp.insertBox(lamp, x - 1, z - 1, x + 1, z + 1)
        return
      }
      const item = { type: f.kind.startsWith('sign') ? 'tsign' : f.kind, sign: f.kind.slice(5), x, z, nx: -nx, nz: -nz, ux: seg.ux, uz: seg.uz, seed: hashString(`${f.lat},${f.lon}`) }
      const spacing = item.type === 'billboard' ? 8 : 1
      if (this.grid.fill.query(x, z, spacing).some((o) => o.type === item.type && Math.hypot(o.x - x, o.z - z) < spacing)) return
      this.grid.fill.insertBox(item, x - 2, z - 2, x + 2, z + 2)
    })
  }

  // A business point: petrol bunks wait for their forecourt (built once the roads are in), the
  // rest go on the poi grid for the shop fronts to claim.
  addPlacePoint(x, z, label, overture = false) {
    const size = placeSize(label)
    if (size === 3) {
      ;(this.fuelPending ||= []).push({ x, z })
      return
    }
    this.grid.poi.insertBox({ x, z, label, size, overture }, x, z, x, z)
  }

  // Shop and business points from Overture Places for one tile, onto the poi grid (category only).
  async loadPlaces(tx, tz) {
    if (!this.home) return
    if (!this.placesIndex) {
      this.placesIndex = fetch(`${PLACES_URL}/index.json`)
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => (data ? { categories: data.categories || [], tiles: new Set(data.tiles || []) } : null))
        .catch(() => null)
    }
    const index = await this.placesIndex
    const key = `${tx}_${tz}`
    if (!index || !index.tiles.has(key)) return
    try {
      const response = await fetch(`${PLACES_URL}/${key}.json`, { signal: this.signal })
      if (!response.ok) return
      const data = await response.json()
      const ox = tx * TILE_SIZE
      const oz = tz * TILE_SIZE
      for (let i = 0; i + 2 < data.length; i += 3) {
        const label = OVERTURE_LABEL[index.categories[data[i + 2]]]
        if (!label) continue
        const x = ox + data[i] / 2
        const z = oz + data[i + 1] / 2
        this.addPlacePoint(x, z, label, true)
      }
    } catch { /* no places for this tile: shop fronts get a common kind */ }
  }

  async loadBaked(tx, tz) {
    const index = await this.bakedIndex
    const key = `${tx}_${tz}`
    if (!index.has(key)) return
    try {
      const response = await fetch(`${BAKED_URL}/${key}.bin`, { signal: this.signal })
      if (!response.ok) return
      const data = new Int16Array(await response.arrayBuffer())
      const ox = tx * TILE_SIZE
      const oz = tz * TILE_SIZE
      let i = 0
      let k = 0
      this.tag = `${tx},${tz}`
      while (i + 2 < data.length) {
        const floors = data[i]
        const n = data[i + 1]
        i += 2
        const ring = []
        for (let j = 0; j < n; j += 1) {
          ring.push({ x: ox + data[i + j * 2] / 2, z: oz + data[i + j * 2 + 1] / 2 })
        }
        i += n * 2
        k += 1
        this.addBakedBuilding(`ml${key}_${k}`, ring, floors)
      }
      this.tag = null
    } catch (error) {
      this.tag = null
      if (this.signal?.aborted) throw error
    }
  }

  loadTile(tx, tz, mirror = 0) {
    const key = `${tx},${tz}`
    let tile = this.tiles.get(key)
    if (!tile) {
      tile = { tx, tz, state: 'idle', retryAt: 0, promise: null }
      this.tiles.set(key, tile)
    }
    if (tile.state === 'ready') return Promise.resolve()
    if (tile.state === 'loading') return tile.promise
    tile.state = 'loading'
    tile.promise = this.fetchElements(tx, tz, mirror)
      .then(async (elements) => {
        if (this.signal?.aborted) {
          tile.state = 'idle'
          return
        }
        if (this.coverage?.gps) {
          // real gps_data points for this tile (only once the game_coverage RPC is installed)
          try {
            const pts = await gpsPointsIn(this.boundsToLatLon(tileBounds(tx, tz, 40)))
            const before = this.coverage.cells.size
            pts.forEach(([lat, lon]) => {
              this.addCovered(this.toWorld({ lat, lon }))
              try { this.coverage.cells.add(latLngToCell(lat, lon, COVERAGE_RES)) } catch { /* bad point */ }
            })
            if (this.coverage.cells.size !== before) this.refreshCoverage()
          } catch { /* fall back to the event-based coverage */ }
        }
        // Mapillary's detections are fetched up front: its shop signboards say where the shop
        // fronts are before the buildings go up; the street furniture goes in once roads exist
        const mly = mapillaryEnabled
          ? mapillaryFeatures(this.boundsToLatLon(tileBounds(tx, tz, 0)), this.signal).catch(() => [])
          : null
        await this.loadPlaces(tx, tz)
        const features = mly ? await mly : []
        this.noteMapillary(features)
        this.tag = key
        try { this.ingest(elements) } finally { this.tag = null }
        if (elements.partial) this.repairTile(tx, tz, key)
        this.placeDefects(tx * TILE_SIZE, tz * TILE_SIZE, TILE_SIZE * 0.75)
        const wb = tileBounds(tx, tz, 250)
        this.addHexWalls(wb.minX, wb.minZ, wb.maxX, wb.maxZ)
        await this.loadBaked(tx, tz)
        if (features.length) this.addMapillary(features)
        tile.state = 'ready'
      })
      .catch((error) => {
        tile.state = 'failed'
        tile.retryAt = performance.now() + 8000
        throw error
      })
    return tile.promise
  }

  // Loads the tile under (x, z) (and neighbours if needed) and returns a spawn point on a road nearby.
  async prepareArea(x, z) {
    const tx = tileIndex(x)
    const tz = tileIndex(z)
    await this.loadTile(tx, tz)
    let spawn = this.findSpawn(x, z)
    if (!spawn) {
      const ring = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]
      // (a second go at any tile that failed: a slow phone connection drops the odd one)
      for (let pass = 0; pass < 2 && !spawn; pass += 1) {
        for (const [dx, dz] of ring) {
          if (pass && this.tiles.get(`${tx + dx},${tz + dz}`)?.state !== 'failed') continue
          try {
            await this.loadTile(tx + dx, tz + dz, pass)
          } catch (error) {
            if (this.signal?.aborted) throw error
            continue
          }
          spawn = this.findSpawn(x, z)
          if (spawn) break
        }
      }
    }
    if (!spawn) throw new Error(`No drivable roads were found at that spot. (${this.spawnReport(x, z)})`)
    return spawn
  }

  async loadInitial(spawn = CITY.spawn) {
    const start = this.toWorld(spawn)
    this.spawn = await this.prepareArea(start.x, start.z)
  }

  // Called every frame; cheap. Keeps every tile within LOAD_RADIUS of the car queued, so the
  // map is already there by the time you drive into it. Tiles load nearest first (leaning
  // towards where the car is heading), a few at a time across the Overpass mirrors.
  update(x, z, heading) {
    if (heading !== undefined) { this.focusDir.x = -Math.sin(heading); this.focusDir.z = Math.cos(heading) }
    this.focus.x = x
    this.focus.z = z
    const tx = tileIndex(x)
    const tz = tileIndex(z)
    const signature = `${tx},${tz}`
    if (signature !== this.lastTile) {
      this.lastTile = signature
      const reach = Math.ceil(LOAD_RADIUS / TILE_SIZE)
      for (let dx = -reach; dx <= reach; dx += 1) {
        for (let dz = -reach; dz <= reach; dz += 1) {
          if (Math.hypot(dx, dz) * TILE_SIZE > LOAD_RADIUS + TILE_SIZE * 0.5) continue
          const key = `${tx + dx},${tz + dz}`
          if (!this.tiles.has(key)) {
            this.tiles.set(key, { tx: tx + dx, tz: tz + dz, state: 'idle', retryAt: 0, promise: null })
          }
        }
      }
    }
    this.pump()
    this.evictFar()
    this.fillNear(x, z)
  }

  /* ---- empty plots ---- */

  // Bare land beside a road gets what it has in Chennai: a compound wall (plastered or brick,
  // posters, a gate), trees and bushes over it, and in most places some mess - rubble, sand
  // and brick heaps, weeds. Done lazily near the car, once its buildings have loaded.
  fillNear(x, z) {
    const now = performance.now()
    if (now < (this.nextFill || 0)) return
    this.nextFill = now + 300
    let budget = 24
    this.grid.road.query(x, z, 170).forEach((seg) => {
      if (budget <= 0 || seg.v || seg.filled || !this.hasTile(seg.mx, seg.mz)) return
      seg.filled = true
      budget -= 1
      if (seg.road.elevated || seg.len < 8) return
      this.fillSegment(seg)
      this.fillRev = (this.fillRev || 0) + 1 // the 3D street layer rebuilds what's near
      const g = this.garageItem
      if (g && Math.hypot(seg.mx - g.x, seg.mz - g.z) < seg.len / 2 + 40) this.clearGarageDrive()
    })
  }

  fillSegment(seg) {
    const road = seg.road
    const step = 10
    const blocked = (px, pz, r, gap = 0.8) => (
      // (against the footprint itself, not its box: a row of houses shoulder to shoulder along a
      // street at an angle would otherwise block the plot next door)
      this.grid.building.query(px, pz, r + 2).some((b) => px + r > b.minX && px - r < b.maxX && pz + r > b.minZ && pz - r < b.maxZ && (!b.ring || circleVsRing(b.ring, px, pz, r)))
      || this.grid.road.query(px, pz, 16).some((o) => !o.v && distToSegment(px, pz, o.ax, o.az, o.bx, o.bz) < o.road.curb + gap)
      || this.grid.area.query(px, pz, 1).some((a) => a.solid && pointInRing(a.ring, px, pz))
      || this.grid.works.query(px, pz, 3).length > 0
    )
    ;[-1, 1].forEach((side) => {
      // 1 = right of the segment direction, -1 = left
      const nx = seg.uz * side
      const nz = -seg.ux * side
      const wallOff = road.curb + 0.6
      const seed = hashString(`${road.id}:${seg.i}:${side}:fill`)
      // highways (trunk roads, expressways) get trees and scrub along them, no compound walls
      const highway = road.priority >= 6
      // Built-up streets: where OSM and the footprint data have no buildings along a street that
      // is in a residential or commercial area (or among other buildings), the empty frontage is
      // filled with a row of buildings of the kind that street has - shops on a main road, houses
      // behind compound walls and gates on a residential one (DrivingWorld.infillRow)
      const urban = !highway && this.urbanFrontage(seg, side, seed)
      const walled = !highway && !urban && seed % 100 < 62
      const messy = !highway && !urban && (seed >>> 7) % 100 < 70
      const plaster = (seed >>> 3) % 3 !== 0
      let runStart = null
      const flush = (s0, s1) => {
        if (urban) { this.infillRow(seg, side, s0, s1, seed, blocked); return }
        if (!walled || s1 - s0 < 6) return
        const height = 1.5 + ((seed >>> 11) % 8) / 10
        const gateAt = s1 - s0 > 18 && (seed >>> 13) % 3 === 0 ? s0 + (s1 - s0) * (0.3 + ((seed >>> 15) % 40) / 100) : -1
        // the wall line is checked every metre: it never runs across another road (one crossing
        // between the 10 m probes, or one meeting this road away from a mapped junction)
        const onRoad = (along) => {
          const px = seg.ax + seg.ux * along + nx * wallOff
          const pz = seg.az + seg.uz * along + nz * wallOff
          return this.grid.road.query(px, pz, 16).some((o) => !o.v && o.road !== road && distToSegment(px, pz, o.ax, o.az, o.bx, o.bz) < o.road.curb + 0.4)
        }
        const gateClear = gateAt > 0 && ![-2, 0, 2].some((d) => onRoad(gateAt + d))
        const pieces = []
        ;(gateAt > 0 ? [[s0, gateAt - 2], [gateAt + 2, s1]] : [[s0, s1]]).forEach(([a, b]) => {
          let start = null
          let last = a
          for (let u = a; ; u = Math.min(b, u + 1)) {
            if (!onRoad(u)) {
              if (start === null) start = u
              last = u
            } else if (start !== null) {
              pieces.push([start, last])
              start = null
            }
            if (u >= b) break
          }
          if (start !== null) pieces.push([start, last])
        })
        pieces.forEach(([a, b]) => {
          if (b - a < 1.5) return
          const ax = seg.ax + seg.ux * a + nx * wallOff
          const az = seg.az + seg.uz * a + nz * wallOff
          const bx = seg.ax + seg.ux * b + nx * wallOff
          const bz = seg.az + seg.uz * b + nz * wallOff
          const k = hashString(`${seed}:${Math.round(a)}`)
          const item = {
            type: 'wall', ax, az, bx, bz, mx: (ax + bx) / 2, mz: (az + bz) / 2, ux: seg.ux, uz: seg.uz, len: b - a, h: height,
            nx, nz, plaster, rgb: plaster ? WALL_PALETTE[k % WALL_PALETTE.length] : [150, 78, 58], poster: k % 4 === 0 ? k : 0, k, road,
          }
          this.grid.fill.insertBox(item, Math.min(ax, bx) - 1, Math.min(az, bz) - 1, Math.max(ax, bx) + 1, Math.max(az, bz) + 1)
        })
        if (gateClear) {
          const gx = seg.ax + seg.ux * gateAt + nx * wallOff
          const gz = seg.az + seg.uz * gateAt + nz * wallOff
          this.grid.fill.insertBox({ type: 'gate', x: gx, z: gz, ux: seg.ux, uz: seg.uz, h: height + 0.3, k: seed, road }, gx - 3, gz - 3, gx + 3, gz + 3)
        }
      }
      for (let s = 2; s < seg.len - 2; s += step) {
        const e = Math.min(seg.len - 2, s + step)
        const mid = (s + e) / 2
        const cx = seg.ax + seg.ux * mid
        const cz = seg.az + seg.uz * mid
        const probe = [wallOff + 2, wallOff + 7].every((o) => !blocked(cx + nx * o, cz + nz * o, 3))
        const clearJunction = !this.nearJunction(road, cx, cz, road.half + 9)
        const empty = probe && clearJunction && !blocked(cx + nx * wallOff, cz + nz * wallOff, 0.5, 0.3)
        if (empty && runStart === null) runStart = s
        if (!empty && runStart !== null) { flush(runStart, s); runStart = null }
        if (!empty) continue
        const h = hashString(`${seed}:${Math.round(s)}`)
        const at = (along, out) => ({ x: seg.ax + seg.ux * along + nx * out, z: seg.az + seg.uz * along + nz * out })
        // avenue trees along the main roads: neem, rain trees, gulmohar, the odd coconut palm
        if (road.priority >= 4 && (h >>> 2) % 100 < 55) {
          const p = urban ? at(s + 2 + (h % 6), road.curb - 0.45) : at(s + 2 + (h % 6), road.curb + 1.2 + ((h >>> 6) % 9) / 10)
          if ((urban || !blocked(p.x, p.z, 1.3, 0.6)) && !this.grid.tree.query(p.x, p.z, 7).some((t) => Math.hypot(t.x - p.x, t.z - p.z) < 6)) {
            const kind = AVENUE_TREES[(h >>> 9) % AVENUE_TREES.length]
            const big = kind === 'rain' || kind === 'neem'
            const height = kind === 'palm' ? 8 + ((h >>> 11) % 50) / 10 : (big ? 7 : 5.5) + ((h >>> 11) % 40) / 10
            const tree = { x: p.x, z: p.z, h: height, r: kind === 'palm' ? 1.8 : (big ? 2.6 : 2) + ((h >>> 3) % 9) / 8, rgb: TREE_COLORS[h % TREE_COLORS.length], tile: null, fill: true, kind }
            if (!this.deckAbove(p.x, p.z, tree.r + 1.2, tree.h + 1.2)) this.grid.tree.insertBox(tree, p.x - 3, p.z - 3, p.x + 3, p.z + 3)
          }
        }
        // inner streets are dirty: rubbish dumped along the edge here and there, and now and then a
        // proper dump - a big heap with bags and litter spread round it
        if (road.priority <= 2 && !road.unpaved) this.addGarbage(seg, side, s, h)
        if (urban) continue // the plot is built on (infillRow)
        // trees inside the plot (over the wall), bushes and weeds along it, heaps of mess
        if (h % 100 < 45) {
          const p = at(s + (h % 9), wallOff + 2.5 + ((h >>> 5) % 50) / 10)
          if (!blocked(p.x, p.z, 1.5)) {
            const height = 4 + ((h >>> 9) % 40) / 6
            const tree = { x: p.x, z: p.z, h: height, r: 1.6 + ((h >>> 3) % 11) / 7, rgb: TREE_COLORS[h % TREE_COLORS.length], tile: null, fill: true }
            if (!this.deckAbove(p.x, p.z, tree.r + 1.2, tree.h + 1.2)) this.grid.tree.insertBox(tree, p.x - 3, p.z - 3, p.x + 3, p.z + 3)
          }
        }
        const bushes = 1 + ((h >>> 12) % 3)
        for (let b = 0; b < bushes; b += 1) {
          const hb = hashString(`${h}:b${b}`)
          const inside = walled && hb % 2 === 0
          const p = at(s + (hb % 100) / 10, inside ? wallOff + 1 + ((hb >>> 4) % 30) / 10 : road.curb + 0.15 + ((hb >>> 4) % 4) / 10)
          this.grid.fill.insertBox({ type: 'bush', x: p.x, z: p.z, r: 0.4 + ((hb >>> 8) % 60) / 60, h: 0.5 + ((hb >>> 14) % 10) / 10, k: hb, road }, p.x - 2, p.z - 2, p.x + 2, p.z + 2)
        }
        if (messy && (h >>> 18) % 100 < 55) {
          const p = at(s + ((h >>> 20) % 10), road.curb + 0.3 + ((h >>> 24) % 10) / 10)
          const kinds = ['rubble', 'sand', 'bricks', 'garbage']
          this.grid.fill.insertBox({
            type: 'heap', x: p.x, z: p.z, ux: seg.ux, uz: seg.uz, kind: kinds[(h >>> 3) % kinds.length],
            r: 0.6 + ((h >>> 6) % 12) / 10, h: 0.25 + ((h >>> 10) % 6) / 10, k: h, road,
          }, p.x - 3, p.z - 3, p.x + 3, p.z + 3)
        }
      }
      if (runStart !== null) flush(runStart, seg.len - 2)
    })
  }

  // Is this side of the segment a built-up street? In a residential / commercial / retail landuse
  // area, or with other buildings around (a city street whose footprints are only partly mapped);
  // never in parks, fields, water, scrub or beside a highway.
  urbanFrontage(seg, side, seed) {
    const road = seg.road
    if (road.priority >= 6 || road.unpaved || road.hw === 'service' || road.hw === 'track') return false
    const nx = seg.uz * side
    const nz = -seg.ux * side
    const px = seg.mx + nx * (road.curb + 8)
    const pz = seg.mz + nz * (road.curb + 8)
    let landuse = null
    this.grid.area.query(px, pz, 1).forEach((a) => { if (pointInRing(a.ring, px, pz)) landuse = landuse === 'residential' || landuse === 'commercial' ? landuse : a.kind })
    if (landuse && !['residential', 'commercial', 'industrial'].includes(landuse)) return false
    // most of Chennai's streets are lined with buildings that aren't mapped yet: any sign of the
    // city nearby (a few buildings, a shop or office from the places data) counts
    const near = this.grid.building.query(px, pz, 150).length
    const places = this.grid.poi?.query(px, pz, 120).length || 0
    if (!landuse && near < 3 && places === 0) return false
    return seed % 100 < (landuse === 'commercial' || near > 25 || places > 3 ? 96 : 90)
  }

  // A row of buildings along an empty stretch [s0, s1] of a built-up street: narrow shop-houses
  // shoulder to shoulder on a main road (shops on the ground floor, two to four floors), or
  // independent houses set back behind a compound wall with a gate on a residential street. Each
  // goes up through buildFromRing like any mapped building (so it gets the same facades, shops,
  // rooftop tanks, collision and 3D details), and only where its whole footprint is clear.
  infillRow(seg, side, s0, s1, seed, blocked) {
    const road = seg.road
    if (s1 - s0 < 5) return
    const nx = seg.uz * side
    const nz = -seg.ux * side
    const shops = road.priority >= 3
    const front = road.curb + (shops ? 0.4 : 0.6)
    let rs = seed
    const rnd = () => { rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0; return rs / 4294967296 }
    const P = (along, out) => ({ x: seg.ax + seg.ux * along + nx * out, z: seg.az + seg.uz * along + nz * out })
    let t = s0
    let k = 0
    // houses here stand wall to wall: plot after plot, each house filling its width, a compound
    // wall round every plot (along the front with the gate, down both sides between the
    // neighbours, across the back)
    const wallRgb = WALL_PALETTE[Math.floor(rnd() * WALL_PALETTE.length)]
    const wallOff = road.curb + 0.6
    const onRoadAt = (q) => this.grid.road.query(q.x, q.z, 16).some((o) => !o.v && o.road !== road && distToSegment(q.x, q.z, o.ax, o.az, o.bx, o.bz) < o.road.curb + 0.3)
    // a compound wall from A to B; (nx, nz): its face towards the road / the plot it fronts
    const wallPiece = (A, B, fx, fz, height, rgb, key) => {
      const len = Math.hypot(B.x - A.x, B.z - A.z)
      if (len < 0.6 || onRoadAt(A) || onRoadAt(B) || onRoadAt({ x: (A.x + B.x) / 2, z: (A.z + B.z) / 2 })) return
      const ux = (B.x - A.x) / len
      const uz = (B.z - A.z) / len
      const item = {
        type: 'wall', ax: A.x, az: A.z, bx: B.x, bz: B.z, mx: (A.x + B.x) / 2, mz: (A.z + B.z) / 2, ux, uz, len, h: height,
        nx: fx, nz: fz, plaster: true, rgb, poster: 0, k: key, road, side: true,
      }
      this.grid.fill.insertBox(item, Math.min(A.x, B.x) - 1, Math.min(A.z, B.z) - 1, Math.max(A.x, B.x) + 1, Math.max(A.z, B.z) + 1)
    }
    let lastBack = null // the far end of the previous plot's side wall (the row's last one closes it)
    while (t < s1 - 4) {
      const w = Math.min(s1 - t, shops ? 4.5 + rnd() * 4.5 : 5.5 + rnd() * 3.5)
      if (w < 4) break
      const setback = shops ? 0 : 1.0 + rnd() * 1.2
      let depth = shops ? 9 + rnd() * 7 : 9 + rnd() * 5
      // shoulder to shoulder: only the side wall's width between one house and the next
      const a = t + (shops ? 0.15 : 0.13)
      const b = t + w - (shops ? 0.15 : 0.13)
      const clear = (d) => {
        const o0 = front + setback
        const o1 = o0 + d
        const i0 = a + 0.45
        const i1 = b - 0.45
        const probes = [[i0, o0 + 0.3], [i1, o0 + 0.3], [i0, o1 - 0.3], [i1, o1 - 0.3], [(a + b) / 2, (o0 + o1) / 2], [(a + b) / 2, o1 - 0.3]]
        return probes.every(([u, o]) => { const p = P(u, o); return !blocked(p.x, p.z, 0.4, 0.2) })
      }
      if (!clear(depth)) depth *= 0.6
      if (b - a > 3 && clear(depth)) {
        const o0 = front + setback
        const ring = [P(a, o0), P(b, o0), P(b, o0 + depth), P(a, o0 + depth)]
        const levels = shops ? 2 + Math.floor(rnd() * 3) : 1 + Math.floor(rnd() * 3)
        const id = `in${road.id}_${seg.i}_${side}_${k}`
        this.buildFromRing(id, ring, {
          building: shops ? 'retail' : 'house', 'building:levels': String(levels), infill: true, noShop: !shops,
        })
        if (!shops) {
          // the compound wall along the front of the plot, with its gate
          const gateAt = a + (b - a) * (0.25 + rnd() * 0.5)
          const height = 1.4 + rnd() * 0.5
          const pieceRgb = rnd() < 0.55 ? wallRgb : WALL_PALETTE[Math.floor(rnd() * WALL_PALETTE.length)]
          // ...down the side (between this house and the last), and across the back
          const backOff = o0 + depth + 0.5
          wallPiece(P(t, wallOff), P(t, backOff), seg.ux, seg.uz, height, pieceRgb, (seed + k * 577) >>> 0)
          wallPiece(P(t, backOff), P(t + w, backOff), -nx, -nz, height, pieceRgb, (seed + k * 389) >>> 0)
          lastBack = { u: t + w, back: backOff, height, rgb: pieceRgb, key: (seed + k * 211) >>> 0 }
          ;[[a - 0.15, gateAt - 1.6], [gateAt + 1.6, t + w]].forEach(([u0, u1]) => {
            if (u1 - u0 < 0.8) return
            const A = P(u0, wallOff)
            const B = P(u1, wallOff)
            const item = {
              type: 'wall', ax: A.x, az: A.z, bx: B.x, bz: B.z, mx: (A.x + B.x) / 2, mz: (A.z + B.z) / 2, ux: seg.ux, uz: seg.uz, len: u1 - u0, h: height,
              nx, nz, plaster: true, rgb: pieceRgb, poster: 0, k: (seed + k * 977) >>> 0, road,
            }
            this.grid.fill.insertBox(item, Math.min(A.x, B.x) - 1, Math.min(A.z, B.z) - 1, Math.max(A.x, B.x) + 1, Math.max(A.z, B.z) + 1)
          })
          const g = P(gateAt, wallOff)
          this.grid.fill.insertBox({ type: 'gate', x: g.x, z: g.z, ux: seg.ux, uz: seg.uz, h: height + 0.3, k: (seed + k * 31) >>> 0, road, width: 1.6 }, g.x - 3, g.z - 3, g.x + 3, g.z + 3)
        }
      }
      t += w
      k += 1
    }
    // the far side of the last plot
    if (lastBack && !shops) wallPiece(P(lastBack.u, wallOff), P(lastBack.u, lastBack.back), -seg.ux, -seg.uz, lastBack.height, lastBack.rgb, lastBack.key)
  }

  // Rubbish along an inner street (DrivingWorld.fillSegment, every 10 m stretch [s, s + 10] of one
  // side): a bag or a small heap at the edge every so often, litter blowing about, and on some
  // stretches a real dump - a big heap of mixed waste with bags and litter spread round it.
  addGarbage(seg, side, s, h) {
    const road = seg.road
    const nx = seg.uz * side
    const nz = -seg.ux * side
    const at = (along, out) => ({ x: seg.ax + seg.ux * along + nx * out, z: seg.az + seg.uz * along + nz * out })
    const edge = road.half + 0.15 // the gutter, at the edge of the asphalt
    let rs = (h ^ 0x9e3779b9) >>> 0
    const rnd = () => { rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0; return rs / 4294967296 }
    const free = (p, r) => !this.grid.fill.query(p.x, p.z, r + 2).some((o) => (o.type === 'gate' && Math.hypot(o.x - p.x, o.z - p.z) < 2.6 + r))
      && !this.grid.building.query(p.x, p.z, r + 2).some((b) => b.ring && circleVsRing(b.ring, p.x, p.z, r))
    const put = (item, p) => this.grid.fill.insertBox({ ...item, x: p.x, z: p.z, ux: seg.ux, uz: seg.uz, road }, p.x - 3, p.z - 3, p.x + 3, p.z + 3)
    // a dumping spot: one stretch in 9 or so (some streets have none, some several)
    const dumpy = hashString(`${road.id}:dump`) % 100
    if (rnd() < (dumpy < 30 ? 0.22 : 0.07)) {
      const c = at(s + 2 + rnd() * 6, edge + 0.6)
      if (free(c, 2)) {
        put({ type: 'heap', kind: 'garbage', r: 1.5 + rnd() * 1.2, h: 0.55 + rnd() * 0.4, k: (h + 7) >>> 0, dump: true }, c)
        for (let i = 0; i < 5 + Math.floor(rnd() * 5); i += 1) {
          const p = at(s + rnd() * 10, edge - 0.6 + rnd() * 2.6)
          put({ type: 'heap', kind: 'garbage', r: 0.35 + rnd() * 0.5, h: 0.2 + rnd() * 0.25, k: (h + i * 131) >>> 0 }, p)
        }
        for (let i = 0; i < 12; i += 1) put({ type: 'litter', k: (h + i * 977) >>> 0, r: 0.5 + rnd() }, at(s + rnd() * 10, edge - 1.2 + rnd() * 3.5))
        return
      }
    }
    // a bag or a small heap at the edge
    if (rnd() < 0.42) {
      const p = at(s + rnd() * 10, edge + 0.1 + rnd() * 0.5)
      if (free(p, 0.6)) put({ type: 'heap', kind: 'garbage', r: 0.4 + rnd() * 0.6, h: 0.22 + rnd() * 0.3, k: h >>> 1 }, p)
    }
    // litter: wrappers, cups and bags, on the edge of the road and in the gutter
    const bits = Math.floor(rnd() * 4)
    for (let i = 0; i < bits; i += 1) put({ type: 'litter', k: (h + i * 31) >>> 0, r: 0.4 + rnd() * 0.8 }, at(s + rnd() * 10, edge - 0.9 + rnd() * 1.4))
  }

  // Drops the buildings and trees of tiles more than EVICT_RADIUS away, one tile per call, so a
  // long drive doesn't keep the whole metropolitan area in memory. Roads (and what stands on
  // them) stay: they're light, and the traffic needs the road network. Coming back reloads it.
  evictFar() {
    const now = performance.now()
    if (now < (this.nextEvict || 0)) return
    this.nextEvict = now + 250
    for (const [key, tile] of this.tiles) {
      if (tile.state !== 'ready') continue
      const d = Math.hypot(tile.tx * TILE_SIZE - this.focus.x, tile.tz * TILE_SIZE - this.focus.z)
      if (d < EVICT_RADIUS) continue
      const b = tileBounds(tile.tx, tile.tz, 250)
      ;[this.grid.building, this.grid.tree].forEach((grid) => {
        for (let cx = Math.floor(b.minX / CELL); cx <= Math.floor(b.maxX / CELL); cx += 1) {
          for (let cz = Math.floor(b.minZ / CELL); cz <= Math.floor(b.maxZ / CELL); cz += 1) {
            const cellKey = Grid.key(cx, cz)
            const list = grid.cells.get(cellKey)
            if (!list) continue
            const kept = list.filter((item) => item.tile !== key)
            if (kept.length) grid.cells.set(cellKey, kept)
            else grid.cells.delete(cellKey)
          }
        }
      })
      ;(this.tileIds.get(key) || []).forEach((id) => this.seen.delete(id))
      this.tileIds.delete(key)
      this.tiles.delete(key)
      this.lastTile = '' // so the tile is queued again if the car comes back within range
      return
    }
  }

  pump() {
    if (this.running >= LOAD_SLOTS || this.signal?.aborted) return
    const now = performance.now()
    if (now < (this.nextPump || 0)) return
    this.nextPump = now + 120
    const wanted = []
    this.tiles.forEach((tile) => {
      if (!(tile.state === 'idle' || (tile.state === 'failed' && now >= tile.retryAt))) return
      const vx = tile.tx * TILE_SIZE - this.focus.x
      const vz = tile.tz * TILE_SIZE - this.focus.z
      const d = Math.hypot(vx, vz)
      if (d > LOAD_RADIUS + TILE_SIZE) return
      // tiles ahead count as up to 40% nearer than tiles behind
      const ahead = d > 1 ? (vx * this.focusDir.x + vz * this.focusDir.z) / d : 0
      wanted.push([d * (1 - 0.2 * ahead), tile])
    })
    wanted.sort((a, b) => a[0] - b[0])
    for (const [, tile] of wanted) {
      if (this.running >= LOAD_SLOTS) break
      this.running += 1
      this.slot = ((this.slot || 0) + 1) % OVERPASS_URLS.length
      this.loadTile(tile.tx, tile.tz, this.slot)
        .catch(() => {})
        .finally(() => { this.running -= 1 })
    }
  }

  /* ---- ingestion ---- */

  // A flyover often runs past the area loaded so far, or its OSM pieces aren't all tagged so the
  // tile query catches them. Ask the OSM API for the ways at each loose deck end and add them.
  async completeChains(nodeIds) {
    const fresh = nodeIds.filter((id) => !this.chainAsked.has(id))
    if (!fresh.length) return
    fresh.forEach((id) => this.chainAsked.add(id))
    this.chainQueue = (this.chainQueue || Promise.resolve()).then(async () => {
      for (const nodeId of fresh) {
        if (this.signal?.aborted) return
        try {
          const id = String(nodeId).replace(/^n/, '')
          const list = await fetchJson(`${OSM_API}/node/${id}/ways.json`, {}, this.signal, 12000, 'OpenStreetMap')
          const wanted = (list.elements || []).filter((w) => w.tags?.highway && !this.seen.has(`w${w.id}`))
          for (const way of wanted) {
            const full = await fetchJson(`${OSM_API}/way/${way.id}/full.json`, {}, this.signal, 12000, 'OpenStreetMap')
            const byId = new Map((full.elements || []).filter((e) => e.type === 'node').map((e) => [e.id, e]))
            const w = (full.elements || []).find((e) => e.type === 'way' && e.id === way.id)
            if (!w) continue
            const geometry = w.nodes.map((n) => byId.get(n)).filter(Boolean).map((n) => ({ lat: n.lat, lon: n.lon }))
            if (geometry.length !== w.nodes.length) continue
            this.ingest([{ type: 'way', id: w.id, tags: w.tags, nodes: w.nodes, geometry }])
          }
        } catch {
          // a failed lookup just leaves that deck end up; the next tile load can still fill it
          if (this.signal?.aborted) return
        }
      }
    })
    return this.chainQueue
  }

  ingest(elements) {
    elements.forEach((element) => {
      // Overpass gives numeric ids, the XML fallback strings: key every node map by string
      if (Array.isArray(element.nodes)) element.nodes = element.nodes.map(String)
      if (element.type === 'node') element.id = String(element.id)
    })
    // toll plazas first: their own lane roads are left out as they come in
    noteTollPoints(this, elements)
    const ways = []
    const nodes = []
    const relations = []
    elements.forEach((element) => {
      if (!element.tags) return
      const id = `${element.type[0]}${element.id}`
      if (this.seen.has(id)) return
      this.seen.add(id)
      if (this.tag && (element.tags.building || element.tags.natural === 'tree')) {
        const list = this.tileIds.get(this.tag)
        if (list) list.push(id)
        else this.tileIds.set(this.tag, [id])
      }
      if (element.type === 'way' && Array.isArray(element.geometry) && element.geometry.length >= 2) ways.push(element)
      else if (element.type === 'node') nodes.push(element)
      else if (element.type === 'relation' && Array.isArray(element.members)) relations.push(element)
    })

    // shop and eatery points first, so the shop fronts built from this tile can take their kind
    nodes.forEach((node) => {
      const label = (node.tags.shop || node.tags.amenity) ? poiLabel(node.tags) : null
      if (!label) return
      const p = this.toWorld(node)
      this.addPlacePoint(p.x, p.z, label)
    })

    // junction bookkeeping; nodes that only now become junctions open up medians laid earlier
    const newJunctions = []
    const newShared = [] // nodes now shared by two ways: kerbs (and their paint) break there
    ways.forEach((way) => {
      if (!way.tags.highway || !ROAD_RE.test(way.tags.highway)) return
      const major = way.tags.highway !== 'service'
      ;(way.nodes || []).forEach((nodeId, i) => {
        this.nodeUse.set(nodeId, (this.nodeUse.get(nodeId) || 0) + 1)
        if (this.nodeUse.get(nodeId) === 2) newShared.push(nodeId)
        if (!this.nodePos.has(nodeId) && way.geometry[i]) this.nodePos.set(nodeId, this.toWorld(way.geometry[i]))
        if (major) {
          const count = (this.nodeMajor.get(nodeId) || 0) + 1
          this.nodeMajor.set(nodeId, count)
          if (count === 2) newJunctions.push(nodeId)
        }
      })
    })
    newShared.forEach((nodeId) => {
      const p = this.nodePos.get(nodeId)
      if (!p) return
      this.grid.road.query(p.x, p.z, 40).forEach((seg) => { seg.kerb = undefined; seg.deco = undefined })
    })

    const roads = []
    ways.forEach((way) => {
      if (!way.tags.highway) return
      const road = this.addRoad(way)
      if (road) roads.push(road)
      // a ground road reaching a deck end that was left hanging lets that end come down
      if (road && this.danglingEnds?.size && (way.nodes || []).some((n) => this.danglingEnds.has(n))) this.decksDirty = true
      // a major road arriving at a bridge end may be the start of that bridge's approach ramp
      else if (road && road.placed && road.priority >= 4 && this.poolNodes?.size && [road.first, road.last].some((n) => this.poolNodes.has(n))) this.decksDirty = true
    })
    this.placeFuelStations()
    this.reclearBuildings(roads)
    ways.forEach((way) => {
      if (way.tags.railway) this.addViaduct(way)
      else if (way.tags.building) this.addBuilding(way)
      else if (way.tags.natural === 'coastline') this.addCoast(way)
      else if (!way.tags.highway) this.addArea(way)
    })
    relations.forEach((rel) => this.addWaterRelation(rel))
    nodes.forEach((node) => {
      if (node.tags.natural === 'tree') this.addTree(node)
      else if (!this.coverage && /^(bump|hump|table|cushion)$/.test(node.tags.traffic_calming || '')) this.addCalming(node)
      else if (node.tags.highway === 'traffic_signals') this.addSignal(node)
      else if (node.tags.place) this.addPlace(node)
    })

    this.openJunctions(newJunctions)
    this.settleCoverage(roads)
    this.clearLampsOffRoads(roads)
    this.resolveMetroPairs()
    this.addMedians(roads)
    // a deck end left up for its next piece: once the map round it has loaded, it comes down
    if (!this.decksDirty && this.danglingEnds?.size) {
      for (const node of this.danglingEnds) {
        const p = this.nodePos.get(node)
        if (p && this.areaLoaded(p.x, p.z)) { this.decksDirty = true; break }
      }
    }
    if (this.decksDirty) {
      this.rebuildDecks()
      // ramps that moved may now cover (or leave) a kerb line
      for (const list of this.grid.road.cells.values()) list.forEach((o) => { o.kerbGaps = undefined })
    } else if (this.elevatedPool.size) {
      this.loadStamp = (this.loadStamp || 0) + 1
      this.clearUnderDecks()
    }
    // (after the decks: a ramp's foot is only known once they are laid)
    this.pruneMedians(roads)
    // roads that load now may cross an older speed breaker: those in a junction go
    roads.forEach((road) => road.segs?.forEach((seg) => {
      this.grid.bump.query(seg.mx, seg.mz, seg.len / 2 + road.half + 30).forEach((b) => {
        if (b.road && !this.bumpClear(b.x, b.z, b.road)) b.dead = true
      })
      // ...and no sign board is left standing out in a carriageway (a U-turn board only stands
      // on the end of a real median)
      this.grid.sign.query(seg.mx, seg.mz, seg.len / 2 + road.half + 30).forEach((o) => {
        if (!o.dead && !this.signClear(o)) { o.dead = true; this.fillRev = (this.fillRev || 0) + 1 }
      })
    }))
    this.clearGarageDrive() // (walls that loaded just now in front of your garage)
    buildTollPlazas(this)
    this.revision = (this.revision || 0) + 1 // tells the 3D ground layer to rebuild
  }

  addRoad(way) {
    const t = way.tags
    if (!ROAD_RE.test(t.highway)) return null
    if ((t.tunnel && t.tunnel !== 'no') || t.area === 'yes') return null
    const style = ROAD_STYLE[t.highway]

    let pts = []
    way.geometry.forEach((g, i) => {
      const p = this.toWorld(g)
      const prev = pts[pts.length - 1]
      if (!prev || Math.hypot(p.x - prev.x, p.z - prev.z) > 0.2) pts.push({ x: p.x, z: p.z, y: 0, node: way.nodes?.[i] })
    })
    if (pts.length < 2) return null

    const bridge = Boolean(t.bridge && t.bridge !== 'no' && t.bridge !== 'culvert')
    const layer = num(t.layer)
    const layered = !bridge && ((Number.isFinite(layer) && layer >= 1) || t.embankment === 'yes')
    if (bridge || layered) {
      // decks are drawn as short straight pieces; 4 m pieces keep the vertical profile smooth
      const dense = []
      for (let i = 0; i < pts.length; i += 1) {
        const p = pts[i]
        dense.push(p)
        if (i === pts.length - 1) break
        const q = pts[i + 1]
        const pieces = Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / 4)
        for (let k = 1; k < pieces; k += 1) {
          const f = k / pieces
          dense.push({ x: p.x + (q.x - p.x) * f, z: p.z + (q.z - p.z) * f, y: 0 })
        }
      }
      pts = dense
    }

    let length = 0
    pts.forEach((p, i) => {
      if (i) length += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z)
      p.s = length
    })

    const tagged = num(t.width)
    const lanes = num(t.lanes)
    const unpaved = UNPAVED_RE.test(t.surface || '')
    const oneway = t.oneway === 'yes' || t.oneway === '-1' || t.junction === 'roundabout' || t.highway === 'motorway'
    // the mapped width when there is one, else 3 m per mapped lane (plus a little edge), else
    // the usual width for this kind of road in Chennai
    let width = oneway ? style.ow : style.w
    if (Number.isFinite(tagged) && tagged >= 2.5 && tagged <= 30) width = tagged
    else if (Number.isFinite(lanes) && lanes >= 1) width = clamp(lanes * 3 + 0.6, 3.2, 24)

    const road = {
      id: way.id,
      hw: t.highway,
      name: t.name || t['name:en'] || '',
      nameTa: t['name:ta'] || '',
      ref: t.ref || '',
      smoothness: t.smoothness || '',
      lanes: Number.isFinite(lanes) ? lanes : 0,
      sized: (Number.isFinite(tagged) && tagged >= 2.5 && tagged <= 30) || (Number.isFinite(lanes) && lanes >= 1),
      layer: Number.isFinite(layer) ? layer : 0,
      width,
      half: width / 2,
      walk: style.walk,
      curb: width / 2 + style.walk,
      priority: style.p,
      oneway,
      reverse: t.oneway === '-1',
      unpaved,
      bridge,
      elevated: false,
      candidate: layered,
      placed: false,
      registered: false,
      pts,
      length,
      first: way.nodes?.[0],
      last: way.nodes?.[way.nodes.length - 1],
      segs: [],
      unpaired: [],
      walkRgb: [182, 178, 168],
      asphaltRgb: unpaved ? [168, 150, 120] : style.p >= 5 ? [43, 48, 50] : [52, 57, 58],
      toll: t.toll === 'yes',
    }
    // a toll plaza's lanes as mapped (one link road each): the plaza is laid out properly instead
    if (isPlazaLink(this, road)) return null
    // Tar roads are a dusty mid grey in Chennai, freshly relaid stretches near black; many lanes
    // and service roads are poured cement, pale grey with slab joints.
    const tone = hashString(`${way.id}:tone`) % 100
    road.cement = !unpaved && ['residential', 'service', 'living_street', 'unclassified'].includes(t.highway)
      && (t.surface === 'concrete' || (!t.surface && tone < 30))
    if (road.cement) road.asphaltRgb = [150 + (tone % 7) * 2, 148 + (tone % 7) * 2, 140 + (tone % 5) * 2]
    else if (!unpaved) {
      const fresh = tone > 86
      const base = fresh ? 58 : style.p >= 4 ? 86 : 94
      const v = (tone % 9) - 4
      road.asphaltRgb = [base + v, base + 2 + v, base + 3 + v]
    }

    road.mapped = this.roadDriven(road) // a vehnicate user has actually driven it
    this.markCoverage(road)
    if (bridge || layered) {
      // decided (and laid) together with the rest of its chain in rebuildDecks()
      this.elevatedPool.set(road.id, road)
      this.decksDirty = true
      return road
    }
    this.placeGround(road)
    return road
  }

  registerNodes(road) {
    if (road.registered) return
    road.registered = true
    road.pts.forEach((p, i) => {
      if (!p.node) return
      const list = this.nodeRoads.get(p.node)
      if (list) list.push({ road, i })
      else this.nodeRoads.set(p.node, [{ road, i }])
    })
  }

  nearJunction(road, x, z, radius = JUNCTION_GAP) {
    return road.pts.some((p) => p.node && (this.nodeMajor.get(p.node) || 0) > 1 && Math.hypot(p.x - x, p.z - z) < radius)
  }

  placeGround(road) {
    road.placed = true
    road.elevated = false
    this.registerNodes(road)
    const pts = road.pts
    const junctions = []
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i]
      const isJunction = (this.nodeUse.get(p.node) || 0) > 1
      if (isJunction) junctions.push(p)

      let disc = i === 0 || i === pts.length - 1 || isJunction
      if (!disc) {
        const a = pts[i - 1]
        const c = pts[i + 1]
        const abx = p.x - a.x
        const abz = p.z - a.z
        const bcx = c.x - p.x
        const bcz = c.z - p.z
        const l = Math.hypot(abx, abz) * Math.hypot(bcx, bcz)
        disc = l === 0 || (abx * bcx + abz * bcz) / l < 0.9995
      }
      if (disc) {
        this.grid.road.insertBox(
          { v: true, road, x: p.x, z: p.z },
          p.x - road.curb, p.z - road.curb, p.x + road.curb, p.z + road.curb,
        )
      }
      if (i === pts.length - 1) break

      const q = pts[i + 1]
      const dx = q.x - p.x
      const dz = q.z - p.z
      const len = Math.hypot(dx, dz)
      const seg = {
        road, i, ax: p.x, az: p.z, bx: q.x, bz: q.z, ux: dx / len, uz: dz / len, len,
        mx: (p.x + q.x) / 2, mz: (p.z + q.z) / 2, ya: 0, yb: 0,
      }
      road.segs.push(seg)
      this.grid.road.insertBox(
        seg,
        Math.min(p.x, q.x) - road.curb, Math.min(p.z, q.z) - road.curb,
        Math.max(p.x, q.x) + road.curb, Math.max(p.z, q.z) + road.curb,
      )
    }

    // wide two-way trunk/primary/secondary roads have a raised median down the middle
    road.centerMedian = !road.oneway && !road.unpaved && road.priority >= 4 && !/_link$/.test(road.hw)
      && (road.lanes >= 4 || road.width >= 12.5)
    // Chennai Metro phase 2 is being built down the middle of these roads
    // (a two-way road loses its middle; one carriageway of a divided road loses its median-side lane)
    const metroLine = road.priority >= 4 && !/_link$/.test(road.hw) && !road.unpaved
      && (METRO_RE.test(road.name) || hashString(`${road.id}:metro`) % 100 < 5)
    road.metro = metroLine && (road.oneway ? road.width >= 7 : road.width >= 9.5)
    if (road.metro) {
      if (road.oneway) road.metroRight = 2.9
      else road.metroHalf = 2.1
      this.addWorks(road)
    } else if (road.centerMedian) {
      // the median: a raised strip planted with oleander and bougainvillea between black-and-white
      // kerbs on most roads, a New Jersey divider on the rest; U-turn openings every few hundred m
      const planted = hashString(`${road.name || road.id}:median`) % 100 < 70
      this.addUturns(road)
      road.segs.forEach((seg) => {
        for (let s = 0; s < seg.len - 0.5; s += PIECE) {
          const cx = seg.ax + seg.ux * (s + PIECE / 2)
          const cz = seg.az + seg.uz * (s + PIECE / 2)
          if (!this.nearJunction(road, cx, cz) && !this.uturnNear(cx, cz, seg.ux, seg.uz)) {
            this.addBarrierPiece(seg, s, Math.min(seg.len, s + PIECE), 0, null, planted ? { style: 'planted', back: 0.6, fwd: 0.6, both: true } : null)
          }
        }
      })
    } else if (!road.oneway && road.width >= 5.5 && !road.unpaved && road.hw !== 'service' && road.hw !== 'living_street') {
      this.addDashes(road, pts, junctions, null)
    }
    this.addLamps(road, pts, this.grid.lamp)
    // with vehnicate data, potholes and speed breakers are only the real ones (placeDefects)
    if (!this.coverage) {
      this.addPotholes(road, pts, road.length)
      if (!road.unpaved && ['residential', 'unclassified', 'tertiary', 'living_street'].includes(road.hw)) {
        this.addNaturalBumps(road, pts, road.length)
      }
    }
    this.addSigns(road)
  }

  /* ---- bridges & flyovers ---- */

  // Solves deck heights for every elevated way together, so a flyover split into many OSM ways
  // (often with different layer tags or none) becomes one smooth deck: shared ends meet at the same
  // height with zero slope, only free ends ramp down, and approach ways tagged layer/embankment
  // that hang off a bridge become its ramps.
  // Takes a ground road back off the map (it is about to become a flyover ramp): everything that
  // was laid on it goes, cars driving on it are dropped, and its points are made dense for a deck.
  unplaceGround(road) {
    const names = ['road', 'dash', 'lamp', 'pothole', 'bump', 'barrier', 'sign', 'works']
    road.segs.forEach((seg) => {
      seg.dead = true
      names.forEach((name) => {
        this.grid[name].query(seg.mx, seg.mz, seg.len / 2 + road.curb + 4).forEach((item) => { if (item.road === road) item.dead = true })
      })
    })
    road.pts.forEach((p) => {
      if (!p.node) return
      const list = this.nodeRoads.get(p.node)
      if (list) this.nodeRoads.set(p.node, list.filter((e) => e.road !== road))
    })
    if (this.traffic) {
      ;[this.traffic.vehicles, this.traffic.peds].forEach((list) => list?.forEach((agent) => { if (agent.road === road) agent.gone = true }))
    }
    const dense = []
    road.pts.forEach((p, i) => {
      dense.push(p)
      const q = road.pts[i + 1]
      if (!q) return
      const pieces = Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / 4)
      for (let k = 1; k < pieces; k += 1) dense.push({ x: p.x + (q.x - p.x) * (k / pieces), z: p.z + (q.z - p.z) * (k / pieces), y: 0 })
    })
    let length = 0
    dense.forEach((p, i) => {
      if (i) length += Math.hypot(p.x - dense[i - 1].x, p.z - dense[i - 1].z)
      p.s = length
    })
    Object.assign(road, { pts: dense, length, segs: [], placed: false, registered: false, elevated: false, promoted: true, metro: false })
    this.elevatedPool.set(road.id, road)
  }

  // Is there something under this bridge worth climbing over: another road, a railway viaduct
  // or water (a lake, a river)? Small culverts over a drain stay low.
  bridgeClears(road) {
    for (let i = 0; i < road.pts.length - 1; i += 1) {
      const a = road.pts[i]
      const b = road.pts[i + 1]
      const mx = (a.x + b.x) / 2
      const mz = (a.z + b.z) / 2
      const crossing = this.grid.road.query(mx, mz, 6).some((seg) => !seg.v && seg.road !== road && !seg.road.elevated
        && seg.road.first !== road.first && seg.road.last !== road.last && seg.road.first !== road.last && seg.road.last !== road.first
        && distToSegment(mx, mz, seg.ax, seg.az, seg.bx, seg.bz) < seg.road.half + 1)
      if (crossing) return true
      if (this.grid.area.query(mx, mz, 1).some((area) => area.kind === 'water' && pointInRing(area.ring, mx, mz))) return true
    }
    return false
  }

  // A highway bridge over a road or a lake climbs to a proper height, and the climb starts well
  // before the bridge: the ground ways leading up to it (same road, carrying straight on) become
  // its ramps, about 1 in 30, like the long approach of the Porur - Perungalathur bypass.
  promoteRamps(chainRoads, height, minPriority = 4) {
    const need = height * RAMP_RUN * 1.15
    let promotedAny = false
    const ends = []
    const inChain = new Set(chainRoads)
    chainRoads.forEach((road) => {
      ;[[road.first, road.pts[1], road.pts[0]], [road.last, road.pts[road.pts.length - 2], road.pts[road.pts.length - 1]]].forEach(([node, inner, end]) => {
        const elsewhere = (this.nodeRoads.get(node) || []).some((e) => e.road !== road && inChain.has(e.road))
        if (!elsewhere) ends.push({ node, ux: end.x - inner.x, uz: end.z - inner.z, from: road })
      })
    })
    ends.forEach((end) => {
      let node = end.node
      let ux = end.ux
      let uz = end.uz
      let got = 0
      let prev = end.from
      for (let step = 0; step < 4 && got < need; step += 1) {
        const l = Math.hypot(ux, uz) || 1
        ux /= l; uz /= l
        // a fork: another road leaves this node alongside the ramp (the lane that stays on the
        // ground and runs under the flyover, as at the MGR flyover in Porur). The climb starts
        // here; the road before the fork stays on the ground with all its lanes.
        const fork = (this.nodeRoads.get(node) || []).some(({ road, i }) => {
          if (road === prev || road.elevated || road.bridge || !road.placed || road.hw === 'service') return false
          if (i !== 0 && i !== road.pts.length - 1) return false
          const q = road.pts[i === 0 ? 1 : road.pts.length - 2]
          const p = road.pts[i]
          const dl = Math.hypot(q.x - p.x, q.z - p.z) || 1
          return (-(q.x - p.x) * ux - (q.z - p.z) * uz) / dl > Math.cos((40 * Math.PI) / 180)
        })
        if (fork) break
        let pick = null
        let pickDot = Math.cos((35 * Math.PI) / 180)
        ;(this.nodeRoads.get(node) || []).forEach(({ road, i }) => {
          if (road === prev || road.bridge || road.priority < minPriority || /_link$/.test(road.hw)) return
          if (!road.promoted && (road.elevated || !road.placed)) return
          if (i !== 0 && i !== road.pts.length - 1) return
          if (prev.ref && road.ref && prev.ref !== road.ref) return
          // the ramp never widens back into a bigger road: where lanes are added is where the
          // flyover lanes split off from the ones staying below
          if (!road.promoted && (road.width || 0) > (prev.width || 0) + 0.8) return
          const q = road.pts[i === 0 ? 1 : road.pts.length - 2]
          const p = road.pts[i]
          const dl = Math.hypot(q.x - p.x, q.z - p.z) || 1
          const dot = ((q.x - p.x) * ux + (q.z - p.z) * uz) / dl
          if (dot > pickDot) { pickDot = dot; pick = { road, i } }
        })
        if (!pick) break
        const road = pick.road
        const farNode0 = pick.i === 0 ? road.last : road.first
        if (road.promoted) {
          // already a ramp from an earlier pass: count it and carry on past it if more is needed
          const far0 = pick.i === 0 ? road.pts[road.pts.length - 1] : road.pts[0]
          const before0 = pick.i === 0 ? road.pts[road.pts.length - 2] : road.pts[1]
          ux = far0.x - before0.x
          uz = far0.z - before0.z
          got += road.length
          prev = road
          node = farNode0
          continue
        }
        // a ramp can't swallow a junction in its middle (the side street would end in a wall)
        const interior = road.pts.some((p, k) => k > 0 && k < road.pts.length - 1 && p.node && (this.nodeMajor.get(p.node) || 0) > 1)
        if (interior || road.length > 420) break
        const far = pick.i === 0 ? road.pts[road.pts.length - 1] : road.pts[0]
        const farNode = pick.i === 0 ? road.last : road.first
        const before = pick.i === 0 ? road.pts[road.pts.length - 2] : road.pts[1]
        ux = far.x - before.x
        uz = far.z - before.z
        this.unplaceGround(road)
        promotedAny = true
        got += road.length
        prev = road
        node = farNode
      }
      end.ramp = got
    })
    return { promotedAny, ramp: ends.length ? Math.min(...ends.map((e) => e.ramp || 0)) : 0 }
  }

  // Where flyover carriageways merge into one (or split from one) the map ends them at a single
  // node, and the last few metres of each swing across to it: the wider deck cut diagonally over
  // its neighbour as a wedge, walls jutting into the lanes (Kathipara). Within 40 m of such a node
  // each way now eases into the continuing road on a smooth S-curve - leaving along its own line,
  // arriving along the other's - so the decks converge gradually. Worked from the mapped points
  // each time, so it can run again on every rebuild.
  easeMerges(elevated, atNode) {
    const EASE = 40
    elevated.forEach((road) => {
      if (!road.rawPts) road.rawPts = road.pts.map((p) => ({ ...p }))
      road.pts = road.rawPts.map((p) => ({ ...p }))
    })
    elevated.forEach((road) => {
      ;[0, 1].forEach((endIdx) => {
        const node = endIdx ? road.last : road.first
        const others = (atNode.get(node) || []).filter((o) => o !== road && elevated.has(o))
        if (others.length < 2) return // a plain join of two ways, or a dead end
        const pts = endIdx ? [...road.pts].reverse() : road.pts // from the node outwards
        if (pts.length < 2) return
        // how far back along this road the curve may start (stopping short of any junction)
        let len = 0
        let k = 1
        for (; k < pts.length; k += 1) {
          const step = Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z)
          if (len + step > EASE || (pts[k].node && (this.nodeUse.get(pts[k].node) || 0) > 1 && k < pts.length - 1)) break
          len += step
        }
        if (len < 8 || k >= pts.length) return
        const P3 = pts[0]
        const P0 = pts[k]
        // this road's own direction where the curve starts (pointing at the node)
        const pb = pts[Math.min(pts.length - 1, k + 1)]
        let t0x = P0.x - pb.x
        let t0z = P0.z - pb.z
        if (pb === P0) { t0x = P3.x - P0.x; t0z = P3.z - P0.z }
        const n0 = Math.hypot(t0x, t0z) || 1
        // the continuation: the other road most in line with this one, its direction away from the node
        let best = null
        let bestDot = 0.5
        others.forEach((o) => {
          const op = o.first === node ? o.pts : [...o.pts].reverse()
          let j = 1
          while (j < op.length - 1 && Math.hypot(op[j].x - op[0].x, op[j].z - op[0].z) < 15) j += 1
          if (op.length < 2) return
          const dx = op[j].x - op[0].x
          const dz = op[j].z - op[0].z
          const nn = Math.hypot(dx, dz) || 1
          const dot = (dx * t0x + dz * t0z) / (nn * n0)
          if (dot > bestDot) { bestDot = dot; best = [dx / nn, dz / nn] }
        })
        if (!best) return
        const c = len / 3
        const P1 = { x: P0.x + (t0x / n0) * c, z: P0.z + (t0z / n0) * c }
        const P2 = { x: P3.x - best[0] * c, z: P3.z - best[1] * c }
        const n = Math.max(2, Math.ceil(len / 4))
        const curve = []
        for (let i = 1; i < n; i += 1) {
          const t = i / n
          const u = 1 - t
          curve.push({
            x: u * u * u * P0.x + 3 * u * u * t * P1.x + 3 * u * t * t * P2.x + t * t * t * P3.x,
            z: u * u * u * P0.z + 3 * u * u * t * P1.z + 3 * u * t * t * P2.z + t * t * t * P3.z,
          })
        }
        // pts runs node -> outwards: [P3, curve reversed, P0, ...rest]
        const rebuilt = [P3, ...curve.reverse(), ...pts.slice(k)]
        road.pts = endIdx ? rebuilt.reverse() : rebuilt
      })
      road.pts.forEach((p, i) => { p.s = i ? road.pts[i - 1].s + Math.hypot(p.x - road.pts[i - 1].x, p.z - road.pts[i - 1].z) : 0 })
      road.length = road.pts[road.pts.length - 1].s
    })
  }

  rebuildDecks() {
    this.decksDirty = false
    const pool = [...this.elevatedPool.values()]
    const atNode = new Map()
    const touch = (node, road) => {
      if (!node) return
      const list = atNode.get(node)
      if (list) list.push(road)
      else atNode.set(node, [road])
    }
    pool.forEach((road) => { touch(road.first, road); touch(road.last, road) })
    this.poolNodes = new Set(atNode.keys())

    const elevated = new Set(pool.filter((road) => road.bridge))
    for (let pass = 0, changed = true; changed && pass < 6; pass += 1) {
      changed = false
      pool.forEach((road) => {
        if (elevated.has(road) || road.placed) return
        const linked = [road.first, road.last].some((node) => (atNode.get(node) || []).some((other) => other !== road && elevated.has(other)))
        if (linked) { elevated.add(road); changed = true }
      })
    }
    // layered ways that don't hang off any bridge are ordinary ground roads
    pool.forEach((road) => {
      if (elevated.has(road) || road.placed) return
      this.elevatedPool.delete(road.id)
      this.placeGround(road)
    })

    this.easeMerges(elevated, atNode)

    // connected components of bridges -> a default height for chains without layer tags
    const parent = new Map()
    const find = (road) => {
      let r = road
      while (parent.get(r) !== r) r = parent.get(r)
      parent.set(road, r)
      return r
    }
    elevated.forEach((road) => parent.set(road, road))
    atNode.forEach((list) => {
      const members = list.filter((road) => elevated.has(road) && road.bridge)
      for (let i = 1; i < members.length; i += 1) parent.set(find(members[i]), find(members[0]))
    })
    const chainLength = new Map()
    elevated.forEach((road) => {
      if (!road.bridge) return
      const root = find(road)
      chainLength.set(root, (chainLength.get(root) || 0) + road.length)
    })
    // major-road bridges over a road or water: get their approach ramps (once per chain)
    const rampOf = new Map()
    const roots = new Map()
    elevated.forEach((road) => { if (road.bridge) { const r = find(road); if (!roots.has(r)) roots.set(r, []); roots.get(r).push(road) } })
    let promoted = false
    roots.forEach((members, root) => {
      // a long main-road bridge always crosses something (a railway or canal the map doesn't
      // carry as an obstacle), so it climbs properly too
      const chainLen = members.reduce((sum, road) => sum + road.length, 0)
      const longMain = chainLen >= 80 && members.some((road) => road.priority >= 4 && !/_link$/.test(road.hw))
      if (root.rampDone === undefined) root.rampDone = longMain || members.some((road) => this.bridgeClears(road)) ? 0 : -1
      if (root.rampDone < 0) return
      const main = members.filter((road) => !/_link$/.test(road.hw))
      const minPriority = Math.max(2, Math.min(4, ...(main.length ? main : members).map((road) => road.priority || 2)))
      const top = Math.max(...members.map((road) => deckTarget(road.layer)))
      const result = this.promoteRamps(members, top, minPriority)
      if (result.promotedAny) promoted = true
      rampOf.set(root, result.ramp)
    })
    if (promoted) {
      // the new ramps join the pool: lay everything out again with them
      this.decksDirty = true
      this.rebuildDecks()
      return
    }
    const deckHeight = (road) => {
      const chain = chainLength.get(find(road)) || road.length
      const ramp = rampOf.get(find(road)) || 0
      // a bridge over a road stands a full storey and a half above it (a loaded lorry plus the
      // girder), but only as high as its approaches can climb at about 1 in 25; a bridge with no
      // approach ramps has to do its climbing on the bridge itself, so short ones stay low
      if (ramp > 0) return Math.max(1.2, Math.min(deckTarget(road.layer), (ramp + chain * 0.3) / RAMP_RUN))
      const want = road.layer >= 1 ? deckTarget(road.layer) : chain > 80 ? 3.5 : 1.2
      return Math.max(0.2, Math.min(want, chain / (RAMP_RUN * 2.2)))
    }
    elevated.forEach((road) => { road.deckH = road.bridge ? deckHeight(road) : null })

    // heights at the ends of each way
    const nodeH = new Map()
    const dangling = []
    // any other road meeting it there (placed on the ground or not): a deck can't stop in mid-air
    // over a road it joins, which is how the Kathipara ramps ended 7.5 m up
    const groundAt = (node) => (this.nodeRoads.get(node) || []).some(({ road }) => (road.placed && !road.elevated) || (!elevated.has(road) && !this.elevatedPool.has(road.id)))
    atNode.forEach((list, node) => {
      const here = list.filter((road) => elevated.has(road))
      if (!here.length) return
      if (here.length === 1) {
        // an end that meets a ground road comes down to it; an end with nothing loaded yet is
        // most likely the next piece of the same flyover, so it stays up until that piece arrives
        const road = here[0]
        // ...but once the map around that end has loaded and still nothing carries on from it,
        // nothing is coming: the deck comes down there rather than end in mid-air
        const end = road.first === node ? road.pts[0] : road.pts[road.pts.length - 1]
        if (groundAt(node) || !road.bridge || this.areaLoaded(end.x, end.z)) nodeH.set(node, 0)
        else { nodeH.set(node, road.deckH); dangling.push(node) }
        return
      }
      const bridges = here.filter((road) => road.bridge)
      if (bridges.length) nodeH.set(node, bridges.reduce((sum, road) => sum + road.deckH, 0) / bridges.length)
    })
    this.danglingEnds = new Set(dangling)
    if (dangling.length) this.completeChains(dangling)
    // the ramp ways between a deck and the ground: each node gets its share of the climb by
    // distance, so a ramp made of several ways rises as one even slope (eased at both ends)
    const links = new Map()
    const link = (a, b, len) => { if (!links.has(a)) links.set(a, []); links.get(a).push({ to: b, len }) }
    elevated.forEach((road) => { if (!road.bridge) { link(road.first, road.last, road.length); link(road.last, road.first, road.length) } })
    const spread = (seed) => {
      const best = new Map(seed)
      for (let pass = 0, changed = true; changed && pass < 60; pass += 1) {
        changed = false
        links.forEach((list, node) => {
          const here = best.get(node)
          if (!here) return
          list.forEach(({ to, len }) => {
            const there = best.get(to)
            if (!there || there.d > here.d + len) { best.set(to, { d: here.d + len, h: here.h }); changed = true }
          })
        })
      }
      return best
    }
    const fromGround = spread([...links.keys()].filter((node) => nodeH.get(node) === 0 || (!nodeH.has(node) && groundAt(node) && links.get(node).length === 1)).map((node) => [node, { d: 0, h: 0 }]))
    // where a deck meets a short approach, the approach only climbs what it can at 1 in 25 and
    // the deck itself does the rest of the climb
    nodeH.forEach((h, node) => {
      const down = fromGround.get(node)
      if (h > 0.05 && down && down.d > 0) nodeH.set(node, Math.min(h, down.d / RAMP_RUN))
    })
    const fromTop = spread([...nodeH].filter(([, h]) => h > 0.05).map(([node, h]) => [node, { d: 0, h }]))
    const share = new Map()
    nodeH.forEach((h, node) => share.set(node, { f: h > 0.05 ? 1 : 0, top: h }))
    links.forEach((list, node) => {
      if (share.has(node)) return
      const up = fromTop.get(node)
      if (!up) { share.set(node, { f: 0, top: 0 }); nodeH.set(node, 0); return }
      const down = fromGround.get(node)
      const f = down ? down.d / Math.max(1, down.d + up.d) : 1
      share.set(node, { f, top: up.h })
      nodeH.set(node, up.h * smooth(f))
    })

    // along a chain of deck pieces no node may sit more than 1 in 25 above its neighbour, so a
    // climb that a short end piece can't take spreads back over the pieces behind it
    for (let pass = 0, changed = true; changed && pass < 40; pass += 1) {
      changed = false
      elevated.forEach((road) => {
        if (!road.bridge) return
        const a = nodeH.get(road.first) ?? 0
        const b = nodeH.get(road.last) ?? 0
        const most = road.length / RAMP_RUN
        if (a > b + most + 0.01) { nodeH.set(road.first, b + most); changed = true }
        else if (b > a + most + 0.01) { nodeH.set(road.last, a + most); changed = true }
      })
    }

    elevated.forEach((road) => {
      const h0 = nodeH.get(road.first) ?? 0
      const h1 = nodeH.get(road.last) ?? 0
      const L = road.length
      if (road.bridge) {
        const H = road.deckH
        // from each end the deck climbs (or settles) toward its height at 1 in 25, and holds it
        const toward = (h, d) => (h < H ? Math.min(H, h + d / RAMP_RUN) : Math.max(H, h - d / RAMP_RUN))
        road.pts.forEach((p) => {
          const d0 = toward(h0, p.s) - H
          const d1 = toward(h1, L - p.s) - H
          p.y = H + (Math.abs(d0) > Math.abs(d1) ? d0 : d1)
        })
      } else {
        const a = share.get(road.first) || { f: 0, top: h0 }
        const b = share.get(road.last) || { f: 0, top: h1 }
        const top = Math.max(a.top, b.top)
        if (top > 0.05 && !(a.f >= 1 && b.f >= 1)) {
          road.pts.forEach((p) => { const t = p.s / Math.max(L, 1); p.y = top * smooth(a.f + (b.f - a.f) * t) })
        } else {
          road.pts.forEach((p) => { p.y = h0 + (h1 - h0) * smooth(p.s / Math.max(L, 1)) })
        }
      }
    })

    this.grid.deck = new Grid()
    this.grid.pillar = new Grid()
    this.grid.deckLamp = new Grid()
    // A deck way with no lane count or width of its own takes the width of the deck it carries
    // straight on from, so a flyover doesn't drop from three lanes to one where the mapper only
    // tagged the next way (Kathipara's ramps). Only through a plain continuation (one deck way on
    // each side of the node), never at a merge; and never narrower than it was.
    for (let pass = 0, changed = true; changed && pass < 6; pass += 1) {
      changed = false
      elevated.forEach((road) => {
        if (road.sized) return
        let width = road.width
        ;[road.first, road.last].forEach((node) => {
          const others = (atNode.get(node) || []).filter((o) => o !== road && elevated.has(o))
          if (others.length === 1 && others[0].sized && others[0].width > width) width = others[0].width
        })
        if (width > road.width + 0.05) {
          road.width = width
          road.half = width / 2
          road.curb = width / 2 + road.walk
          road.sized = 'inherited'
          changed = true
        }
      })
    }
    elevated.forEach((road) => { road.deckMedian = !road.oneway && road.width >= 9 && road.priority >= 3 })
    elevated.forEach((road) => this.placeDeck(road))

    this.solveWalls(elevated)
    this.loadStamp = (this.loadStamp || 0) + 1
    this.clearUnderDecks()
    // viaduct piers that a (re)built flyover now covers move into the gap beside it
    const moved = new Set()
    elevated.forEach((road) => road.segs.forEach((seg) => {
      this.grid.vpillar.query(seg.mx, seg.mz, seg.len / 2 + road.half + 2).forEach((pier) => {
        const was = pier.x + pier.z * 1e-3
        this.settlePier(pier)
        if (pier.line && pier.x + pier.z * 1e-3 !== was) moved.add(pier.line)
      })
    }))
    moved.forEach((line) => this.layViaduct(line))
  }

  // Crash walls along each deck piece. A wall opens where this deck merges with another it
  // joins at a node; where an unconnected deck runs alongside (the other carriageway) the two
  // share one solid divider halfway between them. Two-way decks get a centre divider too.
  solveWalls(elevated) {
    const joined = (a, b) => a === b || a.first === b.first || a.first === b.last || a.last === b.first || a.last === b.last
    elevated.forEach((road) => road.segs?.forEach((seg) => {
      const half = road.half
      const wall = { '-1': { offset: half, open: false }, 1: { offset: half, open: false } }
      const hm = (seg.ya + seg.yb) / 2
      this.grid.deck.query(seg.mx, seg.mz, half * 2 + 6).forEach((o) => {
        if (o.road === road) return
        const raw = (seg.mx - o.ax) * o.ux + (seg.mz - o.az) * o.uz
        if (raw < -0.5 || raw > o.len + 0.5) return
        const t = clamp(raw, 0, o.len)
        const px = o.ax + o.ux * t
        const pz = o.az + o.uz * t
        if (Math.abs((px - seg.mx) * seg.ux + (pz - seg.mz) * seg.uz) > 3) return
        const ho = o.ya + (o.yb - o.ya) * (t / o.len)
        if (Math.abs(ho - hm) > 1.5) return
        const lateral = (px - seg.ax) * seg.uz - (pz - seg.az) * seg.ux
        if (Math.abs(lateral) < 1) {
          // two map ways drawn over the same stretch: keep only the outermost parapet each side
          ;[-1, 1].forEach((sign) => {
            const theirs = sign * lateral + o.road.half
            if (theirs > half + 0.05 || (Math.abs(theirs - half) <= 0.05 && String(o.road.id) < String(road.id))) wall[sign > 0 ? 1 : '-1'].open = true
          })
          return
        }
        if (Math.abs(lateral) > half + o.road.half + 0.5) return
        const side = wall[lateral > 0 ? 1 : '-1']
        if (joined(road, o.road)) side.open = true
        else { side.offset = Math.min(side.offset, Math.abs(lateral) / 2); side.divider = true }
      })
      // Where a slip road merges into (or splits from) a flyover the two decks overlap: the
      // ground just past this edge is still another deck at the same height, so there is no
      // parapet there - the lanes run straight on into each other.
      // Checked every metre and a half along the piece, so the wall opens just where the decks
      // overlap: a long piece only partly beside the other deck no longer leaves a stub of
      // parapet standing out into the merged lanes (Kathipara). gaps: [from, to] metres along.
      ;[-1, 1].forEach((sign) => {
        const side = wall[sign > 0 ? 1 : '-1']
        if (side.open || side.divider) return
        const coveredAt = (t) => {
          const f = seg.len > 0 ? t / seg.len : 0
          const h = seg.ya + (seg.yb - seg.ya) * f
          const bx = seg.ax + seg.ux * t + seg.uz * sign * (side.offset + 0.8)
          const bz = seg.az + seg.uz * t - seg.ux * sign * (side.offset + 0.8)
          return this.grid.deck.query(bx, bz, 4).some((o) => {
            if (o.road === road) return false
            const along = (bx - o.ax) * o.ux + (bz - o.az) * o.uz
            if (along < -0.3 || along > o.len + 0.3) return false
            const ho = o.ya + (o.yb - o.ya) * (clamp(along, 0, o.len) / o.len)
            return Math.abs(ho - h) < 1 && Math.abs((bx - o.ax) * o.uz - (bz - o.az) * o.ux) < o.road.half - 0.3
          })
        }
        const n = Math.max(2, Math.ceil(seg.len / 1.5))
        const gaps = []
        let start = null
        for (let k = 0; k <= n; k += 1) {
          const t = (seg.len * k) / n
          const c = coveredAt(t)
          if (c && start === null) start = Math.max(0, t - seg.len / n / 2)
          if (!c && start !== null) { gaps.push([start, t - seg.len / n / 2]); start = null }
        }
        if (start !== null) gaps.push([start, seg.len])
        const openLen = gaps.reduce((sum, [a, b]) => sum + (b - a), 0)
        if (openLen > seg.len * 0.9) side.open = true
        else if (openLen > 0.5) side.gaps = gaps.map(([a, b]) => [a === 0 ? -1 : a, b >= seg.len ? seg.len + 1 : b])
      })
      // the last stretch of a ramp, all but down at road level: no parapet, so the traffic coming
      // down it and the road beside it merge smoothly (the walls ran on to the ground, a kerb
      // between the lanes)
      if (Math.max(seg.ya, seg.yb) < 0.45) { wall[1].open = true; wall['-1'].open = true }
      seg.wall = wall
    }))
  }

  // Nothing of the road below may poke up through a deck: street lamps and tall trees go from
  // under the whole flyover; the median barrier and signs from under its low ends, where a ramp
  // starts in the middle of a road. Runs after every load, since new tiles bring new lamps.
  clearUnderDecks() {
    this.elevatedPool.forEach((road) => road.segs?.forEach((seg) => {
      const low = Math.min(seg.ya, seg.yb)
      if (seg.cleared === this.loadStamp) return
      seg.cleared = this.loadStamp
      // one deck's edge lamps standing in another deck's lanes (side by side or merging)
      this.grid.deckLamp.query(seg.mx, seg.mz, seg.len / 2 + seg.road.half + 1).forEach((lamp) => {
        const dx = lamp.x - seg.ax
        const dz = lamp.z - seg.az
        const along = dx * seg.ux + dz * seg.uz
        if (along < 0 || along > seg.len) return
        const h = seg.ya + (seg.yb - seg.ya) * (along / seg.len)
        const lateral = dx * seg.uz - dz * seg.ux
        const wall = seg.wall?.[lateral > 0 ? 1 : '-1']
        const edge = wall && !wall.open ? wall.offset - 0.3 : seg.road.half - 0.8
        if (Math.abs(lamp.y - h) < 1.5 && Math.abs(lateral) < edge) lamp.dead = true
      })
      if (low > 12) return
      const reach = seg.road.half + 1
      const under = (x, z, extra = 0) => {
        const dx = x - seg.ax
        const dz = z - seg.az
        const along = dx * seg.ux + dz * seg.uz
        return along >= -1 - extra && along <= seg.len + 1 + extra && Math.abs(dx * seg.uz - dz * seg.ux) < reach + extra
      }
      const r = seg.len / 2 + reach + 8
      this.grid.lamp.query(seg.mx, seg.mz, r).forEach((lamp) => { if (under(lamp.x, lamp.z)) lamp.dead = true })
      // no tree grows up through a deck, and none spreads its crown over the deck's edge
      this.grid.tree.query(seg.mx, seg.mz, r).forEach((tree) => { if (tree.h > low - 1.2 && under(tree.x, tree.z, (tree.r || 2) + 1.2)) tree.dead = true })
      if (low > 3) return
      this.grid.barrier.query(seg.mx, seg.mz, r).forEach((piece) => { if (under(piece.mx, piece.mz)) piece.dead = true })
      this.grid.sign.query(seg.mx, seg.mz, r).forEach((sign) => { if (under(sign.x, sign.z)) sign.dead = true })
    }))
  }

  // Is any deck lower than `top` within `reach` of (x, z)? Things added after the decks were
  // cleared (trees from the roadside filler) ask this before they go in.
  deckAbove(x, z, reach, top) {
    return this.grid.deck.query(x, z, reach + 30).some((seg) => {
      const dx = x - seg.ax
      const dz = z - seg.az
      const along = dx * seg.ux + dz * seg.uz
      if (along < -reach || along > seg.len + reach) return false
      if (Math.abs(dx * seg.uz - dz * seg.ux) > seg.road.half + 1 + reach) return false
      const f = Math.max(0, Math.min(1, along / seg.len))
      return seg.ya + (seg.yb - seg.ya) * f < top
    })
  }

  placeDeck(road) {
    road.elevated = true
    this.registerNodes(road)
    const pts = road.pts
    road.segs = []
    for (let i = 0; i < pts.length - 1; i += 1) {
      const p = pts[i]
      const q = pts[i + 1]
      const dx = q.x - p.x
      const dz = q.z - p.z
      const len = Math.hypot(dx, dz) || 1e-6
      const seg = {
        road, i, ax: p.x, az: p.z, bx: q.x, bz: q.z, ux: dx / len, uz: dz / len, len,
        mx: (p.x + q.x) / 2, mz: (p.z + q.z) / 2, ya: p.y, yb: q.y, dashes: [], pillar: null,
      }
      road.segs.push(seg)
      this.grid.deck.insertBox(
        seg,
        Math.min(p.x, q.x) - road.curb, Math.min(p.z, q.z) - road.curb,
        Math.max(p.x, q.x) + road.curb, Math.max(p.z, q.z) + road.curb,
      )
    }
    // concrete piers under the deck every ~20 m wherever it is high enough
    road.segs.forEach((seg, i) => {
      const sp = Math.ceil(pts[i].s / 20) * 20
      if (sp < pts[i].s || sp >= pts[i + 1].s) return
      const f = (sp - pts[i].s) / (pts[i + 1].s - pts[i].s)
      const y = seg.ya + (seg.yb - seg.ya) * f
      if (y < 2.2) return
      const x = seg.ax + (seg.bx - seg.ax) * f
      const z = seg.az + (seg.bz - seg.az) * f
      seg.pillar = { x, z, y }
      this.grid.pillar.insertBox({ x, z, y }, x - 1, z - 1, x + 1, z + 1)
    })
    this.addDeckMarkings(road)
    this.addLamps(road, pts, this.grid.deckLamp)
    this.clearUnderDeck(road)
  }

  // Nothing stands inside a flyover: a building whose footprint reaches under the deck (traced
  // from another source, or put up before the flyover's own tile came in) gives way to it.
  clearUnderDeck(road) {
    road.segs.forEach((seg) => {
      if (Math.max(seg.ya, seg.yb) < 0.6) return
      const reach = road.half + 0.5
      this.grid.building.query(seg.mx, seg.mz, seg.len / 2 + reach + 20).forEach((b) => {
        if (b.dead || b.src?.fuelKiosk) return
        if (this.ringHitsSeg(b.ring, seg, reach)) b.dead = true
      })
    })
  }

  // a footprint with a corner under the deck piece, or an edge crossing it
  ringHitsSeg(ring, seg, reach) {
    let cx = 0
    let cz = 0
    ring.forEach((p) => { cx += p.x / ring.length; cz += p.z / ring.length })
    if (distToSegment(cx, cz, seg.ax, seg.az, seg.bx, seg.bz) < reach) return true
    return ring.some((p, i) => {
      const q = ring[(i + 1) % ring.length]
      const n = Math.max(2, Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / 3))
      for (let k = 0; k <= n; k += 1) {
        const x = p.x + (q.x - p.x) * k / n
        const z = p.z + (q.z - p.z) * k / n
        if (distToSegment(x, z, seg.ax, seg.az, seg.bx, seg.bz) < reach) return true
      }
      return false
    })
  }

  // Would a building with this footprint stand inside a flyover (one already in place)? Buildings
  // from tiles loaded after the flyover's own (and the baked footprints) are checked here.
  ringUnderDeck(ring) {
    let cx = 0
    let cz = 0
    let r = 0
    ring.forEach((p) => { cx += p.x / ring.length; cz += p.z / ring.length })
    ring.forEach((p) => { r = Math.max(r, Math.hypot(p.x - cx, p.z - cz)) })
    return this.grid.deck.query(cx, cz, r + 20).some((seg) => Math.max(seg.ya, seg.yb) >= 0.6
      && this.ringHitsSeg(ring, seg, seg.road.half + 0.5))
  }

  // Lane markings on a deck, as on the road below: solid white edge lines, dashed lines between
  // lanes (3 m on, 6 m off) and, on a two-way deck, solid lines either side of the divider (or a
  // dashed centre line on a narrow one). Painted per 4 m piece, following the deck's height.
  addDeckMarkings(road) {
    if (road.unpaved || road.hw === 'service') return
    const half = road.half
    const lines = [] // [offset, dashed]
    const edge = half - 0.3
    lines.push([edge, false], [-edge, false])
    const laneW = 3.1
    if (road.oneway) {
      const n = Math.max(1, Math.round(road.width / laneW))
      for (let k = 1; k < n; k += 1) lines.push([-half + (road.width * k) / n, true])
    } else if (road.deckMedian) {
      lines.push([0.45, false], [-0.45, false])
      const n = Math.max(1, Math.round((half - 0.45) / laneW))
      for (let k = 1; k < n; k += 1) {
        const off = 0.45 + ((half - 0.45) * k) / n
        lines.push([off, true], [-off, true])
      }
    } else if (road.width >= 5.5) {
      lines.push([0, true])
    }
    const w = 0.07
    road.segs.forEach((seg) => {
      const s0 = road.pts[seg.i].s
      const nx = seg.uz
      const nz = -seg.ux
      const quad = (u0, u1, off) => {
        const ya = seg.ya + (seg.yb - seg.ya) * (u0 / seg.len) + 0.02
        const yb = seg.ya + (seg.yb - seg.ya) * (u1 / seg.len) + 0.02
        return [
          seg.ax + seg.ux * u0 + nx * (off - w), ya, seg.az + seg.uz * u0 + nz * (off - w),
          seg.ax + seg.ux * u1 + nx * (off - w), yb, seg.az + seg.uz * u1 + nz * (off - w),
          seg.ax + seg.ux * u1 + nx * (off + w), yb, seg.az + seg.uz * u1 + nz * (off + w),
          seg.ax + seg.ux * u0 + nx * (off + w), ya, seg.az + seg.uz * u0 + nz * (off + w),
        ]
      }
      lines.forEach(([off, dashed]) => {
        if (!dashed) { seg.dashes.push(quad(0, seg.len, off)); return }
        // dashes by distance along the road, so they run on across pieces
        let u = 0
        while (u < seg.len - 0.05) {
          const phase = (s0 + u) % 9
          if (phase < 3) {
            const end = Math.min(seg.len, u + (3 - phase))
            if (end - u > 0.2) seg.dashes.push(quad(u, end, off))
            u = end
          } else u += 9 - phase
        }
      })
    })
  }

  /* ---- road furniture ---- */

  addDashes(road, pts, junctions, segs) {
    const period = 9
    const on = 3
    const skipRadius = road.half + 3
    const halfWidth = 0.11
    let s = 0
    for (let i = 0; i < pts.length - 1; i += 1) {
      const p = pts[i]
      const q = pts[i + 1]
      const dx = q.x - p.x
      const dz = q.z - p.z
      const len = Math.hypot(dx, dz)
      if (len < 1e-6) continue
      const ux = dx / len
      const uz = dz / len
      let pos = 0
      while (pos < len - 1e-6) {
        const phase = (s + pos) % period
        if (phase < on) {
          const end = Math.min(len, pos + (on - phase))
          const x1 = p.x + ux * pos
          const z1 = p.z + uz * pos
          const x2 = p.x + ux * end
          const z2 = p.z + uz * end
          const mx = (x1 + x2) / 2
          const mz = (z1 + z2) / 2
          if (end - pos > 0.4 && !junctions.some((j) => Math.hypot(j.x - mx, j.z - mz) < skipRadius)) {
            const nx = uz * halfWidth
            const nz = -ux * halfWidth
            const y1 = p.y + (q.y - p.y) * (pos / len) + 0.02
            const y2 = p.y + (q.y - p.y) * (end / len) + 0.02
            const poly = [x1 - nx, y1, z1 - nz, x2 - nx, y2, z2 - nz, x2 + nx, y2, z2 + nz, x1 + nx, y1, z1 + nz]
            if (segs) segs[i].dashes.push(poly)
            else {
              this.grid.dash.insertBox(
                { p: poly, x: mx, z: mz, road },
                Math.min(x1, x2) - 1, Math.min(z1, z2) - 1, Math.max(x1, x2) + 1, Math.max(z1, z2) + 1,
              )
            }
          }
          pos = end
        } else {
          pos = Math.min(len, pos + (period - phase))
        }
      }
      s += len
    }
  }

  // Street lamps (solid). Major roads are lit at night; most small streets are not (poles stay, lamps are off).
  addLamps(road, pts, grid) {
    if (road.unpaved) return
    const priority = road.priority
    const litWay = priority >= 3 || hashString(`${road.id}:lit`) % 100 < (priority === 2 ? 40 : 15)
    if (priority < 2 && !litWay) return
    const spacing = priority >= 5 ? 32 : priority >= 3 ? 36 : 42
    let next = ((hashString(road.id) % 1000) / 1000) * spacing
    let side = 1
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i]
      const b = pts[i + 1]
      const len = b.s - a.s
      if (len <= 0) continue
      const ux = (b.x - a.x) / len
      const uz = (b.z - a.z) / len
      while (next < b.s) {
        const f = (next - a.s) / len
        const cx = a.x + (b.x - a.x) * f
        const cz = a.z + (b.z - a.z) * f
        const y = a.y + (b.y - a.y) * f
        const rx = uz
        const rz = -ux
        // on a road with a centre median the lamps stand on the median itself
        const median = road.centerMedian && !road.metro
        const offset = median ? 0 : road.elevated ? road.half - 0.4 : road.half + 0.9
        const lamp = {
          x: cx + rx * offset * side,
          z: cz + rz * offset * side,
          y,
          ax: median ? rx * side : -rx * side,
          az: median ? rz * side : -rz * side,
          lit: litWay && hashString(`${road.id}:${Math.round(next)}`) % 100 >= 6,
          twin: median,
          road,
        }
        side = -side
        next += spacing
        if (!road.elevated) {
          // keep lamps out of junction mouths and off other carriageways
          if (this.nearJunction(road, lamp.x, lamp.z, road.half + 7)) continue
          if (!median && this.isOnRoad(lamp.x, lamp.z, 0.4)) continue
        }
        grid.insertBox(lamp, lamp.x - 1, lamp.z - 1, lamp.x + 1, lamp.z + 1)
      }
    }
  }

  // Street name boards at junctions (bilingual, like Chennai's): one per named road per junction.
  addSigns(road) {
    if (!road.name || road.priority < 2 || road.length < 30) return
    road.pts.forEach((p, i) => {
      if (!p.node || (this.nodeMajor.get(p.node) || 0) < 2) return
      const dir = i < road.pts.length - 1 ? 1 : -1
      const q = road.pts[i + dir]
      if (!q) return
      const len = Math.hypot(q.x - p.x, q.z - p.z)
      if (len < 9) return
      const ux = ((q.x - p.x) / len) * dir
      const uz = ((q.z - p.z) / len) * dir
      const side = hashString(`${road.id}:${p.node}`) % 2 ? 1 : -1
      const back = 9 * dir
      const off = (road.half + road.walk * 0.6 + 0.3) * side
      const x = p.x + ux * back + uz * off
      const z = p.z + uz * back - ux * off
      if (this.grid.sign.query(x, z, 30).some((sign) => sign.name === road.name)) return
      if (this.isOnRoad(x, z, 0.2)) return
      this.grid.sign.insertBox({ x, z, ux, uz, name: road.name, nameTa: road.nameTa, road }, x - 2, z - 2, x + 2, z + 2)
    })
  }

  // style (optional): { style: 'planted', back, fwd, both } - a raised planted median instead of a
  // concrete divider: from the piece's line it runs back (towards its own carriageway) and fwd
  // (towards the middle, where the other carriageway's half takes over); both = symmetric.
  addBarrierPiece(seg, s0, s1, offset, partner = null, style = null) {
    if (s1 - s0 < 0.8) return
    const nx = seg.uz
    const nz = -seg.ux
    const ax = seg.ax + seg.ux * s0 + nx * offset
    const az = seg.az + seg.uz * s0 + nz * offset
    const bx = seg.ax + seg.ux * s1 + nx * offset
    const bz = seg.az + seg.uz * s1 + nz * offset
    const mx = (ax + bx) / 2
    const mz = (az + bz) / 2
    // don't wall off another road that merely passes close by (slip roads, crossings without a node)
    const blocked = this.grid.road.query(mx, mz, 16).some((other) => (
      !other.v && other.road !== seg.road && other.road !== partner
      && distToSegment(mx, mz, other.ax, other.az, other.bx, other.bz) < other.road.half - 0.3
    ))
    if (blocked) return
    // both carriageways of a dual road lay a divider along their inner edge; where the two land
    // on the same line, one is enough (two overlapping blocks flicker)
    const twin = this.grid.barrier.query(mx, mz, 2).some((o) => !o.closed && o.road !== seg.road
      && Math.abs(o.ux * seg.ux + o.uz * seg.uz) > 0.95 && distToSegment(mx, mz, o.ax, o.az, o.bx, o.bz) < 0.7)
    if (twin) return
    const piece = {
      ax, az, bx, bz, mx, mz, ux: seg.ux, uz: seg.uz, len: s1 - s0, k: Math.round((seg.road.length + s0) / PIECE) % 2, road: seg.road,
      s: (seg.road.pts[seg.i].s || 0) + s0,
    }
    if (style) {
      // (sx, sz): across the road, from the carriageway towards the middle
      const side = offset >= 0 ? 1 : -1
      Object.assign(piece, style, { sx: nx * side, sz: nz * side })
    }
    this.grid.barrier.insertBox(piece, Math.min(ax, bx) - 1, Math.min(az, bz) - 1, Math.max(ax, bx) + 1, Math.max(az, bz) + 1)
  }

  // Dual carriageways: two one-way ways running in opposite directions side by side. Each gets a
  // barrier along its inner edge (both land on the centre line when the ways nearly touch).
  addMedians(roads) {
    const isMajorOneway = (road) => road.oneway && road.placed && !road.elevated && road.priority >= 3
      && !/_link$/.test(road.hw) && road.hw !== 'service' && road.hw !== 'motorway' && !road.unpaved
    const touched = new Set()
    roads.filter(isMajorOneway).forEach((road) => {
      this.addUturns(road)
      road.segs.forEach((seg) => {
        for (let s = 0; s < seg.len - 0.5; s += PIECE) {
          const partner = this.medianPiece(road, seg, s, isMajorOneway)
          if (!partner) road.unpaired.push([seg, s])
          else if (partner !== true) touched.add(partner)
        }
      })
    })
    // carriageways loaded earlier whose partner only arrived now
    touched.forEach((road) => {
      const pending = road.unpaired
      road.unpaired = []
      pending.forEach(([seg, s]) => {
        if (!this.medianPiece(road, seg, s, isMajorOneway)) road.unpaired.push([seg, s])
      })
    })
  }

  // Medians open up where traffic merges: no divider stones left standing in the way where a slip
  // road, a flyover ramp or a carriageway that starts or ends there joins the road (cars weave
  // across that stretch), and no short orphan stub of a median (under 16 m, a few blocks) left on
  // its own in the middle of a road.
  pruneMedians(roads) {
    // a road that loads now may run over an older road's kerb line: their kerb gaps are worked out again
    roads.forEach((road) => road.segs?.forEach((seg) => {
      this.grid.road.query(seg.mx, seg.mz, seg.len / 2 + road.half + 16).forEach((o) => { if (o.road !== road) o.kerbGaps = undefined })
    }))
    const MERGE = 30
    const kill = (piece) => { piece.dead = true }
    const merges = []
    roads.forEach((road) => {
      if (!road.segs || road.elevated) return
      // direction of a way at its point i
      const dirAt = (r, i) => {
        const a = r.pts[Math.max(0, i - 1)]
        const c = r.pts[Math.min(r.pts.length - 1, i + 1)]
        const l = Math.hypot(c.x - a.x, c.z - a.z) || 1
        return [(c.x - a.x) / l, (c.z - a.z) / l]
      }
      const isEnd = (r, i) => i === 0 || i === r.pts.length - 1
      road.pts.forEach((p, ri) => {
        const list = p.node && this.nodeRoads.get(p.node)
        if (!list || list.length < 2) return
        const merging = list.some(({ road: o, i }) => {
          if (o === road) return false
          if (/_link$/.test(o.hw) || o.elevated) return true // a slip road, a flyover ramp coming down
          // a carriageway joining (or leaving) at a shallow angle, where the other runs on through
          // (two ways that both end here are just one road split in two)
          if (isEnd(o, i) === isEnd(road, ri)) return false
          const [ux, uz] = dirAt(o, i)
          const [vx, vz] = dirAt(road, ri)
          return Math.abs(ux * vx + uz * vz) > 0.8
        })
        if (merging) merges.push(p)
      })
    })
    // the foot of every flyover ramp: traffic coming down it merges with the road there
    this.elevatedPool?.forEach((r) => {
      const segs = r.segs
      if (!segs?.length) return
      const first = segs[0]
      const last = segs[segs.length - 1]
      if (first.ya < 1) merges.push({ x: first.ax, z: first.az })
      if (last.yb < 1) merges.push({ x: last.bx, z: last.bz })
    })
    merges.forEach((p) => {
      this.grid.barrier.query(p.x, p.z, MERGE + 4).forEach((piece) => {
        if (!piece.closed && Math.hypot(piece.mx - p.x, piece.mz - p.z) < MERGE) kill(piece)
      })
    })
    // orphan stubs: chains of touching pieces shorter than 16 m (only once the map round them is in)
    const seen = new Set()
    roads.forEach((road) => road.segs?.forEach((seg) => {
      this.grid.barrier.query(seg.mx, seg.mz, seg.len / 2 + road.half + 2).forEach((start) => {
        if (start.dead || start.closed || start.road !== road || seen.has(start)) return
        const chain = [start]
        seen.add(start)
        for (let k = 0; k < chain.length && chain.length < 12; k += 1) {
          const c = chain[k]
          ;[[c.ax, c.az], [c.bx, c.bz]].forEach(([x, z]) => {
            this.grid.barrier.query(x, z, 1.5).forEach((o) => {
              if (o.dead || o.closed || seen.has(o)) return
              if (Math.hypot(o.ax - x, o.az - z) < 0.8 || Math.hypot(o.bx - x, o.bz - z) < 0.8) { seen.add(o); chain.push(o) }
            })
          })
        }
        const len = chain.reduce((sum, c) => sum + c.len, 0)
        if (len >= 16 || !chain.every((c) => this.areaLoaded(c.mx, c.mz))) return
        chain.forEach(kill)
      })
    }))
  }

  medianPiece(road, seg, s, isMajorOneway) {
    const s1 = Math.min(seg.len, s + PIECE)
    const cx = seg.ax + seg.ux * ((s + s1) / 2)
    const cz = seg.az + seg.uz * ((s + s1) / 2)
    if (this.nearJunction(road, cx, cz)) return true // an opening, not a missing partner
    if (this.uturnNear(cx, cz, seg.ux, seg.uz)) return true
    const dirA = road.reverse ? -1 : 1
    let best = null
    this.grid.road.query(cx, cz, road.half + 16).forEach((t) => {
      if (t.v || t.road === road || !isMajorOneway(t.road)) return
      const dot = seg.ux * t.ux + seg.uz * t.uz
      if (Math.abs(dot) < 0.94) return
      if (dot * dirA * (t.road.reverse ? -1 : 1) > 0) return // same direction of travel
      const along = (cx - t.ax) * t.ux + (cz - t.az) * t.uz
      if (along < -2 || along > t.len + 2) return
      const px = t.ax + t.ux * clamp(along, 0, t.len)
      const pz = t.az + t.uz * clamp(along, 0, t.len)
      const d = Math.hypot(px - cx, pz - cz)
      const gap = d - road.half - t.road.half
      if (gap < -1.5 || gap > 9) return
      if (!best || d < best.d) best = { d, gap, px, pz, road: t.road }
    })
    if (!best) return null
    const side = (best.px - cx) * seg.uz + (best.pz - cz) * -seg.ux >= 0 ? 1 : -1
    const m = Math.min(Math.max(best.gap, 0) / 2, 0.5)
    // a metre or more between the carriageways: a planted strip between kerbs fills it
    const style = best.gap >= 1 ? { style: 'planted', back: m, fwd: best.gap / 2 - m, both: false } : null
    this.addBarrierPiece(seg, s, s1, side * (road.half + m), best.road, style)
    return best.road
  }

  // A street lamp never stands in a carriageway: roads that load after a lamp was placed (the other
  // half of a dual carriageway, a slip road, a lane without a shared node) knock out any lamp of
  // another road standing on their asphalt.
  clearLampsOffRoads(roads) {
    const moved = new Set() // viaducts whose piers moved: their decks are laid again
    roads.forEach((road) => {
      if (road.elevated || !road.segs) return
      road.segs.forEach((seg) => {
        this.grid.lamp.query(seg.mx, seg.mz, seg.len / 2 + road.half + 2).forEach((lamp) => {
          if (lamp.road === road) return
          if (distToSegment(lamp.x, lamp.z, seg.ax, seg.az, seg.bx, seg.bz) < road.half + 0.45) lamp.dead = true
        })
        this.grid.vpillar.query(seg.mx, seg.mz, seg.len / 2 + road.half + 2).forEach((pier) => {
          const was = pier.x + pier.z * 1e-3
          this.settlePier(pier)
          if (pier.line && pier.x + pier.z * 1e-3 !== was) moved.add(pier.line)
        })
        // nor a compound wall or gate of the roadside filler (put up before this road loaded)
        const reach = road.curb + 0.3
        this.grid.fill?.query(seg.mx, seg.mz, seg.len / 2 + road.curb + 4).forEach((item) => {
          if (item.dead || item.road === road) return
          if (item.type === 'gate') {
            if (distToSegment(item.x, item.z, seg.ax, seg.az, seg.bx, seg.bz) < reach + 2) { item.dead = true; this.fillRev = (this.fillRev || 0) + 1 }
          } else if (item.type === 'wall') {
            const n = Math.max(1, Math.ceil(item.len))
            for (let k = 0; k <= n; k += 1) {
              const px = item.ax + (item.bx - item.ax) * k / n
              const pz = item.az + (item.bz - item.az) * k / n
              if (distToSegment(px, pz, seg.ax, seg.az, seg.bx, seg.bz) < reach) { item.dead = true; this.fillRev = (this.fillRev || 0) + 1; break }
            }
          }
        })
      })
    })
    moved.forEach((line) => this.layViaduct(line))
  }

  // Metro rail construction down the median: corrugated blue-and-white hoardings closing off the
  // middle of the road, with viaduct piers rising inside at every span and the odd crane. Open at
  // junctions so cross traffic can get through.
  addWorks(road) {
    // the fenced strip: down the middle of a two-way road, or along the right (median) edge of a
    // one-way carriageway, a little over its edge
    const hw = road.oneway ? 1.65 : road.metroHalf
    const off = road.oneway ? road.half - road.metroRight + hw : 0
    // the works leave a gap for U-turns every couple of hundred metres, with a board. The other
    // carriageway of a divided road opens at exactly the same places (whichever loads second
    // lines up with the first), so you can always swing across into the far side.
    const forced = []
    let acc = 0
    let partnerWorks = false
    road.segs.forEach((seg) => {
      const near = (o) => {
        const a = (o.x - seg.ax) * seg.ux + (o.z - seg.az) * seg.uz
        const lat = Math.abs((o.x - seg.ax) * seg.uz - (o.z - seg.az) * seg.ux)
        return Math.abs(o.ux * seg.ux + o.uz * seg.uz) > 0.9 && a >= -2 && a <= seg.len + 2 && lat < 28 ? a : null
      }
      this.grid.uturn.query(seg.mx, seg.mz, seg.len / 2 + 30).forEach((o) => { const a = near(o); if (a !== null) forced.push(acc + clamp(a, 0, seg.len)) })
      if (road.oneway && !partnerWorks) {
        partnerWorks = this.grid.works.query(seg.mx, seg.mz, seg.len / 2 + 30).some((w) => w.road !== road && near({ x: w.mx, z: w.mz, ux: w.ux, uz: w.uz }) !== null)
      }
      acc += seg.len
    })
    const gaps = [...forced]
    if (!partnerWorks) {
      for (let p = 120 + (hashString(`${road.id}:gap`) % 90); p < acc; p += 170 + (hashString(`${road.id}:gap${Math.round(p)}`) % 70)) {
        if (!forced.some((f) => Math.abs(f - p) < 90)) gaps.push(p)
      }
    }
    gaps.sort((a, b) => a - b)
    // a point on the strip at a distance along the whole road
    const stripAt = (A) => {
      let base = 0
      for (let i = 0; i < road.segs.length; i += 1) {
        const sg = road.segs[i]
        if (A <= base + sg.len || i === road.segs.length - 1) {
          const t = clamp(A - base, 0, sg.len)
          return { x: sg.ax + sg.ux * t + sg.uz * off, z: sg.az + sg.uz * t - sg.ux * off, ux: sg.ux, uz: sg.uz }
        }
        base += sg.len
      }
      return null
    }
    let gi = 0
    let along = 0
    let resumeAt = 0 // a gap that runs past the end of a stretch carries on into the next
    road.segs.forEach((seg) => {
      let s = Math.max(0, resumeAt - along)
      while (s < seg.len - 2) {
        while (gi < gaps.length && gaps[gi] - UTURN_GAP / 2 - along < s - 0.01) gi += 1 // (one that fell in a skipped stretch)
        let e = Math.min(seg.len, s + 24)
        const gapAt = gi < gaps.length ? gaps[gi] - UTURN_GAP / 2 - along : Infinity
        const gap = gapAt >= s && gapAt < e
        if (gap) e = gapAt
        const mid = (s + e) / 2
        const cx = seg.ax + seg.ux * mid
        const cz = seg.az + seg.uz * mid
        if (!this.nearJunction(road, cx, cz, JUNCTION_GAP + 5) && e - s > 3) {
          const ax = seg.ax + seg.ux * s + seg.uz * off
          const az = seg.az + seg.uz * s - seg.ux * off
          const bx = seg.ax + seg.ux * e + seg.uz * off
          const bz = seg.az + seg.uz * e - seg.ux * off
          const h = hashString(`${road.id}:${Math.round(along + s)}`)
          const piers = []
          // piers stand every 28 m along the road, at every stage of being built: one line of
          // them down the middle of the road. On a divided road the two carriageways' strips meet
          // in the middle, so only the first strip carries them, on its median edge (+hw); and
          // where the finished viaduct is already up, its own piers are the ones that stand.
          if (!(road.oneway && partnerWorks)) {
            const l = road.oneway ? hw : 0
            for (let p = Math.ceil((along + s) / 28) * 28; p < along + e - 1; p += 28) {
              const t = p - along - s
              const px = ax + seg.ux * t + seg.uz * l
              const pz = az + seg.uz * t - seg.ux * l
              if (this.grid.vpillar.query(px, pz, 16).some((v) => Math.hypot(v.x - px, v.z - pz) < 12)) continue
              const ph = hashString(`${road.id}:pier:${p}`)
              piers.push({ t, l, stage: ph % 4, h: 4 + (ph % 70) / 10 })
            }
          }
          const piece = {
            ax, az, bx, bz, mx: (ax + bx) / 2, mz: (az + bz) / 2, ux: seg.ux, uz: seg.uz, len: e - s, hw,
            piers, crane: h % 9 === 0, k: h, road, seg, s0: s, s1: e, off,
          }
          // where the line is already finished overhead, the road just has a divider
          if (this.metroAbove(piece)) this.finishWorks(piece)
          else this.grid.works.insertBox(piece, Math.min(ax, bx) - hw - 2, Math.min(az, bz) - hw - 2, Math.max(ax, bx) + hw + 2, Math.max(az, bz) + hw + 2)
        }
        if (gap) {
          const c = stripAt(along + gapAt + UTURN_GAP / 2)
          if (c) this.openUturn(c.x, c.z, c.ux, c.uz)
          // the board stands at the end of the hoarding, facing the traffic about to turn
          const t = Math.max(0.5, gapAt - 1.2)
          const x = seg.ax + seg.ux * t + seg.uz * off
          const z = seg.az + seg.uz * t - seg.ux * off
          if (!this.nearJunction(road, x, z, JUNCTION_GAP + 5) && !this.grid.sign.query(x, z, 12).some((o) => o.uturn)) {
            this.grid.sign.insertBox({ x, z, ux: seg.uz, uz: -seg.ux, name: 'U TURN', nameTa: 'யு டர்ன்', road, uturn: true }, x - 2, z - 2, x + 2, z + 2)
          }
          gi += 1
          s = gapAt + UTURN_GAP
          resumeAt = along + s
          continue
        }
        s = e
      }
      along += seg.len
    })
  }

  // Is a finished metro viaduct (in the map, not under construction) running along this stretch
  // of works? On a divided road the line often runs over the median or the other carriageway,
  // 10-20 m from one side's strip, so anything alongside within 25 m counts.
  metroAbove(w) {
    return this.grid.viaduct.query(w.mx, w.mz, w.len / 2 + 30).some((v) => v.metro
      && Math.abs(v.ux * w.ux + v.uz * w.uz) > 0.88
      && distToSegment(w.mx, w.mz, v.ax, v.az, v.bx, v.bz) < 25)
  }

  // The works are over here: the hoardings come down and the usual black-and-white New Jersey
  // divider runs down the middle instead (on a divided road, along this carriageway's median edge).
  finishWorks(w) {
    w.dead = true
    if (!w.seg) return
    const edge = w.road.oneway ? w.off + w.hw : 0
    for (let t = w.s0; t < w.s1 - 0.4; t += PIECE) this.addBarrierPiece(w.seg, t, Math.min(w.s1, t + PIECE), edge)
  }

  // A U-turn opening at (x, z) across a road running along (ux, uz): any median barrier there
  // goes (on both carriageways), and barriers added later leave it open.
  openUturn(x, z, ux, uz) {
    if (!this.grid.uturn.query(x, z, 4).some((o) => Math.hypot(o.x - x, o.z - z) < 3)) {
      this.grid.uturn.insertBox({ x, z, ux, uz }, x - 2, z - 2, x + 2, z + 2)
    }
    // the other carriageway's hoarding, if it was put up first, is cut open here too
    this.grid.works.query(x, z, 40).forEach((w) => {
      if (Math.abs(w.ux * ux + w.uz * uz) < 0.9) return
      const lat = Math.abs((x - w.ax) * w.uz - (z - w.az) * w.ux)
      const tc = (x - w.ax) * w.ux + (z - w.az) * w.uz
      const g0 = tc - UTURN_GAP / 2
      const g1 = tc + UTURN_GAP / 2
      if (lat > 14 || g1 <= 0 || g0 >= w.len) return
      w.dead = true
      const part = (t0, t1) => {
        if (t1 - t0 < 3) return
        const ax = w.ax + w.ux * t0
        const az = w.az + w.uz * t0
        const bx = w.ax + w.ux * t1
        const bz = w.az + w.uz * t1
        const piece = {
          ...w, ax, az, bx, bz, mx: (ax + bx) / 2, mz: (az + bz) / 2, len: t1 - t0, dead: false, stamp: 0,
          piers: w.piers.filter((pr) => pr.t >= t0 && pr.t <= t1).map((pr) => ({ ...pr, t: pr.t - t0 })),
        }
        this.grid.works.insertBox(piece, Math.min(ax, bx) - w.hw - 2, Math.min(az, bz) - w.hw - 2, Math.max(ax, bx) + w.hw + 2, Math.max(az, bz) + w.hw + 2)
      }
      part(0, Math.max(0, g0))
      part(Math.min(w.len, g1), w.len)
    })
    this.grid.barrier.query(x, z, 30).forEach((piece) => {
      if (piece.closed) return
      const a = (piece.mx - x) * ux + (piece.mz - z) * uz
      const lat = Math.abs((piece.mx - x) * uz - (piece.mz - z) * ux)
      if (Math.abs(a) < UTURN_GAP / 2 + PIECE / 2 && lat < 14) piece.dead = true
    })
  }

  // U-turn openings along a divided main road, every 350-500 m (none near a junction, none where
  // the other carriageway already made one), each with a U TURN board for both directions.
  addUturns(road) {
    // expressways and bypasses are access-controlled: no openings in their medians
    if (road.metro || road.length < 260 || road.hw === 'motorway' || /expressway|bypass|elevated|flyover/i.test(road.name || '')) return
    const every = 350 + (hashString(`${road.id}:uturn`) % 150)
    let next = every * 0.5 + (hashString(`${road.id}:u0`) % 120)
    road.segs.forEach((seg) => {
      const s0 = road.pts[seg.i].s || 0
      while (next < s0 + seg.len) {
        const t = next - s0
        next += every
        if (t < UTURN_GAP / 2 || t > seg.len - UTURN_GAP / 2) continue
        const x = seg.ax + seg.ux * t
        const z = seg.az + seg.uz * t
        if (this.nearJunction(road, x, z, 45)) continue
        if (this.grid.uturn.query(x, z, 220).some((o) => Math.abs(o.ux * seg.ux + o.uz * seg.uz) > 0.9 && Math.hypot(o.x - x, o.z - z) < 220)) continue
        // the opening sits on the middle of the road (between the carriageways of a divided one)
        let cx = x
        let cz = z
        if (road.oneway) {
          const side = road.reverse ? -1 : 1
          // Chennai drives on the left: the other carriageway is on the right of the direction of travel
          const o = road.half + 1
          cx = x + seg.uz * o * side
          cz = z - seg.ux * o * side
        }
        this.openUturn(cx, cz, seg.ux, seg.uz)
        ;[-1, 1].forEach((dir) => {
          const bx = cx - seg.ux * dir * (UTURN_GAP / 2 + 1.2)
          const bz = cz - seg.uz * dir * (UTURN_GAP / 2 + 1.2)
          if (this.grid.sign.query(bx, bz, 10).some((o) => o.uturn)) return
          this.grid.sign.insertBox({ x: bx, z: bz, ux: seg.uz, uz: -seg.ux, name: 'U TURN', nameTa: 'யு டர்ன்', road, uturn: true }, bx - 2, bz - 2, bx + 2, bz + 2)
        })
      }
    })
  }

  uturnNear(x, z, ux, uz) {
    return this.grid.uturn.query(x, z, 30).some((o) => {
      const a = (x - o.x) * o.ux + (z - o.z) * o.uz
      const lat = Math.abs((x - o.x) * o.uz - (z - o.z) * o.ux)
      return Math.abs(o.ux * ux + o.uz * uz) > 0.9 && Math.abs(a) < UTURN_GAP / 2 + PIECE / 2 && lat < 14
    })
  }

  // Elevated metro and MRTS lines: a concrete box girder carried on round piers. Not drivable,
  // but the piers are solid for cars below.
  addViaduct(way) {
    const t = way.tags
    if (!t.bridge || t.bridge === 'no') return
    // a crossover, siding or spur is track inside the main line's own viaduct (the one near Porur
    // junction peeled off it as a second viaduct, a V that isn't there)
    if (t.service) return
    const pts = way.geometry.map((g) => this.toWorld(g))
    let length = 0
    for (let i = 1; i < pts.length; i += 1) length += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)
    // a metro line still being built is mapped railway=construction + construction=subway (Line 5
    // along Mount-Poonamallee Road): still a metro viaduct, just not open yet
    const building = t.railway === 'construction'
    const metro = /subway|light_rail|monorail/.test(building ? t.construction || '' : t.railway)
    if (!metro && length < 120) return // a short railway bridge over a canal stays out
    const y = metro ? 12 : 9
    const half = Number(t.tracks) >= 2 || metro ? 4.6 : 3
    const line = { pts: metro ? smoothPath(pts, 70) : pts, y, half, metro, building, piers: [], pieces: [], id: way.id, tags: t }
    if (!metro) pts.forEach((p, i) => { p.s = i ? pts[i - 1].s + Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) : 0 })
    this.placePiers(line)
    if (metro) (this.metroLines || (this.metroLines = [])).push(line)
    this.layViaduct(line)
  }

  // The piers along a viaduct line, every 28 m (24 for rail), each settled into a median.
  placePiers(line) {
    line.piers.forEach((pier) => { pier.dead = true })
    line.piers = []
    const { pts, y, half, metro } = line
    let s = 0
    let nextPier = (hashString(String(line.id)) % 10) + 8
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i]
      const b = pts[i + 1]
      const len = Math.hypot(b.x - a.x, b.z - a.z)
      if (len < 0.5) { s += len; continue }
      const ux = (b.x - a.x) / len
      const uz = (b.z - a.z) / len
      while (nextPier < s + len) {
        const f = nextPier - s
        const x = a.x + ux * f
        const z = a.z + uz * f
        const pier = { x, z, x0: x, z0: z, y, ux, uz, half, metro, line, s: nextPier }
        this.settlePier(pier)
        // a generous box: settling may move the pier a few metres when a road loads later
        this.grid.vpillar.insertBox(pier, x - 9, z - 9, x + 9, z + 9)
        line.piers.push(pier)
        nextPier += metro ? 28 : 24
      }
      s += len
    }
  }

  // A metro viaduct runs over the roads, not through houses. Where the mapped line cuts a corner
  // through buildings (the Yellow Line turning at Porur junction), that stretch is taken along the
  // main roads instead - through the junction itself - and its corner rounded off. Done once per
  // line, when the buildings around the stretch have loaded.
  rerouteMetro(line) {
    if (line.rerouted) return false
    if (!line.samples) {
      line.samples = resamplePath(line.pts, 5)
      line.samples.forEach((v, i) => { v.s = i * 5; v.tile = `${tileIndex(v.x)},${tileIndex(v.z)}` })
      line.checked = new Set()
    }
    const samples = line.samples
    const inHouse = (x, z) => this.grid.building.query(x, z, 2).some((b) => !b.dead && b.ring && pointInRing(b.ring, x, z))
    // only the stretches in map squares that have loaded since the last look
    const fresh = new Set()
    samples.forEach((v) => {
      if (line.checked.has(v.tile) || this.tiles.get(v.tile)?.state !== 'ready') return
      fresh.add(v.tile)
      v.house = inHouse(v.x, v.z)
    })
    fresh.forEach((t) => line.checked.add(t))
    if (!fresh.size) return false
    const bad = samples.filter((v) => v.house)
    if (bad.length < 3) return false
    // the first run of samples in houses (gaps under 60 m bridged)
    let s0 = bad[0].s
    let s1 = s0
    for (let i = 1; i < bad.length && bad[i].s - s1 < 60; i += 1) s1 = bad[i].s
    if (!this.areaLoaded(bad[0].x, bad[0].z)) return false
    const at = (s) => samples[clamp(Math.round(s / 5), 0, samples.length - 1)]
    const A = at(s0 - 40)
    const B = at(s1 + 40)
    if (A === B) return false
    // the main-road graph around the stretch
    const cx = (A.x + B.x) / 2
    const cz = (A.z + B.z) / 2
    const reach = Math.hypot(A.x - B.x, A.z - B.z) / 2 + 120
    const nodes = new Map()
    const key = (p) => p.node || `${Math.round(p.x)},${Math.round(p.z)}`
    const link = (a, b) => {
      const ka = key(a)
      const kb = key(b)
      if (ka === kb) return
      if (!nodes.has(ka)) nodes.set(ka, { p: a, to: [] })
      if (!nodes.has(kb)) nodes.set(kb, { p: b, to: [] })
      const d = Math.hypot(a.x - b.x, a.z - b.z)
      nodes.get(ka).to.push([kb, d])
      nodes.get(kb).to.push([ka, d])
    }
    this.grid.road.query(cx, cz, reach).forEach((seg) => {
      if (seg.v || seg.road.elevated || seg.road.priority < 3) return
      const a = seg.road.pts[seg.i]
      const b = seg.road.pts[seg.i + 1]
      if (a && b) link(a, b)
    })
    const nearest = (q) => {
      let best = null
      let bd = 25
      nodes.forEach((n, k) => { const d = Math.hypot(n.p.x - q.x, n.p.z - q.z); if (d < bd) { bd = d; best = k } })
      return best
    }
    const ka = nearest(A)
    const kb = nearest(B)
    if (!ka || !kb || ka === kb) return false
    // Dijkstra (the graph is a few hundred nodes)
    const dist = new Map([[ka, 0]])
    const prev = new Map()
    const open = new Set([ka])
    while (open.size) {
      let k = null
      let kd = Infinity
      open.forEach((o) => { if (dist.get(o) < kd) { kd = dist.get(o); k = o } })
      open.delete(k)
      if (k === kb) break
      nodes.get(k).to.forEach(([n, d]) => {
        if (kd + d < (dist.get(n) ?? Infinity)) { dist.set(n, kd + d); prev.set(n, k); open.add(n) }
      })
    }
    if (!dist.has(kb) || dist.get(kb) > (B.s - A.s) * 2 + 60) return false
    const route = []
    for (let k = kb; k; k = prev.get(k)) route.unshift(nodes.get(k).p)
    let section = smoothPath([A, ...route, B], 40)
    const hits = section.filter((v) => inHouse(v.x, v.z)).length
    if (hits >= bad.length) return false
    line.rerouted = true
    const before = samples.filter((v) => v.s < A.s)
    const after = samples.filter((v) => v.s > B.s)
    section = section.map((v) => ({ x: v.x, z: v.z }))
    const pts = [...before.map((v) => ({ x: v.x, z: v.z })), ...section, ...after.map((v) => ({ x: v.x, z: v.z }))]
    // round the joins where the road route meets the mapped line
    line.pts = smoothPath(pts, 20)
    this.placePiers(line)
    this.layViaduct(line)
    return true
  }

  // is any live deck piece of `line` within r of (x, z)?
  nearViaduct(x, z, line, r) {
    return this.grid.viaduct.query(x, z, r + 25).some((v) => v.line === line && distToSegment(x, z, v.ax, v.az, v.bx, v.bz) < r)
  }

  // One viaduct per metro line. OSM draws a line as two one-way ways, one per direction, a few
  // metres apart, and each was getting a full double-track viaduct: two decks side by side with
  // two rows of piers, seeming to merge and split (Mount-Poonamallee Road at Nandambakkam). Where
  // the two ways of a line run within 30 m of each other only one viaduct stands - the way that
  // keeps closer to the road below, as the real one follows the road. Worked out again whenever
  // more of the lines load.
  resolveMetroPairs() {
    const lines = this.metroLines || []
    lines.forEach((l) => { if (!l.rerouted) this.rerouteMetro(l) })
    const sig = lines.map((l) => l.pieces.length).join(',')
    if (sig === this.metroSig) return
    // start clean: every line whole again
    lines.forEach((l) => {
      if (!l.shadow) return
      l.shadow = null
      l.piers.forEach((pier) => { pier.dead = false })
      this.layViaduct(l)
    })
    // where a piece stands against the road below: how far it is from the nearest road's centre
    // line, and how clear it stands of any carriageway's asphalt (up to 5 m). The real viaduct runs
    // along the road but over its median, clear of the traffic lanes - so the way that keeps clearer
    // of the asphalt while still over the road wins, then the one closer to the road.
    const place = (x, z) => {
      let near = 40
      let clear = 5
      this.grid.road.query(x, z, 40).forEach((seg) => {
        if (seg.v || seg.road.elevated || seg.road.priority < 3) return
        const d = distToSegment(x, z, seg.ax, seg.az, seg.bx, seg.bz)
        near = Math.min(near, d)
        clear = Math.min(clear, Math.max(0, d - seg.road.half))
      })
      return near < 25 ? clear * 10 + (25 - near) * 0.1 : 0
    }
    const score = (over) => -over.reduce((sum, v) => sum + place(v.mx, v.mz), 0) / Math.max(1, over.length)
    for (let i = 0; i < lines.length; i += 1) {
      for (let j = i + 1; j < lines.length; j += 1) {
        const A = lines[i]
        const B = lines[j]
        if (A.shadow || B.shadow || A.tags.oneway !== 'yes' || B.tags.oneway !== 'yes') continue
        // only the two directions of one line: "Line 5: Shozhinganallur → Madhavaram" pairs with
        // "Line 5: Madhavaram → Shozhinganallur", never with the Yellow Line it crosses at Porur
        if (metroLineKey(A.tags) !== metroLineKey(B.tags)) continue
        const overA = A.pieces.filter((v) => this.nearViaduct(v.mx, v.mz, B, 30))
        if (!overA.length) continue
        const overB = B.pieces.filter((v) => this.nearViaduct(v.mx, v.mz, A, 30))
        const loser = score(overA) <= score(overB) ? B : A
        loser.shadow = loser === A ? B : A
        this.layViaduct(loser)
      }
    }
    this.metroSig = lines.map((l) => l.pieces.length).join(',')
  }

  // The deck of a viaduct, in pieces of up to 20 m. Real viaducts are straight spans from pier to
  // pier, so the deck runs through the piers where they actually stand (settlePier keeps them in
  // the median, not in a traffic lane), following the mapped line only past the first and last.
  // Laid again whenever a pier moves (a road loading later re-settles it).
  layViaduct(line) {
    line.pieces.forEach((v) => { v.dead = true })
    line.pieces = []
    const first = line.piers[0]
    const last = line.piers[line.piers.length - 1]
    const path = first
      ? [...line.pts.filter((p) => p.s < first.s - 2), ...line.piers, ...line.pts.filter((p) => p.s > last.s + 2)]
      : line.pts
    const { y, half, metro } = line
    // the other direction's way of the same metro line carries the viaduct here (resolveMetroPairs)
    const hidden = (x, z) => Boolean(line.shadow) && this.nearViaduct(x, z, line.shadow, 30)
    line.piers.forEach((pier) => { pier.dead = hidden(pier.x, pier.z) })
    for (let i = 0; i < path.length - 1; i += 1) {
      const a = path[i]
      const b = path[i + 1]
      const len = Math.hypot(b.x - a.x, b.z - a.z)
      if (len < 0.5) continue
      const ux = (b.x - a.x) / len
      const uz = (b.z - a.z) / len
      if (a.line) { a.ux = ux; a.uz = uz } // the pier cap lines up with the span leaving it
      for (let p = 0; p < len; p += 20) {
        const e = Math.min(len, p + 20)
        const ax = a.x + ux * p
        const az = a.z + uz * p
        const bx = a.x + ux * e
        const bz = a.z + uz * e
        const piece = { ax, az, bx, bz, mx: (ax + bx) / 2, mz: (az + bz) / 2, ux, uz, len: e - p, y, half, metro, line }
        if (hidden(piece.mx, piece.mz)) piece.dead = true
        this.grid.viaduct.insertBox(piece, Math.min(ax, bx) - half - 1, Math.min(az, bz) - half - 1, Math.max(ax, bx) + half + 1, Math.max(az, bz) + half + 1)
        line.pieces.push(piece)
        // metro works put up before this line loaded come down under it
        if (metro) this.grid.works.query(piece.mx, piece.mz, 40).forEach((w) => { if (this.metroAbove(w)) this.finishWorks(w) })
      }
    }
  }

  // Viaduct piers stand in medians, not in traffic lanes: a pier that the line's centre puts on a
  // carriageway moves to the middle of a two-way road, or off the median side (the right) of one
  // half of a divided road.
  settlePier(pier) {
    let best = null
    let bestD = Infinity
    this.grid.road.query(pier.x0, pier.z0, 16).forEach((seg) => {
      if (seg.v || seg.road.elevated) return
      const d = distToSegment(pier.x0, pier.z0, seg.ax, seg.az, seg.bx, seg.bz)
      if (d < seg.road.half + 1 && d < bestD) { best = seg; bestD = d }
    })
    pier.x = pier.x0
    pier.z = pier.z0
    pier.gap = 0 // set when it stands in a narrow gap between two decks (a slimmer column)
    if (best) {
      const road = best.road
      const along = clamp((pier.x0 - best.ax) * best.ux + (pier.z0 - best.az) * best.uz, 0, best.len)
      const cx = best.ax + best.ux * along
      const cz = best.az + best.uz * along
      const off = road.oneway ? road.half + 1.2 : 0
      pier.x = cx + best.uz * off
      pier.z = cz - best.ux * off
    }
    this.pierOffDecks(pier)
  }

  // Nor does a pier stand on a flyover deck below the line. Beside the other carriageway's deck
  // it goes in the gap between the two (where the real piers stand at Porur); a lone one-way deck
  // has it off its median side, a two-way deck off the nearer edge.
  pierOffDecks(pier) {
    const lat = (seg, x, z) => (x - seg.ax) * seg.uz - (z - seg.az) * seg.ux
    for (let pass = 0; pass < 3; pass += 1) {
      const seg = this.grid.deck?.query(pier.x, pier.z, 30).find((d) => Math.max(d.ya, d.yb) > 0.5
        && Math.min(d.ya, d.yb) < pier.y - 1
        && distToSegment(pier.x, pier.z, d.ax, d.az, d.bx, d.bz) < d.road.half + 0.8)
      if (!seg) return
      const half = seg.road.half
      let target = null
      let bestGap = Infinity
      this.grid.deck.query(seg.mx, seg.mz, seg.len / 2 + 30).forEach((o) => {
        if (o.road === seg.road || Math.abs(o.ux * seg.ux + o.uz * seg.uz) < 0.9) return
        const oc = lat(seg, o.mx, o.mz)
        const sign = Math.sign(oc) || 1
        const near = oc - sign * o.road.half // the other deck's edge nearest this one
        const gap = sign * near - half
        if (Math.abs(oc) > half + o.road.half + 14 || gap < -1 || Math.abs(gap) >= bestGap) return
        bestGap = Math.abs(gap)
        target = (sign * half + near) / 2
      })
      pier.gap = target !== null ? Math.max(0.8, bestGap) : 0
      if (target === null) target = seg.road.oneway ? half + 1.2 : (lat(seg, pier.x, pier.z) >= 0 ? 1 : -1) * (half + 1.2)
      const along = clamp((pier.x - seg.ax) * seg.ux + (pier.z - seg.az) * seg.uz, 0, seg.len)
      pier.x = seg.ax + seg.ux * along + seg.uz * target
      pier.z = seg.az + seg.uz * along - seg.ux * target
    }
  }

  // A cross street that appears later opens a gap in medians and moves lamps out of the junction.
  openJunctions(nodeIds) {
    nodeIds.forEach((id) => {
      const p = this.nodePos.get(id)
      if (!p) return
      this.grid.barrier.query(p.x, p.z, JUNCTION_GAP + 4).forEach((piece) => {
        if (Math.hypot(piece.mx - p.x, piece.mz - p.z) < JUNCTION_GAP) piece.dead = true
      })
      this.grid.lamp.query(p.x, p.z, 12).forEach((lamp) => {
        if (Math.hypot(lamp.x - p.x, lamp.z - p.z) < 9) lamp.dead = true
      })
    })
  }

  // Potholes: denser on small / unpaved / "bad smoothness" roads, and they come in clusters.
  addPotholes(road, pts, length) {
    const base = { 1: 0.5, 2: 0.34, 3: 0.24, 4: 0.17, 5: 0.1, 6: 0.06 }[road.priority] ?? 0.2
    let multiplier = road.unpaved ? 1.8 : 1
    const smoothness = road.smoothness
    if (/bad|horrible|impassable/.test(smoothness)) multiplier *= 2.2
    else if (/intermediate/.test(smoothness)) multiplier *= 1.4
    else if (/excellent|good/.test(smoothness)) multiplier *= 0.5
    const chance = Math.min(0.9, base * multiplier)
    const chunks = Math.floor(length / 22)
    for (let k = 0; k < chunks; k += 1) {
      const seed = hashString(`${road.id}:p${k}`)
      if ((seed % 1000) / 1000 >= chance) continue
      const along = (k + ((seed >>> 10) % 100) / 100) * 22
      const lateral = ((((seed >>> 4) % 200) / 100) - 1) * Math.max(road.half - 0.8, 0.2)
      const count = 1 + ((seed >>> 16) % 10 < 4 ? 1 + ((seed >>> 20) % 3) : 0)
      for (let j = 0; j < count; j += 1) {
        const s2 = hashString(`${seed}:${j}`)
        const jitter = j ? (((s2 % 100) / 100) - 0.5) * 5 : 0
        const radius = (j ? 0.22 : 0.3) + ((s2 >>> 8) % 100 / 100) ** 2 * 0.45
        this.placePothole(road, pts, along + jitter, lateral + (j ? (((s2 >>> 14) % 100) / 100 - 0.5) * 1.2 : 0), radius, s2)
      }
    }
  }

  placePothole(road, pts, distance, lateral, radius, seed, real = null) {
    const d = clamp(distance, 0, pts[pts.length - 1].s)
    let i = 0
    while (i < pts.length - 2 && pts[i + 1].s < d) i += 1
    const a = pts[i]
    const b = pts[i + 1]
    const len = b.s - a.s || 1
    const f = clamp((d - a.s) / len, 0, 1)
    const ux = (b.x - a.x) / len
    const uz = (b.z - a.z) / len
    const l = clamp(lateral, -road.half + 0.5, road.half - 0.5)
    const x = a.x + (b.x - a.x) * f + uz * l
    const z = a.z + (b.z - a.z) * f - ux * l
    const rim = []
    const inner = []
    for (let k = 0; k < 12; k += 1) {
      const angle = (k / 12) * Math.PI * 2
      const jitter = 0.8 + (((seed >>> (k * 2)) % 100) / 100) * 0.4
      const ex = Math.cos(angle) * radius * jitter * 1.2
      const ez = Math.sin(angle) * radius * jitter * 0.9
      // stretch along the road direction
      const wx = x + ux * ex + uz * ez
      const wz = z + uz * ex - ux * ez
      rim.push(wx, 0.01, wz)
      inner.push(x + (wx - x) * 0.72, 0.02, z + (wz - z) * 0.72)
    }
    // depth grows with size: small ones are shallow, big ones can swallow half a tyre
    const depth = clamp(0.04 + radius * 0.16, 0.05, 0.16)
    this.grid.pothole.insertBox({ x, z, r: radius, depth, rim, inner, hits: [-10, -10, -10, -10], real, road }, x - 2, z - 2, x + 2, z + 2)
  }

  // Speed breakers where real streets have them: ahead of junctions on side streets, and mid-block on long ones.
  addNaturalBumps(road, pts, length) {
    if (length < 34) return
    pts.forEach((p) => {
      if ((this.nodeUse.get(p.node) || 0) <= 1) return
      if (hashString(`${road.id}:j${Math.round(p.s)}`) % 100 >= 55) return
      const d = p.s < length / 2 ? p.s + 14 : p.s - 14
      if (d > 6 && d < length - 6) this.bumpAt(road, pts, d)
    })
    const base = hashString(road.id) % 60
    for (let d = 70 + base, k = 0; d < length - 40; d += 100 + ((hashString(`${road.id}:g${k}`) % 50)), k += 1) {
      if (hashString(`${road.id}:m${k}`) % 100 < 60) this.bumpAt(road, pts, d)
    }
  }

  bumpAt(road, pts, distance) {
    let i = 0
    while (i < pts.length - 2 && pts[i + 1].s < distance) i += 1
    const a = pts[i]
    const b = pts[i + 1]
    const len = b.s - a.s || 1
    const f = clamp((distance - a.s) / len, 0, 1)
    this.addBump(a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f, (b.x - a.x) / len, (b.z - a.z) / len, road.half, undefined, null, road)
  }

  // Traffic signals from OSM highway=traffic_signals. Each approach gets a stop line, a crosswalk
  // (at junctions) and a signal head with a countdown timer; heads at one junction share a plan.
  addSignal(node) {
    const p = this.toWorld(node)
    const isJunction = (this.nodeUse.get(node.id) || 0) > 1
    const arms = []
    this.grid.road.query(p.x, p.z, 4).forEach((seg) => {
      if (seg.v) return
      const da = Math.hypot(seg.ax - p.x, seg.az - p.z)
      const db = Math.hypot(seg.bx - p.x, seg.bz - p.z)
      let dir = null
      if (da < 1.5) dir = { dx: seg.ux, dz: seg.uz }
      else if (db < 1.5) dir = { dx: -seg.ux, dz: -seg.uz }
      if (!dir || arms.some((arm) => arm.dx * dir.dx + arm.dz * dir.dz > 0.95)) return
      arms.push({ ...dir, road: seg.road })
    })
    if (!arms.length) return

    let cluster = this.signalClusters.find((c) => Math.hypot(c.x - p.x, c.z - p.z) < 40)
    if (!cluster) {
      cluster = {
        x: p.x, z: p.z, axis: Math.atan2(arms[0].dz, arms[0].dx),
        offset: (hashString(`${node.id}:c`) % 6000) / 100,
      }
      this.signalClusters.push(cluster)
    }

    const rect = (cx, cz, dx, dz, nx, nz, hl, hw) => [
      cx - dx * hl - nx * hw, 0.015, cz - dz * hl - nz * hw,
      cx + dx * hl - nx * hw, 0.015, cz + dz * hl - nz * hw,
      cx + dx * hl + nx * hw, 0.015, cz + dz * hl + nz * hw,
      cx - dx * hl + nx * hw, 0.015, cz - dz * hl + nz * hw,
    ]
    arms.forEach((arm) => {
      const half = arm.road.half
      const stop = isJunction ? 7.5 : 1
      const sx = p.x + arm.dx * stop
      const sz = p.z + arm.dz * stop
      const nx = arm.dz // left of an approaching vehicle (it travels against the arm direction)
      const nz = -arm.dx
      const pole = { x: sx + nx * (half + 0.9), z: sz + nz * (half + 0.9) }
      if (this.grid.signal.query(pole.x, pole.z, 2.5).some((h) => h.fx * arm.dx + h.fz * arm.dz > 0.9)) return

      const markings = [rect(sx, sz, arm.dx, arm.dz, nx, nz, 0.22, half)]
      if (isJunction) {
        for (let off = -half + 0.7; off < half - 0.5; off += 1.1) {
          markings.push(rect(sx - arm.dx * 2.3 + nx * off, sz - arm.dz * 2.3 + nz * off, arm.dx, arm.dz, nx, nz, 1.3, 0.28))
        }
      }
      markings.forEach((poly) => {
        const mx = (poly[0] + poly[6]) / 2
        const mz = (poly[2] + poly[8]) / 2
        this.grid.marking.insertBox({ p: poly, x: mx, z: mz }, mx - 3, mz - 3, mx + 3, mz + 3)
      })

      const angle = Math.atan2(arm.dz, arm.dx)
      this.grid.signal.insertBox({
        x: pole.x, z: pole.z, fx: arm.dx, fz: arm.dz, sx, sz, half,
        group: Math.abs(Math.cos(angle - cluster.axis)) > 0.7 ? 0 : 1,
        offset: cluster.offset,
      }, pole.x - 2, pole.z - 2, pole.x + 2, pole.z + 2)
    })
  }

  addBump(x, z, ux, uz, half, worn, real = null, road = null) {
    // a breaker spans the whole carriageway: centre it on the road's centre line (a GPS point or
    // an OSM node is usually off to one side, in the lane)
    if (road) {
      let best = null
      let bestDistance = Infinity
      this.grid.road.query(x, z, road.half + 4).forEach((seg) => {
        if (seg.v || seg.road !== road) return
        const d = distToSegment(x, z, seg.ax, seg.az, seg.bx, seg.bz)
        if (d < bestDistance) { best = seg; bestDistance = d }
      })
      if (best) {
        const t = clamp((x - best.ax) * best.ux + (z - best.az) * best.uz, 0, best.len)
        x = best.ax + best.ux * t
        z = best.az + best.uz * t
      }
    }
    if (this.grid.bump.query(x, z, 6).length) return
    if (road && !this.bumpClear(x, z, road)) return
    const isWorn = worn ?? hashString(`${Math.round(x)}:${Math.round(z)}`) % 3 === 0
    this.grid.bump.insertBox(
      { x, z, ux, uz, rx: uz, rz: -ux, hw: half, worn: isWorn, real, road },
      x - half - 2, z - half - 2, x + half + 2, z + half + 2,
    )
  }

  // A speed breaker belongs on a stretch of road, never in a junction: no other road's carriageway
  // within a few metres of it, and none of its own road's junction nodes close by.
  // a sign board may stand here: off every carriageway, or (a U-turn board) on a median's end
  signClear(o) {
    if (!this.isOnRoad(o.x, o.z, 0.3)) return true
    if (!o.uturn) return false
    return this.grid.barrier.query(o.x, o.z, 4).some((p) => !p.dead && distToSegment(o.x, o.z, p.ax, p.az, p.bx, p.bz) < 1.6)
  }

  bumpClear(x, z, road) {
    const half = road.half
    if (road.pts.some((p) => p.node && (this.nodeUse.get(p.node) || 0) > 1 && Math.hypot(p.x - x, p.z - z) < half + 12)) return false
    return !this.grid.road.query(x, z, half + 24).some((o) => !o.v && o.road !== road && !o.road.elevated
      && distToSegment(x, z, o.ax, o.az, o.bx, o.bz) < o.road.half + half + 6)
  }

  addCalming(node) {
    const p = this.toWorld(node)
    let best = null
    let bestDistance = Infinity
    this.grid.road.query(p.x, p.z, 4).forEach((seg) => {
      if (seg.v) return
      const d = distToSegment(p.x, p.z, seg.ax, seg.az, seg.bx, seg.bz)
      if (d < bestDistance) { best = seg; bestDistance = d }
    })
    if (best && bestDistance < best.road.half + 2) this.addBump(p.x, p.z, best.ux, best.uz, best.road.half, undefined, null, best.road)
  }

  addTree(node) {
    const p = this.toWorld(node)
    const h = hashString(node.id)
    const height = 4 + (h % 40) / 6
    const tree = { x: p.x, z: p.z, h: height, r: 1.5 + (h % 11) / 8, rgb: TREE_COLORS[h % TREE_COLORS.length] }
    tree.tile = this.tag
    this.grid.tree.insertBox(tree, p.x - 3, p.z - 3, p.x + 3, p.z + 3)
  }

  addPlace(node) {
    const name = node.tags['name:en'] || node.tags.name
    if (!name) return
    const p = this.toWorld(node)
    const rank = node.tags.place === 'suburb' ? 2 : 1
    this.grid.place.insertBox({ x: p.x, z: p.z, name, rank }, p.x - 1, p.z - 1, p.x + 1, p.z + 1)
  }

  // OSM coastlines run with the land on the left and the sea on the right.
  addCoast(way) {
    const pts = way.geometry.map((g) => this.toWorld(g))
    for (let i = 0; i < pts.length - 1; i += 1) {
      const p = pts[i]
      const q = pts[i + 1]
      const len = Math.hypot(q.x - p.x, q.z - p.z)
      if (len < 0.5) continue
      const seg = {
        ax: p.x, az: p.z, bx: q.x, bz: q.z, ux: (q.x - p.x) / len, uz: (q.z - p.z) / len, len,
        mx: (p.x + q.x) / 2, mz: (p.z + q.z) / 2,
      }
      this.grid.coast.insertBox(seg, Math.min(p.x, q.x) - 2, Math.min(p.z, q.z) - 2, Math.max(p.x, q.x) + 2, Math.max(p.z, q.z) + 2)
    }
  }

  addAreaRing(kind, points, id) {
    const ring = cleanRing(points)
    if (ring.length < 3) return
    let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity
    const flat = []
    ring.forEach((p) => {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z)
      flat.push(p.x, 0, p.z)
    })
    if ((maxX - minX) * (maxZ - minZ) < 40) return
    const area = {
      id, kind, ring, flat, minX, maxX, minZ, maxZ,
      x: (minX + maxX) / 2, z: (minZ + maxZ) / 2,
      r: Math.hypot(maxX - minX, maxZ - minZ) / 2,
      rgb: AREA_STYLE[kind].rgb, solid: AREA_STYLE[kind].solid,
    }
    this.grid.area.insertBox(area, minX, minZ, maxX, maxZ)
  }

  addArea(way) {
    const t = way.tags
    let kind = null
    if (t.natural === 'water') kind = 'water'
    else if (t.natural === 'wood' || t.landuse === 'forest') kind = 'forest'
    else if (t.natural === 'scrub') kind = 'scrub'
    else if (t.natural === 'beach' || t.natural === 'sand') kind = 'sand'
    else if (t.landuse === 'farmland' || t.landuse === 'orchard') kind = 'farm'
    else if (t.landuse === 'residential') kind = 'residential'
    else if (t.landuse === 'commercial' || t.landuse === 'retail') kind = 'commercial'
    else if (t.landuse === 'industrial') kind = 'industrial'
    else if (t.leisure || t.landuse) kind = 'grass'
    if (!kind) return
    const first = way.geometry[0]
    const last = way.geometry[way.geometry.length - 1]
    if (Math.abs(first.lat - last.lat) > 1e-7 || Math.abs(first.lon - last.lon) > 1e-7) return
    this.addAreaRing(kind, way.geometry.map((g) => this.toWorld(g)), way.id)
  }

  // Rivers, canals and lakes are usually multipolygon relations (Adyar, Cooum, Buckingham Canal).
  addWaterRelation(rel) {
    if (rel.tags.natural !== 'water') return
    assembleRings(rel.members).forEach((ring, i) => {
      this.addAreaRing('water', ring.map((g) => this.toWorld(g)), `${rel.id}:${i}`)
    })
  }

  /* ---- buildings ---- */

  addBuilding(way) {
    const t = way.tags
    if (['roof', 'carport', 'canopy', 'no'].includes(t.building)) return
    this.buildFromRing(way.id, way.geometry.map((g) => this.toWorld(g)), t)
  }

  // Petrol bunks: a forecourt of their own beside the road they serve - a concrete apron, a
  // canopy on pillars over two pump islands, and a small kiosk at the back. Whatever stood on
  // that ground (a footprint traced from the canopy, a tree) makes way for it.
  placeFuelStations() {
    const pending = this.fuelPending
    if (!pending?.length) return
    this.fuelPending = []
    pending.forEach(({ x, z }) => {
      if (this.grid.fill.query(x, z, 45).some((o) => o.type === 'fuel' && Math.hypot(o.px - x, o.pz - z) < 45)) return
      if (!this.reachable(x, z)) { (this.fuelOutside ||= []).push({ x, z }); return } // until it's driven
      let seg = null
      let best = Infinity
      this.grid.road.query(x, z, 45).forEach((s) => {
        if (s.v || s.road.elevated || s.road.priority < 2) return
        const d = distToSegment(x, z, s.ax, s.az, s.bx, s.bz)
        if (d < best) { best = d; seg = s }
      })
      if (!seg || best > 45) {
        if (!seg) this.fuelPending.push({ x, z }) // its road may come with the next tile
        return
      }
      const road = seg.road
      const along = clamp((x - seg.ax) * seg.ux + (z - seg.az) * seg.uz, 0, seg.len)
      const lateral = (x - seg.ax) * seg.uz - (z - seg.az) * seg.ux
      const side = lateral >= 0 ? 1 : -1
      const nx = seg.uz * side // away from the road
      const nz = -seg.ux * side
      const W = road.priority >= 4 ? 26 : 20 // along the road
      const D = road.priority >= 4 ? 22 : 17 // back from it
      const front = (road.curb || road.half + 1) + 0.6
      const fx = seg.ax + seg.ux * along + nx * front
      const fz = seg.az + seg.uz * along + nz * front
      const cx = fx + nx * (D / 2)
      const cz = fz + nz * (D / 2)
      const inside = (px, pz, pad = 0) => {
        const u = (px - cx) * seg.ux + (pz - cz) * seg.uz
        const n = (px - cx) * nx + (pz - cz) * nz
        return Math.abs(u) <= W / 2 + pad && Math.abs(n) <= D / 2 + pad
      }
      // nothing else may stand on a forecourt
      this.grid.building.query(cx, cz, W).forEach((b) => { if (inside(b.x, b.z, 1) && b.r < 16) b.dead = true })
      this.grid.tree.query(cx, cz, W).forEach((t) => { if (inside(t.x, t.z, 1)) t.dead = true })
      this.grid.lamp.query(cx, cz, W).forEach((l) => { if (!l.real && inside(l.x, l.z, -0.5)) l.dead = true })
      const seed = hashString(`fuel:${Math.round(x)}:${Math.round(z)}`)
      const colour = FUEL_CANOPY[seed % FUEL_CANOPY.length]
      const pt = (u, n) => ({ x: cx + seg.ux * u + nx * n, z: cz + seg.uz * u + nz * n })
      // canopy over the front part of the forecourt, clear of the kiosk at the back
      const cd = Math.min(10, D - 7)
      const cn = -D / 2 + 2 + cd / 2
      const cw = W - 3
      const c = pt(0, cn)
      const station = {
        type: 'fuel', x: c.x, z: c.z, px: x, pz: z, ux: seg.ux, uz: seg.uz, nx, nz,
        hu: cw / 2, hn: cd / 2, len: cw, far: true, colour, inside, cx, cz,
      }
      this.grid.fill.insertBox(station, cx - W, cz - W, cx + W, cz + W)
      // four pump islands under it, each with two dispensers and a canopy column
      ;[-1, 1].forEach((su) => [-1, 1].forEach((sn) => {
        const p = pt(su * Math.min(4.5, cw / 4), cn + sn * Math.min(2.6, cd / 4))
        this.grid.fill.insertBox({ type: 'fuelIsland', x: p.x, z: p.z, ux: seg.ux, uz: seg.uz, colour, top: 5 }, p.x - 4, p.z - 4, p.x + 4, p.z + 4)
      }))
      // the tall price sign at the road corner
      const tp = pt(-W / 2 + 1, -D / 2 + 0.6)
      this.grid.fill.insertBox({ type: 'fuelTotem', x: tp.x, z: tp.z, ux: seg.ux, uz: seg.uz, nx: -nx, nz: -nz, colour, far: true }, tp.x - 2, tp.z - 2, tp.x + 2, tp.z + 2)
      // the way in and the way out: a 6 m break in the kerb at each end of the frontage. We drive
      // on the left, so traffic passing on this side meets the entry first, pulls in past the
      // pumps and leaves by the exit further on (on a one-way road, the order it runs in)
      const flow = road.oneway ? (road.reverse ? -1 : 1) : -side // which way along seg the near lane runs
      const du = W / 2 - 3.5
      station.drives = [['IN', -flow * du], ['OUT', flow * du]].map(([name, u]) => {
        const p = pt(u, -D / 2)
        return { name, u, x: p.x, z: p.z, half: 3, road }
      })
      station.drives.forEach((dv) => {
        // a board at the far edge of each opening, facing the traffic that reaches it
        const s = pt(dv.u + (dv.name === 'IN' ? -flow : flow) * 3.6, -D / 2 + 0.6)
        this.grid.sign.insertBox({ x: s.x, z: s.z, ux: nx, uz: nz, name: dv.name, road, fuelGate: true }, s.x - 2, s.z - 2, s.x + 2, s.z + 2)
      })
      // the road's kerbs are worked out again with the openings in them
      this.grid.road.query(cx, cz, W + 30).forEach((sg) => { if (sg.road === road) { sg.kerbGaps = undefined; sg.deco = undefined } })
      this.fuelAreas ||= []
      this.fuelAreas.push(station)
      // the concrete apron, drawn with the road markings so it lies flat under everything
      const corner = (u, n) => [cx + seg.ux * u + nx * n, 0.012, cz + seg.uz * u + nz * n]
      this.grid.marking.insertBox({
        p: [...corner(-W / 2, -D / 2 - 0.6), ...corner(W / 2, -D / 2 - 0.6), ...corner(W / 2, D / 2), ...corner(-W / 2, D / 2)],
        x: cx, z: cz, r: Math.max(W, D) / 2 + 2, rgb: [178, 176, 168],
      }, cx - W, cz - W, cx + W, cz + W)
      // the kiosk (sales office and toilets) at the back corner: a real little building
      const ku = W / 2 - 4.5
      const kn = D / 2 - 2.6
      const k = (u, n) => ({ x: cx + seg.ux * u + nx * n, z: cz + seg.uz * u + nz * n })
      const ring = [k(ku - 3.5, kn - 2.2), k(ku + 3.5, kn - 2.2), k(ku + 3.5, kn + 2.2), k(ku - 3.5, kn + 2.2)]
      this.buildFromRing(`fuel_${seed}`, ring, { building: 'yes', 'building:levels': '1', fuelKiosk: true })
    })
  }

  // Roads that arrive with a later tile may run under buildings already standing from an earlier
  // one: those are rebuilt, trimmed back to the footpath like the rest.
  reclearBuildings(roads) {
    const redo = new Set()
    roads.forEach((road) => {
      if (road.elevated || road.priority < 2 || !road.segs) return
      road.segs.forEach((seg) => {
        if (seg.v) return
        this.grid.building.query(seg.mx, seg.mz, seg.len / 2 + road.half + 2).forEach((b) => {
          if (redo.has(b) || b.src?.fuelKiosk) return
          const hit = b.ring.some((p) => {
            const along = (p.x - seg.ax) * seg.ux + (p.z - seg.az) * seg.uz
            return along > -0.5 && along < seg.len + 0.5 && Math.abs((p.x - seg.ax) * seg.uz - (p.z - seg.az) * seg.ux) < road.half - 0.05
          })
          if (hit) redo.add(b)
        })
      })
    })
    const tag = this.tag
    redo.forEach((b) => {
      b.dead = true
      this.tag = b.tile
      this.buildFromRing(b.id, b.ring, b.src || { building: 'yes' }, b.baked)
    })
    this.tag = tag
  }

  // The shop front you are standing at (on foot, within reach of its door), if any:
  // { id, name, size, ellar, x, z }.
  shopNear(x, z, reach = 3) {
    let best = null
    let bestD = reach
    this.grid.building.query(x, z, 30).forEach((b) => {
      if (b.dead) return
      b.faces.forEach((face, fi) => {
        const win = face.win
        if (!win?.shop) return
        const nx = win.uz
        const nz = -win.ux
        win.shop.units.forEach((unit, k) => {
          const u = (unit.u0 + unit.u1) / 2
          const px = win.ax + win.ux * u + nx * 0.9
          const pz = win.az + win.uz * u + nz * 0.9
          // anywhere along the front counts, not just its middle
          const along = (x - win.ax) * win.ux + (z - win.az) * win.uz
          const out = (x - win.ax) * nx + (z - win.az) * nz
          if (along < unit.u0 - 0.3 || along > unit.u1 + 0.3 || out < -0.2 || out > reach) return
          const d = Math.abs(out - 0.9) + Math.abs(along - u) * 0.1
          if (d < bestD && this.reachable(px, pz)) { bestD = d; best = { id: `${b.id}:${fi}:${k}`, name: unit.name, size: unit.size, ellar: unit.ellar, x: px, z: pz } }
        })
      })
    })
    return best
  }

  // Every shop front (by type, with its Ellar flag) and petrol bunk within radius of (x, z), for
  // the map's place lists. [{ id, name, ellar, x, z, d }] nearest first.
  placesAround(x, z, radius = 1200) {
    const out = []
    const seen = new Set()
    this.grid.building.query(x, z, radius).forEach((b) => {
      if (b.dead) return
      b.faces.forEach((face, fi) => {
        const win = face.win
        if (!win?.shop) return
        const nx = win.uz
        const nz = -win.ux
        win.shop.units.forEach((unit, k) => {
          const id = `${b.id}:${fi}:${k}`
          if (seen.has(id)) return
          seen.add(id)
          const u = (unit.u0 + unit.u1) / 2
          const px = win.ax + win.ux * u + nx * 0.9
          const pz = win.az + win.uz * u + nz * 0.9
          const d = Math.hypot(px - x, pz - z)
          if (d <= radius && this.reachable(px, pz)) out.push({ id, name: unit.name, ellar: !!unit.ellar, x: px, z: pz, d })
        })
      })
    })
    this.grid.fill.query(x, z, radius).forEach((item) => {
      if (item.type !== 'fuel' || item.dead) return
      const id = `fuel:${Math.round(item.px)}:${Math.round(item.pz)}`
      if (seen.has(id)) return
      seen.add(id)
      const d = Math.hypot(item.px - x, item.pz - z)
      if (d <= radius && this.reachable(item.px, item.pz)) out.push({ id, name: 'Petrol Bunk', ellar: false, fuel: true, x: item.px, z: item.pz, d })
    })
    return out.sort((p, q) => p.d - q.d)
  }

  // A home for the player: a small house near (x, z) on a proper street, with no shop in it.
  // Its front door goes on the wall that faces the road. Returns { x, z, ux, uz, nx, nz }.
  // ok(door): an extra test (the game checks you can actually drive there).
  pickHome(x, z, ok = () => true) {
    const options = []
    this.grid.building.query(x, z, 700).forEach((b) => {
      if (b.dead || b.r < 3 || b.r > 16 || b.height > 20) return
      if (b.faces.some((f) => f.win?.shop)) return
      if (!this.reachable(b.x, b.z)) return
      // a house close by, preferring a modest one
      const d = Math.hypot(b.x - x, b.z - z) + (b.r > 11 ? 120 : 0)
      if (d > 25) options.push([d, b])
    })
    options.sort((p, q) => p[0] - q[0])
    for (const [, b] of options.slice(0, 40)) {
      const door = this.doorOf(b)
      if (door && this.homeOk(door) && ok(door)) return door
    }
    return null
  }

  // A front door you can get to: in a driven hexagon, facing a road that's in the game.
  homeOk(door) {
    if (!door) return false
    const fx = door.x + door.nx * 4
    const fz = door.z + door.nz * 4
    if (!this.reachable(door.x, door.z) || !this.reachable(fx, fz)) return false
    if (!this.coverage) return true
    return this.grid.road.query(fx, fz, 16).some((s) => (
      !s.v && !s.road.elevated && s.road.driven !== false && !s.road.pts[s.i]?.out && !s.road.pts[s.i + 1]?.out
      && distToSegment(fx, fz, s.ax, s.az, s.bx, s.bz) < s.road.half + 8
    ))
  }

  doorOf(b) {
    let best = null
    let bestD = 13
    for (const face of b.faces) {
      const win = face.win
      if (!win || win.y0 > 0.5 || win.len < 2.6) continue
      const nx = win.uz
      const nz = -win.ux
      const mx = win.ax + win.ux * win.len / 2
      const mz = win.az + win.uz * win.len / 2
      const seg = this.grid.road.query(mx + nx * 5, mz + nz * 5, 16).find((s) => !s.v && !s.road.elevated && s.road.priority >= 1 && distToSegment(mx + nx * 5, mz + nz * 5, s.ax, s.az, s.bx, s.bz) < s.road.half + 7)
      if (!seg) continue
      const d = distToSegment(mx, mz, seg.ax, seg.az, seg.bx, seg.bz)
      if (d < bestD) { bestD = d; best = { x: mx + nx * 0.06, z: mz + nz * 0.06, ux: win.ux, uz: win.uz, nx, nz, building: b.id } }
    }
    return best
  }

  // The player's front door, drawn on the house (a door, a lit house number and a marker).
  setHome(door) {
    if (this.homeItem) this.homeItem.dead = true
    if (!door) { this.homeItem = null; return }
    this.homeItem = { type: 'home', ...door, far: true }
    this.doorRev = (this.doorRev || 0) + 1 // (the house's door moves to here: its wall is cut again)
    this.grid.fill.insertBox(this.homeItem, door.x - 3, door.z - 3, door.x + 3, door.z + 3)
  }

  // Your garage: the nearest other building to your home with a road-facing wall (no shop in it),
  // its shutter on that wall. Worked out again from the home each time, so it needs no saving.
  pickGarage(home) {
    if (!home) return null
    const options = []
    this.grid.building.query(home.x, home.z, 90).forEach((b) => {
      if (b.dead || b.id === home.building || b.r < 3 || b.r > 20) return
      if (b.faces.some((f) => f.win?.shop)) return
      options.push([Math.hypot(b.x - home.x, b.z - home.z), b])
    })
    options.sort((p, q) => p[0] - q[0])
    for (const [, b] of options.slice(0, 30)) {
      const door = this.doorOf(b)
      if (door && this.homeOk(door) && Math.hypot(door.x - home.x, door.z - home.z) > 4) return door
    }
    return null
  }

  setGarage(door) {
    if (this.garageItem) this.garageItem.dead = true
    if (!door) { this.garageItem = null; return }
    this.garageItem = { type: 'garage', ...door, far: true }
    this.doorRev = (this.doorRev || 0) + 1
    this.grid.fill.insertBox(this.garageItem, door.x - 3, door.z - 3, door.x + 3, door.z + 3)
    this.clearGarageDrive()
  }

  // A way out for the car: the compound wall (and its gate) between your garage's shutter and the
  // street is opened up, as wide as the shutter, straight out to the road. Only that stretch:
  // the rest of the wall stays. (Run again when more walls load nearby.)
  clearGarageDrive() {
    const g = this.garageItem
    if (!g || g.dead) return
    const HW = 1.9 // half the opening
    // how far out the road starts
    let reach = 4
    while (reach < 20 && !this.isOnRoad(g.x + g.nx * reach, g.z + g.nz * reach, 0.2)) reach += 0.5
    // garage frame: t out of the shutter, s along its face
    const T = (x, z) => (x - g.x) * g.nx + (z - g.z) * g.nz
    const S = (x, z) => (x - g.x) * g.ux + (z - g.z) * g.uz
    let changed = false
    this.grid.fill.query(g.x + g.nx * reach / 2, g.z + g.nz * reach / 2, reach / 2 + 8).forEach((o) => {
      if (o.dead) return
      if (o.type === 'gate') {
        const t = T(o.x, o.z)
        const w = (o.width || 3) / 2
        if (t > 0.2 && t < reach + 0.5 && Math.abs(S(o.x, o.z)) < HW + w) { o.dead = true; changed = true }
        return
      }
      if (o.type !== 'wall') return
      const ta = T(o.ax, o.az)
      const tb = T(o.bx, o.bz)
      if (Math.max(ta, tb) < 0.2 || Math.min(ta, tb) > reach + 0.5) return
      const sa = S(o.ax, o.az)
      const sb = S(o.bx, o.bz)
      if (Math.abs(ta - tb) < 0.6) {
        // across the way out: keep what is either side of the opening
        const lo = Math.min(sa, sb)
        const hi = Math.max(sa, sb)
        if (hi < -HW || lo > HW) return
        o.dead = true
        changed = true
        const keep = (u0, u1) => {
          if (u1 - u0 < 0.5) return
          const at = (u) => {
            const k = (u - sa) / ((sb - sa) || 1e-6) // along the wall from a to b
            return { x: o.ax + (o.bx - o.ax) * k, z: o.az + (o.bz - o.az) * k }
          }
          const A = at(sa < sb ? u0 : u1)
          const B = at(sa < sb ? u1 : u0)
          const len = Math.hypot(B.x - A.x, B.z - A.z)
          const piece = { ...o, ax: A.x, az: A.z, bx: B.x, bz: B.z, mx: (A.x + B.x) / 2, mz: (A.z + B.z) / 2, len, dead: false, garageCut: true }
          this.grid.fill.insertBox(piece, Math.min(A.x, B.x) - 1, Math.min(A.z, B.z) - 1, Math.max(A.x, B.x) + 1, Math.max(A.z, B.z) + 1)
        }
        keep(lo, -HW)
        keep(HW, hi)
      } else if (Math.abs((sa + sb) / 2) < HW) {
        // a wall running out across the opening itself (a side wall in the way): it goes
        o.dead = true
        changed = true
      }
    })
    if (changed) this.fillRev = (this.fillRev || 0) + 1
  }

  inFuelArea(x, z, pad = 0) {
    return Boolean(this.fuelAreas?.some((s) => Math.abs(s.x - x) < 40 && Math.abs(s.z - z) < 40 && s.inside(x, z, pad)))
  }

  // Footprints (OSM's, and the machine-traced ones especially) often spill onto the carriageway.
  // Any corner standing on a proper road is pushed back to the edge of its footpath; a building
  // that would be squashed to a sliver by that is dropped.
  clearOfRoads(ring) {
    if (ring.length < 3) return ring
    const areaOf = (pts) => {
      let a = 0
      for (let i = 0; i < pts.length; i += 1) {
        const p = pts[i]
        const q = pts[(i + 1) % pts.length]
        a += p.x * q.z - q.x * p.z
      }
      return Math.abs(a) / 2
    }
    let cx = 0
    let cz = 0
    ring.forEach((p) => { cx += p.x / ring.length; cz += p.z / ring.length })
    const before = areaOf(ring)
    const out = ring.map((p) => ({ x: p.x, z: p.z }))
    let moved = false
    for (let pass = 0; pass < 2; pass += 1) {
      out.forEach((p) => {
        this.grid.road.query(p.x, p.z, 16).forEach((seg) => {
          if (seg.v || seg.road.elevated || seg.road.priority < 2) return
          const along = (p.x - seg.ax) * seg.ux + (p.z - seg.az) * seg.uz
          if (along < -0.5 || along > seg.len + 0.5) return
          const lateral = (p.x - seg.ax) * seg.uz - (p.z - seg.az) * seg.ux
          const limit = Math.min(seg.road.curb || seg.road.half + 1, seg.road.half + 1.6)
          if (Math.abs(lateral) >= limit) return
          // which side: the side the corner is on, or (on the centre line) the building's side
          let side = Math.sign(lateral)
          if (Math.abs(lateral) < 0.3 || !side) side = Math.sign((cx - seg.ax) * seg.uz - (cz - seg.az) * seg.ux) || 1
          const push = side * limit - lateral
          p.x += seg.uz * push
          p.z -= seg.ux * push
          moved = true
        })
      })
    }
    if (!moved) return ring
    const after = areaOf(out)
    if (after < 5 || after < before * 0.4) return []
    return cleanRing(out)
  }

  // A wall that fronts a proper road (within a few metres, outside it) gets shops on its ground
  // floor: a signboard, and an open, lit shop front or a rolled-down shutter. A long wall is a row
  // of small shops; a business that needs a wide front (a restaurant, a supermarket, a hotel)
  // only takes a wall long enough for it.
  shopFor(p, q, ux, uz, len, seed) {
    if (len < 3) return null
    const mx = (p.x + q.x) / 2 + uz * 7
    const mz = (p.z + q.z) / 2 - ux * 7
    const road = this.grid.road.query(mx, mz, 14).find((seg) => (
      !seg.v && seg.road.priority >= 2 && !seg.road.elevated && distToSegment(mx, mz, seg.ax, seg.az, seg.bx, seg.bz) <= seg.road.half + 5
    ))
    if (!road || !this.reachable(mx, mz)) return null
    const r = (k) => ((seed >>> k) ^ (seed * 31 >>> (k + 3))) >>> 0
    const at = (u) => ({ x: p.x + ux * u + uz * 2, z: p.z + uz * u - ux * 2 }) // just outside the wall
    const nearest = (c, reach, test) => {
      let found = null
      let bestD = reach
      this.grid.poi.query(c.x, c.z, reach).forEach((o) => {
        if (o.used || o.store || !test(o)) return
        const d = Math.hypot(o.x - c.x, o.z - c.z)
        if (d < bestD) { bestD = d; found = o }
      })
      return found
    }
    // Mapillary saw shop signboards here: a row of real shops (or, where it has photographed the
    // street and seen none, more likely a plain wall)
    const mid = at(len / 2)
    const seen = this.grid.poi.query(mid.x, mid.z, len / 2 + 3).some((o) => o.store && Math.hypot(o.x - mid.x, o.z - mid.z) < len / 2 + 3)
    const surveyed = this.mlyCells?.has(`${Math.floor(mid.x / 25)},${Math.floor(mid.z / 25)}`)

    const unit = (u0, u1, k, poi) => {
      const m = Math.imul((seed ^ Math.imul(k + 1, 0x9e3779b1)) >>> 0, 2654435761) >>> 0
      return {
        u0, u1,
        name: poi ? poi.label : SHOP_KIND[(m >>> 3) % SHOP_KIND.length],
        size: poi?.size || 0,
        board: SHOP_BOARDS[(m >>> 11) % SHOP_BOARDS.length],
        open: (m >>> 17) % 4 !== 0,
        awning: (m >>> 21) % 3 === 0,
        ellar: (m >>> 25) % (poi?.size ? 4 : 9) === 0, // a special shop: half the bill may be paid in Ellars
      }
    }

    // a big business takes a front of its own size, centred where it really is on this wall;
    // the rest of the wall is a row of small shops either side of it
    const slots = [] // { u0, u1, poi, big }
    const big = nearest(mid, Math.max(10, len / 2 + 4), (o) => o.size > 0 && len >= MIN_FRONT[o.size])
    let spans = [[0, len]]
    if (big) {
      big.used = true
      const fw = Math.min(len, MAX_FRONT[big.size])
      const where = (big.x - p.x) * ux + (big.z - p.z) * uz
      const b0 = clamp(where - fw / 2, 0, len - fw)
      slots.push({ u0: b0, u1: b0 + fw, poi: big })
      spans = [[0, b0], [b0 + fw, len]]
    }
    // small shops, one every ~4.5 m, each taking the nearest real shop point
    let real = big ? 1 : 0
    spans.forEach(([a, b]) => {
      if (b - a < 2.6) return
      const n = Math.max(1, Math.round((b - a) / SHOP_UNIT))
      const step = (b - a) / n
      for (let k = 0; k < n; k += 1) {
        const u0 = a + k * step
        const poi = nearest(at(u0 + step / 2), Math.max(6, step / 2 + 3), (o) => !o.size)
        if (poi) { poi.used = true; real += 1 }
        slots.push({ poi, u0, u1: u0 + step })
      }
    })
    if (!real && !seen) {
      if (surveyed ? r(3) % 3 !== 0 : seed % 5 === 0) return null // a plain wall
    }
    slots.sort((x, y) => x.u0 - y.u0)
    return {
      units: slots
        .filter((o, k) => o.poi || seen || real || (r(4 + k) % 5 !== 0)) // the odd gap between shops
        .map((o, k) => unit(Math.max(0.35, o.u0 + 0.3), Math.min(len - 0.35, o.u1 - 0.3), k, o.poi)),
    }
  }

  // ML footprints (Microsoft / Google via Overture) fill the many blocks OSM hasn't mapped yet.
  addBakedBuilding(id, points, floors) {
    let cx = 0
    let cz = 0
    points.forEach((p) => { cx += p.x / points.length; cz += p.z / points.length })
    if (this.grid.building.query(cx, cz, 2).some((b) => pointInRing(b.ring, cx, cz))) return
    if (this.isOnRoad(cx, cz, -1.2)) return
    this.buildFromRing(id, points, floors > 0 ? { building: 'yes', 'building:levels': String(floors) } : { building: 'yes' }, true)
  }

  buildFromRing(id, points, t, baked = false) {
    // a toll plaza's canopy traced as a building: the plaza draws its own
    if (t.barrier === 'toll_booth' || /toll\s*(plaza|gate|booth)/i.test(t.name || '')) return
    const ring = t.fuelKiosk ? cleanRing(points) : this.clearOfRoads(cleanRing(points))
    if (ring.length < 3) return
    if (this.tollSeeds?.length) {
      // the toll office and the like beside a plaza are offices, not shops
      const c = ring[0]
      if (this.tollSeeds.some((seed) => Math.hypot(seed.x - c.x, seed.z - c.z) < 160)) t = { ...t, tollOffice: true }
    }
    if (!t.fuelKiosk && this.fuelAreas?.length) {
      let mx = 0
      let mz = 0
      ring.forEach((p) => { mx += p.x / ring.length; mz += p.z / ring.length })
      if (this.inFuelArea(mx, mz, 1)) return // a petrol bunk's canopy, traced as a building
    }

    let area2 = 0
    for (let i = 0; i < ring.length; i += 1) {
      const p = ring[i]
      const q = ring[(i + 1) % ring.length]
      area2 += p.x * q.z - q.x * p.z
    }
    if (Math.abs(area2) / 2 < 5) return
    if (!t.fuelKiosk && this.ringUnderDeck(ring)) return // nothing stands inside a flyover
    if (area2 < 0) ring.reverse() // make it counter-clockwise (x/z plane) so wall normals point outward
    const area = Math.abs(area2) / 2
    const h = hashString(id)
    const type = t.building

    // ---- roof shape (Chennai: flat concrete roofs are the norm)
    const rect = isRectangle(ring)
    const shapeMap = {
      gabled: 'gabled', gambrel: 'gabled', saltbox: 'gabled', round: 'gabled',
      hipped: 'hipped', 'half-hipped': 'hipped', mansard: 'hipped',
      pyramidal: 'pyramidal', dome: 'pyramidal', cone: 'pyramidal',
      flat: 'flat', skillion: 'flat', mono_pitched: 'flat',
    }
    let shape = shapeMap[(t['roof:shape'] || '').toLowerCase()] || ''
    if (!shape) shape = PITCHED_DEFAULT.has(type) && h % 7 === 0 ? 'hipped' : 'flat'
    if ((shape === 'gabled' || shape === 'hipped') && !rect) {
      shape = ring.length <= 8 && area < 600 && isConvex(ring) ? 'pyramidal' : 'flat'
    }
    if (shape === 'pyramidal' && (ring.length > 10 || area > 900 || !isConvex(ring))) shape = 'flat'
    const pitched = shape !== 'flat'

    // ---- heights
    const levels = num(t['building:levels'])
    const minLevel = num(t['building:min_level'])
    let minH = num(t.min_height)
    if (!Number.isFinite(minH)) minH = Number.isFinite(minLevel) ? minLevel * LEVEL_HEIGHT : 0
    let roofH = 0
    if (pitched) {
      roofH = num(t['roof:height'])
      if (!Number.isFinite(roofH)) {
        const shortSide = rect
          ? Math.min(
            Math.hypot(ring[1].x - ring[0].x, ring[1].z - ring[0].z),
            Math.hypot(ring[2].x - ring[1].x, ring[2].z - ring[1].z),
          )
          : Math.sqrt(area)
        roofH = clamp(shortSide * 0.28, 1.2, 4.5)
      }
    }
    let total = num(t.height)
    if (!Number.isFinite(total)) {
      if (!Number.isFinite(levels) && TYPE_HEIGHT[type]) {
        total = TYPE_HEIGHT[type] + roofH
      } else {
        let lv = levels
        if (!Number.isFinite(lv)) {
          lv = TYPE_LEVELS[type]
          if (!lv) {
            // typical Chennai stock: G+1 / G+2 houses, G+3 / G+4 flats, taller commercial blocks
            if (area < 60) lv = 1 + (h % 2)
            else if (area < 160) lv = 2 + (h % 2)
            else if (area < 450) lv = 2 + (h % 3)
            else if (area < 1500) lv = 3 + (h % 4)
            else lv = 4 + (h % 6)
          }
        }
        total = lv * LEVEL_HEIGHT + roofH
      }
    }
    total = clamp(total, 2.5, 160)
    minH = clamp(minH, 0, total - 2)
    roofH = Math.min(roofH, (total - minH) * 0.6)
    const wallTop = total - roofH
    const floors = Math.max(1, Math.round((wallTop - minH) / LEVEL_HEIGHT))
    const floorH = (wallTop - minH) / floors

    // ---- colours
    const wallRgb = parseColor(t['building:colour'] || t.colour) || WALL_PALETTE[h % WALL_PALETTE.length]
    const roofRgb = parseColor(t['roof:colour']) || (pitched ? ROOF_PITCHED : ROOF_FLAT)[(h >>> 5) % 4]

    // ---- faces
    let cx = 0
    let cz = 0
    ring.forEach((p) => { cx += p.x / ring.length; cz += p.z / ring.length })
    const center3 = [cx, (minH + total) / 2, cz]
    const faces = []
    const addFace = (pts, rgb, normal, extra = {}, center = center3) => {
      const fc = [0, 0, 0]
      pts.forEach((p) => { fc[0] += p[0] / pts.length; fc[1] += p[1] / pts.length; fc[2] += p[2] / pts.length })
      let n = normal
      if (!n) {
        n = newellNormal(pts)
        if ((fc[0] - center[0]) * n[0] + (fc[1] - center[1]) * n[1] + (fc[2] - center[2]) * n[2] < 0) {
          n = [-n[0], -n[1], -n[2]]
        }
      }
      faces.push({ p: pts.flat(), n, c: fc, rgb: shade(rgb, n), base: rgb, ...extra })
    }

    for (let i = 0; i < ring.length; i += 1) {
      const p = ring[i]
      const q = ring[(i + 1) % ring.length]
      const dx = q.x - p.x
      const dz = q.z - p.z
      const len = Math.hypot(dx, dz)
      if (len < 0.2) continue
      addFace(
        [[p.x, minH, p.z], [q.x, minH, q.z], [q.x, wallTop, q.z], [p.x, wallTop, p.z]],
        wallRgb,
        [dz / len, 0, -dx / len],
        len >= 3 ? { win: { ax: p.x, az: p.z, ux: dx / len, uz: dz / len, len, y0: minH, floors, floorH, seed: (h + i * 7919) >>> 0, shop: minH < 0.5 && !t.fuelKiosk && !t.tollOffice && !t.noShop ? this.shopFor(p, q, dx / len, dz / len, len, (h + i * 7919) >>> 0) : null } } : {},
      )
    }

    if (shape === 'flat') {
      addFace(ring.map((p) => [p.x, wallTop, p.z]), roofRgb, [0, 1, 0])
      // rooftop clutter: water tank or stair head, so flat roofs don't read as blank slabs
      if (area > 40 && area < 900 && wallTop - minH >= 5 && h % 5 < 3) {
        const big = area > 120 && h % 2 === 0
        const size = big ? 2.6 : 1.3
        const bh = big ? 2.4 : 1.3
        let bx = cx
        let bz = cz
        if (big) {
          bx = cx + (ring[0].x - cx) * 0.45
          bz = cz + (ring[0].z - cz) * 0.45
        }
        if (!pointInRing(ring, bx, bz)) { bx = cx; bz = cz }
        if (pointInRing(ring, bx, bz)) {
          const el = Math.hypot(ring[1].x - ring[0].x, ring[1].z - ring[0].z) || 1
          const ux = (ring[1].x - ring[0].x) / el
          const uz = (ring[1].z - ring[0].z) / el
          const vx = -uz
          const vz = ux
          const hs = size / 2
          const corner = (a, b) => [bx + ux * hs * a + vx * hs * b, bz + uz * hs * a + vz * hs * b]
          const base = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]
          const rgb = big ? wallRgb : [48, 52, 56]
          const boxCenter = [bx, wallTop + bh / 2, bz]
          for (let i = 0; i < 4; i += 1) {
            const a = base[i]
            const b = base[(i + 1) % 4]
            addFace(
              [[a[0], wallTop, a[1]], [b[0], wallTop, b[1]], [b[0], wallTop + bh, b[1]], [a[0], wallTop + bh, a[1]]],
              rgb, null, {}, boxCenter,
            )
          }
          addFace(base.map((a) => [a[0], wallTop + bh, a[1]]), big ? roofRgb : [70, 74, 78], [0, 1, 0])
        }
      }
    } else if (shape === 'pyramidal') {
      const apex = [cx, total, cz]
      for (let i = 0; i < ring.length; i += 1) {
        const p = ring[i]
        const q = ring[(i + 1) % ring.length]
        addFace([[p.x, wallTop, p.z], [q.x, wallTop, q.z], apex], roofRgb, null)
      }
    } else {
      // gabled / hipped on a rectangular footprint
      const l01 = Math.hypot(ring[1].x - ring[0].x, ring[1].z - ring[0].z)
      const l12 = Math.hypot(ring[2].x - ring[1].x, ring[2].z - ring[1].z)
      const r = l01 >= l12 ? ring : [ring[1], ring[2], ring[3], ring[0]]
      const longLen = Math.max(l01, l12)
      const shortLen = Math.min(l01, l12)
      const mid = (a, b) => ({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 })
      const m30 = mid(r[3], r[0])
      const m12 = mid(r[1], r[2])
      let ra = m30
      let rb = m12
      if (shape === 'hipped') {
        const k = Math.min(0.5, shortLen / 2 / longLen)
        ra = { x: m30.x + (m12.x - m30.x) * k, z: m30.z + (m12.z - m30.z) * k }
        rb = { x: m30.x + (m12.x - m30.x) * (1 - k), z: m30.z + (m12.z - m30.z) * (1 - k) }
      }
      const base = (p) => [p.x, wallTop, p.z]
      const top = (p) => [p.x, total, p.z]
      addFace([base(r[0]), base(r[1]), top(rb), top(ra)], roofRgb, null)
      addFace([base(r[2]), base(r[3]), top(ra), top(rb)], roofRgb, null)
      const endRgb = shape === 'gabled' ? wallRgb : roofRgb
      addFace([base(r[1]), base(r[2]), top(rb)], endRgb, null)
      addFace([base(r[3]), base(r[0]), top(ra)], endRgb, null)
    }

    let radius = 0
    let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity
    ring.forEach((p) => {
      radius = Math.max(radius, Math.hypot(p.x - cx, p.z - cz))
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z)
    })
    const building = { id, ring, faces, x: cx, z: cz, r: radius, height: total, minX, maxX, minZ, maxZ, baked, tile: this.tag, src: t }
    this.grid.building.insertBox(building, minX, minZ, maxX, maxZ)
  }

  /* ---- queries ---- */

  isOnRoad(x, z, margin = 0.5) {
    return this.grid.road.query(x, z, 14).some((seg) => (
      !seg.v && distToSegment(x, z, seg.ax, seg.az, seg.bx, seg.bz) <= seg.road.half + margin
    ))
  }

  // Nearest road (ground or deck at the car's height) and its segment, for street names and traffic.
  roadAt(x, z, y = 0) {
    let best = null
    let bestD = Infinity
    const consider = (seg, h) => {
      if (seg.v || Math.abs(h - y) > 1.6) return
      const d = distToSegment(x, z, seg.ax, seg.az, seg.bx, seg.bz)
      if (d < seg.road.half + 1.5 && d < bestD) { bestD = d; best = seg }
    }
    this.grid.road.query(x, z, 14).forEach((seg) => consider(seg, 0))
    this.grid.deck.query(x, z, 14).forEach((seg) => {
      const along = clamp((x - seg.ax) * seg.ux + (z - seg.az) * seg.uz, 0, seg.len)
      consider(seg, seg.ya + (seg.yb - seg.ya) * (along / seg.len))
    })
    return best
  }

  // What the ground underfoot is, for footsteps: 'asphalt' | 'paving' | 'gravel' | 'dirt' |
  // 'grass' | 'sand' | 'leaves'.
  surfaceAt(x, z) {
    if (this.dragAt && this.dragAt(x, z, 0.4) > 0.05) return 'leaves'
    let best = null
    this.grid.road.query(x, z, 14).forEach((seg) => {
      if (seg.v || seg.road.elevated) return
      const d = distToSegment(x, z, seg.ax, seg.az, seg.bx, seg.bz)
      const kind = d < seg.road.half ? (seg.road.unpaved ? 'gravel' : 'asphalt') : d < (seg.road.curb || seg.road.half + 1.5) ? (seg.road.unpaved ? 'dirt' : 'paving') : null
      if (kind && (!best || d < best.d)) best = { d, kind }
    })
    if (best) return best.kind
    let ground = 'dirt' // bare, dusty ground between things
    this.grid.area.query(x, z, 1).forEach((area) => {
      if (area.kind === 'water' || !pointInRing(area.ring, x, z)) return
      if (area.kind === 'sand') ground = 'sand'
      else if (/grass|farm|forest|scrub/.test(area.kind)) ground = 'grass'
    })
    return ground
  }

  areaAt(x, z) {
    let best = null
    let bestScore = Infinity
    this.grid.place.query(x, z, 2500).forEach((place) => {
      const score = Math.hypot(place.x - x, place.z - z) * (place.rank === 2 ? 0.75 : 1)
      if (score < bestScore && score < 2600) { bestScore = score; best = place }
    })
    return best?.name || ''
  }

  // Why findSpawn found nothing, in a few numbers, for the error a player can screenshot:
  // tiles (ready/failed), road pieces near the spot, how many of those are driven / unpaved,
  // the coverage hexagons known, whether this device can work out a hexagon, and the map source
  spawnReport(x0, z0) {
    const tiles = [...this.tiles.values()]
    const near = this.grid.road.query(x0, z0, 360)
    const roads = new Set(near.map((s) => s.road))
    const driven = [...roads].filter((r) => r.driven !== false).length
    const unpaved = [...roads].filter((r) => r.unpaved).length
    const cells = this.coverage?.cells
    const here = this.cellAt(x0, z0)
    const parts = [
      `tiles ${tiles.filter((t) => t.state === 'ready').length}/${tiles.length}`,
      `roads ${roads.size}`,
      `driven ${driven}`,
      `unpaved ${unpaved}`,
      `hexes ${cells ? cells.size : 'none'}`,
      `hex ${here ? (cells?.has(here) ? 'in' : 'out') : 'error'}`,
      `src ${this.lastSource || '?'}`,
    ]
    return parts.join(', ')
  }

  findSpawn(x0 = 0, z0 = 0) {
    for (const radius of [40, 90, 180, 360]) {
      let best = null
      let bestScore = Infinity
      this.grid.road.query(x0, z0, radius).forEach((seg) => {
        if (seg.v || seg.len < 6 || seg.road.unpaved || seg.road.driven === false) return
        const t = clamp((x0 - seg.ax) * seg.ux + (z0 - seg.az) * seg.uz, 2, seg.len - 2)
        const px = seg.ax + seg.ux * t
        const pz = seg.az + seg.uz * t
        const d = Math.hypot(px - x0, pz - z0)
        const score = d - seg.road.priority * 4
        if (d <= radius && score < bestScore) { bestScore = score; best = { seg, px, pz } }
      })
      if (best) {
        const { seg } = best
        const dir = seg.road.reverse ? -1 : 1
        const dx = seg.ux * dir
        const dz = seg.uz * dir
        // keep left: two-way roads in the left half, one-way roads in the left-most lane
        const offset = seg.road.oneway ? seg.road.half * 0.45 : seg.road.half * 0.5
        return {
          x: best.px - dz * offset,
          z: best.pz + dx * offset,
          heading: Math.atan2(-dx, dz),
        }
      }
    }
    return null
  }

  // Height of the drivable surface under (x, z): the highest deck (or the ground) the car can step up
  // onto from where it is now. Raised decks well above the car are ignored, so you can drive under a
  // flyover, and a car whose deck ends simply falls back to the ground.
  heightAt(x, z, currentY) {
    const deck = this.deckSurface(x, z, currentY + 0.6)
    return deck ?? this.bumpLift(x, z) // on the ground: up and over a speed breaker, never through it
  }

  // Height of a speed breaker's hump at (x, z) (0 off it): what someone walking across stands on.
  bumpLift(x, z) {
    let lift = 0
    this.grid.bump.query(x, z, 2).forEach((b) => {
      const u = (x - b.x) * b.ux + (z - b.z) * b.uz
      const s = (x - b.x) * b.rx + (z - b.z) * b.rz
      if (Math.abs(u) >= 0.75 || Math.abs(s) > b.hw + 0.3) return
      const c = Math.cos((u / 0.75) * Math.PI / 2)
      lift = Math.max(lift, (b.worn ? 0.15 : 0.18) * c * c)
    })
    return lift
  }

  // Height of the highest deck under (x, z) that is no higher than `limit`, or null.
  // Each 4 m piece only counts over its own length: letting the next piece's (clamped) start
  // height win held the car flat along each piece and then lifted it at every joint - a staircase.
  // Off the ends of every piece (the outside of a bend) the nearest piece is used instead.
  deckSurface(x, z, limit) {
    let best = null
    let nearest = null
    let nearestD = Infinity
    this.grid.deck.query(x, z, 3).forEach((seg) => {
      const dx = x - seg.ax
      const dz = z - seg.az
      const raw = dx * seg.ux + dz * seg.uz
      const lateral = Math.abs(dx * seg.uz - dz * seg.ux)
      if (lateral > seg.road.half + 0.3) return
      if (raw >= 0 && raw <= seg.len) {
        const h = seg.ya + (seg.yb - seg.ya) * (raw / seg.len)
        if (h <= limit && (best === null || h > best)) best = h
        return
      }
      const along = clamp(raw, 0, seg.len)
      const gap = Math.abs(raw - along)
      if (gap > 1.5) return
      const h = seg.ya + (seg.yb - seg.ya) * (along / seg.len)
      if (h <= limit && gap < nearestD) { nearestD = gap; nearest = h }
    })
    return best ?? nearest
  }

  // Whether (x, z) is on a deck surface at about height y (the car is driving on it).
  deckBelow(x, z, y) {
    const h = this.deckSurface(x, z, y + 0.8)
    return h !== null && Math.abs(h - y) < 0.8
  }

  // Is (x, z) in the sea? Uses the nearest coastline segment's side.
  inSea(x, z, reach = 60) {
    let best = null
    let bestD = Infinity
    this.grid.coast.query(x, z, reach).forEach((seg) => {
      const d = distToSegment(x, z, seg.ax, seg.az, seg.bx, seg.bz)
      if (d < bestD) { bestD = d; best = seg }
    })
    if (!best || bestD > reach) return null
    const lateral = (x - best.ax) * best.uz - (z - best.az) * best.ux
    return lateral > 0 ? { seg: best, depth: bestD } : null
  }

  // How thick the undergrowth is at (x, z) for a body of radius r: 0 (clear) to 1 (deep in
  // bushes). Bushes don't stop you, they drag: the car slows, branches scrape.
  // Where a road segment has raised kerb stones (the same rule and junction trims the renderer
  // uses in segDetails): { t0, t1 } metres along the segment, or null. Cached on the segment.
  // Breaks in a segment's kerbs (petrol bunk driveways): [{ t0, t1, side }], side +1 / -1 as
  // the lateral sign. Cached on the segment (placeFuelStations clears it).
  kerbGaps(seg) {
    if (seg.kerbGaps !== undefined) return seg.kerbGaps
    const gaps = []
    if (this.fuelAreas?.length) {
      this.fuelAreas.forEach((st) => {
        st.drives?.forEach((dv) => {
          if (dv.road !== seg.road) return
          const along = (dv.x - seg.ax) * seg.ux + (dv.z - seg.az) * seg.uz
          if (!(along >= -dv.half && along <= seg.len + dv.half)) return // (or a zero-length piece)
          const lateral = (dv.x - seg.ax) * seg.uz - (dv.z - seg.az) * seg.ux
          if (Math.abs(lateral) > seg.road.half + 12) return
          gaps.push({ t0: along - dv.half, t1: along + dv.half, side: lateral >= 0 ? 1 : -1 })
        })
      })
    }
    // and wherever the kerb line would stand on another road's asphalt: a side road or a flyover
    // ramp merging alongside without a shared node (the kerb stones were left across its lanes)
    const road = seg.road
    const nx = seg.uz
    const nz = -seg.ux
    ;[1, -1].forEach((side) => {
      let run = null
      const off = side * (road.half + 0.11)
      for (let t = 0; t <= seg.len + 0.01; t += 1) {
        const x = seg.ax + seg.ux * t + nx * off
        const z = seg.az + seg.uz * t + nz * off
        const onOther = this.grid.road.query(x, z, 14).some((o) => !o.dead && o.road !== road && !o.road.elevated && !o.road.unpaved
          && distToSegment(x, z, o.ax, o.az, o.bx, o.bz) < o.road.half - 0.15)
          || this.grid.deck.query(x, z, 14).some((o) => {
            if (o.dead || o.road === road) return false
            const along = clamp((x - o.ax) * o.ux + (z - o.az) * o.uz, 0, o.len)
            if (o.ya + (o.yb - o.ya) * (along / (o.len || 1)) > 1.2) return false
            return distToSegment(x, z, o.ax, o.az, o.bx, o.bz) < o.road.half - 0.15
          })
        if (onOther && !run) run = { t0: t - 1.5, t1: t + 1.5, side }
        else if (onOther) run.t1 = t + 1.5
        else if (run && t > run.t1) { gaps.push(run); run = null }
      }
      if (run) gaps.push(run)
    })
    seg.kerbGaps = gaps
    return gaps
  }

  kerbSpan(seg) {
    if (seg.kerb !== undefined) return seg.kerb
    const road = seg.road
    if (seg.v || road.elevated || road.unpaved || road.priority < 3) { seg.kerb = null; return null }
    const trimAt = (node) => {
      if (!node || (this.nodeUse.get(node) || 0) < 2) return 0
      let w = 0
      ;(this.nodeRoads.get(node) || []).forEach(({ road: other }) => { if (other !== road) w = Math.max(w, other.half) })
      return w + 1.2
    }
    const t0 = trimAt(road.pts[seg.i].node)
    const t1 = seg.len - trimAt(road.pts[seg.i + 1].node)
    seg.kerb = t1 - t0 > 0.5 ? { t0, t1 } : null
    return seg.kerb
  }

  // Whether a camera of radius r at (x, y, z) would be inside something you can see into: a
  // building (below its roof), a tree's trunk or crown, a lamp post or a compound wall. The chase
  // camera and the story's shots pull in ahead of these.
  // thin: also lamp posts and poles (a moving chase camera would only pump in and out past them)
  cameraBlocked(x, z, y, r = 0.35, thin = true) {
    let hit = false
    this.grid.building.query(x, z, r + 1).forEach((b) => {
      if (hit || y > b.height + 0.4) return
      if (x + r < b.minX || x - r > b.maxX || z + r < b.minZ || z - r > b.maxZ) return
      if (circleVsRing(b.ring, x, z, r)) hit = true
    })
    if (hit) return true
    this.grid.tree.query(x, z, r + 4).forEach((tree) => {
      if (hit || tree.dead) return
      const d = Math.hypot(tree.x - x, tree.z - z)
      if (d < r + 0.35 && y < tree.h) hit = true
      else if (d < (tree.r || 2) * 0.85 + r && y > tree.h * 0.45 && y < tree.h + 0.3) hit = true
    })
    if (hit) return true
    // lamp posts and compound walls (low cameras: the story's roadside shots)
    const post = (lamp) => { if (!hit && y > lamp.y - 0.5 && y < lamp.y + 9 && Math.hypot(lamp.x - x, lamp.z - z) < r + 0.2) hit = true }
    if (thin) this.grid.lamp.query(x, z, r + 1).forEach(post)
    this.grid.fill.query(x, z, r + 2).forEach((item) => {
      if (hit) return
      if (thin && item.type === 'pole') post({ x: item.x, z: item.z, y: 0 })
      if (item.type !== 'wall' || y > (item.h || 2) + 0.3) return
      const along = clamp((x - item.ax) * item.ux + (z - item.az) * item.uz, 0, item.len)
      if (Math.hypot(x - (item.ax + item.ux * along), z - (item.az + item.uz * along)) < r + 0.15) hit = true
    })
    return hit
  }

  dragAt(x, z, r) {
    let drag = 0
    this.grid.fill.query(x, z, r + 2).forEach((item) => {
      if (item.type !== 'bush') return
      const d = Math.hypot(item.x - x, item.z - z)
      const reach = r + item.r
      if (d < reach) drag += (1 - d / reach) * clamp(item.h, 0.4, 1.5)
    })
    return Math.min(1, drag)
  }

  // Pushes a circle out of everything solid. Returns the corrected centre and the contact normal
  // (plus the traffic body it hit, if any, so the caller can share momentum with it).
  // lift: how far off the ground the body is (someone jumping): low kerbs, medians and dividers
  // it is above don't stop it
  // skipTraffic: for traffic itself (an NPC isn't pushed out of its own body)
  collideCircle(x, z, r, y = 0, lift = 0, skipTraffic = false) {
    let px = x
    let pz = z
    let hit = null

    this.grid.building.query(px, pz, r + 1).forEach((b) => {
      if (y > b.height + 0.5) return
      if (px + r < b.minX || px - r > b.maxX || pz + r < b.minZ || pz - r > b.maxZ) return
      const c = circleVsRing(b.ring, px, pz, r)
      if (!c) return
      px += c.nx * c.push
      pz += c.nz * c.push
      hit = { nx: c.nx, nz: c.nz }
    })

    const pushFromPoint = (cx, cz, radius) => {
      const dx = px - cx
      const dz = pz - cz
      const d = Math.hypot(dx, dz)
      if (d >= radius) return
      const nx = d < 1e-6 ? 1 : dx / d
      const nz = d < 1e-6 ? 0 : dz / d
      px += nx * (radius - d)
      pz += nz * (radius - d)
      hit = { nx, nz }
    }
    // On a deck (even the low start of a ramp) the street furniture of the road underneath -
    // its median barrier, lamps, signals, trees - is below the car, not in its way.
    const onDeck = this.deckBelow(px, pz, y)
    if (y < 1.5 && !onDeck) this.grid.tree.query(px, pz, r + 1).forEach((tree) => pushFromPoint(tree.x, tree.z, r + 0.4))
    // a pillar stands under its deck: solid only for cars down on the ground beneath it
    this.grid.pillar.query(px, pz, r + 1).forEach((pillar) => { if (y < pillar.y - 1.5) pushFromPoint(pillar.x, pillar.z, r + 0.7) })
    this.grid.vpillar.query(px, pz, r + 2).forEach((pillar) => { if (y < pillar.y - 3) pushFromPoint(pillar.x, pillar.z, r + (pillar.gap ? Math.min(pillar.metro ? 1 : 0.8, Math.max(0.35, pillar.gap / 2 - 0.3)) : pillar.metro ? 1 : 0.8)) })
    // metro construction hoardings: the whole fenced-off strip is solid
    if (y < 1.5 && !onDeck) {
      this.grid.works.query(px, pz, r + 4).forEach((w) => {
        const dx = px - w.ax
        const dz = pz - w.az
        const along = dx * w.ux + dz * w.uz
        if (along < -r || along > w.len + r) return
        const lateral = dx * w.uz - dz * w.ux
        const reach = w.hw + r
        if (Math.abs(lateral) >= reach) return
        // push out sideways, or out of an end if that's nearer
        const side = reach - Math.abs(lateral)
        const endA = along + r
        const endB = w.len + r - along
        if (side <= Math.min(endA, endB)) {
          const sgn = lateral >= 0 ? 1 : -1
          px += w.uz * sgn * side
          pz += -w.ux * sgn * side
          hit = { nx: w.uz * sgn, nz: -w.ux * sgn }
        } else if (endA < endB) {
          px -= w.ux * endA
          pz -= w.uz * endA
          hit = { nx: -w.ux, nz: -w.uz }
        } else {
          px += w.ux * endB
          pz += w.uz * endB
          hit = { nx: w.ux, nz: w.uz }
        }
      })
    }
    const poleCheck = (lamp) => { if (Math.abs(lamp.y - y) < 1.5) pushFromPoint(lamp.x, lamp.z, r + 0.16) }
    if (!onDeck) this.grid.lamp.query(px, pz, r + 1).forEach(poleCheck)
    // deck lamps stand on the parapet: same reach as the wall so they never poke into the lane
    this.grid.deckLamp.query(px, pz, r + 1).forEach((lamp) => { if (Math.abs(lamp.y - y) < 1.5) pushFromPoint(lamp.x, lamp.z, r * 0.85 + 0.05) })
    if (y < 1 && !onDeck) {
      this.grid.signal.query(px, pz, r + 1).forEach((head) => pushFromPoint(head.x, head.z, r + 0.18))
      this.grid.sign.query(px, pz, r + 1).forEach((sign) => pushFromPoint(sign.x, sign.z, r + 0.1))
      // compound walls by empty plots
      // an oriented box (u along, n across), pushed out of along its nearest side
      const pushFromBox = (cx, cz, ux, uz, hu, hn) => {
        const dx = px - cx
        const dz = pz - cz
        const lu = dx * ux + dz * uz
        const ln = dx * uz - dz * ux
        const qu = clamp(lu, -hu, hu)
        const qn = clamp(ln, -hn, hn)
        const ex = lu - qu
        const en = ln - qn
        const d = Math.hypot(ex, en)
        if (d >= r) return
        let nu; let nn; let push
        if (d > 1e-4) { nu = ex / d; nn = en / d; push = r - d } else {
          // centre inside the box: out through the nearest face
          const fu = hu - Math.abs(lu)
          const fn = hn - Math.abs(ln)
          if (fu < fn) { nu = Math.sign(lu) || 1; nn = 0; push = fu + r } else { nu = 0; nn = Math.sign(ln) || 1; push = fn + r }
        }
        const nx = ux * nu + uz * nn
        const nz = uz * nu - ux * nn
        px += nx * push
        pz += nz * push
        hit = { nx, nz }
      }
      this.grid.fill.query(px, pz, r + 5).forEach((item) => {
        if (item.dead) return
        if (tollSolid(item, pushFromBox)) return // toll islands, booms that are down, the board's posts
        // street furniture (Mapillary's, where it really stands) and the petrol bunk
        if (item.type === 'pole') { pushFromPoint(item.x, item.z, r + 0.15); return }
        if (item.type === 'tsign') { pushFromPoint(item.x, item.z, r + 0.06); return }
        if (item.type === 'bin') { pushFromPoint(item.x, item.z, r + 0.3); return }
        if (item.type === 'bench') { pushFromBox(item.x, item.z, item.ux, item.uz, 0.9, 0.3); return }
        if (item.type === 'billboard') { pushFromPoint(item.x + item.ux * 2.4, item.z + item.uz * 2.4, r + 0.1); pushFromPoint(item.x - item.ux * 2.4, item.z - item.uz * 2.4, r + 0.1); return }
        if (item.type === 'fuelIsland') { pushFromBox(item.x, item.z, item.ux, item.uz, 3.2, 0.7); return }
        if (item.type === 'fuelTotem') { pushFromBox(item.x, item.z, item.ux, item.uz, 0.75, 0.22); return }
        // (rubbish is soft: you drive or walk straight through it, no knock and no damage)
        if (item.type === 'heap') { if (item.kind !== 'garbage') pushFromPoint(item.x, item.z, r + Math.min(item.r || 0.8, 1.2) * 0.6); return }
        if (item.type === 'gate') { pushFromPoint(item.x + item.ux * 2, item.z + item.uz * 2, r + 0.25); pushFromPoint(item.x - item.ux * 2, item.z - item.uz * 2, r + 0.25); return }
        if (item.type !== 'wall') return
        const along = clamp((px - item.ax) * item.ux + (pz - item.az) * item.uz, 0, item.len)
        const qx = item.ax + item.ux * along
        const qz = item.az + item.uz * along
        const d = Math.hypot(px - qx, pz - qz)
        const reach = r + 0.12
        if (d >= reach) return
        const nx = d > 1e-4 ? (px - qx) / d : -item.nx
        const nz = d > 1e-4 ? (pz - qz) / d : -item.nz
        px += nx * (reach - d)
        pz += nz * (reach - d)
        hit = { nx, nz }
      })
      // the raised black-and-white kerb stones along roads with a footpath (16 cm high, 22 cm
      // wide, from the road's edge outwards): a low wall the car can't drive through, broken
      // where another road joins, exactly where the renderer paints them
      if (lift < 0.14) this.grid.road.query(px, pz, r + 12).forEach((seg) => {
        const span = this.kerbSpan(seg)
        if (!span) return
        const dx = px - seg.ax
        const dz = pz - seg.az
        const along = dx * seg.ux + dz * seg.uz
        if (along < span.t0 - r || along > span.t1 + r) return
        const lateral = dx * seg.uz - dz * seg.ux
        const half = seg.road.half
        const side = lateral >= 0 ? 1 : -1
        if (this.kerbGaps(seg).some((g) => g.side === side && along > g.t0 && along < g.t1)) return // a driveway
        const wall = side * (half + 0.11)
        const gap = lateral - wall
        // past the ends of the run only its end caps count
        const a = clamp(along, span.t0, span.t1)
        const ex = (along - a)
        const d = Math.hypot(ex, Math.max(0, Math.abs(gap) - 0.11))
        if (d >= r) return
        // push to whichever side of the kerb the centre is on (road side or footpath side)
        const out = gap >= 0 ? 1 : -1
        const push = r - d
        if (Math.abs(ex) > 1e-3 && Math.abs(gap) <= 0.11) {
          const sx = Math.sign(ex)
          px += seg.ux * sx * push
          pz += seg.uz * sx * push
          hit = { nx: seg.ux * sx, nz: seg.uz * sx }
        } else {
          const nx = seg.uz * out
          const nz = -seg.ux * out
          px += nx * push
          pz += nz * push
          hit = { nx, nz }
        }
      })
      // median barriers: thin solid walls
      this.grid.barrier.query(px, pz, r + 3).forEach((piece) => {
        if (piece.closed || piece.dead) return // "road closed" barricades: the coverage check turns you back instead
        if (lift > (piece.style === 'planted' ? 0.3 : 0.62)) return // jumped over (a planted strip's kerb, a jersey barrier)
        const dx = px - piece.ax
        const dz = pz - piece.az
        if (piece.style === 'planted') {
          // a raised strip: solid from `back` behind its line to `fwd` beyond it; you're pushed out
          // the nearer side (onto your own carriageway, or across to the other's half)
          const a = dx * piece.ux + dz * piece.uz
          if (a < -r || a > piece.len + r) return
          const lat = dx * piece.sx + dz * piece.sz
          const lo = -piece.back
          const hi = piece.fwd
          if (lat < lo - r || lat > hi + r) return
          const ea = a < 0 ? -a : a > piece.len ? a - piece.len : 0
          const el = lat < lo ? lo - lat : lat > hi ? lat - hi : 0
          if (Math.hypot(ea, el) >= r) return
          if (el > 0 || ea === 0) {
            const toLo = lat - (lo - r)
            const toHi = hi + r - lat
            const sgn = toLo <= toHi ? -1 : 1
            const push = sgn < 0 ? toLo : toHi
            px += piece.sx * sgn * push
            pz += piece.sz * sgn * push
            hit = { nx: piece.sx * sgn, nz: piece.sz * sgn }
          } else {
            const sgn = a < 0 ? -1 : 1
            const push = r - ea
            px += piece.ux * sgn * push
            pz += piece.uz * sgn * push
            hit = { nx: piece.ux * sgn, nz: piece.uz * sgn }
          }
          return
        }
        const along = clamp(dx * piece.ux + dz * piece.uz, 0, piece.len)
        const qx = piece.ax + piece.ux * along
        const qz = piece.az + piece.uz * along
        const d = Math.hypot(px - qx, pz - qz)
        const reach = r + 0.2
        if (d >= reach) return
        let nx = (px - qx) / (d || 1)
        let nz = (pz - qz) / (d || 1)
        if (d < 1e-4) { nx = piece.uz; nz = -piece.ux }
        px += nx * (reach - d)
        pz += nz * (reach - d)
        hit = { nx, nz }
      })
    }

    if (y < 1 && !onDeck) {
      this.grid.area.query(px, pz, r + 1).forEach((area) => {
        if (!area.solid) return
        if (px + r < area.minX || px - r > area.maxX || pz + r < area.minZ || pz - r > area.maxZ) return
        const c = circleVsRing(area.ring, px, pz, r)
        if (!c) return
        if (this.isOnRoad(px, pz, 1)) return // causeways stay drivable
        px += c.nx * c.push
        pz += c.nz * c.push
        hit = { nx: c.nx, nz: c.nz }
      })
      // the Bay of Bengal
      const sea = this.inSea(px, pz, r + 30)
      if (sea && !this.isOnRoad(px, pz, 1)) {
        const nx = -sea.seg.uz
        const nz = sea.seg.ux
        px += nx * (sea.depth + r)
        pz += nz * (sea.depth + r)
        hit = { nx, nz }
      }
    }

    // crash walls along deck edges (and the divider of two-way decks): thin solid walls at the
    // car's level that it can't cross, whichever side it is on
    this.grid.deck.query(px, pz, r + 2).forEach((seg) => {
      const dx = px - seg.ax
      const dz = pz - seg.az
      const along = dx * seg.ux + dz * seg.uz
      if (along < 0 || along > seg.len) return
      const h = seg.ya + (seg.yb - seg.ya) * (along / seg.len)
      if (h < 0.4 || Math.abs(h - y) > 1.2) return
      const lines = []
      const wall = seg.wall || { '-1': { offset: seg.road.half, open: false }, 1: { offset: seg.road.half, open: false } }
      const shut = (w) => !w.open && !w.gaps?.some(([a, b]) => along > a - 0.3 && along < b + 0.3)
      if (shut(wall['-1'])) lines.push(-(wall['-1'].offset - 0.15))
      if (shut(wall[1])) lines.push(wall[1].offset - 0.15)
      if (seg.road.deckMedian) lines.push(0)
      lines.forEach((at) => {
        const d = (dx * seg.uz - dz * seg.ux) - at
        const reach = r * 0.85 + 0.15
        if (Math.abs(d) >= reach) return
        // push back to the side the car is on (towards the deck centre if it sits on the line)
        const sign = Math.abs(d) > 1e-3 ? Math.sign(d) : (at > 0 ? -1 : 1)
        const push = reach - Math.abs(d)
        px += seg.uz * sign * push
        pz += -seg.ux * sign * push
        hit = { nx: seg.uz * sign, nz: -seg.ux * sign }
      })
    })

    const body = skipTraffic ? null : this.traffic?.collideCircle(px, pz, r, y)
    if (body) {
      px = body.x
      pz = body.z
      hit = { nx: body.nx, nz: body.nz, body: body.body }
    }

    return hit ? { x: px, z: pz, nx: hit.nx, nz: hit.nz, body: hit.body || null } : null
  }
}

// Shared timing plan for a signal head: 60 s cycle, the two phases alternate with an all-red gap.
// Returns the light and the seconds left on it (what the countdown display shows).
export function signalTiming(head, seconds) {
  if (head.force) return head.force // a scene holding the light
  const t = (((seconds + head.offset) % 60) + 60) % 60
  if (head.group === 0) {
    if (t < 25) return { state: 'green', remaining: 25 - t }
    if (t < 28) return { state: 'yellow', remaining: 28 - t }
    return { state: 'red', remaining: 60 - t }
  }
  if (t < 30) return { state: 'red', remaining: 30 - t }
  if (t < 55) return { state: 'green', remaining: 55 - t }
  if (t < 58) return { state: 'yellow', remaining: 58 - t }
  return { state: 'red', remaining: 90 - t }
}

export function signalState(head, seconds) {
  return signalTiming(head, seconds).state
}
