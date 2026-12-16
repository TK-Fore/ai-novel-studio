import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

const fromRoot = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  resolve: {
    alias: {
      '@novel/contracts': fromRoot('packages/contracts/src/index.ts'),
      '@novel/dream-core': fromRoot('packages/dream-core/src/index.ts'),
      '@novel/kernel': fromRoot('packages/kernel/src/index.ts'),
    },
  },
  server: { port: 5173, host: '127.0.0.1' },
  // 让 DEEPSEEK_API_KEY 可作为初始值预填到前端（浏览器无 process.env；仍只存会话内存）
  envPrefix: ['VITE_', 'DEEPSEEK_'],
  build: { outDir: 'dist', emptyOutDir: true },
});
