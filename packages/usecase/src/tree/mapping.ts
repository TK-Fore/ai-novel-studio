/**
 * 世界树 · 正文 ↔ 节点双向映射（设计 §13.3；零 IO 纯函数）。
 *
 * 断点映射靠 `p_refs`（段落 id），不靠「章号 + 段号」文字 —— 改章号 / 并章 / 拆章后旧引用仍成立。
 *  - `parasForNode(node, paras)`：节点 → 对应段落（按 `p_refs` 顺序；`p_refs[0]` 为主段）；找不到的跳过；
 *  - `refsForParas(node, paras)`：节点 → 在 `paras` 里**实际存在**的 `p_refs`（顺序不变）；
 *  - `missingRefs(node, paras)`：节点引用了、但正文里已不存在的段 id（断引用，不删不清）；
 *  - `nodesForPara(nodes, paraId)`：段落 → 引用它的节点（正文侧 `N3` 徽标 / 右缘刻度）；
 *  - `mainParaOf(node, paras)`：主段（`p_refs[0]`，不存在 → null）。
 *
 * 容错：`p_refs` 里重复 id 去重（保留首次出现）；非字符串/空串跳过；`paras` 里重复 id 取首个。
 */

import type { TreeNode } from '@novel/contracts';

export interface ParaLike {
  id: string;
  text: string;
}

function cleanRefs(node: Pick<TreeNode, 'p_refs'>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const refs = Array.isArray(node.p_refs) ? node.p_refs : [];
  for (const r of refs) {
    if (typeof r !== 'string' || !r || seen.has(r)) continue;
    seen.add(r);
    out.push(r);
  }
  return out;
}

function paraMapOf(paras: readonly ParaLike[]): Map<string, ParaLike> {
  const m = new Map<string, ParaLike>();
  for (const p of paras) if (p && typeof p.id === 'string' && !m.has(p.id)) m.set(p.id, p);
  return m;
}

/** 节点 → 对应段落（按 `p_refs` 顺序，`paras` 里不存在的跳过）。 */
export function parasForNode(node: Pick<TreeNode, 'p_refs'>, paras: readonly ParaLike[]): ParaLike[] {
  const m = paraMapOf(paras);
  const out: ParaLike[] = [];
  for (const ref of cleanRefs(node)) {
    const p = m.get(ref);
    if (p) out.push(p);
  }
  return out;
}

/** 节点 → 在 `paras` 里实际存在的段落 id（顺序同 `p_refs`，去重）。 */
export function refsForParas(node: Pick<TreeNode, 'p_refs'>, paras: readonly ParaLike[]): string[] {
  const m = paraMapOf(paras);
  return cleanRefs(node).filter((r) => m.has(r));
}

/** 节点引用了、但正文里已不存在的段 id（断引用）。 */
export function missingRefs(node: Pick<TreeNode, 'p_refs'>, paras: readonly ParaLike[]): string[] {
  const m = paraMapOf(paras);
  return cleanRefs(node).filter((r) => !m.has(r));
}

/** 主段（`p_refs[0]`）；没有或找不到 → null。 */
export function mainParaOf(node: Pick<TreeNode, 'p_refs'>, paras: readonly ParaLike[]): ParaLike | null {
  const first = cleanRefs(node)[0];
  if (!first) return null;
  return paraMapOf(paras).get(first) ?? null;
}

/** 段落 → 引用它的节点（按 `nodes` 原顺序；同一节点只在命中时出现一次）。 */
export function nodesForPara(nodes: readonly TreeNode[], paraId: string): TreeNode[] {
  if (typeof paraId !== 'string' || !paraId) return [];
  return nodes.filter((n) => Array.isArray(n.p_refs) && n.p_refs.includes(paraId));
}
