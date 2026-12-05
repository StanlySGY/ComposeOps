import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { precompressAssets } from './build/precompress.js';

// 开发环境通过代理转发到后端 Fastify(默认 3001)

// 手动分块:包名 → 块名。monaco / xterm 只被懒加载路由用到,单独成块让它们留在首屏之外。
const MANUAL_CHUNKS = [
  ['monaco-editor', ['monaco-editor']],
  ['xterm', ['@xterm/xterm', '@xterm/addon-fit']],
  ['vue-vendor', ['vue', 'vue-router', 'pinia', 'lucide-vue-next']],
];

export default defineConfig({
  worker: { format: 'es' },
  plugins: [
    vue(),
    {
      // 产物预压缩:后端 @fastify/static 以 preCompressed 直接发送 .br/.gz,见 build/precompress.js。
      name: 'composeops-precompress',
      apply: 'build',
      closeBundle() {
        const outDir = this.options?.build?.outDir || 'dist';
        return precompressAssets(path.resolve(this.cwd || process.cwd(), outDir));
      },
    },
  ],
  test: { environment: 'jsdom', globals: true, maxWorkers: 2 },
  server: {
    port: 5173,
    host: '0.0.0.0',
    proxy: {
      '/api': 'http://localhost:3001',
      '/ws': { target: 'ws://localhost:3001', ws: true },
    },
  },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 3000,
    rolldownOptions: {
      output: {
        // Vite 8's manualChunks compatibility layer recursively absorbs shared
        // dependencies. Keep shared helpers out of editor/terminal chunks.
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            { name: 'preload-helper', test: id => id.includes('vite/preload-helper'), priority: 100 },
            ...MANUAL_CHUNKS.map(([name, packages]) => ({
              name, test: id => packages.some(pkg => id.includes(`node_modules/${pkg}/`)),
            })),
          ],
        },
      },
    },
  },
});
