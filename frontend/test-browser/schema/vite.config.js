import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  worker: { format: 'es' },
  root: fileURLToPath(new URL('.', import.meta.url)),
  server: { host: '127.0.0.1', port: 18937, strictPort: true, hmr: false },
  preview: { host: '127.0.0.1', port: 18938, strictPort: true },
  build: { chunkSizeWarningLimit: 3000 },
  plugins: [{
    name: 'same-origin-only',
    configureServer(server) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self' blob:; font-src 'self' data:; img-src 'self' data: https:");
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self' blob:; font-src 'self' data:; img-src 'self' data: https:");
        next();
      });
    },
  }],
});
