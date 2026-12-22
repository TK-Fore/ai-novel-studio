import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@novel/contracts': fileURLToPath(new URL('./packages/contracts/src/index.ts', import.meta.url)),
      '@novel/usecase': fileURLToPath(new URL('./packages/usecase/src/index.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    // 三条 pattern 都是**递归**（`**`）：旧写法 `apps/dream-shell/src/__tests__/*.test.ts`
    // 只有一个 `*`，收不到 co-located 与更深层的测试（静默不跑还全绿）。
    // `electron/**` 为 E4 预留：目录尚不存在时只是收不到文件，不报错。
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/dream-shell/src/**/*.test.ts',
      'electron/**/*.test.ts',
    ],
    // 当前环境是 node（无 jsdom/happy-dom）：`.tsx` 测试一律不收 —— 收了会因缺 DOM 报错，
    // 把「跑不了」伪装成「测试失败」。
    exclude: ['**/node_modules/**', '**/dist/**', '**/target/**', '**/coverage/**', '**/*.tsx'],
    globals: false,
    reporters: ['default'],
  },
});
