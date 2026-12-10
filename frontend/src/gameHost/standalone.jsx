// Standalone entry (game-standalone.html): the same GameApp as /game, without the website around it.
// Build it on its own with `npm run build:game` for a subdomain such as game.vehnicate.com.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import GameApp from '../game/GameApp'
import { websiteAdapters } from './websiteAdapters'

createRoot(document.getElementById('game-root')).render(
  <StrictMode>
    <GameApp adapters={websiteAdapters} fullPage />
  </StrictMode>,
)
