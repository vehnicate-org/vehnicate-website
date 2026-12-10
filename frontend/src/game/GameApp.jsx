// The one entry to the driving game. Hosts render this and nothing else from src/game.
//
//   <GameApp adapters={...} />            the game as a section (the home page)
//   <GameApp adapters={...} fullPage />   the game filling the page (/game, game.vehnicate.com)

import { setGameAdapters } from './adapters'
import HomeDrivingGame from './core/HomeDrivingGame'
import './game.css'

export default function GameApp({ adapters, fullPage = false }) {
  // set before the game's own effects run (they read coverage through these)
  setGameAdapters(adapters)
  if (!fullPage) return <HomeDrivingGame />
  return (
    <div className="vg-root vg-full">
      <HomeDrivingGame />
    </div>
  )
}
