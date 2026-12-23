/**
 * 来源微标识 —— 四色来源协议的「精简版」。
 * 去掉彩色药丸，改为小号「图标 + 短词」前缀；title/aria-label 保留全称。
 * 关键底线：任何状态不只靠颜色（图标 + 文字仍在），看得出这是谁写的。
 */

import type { JSX } from 'react';
import type { Origin } from '@novel/dream-core';

const META: Record<Origin, { icon: string; short: string; full: string; cls: string }> = {
  ai: { icon: '✦', short: 'AI', full: 'AI 提案', cls: 'src-ai' },
  template: { icon: '▤', short: '模板', full: '模板提案 · 非 AI 生成', cls: 'src-template' },
  user: { icon: '✓', short: '你', full: '你的决定', cls: 'src-user' },
  kernel: { icon: '◆', short: '世界', full: '已写入世界的确定性事实', cls: 'src-kernel' },
};

export function SourceBadge({ origin }: { origin: Origin }): JSX.Element {
  const m = META[origin];
  return (
    <span className={`source-badge ${m.cls}`} title={m.full} aria-label={m.full}>
      <span aria-hidden="true">{m.icon}</span> {m.short}
    </span>
  );
}
