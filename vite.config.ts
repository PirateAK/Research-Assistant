import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), cloudflare()],
  // Older iPads read only older syntax, so lower it for them.
  build: { target: 'es2015', cssTarget: 'safari15' },
})
