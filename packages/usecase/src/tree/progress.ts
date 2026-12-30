/**
 * 世界树 · 节点进度四态（设计 §13.2；零 IO 纯函数）。
 *
 * 判定默认来源是正文（`p_refs` × 段落文字），不是手填；作者可手动覆盖（点卡片状态点四选一）。
 *
 *  - `skipped`  —— 只能是手改（自动判定永不产出）；
 *  - `landed`   —— `p_refs` 非空，且其中**每一个**都能在段落表里找到且正文非空；
 *  - `writing`  —— `p_refs` 非空，但只有部分有字（或引用了不存在的段）；
 *  - `planned`  —— `p_refs` 为空 / 全无字（或还没有正文）。
 *
 * 「手动覆盖」口径：持久化后节点自带 `progress`；与自动判定不同时视为手改 ——
 * 连 `skipped` 在一起由 `effectiveProgress(node, paras)` 统一表达（`node.progress` 为准）。
 * `deriveProgress(node, paras)` 只回答「按正文算应该是哪态」，不读 `node.progress`。
 */

import type { NodeProgress, TreeNode } from '@novel/contracts';

/** 段落的最小形状（`ParaView` / `WorkspacePara` 都满足）。 */
export interface ParaLike {
  id: string;
  text: string;
}

export const PROGRESS_ORDER: readonly NodeProgress[] = ['planned', 'writing', 'landed', 'skipped'];

/** 进度四态的状态点（与设定总览四态同一套 glyph：`○ ◐ ● ◇`）。 */
export const PROGRESS_MARKS: Record<NodeProgress, { glyph: string; label: string }> = {
  planned: { glyph: '○', label: '计划中' },
  writing: { glyph: '◐', label: '写作中' },
  landed: { glyph: '●', label: '已落地' },
  skipped: { glyph: '◇', label: '已忽略' },
};

/**
 * 按正文自动判定进度（不读 `node.progress`；永不产出 `skipped`）。
 * `paras` 缺省 → 当作没有正文：有 `p_refs` 但无字 → `writing`？不——无正文时 `p_refs` 无法核对，
 * 按 `planned` 口径（`p_refs` 为空）或 `writing`（有 `p_refs`）仍以下真值表为准：
 *   - `p_refs` 空 → planned；
 *   - `p_refs` 非空且全都有字 → landed；
 *   - 否则 → writing（有绑定、但还没写满）。
 */
export function deriveProgress(node: Pick<TreeNode, 'p_refs'>, paras: readonly ParaLike[]): NodeProgress {
  const refs = Array.isArray(node.p_refs) ? node.p_refs : [];
  if (refs.length === 0) return 'planned';
  const byId = new Map<string, ParaLike>();
  for (const p of paras) if (p && typeof p.id === 'string') byId.set(p.id, p);
  let written = 0;
  for (const ref of refs) {
    const p = byId.get(ref);
    if (p && typeof p.text === 'string' && p.text.trim().length > 0) written += 1;
  }
  if (written === refs.length) return 'landed';
  return 'writing';
}

/** 是否合法四态值（脏值不猜）。 */
export function isNodeProgress(v: unknown): v is NodeProgress {
  return v === 'planned' || v === 'writing' || v === 'landed' || v === 'skipped';
}

/**
 * 生效进度：持久化的 `node.progress` 合法则为准（手改覆盖），否则回落到 `deriveProgress`。
 * `skipped` 只有这条路径能出现。
 */
export function effectiveProgress(
  node: Pick<TreeNode, 'p_refs' | 'progress'>,
  paras: readonly ParaLike[],
): NodeProgress {
  return isNodeProgress(node.progress) ? node.progress : deriveProgress(node, paras);
}

/** 手改后是否与自动判定不同（UI 可据此提示「已手动标记」）。 */
export function isProgressOverridden(
  node: Pick<TreeNode, 'p_refs' | 'progress'>,
  paras: readonly ParaLike[],
): boolean {
  return isNodeProgress(node.progress) && node.progress !== deriveProgress(node, paras);
}
