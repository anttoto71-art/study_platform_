import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'],
        manifest: {
          id: '/',
          name: 'منصة المذاكرة',
          short_name: 'المذاكرة',
          description: 'مكتبة تعليمية عربية وامتحانات إلكترونية ذكية لجميع الصفوف الدراسية.',
          dir: 'rtl',
          lang: 'ar',
          theme_color: '#0B57D0',
          background_color: '#F8FAFC',
          display: 'standalone',
          display_override: ['standalone', 'minimal-ui', 'browser'],
          orientation: 'any',
          prefer_related_applications: false,
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        injectManifest: {
          maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
          globPatterns: [
            '**/*.{html,ico,svg,webmanifest}',
            'pwa-*.png',
            'apple-touch-icon.png',
            'assets/index-*.{js,css}',
            'assets/rolldown-runtime-*.js',
            'assets/react-vendor-*.js',
            'assets/lucide-vendor-*.js',
            'assets/firebase-vendor-*.js',
            'assets/arabic-*.js',
            'assets/studyEnhancements-*.js',
            'assets/recharts-vendor-*.js',
          ],
          globIgnores: [
            '**/src/assets/images/**',
            '**/assets/aistudio/**',
            '**/assets/LiveClassesPage-*.js',
            '**/assets/livekit-vendor-*.js',
            '**/assets/Admin*.js',
            '**/assets/mammoth-vendor-*.js',
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
      {
        name: 'disable-vite-ws-client',
        apply: 'serve' as const,
        enforce: 'post' as const,
        transform(code: string, id: string) {
          if (id.includes('vite/dist/client/client.mjs') || id === '/@vite/client') {
            return {
              code: code
                .replace(
                  'transport.connect(createHMRHandler(handleMessage));',
                  '/* Vite WebSocket disabled (hmr/ws: false) */',
                )
                .replace(
                  'else throw new SendBeforeConnectError("send was called before connect");',
                  'else return;',
                ),
              map: null,
            };
          }
          return null;
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'lucide-react',
        'react-router-dom',
        'recharts',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
        'firebase/storage',
        'livekit-client',
        'mammoth',
      ],
    },
    resolve: {
      dedupe: ['react', 'react-dom', 'react-router-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      target: ['es2019', 'chrome79', 'edge88', 'firefox78', 'safari13.1'],
      cssTarget: ['chrome79', 'safari13.1'],
      minify: 'esbuild' as const,
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/react-router')) {
              return 'react-vendor';
            }
            if (id.includes('/firebase/') || id.includes('/@firebase/')) {
              return 'firebase-vendor';
            }
            if (id.includes('/recharts/') || id.includes('/d3-')) {
              return 'recharts-vendor';
            }
            if (id.includes('/lucide-react/')) {
              return 'lucide-vendor';
            }
            if (id.includes('/livekit-client/')) {
              return 'livekit-vendor';
            }
            if (id.includes('/mammoth/')) {
              return 'mammoth-vendor';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      hmr: false,
      ws: false as const,
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
