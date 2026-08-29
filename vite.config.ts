import { defineConfig } from 'vitest/config'
import { loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { assertLoopbackProxyTarget } from './src/config/dev-proxy'

export default defineConfig(({ command, mode }) => {
  const base = process.env.VITE_BASE_PATH || '/'
  return {
    base,
    plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'FRAME INDEX · 阿凱巫',
        short_name: '阿凱巫',
        description: '导入、整理、检索与收藏个人胶片扫描作品。',
        theme_color: '#f4f4ef',
        background_color: '#f4f4ef',
        display: 'standalone',
        start_url: base,
        icons: [
          { src: `${base}icon.svg`, sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        navigateFallback: `${base}index.html`,
        runtimeCaching: [{
          urlPattern: (() => {
            const configuredUrl = loadEnv(mode, process.cwd(), '').VITE_SUPABASE_URL
            if (!configuredUrl) return /a^/
            const origin = new URL(configuredUrl).origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            return new RegExp(`^${origin}/storage/v1/object/(?:sign|authenticated)/previews/[^/?#]+/[^?#]+(?:\\?[^#]*)?$`)
          })(),
          handler: 'CacheFirst',
          options: {
            cacheName: 'frame-index-private-previews',
            cacheableResponse: { statuses: [0, 200] },
            plugins: [{
              cacheKeyWillBeUsed: async ({ request }) => {
                const url = new URL(request.url)
                url.search = ''
                url.hash = ''
                return url.href
              },
            }],
            expiration: {
              maxEntries: 500,
              maxAgeSeconds: 7 * 24 * 60 * 60,
            },
          },
        }],
      }
    })
    ],
    server: command === 'serve' ? {
      proxy: {
        '/api': {
          target: assertLoopbackProxyTarget(
            loadEnv(mode, process.cwd(), '').BAIDU_CONNECTOR_DEV_TARGET
              || 'http://127.0.0.1:8787',
          ),
          changeOrigin: false,
        },
      },
    } : undefined,
    test: {
      environment: 'jsdom',
      setupFiles: './src/test/setup.ts',
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'supabase/migrations/**/*.test.ts'],
      exclude: ['tests/e2e/**', '**/node_modules/**', '**/dist/**']
    }
  }
})
