/**
 * 世界树 · 视图投影（T3；零 IO 纯函数）。
 *
 * 把 `TreeBranch[] + TreeNode[]` 投影成 UI 画布要的「一条一行」的纯数据：
 *  - `nodesByBranch`：`branchId → TreeNode[]`（同枝按「父在前、子在后」稳定拓扑序；断链节点仍保留，排在最后）；
 *  - `buildTreeView`：每枝一行 `TreeRow`（含 `main` 标记、父枝、分岔节点、节点 VM）；
 *  - `TreeCellView`：节点卡要显示的东西（编号 `N<深度>`、glyph、进度、分岔数、`isCurrent`、已写段数、时间）；
 *  - `treeStats`：顶部统计（分枝数 / 节点数 / 已落地数 / 分岔数）。
 *
 * 口径：
 *  - `N<深度>` = 节点到根的深度（根 = N0）；与 `snapshotAt` 的 `at` 同口径；
 *  - 节点卡只吃 VM，不摸 `TreeNode` 原始字段里的 JSON 结构；
 *  - 空输入合法：返回空树（UI 自己决定显示空态还是「＋ 起点」）。
 */

import type { NodeProgress, TreeBranch, TreeNode } from '@novel/contracts';
import { PROGRESS_MARKS } from './progress.js';

export interface TreeCellView {
  id: string;
  branchId: string;
  parentId: string | null;
  /** 节点编号：`N<深度>`（根 = `N0`） */
  label: string;
  tier: 'major' | 'minor';
  /** 一句话（≤24 字本身由数据保存时约束；这里只截断给显示） */
  beat: string;
  progress: NodeProgress;
  /** 进度点 glyph（○ ◐ ● ◇） */
  glyph: string;
  progressLabel: string;
  /** 已绑定的正文段数（`p_refs.length`） */
  refCount: number;
  /** 分岔数（子节点数） */
  children: number;
  /** 是否当前选中 */
  isCurrent: boolean;
  /** 计划态才有：走向/地点/钩子 */
  plan: { when?: string; where?: string; hook?: string } | null;
}

export interface TreeRow {
  branchId: string;
  name: string;
  isMain: boolean;
  /** 父枝 id（空串 = 无） */
  parentBranchId: string;
  /** 从哪个节点分岔（空串 = 无） */
  forkedAtNodeId: string;
  /** 该枝节点（父在前子在后） */
  nodes: TreeCellView[];
  /** 分岔自动生成的名字（「分岔 N」），显示为小标 */
  isFork: boolean;
  /** 分枝状态（S6）：active 在用 / archived 归档 / discarded 废弃 */
  status: 'active' | 'archived' | 'discarded';
  /** 归档或废弃的枝在时间视图里降淡（不隐藏、仍可读） */
  dimmed: boolean;
}

export interface TreeView {
  rows: TreeRow[];
  /** 所有枝的节点并集（绘制用） */
  totalNodes: number;
  landed: number;
  forks: number;
  /** 当前查看的分枝（缺省：主线优先，否则第一条） */
  activeBranchId: string;
}

/** 同枝节点按「父在前、子在后」排序（稳定：同层保持输入顺序）；断链/孤儿排在最后。 */
export function orderNodes(nodes: readonly TreeNode[]): TreeNode[] {
  const byId = new Map<string, TreeNode>();
  for (const n of nodes) if (n && typeof n.id === 'string') byId.set(n.id, n);
  const children = new Map<string | null, TreeNode[]>();
  for (const n of nodes) {
    if (!n || typeof n.id !== 'string') continue;
    const parent = n.parentId !== null && byId.has(n.parentId) ? n.parentId : null;
    const arr = children.get(parent);
    if (arr) arr.push(n);
    else children.set(parent, [n]);
  }
  const out: TreeNode[] = [];
  const seen = new Set<string>();
  const visit = (n: TreeNode): void => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    out.push(n);
    for (const c of children.get(n.id) ?? []) visit(c);
  };
  for (const root of children.get(null) ?? []) visit(root);
  // 环/孤儿：按输入顺序补在最后（不丢节点）
  for (const n of nodes) {
    if (n && typeof n.id === 'string' && !seen.has(n.id)) {
      seen.add(n.id);
      out.push(n);
    }
  }
  return out;
}

/** 节点深度（根 = 0）；断链或环 → 该段按已走步数算，不无限循环。 */
export function nodeDepth(nodes: readonly TreeNode[], nodeId: string): number {
  const byId = new Map<string, TreeNode>();
  for (const n of nodes) byId.set(n.id, n);
  let cur: TreeNode | undefined = byId.get(nodeId);
  let depth = 0;
  const seen = new Set<string>();
  while (cur && cur.parentId !== null) {
    if (seen.has(cur.id)) break;
    seen.add(cur.id);
    const parent: TreeNode | undefined = byId.get(cur.parentId);
    if (!parent) break;
    depth += 1;
    cur = parent;
  }
  return depth;
}

export function nodesByBranch(nodes: readonly TreeNode[]): Map<string, TreeNode[]> {
  const groups = new Map<string, TreeNode[]>();
  for (const n of nodes) {
    if (!n || typeof n.branchId !== 'string') continue;
    const arr = groups.get(n.branchId);
    if (arr) arr.push(n);
    else groups.set(n.branchId, [n]);
  }
  const out = new Map<string, TreeNode[]>();
  for (const [bid, list] of groups) out.set(bid, orderNodes(list));
  return out;
}

function beatShort(beat: string): string {
  const t = String(beat ?? '').trim();
  return t.length > 24 ? t.slice(0, 23) + '…' : t;
}

function cellOf(node: TreeNode, allBranchNodes: readonly TreeNode[], currentId: string): TreeCellView {
  const depth = nodeDepth(allBranchNodes, node.id);
  const prog = (node.progress || 'planned') as NodeProgress;
  const mark = PROGRESS_MARKS[prog] ?? PROGRESS_MARKS.planned;
  const kids = allBranchNodes.filter((x) => x.parentId === node.id).length;
  return {
    id: node.id,
    branchId: node.branchId,
    parentId: node.parentId,
    label: `N${depth}`,
    tier: node.tier,
    beat: beatShort(node.beat),
    progress: prog,
    glyph: mark.glyph,
    progressLabel: mark.label,
    refCount: Array.isArray(node.p_refs) ? node.p_refs.length : 0,
    children: kids,
    isCurrent: node.id === currentId,
    plan: node.plan ? { ...node.plan } : null,
  };
}

const FORK_NAME_RE = /^分岔\s*\d+$/;

/**
 * 投影整棵树：每枝一行 + 当前查看枝。
 * `currentId` 缺省/不在树里时，取 `activeBranchId`（缺省主线的第一个节点 → 全树第一个节点）。
 * `activeBranch` 给了且存在于结果行里 → 当前枝以它为准（分岔后新枝成为当前，T3）。
 */
export function buildTreeView(
  branches: readonly TreeBranch[],
  nodes: readonly TreeNode[],
  currentId = '',
  activeBranch = '',
): TreeView {
  const byBranch = nodesByBranch(nodes);
  const known = new Set<string>();
  for (const b of branches) if (b && typeof b.id === 'string') known.add(b.id);
  // 有节点但枝表里没有的枝：合成一行（不丢数据）
  const allBranches: TreeBranch[] = [];
  const added = new Set<string>();
  for (const b of branches) {
    if (!b || typeof b.id !== 'string' || added.has(b.id)) continue;
    added.add(b.id);
    allBranches.push(b);
  }
  for (const [bid, list] of byBranch) {
    if (known.has(bid) || added.has(bid) || list.length === 0) continue;
    added.add(bid);
    allBranches.push({ id: bid, workId: '', name: bid === 'main' ? '主线' : bid, isMain: bid === 'main', createdAt: '' });
  }
  if (allBranches.length === 0) {
    return { rows: [], totalNodes: 0, landed: 0, forks: 0, activeBranchId: '' };
  }
  // 行序：主线在首，其余按「父枝已在前的稳定序」（枝表顺序保持）
  const ordered: TreeBranch[] = [];
  const placed = new Set<string>();
  const pushWithAncestors = (b: TreeBranch): void => {
    if (placed.has(b.id)) return;
    const parent = b.parentBranchId ? allBranches.find((x) => x.id === b.parentBranchId) : undefined;
    if (parent) pushWithAncestors(parent);
    placed.add(b.id);
    ordered.push(b);
  };
  for (const b of allBranches) if (b.isMain) pushWithAncestors(b);
  for (const b of allBranches) pushWithAncestors(b);

  let resolvedCurrent = '';
  for (const list of byBranch.values()) {
    if (list.some((n) => n.id === currentId)) {
      resolvedCurrent = currentId;
      break;
    }
  }
  const mainB = ordered.find((b) => b.isMain) ?? ordered[0]!;
  const forcedBranch = activeBranch && ordered.some((b) => b.id === activeBranch) ? activeBranch : '';
  const activeBranchId = forcedBranch
    ? forcedBranch
    : resolvedCurrent
      ? (nodes.find((n) => n && n.id === resolvedCurrent)?.branchId ?? mainB.id)
      : mainB.id;
  if (!resolvedCurrent) {
    const firstInActive = byBranch.get(activeBranchId) ?? [];
    const firstAll = nodes.find((n) => n && typeof n.id === 'string');
    resolvedCurrent = (firstInActive[0] ?? firstAll)?.id ?? '';
  }

  let totalNodes = 0;
  let landed = 0;
  const rows: TreeRow[] = ordered.map((b) => {
    const list = byBranch.get(b.id) ?? [];
    totalNodes += list.length;
    const cells = list.map((n) => {
      if (n.progress === 'landed') landed += 1;
      return cellOf(n, list, resolvedCurrent);
    });
    return {
      branchId: b.id,
      name: b.name || '未命名分枝',
      isMain: !!b.isMain,
      parentBranchId: b.parentBranchId ?? '',
      forkedAtNodeId: b.forkedAtNodeId ?? '',
      nodes: cells,
      isFork: !b.isMain && FORK_NAME_RE.test(b.name || ''),
      status: b.status === 'archived' || b.status === 'discarded' ? b.status : 'active',
      dimmed: b.status === 'archived' || b.status === 'discarded',
    };
  });
  const forks = rows.filter((r) => !r.isMain).length;
  return { rows, totalNodes, landed, forks, activeBranchId };
}

/** 节点从哪一刻开始 / 是否起点（根节点 = 无父）。 */
export function isRootNode(node: Pick<TreeNode, 'parentId'>): boolean {
  return node.parentId === null;
}

/** 下一个待落地的节点（父在前子在后顺序里第一个 `planned`/`writing`）；没有 → null。 */
export function nextOpenNode(nodes: readonly TreeNode[]): TreeNode | null {
  for (const n of orderNodes(nodes)) {
    if (n.progress === 'planned' || n.progress === 'writing') return n;
  }
  return null;
}
