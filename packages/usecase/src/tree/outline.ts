/**
 * 世界树 · 章纲视图（设计 §13.7 / §13.8 / §13.5；零 IO 纯函数）。
 *
 * 面向网文作者（P0）：章纲先行——大节点 = 章（一句话走向 + 钩子 + 状态点），
 * 「计划中」的空心节点排在当前节点右侧；卷只是**折叠分组**（视图折叠，不是新节点类型）：
 *  - `buildOutlineView(branches, nodes, paras, opts?)`：把一条枝的节点投影成卷分组的章卡；
 *    默认只展开当前卷 + 最近 20 章，历史卷收成一行；≥12 节点时截断（§13.7 ④）；
 *  - `nextPlannedNode(nodes, currentNodeId?)`：从当前节点之后找下一个 `planned` 节点
 *    （跳过 `skipped`；`landed`/`writing` 也跳过——已落地的不是「接下来要写」）；
 *  - `nextNodeAfter(nodes, nodeId)`：沿父链找紧邻的下一个节点（同枝顺序下一项）；
 *  - `nodeChapterNo(nodes, nodeId)`：节点在该枝的章序（大节点计章，根 = 第 1 章）。
 *
 * 口径：
 *  - 进度取 `effectiveProgress(node, paras)`（持久化 `node.progress` 优先，手改 `skipped` 生效）；
 *  - `p_refs` 与文字决定默认态；`skipped` 不参与「计划中」排队；
 *  - 节点卷号由 `opts.volumeSize`（每卷章数，缺省 30）按章序分组算，**不存数据对象**；
 *  - 空输入合法：返回空卷列表。
 */

import type { NodeProgress, TreeBranch, TreeNode } from '@novel/contracts';
import { effectiveProgress, PROGRESS_MARKS, type ParaLike } from './progress.js';
import { orderNodes, nodeDepth } from './view.js';

/** 每卷章数（缺省 30；只用于视图折叠分组，不落库）。 */
export const OUTLINE_VOLUME_SIZE = 30;
/** 默认最多显示的章卡数（当前章前后 20 章；§13.7 ①）。 */
export const OUTLINE_RECENT_LIMIT = 20;
/** 超过太多节点时截断阈值（§13.7 ④）。 */
export const OUTLINE_MAX_NODES = 12;

export interface OutlineCard {
  id: string;
  branchId: string;
  parentId: string | null;
  /** 章序（同枝大节点序，根 = 1） */
  chapterNo: number;
  /** 卷号（1 起） */
  volumeNo: number;
  /** 节点编号 N<深度> */
  label: string;
  tier: 'major' | 'minor';
  beat: string;
  progress: NodeProgress;
  glyph: string;
  progressLabel: string;
  /** 钩子（plan.hook） */
  hook: string;
  /** 计划态才有的走向/地点 */
  plan: { when?: string; where?: string; hook?: string } | null;
  /** 已绑定的正文段数 */
  refCount: number;
  /** 分岔数（子节点数） */
  children: number;
  isCurrent: boolean;
  /** 下一个计划节点（「写到这里」的目标） */
  isNext: boolean;
  /** 是否被卷折叠隐藏（不在展开集合里） */
  folded: boolean;
}

export interface OutlineVolume {
  volumeNo: number;
  /** 该卷第一/最后一章的章序 */
  fromChapter: number;
  toChapter: number;
  /** 当前卷（含 isCurrent 节点） */
  current: boolean;
  /** 视图折叠（历史卷默认收成一行；false = 展开） */
  folded: boolean;
  cards: OutlineCard[];
  /** 未折叠时可见的章卡数 */
  count: number;
  /** 卷名（「第 N 卷」） */
  title: string;
}

export interface OutlineView {
  branchId: string;
  branchName: string;
  cards: OutlineCard[];
  volumes: OutlineVolume[];
  /** 当前节点 id（空串 = 未选） */
  currentId: string;
  /** 下一个计划中节点 id（空串 = 没有） */
  nextPlannedId: string;
  /** 截断标记（节点太多只画前面的） */
  truncated: boolean;
  /** 还差多少个小/大节点到当前卷末（粗略：当前卷内未落地数） */
  remaining: number;
}

export interface OutlineOptions {
  /** 当前节点 id（缺省：该枝第一个 planned/writing 节点，否则最后一个 landed） */
  currentId?: string;
  /** 每卷章数（缺省 OUTLINE_VOLUME_SIZE） */
  volumeSize?: number;
  /** 展开的历史卷号集合（缺省空：历史卷折叠） */
  expandedVolumes?: readonly number[];
  /** 最多显示的章卡数（缺省 OUTLINE_RECENT_LIMIT） */
  recentLimit?: number;
}

function cleanStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function planOf(node: TreeNode): { when?: string; where?: string; hook?: string } | null {
  const p = node && node.plan && typeof node.plan === 'object' ? node.plan : null;
  if (!p) return null;
  const out: { when?: string; where?: string; hook?: string } = {};
  if (cleanStr(p.when)) out.when = cleanStr(p.when);
  if (cleanStr(p.where)) out.where = cleanStr(p.where);
  if (cleanStr(p.hook)) out.hook = cleanStr(p.hook);
  return Object.keys(out).length ? out : null;
}

/** 同枝大节点序 → 章序（根 = 1）；minor 不计章，继承前一个 major 的章序。 */
function chapterNoMap(ordered: readonly TreeNode[]): Map<string, number> {
  const out = new Map<string, number>();
  let no = 0;
  for (const n of ordered) {
    if (n.tier === 'major') no += 1;
    out.set(n.id, Math.max(1, no));
  }
  return out;
}

/**
 * 从当前节点之后找下一个 `planned` 节点（按同枝顺序；跳过 `skipped`/`landed`/`writing`）。
 * 没有 currentId → 从第一个节点起找。找不到 → null。
 */
export function nextPlannedNode(
  ordered: readonly TreeNode[],
  currentId: string | undefined | null,
  paras: readonly ParaLike[] = [],
): TreeNode | null {
  const idx = currentId ? ordered.findIndex((n) => n.id === currentId) : -1;
  for (let i = idx + 1; i < ordered.length; i += 1) {
    const n = ordered[i]!;
    if (effectiveProgress(n, paras) === 'planned') return n;
  }
  return null;
}

/** 紧邻的下一个节点（同枝顺序下一项；没有 → null）。 */
export function nextNodeAfter(ordered: readonly TreeNode[], nodeId: string): TreeNode | null {
  const idx = ordered.findIndex((n) => n.id === nodeId);
  if (idx < 0) return null;
  return ordered[idx + 1] ?? null;
}

/** 节点在该枝的章序（大节点 = 章，根 = 第 1 章）；找不到 → 0。 */
export function nodeChapterNo(ordered: readonly TreeNode[], nodeId: string): number {
  return chapterNoMap(ordered).get(nodeId) ?? 0;
}

function pickCurrent(cards: readonly OutlineCard[], ordered: readonly TreeNode[], paras: readonly ParaLike[], hint?: string): string {
  if (hint && cards.some((c) => c.id === hint)) return hint;
  // 缺省：第一个 planned/writing（正在写或接下来要写），否则最后一个 landed，否则首个
  const active = cards.find((c) => c.progress === 'planned' || c.progress === 'writing');
  if (active) return active.id;
  const landed = [...cards].reverse().find((c) => c.progress === 'landed');
  if (landed) return landed.id;
  return cards[0]?.id ?? '';
}

/**
 * 章纲视图投影：一条枝 → 卷分组的章卡。
 * `branches` 只用来取枝名；节点按 `orderNodes`（父在前子在后）排。
 */
export function buildOutlineView(
  branches: readonly TreeBranch[],
  nodes: readonly TreeNode[],
  paras: readonly ParaLike[] = [],
  opts: OutlineOptions = {},
): OutlineView {
  const branchId = (branches[0] && branches[0].id) || (nodes[0] && nodes[0].branchId) || '';
  const branchName = (branches[0] && branches[0].name) || '主线';
  const ordered = orderNodes(
    nodes.filter((n) => !!n && n.branchId === branchId) as TreeNode[],
  );
  if (ordered.length === 0) {
    return { branchId, branchName, cards: [], volumes: [], currentId: '', nextPlannedId: '', truncated: false, remaining: 0 };
  }
  const volSize = Math.max(1, Math.floor(opts.volumeSize ?? OUTLINE_VOLUME_SIZE));
  const recentLimit = Math.max(1, Math.floor(opts.recentLimit ?? OUTLINE_RECENT_LIMIT));
  const chapterOf = chapterNoMap(ordered);
  const childrenOf = new Map<string, number>();
  for (const n of ordered) {
    if (n.parentId !== null) childrenOf.set(n.parentId, (childrenOf.get(n.parentId) ?? 0) + 1);
  }
  const base: OutlineCard[] = ordered.map((n, i) => {
    const progress = effectiveProgress(n, paras);
    const mark = PROGRESS_MARKS[progress] ?? PROGRESS_MARKS.planned;
    const ch = chapterOf.get(n.id) ?? 1;
    const volumeNo = Math.floor((ch - 1) / volSize) + 1;
    const plan = planOf(n);
    return {
      id: n.id,
      branchId: n.branchId,
      parentId: n.parentId,
      chapterNo: ch,
      volumeNo,
      label: `N${nodeDepth(ordered, n.id)}`,
      tier: n.tier === 'minor' ? 'minor' : 'major',
      beat: String(n.beat ?? ''),
      progress,
      glyph: mark.glyph,
      progressLabel: mark.label,
      hook: plan?.hook ?? '',
      plan,
      refCount: Array.isArray(n.p_refs) ? n.p_refs.length : 0,
      children: childrenOf.get(n.id) ?? 0,
      isCurrent: false,
      isNext: false,
      folded: false,
    };
  });
  const currentId = pickCurrent(base, ordered, paras, opts.currentId);
  // 当前章之后最近 20 章的窗口（展开集合内）
  const curIdx = base.findIndex((c) => c.id === currentId);
  const windowStart = Math.max(0, curIdx - Math.floor(recentLimit / 2));
  const windowEnd = Math.min(base.length, windowStart + recentLimit);
  const inWindow = new Set(base.slice(windowStart, windowEnd).map((c) => c.id));
  const expanded = new Set<number>(opts.expandedVolumes ?? []);
  // 当前卷始终展开
  const curVol = curIdx >= 0 ? base[curIdx]!.volumeNo : 1;
  expanded.add(curVol);
  const nextNode = nextPlannedNode(ordered, currentId, paras);
  const nextPlannedId = nextNode ? nextNode.id : '';
  // 卷分组：先把卡片标 folded（历史卷未展开 或 窗口外），再由岛决定展开显示
  const cards: OutlineCard[] = base.map((c) => ({
    ...c,
    isCurrent: c.id === currentId,
    isNext: c.id === nextPlannedId,
    // 当前卷：只展开窗口内（当前章前后 recentLimit）；历史卷：未点开恒折叠，点开后整卷铺开
    folded: c.volumeNo === curVol ? !inWindow.has(c.id) : !expanded.has(c.volumeNo),
  }));
  // 截断：节点超过阈值 → 只把窗口内的卡片标为可见（其余 folded），不丢卷行
  const truncated = cards.length > OUTLINE_MAX_NODES && cards.some((c) => !inWindow.has(c.id));
  const shown = cards;
  const volMap = new Map<number, OutlineCard[]>();
  for (const c of shown) {
    const arr = volMap.get(c.volumeNo);
    if (arr) arr.push(c);
    else volMap.set(c.volumeNo, [c]);
  }
  const volumes: OutlineVolume[] = Array.from(volMap.keys())
    .sort((a, b) => a - b)
    .map((vol) => {
      const list = volMap.get(vol) ?? [];
      const fromChapter = list[0]?.chapterNo ?? 0;
      const toChapter = list[list.length - 1]?.chapterNo ?? 0;
      const isCur = vol === curVol;
      const fold = !isCur && !expanded.has(vol);
      return {
        volumeNo: vol,
        fromChapter,
        toChapter,
        current: isCur,
        folded: fold,
        cards: list,
        count: list.length,
        title: `第 ${vol} 卷`,
      };
    });
  const curVolCards = cards.filter((c) => c.volumeNo === curVol);
  const remaining = curVolCards.filter((c) => c.progress !== 'landed' && c.progress !== 'skipped').length;
  return {
    branchId,
    branchName,
    cards: shown,
    volumes,
    currentId,
    nextPlannedId,
    truncated,
    remaining,
  };
}
