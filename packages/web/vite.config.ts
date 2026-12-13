import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type PreviewServer, type ViteDevServer } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// The deployment host owns /u.js. Never emit or precache a placeholder.
function localAnalytics(server: ViteDevServer | PreviewServer) {
  server.middlewares.use((req, res, next) => {
    if (req.url?.split('?')[0] !== '/u.js') return next();
    res.setHeader('Content-Type', 'application/javascript');
    res.setHeader('Cache-Control', 'no-store');
    res.end('/* Local preview. Analytics disabled. */');
  });
}

const proxy = { '/api': { target: 'http://localhost:3000', changeOrigin: false } };

export default defineConfig({
  resolve: { alias: [{ find: /^@huaixu\/shared$/, replacement: fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)) }] },
  server: { proxy },
  preview: { proxy },
  plugins: [
    react(), tailwindcss(),
    { name: 'local-analytics', apply: 'serve', configureServer: localAnalytics, configurePreviewServer: localAnalytics },
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'prompt',
      injectRegister: false,
      injectManifest: { globPatterns: ['**/*.{html,css,js,woff2,webp,jpg,png,svg,webmanifest}'], globIgnores: ['u.js'] },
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
