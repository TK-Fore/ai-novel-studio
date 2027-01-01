/**
 * 世界树 · 分岔复制计划（v1.0 FR-02；零 IO 纯函数）。
 *
 * 口径（PRD §7 FR-02 / D1 / D3）：
 *  - 分岔 = 复制「祖先链 + 分岔点」为新节点（新 id、新 branchId、parentId 指向复制后的父、原样复制
 *    tier/beat/progress/plan/snapshot/factRefs/createdBy；`p_refs` 不复制 —— 章 chip 由 chapters.node_id 反查）；
 *  - 只复制绑定在这条链节点上的章节；分岔点之后的章节、未绑定章节不复制；
 *  - 复制章节换新章 id / 段落 id，`nodeId` 指向复制后的节点，`branchId` = 新枝，`originChapterId` = 原章 id；
 *  - 同输入同输出（不依赖随机 / 时间由调用方给 `now` 与 `newId`），便于单测与事务重放；
 *  - 容错：分岔点不存在于源枝 → null；父链断（父缺失 / 跨枝）就在断点停（断点即作为新根）；
 *    父链成环 → 截断到首次重复节点。
 */

import type { TreeNode } from '@novel/contracts';

export interface ForkPara {
  id: string;
  text: string;
  ai: boolean;
}

/** 章节最小形状（工作区快照的 doc；不依赖 UI 的 WorkspaceDoc 类型）。 */
export interface ForkableChapter {
  id: string;
  title: string;
  paras: ForkPara[];
  branchId?: string;
  nodeId?: string | null;
  pendingSplit?: boolean;
  originChapterId?: string;
}

export interface ForkCopyInput {
  /** 母枝 id */
  sourceBranchId: string;
  /** 新枝 id */
  newBranchId: string;
  /** 分岔点节点 id（在这个节点上分岔） */
  forkNodeId: string;
  /** 全量节点（可含其它枝；本函数只看 sourceBranchId 的） */
  nodes: readonly TreeNode[];
  /** 候选章节（通常为源枝的章，按 position 顺序） */
  chapters?: readonly ForkableChapter[];
  /** id 分配器：prefix 为 'n'(节点) / 'd'(章) / 'p'(段) */
  newId: (prefix: 'n' | 'd' | 'p') => string;
  /** 新节点 createdAt */
  now: string;
}

export interface ForkCopyPlan {
  /** 源节点链（根 → 分岔点）的旧 id，按复制顺序 */
  sourceNodeIds: string[];
  /** 新节点（同序：根 → 分岔点） */
  nodes: TreeNode[];
  /** 复制出的新章节（按入参顺序 = position 顺序） */
  chapters: ForkableChapter[];
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/**
 * 计划一次分岔复制。分岔点不在源枝 → null（调用方据此回「节点不存在」）。
 */
export function planForkCopy(input: ForkCopyInput): ForkCopyPlan | null {
  const { sourceBranchId, newBranchId, forkNodeId, now } = input;
  if (!sourceBranchId || !newBranchId || !forkNodeId) return null;

  const byId = new Map<string, TreeNode>();
  for (const n of input.nodes) {
    if (!n || typeof n.id !== 'string' || !n.id) continue;
    if (n.branchId !== sourceBranchId) continue;
    byId.set(n.id, n);
  }
  const forkNode = byId.get(forkNodeId);
  if (!forkNode) return null;

  // 祖先链：分岔点 → 根，再反转
  const chain: TreeNode[] = [];
  const seen = new Set<string>();
  let cur: TreeNode | undefined = forkNode;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.push(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  chain.reverse();

  // 新节点：根 → 分岔点依次换 id，parentId 指向复制后的父
  const idMap = new Map<string, string>();
  const nodes: TreeNode[] = [];
  for (const old of chain) {
    const id = input.newId('n');
    idMap.set(old.id, id);
    const parentOld = old.parentId && seen.has(old.parentId) ? old.parentId : null;
    const copy: TreeNode = {
      ...old,
      id,
      branchId: newBranchId,
      parentId: parentOld ? (idMap.get(parentOld) ?? null) : null,
      p_refs: [],
      snapshot: clone(old.snapshot),
      factRefs: clone(old.factRefs ?? []),
      createdAt: now,
    };
    if (old.plan) copy.plan = clone(old.plan);
    nodes.push(copy);
  }

  // 复制章节：只取绑定在这条链上的章
  const chapters: ForkableChapter[] = [];
  for (const ch of input.chapters ?? []) {
    if (!ch || typeof ch.id !== 'string' || !ch.id) continue;
    const nodeOld = typeof ch.nodeId === 'string' ? ch.nodeId : '';
    const mappedNode = nodeOld ? idMap.get(nodeOld) : undefined;
    if (!mappedNode) continue;
    const copy: ForkableChapter = {
      id: input.newId('d'),
      title: ch.title,
      paras: (ch.paras ?? []).map((p) => ({
        id: input.newId('p'),
        text: p.text,
        ai: !!p.ai,
      })),
      branchId: newBranchId,
      nodeId: mappedNode,
      originChapterId: ch.id,
    };
    if (ch.pendingSplit === true) copy.pendingSplit = true;
    chapters.push(copy);
  }

  return { sourceNodeIds: chain.map((n) => n.id), nodes, chapters };
}
