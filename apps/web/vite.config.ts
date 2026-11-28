import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const API = process.env.HS_API_ORIGIN ?? 'http://127.0.0.1:8101'
// VITE_BASE_PATH=/~user/app/ builds for a path prefix (see src/lib/basePath.ts). `vite preview` then serves the
// build under that prefix, so its proxy accepts the API under the prefix as well.
const BASE = process.env.VITE_BASE_PATH || '/'
const PREFIX = BASE.replace(/\/$/, '')
const previewProxy = Object.fromEntries([
  ['/api', { target: API }],
  ...(PREFIX ? [[PREFIX + '/api', { target: API, rewrite: (path: string) => path.slice(PREFIX.length) }]] : []),
])

export default defineConfig({
  base: BASE,
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    host: '127.0.0.1',
    // Same-origin API: the browser only ever talks to the web origin; /api is proxied to FastAPI.
    proxy: { '/api': { target: API, changeOrigin: false } },
  },
  // Any Host is accepted in preview: the public hostname is not known at build time, and the API checks Origin itself.
  preview: { port: 5173, strictPort: true, host: '127.0.0.1', allowedHosts: true, proxy: previewProxy },
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: { output: { manualChunks: (id) => (id.includes('maplibre-gl') ? 'maplibre' : undefined) } },
  },
})
