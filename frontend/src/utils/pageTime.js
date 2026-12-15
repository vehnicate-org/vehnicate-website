// How long people are active on each page, without cookies or anything else kept in the browser.
// The totals go to Supabase through log_page_time() (see supabase/page_time.sql, which also
// explains what is and isn't recorded); visits themselves are counted by Vercel Web Analytics.

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://mmjusghgeedycrrfdejg.supabase.co'
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_unNgZxi4yyID9qAAy3d2dg_dGJLpv3N'

const IDLE_AFTER = 30_000 // ms without touching anything before the time stops counting as active
const FIRST_SEND = 10_000 // ms, then
const SEND_EVERY = 60_000 // ms, in case the browser closes the page without telling it
const USED = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove', 'scroll']

// The page's name in the statistics: the same for game.vehnicate.com and vehnicate.com/game.
export function pageName({ hostname, pathname }) {
  if (hostname.startsWith('game.')) return '/game'
  if (/^maps?\./.test(hostname)) return '/map'
  const path = pathname.toLowerCase().replace(/\/+$/, '') || '/'
  return path === '/maps' ? '/map' : path
}

// For Vercel's <Analytics beforeSend>: the subdomains' front pages count as the game and the map.
export function nameVercelPage(event) {
  const url = new URL(event.url)
  url.pathname = pageName(url)
  return { ...event, url: url.href }
}

const visitId = globalThis.crypto?.randomUUID?.()
let off = !import.meta.env.PROD // (nothing is recorded while developing)

// Starts counting for a page; call what it returns on leaving the page.
export function trackPageTime(page) {
  if (off || !visitId) return () => {}
  const viewId = crypto.randomUUID()
  const device = window.matchMedia('(hover: none) and (pointer: coarse)').matches ? 'phone' : 'computer'
  let active = 0
  let open = 0
  let actions = 0
  let sent = -1
  let last = performance.now()
  let lastUsed = -Infinity
  let lastSent = last
  let held = false // a finger or button kept down, like the game's pedals, sends no events

  const count = () => {
    const now = performance.now()
    const passed = now - last
    last = now
    // (a timer that comes back late means the computer slept)
    if (document.visibilityState !== 'visible' || passed > 10_000) return
    open += passed
    if (held) lastUsed = now
    if (now - lastUsed < IDLE_AFTER) active += passed
  }

  const send = () => {
    const seconds = Math.round(open / 1000)
    if (off || seconds < 1 || seconds === sent) return
    sent = seconds
    lastSent = performance.now()
    fetch(`${SUPABASE_URL}/rest/v1/rpc/log_page_time`, {
      method: 'POST',
      keepalive: true, // (goes out even as the page closes)
      credentials: 'omit',
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_view_id: viewId,
        p_visit_id: visitId,
        p_page: page,
        p_device: device,
        p_active: Math.round(active / 1000),
        p_open: seconds,
        p_actions: actions,
      }),
    }).then((response) => {
      if (response.status === 404) off = true // page_time.sql hasn't been run: stop asking
    }).catch(() => {})
  }

  const used = (event) => {
    lastUsed = performance.now()
    if (event.type === 'pointerdown') { held = true; actions += 1 }
    if (event.type === 'keydown' && !event.repeat) actions += 1
  }
  const released = () => { held = false }
  const visibility = () => {
    if (document.visibilityState === 'hidden') {
      // the time up to now was still in view
      const passed = performance.now() - last
      if (passed <= 10_000) {
        open += passed
        if (held || performance.now() - lastUsed < IDLE_AFTER) active += passed
      }
      held = false
      send()
    }
    last = performance.now()
  }
  const leave = () => { count(); send() }
  const timer = setInterval(() => {
    count()
    if (performance.now() - lastSent > (sent < 0 ? FIRST_SEND : SEND_EVERY)) send()
  }, 1000)

  const options = { passive: true, capture: true }
  USED.forEach((type) => window.addEventListener(type, used, options))
  window.addEventListener('pointerup', released, options)
  window.addEventListener('pointercancel', released, options)
  window.addEventListener('blur', released)
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('pagehide', leave)

  return () => {
    leave()
    clearInterval(timer)
    USED.forEach((type) => window.removeEventListener(type, used, options))
    window.removeEventListener('pointerup', released, options)
    window.removeEventListener('pointercancel', released, options)
    window.removeEventListener('blur', released)
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('pagehide', leave)
  }
}
