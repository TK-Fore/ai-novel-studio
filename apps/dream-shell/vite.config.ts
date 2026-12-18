import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

const fromRoot = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // 相对基址：dist 可部署到任意子路径（如 GitHub Pages 的 /<repo>/）
  base: './',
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
  // 密钥一律由用户在设置面板手填：桌面端存系统钥匙串、网页端仅本次会话内存；见 shell/model-settings.ts 与 data/secret-vault.ts。
  build: { outDir: 'dist', emptyOutDir: true },
});
