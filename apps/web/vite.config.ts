import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { defineConfig, type Plugin, type PluginOption, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { visualizer } from 'rollup-plugin-visualizer';

const rootPackageJson = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf-8'),
);

export const webDefine = {
  __APP_VERSION__: JSON.stringify(rootPackageJson.version),
};

export const webResolve = {
  alias: {
    '@': path.resolve(import.meta.dirname, './src'),
  },
};

// Simple plugin to replace version placeholder in HTML
const htmlVersionPlugin = (): Plugin => ({
  name: 'html-version',
  transformIndexHtml: {
    order: 'pre',
    handler(html) {
      return html.replace(/%__APP_VERSION__%/g, rootPackageJson.version);
    },
  },
});

/**
 * Drops the mock service worker from builds that cannot use it.
 *
 * `public/` is copied verbatim, so without this the worker would ship in every
 * production image even though mock mode is disabled there. The demo build keeps
 * it, because that is the build that serves mocked traffic.
 */
const stripMockWorkerPlugin = (keepWorker: boolean): Plugin => {
  let outDir = '';

  return {
    name: 'strip-mock-worker',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (keepWorker) {
        return;
      }
      const workerPath = path.join(outDir, 'mockServiceWorker.js');
      if (existsSync(workerPath)) {
        rmSync(workerPath);
      }
    },
  };
};

/**
 * Answers `/api` requests that escape the mock service worker (dev server only).
 *
 * In mock mode the MSW worker inside the page is the backend, and every request
 * that reaches the dev server is an interception escape. Registered through
 * `configureServer` *before* Vite's internal middlewares, this answers such a
 * request directly with a 503 in the standard error envelope — no proxy, no
 * upstream connection, no ECONNREFUSED stack trace. The one-line log keeps the
 * escapes observable without burying the test output.
 */
const mockApiGuardPlugin = (body: string): Plugin => ({
  name: 'mock-api-guard',
  apply: 'serve',
  configureServer(server) {
    // Registered without a mount path so `req.url` keeps its `/api` prefix —
    // connect strips the mount prefix of a mounted middleware from `req.url`.
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith('/api/')) {
        next();
        return;
      }
      const pathname = req.url.split('?')[0];
      console.warn(`[vite] /api request escaped mock interception; answered 503 (${pathname}).`);
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json');
      res.end(body);
    });
  },
});

export default defineConfig(({ mode }) => {
  // Load env file based on mode
  const env = loadEnv(mode, import.meta.dirname, 'VITE_');

  // Mock mode must never reach a real production build: a deployment that silently
  // serves fabricated data is far worse than a failed build, and mocking is an
  // explicit opt-in (`VITE_USE_MOCK_API === 'true'`) precisely so this can be
  // enforced. The backend-free demo is the only supported way to ship mocks, and
  // it uses `vite build --mode demo` (see `.env.demo`).
  if (env.VITE_USE_MOCK_API === 'true' && mode === 'production') {
    throw new Error(
      'Refusing to build: VITE_USE_MOCK_API=true in production mode. A production ' +
        'build is served to real users and must talk to the real backend. Run ' +
        '`pnpm run build:demo` (vite build --mode demo) for the backend-free demo instead.',
    );
  }

  // Read configuration from environment variables with defaults
  const port = Number.parseInt(env.VITE_DEV_PORT || '5173', 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid VITE_DEV_PORT: ${env.VITE_DEV_PORT}`);
  }
  const devHost = env.VITE_DEV_HOST || '127.0.0.1';
  const apiUrl = env.VITE_API_URL || 'http://localhost:5001/api/v1';

  // Extract base URL for proxy (remove /api/v1 suffix if present).
  // A same-origin API URL (`/api/v1`) is how mock mode is served: the service
  // worker answers the traffic so the proxy is never used, but the real-backend
  // case still needs a target, so fall back to the default dev server.
  // `API_PROXY_TARGET` lets an isolated dev/test harness point the proxy at an
  // API on an allocated port while the browser keeps a single origin.
  const explicitProxyTarget = process.env.API_PROXY_TARGET?.trim();
  if (explicitProxyTarget) {
    const parsedTarget = new URL(explicitProxyTarget);
    if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
      throw new Error('API_PROXY_TARGET must be an http(s) URL');
    }
  }
  const proxyTarget =
    explicitProxyTarget || apiUrl.replace(/\/api\/v1\/?$/, '') || 'http://localhost:5001';

  // Mock mode: the MSW worker answers every `/api` request inside the page, so a
  // request that reaches the server anyway has escaped interception (e.g. a poll
  // fired while the worker was restarting). No backend runs behind a mock-mode
  // server, so instead of letting such a request die as an ECONNREFUSED stack
  // trace, the guard plugin answers it with a 503 in the standard error envelope
  // — the client sees an HTTP failure it already knows how to handle, and the
  // server logs one quiet line per escape. The proxy is not configured at all in
  // mock mode: a proxy error handler cannot keep Vite's own logger from printing
  // the full stack trace, while a middleware that answers before the proxy runs
  // never touches a socket in the first place.
  const isMockMode = env.VITE_USE_MOCK_API === 'true';
  const escapedMockResponseBody = JSON.stringify({
    success: false,
    error: {
      code: 'SERVICE_UNAVAILABLE',
      message:
        'The request bypassed the mock backend: the mock service worker was not yet ' +
        'controlling the page when it was issued.',
    },
  });

  // Base path for deployments served from a sub-path (default '/' for root domains
  // such as the Pages demo). For sub-directory hosting, set
  // VITE_BASE_PATH='/repo-name/'.
  const rawBase = (env.VITE_BASE_PATH || '/').trim();
  const base =
    !rawBase || rawBase === '/' ? '/' : `/${rawBase.replace(/^\/+/, '').replace(/\/+$/, '')}/`;

  // Bundle analysis is opt-in via `vite build --mode analyze` (see build:analyze).
  const isAnalyze = mode === 'analyze';

  const proxy: Record<string, { target: string; changeOrigin: boolean }> = isMockMode
    ? {}
    : {
        '/api': {
          target: proxyTarget,
          changeOrigin: true,
        },
      };

  const plugins: PluginOption[] = [
    htmlVersionPlugin(),
    // Only a build that can actually serve mock traffic keeps the worker script.
    stripMockWorkerPlugin(env.VITE_USE_MOCK_API === 'true'),
    ...(isMockMode ? [mockApiGuardPlugin(escapedMockResponseBody)] : []),
    react(),
  ];
  if (isAnalyze) {
    plugins.push(
      visualizer({
        open: false,
        gzipSize: true,
        brotliSize: true,
        filename: path.resolve(import.meta.dirname, 'dist/stats.html'),
      }),
    );
  }

  return {
    root: import.meta.dirname,
    base,
    define: webDefine,
    plugins,
    // Relocate Vite's dependency cache out of the default node_modules/.vite.
    // In the dev container node_modules is root-owned (read-only to the non-root
    // user), so VITE_CACHE_DIR points at a writable directory. Falls back to the
    // Vite default for local (non-container) development.
    cacheDir: env.VITE_CACHE_DIR || 'node_modules/.vite',
    resolve: {
      ...webResolve,
      dedupe: ['react', 'react-dom'],
    },
    server: {
      host: devHost,
      port,
      strictPort: true,
      // The proxy exists only for the real-backend case. In mock mode the guard
      // plugin answers escaped `/api` requests instead — see `mockApiGuardPlugin`.
      proxy,
    },
    build: {
      outDir: 'dist',
      // Source maps expose source code. Emit them only for explicit dev builds;
      // keep production bundles free of .map files to avoid source-code leakage
      // and reduce image size. The default `vite build` mode is "production".
      sourcemap: mode === 'development',
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /node_modules[\\/](react|react-dom|react-router)[\\/]/,
                priority: 40,
              },
              {
                name: 'vendor-query',
                test: /node_modules[\\/]@tanstack[\\/]react-query[\\/]/,
                priority: 30,
              },
              {
                name: 'vendor-charts',
                test: /node_modules[\\/](chart\.js|react-chartjs-2)[\\/]/,
                priority: 30,
              },
              {
                name: 'vendor-utils',
                test: /node_modules[\\/](date-fns|zustand)[\\/]/,
                priority: 20,
              },
              {
                name: 'vendor-http',
                test: /node_modules[\\/]axios[\\/]/,
                priority: 20,
              },
              {
                name: 'vendor-markdown',
                test: /node_modules[\\/](react-markdown|remark-gfm|rehype-sanitize)[\\/]/,
                priority: 20,
              },
            ],
          },
        },
      },
      chunkSizeWarningLimit: 500,
    },
  };
});
