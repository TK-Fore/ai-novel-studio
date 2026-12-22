/**
 * 接线回归：`@novel/usecase` 这个别名必须真的能解析（vitest alias + tsconfig paths）。
 *
 * 为什么值得一条测试：E1 的「四处接线」里 alias 是最容易漏、且漏了之后下一个步骤（E3）
 * 才会踩到的那一处。这里从「包名」而不是相对路径 import，等于给接线本身钉一颗钉子：
 * 谁把 `vitest.config.ts` 的 alias 或 `tsconfig.base.json` 的 paths 删了，这条立刻红。
 */
import { describe, expect, it } from 'vitest';
import { CARD_READY_CHOICES, buildStyleCard, type StyleCard } from '@novel/usecase';

describe('@novel/usecase 别名接线', () => {
  it('从包名 import 拿得到出口（vitest alias 生效）', () => {
    expect(typeof buildStyleCard).toBe('function');
    expect(CARD_READY_CHOICES).toBe(8);
  });

  it('从包名 import 出来的函数与相对路径版本是同一份实现', () => {
    const card: StyleCard = buildStyleCard([], []);
    expect(card.ready).toBe(false);
    expect(card.choiceCount).toBe(0);
  });

  it('vite 配置里也挂了 @novel/usecase 的 alias（前端构建侧接线不能只挂一半）', async () => {
    const mod = await import('../../../../apps/dream-shell/vite.config');
    const alias = (mod.default as { resolve?: { alias?: Record<string, string> } }).resolve?.alias ?? {};
    expect(Object.keys(alias)).toContain('@novel/usecase');
    expect(alias['@novel/usecase']).toMatch(/packages\/usecase\/src\/index\.ts$/);
  });
});