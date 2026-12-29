import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// In local dev the API is a small Node server (scripts/dev-api.ts) and Vite
// proxies /api to it. On Vercel the same handlers run as functions in api/.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 5173, proxy: { '/api': 'http://localhost:3001', '/.well-known': 'http://localhost:3001' } },
})
