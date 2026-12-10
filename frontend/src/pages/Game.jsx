// /game: the driving game on its own page, outside the site layout (no site header or footer).
import GameApp from '../game/GameApp'
import { websiteAdapters } from '../gameHost/websiteAdapters'

export default function Game() {
  return <GameApp adapters={websiteAdapters} fullPage />
}
