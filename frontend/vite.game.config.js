// Standalone build of the driving game (for a subdomain such as game.vehnicate.com):
//   npm run build:game   ->  dist-game/ (game-standalone.html is written out as index.html)
// The game code is the same src/game used by the website's /game route; nothing is duplicated.
import { renameSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const outDir = 'dist-game'

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'game-html-as-index',
      closeBundle() {
        const from = resolve(outDir, 'game-standalone.html')
        if (existsSync(from)) renameSync(from, resolve(outDir, 'index.html'))
      },
    },
  ],
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: resolve('game-standalone.html') },
  },
})
