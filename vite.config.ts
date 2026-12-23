import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ command, isPreview }) => ({
  // В dev — корень, в сборке и preview — путь проекта GitHub Pages: https://artmon.github.io/osada/
  base: command === 'build' || isPreview ? '/osada/' : '/',
  build: {
    target: 'es2022',
  },
  resolve: {
    // Платформенный слой логики: у веба и Roblox свои реализации (см. src/platform/web.ts).
    alias: {
      platform: fileURLToPath(new URL('./src/platform/web.ts', import.meta.url)),
      // Чистые модули Roblox-слоя (roblox/src/shared) импортируют логику как 'game/...'.
      game: fileURLToPath(new URL('./src/game', import.meta.url)),
    },
  },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Осада',
        short_name: 'Осада',
        description: 'Браузерная мини-RTS про средневековую осаду: игрок против AI.',
        lang: 'ru',
        start_url: '.',
        scope: '.',
        display: 'standalone',
        orientation: 'landscape',
        theme_color: '#1a1610',
        background_color: '#1a1610',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: 'icons/maskable-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: 'icons/maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      includeManifestIcons: false,
      workbox: {
        // Иконки попадают в precache из глоба (includeManifestIcons: false), манифест плагин добавляет сам.
        globPatterns: ['**/*.{js,css,html,png,svg}'],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
}));
