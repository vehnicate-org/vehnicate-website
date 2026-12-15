import { motion } from 'framer-motion'
import { useEffect, useState } from 'react'
import './IntroAnimation.css'

const TIMES_FONT = { fontFamily: '"Times New Roman", Times, serif' }

const IntroAnimation = ({ onComplete }) => {
  const [phase, setPhase] = useState('full')

  useEffect(() => {
    const transformTimer = window.setTimeout(() => setPhase('transform'), 1000)
    const mergeTimer = window.setTimeout(() => setPhase('merged'), 2200)
    const completeTimer = window.setTimeout(onComplete, 5000)

    return () => {
      window.clearTimeout(transformTimer)
      window.clearTimeout(mergeTimer)
      window.clearTimeout(completeTimer)
    }
  }, [onComplete])

  const isFull = phase === 'full' || phase === 'transform'

  return (
    <motion.div
      className="vehnicate-splash"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
      role="status"
      aria-label="Loading vehnicate"
    >
      <motion.div
        className="vehnicate-splash-word"
        style={TIMES_FONT}
        animate={{ opacity: 1 }}
      >
        {isFull ? (
          <>
            <motion.span style={TIMES_FONT}>veh</motion.span>
            <motion.span
              className="splash-word-piece"
              style={TIMES_FONT}
              animate={{
                opacity: phase === 'full' ? 1 : 0,
                width: phase === 'full' ? 'auto' : 0,
              }}
              transition={{ opacity: { duration: 1.15 }, width: { duration: 1.2 } }}
            >
              icles
            </motion.span>
            <motion.span
              className="splash-word-piece splash-plus"
              style={TIMES_FONT}
              animate={{
                opacity: phase === 'full' ? 1 : 0,
                width: phase === 'full' ? 'auto' : 0,
                marginLeft: phase === 'full' ? '0.28em' : 0,
                marginRight: phase === 'full' ? '0.28em' : 0,
              }}
              transition={{ duration: 1.15, ease: [0.65, 0, 0.35, 1] }}
            >
              +
            </motion.span>
            <motion.span
              className="splash-word-piece"
              style={TIMES_FONT}
              animate={{
                opacity: phase === 'full' ? 1 : 0,
                width: phase === 'full' ? 'auto' : 0,
              }}
              transition={{ opacity: { duration: 1.15 }, width: { duration: 1.2 } }}
            >
              commu
            </motion.span>
            <motion.span style={TIMES_FONT}>nicate</motion.span>
          </>
        ) : (
          <motion.span
            className="vehnicate-splash-final"
            style={TIMES_FONT}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
          >
            vehnicate
          </motion.span>
        )}
      </motion.div>
    </motion.div>
  )
}

export default IntroAnimation
