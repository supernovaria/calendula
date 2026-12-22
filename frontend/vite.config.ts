/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

// Preact via the automatic JSX runtime (no plugin needed). `npm run dev:mock` / `build:mock` (mode "mock")
// turn the mock API on; a plain `build` leaves all mock code out (see MOCK_AVAILABLE in src/api/client.ts).
// VITE_PROXY=https://… forwards /api and /auth to a real worker in dev.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const proxy = env.VITE_PROXY
    ? { '/api': { target: env.VITE_PROXY, changeOrigin: true }, '/auth': { target: env.VITE_PROXY, changeOrigin: true } }
    : undefined;
  return {
    define: { __APP_VERSION__: JSON.stringify(pkg.version) },
    oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
    build: {
      target: 'es2022',
      // Mock builds go elsewhere, so deploying ../frontend/dist can never ship fake data by accident.
      outDir: mode === 'mock' ? 'dist-mock' : 'dist',
      // The worker's CSP allows no data: fonts or scripts: never inline assets.
      assetsInlineLimit: 0,
      // No source maps in production: the worker would serve them to anyone. Mock builds keep them for debugging.
      sourcemap: mode === 'mock',
    },
    server: { proxy },
    // Preview with the worker's CSP (backend/src/api/http.ts), so a violation shows up before deploy.
    preview: {
      port: 4173,
      headers: {
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
          "font-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
      },
    },
    test: { environment: 'node', include: ['src/**/*.test.ts'] },
  };
});
