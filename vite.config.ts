import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// A link preview needs the picture's full address, which only the host knows.
const host = process.env.VERCEL_PROJECT_PRODUCTION_URL
const site = {
  name: 'site-address',
  transformIndexHtml: (html: string) => html.replaceAll('%SITE%', host ? `https://${host}` : ''),
}

// In local dev the API is a small Node server (scripts/dev-api.ts) and Vite
// proxies /api to it. On Vercel the same handlers run as functions in api/.
export default defineConfig({
  plugins: [react(), tailwindcss(), site],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 5173, proxy: { '/api': 'http://localhost:3001', '/.well-known': 'http://localhost:3001' } },
})
