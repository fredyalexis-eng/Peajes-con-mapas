import react from '@vitejs/plugin-react'
import cesium from 'vite-plugin-cesium'
import { defineConfig } from 'vite'

// ATLAS ANI AVANZA
export default defineConfig({
  devtools: {
    apply: 'serve',
  },
  plugins: [
    react(),
    cesium(),
  ],
})
