import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Cross-origin isolation enables the multithreaded WASM kernel (and real cancel).
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}
export default defineConfig({
  plugins: [react()],
  server: { headers: isolation },
  preview: { headers: isolation },
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 4096 },
})
