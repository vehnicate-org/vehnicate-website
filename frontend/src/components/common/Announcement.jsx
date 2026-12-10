
import { useEffect, useRef, useState, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { LINKS } from '../../utils/constants'

const MESSAGES = [
  { text: 'maps is now live.', link: 'explore →', href: '/map', external: false },
  { text: 'vehnWay is on the Play Store.', link: 'drive & earn Ellars! →', href: LINKS.app, external: true },
  { text: 'detailed user analytics is now live.', link: 'explore →', href: LINKS.dashboard, external: true },
]

const INTERVAL = 4250
const ANIM_MS = 1250
const SETTLE_MS = 650
const SCROLL_END_MS = 180
const DOT_MS = 700

const Announcement = () => {
  const [i, setI] = useState(0)
  const [outgoing, setOutgoing] = useState(null)
  const [hasRotated, setHasRotated] = useState(false)

  const [order, setOrder] = useState(() => MESSAGES.map((_, id) => id))
  const [wrapId, setWrapId] = useState(null)

  const [manualActive, setManualActive] = useState(false)
  const [manualOffset, setManualOffset] = useState(0)
  const [settling, setSettling] = useState(false)

  const slotRef = useRef(null)

  const indexRef = useRef(0)
  const skipNextIncomingRef = useRef(false)
  const orderRef = useRef(order)
  const offsetRef = useRef(0)

  const autoTimerRef = useRef(null)
  const scrollTimerRef = useRef(null)
  const settleTimerRef = useRef(null)
  const outgoingTimerRef = useRef(null)
  const wrapTimerRef = useRef(null)

  const gestureRef = useRef(false)
  const manuallyInteractedRef = useRef(false)

  // Render announcement text and link.
  const renderMessage = (message, className, key, style = {}) => (
    <span
      key={key}
      className={className}
      style={style}
    >
      <span>new · {message.text}</span>

      {message.external ? (
        <a
          href={message.href}
          target="_blank"
          rel="noopener noreferrer"
          className="announcement-link"
        >
          {message.link}
        </a>
      ) : (
        <Link to={message.href} className="announcement-link">
          {message.link}
        </Link>
      )}
    </span>
  )

  // Maintain existing dot rotation behaviour.
  const rotateDots = useCallback((direction, current, next) => {
    let rotated = orderRef.current
    let movedId = null

    if (direction === 1 && next === 0) {
      rotated = [
        rotated[rotated.length - 1],
        ...rotated.slice(0, -1),
      ]
      movedId = rotated[0]
    }

    if (direction === -1 && current === 0) {
      rotated = [
        ...rotated.slice(1),
        rotated[0],
      ]
      movedId = rotated[rotated.length - 1]
    }

    if (movedId !== null) {
      orderRef.current = rotated
      setOrder(rotated)
      setWrapId(movedId)

      clearTimeout(wrapTimerRef.current)

      wrapTimerRef.current = setTimeout(
        () => setWrapId(null),
        DOT_MS
      )
    }
  }, [])

  // Automatic announcement navigation.
  const autoAdvance = useCallback(() => {
    const current = indexRef.current
    const next = (current + 1) % MESSAGES.length

    indexRef.current = next
    skipNextIncomingRef.current = false
    setOutgoing(current)
    setI(next)
    setHasRotated(true)

    rotateDots(1, current, next)

    clearTimeout(outgoingTimerRef.current)

    outgoingTimerRef.current = setTimeout(
      () => setOutgoing(null),
      ANIM_MS
    )
  }, [rotateDots])

  // Schedule automatic rotation.
  const scheduleAuto = useCallback(() => {
    clearTimeout(autoTimerRef.current)

    if (manuallyInteractedRef.current) return

    autoTimerRef.current = setTimeout(() => {
      autoAdvance()
      scheduleAuto()
    }, INTERVAL)
  }, [autoAdvance])

  // Start automatic rotation on mount.
  useEffect(() => {
    scheduleAuto()

    return () => {
      clearTimeout(autoTimerRef.current)
      clearTimeout(scrollTimerRef.current)
      clearTimeout(settleTimerRef.current)
      clearTimeout(outgoingTimerRef.current)
      clearTimeout(wrapTimerRef.current)
    }
  }, [scheduleAuto])

  // Resume automatic rotation only when cursor leaves the region.
  const handleMouseLeave = () => {
    if (!manuallyInteractedRef.current) return

    manuallyInteractedRef.current = false

    // Allow any ongoing settling animation to finish.
    clearTimeout(scrollTimerRef.current)

    scheduleAuto()
  }

  // Manual horizontal carousel interaction.
  useEffect(() => {
    const slot = slotRef.current
    if (!slot) return

    const settleCarousel = (width) => {
      const offset = offsetRef.current
      const direction = offset > 0 ? 1 : -1

      const threshold = width * 0.18
      const shouldAdvance = Math.abs(offset) >= threshold

      const targetOffset = shouldAdvance
        ? direction * width
        : 0

      setSettling(true)
      setManualOffset(targetOffset)
      offsetRef.current = targetOffset

      clearTimeout(settleTimerRef.current)

      settleTimerRef.current = setTimeout(() => {
        if (shouldAdvance) {
          const current = indexRef.current

          const next = (
            current + direction + MESSAGES.length
          ) % MESSAGES.length

          indexRef.current = next

          // Manual navigation must not replay the entrance animation.
          skipNextIncomingRef.current = true

          setI(next)
          setHasRotated(true)
          setOutgoing(null)

          rotateDots(direction, current, next)
        }

        // Reset carousel position.
        offsetRef.current = 0
        setManualOffset(0)
        setManualActive(false)
        setSettling(false)

        gestureRef.current = false

        // Do not resume automatic rotation here.
        // It resumes only when the cursor leaves the region.

      }, SETTLE_MS)
    }

    const handleWheel = (e) => {
      let delta = e.deltaX

      // Support Shift + mouse wheel.
      if (Math.abs(delta) < 1 && e.shiftKey) {
        delta = e.deltaY
      }

      // Ignore normal vertical scrolling.
      if (Math.abs(delta) < 1) return

      e.preventDefault()

      // First manual interaction takes control.
      if (!gestureRef.current) {
        gestureRef.current = true
        manuallyInteractedRef.current = true

        clearTimeout(autoTimerRef.current)
        clearTimeout(settleTimerRef.current)
        clearTimeout(outgoingTimerRef.current)

        setManualActive(true)
        setSettling(false)
        setOutgoing(null)
      }

      clearTimeout(scrollTimerRef.current)

      const width = slot.getBoundingClientRect().width
      if (!width) return

      // Accumulate scroll distance.
      // Limit movement to 90% of the current slide width.
      const nextOffset = Math.max(
        -width * 0.9,
        Math.min(width * 0.9, offsetRef.current + delta)
      )

      offsetRef.current = nextOffset
      setManualOffset(nextOffset)

      // Wait until the user stops scrolling.
      scrollTimerRef.current = setTimeout(() => {
        settleCarousel(width)
      }, SCROLL_END_MS)
    }

    slot.addEventListener('wheel', handleWheel, {
      passive: false,
    })

    return () => {
      slot.removeEventListener('wheel', handleWheel)
    }
  }, [rotateDots])

  const activeDot = order[i]

  const direction = manualOffset >= 0 ? 1 : -1

  const adjacentIndex = (
    i + direction + MESSAGES.length
  ) % MESSAGES.length

  const width = slotRef.current?.getBoundingClientRect().width || 0

  const currentX = -manualOffset

  const adjacentX = direction === 1
    ? width - manualOffset
    : -width - manualOffset

  const slideStyle = (x) => ({
    position: 'absolute',
    top: 0,
    left: 0,
    width: '100%',
    transform: `translate3d(${x}px, 0, 0)`,
    transition: settling
      ? `transform ${SETTLE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
      : 'none',
    willChange: 'transform',
  })

  return (
    <div
      className="announcement-cylinder"
      role="region"
      aria-label="Announcements"
      onMouseLeave={handleMouseLeave}
    >
      <div
        className="announcement-slot"
        ref={slotRef}
      >
        {manualActive ? (
          <>
            {renderMessage(
              MESSAGES[i],
              'announcement-message',
              `manual-current-${i}`,
              slideStyle(currentX)
            )}

            {renderMessage(
              MESSAGES[adjacentIndex],
              'announcement-message',
              `manual-next-${adjacentIndex}`,
              slideStyle(adjacentX)
            )}
          </>
        ) : (
          <>
            {outgoing !== null &&
              renderMessage(
                MESSAGES[outgoing],
                'announcement-message announcement-outgoing',
                `out-${outgoing}`
              )}

            {renderMessage(
              MESSAGES[i],
              `announcement-message${
                hasRotated && !skipNextIncomingRef.current
                  ? ' announcement-incoming'
                  : ''
              }`,
              `in-${i}`
            )}
          </>
        )}
      </div>

      <div
        className="announcement-dots"
        style={{ '--dot-count': MESSAGES.length }}
        aria-label={`Notification ${i + 1} of ${MESSAGES.length}`}
      >
        {MESSAGES.map((_, id) => (
          <span
            key={id}
            className={
              'announcement-dot' +
              (id === activeDot ? ' is-active' : '') +
              (id === wrapId ? ' is-wrapping' : '')
            }
            style={{ '--slot': order.indexOf(id) }}
            aria-hidden="true"
          />
        ))}
      </div>
    </div>
  )
}

export default Announcement
