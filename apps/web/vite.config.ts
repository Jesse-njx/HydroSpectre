import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const API = process.env.HS_API_ORIGIN ?? 'http://127.0.0.1:8101'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    host: '127.0.0.1',
    // Same-origin API: the browser only ever talks to the web origin; /api is proxied to FastAPI.
    proxy: { '/api': { target: API, changeOrigin: false } },
  },
  preview: { port: 5173, strictPort: true, host: '127.0.0.1', proxy: { '/api': { target: API } } },
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: { output: { manualChunks: (id) => (id.includes('maplibre-gl') ? 'maplibre' : undefined) } },
  },
})
