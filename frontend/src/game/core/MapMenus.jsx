import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { LOAD_STEPS, readLoadTimes } from './loadTimes'

// A small dropdown for the big map: a button with what's chosen, and a list that opens under it.
// Closes on a pick, on a tap anywhere else, and on Escape.
export function MapMenu({ label, icon: Icon, title, children }) {
  const [open, setOpen] = useState(false)
  const boxRef = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const away = (event) => { if (!boxRef.current?.contains(event.target)) setOpen(false) }
    const esc = (event) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', esc)
    }
  }, [open])
  return (
    <div ref={boxRef} className={`drive-map-menu${open ? ' is-open' : ''}`}>
      <button type="button" className="drive-map-menu-button" aria-haspopup="true" aria-expanded={open} title={title} onClick={() => setOpen((o) => !o)}>
        {Icon && <Icon size={14} aria-hidden="true" />}
        <span>{label}</span>
        <ChevronDown size={14} aria-hidden="true" className="drive-map-menu-chevron" />
      </button>
      {open && <div className="drive-map-menu-list">{children(() => setOpen(false))}</div>}
    </div>
  )
}

/* ---- the loading bar */

// step: the id of the step under way; since: when it started (performance.now()).
export function LoadingBar({ step, since }) {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(performance.now()), 200)
    return () => window.clearInterval(id)
  }, [])
  const times = readLoadTimes()
  const at = Math.max(0, LOAD_STEPS.findIndex((s) => s.id === step))
  const cur = LOAD_STEPS[at]
  const expect = (s) => times[s.id] || s.guess
  const spent = Math.max(0, (now - since) / 1000)
  // the bar keeps creeping on even past the expected time, but never reaches the step's end
  const within = 1 - Math.exp(-1.6 * spent / expect(cur))
  const before = LOAD_STEPS.slice(0, at).reduce((a, s) => a + s.share, 0)
  const pct = Math.min(99, Math.round((before + cur.share * within) * 100))
  const left = expect(cur) - spent + LOAD_STEPS.slice(at + 1).reduce((a, s) => a + expect(s), 0)
  const late = spent > expect(cur) * 1.25
  const wait = late
    ? 'Taking longer than usual: the map server is slow today. Still working…'
    : left < 2 ? 'Almost there…' : `About ${Math.ceil(left)} seconds left`
  return (
    <div className="drive-loading" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Loading the game">
      <div className="drive-loading-head">
        <span>{cur.label}…</span>
        <strong>{pct}%</strong>
      </div>
      <div className="drive-loading-track"><i style={{ width: `${pct}%` }} /></div>
      <small>Step {at + 1} of {LOAD_STEPS.length} · {wait}</small>
    </div>
  )
}
