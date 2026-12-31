/**
 * 世界树契约（补篇 §3.1 / 设计 §13）：分枝 / 节点 / 节点快照增量（COW diff）。
 *
 * T2 只落 `tree.ts`；地图契约 `map.ts`（MapDef/BlockDef/PlaceDef）归 T4。
 *
 * 约定：
 *  - `p_refs` 存**正文段落 id**（`paras[].id`），不是「章号+段号」——并章/改号后引用仍成立；
 *  - `snapshot.delta` 只存**相对父节点的增量**（COW）；节点时刻世界由 `usecase/tree/snapshot.ts`
 *    的 `snapshotAt(nodes, nodeId)` 沿 `parentId` 累加到根再物化；
 *  - `progress` 自动判定可手改（`usecase/tree/progress.ts`）；`skipped` 只可能是手改。
 */

import type { ID, ISODate, Interval, EntityType, StateValue } from './core.js';
import type { NodeMapDiff } from './map.js';

export type NodeTier = 'major' | 'minor';
export type NodeProgress = 'planned' | 'writing' | 'landed' | 'skipped';

export const NODE_TIERS: readonly NodeTier[] = ['major', 'minor'];
export const NODE_PROGRESS_STATES: readonly NodeProgress[] = ['planned', 'writing', 'landed', 'skipped'];

/** 分枝：一条枝 = 一条时间线；主线 `isMain=true`。 */
export interface TreeBranch {
  id: ID;
  workId: ID;
  /** 「分岔 N」/ 用户改 */
  name: string;
  isMain: boolean;
  /** 分岔来自哪条枝 */
  parentBranchId?: ID;
  /** 从哪个节点分岔（改「以前就认识」= 从更早节点开分枝，复用本字段） */
  forkedAtNodeId?: ID;
  /** 锁文风卡版本（§6.3） */
  styleRef?: { cardId: ID; versionId: ID; locked: boolean };
  /** 一行备注（S6 分枝管理列表显示；缺省空） */
  note?: string;
  /** 状态：active 在用 / archived 归档（默认不显示于主序） / discarded 废弃（默认不显示，仍占名字）；缺省 active */
  status?: 'active' | 'archived' | 'discarded';
  /** 最后改动时间（重命名/改备注/归档/废弃/分岔时更新；缺省 = createdAt） */
  updatedAt?: ISODate;
  createdAt: ISODate;
}

/** 节点快照的实体增量（与 `WorldEvent.value` 同形，落 `tree_nodes.snapshot_json`）。 */
export interface NodeEntityDiff {
  entityId: ID;
  entityType: EntityType;
  attribute: string;
  value: StateValue;
  valid?: Interval;
}

/** 地图增量（§12.5.1）：新增/移动/改名 Place 等；定义在 `map.ts`（保持单一定义），此处再导出。 */
export type { NodeMapDiff } from './map.js';

/** 相对父节点的世界增量（COW）。 */
export interface NodeSnapshotDelta {
  entityDiffs: NodeEntityDiff[];
  mapDiffs?: NodeMapDiff[];
  settingDiff?: Record<string, unknown>;
}

/** 节点快照引用：`baseSnapshotId` 留空表示从根节点增量为空开始累加。 */
export interface TreeNodeSnapshot {
  baseSnapshotId: ID | null;
  delta: NodeSnapshotDelta;
}

/** 世界树节点（大节点 `major` 只追加；小节点 `minor` 落地前可增删改）。 */
export interface TreeNode {
  id: ID;
  branchId: ID;
  parentId: ID | null;
  tier: NodeTier;
  /** 一句话（节点卡第 2 行） */
  beat: string;
  /** 正文段落 id（§13.3；`p_refs[0]` 为主段） */
  p_refs: ID[];
  progress: NodeProgress;
  plan?: { when?: string; where?: string; hook?: string };
  snapshot: TreeNodeSnapshot;
  factRefs: ID[];
  createdBy: 'human' | 'ai';
  createdAt: ISODate;
}
