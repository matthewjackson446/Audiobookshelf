import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config'

// Generates the PNG app icons from public/icon.svg:  npx pwa-assets-generator
export default defineConfig({
  preset: {
    ...minimal2023Preset,
    maskable: { ...minimal2023Preset.maskable, resizeOptions: { background: '#ff7d6b' } },
    apple: { ...minimal2023Preset.apple, resizeOptions: { background: '#ff7d6b' } }
  },
  images: ['public/icon.svg']
})
