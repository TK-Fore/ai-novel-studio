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
    // vite 8 起打包器换 rolldown：rollupOptions → rolldownOptions。
    rolldownOptions: {
      // 缺导出/未定义导入在打包期就炸，别让「静默 undefined」漏到运行时。
      // 码表按 rolldown 1.5.1 实测（E6-P3 用 /tmp 缺导出 fixture 三案例验证，原始输出见提交报告）：
      //   MISSING_EXPORT      —— 静态缺导出 `import { notThere } from '…'`：rolldown 直接 error
      //                          （error 级不走 onwarn，这里留分支只是兜底）
      //   IMPORT_IS_UNDEFINED —— 命名空间成员访问缺导出 `ns.notThere`：rolldown 只发 warning
      //                          （checks.importIsUndefined 默认 true），**必须在这里 throw 才会炸**。
      //                          旧注释「IMPORT_IS_UNDEFINED 是 webpack 叫法」在 rolldown 下是错的，已纠正。
      //   THIS_IS_UNDEFINED   —— rolldown 无此码（binding 二进制 grep 不到；顶层 this fixture 零警告），已删。
      onwarn(warning, warn) {
        if (warning.code === 'MISSING_EXPORT' || warning.code === 'IMPORT_IS_UNDEFINED') {
          throw new Error(`[rolldown ${warning.code}] ${warning.message}`);
        }
        warn(warning);
      },
    },
  },
});
