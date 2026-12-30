/**
 * 世界树 · 节点时刻快照物化（补篇 §3.1 / §5.2；纯函数、零 IO）。
 *
 * `snapshotAt(nodes, nodeId)`：沿 `parentId` 从根累加各节点的 `snapshot.delta.entityDiffs`
 * （COW diff：子节点同 `(entityId, attribute)` 覆盖父节点），得到该节点「这一刻」的 `WorldSnapshotAt`。
 *
 * 口径（与 `world/snapshot.ts` 的 `snapshotFromEvents` 同形）：
 *  - 链：[根, …, node]；`at` = 节点深度（根 = 0，与 `N0` 编号一致）；
 *  - 某条 diff 没写 `valid`：`{ from: 所在节点深度, to: null }`；
 *  - 半开区间过滤：`valid.from <= at < (valid.to ?? ∞)` —— 被 `valid.to` 截断的 diff 在更深的节点上不再出现；
 *  - 按 `entityType` 分六桶（`characters/items/activePlots/factions/rules/locations`），脏数据跳过；
 *  - 节点不存在 / 链断裂（`parentId` 指向不存在的节点）→ `null`（不猜、不抛）。
 */

import type {
  EntityState,
  EntityType,
  Interval,
  StateValue,
  TreeNode,
  WorldSnapshotAt,
} from '@novel/contracts';
import { stableHash } from '../world/snapshot.js';

const BUCKET_KEY: Record<EntityType, keyof Pick<WorldSnapshotAt, 'characters' | 'items' | 'activePlots' | 'factions' | 'rules' | 'locations'>> = {
  character: 'characters',
  item: 'items',
  plot: 'activePlots',
  faction: 'factions',
  rule: 'rules',
  location: 'locations',
};

function emptySnapshot(branchId: string, at: number): WorldSnapshotAt {
  return {
    branchId,
    timelineId: branchId,
    at,
    characters: [],
    items: [],
    activePlots: [],
    factions: [],
    rules: [],
    locations: [],
  };
}

/** 从 nodeId 沿 parentId 回溯到根，返回 [根, …, node]；找不到 / 断链 / 环 → null。 */
export function ancestorChain(nodes: readonly TreeNode[], nodeId: string): TreeNode[] | null {
  const byId = new Map<string, TreeNode>();
  for (const n of nodes) byId.set(n.id, n);
  const chain: TreeNode[] = [];
  const seen = new Set<string>();
  let cur: TreeNode | undefined = byId.get(nodeId);
  if (!cur) return null;
  while (cur) {
    if (seen.has(cur.id)) return null;
    seen.add(cur.id);
    chain.push(cur);
    if (cur.parentId === null) break;
    const parent = byId.get(cur.parentId);
    if (!parent) return null; // 断链：父节点不存在 → 不猜
    cur = parent;
  }
  chain.reverse();
  return chain;
}

interface PendingDiff {
  entityId: string;
  entityType: EntityType;
  attribute: string;
  value: StateValue;
  valid: Interval;
  nodeId: string;
  storyTime: number;
}

function isDiffLike(d: unknown): d is PendingDiff {
  if (!d || typeof d !== 'object') return false;
  const x = d as Partial<PendingDiff>;
  if (typeof x.entityId !== 'string' || !x.entityId) return false;
  if (typeof x.entityType !== 'string' || !(x.entityType in BUCKET_KEY)) return false;
  if (typeof x.attribute !== 'string' || !x.attribute) return false;
  return true;
}

function validAt(valid: Interval, at: number): boolean {
  return valid.from <= at && at < (valid.to ?? Infinity);
}

/**
 * 物化节点时刻的 `WorldSnapshotAt`。
 * 节点不存在或链断裂 → `null`。
 */
export function snapshotAt(nodes: readonly TreeNode[], nodeId: string): WorldSnapshotAt | null {
  const chain = ancestorChain(nodes, nodeId);
  if (!chain) return null;
  const at = chain.length - 1;
  // 分岔枝的节点 `branchId` 属于新枝，而父节点可能属于原枝 → 以目标节点所在枝为准
  const branchId = chain[chain.length - 1]!.branchId;

  // 同名属性后写覆盖前写（COW）：Map 的 key = entityId + attribute
  const latest = new Map<string, PendingDiff>();
  chain.forEach((node, depth) => {
    const diffs = node.snapshot && node.snapshot.delta ? node.snapshot.delta.entityDiffs : [];
    if (!Array.isArray(diffs)) return;
    for (const d of diffs) {
      if (!isDiffLike(d)) continue;
      const valid: Interval =
        d.valid && typeof d.valid === 'object' && typeof d.valid.from === 'number'
          ? { from: d.valid.from, to: d.valid.to ?? null }
          : { from: depth, to: null };
      latest.set(`${d.entityId}\u0000${d.attribute}`, {
        entityId: d.entityId,
        entityType: d.entityType,
        attribute: d.attribute,
        value: d.value,
        valid,
        nodeId: node.id,
        storyTime: depth,
      });
    }
  });

  const snap = emptySnapshot(branchId, at);
  for (const p of latest.values()) {
    if (!validAt(p.valid, at)) continue;
    const state: EntityState = {
      id: `${p.nodeId}:${p.entityId}:${p.attribute}`,
      projectId: '',
      branchId,
      timelineId: branchId,
      entityId: p.entityId,
      entityType: p.entityType,
      attribute: p.attribute,
      value: p.value,
      valid: { from: p.valid.from, to: p.valid.to },
      sourceEventId: p.nodeId,
      storyTime: p.storyTime,
      contentHash: stableHash(`${p.nodeId}|${p.entityId}|${p.attribute}|${JSON.stringify(p.value ?? null)}`),
    };
    snap[BUCKET_KEY[p.entityType]].push(state);
  }
  return snap;
}
