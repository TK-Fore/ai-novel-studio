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
  // 安全：只用默认 VITE_ 前缀。绝不把 DEEPSEEK_* / 任何密钥类环境变量烘进前端 bundle。
  // 密钥一律由用户在设置面板手填，仅存本次会话内存；见 provider-store.ts 与 ProviderForm.tsx。
  build: { outDir: 'dist', emptyOutDir: true },
});
