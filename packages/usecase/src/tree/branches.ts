/**
 * 世界树 · 分枝管理列表投影（S6 / 设计 §4.2；零 IO 纯函数）。
 *
 * 与世界树同源（`TreeBranch[] + TreeNode[]`），但按「管理视图」排：
 *  - 一行一条分枝：状态点（当前 ● / 在用 ○ / 归档 ◇ / 废弃 ×）、名字、备注、节点数、最后改动；
 *  - 状态：`active` 在用 / `archived` 归档 / `discarded` 废弃（缺省 active）；
 *  - 行序：active（主线优先，其余按枝表稳定序）→ archived → discarded；
 *  - `isFork` = 自动名「分岔 N」（与 TreeRow 同口径，显示小标用，不是「新世界」徽标）；
 *  - 空枝（无节点）标 `empty`，可删除；有节点的一律只能归档 / 废弃（§4.2）。
 *
 * 容错：`branches` / `nodes` 为空合法；同 id 重复分枝只取首个；脏节点跳过计数。
 */

import type { NodeProgress, TreeBranch, TreeNode } from '@novel/contracts';
import { PROGRESS_MARKS } from './progress.js';
import { nodeDepth, orderNodes } from './view.js';

export type BranchStatus = 'active' | 'archived' | 'discarded';

export interface BranchListCell {
  id: string;
  label: string;
  beat: string;
  progress: NodeProgress;
  glyph: string;
  progressLabel: string;
}

export interface BranchListRow {
  branchId: string;
  name: string;
  /** 空名显示占位「未命名分枝」（§7） */
  displayName: string;
  isMain: boolean;
  status: BranchStatus;
  note: string;
  /** 自动生成名「分岔 N」小标（不是新世界徽标） */
  isFork: boolean;
  /** 从哪条枝分岔（空串 = 无） */
  parentBranchId: string;
  /** 分岔点节点 id（空串 = 无） */
  forkedAtNodeId: string;
  /** 分岔点编号（N3）/ 无分岔点为空串 */
  forkLabel: string;
  isEmpty: boolean;
  nodeCount: number;
  /** 首个 / 末个节点编号（N1 → N5）；空枝为空串 */
  firstLabel: string;
  lastLabel: string;
  /** 当前查看 / 指针所在枝（= activeBranchId） */
  isCurrent: boolean;
  createdAt: string;
  updatedAt: string;
  nodes: BranchListCell[];
}

export interface BranchListView {
  rows: BranchListRow[];
  activeCount: number;
  archivedCount: number;
  discardedCount: number;
  /** 当前枝显示名（空串 = 无） */
  currentName: string;
}

function statusOf(b: TreeBranch): BranchStatus {
  return b.status === 'archived' || b.status === 'discarded' ? b.status : 'active';
}

const FORK_NAME_RE = /^分岔\s*\d+$/;

const STATUS_RANK: Record<BranchStatus, number> = { active: 0, archived: 1, discarded: 2 };

/**
 * 投影分枝管理列表。`activeBranchId` 给了且存在 → 该行 `isCurrent`；缺省回落到主线/首条。
 */
export function buildBranchListView(
  branches: readonly TreeBranch[],
  nodes: readonly TreeNode[],
  activeBranchId = '',
): BranchListView {
  const branchList: TreeBranch[] = [];
  const seen = new Set<string>();
  for (const b of branches) {
    if (!b || typeof b.id !== 'string' || !b.id || seen.has(b.id)) continue;
    seen.add(b.id);
    branchList.push(b);
  }
  const nodesBy = new Map<string, TreeNode[]>();
  for (const n of nodes) {
    if (!n || typeof n.id !== 'string' || typeof n.branchId !== 'string') continue;
    const arr = nodesBy.get(n.branchId);
    if (arr) arr.push(n);
    else nodesBy.set(n.branchId, [n]);
  }
  if (branchList.length === 0) {
    return { rows: [], activeCount: 0, archivedCount: 0, discardedCount: 0, currentName: '' };
  }
  // 当前枝：显式 activeBranchId 在表里就用它，否则主线，否则首条
  const currentBranchId = branchList.some((b) => b.id === activeBranchId)
    ? activeBranchId
    : (branchList.find((b) => b.isMain) ?? branchList[0]!).id;

  const labelById = new Map<string, string>();
  for (const list of nodesBy.values()) {
    for (const n of list) labelById.set(n.id, `N${nodeDepth(list, n.id)}`);
  }

  const rows: BranchListRow[] = branchList.map((b) => {
    const list = orderNodes(nodesBy.get(b.id) ?? []);
    const status = statusOf(b);
    const cells: BranchListCell[] = list.map((n) => {
      const prog = (n.progress || 'planned') as NodeProgress;
      const mark = PROGRESS_MARKS[prog] ?? PROGRESS_MARKS.planned;
      const label = `N${nodeDepth(list, n.id)}`;
      return {
        id: n.id,
        label,
        beat: String(n.beat ?? ''),
        progress: prog,
        glyph: mark.glyph,
        progressLabel: mark.label,
      };
    });
    const forkedAt = b.forkedAtNodeId ?? '';
    return {
      branchId: b.id,
      name: b.name ?? '',
      displayName: String(b.name ?? '').trim() || '未命名分枝',
      isMain: !!b.isMain,
      status,
      note: String(b.note ?? ''),
      isFork: !b.isMain && FORK_NAME_RE.test(String(b.name ?? '').trim()),
      parentBranchId: b.parentBranchId ?? '',
      forkedAtNodeId: forkedAt,
      forkLabel: forkedAt ? (labelById.get(forkedAt) ?? '') : '',
      isEmpty: list.length === 0,
      nodeCount: list.length,
      firstLabel: cells.length ? cells[0]!.label : '',
      lastLabel: cells.length ? cells[cells.length - 1]!.label : '',
      isCurrent: b.id === currentBranchId,
      createdAt: b.createdAt ?? '',
      updatedAt: b.updatedAt || b.createdAt || '',
      nodes: cells,
    };
  });

  // 行序：active（主线优先，其余按原序）→ archived → discarded；同状态内保持枝表顺序
  const orderOf = new Map<string, number>();
  branchList.forEach((b, i) => orderOf.set(b.id, i));
  rows.sort((a, b) => {
    const r = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (r !== 0) return r;
    if (a.isMain !== b.isMain) return a.isMain ? -1 : 1;
    return (orderOf.get(a.branchId) ?? 0) - (orderOf.get(b.branchId) ?? 0);
  });

  let activeCount = 0;
  let archivedCount = 0;
  let discardedCount = 0;
  for (const r of rows) {
    if (r.status === 'active') activeCount += 1;
    else if (r.status === 'archived') archivedCount += 1;
    else discardedCount += 1;
  }
  const cur = rows.find((r) => r.isCurrent);
  return {
    rows,
    activeCount,
    archivedCount,
    discardedCount,
    currentName: cur ? cur.displayName : '',
  };
}
