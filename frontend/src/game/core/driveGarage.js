// The garage, for signed-in vehnicate users: which vehicle you drive and how you look on foot.
// Choices are kept per account in this browser.
//
// Each vehicle has two 3D models, both built by scripts/build-vehicle-models.mjs from the original
// downloads (assets/vehicles): load, the one you drive (full detail), fetched only when picked;
// lite, a small simplified copy for showing it parked in your garage. Both have the makers'
// badges and names taken off - the game names no car brand.
//
// The models are Sketchfab downloads under CC BY 4.0: each needs its credit shown where it is
// used (the garage panel lists them, and says they were modified).

const BSI = {
  title: 'Traffic cars pack', author: 'Villanueva-Jonatan-32621',
  url: 'https://sketchfab.com/3d-models/bus-simulator-india-traffic-cars-a0c72a6277bf4301bb3e5db4ccb194b6',
}
const credit = (title, author, url) => ({ title, author, url })

// both models of a vehicle, by id (the files are bundled, and fetched only when asked for)
const DRIVE = import.meta.glob('../../../assets/vehicles/drive/*.glb', { query: '?url', import: 'default' })
const LITE = import.meta.glob('../../../assets/vehicles/garage/*.glb', { query: '?url', import: 'default' })
const model = (set, dir, id) => async () => ({ default: await set[`../../../assets/vehicles/${dir}/${id}.glb`]() })
const both = (id) => ({ load: model(DRIVE, 'drive', id), lite: model(LITE, 'garage', id) })

// len: the body's length in metres (the model is scaled to it); size: [width, height] in metres
// for models drawn with toy proportions (scaled to these too, per axis); yaw: extra turn if the model
// doesn't face +Z; cut: makers' badges moulded into a bigger part (a grille), cut out when the
// model loads - boxes x metres either side of the middle, y metres up, depth metres in from the
// nose (mesh: only in that part)
export const VEHICLES = [
  { id: 'standard', label: 'Standard car', group: 'Everyday', len: 4.55, builtIn: true },
  { id: 'hatch1', label: 'Hatchback (green)', group: 'Everyday', len: 3.8, size: [1.68, 1.52], credit: BSI, ...both('hatch1') },
  { id: 'hatch2', label: 'Hatchback (silver)', group: 'Everyday', len: 3.8, size: [1.68, 1.52], credit: BSI, ...both('hatch2') },
  { id: 'hatch3', label: 'Hatchback (beige)', group: 'Everyday', len: 3.8, size: [1.68, 1.52], credit: BSI, ...both('hatch3') },
  { id: 'hatch4', label: 'Hatchback (blue)', group: 'Everyday', len: 3.8, size: [1.68, 1.52], credit: BSI, ...both('hatch4') },
  { id: 'sedan1', label: 'Sedan (silver)', group: 'Everyday', len: 4.6, size: [1.78, 1.48], credit: BSI, ...both('sedan1') },
  { id: 'sedan2', label: 'Sedan (grey)', group: 'Everyday', len: 4.6, size: [1.78, 1.48], credit: BSI, ...both('sedan2') },
  { id: 'sedan3', label: 'Sedan (black)', group: 'Everyday', len: 4.6, size: [1.78, 1.48], credit: BSI, ...both('sedan3') },
  { id: 'suv1', label: 'SUV (maroon)', group: 'Everyday', len: 4.5, size: [1.85, 1.75], credit: BSI, ...both('suv1') },
  { id: 'suv2', label: 'SUV (beige)', group: 'Everyday', len: 4.5, size: [1.85, 1.75], credit: BSI, ...both('suv2') },
  { id: 'suv3', label: 'SUV (green)', group: 'Everyday', len: 4.5, size: [1.85, 1.75], credit: BSI, ...both('suv3') },
  { id: 'ev1', label: 'Electric car', group: 'Everyday', len: 4.0, size: [1.78, 1.58], credit: BSI, ...both('ev1') },
  { id: 'auto1', label: 'Auto rickshaw', group: 'Everyday', len: 2.7, size: [1.32, 1.72], credit: BSI, ...both('auto1') },
  { id: 'auto2', label: 'Auto rickshaw (green)', group: 'Everyday', len: 2.7, size: [1.32, 1.72], credit: BSI, ...both('auto2') },
  { id: 'spresso', label: 'Mini SUV (detailed)', group: 'Detailed', len: 3.57, yaw: Math.PI, credit: credit('Mini SUV', 'BHP3D', 'https://sketchfab.com/3d-models/suzuki-s-presso-eee53feaf00741f0a5e5535cad0dcae4'), ...both('spresso') },
  { id: 'creta23', label: 'Compact SUV (detailed)', group: 'Detailed', len: 4.33, credit: credit('Compact SUV', '007 (tangwang920)', 'https://sketchfab.com/3d-models/2023-hyundai-creta-995cd59ae58b4527b079dc4bf8a36049'), ...both('creta23') },
  { id: 'tiago', label: 'Hatchback (detailed)', group: 'Detailed', len: 3.77, yaw: Math.PI, credit: credit('Hatchback', 'Nobel Tech', 'https://sketchfab.com/3d-models/tata-tiago-modified-2024-indian-cars-737d9aaf5ce94e8c896a82b7f1684ee3'), ...both('tiago'), cut: [{ x: 0.14, y: [0.58, 0.8], depth: 0.35 }] },
  { id: 'scorpio', label: 'Big SUV (detailed)', group: 'Detailed', len: 4.46, yaw: Math.PI, credit: credit('Big SUV', 'Gouravsuthar', 'https://sketchfab.com/3d-models/indian-car-scorpio-3d-model-for-free-4905188a9985423db9c9b67ec97a7c29'), ...both('scorpio'), cut: [{ x: 0.12, y: [0.86, 1.08], depth: 0.4, mesh: 'Object_11' }] },
]

// The cockpit view of each model: where the driver's eye is (metres from the vehicle's middle:
// to the right, forward, up). The compact SUV and the detailed hatchback have full cabins. An auto is seen from its seat
// with the canopy cut away above belt (metres up). The other models have opaque windows and no
// dashboard, so they get a bonnet camera (hood: placed when the model loads; the seat is the
// fallback if that fails).
const SEAT = {
  car: { side: 0.36, fwd: -0.1, eye: 1.15, hood: true },
  auto: { side: 0, fwd: 0.3, eye: 1.32, belt: 1.08 },
  creta: { side: 0.38, fwd: -0.05, eye: 1.4, belt: null },
  tiago: { side: 0.36, fwd: -0.1, eye: 1.18, belt: null },
}
export function seatOf(v) {
  if (!v) return SEAT.car
  if (v.id === 'creta23') return SEAT.creta
  if (v.id === 'tiago') return SEAT.tiago
  if (v.id.startsWith('auto')) return SEAT.auto
  return SEAT.car
}

// how you look on foot
export const SKINS = [
  { id: 'casual', label: 'Casual', shirt: [52, 70, 96], pants: [40, 44, 60], skin: [150, 106, 76] },
  { id: 'office', label: 'Office', shirt: [236, 238, 240], pants: [52, 56, 70], skin: [168, 120, 86] },
  { id: 'cricket', label: 'Cricket jersey', shirt: [250, 200, 30], pants: [30, 70, 150], skin: [140, 98, 70] },
  { id: 'veshti', label: 'Veshti and shirt', shirt: [246, 244, 236], pants: [240, 238, 228], skin: [128, 88, 62], dhoti: true },
  { id: 'kurta', label: 'Kurta', shirt: [200, 60, 50], pants: [236, 230, 214], skin: [160, 112, 80] },
  { id: 'sari', label: 'Sari', shirt: [190, 30, 90], pants: [190, 30, 90], skin: [156, 110, 78], longHair: true, saree: true, height: 1.6 },
  { id: 'salwar', label: 'Salwar kameez', shirt: [40, 140, 120], pants: [236, 220, 200], skin: [170, 122, 88], longHair: true, height: 1.6 },
  { id: 'rider', label: 'Delivery rider', shirt: [240, 120, 30], pants: [30, 30, 36], skin: [136, 96, 68] },
]

export const CREDITS = (() => {
  const seen = new Map()
  VEHICLES.forEach((v) => { if (v.credit && !seen.has(v.credit.url)) seen.set(v.credit.url, v.credit) })
  return [...seen.values()]
})()

const KEY = (uid) => `vehnicate.drive.garage.${uid}`
export function loadGarage(uid) {
  try {
    const g = JSON.parse(window.localStorage.getItem(KEY(uid)) || '{}')
    return { vehicle: VEHICLES.some((v) => v.id === g.vehicle) ? g.vehicle : 'standard', skin: SKINS.some((s) => s.id === g.skin) ? g.skin : 'casual' }
  } catch {
    return { vehicle: 'standard', skin: 'casual' }
  }
}
export function saveGarage(uid, garage) {
  try { window.localStorage.setItem(KEY(uid), JSON.stringify(garage)) } catch { /* private mode */ }
}
