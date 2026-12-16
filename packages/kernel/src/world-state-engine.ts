/**
 * WorldStateEngine —— append-only 事件溯源 + valid-time 区间物化 + 写事务内 H1-H7 同步拦截。
 *
 * - commitEvents：规范化 → 幂等去重 → 构造合并视图 → detect →
 *    有冲突：ok:false，整批不写入（事务不提交）；无冲突：事务内追加事件+物化状态。
 * - precheck：同检测口径，绝不写入（R9/G-3）。
 * - snapshotAt / entityHistory：纯查询。
 */

import type {
  CommitCmd,
  DomainEventBus,
  EntityState,
  HardConflict,
  MutationResult,
  ProposedEvent,
  SnapshotQuery,
  EntityHistoryQuery,
  WorldEvent,
  WorldSnapshotAt,
  WorldView,
  ConstraintRules,
  ID,
} from '@novel/contracts';
import { KernelEventType } from '@novel/contracts';
import {
  InMemoryUnitOfWork,
  entityScopeKey,
  timelineScopeKey,
  type WorldStore,
} from './unit-of-work.js';
import { detectHardConflicts } from './hard-constraint-engine.js';

/** 稳定字符串哈希（djb2），用于缺省 contentHash / id */
function stableHash(input: string): string {
  let h = 5381;
  for (let i = 0; i < input.length; i++) h = ((h << 5) + h + input.charCodeAt(i)) | 0;
  return `h:${(h >>> 0).toString(16)}`;
}

const normalize = (p: ProposedEvent): WorldEvent => {
  const storyTime = p.storyTime;
  const valid = p.valid ?? { from: storyTime, to: null };
  const contentHash =
    p.contentHash ??
    stableHash(
      JSON.stringify([
        p.projectId, p.branchId, p.timelineId, storyTime, p.type,
        p.entityId, p.attribute, p.value, valid, p.causeEventIds ?? [],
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
    valid,
    causeEventIds: p.causeEventIds ?? [],
    requires: p.requires ?? [],
    source: p.source ?? 'user',
    contentHash,
    recordedAt: p.recordedAt ?? new Date(0).toISOString(),
  };
};

const toState = (e: WorldEvent): EntityState => ({
  id: e.id,
  projectId: e.projectId,
  branchId: e.branchId,
  timelineId: e.timelineId,
  entityId: e.entityId,
  entityType: e.entityType,
  attribute: e.attribute,
  value: e.value,
  valid: e.valid,
  sourceEventId: e.id,
  storyTime: e.storyTime,
  contentHash: e.contentHash,
});

/** 幂等去重：批次内按 contentHash / id 去重；已落库的 contentHash 视为重试跳过 */
function dedupe(proposed: WorldEvent[], committed: WorldStore): WorldEvent[] {
  const seenHash = new Set(committed.events.map((e) => e.contentHash));
  const seenId = new Set(committed.events.map((e) => e.id));
  const out: WorldEvent[] = [];
  for (const e of proposed) {
    if (seenHash.has(e.contentHash) || seenId.has(e.id)) continue;
    seenHash.add(e.contentHash);
    seenId.add(e.id);
    out.push(e);
  }
  return out;
}

function emptySnapshot(q: SnapshotQuery): WorldSnapshotAt {
  return {
    branchId: q.branchId,
    timelineId: q.timelineId,
    at: q.at,
    characters: [], items: [], activePlots: [], factions: [], rules: [], locations: [],
  };
}

export class WorldStateEngine {
  private seq = 0;

  constructor(
    private readonly uow: InMemoryUnitOfWork = new InMemoryUnitOfWork(),
    private readonly bus: DomainEventBus | null = null,
    private readonly rules?: ConstraintRules,
  ) {}

  /** 只读已提交世界视图（契约端口，供冲突引擎/调试使用） */
  view(): WorldView {
    return this.buildView(this.uow.snapshot());
  }

  registerEntity(key: { projectId: ID; branchId: ID; timelineId: ID; entityId: ID }): void {
    this.uow.transaction((tx) => tx.registerEntity(key));
  }

  registerTimeline(key: { projectId: ID; branchId: ID; timelineId: ID }): void {
    this.uow.transaction((tx) => tx.registerTimeline(key));
  }

  private buildView(store: WorldStore): WorldView {
    return {
      events: store.events,
      states: store.states,
      hasEntity: (k) => store.entities.has(entityScopeKey(k)),
      hasTimeline: (k) => store.timelines.has(timelineScopeKey(k)),
    };
  }

  /** 写前预检（只读，零写入） */
  precheck(cmd: CommitCmd): MutationResult {
    const normalized = dedupe(cmd.events.map(normalize), this.uow.snapshot());
    if (normalized.length === 0) {
      return { ok: true, hardConflicts: [], softWarnings: [] };
    }
    const view = this.buildView(this.uow.snapshot());
    const hardConflicts = detectHardConflicts(normalized, view, this.rules);
    return {
      ok: hardConflicts.length === 0,
      hardConflicts,
      softWarnings: [],
    };
  }

  commitEvents(cmd: CommitCmd): MutationResult {
    const baseline = this.uow.snapshot();
    const fresh = dedupe(
      cmd.events.map(normalize),
      baseline,
    ); // 相同 contentHash 的重复提交是合法重试 → 去重放行（G-2）

    if (fresh.length === 0) {
      return { ok: true, hardConflicts: [], softWarnings: [] };
    }

    // 构造"已提交 + 本次提案"的合并视图做检测
    const view = this.buildView(baseline);
    const hardConflicts = detectHardConflicts(fresh, view, this.rules);

    if (hardConflicts.length > 0) {
      // 整批不写入：事务未提交，基线保持不变（R2）
      this.publishConflict(hardConflicts, cmd.branchId);
      return { ok: false, hardConflicts, softWarnings: [] };
    }

    // 事务内原子写入事件 + 物化状态 + 登记实体/时间线
    const result = this.uow.transaction((tx) => {
      for (const e of fresh) {
        tx.appendEvent(e);
        tx.appendState(toState(e));
        tx.registerEntity({
          projectId: e.projectId, branchId: e.branchId,
          timelineId: e.timelineId, entityId: e.entityId,
        });
        tx.registerTimeline({
          projectId: e.projectId, branchId: e.branchId, timelineId: e.timelineId,
        });
      }
      return {
        branchId: cmd.branchId,
        nodeId: `node:${++this.seq}`,
        snapshotId: `snap:${this.seq}`,
      };
    });

    if (this.bus) {
      this.bus.publish({
        id: `devt:${++this.seq}`,
        type: KernelEventType.WORLD_EVENTS_COMMITTED,
        at: new Date(0).toISOString(),
        projectId: fresh[0]!.projectId,
        branchId: cmd.branchId,
        traceId: `trace:${this.seq}`,
        payload: { eventIds: fresh.map((e) => e.id), snapshot: result },
      });
    }
    return { ok: true, hardConflicts: [], softWarnings: [], snapshot: result };
  }

  private publishConflict(conflicts: HardConflict[], branchId: ID): void {
    if (!this.bus) return;
    this.bus.publish({
      id: `devt:${++this.seq}`,
      type: KernelEventType.HARD_CONFLICT_DETECTED,
      at: new Date(0).toISOString(),
      projectId: 'unknown',
      branchId,
      traceId: `trace:${this.seq}`,
      payload: { conflicts, blocked: true },
    });
  }

  /** 纯查询：T 时刻世界快照，筛选 valid.from <= at < valid.to，按 entityType 分组 */
  snapshotAt(q: SnapshotQuery): WorldSnapshotAt {
    const out = emptySnapshot(q);
    const bucket: Record<string, EntityState[]> = {
      character: out.characters,
      item: out.items,
      plot: out.activePlots,
      faction: out.factions,
      rule: out.rules,
      location: out.locations,
    };
    for (const s of this.uow.snapshot().states) {
      if (s.branchId !== q.branchId || s.timelineId !== q.timelineId) continue;
      if (!(s.valid.from <= q.at && q.at < (s.valid.to ?? Infinity))) continue;
      bucket[s.entityType]?.push({ ...s });
    }
    return out;
  }

  /** 纯查询：实体时态历史，按 storyTime 升序 */
  entityHistory(q: EntityHistoryQuery): EntityState[] {
    return this.uow
      .snapshot()
      .states.filter(
        (s) =>
          s.branchId === q.branchId &&
          s.entityId === q.entityId &&
          (q.attribute === undefined || s.attribute === q.attribute),
      )
      .sort((a, b) => a.storyTime - b.storyTime)
      .map((s) => ({ ...s }));
  }
}
