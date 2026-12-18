// How long each loading step took last time on this device, to say how long is left.
const TIMES_KEY = 'vehnicate-game-load-times'
export const LOAD_STEPS = [
  { id: 'coverage', label: "Fetching the roads vehnicate users have driven", share: 0.3, guess: 6 },
  { id: 'map', label: 'Loading Chennai streets and buildings', share: 0.7, guess: 14 },
]

export function readLoadTimes() {
  try { return JSON.parse(window.localStorage.getItem(TIMES_KEY)) || {} } catch { return {} }
}

// Remembers a step's time, eased with what it took before (one slow day shouldn't stick).
export function saveLoadTime(id, secs) {
  const times = readLoadTimes()
  times[id] = times[id] ? times[id] * 0.4 + secs * 0.6 : secs
  try { window.localStorage.setItem(TIMES_KEY, JSON.stringify(times)) } catch { /* fine */ }
}
