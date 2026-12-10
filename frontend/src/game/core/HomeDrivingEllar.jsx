// The Ellar Universe on screen: the opening story's captions and cards, the wallet and needs,
// Ellar toasts, the pay slip, the shop counter, and the "turn your phone" gate.
import { useEffect, useState } from 'react'
import './HomeDrivingEllar.css'
import { Coins, Fuel, Utensils, BatteryMedium, CarFront, Home, X, Smartphone, SkipForward, CornerUpLeft, CornerUpRight, ArrowUp, MapPin, Wrench, ShoppingBasket, BedDouble, Pill } from 'lucide-react'
import { STORY_CUES } from './driveStory'
import { ELLAR_VALUE, PETROL, TANK, PLACE_KINDS } from './driveEconomy'

const fmt = (n) => Math.round(n).toLocaleString('en-IN')
// when the voice says each word (seconds into the salary card), so its chip lands with it
const SALARY_AT = { gold: 1.7, items: [['Food', 3.55], ['Fuel', 4.5], ['Rent', 5.45], ['Insurance', 6.38], ['Savings', 7.12]] }

export function EllarMark({ size = 14 }) {
  // the Ellar, as the website draws it: a rose-to-plum coin with an italic "e" and a little
  // star, circled by an electron's orbit with its glowing particle
  const id = `ellar-${size}`
  return (
    <svg className="ellar-mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <radialGradient id={`${id}-coin`} cx="35%" cy="25%" r="80%">
          <stop offset="0" stopColor="#eb95d0" />
          <stop offset="0.54" stopColor="#a0449a" />
          <stop offset="1" stopColor="#412356" />
        </radialGradient>
      </defs>
      <ellipse cx="12" cy="12" rx="11.2" ry="5.2" fill="none" stroke="#e69bd1" strokeOpacity="0.75" strokeWidth="0.9" transform="rotate(-28 12 12)" />
      <circle cx="12" cy="12" r="7.6" fill={`url(#${id}-coin)`} stroke="#ffcfeb" strokeOpacity="0.8" strokeWidth="0.7" />
      <text x="11.3" y="15.6" textAnchor="middle" fill="#fff" fontFamily="Georgia, serif" fontStyle="italic" fontSize="11">e</text>
      <text x="15.6" y="17.2" textAnchor="middle" fill="#ffd9f0" fontSize="3.6">✳</text>
      <circle cx="2.6" cy="16.9" r="1.3" fill="#ffd2ee" style={{ filter: 'drop-shadow(0 0 1.5px #e69bd1)' }} />
    </svg>
  )
}

function StoryCard({ card }) {
  if (card === 'title') {
    return <div className="story-card story-title"><small>Welcome to the</small><strong>Ellar Universe</strong></div>
  }
  if (card === 'ellar') {
    // on "...is called Ellar" (36.5 s; the line starts at 33.8)
    return <div className="story-card story-ellar" style={{ animationDelay: '2.6s' }}><EllarMark size={64} /><strong>Ellar</strong></div>
  }
  if (card === 'salary') {
    return (
      <div className="story-card story-salary">
        <div className="story-gold" style={{ animationDelay: `${SALARY_AT.gold}s` }}><Coins size={28} aria-hidden="true" /><strong>25,000</strong><span>Gold / month</span></div>
        <ul>{SALARY_AT.items.map(([x, at]) => <li key={x} style={{ animationDelay: `${at}s` }}>{x}</li>)}</ul>
      </div>
    )
  }
  if (card === 'gold') return <div className="story-card story-badge is-gold" style={{ animationDelay: '1.9s' }}><Coins size={22} aria-hidden="true" /> Gold only</div>
  if (card === 'special') return <div className="story-card story-badge is-ellar" style={{ animationDelay: '2.5s' }}><EllarMark size={22} /> 50% Ellars accepted</div>
  if (card && card.startsWith('rules')) {
    const n = Number(card.slice(5))
    const rules = [
      ['Discover a pothole or speedbreaker', '+4'],
      ['Drive over one found by someone else', '+2'],
      ['Someone drives over one you discovered', '+1'],
    ]
    return (
      <div className="story-card story-rules">
        <h3>Earning Ellars</h3>
        <ol>
          {rules.map(([text, amount], i) => (
            <li key={text} className={i < n ? 'is-shown' : ''}>
              <span>{text}</span><b>{amount} <EllarMark size={16} /></b>
            </li>
          ))}
        </ol>
      </div>
    )
  }
  if (card === 'goal') {
    return <div className="story-card story-goal">A share of the nation&apos;s profits.</div>
  }
  return null
}

export function StoryOverlay({ cue, fade, onSkip }) {
  const line = cue >= 0 ? STORY_CUES[cue] : null
  return (
    <div className="story-overlay" role="region" aria-label="Story">
      <div className="story-bars" aria-hidden="true" />
      <div className="story-fade" style={{ opacity: fade }} aria-hidden="true" />
      {line?.[3] && <StoryCard key={line[3]} card={line[3]} />}
      {line && <p key={cue} className="story-caption" aria-live="polite">{line[2]}</p>}
      <button type="button" className="story-skip" onClick={onSkip}><SkipForward size={14} aria-hidden="true" />Skip story</button>
    </div>
  )
}

function Meter({ icon, value, label, warn }) {
  return (
    <div className={`ellar-meter${warn ? ' is-low' : ''}`} title={label} aria-label={`${label} ${Math.round(value)}%`}>
      {icon}
      <span><i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></span>
    </div>
  )
}

export function Wallet({ w }) {
  if (!w) return null
  const fuelPct = (w.fuel / TANK) * 100
  return (
    <div className="ellar-wallet" aria-label="Wallet and needs">
      <div className="ellar-money">
        <span className="is-gold" title="Gold coins"><Coins size={14} aria-hidden="true" />{fmt(w.gold)}</span>
        <span className="is-ellar" title="Ellars"><EllarMark />{fmt(w.ellars)}</span>
      </div>
      <div className="ellar-day">Day {w.dayOfMonth} · Month {w.month + 1}</div>
      <div className="ellar-meters">
        <Meter icon={<Fuel size={12} aria-hidden="true" />} value={fuelPct} label="Fuel" warn={w.fuel < 3} />
        <Meter icon={<Utensils size={12} aria-hidden="true" />} value={w.hunger} label="Food" warn={w.hunger < 20} />
        <Meter icon={<BatteryMedium size={12} aria-hidden="true" />} value={w.energy} label="Energy" warn={w.energy < 15} />
        <Meter icon={<CarFront size={12} aria-hidden="true" />} value={w.carHealth ?? 100} label="Vehicle health" warn={(w.carHealth ?? 100) < 30} />
      </div>
    </div>
  )
}

// Notices go up top; Ellars credited to you pop up in the bottom right corner, out of the way
export function Toasts({ toasts }) {
  const item = (t) => (
    <div key={t.id} className={`ellar-toast is-${t.kind}`}>
      {t.kind === 'ellars' && <b className={t.amount < 0 ? 'is-fine' : ''}>{t.amount < 0 ? `−${-t.amount}` : `+${t.amount}`} <EllarMark size={15} /></b>}
      <span>{t.text}</span>
    </div>
  )
  return (
    <>
      <div className="ellar-toasts" aria-live="polite">{toasts.filter((t) => t.kind !== 'ellars').map(item)}</div>
      <div className="ellar-toasts is-credits" aria-live="polite">{toasts.filter((t) => t.kind === 'ellars').map(item)}</div>
    </>
  )
}

export function PaySlip({ slip, onClose }) {
  if (!slip) return null
  return (
    <div className="ellar-modal" role="dialog" aria-label="Pay slip">
      <div className="ellar-card ellar-slip">
        <h3>Pay day · Month {slip.month}</h3>
        <dl>
          <dt>Salary</dt><dd className="is-plus">+{fmt(slip.salary)}</dd>
          <dt>Rent</dt><dd>−{fmt(slip.rent)}</dd>
          <dt>Insurance</dt><dd>−{fmt(slip.insurance)}</dd>
          <dt className="is-total">In your wallet</dt><dd className="is-total"><Coins size={14} aria-hidden="true" /> {fmt(slip.gold)}</dd>
        </dl>
        <p>The rest is yours for food, fuel and savings. Your home is marked with a blue diamond. Earn Ellars on potholes and speed breakers.</p>
        <button type="button" onClick={onClose}>Let&apos;s drive</button>
      </div>
    </div>
  )
}

export function ShopPanel({ shop, wallet, quote, onBuy, onClose }) {
  const [useEllars, setUseEllars] = useState(false)
  if (!shop) return null
  return (
    <div className="ellar-modal" role="dialog" aria-label={shop.name}>
      <div className="ellar-card ellar-shop">
        <button type="button" className="ellar-close" aria-label="Close" onClick={onClose}><X size={16} /></button>
        <h3>{shop.name}</h3>
        {shop.ellar && (
          <label className="ellar-pay-toggle">
            <input type="checkbox" checked={useEllars} onChange={(e) => setUseEllars(e.target.checked)} />
            <EllarMark size={16} /> Pay half in Ellars <small>(1 Ellar = {ELLAR_VALUE} Gold, you have {fmt(wallet?.ellars || 0)})</small>
          </label>
        )}
        {shop.menu ? (
          <ul className="ellar-menu">
            {shop.menu.items.map((item) => {
              const bill = quote(item.price, shop.ellar, useEllars)
              const short = bill.gold > (wallet?.gold || 0)
              return (
                <li key={item.name}>
                  <span>{item.name}<small>{[item.food ? `food +${item.food}` : '', item.energy ? `energy +${item.energy}` : '', item.action === 'sleep' ? 'sleep till 6 AM' : ''].filter(Boolean).join(' · ')}</small></span>
                  <button type="button" disabled={short} onClick={() => onBuy(item, useEllars)}>
                    <Coins size={12} aria-hidden="true" />{fmt(bill.gold)}{bill.ellars > 0 && <> + <EllarMark size={12} />{bill.ellars}</>}
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="ellar-note">Nothing here you need right now. Food, a room, medicine and fuel are what keep you going.</p>
        )}
        {shop.message && <p className="ellar-note is-done">{shop.message}</p>}
      </div>
    </div>
  )
}

export function Refuel({ wallet, onFill, onClose, result }) {
  const litres = Math.max(0, TANK - (wallet?.fuel || 0))
  return (
    <div className="ellar-modal" role="dialog" aria-label="Petrol bunk">
      <div className="ellar-card ellar-shop">
        <button type="button" className="ellar-close" aria-label="Close" onClick={onClose}><X size={16} /></button>
        <h3><Fuel size={18} aria-hidden="true" /> Petrol bunk</h3>
        <p className="ellar-note">Petrol: {PETROL} Gold a litre. Tank: {(wallet?.fuel || 0).toFixed(1)} of {TANK} L.</p>
        {result
          ? <p className="ellar-note is-done">Filled {result.litres.toFixed(1)} L for {fmt(result.cost)} Gold.</p>
          : <button type="button" className="ellar-wide" disabled={litres < 0.2} onClick={onFill}>Fill up · about {fmt(litres * PETROL)} Gold</button>}
      </div>
    </div>
  )
}

export function SleepFade({ on }) {
  return <div className={`ellar-sleep${on ? ' is-on' : ''}`} aria-hidden={!on}><Home size={22} aria-hidden="true" /> Sleeping…</div>
}

export function RotateGate() {
  return (
    <div className="ellar-rotate" role="dialog" aria-label="Turn your phone">
      <Smartphone size={42} aria-hidden="true" className="ellar-rotate-icon" />
      <strong>Turn your phone sideways</strong>
      <span>The Ellar Universe plays in landscape.</span>
    </div>
  )
}

/* ---------------------------------------------------------------- what happens at each place */

const pad = (n) => String(Math.floor(n)).padStart(2, '0')
const clockText = (h) => `${pad(((h % 24) + 24) % 24)}:${pad((h % 1) * 60)}`
const HOT = /tea|coffee|meal|biryani|dosa|idli|pongal|tiffin|puff|sundal|bajji|dinner/i
const DRINK = /tea|coffee|juice|soda|coconut|water|drink|lime/i

function Bar({ label, icon, from, to, delay = 0.6, duration = 2.2 }) {
  return (
    <div className="scene-bar">
      <span className="scene-bar-label">{icon}{label}</span>
      <span className="scene-bar-track">
        <i style={{ '--from': `${Math.max(0, Math.min(100, from))}%`, '--to': `${Math.max(0, Math.min(100, to))}%`, animationDelay: `${delay}s`, animationDuration: `${duration}s` }} />
      </span>
      <b>{to > from ? `+${Math.round(to - from)}` : ''}</b>
    </div>
  )
}

// Counts up from 0 to `to` over `seconds` (the pump's display).
function Ticker({ to, seconds, decimals = 0, delay = 0 }) {
  const [now] = useState(() => performance.now())
  const [, force] = useState(0)
  const t = Math.max(0, Math.min(1, (performance.now() - now - delay * 1000) / (seconds * 1000)))
  useEffect(() => {
    if (t >= 1) return undefined
    const id = window.requestAnimationFrame(() => force((n) => n + 1))
    return () => window.cancelAnimationFrame(id)
  })
  return <>{(to * t).toFixed(decimals)}</>
}

function EatScene({ scene }) {
  const drink = DRINK.test(scene.item.name)
  const hot = HOT.test(scene.item.name)
  return (
    <>
      <div className={`scene-stage is-${drink ? 'drink' : 'eat'}`} aria-hidden="true">
        <div className="scene-counter" />
        <div className="scene-serve">
          {drink ? (
            <svg viewBox="0 0 120 120" className="scene-cup">
              <ellipse cx="60" cy="104" rx="34" ry="7" fill="#9aa3ad" />
              <path d="M36 44h48l-6 56H42z" fill="#e9eef2" stroke="#c8d0d8" strokeWidth="2" />
              <path className="scene-liquid" d="M38 52h44l-5 46H43z" fill={/tea|coffee/i.test(scene.item.name) ? '#a86b3c' : /coconut|water|soda|lime/i.test(scene.item.name) ? '#cfe8d8' : '#f2a33a'} />
              <path d="M84 56c14 0 14 26 0 26" fill="none" stroke="#c8d0d8" strokeWidth="5" />
            </svg>
          ) : (
            <svg viewBox="0 0 160 120" className="scene-plate">
              <ellipse cx="80" cy="78" rx="72" ry="26" fill="#3f8f3a" />
              <ellipse cx="80" cy="74" rx="66" ry="22" fill="#57a94f" />
              <g className="scene-food">
                <ellipse cx="66" cy="68" rx="24" ry="11" fill="#f4ecd8" />
                <ellipse cx="98" cy="70" rx="16" ry="8" fill="#e0a43c" />
                <circle cx="112" cy="62" r="7" fill="#c9562c" />
                <ellipse cx="50" cy="76" rx="10" ry="5" fill="#f0d060" />
              </g>
              <g className="scene-bites">
                <circle cx="54" cy="64" r="9" fill="#57a94f" />
                <circle cx="88" cy="66" r="10" fill="#57a94f" />
                <circle cx="70" cy="72" r="11" fill="#57a94f" />
                <circle cx="104" cy="66" r="10" fill="#57a94f" />
              </g>
            </svg>
          )}
          {hot && <div className="scene-steam"><i /><i /><i /></div>}
        </div>
        <div className="scene-hand" />
      </div>
      <h3>{drink ? 'Drinking' : 'Eating'} · {scene.item.name}</h3>
      <div className="scene-bars">
        {scene.item.food > 0 && <Bar label="Food" icon={<Utensils size={12} aria-hidden="true" />} from={scene.from.hunger} to={scene.to.hunger} delay={1.6} />}
        {scene.item.energy > 0 && <Bar label="Energy" icon={<BatteryMedium size={12} aria-hidden="true" />} from={scene.from.energy} to={scene.to.energy} delay={1.9} />}
      </div>
    </>
  )
}

function FuelScene({ scene }) {
  const seconds = Math.max(2.2, Math.min(5, scene.litres * 0.18))
  return (
    <>
      <div className="scene-stage is-fuel" aria-hidden="true">
        <div className="scene-pump">
          <div className="scene-pump-lcd">
            <span><small>Gold</small><b><Ticker to={scene.cost} seconds={seconds} delay={0.8} /></b></span>
            <span><small>Litres</small><b><Ticker to={scene.litres} seconds={seconds} decimals={2} delay={0.8} /></b></span>
            <span><small>Rate</small><b>{PETROL}.00</b></span>
          </div>
          <div className="scene-pump-body" />
          <svg viewBox="0 0 200 80" className="scene-hose"><path d="M20 10 C 20 70, 150 80, 178 40" fill="none" stroke="#1d2126" strokeWidth="7" strokeLinecap="round" /><path className="scene-flow" d="M20 10 C 20 70, 150 80, 178 40" fill="none" stroke="#f3c746" strokeWidth="2" strokeDasharray="6 10" /></svg>
          <div className="scene-nozzle" />
        </div>
        <div className="scene-gauge">
          <svg viewBox="0 0 120 70"><path d="M12 62a48 48 0 0 1 96 0" fill="none" stroke="#2b3038" strokeWidth="10" /><path d="M12 62a48 48 0 0 1 96 0" fill="none" stroke="#e44" strokeWidth="10" strokeDasharray="12 140" /><text x="10" y="70" fill="#fff" fontSize="10">E</text><text x="104" y="70" fill="#fff" fontSize="10">F</text></svg>
          <i style={{ '--from': `${-90 + (scene.from.fuel / TANK) * 180}deg`, '--to': `${-90 + (scene.to.fuel / TANK) * 180}deg`, animationDuration: `${seconds}s` }} />
        </div>
      </div>
      <h3><Fuel size={18} aria-hidden="true" /> Filling up</h3>
      <p className="scene-note">{scene.litres.toFixed(1)} L of petrol at {PETROL} Gold a litre</p>
    </>
  )
}

function SleepScene({ scene }) {
  const spin = ((scene.toHours - scene.fromHours + 24) % 24) * 30 + 360
  return (
    <>
      <div className="scene-stage is-sleep" aria-hidden="true">
        <div className="scene-window"><span className="scene-moon" /><span className="scene-sun" /></div>
        <div className="scene-bed"><span className="scene-pillow" /><span className="scene-blanket" /></div>
        <div className="scene-zzz"><i>z</i><i>z</i><i>Z</i></div>
        <div className="scene-clock">
          <span className="scene-hand-h" style={{ '--from': `${(scene.fromHours % 12) * 30}deg`, '--to': `${(scene.fromHours % 12) * 30 + spin / 12}deg` }} />
          <span className="scene-hand-m" style={{ '--from': `${(scene.fromHours % 1) * 360}deg`, '--to': `${(scene.fromHours % 1) * 360 + spin}deg` }} />
        </div>
      </div>
      <h3><Home size={18} aria-hidden="true" /> {clockText(scene.fromHours)} → 06:00 · Day {scene.day}</h3>
      <div className="scene-bars">
        <Bar label="Energy" icon={<BatteryMedium size={12} aria-hidden="true" />} from={scene.from.energy} to={100} delay={1.2} duration={3} />
      </div>
    </>
  )
}

function ServiceScene({ scene }) {
  return (
    <>
      <div className="scene-stage is-service" aria-hidden="true">
        <div className="scene-lift"><span className="scene-car" /></div>
        <span className="scene-spanner" />
        <span className="scene-sparks"><i /><i /><i /></span>
      </div>
      <h3>{scene.item.name}</h3>
      <div className="scene-progress"><i /></div>
      {scene.to && (
        <p className="scene-health">
          <CarFront size={14} aria-hidden="true" /> Vehicle health {Math.round(scene.from.carHealth)}% → <b>{Math.round(scene.to.carHealth)}%</b>
        </p>
      )}
    </>
  )
}

// A short animated scene for what you just did: eating, filling up, sleeping, servicing.
export function ActionScene({ scene, onDone }) {
  useEffect(() => {
    if (!scene) return undefined
    const ms = scene.kind === 'sleep' ? 5200 : scene.kind === 'fuel' ? Math.max(3600, Math.min(6400, scene.litres * 180 + 1800)) : 4200
    const id = window.setTimeout(onDone, ms)
    return () => window.clearTimeout(id)
  }, [scene, onDone])
  if (!scene) return null
  return (
    <div className={`ellar-scene is-${scene.kind}`} role="dialog" aria-label="What you are doing">
      <div className="ellar-scene-card">
        {scene.kind === 'eat' && <EatScene scene={scene} />}
        {scene.kind === 'fuel' && <FuelScene scene={scene} />}
        {scene.kind === 'sleep' && <SleepScene scene={scene} />}
        {scene.kind === 'service' && <ServiceScene scene={scene} />}
        <button type="button" className="scene-skip" onClick={onDone}>Skip</button>
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- directions and places */

const distText = (m) => (m >= 950 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`)

export function NavBanner({ nav, onStop }) {
  if (!nav) return null
  const Icon = nav.turn === 'left' ? CornerUpLeft : nav.turn === 'right' ? CornerUpRight : nav.turn === 'arrive' ? MapPin : ArrowUp
  const say = nav.turn === 'arrive' ? `Arrive${nav.name ? ` at ${nav.name}` : ''}` : nav.turn === 'straight' ? 'Continue straight' : `Turn ${nav.sharp ? 'sharp ' : ''}${nav.turn}`
  return (
    <div className="ellar-nav" role="status" aria-live="polite">
      <Icon size={30} aria-hidden="true" className="ellar-nav-icon" />
      <div>
        <strong>{nav.turn === 'straight' ? say : `${say} in ${distText(nav.turnIn)}`}</strong>
        <span>{distText(nav.left)} to go{nav.name ? ` · ${nav.name}` : ''}</span>
      </div>
      <button type="button" aria-label="End directions" onClick={onStop}><X size={16} /></button>
    </div>
  )
}

const PLACE_ICONS = { food: Utensils, fuel: Fuel, garage: Wrench, grocery: ShoppingBasket, stay: BedDouble, care: Pill }

export function PlaceChips({ active, onPick }) {
  return (
    <div className="ellar-place-chips" role="group" aria-label="Show places near you">
      {PLACE_KINDS.map(({ id, label }) => {
        const Glyph = PLACE_ICONS[id]
        return (
          <button key={id} type="button" className={active === id ? 'is-active' : ''} aria-pressed={active === id} onClick={() => onPick(active === id ? null : id)}>
            <Glyph size={13} aria-hidden="true" />{label}
          </button>
        )
      })}
    </div>
  )
}

export function PlaceList({ places, onPick }) {
  if (!places) return null
  if (!places.length) return <p className="drive-map-note">None of these within about a kilometre of you.</p>
  return (
    <>
      <p className="ellar-place-legend"><i className="is-gold" /> Gold only <i className="is-ellar" /> Takes Ellars</p>
      <ul className="ellar-place-list">
        {places.slice(0, 14).map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onPick(p)}>
              <i className={p.ellar ? 'is-ellar' : 'is-gold'} aria-label={p.ellar ? 'Takes Ellars' : 'Gold only'} />
              <strong>{p.name}</strong>
              <span>{distText(p.d)}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
