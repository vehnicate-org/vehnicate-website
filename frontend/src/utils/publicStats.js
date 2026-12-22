const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://mmjusghgeedycrrfdejg.supabase.co'
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_unNgZxi4yyID9qAAy3d2dg_dGJLpv3N'
const ELLAR_TOTALS_URL = 'https://web-production-d6ce5f13.up.railway.app/public/ellar-totals'

const headers = {
  apikey: SUPABASE_PUBLISHABLE_KEY,
  Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
}

// Totals only: individual trips and drivers are private.
async function fetchNetworkTotals(signal) {
  const response = await fetch(new URL('/rest/v1/rpc/public_network_totals', SUPABASE_URL), {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: '{}',
    signal,
  })
  if (!response.ok) throw new Error(`Network totals query failed: ${response.status}`)
  return response.json()
}

async function fetchEllarTotal(signal) {
  const response = await fetch(ELLAR_TOTALS_URL, { signal })
  if (!response.ok) throw new Error(`Ellar totals query failed: ${response.status}`)
  const totals = await response.json()
  const frozen = Number(totals.frozen_ellar)
  const liquid = Number(totals.liquid_ellar)
  if (!Number.isFinite(frozen) || !Number.isFinite(liquid)) throw new Error('Ellar totals are invalid')
  return frozen + liquid
}

export async function fetchPublicStats(signal) {
  const stats = {
    kilometresDriven: null,
    defectsMapped: null,
    drivers: null,
    ellarsInNetwork: null,
  }

  const [totalsResult, ellarsResult] = await Promise.allSettled([
    fetchNetworkTotals(signal),
    fetchEllarTotal(signal),
  ])

  if (totalsResult.status === 'fulfilled') {
    const { distance, drivers, defects } = totalsResult.value || {}
    if (Number.isFinite(distance)) stats.kilometresDriven = distance
    if (Number.isFinite(drivers)) stats.drivers = drivers
    if (Number.isFinite(defects)) stats.defectsMapped = defects
  }

  if (ellarsResult.status === 'fulfilled') stats.ellarsInNetwork = ellarsResult.value

  return stats
}
