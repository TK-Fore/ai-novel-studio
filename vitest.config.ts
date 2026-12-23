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
    // E6 起同时收 `.test.tsx`（React 组件行为测试）：默认环境仍是 node，
    // 需要 DOM 的测试文件在文件头用 `// @vitest-environment jsdom` 自行声明（跨 vitest 3/5 稳定）。
    // 磁盘对等口径同步扩为 `*.test.ts(x)`（scripts/check-test-baseline.mjs 的 ON_DISK_TEST_GLOB）。
    include: [
      'packages/*/src/**/*.test.{ts,tsx}',
      'apps/dream-shell/src/**/*.test.{ts,tsx}',
      'electron/**/*.test.{ts,tsx}',
    ],
    // include 只匹配 `*.test.{ts,tsx}`，源文件（含 .tsx 组件）不会被误收；
    // 旧 exclude 里的 `**/*.tsx` 已删 —— 它会压过 include，把 tsx 测试静默挡在门外。
    exclude: ['**/node_modules/**', '**/dist/**', '**/target/**', '**/coverage/**'],
    globals: false,
    reporters: ['default'],
  },
});
