/**
 * ESLint 扁平配置（E6 阶段 1）：**只配 no-restricted-imports**，不开推荐规则集
 * （现网代码风格不在本步范围；也不引 eslint-plugin-react-hooks —— 会把 babel 拉回树）。
 *
 * 与 check-arch 的 ui importPatterns 一一对应：
 *  - ui-baseui-direct：@base-ui/* 只许 kit/react/primitives.ts（精确路径豁免）；
 *  - ui-other-kit-lib：radix-* / @radix-ui/* / vaul 一律拒，**无豁免**。
 *
 * 豁免实现取「第二块配置只放宽 Base UI 一组」而非整文件 ignores：
 * 整文件 ignores 会让 primitives.ts 引 radix/vaul 也变绿（豁免外溢），
 * 与 check-arch「except 只作用于第一条」的语义不符。此处保持两边同语义。
 */

import tseslint from 'typescript-eslint';

const BASE_UI_GROUP = {
  group: ['@base-ui/*', '@base-ui/**'],
  message: 'Base UI 只许经 ui/kit/react barrel 使用；唯一直接进口是 kit/react/primitives.ts。',
};

const OTHER_KIT_GROUP = {
  group: ['radix-*', '@radix-ui/*', '@radix-ui/**', 'vaul', 'vaul/*', 'vaul/**'],
  message: '不引入其它组件库（radix / vaul 一律拒）；组件一律走 ui/kit/react。',
};

export default tseslint.config(
  {
    files: ['apps/dream-shell/src/ui/**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    rules: {
      'no-restricted-imports': ['error', { patterns: [BASE_UI_GROUP, OTHER_KIT_GROUP] }],
    },
  },
  {
    // 与 check-arch ui-baseui-direct 的 except 精确同路径；radix/vaul 禁令仍在。
    files: ['apps/dream-shell/src/ui/kit/react/primitives.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [OTHER_KIT_GROUP] }],
    },
  },
);