import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const proxy = { '/api': { target: 'http://localhost:3000', changeOrigin: false } };

export default defineConfig({
  resolve: { alias: [{ find: /^@huaixu\/shared$/, replacement: fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)) }] },
  // Keep the recordings preloaded for the first paint and cache them independently of UI changes.
  build: { rollupOptions: { output: { manualChunks: { recordings: ['./src/lib/demo-recordings.json'] } } } },
  server: { proxy },
  preview: { proxy },
  plugins: [
    react(), tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'prompt',
      injectRegister: false,
      injectManifest: {
        globPatterns: ['**/*.{html,css,js,woff2,webp,jpg,png,svg,webmanifest}'],
        // Offline routes use SVG. Installing the PWA should never fetch Leaflet.
        globIgnores: ['**/JournalMap-*.{js,css}'],
      },
      manifest: {
        name: 'CalmRoute · 槐序行澜', short_name: 'CalmRoute',
        description: 'Make room for the trip.',
        start_url: '/', scope: '/', display: 'standalone',
        background_color: '#FAF8F2', theme_color: '#1F4E43',
        icons: [192, 512].map(size => ({
          src: '/icon-' + size + '.png', sizes: size + 'x' + size, type: 'image/png', purpose: 'any maskable',
        })),
      },
    }),
  ],
});
