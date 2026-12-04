import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import vercel from './vercel.json'

// `vite preview` serves the same security headers Vercel will (single source: vercel.json)
const siteHeaders = Object.fromEntries(
  vercel.headers.find((h) => h.source === '/(.*)')!.headers.map((h) => [h.key, h.value]),
)

export default defineConfig({
  plugins: [react()],
  preview: { headers: siteHeaders },
  // pre-bundle the lazily-loaded 3D libs so dev never re-optimizes mid-session
  optimizeDeps: { include: ['three', '@react-three/fiber', '@react-three/drei'] },
  build: {
    target: 'es2020',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (/node_modules[\\/](three|@react-three|three-stdlib|maath|troika|camera-controls)/.test(id)) {
            return 'webgl'
          }
          if (/node_modules[\\/](gsap|@gsap)/.test(id)) return 'gsap'
          if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'react'
          return undefined
        },
      },
    },
  },
})
