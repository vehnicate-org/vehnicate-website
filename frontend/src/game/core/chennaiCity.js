// The game's one city: Chennai - the whole Chennai Metropolitan Area (the CMDA's 2022 limits,
// about 5,900 sq km): north to Pulicat and Gummidipoondi, west past Tiruvallur, Sriperumbudur
// and Kancheepuram to Arakkonam, south through Chengalpattu to Mamallapuram. The ring below is
// a hand-simplified outline of those limits. The world origin is fixed here, the car can't
// leave the area, and fast travel only offers places inside it.

export const CITY = {
  name: 'Chennai',
  countryCode: 'IN',
  origin: { lat: 13.05, lon: 80.24 },
  // Where a new drive starts: Anna Salai near the Gemini flyover, heading north-east.
  spawn: { lat: 13.0557, lon: 80.2497 },
  // [lon, lat] ring of the metropolitan area. The coastal edge runs ~1.5 km out to sea: the sea
  // itself is solid, so along the coast the shoreline is the real limit.
  boundary: [
    [80.045, 13.49], [80.215, 13.5], [80.36, 13.49], [80.365, 13.36], [80.355, 13.24], [80.325, 13.13],
    [80.305, 13.06], [80.295, 12.99], [80.282, 12.9], [80.272, 12.8], [80.25, 12.71], [80.225, 12.635],
    [80.21, 12.57], [80.12, 12.555], [80.02, 12.585], [79.93, 12.63], [79.82, 12.7], [79.7, 12.77],
    [79.6, 12.84], [79.57, 12.96], [79.58, 13.06], [79.62, 13.15], [79.72, 13.2], [79.82, 13.25],
    [79.9, 13.32], [79.97, 13.41],
  ],
  // The city relation has an inner ring (St. Thomas Mount cantonment); its roads stay drivable.
  holes: [],
  places: [
    { id: 'anna-salai', name: 'Anna Salai', note: 'Gemini flyover', lat: 13.0557, lon: 80.2497 },
    { id: 'marina', name: 'Marina Beach', note: 'Kamarajar Salai', lat: 13.0505, lon: 80.2805 },
    { id: 'central', name: 'Chennai Central', note: 'Poonamallee High Rd', lat: 13.0822, lon: 80.2742 },
    { id: 't-nagar', name: 'T. Nagar', note: 'Pondy Bazaar', lat: 13.0418, lon: 80.2341 },
    { id: 'mylapore', name: 'Mylapore', note: 'Kapaleeshwarar Temple', lat: 13.0339, lon: 80.2688 },
    { id: 'kathipara', name: 'Guindy', note: 'Kathipara junction', lat: 13.0091, lon: 80.2068 },
    { id: 'adyar', name: 'Adyar', note: 'LB Road', lat: 13.0012, lon: 80.2565 },
    { id: 'anna-nagar', name: 'Anna Nagar', note: '2nd Avenue', lat: 13.0868, lon: 80.2101 },
    { id: 'koyambedu', name: 'Koyambedu', note: 'CMBT junction', lat: 13.0700, lon: 80.1960 },
    { id: 'velachery', name: 'Velachery', note: 'Main Road', lat: 12.9785, lon: 80.2209 },
    { id: 'tambaram', name: 'Tambaram', note: 'GST Road', lat: 12.9249, lon: 80.1275 },
    { id: 'omr', name: 'Sholinganallur', note: 'OMR (Rajiv Gandhi Salai)', lat: 12.9010, lon: 80.2279 },
    { id: 'avadi', name: 'Avadi', note: 'CTH Road', lat: 13.1147, lon: 80.1010 },
    { id: 'porur', name: 'Porur', note: 'Mount-Poonamallee Rd', lat: 13.0382, lon: 80.1565 },
    { id: 'sriperumbudur', name: 'Sriperumbudur', note: 'NH 48', lat: 12.9675, lon: 79.9419 },
    { id: 'chengalpattu', name: 'Chengalpattu', note: 'GST Road', lat: 12.6921, lon: 79.9707 },
    { id: 'mamallapuram', name: 'Mamallapuram', note: 'ECR, Shore Temple', lat: 12.6208, lon: 80.1945 },
    { id: 'kovalam', name: 'Kovalam', note: 'East Coast Road', lat: 12.7880, lon: 80.2510 },
    { id: 'ennore', name: 'Ennore', note: 'Ennore Expressway', lat: 13.2146, lon: 80.3203 },
    { id: 'tiruvallur', name: 'Tiruvallur', note: 'Town', lat: 13.1439, lon: 79.9086 },
    { id: 'kancheepuram', name: 'Kancheepuram', note: 'Temple town', lat: 12.8342, lon: 79.7036 },
  ],
}

function inRing(ring, lon, lat) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [ax, ay] = ring[i]
    const [bx, by] = ring[j]
    if ((ay > lat) !== (by > lat) && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) inside = !inside
  }
  return inside
}

const PLAY_RING = CITY.boundary

export const insideCity = (lat, lon) => inRing(PLAY_RING, lon, lat)

export const CITY_BOUNDS = (() => {
  const lons = CITY.boundary.map((p) => p[0])
  const lats = CITY.boundary.map((p) => p[1])
  return [[Math.min(...lats), Math.min(...lons)], [Math.max(...lats), Math.max(...lons)]]
})()
