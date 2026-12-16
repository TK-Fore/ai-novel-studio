/**
 * 领域事件与端口（Kernel → Shell 唯一推送通道）。
 * 本轮 KernelFacade 仅声明 world / conflict / events 三个端口。
 */

import type { ID, ISODate, StoryTick } from './core.js';
import type {
  ProposedEvent,
  WorldEvent,
  EntityState,
  WorldSnapshotAt,
  WorldView,
} from './world.js';
import type { HardConflict, MutationResult } from './conflict.js';

export interface DomainEvent<T = unknown> {
  id: ID;
  type: string;
  at: ISODate;
  projectId: ID;
  branchId?: ID;
  traceId: ID;
  correlationId?: ID;
  payload: T;
}

export interface DomainEventBus {
  /**
   * 按类型订阅；opts.since 表示从指定事件 id 之后回放历史。
   * 返回退订函数。
   */
  subscribe(
    types: string[],
    handler: (event: DomainEvent) => void,
    opts?: { since?: ID },
  ): () => void;
  /** 内核内部发布事件（对 Shell 只读暴露由门面控制） */
  publish(event: DomainEvent): void;
  /** 已发布事件总数（可观测性用） */
  readonly size: number;
}

// ============ 端口 ============

export interface CommitCmd {
  branchId: ID;
  events: ProposedEvent[];
}

export interface SnapshotQuery {
  branchId: ID;
  timelineId: ID;
  at: StoryTick;
}

export interface EntityHistoryQuery {
  branchId: ID;
  entityId: ID;
  attribute?: string;
}

/** 世界状态读写端口（stable） */
export interface WorldStatePort {
  commitEvents(cmd: CommitCmd): MutationResult;
  precheck(cmd: CommitCmd): MutationResult;
  snapshotAt(q: SnapshotQuery): WorldSnapshotAt;
  entityHistory(q: EntityHistoryQuery): EntityState[];
  /** 供冲突引擎读取已提交视图（内核内部装配） */
  view(): WorldView;
  /** 预登记实体/时间线（模拟设定卡注册，H7 存在性判据） */
  registerEntity(key: { projectId: ID; branchId: ID; timelineId: ID; entityId: ID }): void;
  registerTimeline(key: { projectId: ID; branchId: ID; timelineId: ID }): void;
}

export interface ConstraintRules {
  /** 唯一性语义属性，重叠多值归 H6（默认 ['owner']） */
  uniqueAttributes?: string[];
  /** 单调语义属性（默认 ['age']） */
  monotonicAttributes?: string[];
  /** 出生事件 type 判据（默认 'birth'） */
  birthEventType?: string;
}

/** 冲突检测端口（stable） */
export interface ConflictPort {
  detect(
    proposed: readonly WorldEvent[],
    view: WorldView,
    rules?: ConstraintRules,
  ): HardConflict[];
}

/** 基建对外唯一门面（本轮三端口） */
export interface KernelFacade {
  readonly world: WorldStatePort;
  readonly conflict: ConflictPort;
  readonly events: DomainEventBus;
}

/** 内核内部事件类型常量 */
export const KernelEventType = {
  WORLD_EVENTS_COMMITTED: 'WorldEventsCommitted',
  HARD_CONFLICT_DETECTED: 'HardConflictDetected',
} as const;
