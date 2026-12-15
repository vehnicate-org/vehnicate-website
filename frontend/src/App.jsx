import { Routes, Route, useLocation } from 'react-router-dom'
import { AnimatePresence } from 'framer-motion'
import { useCallback, useEffect, useRef, useState } from 'react'
import Layout from './components/common/Layout'
import Home from './pages/Home'
import What from './pages/What'
import Why from './pages/Why'
import AppPage from './pages/AppPage'
import Ellar from './pages/Ellar'
import Vmn from './pages/Vmn'
import VmnHowPage from './pages/VmnHowPage'
import MapPage from './pages/MapPage'
import Products from './pages/Products'
import Contact from './pages/Contact'
import WaitlistPage from './pages/WaitlistPage'
import Game from './pages/Game'
import IntroAnimation from './components/common/IntroAnimation'
import SiteAnalytics from './components/common/SiteAnalytics'
import { pageName } from './utils/pageTime'

const SPLASH_SESSION_KEY = 'vehnicateSplashPlayed'
const isGameSubdomain = window.location.hostname.startsWith('game.')
const isMapSubdomain = ['map.', 'maps.'].some((prefix) => window.location.hostname.startsWith(prefix))

function App() {
  const location = useLocation()
  const initialLocationKey = useRef(location.key)
  const [showSplash, setShowSplash] = useState(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false
    if (window.__appAlreadyLoaded) return false
    if (window.sessionStorage.getItem(SPLASH_SESSION_KEY) === 'played') return false

    const navigationType =
      window.performance.getEntriesByType('navigation')[0]?.type
    return navigationType !== 'back_forward'
  })

  const handleSplashComplete = useCallback(() => {
    window.__appAlreadyLoaded = true
    window.sessionStorage.setItem(SPLASH_SESSION_KEY, 'played')
    setShowSplash(false)
  }, [])

  useEffect(() => {
    if (location.key !== initialLocationKey.current && showSplash) {
      handleSplashComplete()
    }
  }, [handleSplashComplete, location.key, showSplash])

  return (
    <>
      <Routes>
        {isGameSubdomain ? (
          <Route path="*" element={<Game />} />
        ) : isMapSubdomain ? (
          <Route path="*" element={<MapPage />} />
        ) : (
          <>
            {/* the game runs full page, outside the site layout */}
            <Route path="/game" element={<Game />} />
            {/* so does the map: with the header and footer underneath it, they showed through
                wherever a map tile hadn't loaded yet */}
            <Route path="/map" element={<MapPage />} />
            <Route path="/maps" element={<MapPage />} />
            <Route element={<Layout />}>
              <Route path="/" element={<Home />} />
              <Route path="/what" element={<What />} />
              <Route path="/why" element={<Why />} />
              <Route path="/app" element={<AppPage />} />
              <Route path="/ellar" element={<Ellar />} />
              <Route path="/vmn" element={<Vmn />} />
              <Route path="/vmn/how-it-works" element={<VmnHowPage />} />
              <Route path="/products" element={<Products />} />
              <Route path="/contact" element={<Contact />} />
              <Route path="/waitlist" element={<WaitlistPage />} />
              <Route path="*" element={<Home />} />
            </Route>
          </>
        )}
      </Routes>
      <AnimatePresence>
        {showSplash && <IntroAnimation onComplete={handleSplashComplete} />}
      </AnimatePresence>
      <SiteAnalytics page={pageName({ hostname: window.location.hostname, pathname: location.pathname })} />
    </>
  )
}

export default App
