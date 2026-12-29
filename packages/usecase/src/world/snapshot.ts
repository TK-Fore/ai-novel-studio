/**
 * 世界快照数据源（2026-12-29 拍板）：**复用 `WorldEvent`，不另造模型**。
 *
 * 三件纯函数（零 IO、零 DOM）：
 *  1) `normalizeWorldEvent` —— 把 `ProposedEvent` 补成落库形态（`valid` / `contentHash` / `id` / `recordedAt` / `source`），
 *     口径与内核 `WorldStateEngine.normalize` 逐字一致（djb2 哈希、同一组 JSON 字段），所以同一条事件在
 *     本地物化与内核里得到相同的 `id` / `contentHash`；
 *  2) `snapshotFromEvents` —— `WorldEvent[]` → T 时刻 `WorldSnapshotAt`。过滤口径照内核 `snapshotAt`：
 *     同 `branchId/timelineId`、半开区间 `valid.from <= at < (valid.to ?? ∞)`，按 `entityType` 分六桶；
 *  3) `buildProposedEvent` —— 录入入口的表单草稿 → `ProposedEvent`（校验 + 补 scope 字段）。
 *
 * 不做的：不做 H1–H7 硬约束、不去重落库（那是 `WorldEventRepo` / 内核的事）；不排序（保持事件写入顺序，与内核一致）。
 */

import type {
  EntityState,
  EntityType,
  EventType,
  ProposedEvent,
  StoryTick,
  WorldEvent,
  WorldSnapshotAt,
} from '@novel/contracts';
import type { WorldEventScope } from '../ports.js';

export const ENTITY_TYPES: readonly EntityType[] = ['character', 'item', 'location', 'faction', 'plot', 'rule'];

export const WORLD_EVENT_TYPES: readonly EventType[] = [
  'assert',
  'state_set',
  'state_clear',
  'move',
  'create',
  'destroy',
  'join',
  'leave',
];

/** djb2 稳定字符串哈希（与内核 `world-state-engine.ts` 同算法、同输出格式）。 */
export function stableHash(input: string): string {
  let h = 5381;
  for (let i = 0; i < input.length; i++) h = ((h << 5) + h + input.charCodeAt(i)) | 0;
  return `h:${(h >>> 0).toString(16)}`;
}

/** 把提案事件补成落库形态（与内核 normalize 口径一致；`recordedAt` 缺省为 epoch）。 */
export function normalizeWorldEvent(p: ProposedEvent): WorldEvent {
  const storyTime = p.storyTime;
  const valid = p.valid ?? { from: storyTime, to: null };
  const contentHash =
    p.contentHash ??
    stableHash(
      JSON.stringify([
        p.projectId,
        p.branchId,
        p.timelineId,
        storyTime,
        p.type,
        p.entityId,
        p.attribute,
        p.value,
        valid,
        p.causeEventIds ?? [],
      ]),
    );
  return {
    id: p.id ?? contentHash,
    projectId: p.projectId,
    branchId: p.branchId,
    timelineId: p.timelineId,
    storyTime,
    type: p.type,
    entityId: p.entityId,
    entityType: p.entityType,
    attribute: p.attribute,
    value: p.value,
    valid: { from: valid.from, to: valid.to },
    causeEventIds: [...(p.causeEventIds ?? [])],
    requires: [...(p.requires ?? [])],
    source: p.source ?? 'user',
    contentHash,
    recordedAt: p.recordedAt ?? new Date(0).toISOString(),
  };
}

const EMPTY_BUCKETS = (): Pick<WorldSnapshotAt, 'characters' | 'items' | 'activePlots' | 'factions' | 'rules' | 'locations'> => ({
  characters: [],
  items: [],
  activePlots: [],
  factions: [],
  rules: [],
  locations: [],
});

/**
 * T 时刻世界快照：只取同 scope（projectId 不参与内核口径，这里也不比——调用方已按作品隔离存储）；
 * 同 `branchId/timelineId` + 半开区间 `valid.from <= at < (valid.to ?? ∞)`，按 `entityType` 分桶。
 * 返回的 `EntityState` 都是拷贝，改结果不会污染事件。
 */
export function snapshotFromEvents(events: readonly WorldEvent[], scope: WorldEventScope, at: StoryTick): WorldSnapshotAt {
  const out: WorldSnapshotAt = { branchId: scope.branchId, timelineId: scope.timelineId, at, ...EMPTY_BUCKETS() };
  const bucket: Record<EntityType, EntityState[]> = {
    character: out.characters,
    item: out.items,
    plot: out.activePlots,
    faction: out.factions,
    rule: out.rules,
    location: out.locations,
  };
  for (const e of events) {
    if (e.branchId !== scope.branchId || e.timelineId !== scope.timelineId) continue;
    if (!(e.valid.from <= at && at < (e.valid.to ?? Infinity))) continue;
    const target = bucket[e.entityType];
    if (!target) continue;
    target.push({
      id: e.id,
      projectId: e.projectId,
      branchId: e.branchId,
      timelineId: e.timelineId,
      entityId: e.entityId,
      entityType: e.entityType,
      attribute: e.attribute,
      value: e.value,
      valid: { from: e.valid.from, to: e.valid.to },
      sourceEventId: e.id,
      storyTime: e.storyTime,
      contentHash: e.contentHash,
    });
  }
  return out;
}

/* ================= 录入入口：表单草稿 → ProposedEvent ================= */

/** 表单草稿（全是界面原始输入，校验在 `buildProposedEvent` 里做）。 */
export interface WorldEventDraft {
  entityId: string;
  entityType: string;
  attribute: string;
  value: string;
  storyTime: string | number;
  type: string;
}

export type DraftErrorCode = 'entityId' | 'entityType' | 'attribute' | 'value' | 'storyTime' | 'type';

export type DraftBuildResult =
  | { ok: true; event: ProposedEvent }
  | { ok: false; code: DraftErrorCode; message: string };

const DRAFT_ERR: Record<DraftErrorCode, string> = {
  entityId: '实体 ID 不能为空（例如 linche / key / lab）',
  entityType: '实体类型不在允许范围内',
  attribute: '属性名不能为空（例如 name / alive / owner / rel.linche）',
  value: '值不能为空',
  storyTime: '故事时间（tick）必须是不小于 0 的整数',
  type: '事件类型不在允许范围内',
};

export function isEntityType(v: string): v is EntityType {
  return (ENTITY_TYPES as readonly string[]).includes(v);
}

export function isWorldEventType(v: string): v is EventType {
  return (WORLD_EVENT_TYPES as readonly string[]).includes(v);
}

/**
 * 校验 + 组装：草稿 + scope → `ProposedEvent`（`valid` 缺省由 `normalizeWorldEvent` 补成 `{from:storyTime,to:null}`）。
 * 纯函数：不碰时间、不碰存储；`recordedAt` 由 adapter 落库时给。
 */
export function buildProposedEvent(draft: WorldEventDraft, scope: WorldEventScope): DraftBuildResult {
  const entityId = String(draft?.entityId ?? '').trim();
  if (!entityId) return { ok: false, code: 'entityId', message: DRAFT_ERR.entityId };
  const entityType = String(draft?.entityType ?? '').trim();
  if (!isEntityType(entityType)) return { ok: false, code: 'entityType', message: DRAFT_ERR.entityType };
  const attribute = String(draft?.attribute ?? '').trim();
  if (!attribute) return { ok: false, code: 'attribute', message: DRAFT_ERR.attribute };
  const value = String(draft?.value ?? '');
  if (!value.trim()) return { ok: false, code: 'value', message: DRAFT_ERR.value };
  const rawTime = typeof draft?.storyTime === 'number' ? draft.storyTime : String(draft?.storyTime ?? '').trim();
  const storyTime = typeof rawTime === 'number' ? rawTime : Number(rawTime);
  if (rawTime === '' || !Number.isFinite(storyTime) || !Number.isInteger(storyTime) || storyTime < 0) {
    return { ok: false, code: 'storyTime', message: DRAFT_ERR.storyTime };
  }
  const type = String(draft?.type ?? '').trim();
  if (!isWorldEventType(type)) return { ok: false, code: 'type', message: DRAFT_ERR.type };
  return {
    ok: true,
    event: {
      projectId: scope.projectId,
      branchId: scope.branchId,
      timelineId: scope.timelineId,
      storyTime,
      type,
      entityId,
      entityType,
      attribute,
      value,
      valid: { from: storyTime, to: null },
      source: 'user',
    },
  };
}
