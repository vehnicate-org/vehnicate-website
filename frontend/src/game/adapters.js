// The game's only link to whatever hosts it (the vehnicate website, or the standalone game page).
// The engine never imports from the website: the host hands these in through <GameApp adapters>.
//
//   supabase            a supabase-js client (coverage RPC and tables are read with the public key)
//   fetchCityCoverage   (onUpdate) => Promise<cities>, the city list shared with the road defect map
//   getEventColor       (param 0..1) => css colour, so defect colours match the map page
//   onExit              optional: called when the player leaves the game

const REQUIRED = ['supabase', 'fetchCityCoverage', 'getEventColor']

let current = null

export function setGameAdapters(adapters) {
  const missing = REQUIRED.filter((key) => !adapters?.[key])
  if (missing.length) throw new Error(`Game adapters missing: ${missing.join(', ')}`)
  current = adapters
}

export function gameAdapters() {
  if (!current) throw new Error('Game adapters are not set: render the game through <GameApp adapters={...}>')
  return current
}
