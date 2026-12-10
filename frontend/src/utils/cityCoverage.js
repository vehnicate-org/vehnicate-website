// City discovery shared by the road defect map and the driving game: buckets of data on a
// 0.1 degree grid, named from geographies_public (Nominatim as a fallback), grouped by district.
import { supabase } from "./supabase";

export const CITY_DISCOVERY_GRID_SIZE = 0.1;      // ~11 km buckets; small enough that district borders aren't smeared
export const CITY_METRO_MERGE_KM = 40;            // a district folds into a bigger one if its centre of mass is within this
export const CITY_METRO_ADJACENT_KM = 15;         // ...and its nearest data bucket is within this of the bigger one's data
export const CITY_GEOCODE_CACHE_KEY = "rdm-city-geocode-cache-v4"; // bumped: cache shape changed
export const CITY_GEOCODE_CACHE_MAX = 1000;

// Anything whose bucket centre is within radiusKm gets displayed as this city.
// Add more entries for other metros if needed.
export const METRO_AREAS = [
  {
    label: "Chennai", state: "Tamil Nadu", lat: 13.0827, lon: 80.2707, radiusKm: 35,
    aliases: [
      "chennai", "tambaram", "avadi", "ambattur", "poonamallee", "pallavaram", "chromepet",
      "thiruvottiyur", "tiruvottiyur", "madhavaram", "sholinganallur", "medavakkam",
      "perungudi", "kundrathur", "sriperumbudur", "maraimalai nagar", "chennai metropolitan area",
    ],
  },
];
export const FOLD_SATELLITE_DISTRICTS = false; 
export function applyMetro(bucket, place) {
  const names = [place?.city, place?.district].filter(Boolean).map((x) => x.toLowerCase());
  const [[s, w], [n, e]] = bucket.bounds;
  const points = [[bucket.lat, bucket.lon], [s, w], [s, e], [n, w], [n, e]];
  for (const m of METRO_AREAS) {
    const near = points.some(([la, lo]) => haversineKm(la, lo, m.lat, m.lon) <= m.radiusKm);
    if (near || names.some((x) => m.aliases.includes(x))) {
      return { district: m.label, city: m.label, state: m.state };
    }
  }
  return place;
}

export function metroFor(lat, lon) {
  return METRO_AREAS.find((m) => haversineKm(lat, lon, m.lat, m.lon) <= m.radiusKm) || null;
}

// Key format is "<floor(lat/grid)>:<floor(lon/grid)>", so the cell can be rebuilt from the key alone.
export function bucketFromKey(key) {
  const [i, j] = String(key).split(":").map(Number);
  if (!Number.isFinite(i) || !Number.isFinite(j)) return null;
  const g = CITY_DISCOVERY_GRID_SIZE;
  const r = (n) => Math.round(n * 1e6) / 1e6;
  const south = r(i * g), north = r((i + 1) * g);
  const west = r(j * g), east = r((j + 1) * g);
  return {
    key,
    count: 1, // name-only bucket: sorts after cities that have real data
    lat: r((south + north) / 2),
    lon: r((west + east) / 2),
    bounds: [[south, west], [north, east]],
  };
}


// ─── Color ramp ───────────────────────────────────────────────────────────────
export function getEventColor(param) {
  param = Math.max(0, Math.min(1, param));
  if (param < 0.3) {
    const x = Math.pow(param / 0.3, 2);
    return `rgb(0,${Math.round(120 + 135 * x)},0)`;
  } else if (param < 0.5) {
    const x = Math.pow((param - 0.3) / 0.2, 2);
    return `rgb(255,${Math.round(140 - 90 * x)},0)`;
  } else {
    const x = Math.pow((param - 0.5) / 0.5, 2);
    return `rgb(255,${Math.round(50 * (1 - x))},0)`;
  }
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
export function sortCities(cities) {
  return cities.sort((a, b) =>
    b.coverageCount - a.coverageCount || a.label.localeCompare(b.label)
  );
}

export function writeCityGeocodeCache(cache) {
  try {
    const entries = Object.entries(cache).slice(-CITY_GEOCODE_CACHE_MAX);
    window.localStorage.setItem(CITY_GEOCODE_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch (error) {
    console.warn("[city coverage] unable to save geocode cache:", error);
  }
}




// ── Reverse geocode → { district, city, state } ──
export function cleanDistrictName(name) {
  return name.replace(/\s+(district|taluk|taluka|tehsil|division)$/i, "").trim();
}

export async function reverseGeocodePlace(lat, lon) {
  const params = new URLSearchParams({
    lat: String(lat), lon: String(lon), format: "json", zoom: "10", addressdetails: "1",
  });
  const response = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`, {
    headers: { "Accept-Language": "en" },
  });
  if (!response.ok) throw new Error(`Reverse geocoding failed: ${response.status}`);
  const a = (await response.json()).address || {};

  // state_district is the district in India. Town/village only as a last resort.
  const rawDistrict = a.state_district || a.county || a.city || a.town || a.municipality || a.village || null;
  if (!rawDistrict) return null;
  return {
    district: cleanDistrictName(rawDistrict),
    city: a.city || null,
    state: a.state || "",
  };
}

// Place names the backend already resolved (public view: no user_ids)
export async function fetchSharedPlaces() {
  const out = {};
  const PAGE = 1000; // Supabase's default per-request row cap
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("geographies_public")
      .select("key,district,city,state")
      .order("key")
      .range(from, from + PAGE - 1);
    if (error) { console.warn("[city coverage] geographies:", error); break; }
    (data || []).forEach((r) => {
      out[r.key] = { district: r.district, city: r.city, state: r.state };
    });
    if (!data || data.length < PAGE) break;
  }
  return out;
}

export async function fetchCityCoverage(onCoverageUpdate) {
  const [rpcBuckets, shared] = await Promise.all([
    fetchCoverageBuckets().catch((e) => { console.warn("[city coverage] buckets rpc:", e); return []; }),
    fetchSharedPlaces(),
  ]);
  console.log("[city coverage] coimbatore rows:",
  Object.entries(shared).filter(([, v]) => /coimbatore/i.test(`${v.district} ${v.city}`)));


  // Union: buckets with real data from the RPC + every cell the backend has named
  const byKey = new Map(rpcBuckets.map((b) => [b.key, b]));
  for (const key of Object.keys(shared)) {
    if (byKey.has(key)) continue;
    const b = bucketFromKey(key);
    if (b) byKey.set(key, b);
  }
  const buckets = [...byKey.values()].sort((a, b) => b.count - a.count);

  const local = readCityGeocodeCache();
  const placeByKey = new Map();
  buckets.forEach((b) => {
    const resolved = applyMetro(b, shared[b.key] || local[b.key]);
    if (resolved) placeByKey.set(b.key, resolved);
  });
    onCoverageUpdate(buildCityGroups(buckets, placeByKey));

  // Fallback: only buckets the backend hasn't covered yet use browser geocoding
  const missing = buckets.filter((b) => !placeByKey.has(b.key));
  if (missing.length) {
    let timer = null;
    const publish = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = null;
        onCoverageUpdate(buildCityGroups(buckets, placeByKey));
      }, 1000);
    };
    await resolveBucketPlaces(missing, placeByKey, publish);
  }
  console.log("[city coverage] groups:",
  buildCityGroups(buckets, placeByKey).map((g) => `${g.label} (${g.coverageCount})`));
  return buildCityGroups(buckets, placeByKey);
}

export async function resolveBucketPlaces(buckets, placeByKey, onResolved) {
  const cache = readCityGeocodeCache();
  let lastRequestAt = 0;
  let sinceSave = 0;
  for (const bucket of buckets) { // already sorted by count, biggest cities first
    const waitMs = Math.max(0, 1100 - (Date.now() - lastRequestAt)); // Nominatim: 1 req/sec
    if (waitMs) await new Promise((r) => window.setTimeout(r, waitMs));
    let place = null;
    try {
      place = await reverseGeocodePlace(bucket.lat, bucket.lon);
    } catch (error) {
      console.error(`[city coverage] reverse geocoding ${bucket.key}:`, error);
    }
    lastRequestAt = Date.now();
    if (!place) continue;
    cache[bucket.key] = place;
    placeByKey.set(bucket.key, applyMetro(bucket, place));
    if (++sinceSave % 10 === 0) writeCityGeocodeCache(cache); // not after every result
    onResolved();
  }
  writeCityGeocodeCache(cache);
}

// ── Grouping helpers ──
export function centroidOf(buckets) {
  let n = 0, lat = 0, lon = 0;
  buckets.forEach((b) => { n += b.count; lat += b.lat * b.count; lon += b.lon * b.count; });
  return { lat: lat / n, lon: lon / n };
}

export function minBucketDistanceKm(aBuckets, bBuckets) {
  let min = Infinity;
  for (const a of aBuckets) {
    for (const b of bBuckets) {
      min = Math.min(min, haversineKm(a.lat, a.lon, b.lat, b.lon));
    }
  }
  return min;
}

export function buildCityGroups(buckets, placeByKey) {
  // 1. Aggregate buckets per district
  const districts = new Map();
  for (const b of buckets) {
    const place = placeByKey.get(b.key);
    if (!place) continue;
    const dKey = `${place.state}|${place.district}`;
    let d = districts.get(dKey);
    if (!d) {
      d = { district: place.district, state: place.state, buckets: [], cityCounts: new Map(), count: 0 };
      districts.set(dKey, d);
    }
    d.buckets.push(b);
    d.count += b.count;
    if (place.city) d.cityCounts.set(place.city, (d.cityCounts.get(place.city) || 0) + b.count);
  }

  // 2. Label each district: the district name, unless one real city holds most of its data
  //    (so "Mumbai City" -> "Mumbai", all Delhi districts -> "Delhi")
  const list = [...districts.values()].map((d) => {
    let label = d.district;
    const top = [...d.cityCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] / d.count > 0.5) label = top[0];
    return { ...d, label };
  }).sort((a, b) => b.count - a.count);

  // 3. Fold satellite districts into the big city they surround (biggest first)
  const groups = [];
  for (const d of list) {
    let target = groups.find((g) =>
      g.state === d.state && g.label.toLowerCase() === d.label.toLowerCase()
    );
    if (!target && FOLD_SATELLITE_DISTRICTS) {
      const dCentre = centroidOf(d.buckets);
      let bestDist = Infinity;
      for (const g of groups) {
        const gCentre = centroidOf(g.buckets);
        const centreKm = haversineKm(dCentre.lat, dCentre.lon, gCentre.lat, gCentre.lon);
        if (centreKm > CITY_METRO_MERGE_KM) continue;
        if (minBucketDistanceKm(d.buckets, g.buckets) > CITY_METRO_ADJACENT_KM) continue;
        if (centreKm < bestDist) { bestDist = centreKm; target = g; }
      }
    }
    if (target) {
      target.buckets.push(...d.buckets);
      target.count += d.count;
    } else {
      groups.push({ label: d.label, state: d.state, buckets: [...d.buckets], count: d.count });
    }
  }

  return sortCities(groups.map((g) => {
    const densest = g.buckets.reduce((a, b) => (b.count > a.count ? b : a));
    return {
      key: `${g.state}|${g.label}`,
      label: g.label,
      coverageCount: g.count,
      lat: densest.lat,
      lon: densest.lon,
      zoom: 12,
      bounds: g.buckets.map((b) => b.bounds).reduce(mergeCityBounds, null),
    };
  }));
}
export async function fetchCoverageBuckets() {
  const { data, error } = await supabase
    .rpc("city_coverage_buckets", { grid: CITY_DISCOVERY_GRID_SIZE })
    .limit(5000);
  if (error) throw error;
  return (data || [])
    .map((r) => ({
      key: r.key,
      count: Number(r.cnt),
      lat: r.lat,
      lon: r.lon,
      bounds: [[r.south, r.west], [r.north, r.east]],
    }))
    .sort((a, b) => b.count - a.count);
}









export function mergeCityBounds(first, second) {
  if (!first) return second;
  if (!second) return first;
  return [
    [Math.min(first[0][0], second[0][0]), Math.min(first[0][1], second[0][1])],
    [Math.max(first[1][0], second[1][0]), Math.max(first[1][1], second[1][1])],
  ];
}

export function readCityGeocodeCache() {
  try {
    const cached = window.localStorage.getItem(CITY_GEOCODE_CACHE_KEY);
    return cached ? JSON.parse(cached) : {};
  } catch (error) {
    console.warn("[city coverage] unable to read geocode cache:", error);
    return {};
  }
}
