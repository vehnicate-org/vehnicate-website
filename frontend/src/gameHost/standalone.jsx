// Standalone entry (game-standalone.html): the same GameApp as /game, without the website around it.
// Build it on its own with `npm run build:game` for a subdomain such as game.vehnicate.com.
import { StrictMode, useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AnimatePresence } from 'framer-motion'
import IntroAnimation from '../components/common/IntroAnimation'
import SiteAnalytics from '../components/common/SiteAnalytics'
import GameApp from '../game/GameApp'
import { websiteAdapters } from './websiteAdapters'

const SPLASH_SESSION_KEY = 'vehnicateSplashPlayed' // (the website's own key: once per visit)

// eslint-disable-next-line react-refresh/only-export-components
function Standalone() {
  const [intro, setIntro] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    && window.sessionStorage.getItem(SPLASH_SESSION_KEY) !== 'played')
  const introDone = useCallback(() => {
    window.sessionStorage.setItem(SPLASH_SESSION_KEY, 'played')
    setIntro(false)
  }, [])
  return (
    <>
      <GameApp adapters={websiteAdapters} fullPage />
      <SiteAnalytics page="/game" />
      <AnimatePresence>{intro && <IntroAnimation onComplete={introDone} />}</AnimatePresence>
    </>
  )
}

createRoot(document.getElementById('game-root')).render(
  <StrictMode>
    <Standalone />
  </StrictMode>,
)
