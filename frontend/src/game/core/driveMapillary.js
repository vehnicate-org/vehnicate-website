// Street furniture from Mapillary's map features: the objects and traffic signs Mapillary has
// detected in its street-level photos (CC BY-SA), each with a real position - street lights,
// electric poles, billboards, zebra crossings, benches, bins, and regulatory / warning /
// information signs. The game puts them where they really are, wherever Mapillary has coverage.
//
// Needs a Mapillary client access token (free: mapillary.com/dashboard/developers) in
// frontend/.env as VITE_MAPILLARY_TOKEN=MLY|... - without one this does nothing and the game
// keeps its usual guessed street furniture.

const TOKEN = import.meta.env.VITE_MAPILLARY_TOKEN || ''
const API = 'https://graph.mapillary.com/map_features'

export const mapillaryEnabled = Boolean(TOKEN)

// What each detection becomes in the game (null: ignored).
export function mapillaryKind(value) {
  const v = String(value || '')
  if (v === 'object--street-light') return 'lamp'
  if (v.startsWith('object--support--utility-pole') || v === 'object--support--pole') return 'pole'
  if (v === 'object--sign--store') return 'store' // a shop's signboard: there is a shop front here
  if (v === 'object--billboard' || v === 'object--banner' || v === 'object--sign--advertisement') return 'billboard'
  if (v.startsWith('marking--discrete--crosswalk')) return 'zebra'
  if (v === 'object--bench') return 'bench'
  if (v === 'object--trash-can') return 'bin'
  if (v.startsWith('regulatory--')) return 'sign-regulatory'
  if (v.startsWith('warning--')) return 'sign-warning'
  if (v.startsWith('information--') || v === 'object--sign--information' || v === 'object--traffic-sign--direction-front') return 'sign-information'
  if (v === 'object--traffic-sign--front') return 'sign-regulatory' // a sign plate facing traffic (Mapillary's generic class)
  return null
}

// Detections inside a lat/lon box ({ south, west, north, east }), as [{ kind, value, lat, lon }].
export async function mapillaryFeatures(box, signal) {
  if (!TOKEN) return []
  const bbox = [box.west, box.south, box.east, box.north].map((v) => v.toFixed(6)).join(',')
  const url = `${API}?access_token=${encodeURIComponent(TOKEN)}&fields=id,object_value,geometry&bbox=${bbox}&limit=2000`
  const response = await fetch(url, { signal })
  if (!response.ok) return []
  const json = await response.json()
  const out = []
  ;(json.data || []).forEach((f) => {
    const kind = mapillaryKind(f.object_value)
    const c = f.geometry?.coordinates
    if (!kind || !Array.isArray(c)) return
    out.push({ kind, value: f.object_value, lat: c[1], lon: c[0] })
  })
  return out
}
