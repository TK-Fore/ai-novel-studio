import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { readFileSync } from 'node:fs';

const fromRoot = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));

/** 构建期版本号：apps/dream-shell/package.json 的 version，注入为 __APP_VERSION__（见 shell/app-updater.ts）。 */
const APP_VERSION: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(fromRoot('apps/dream-shell/package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // 相对基址：dist 可部署到任意子路径（如 GitHub Pages 的 /<repo>/）
  base: './',
  plugins: [react()],
  // 只注入版本号这类非密钥常量；Vite 默认仍只暴露 VITE_ 前缀的环境变量。
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  resolve: {
    alias: {
      '@novel/contracts': fromRoot('packages/contracts/src/index.ts'),
      '@novel/dream-core': fromRoot('packages/dream-core/src/index.ts'),
      '@novel/kernel': fromRoot('packages/kernel/src/index.ts'),
      '@novel/usecase': fromRoot('packages/usecase/src/index.ts'),
    },
  },
  server: { port: 5173, host: '127.0.0.1' },
  // 安全：只用默认 VITE_ 前缀。绝不把 DEEPSEEK_* / 任何密钥类环境变量烘进前端 bundle。
  // 密钥一律由用户在设置面板手填：桌面端存系统钥匙串、网页端仅本次会话内存；见 shell/model-settings.ts 与 data/secret-vault.ts。
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      // 缺导出/未定义全局在打包期就炸，别让「静默 undefined」漏到运行时。
      // 警告码都是 rollup 4 实有的（`IMPORT_IS_UNDEFINED` 是 webpack 的叫法，rollup 没有 → 别写）：
      //   MISSING_EXPORT      —— 命名空间成员访问不存在的导出（`ns.notThere`）
      //   THIS_IS_UNDEFINED   —— 顶层 this 被当成 undefined
      // 注：`import { notThere } from '…'` 这类静态缺导出 rollup 直接 error，根本走不到 onwarn。
      onwarn(warning, warn) {
        if (warning.code === 'MISSING_EXPORT' || warning.code === 'THIS_IS_UNDEFINED') {
          throw new Error(`[rollup ${warning.code}] ${warning.message}`);
        }
        warn(warning);
      },
    },
  },
});
