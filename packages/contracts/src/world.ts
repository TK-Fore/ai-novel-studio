/**
 * 世界状态类型 —— append-only 事件溯源 + valid-time 区间物化。
 * 与 QA 基线 §1.2 / §1.7 的 WorldEvent / E() 工厂字段对齐。
 */

import type {
  ID,
  StoryTick,
  ISODate,
  Interval,
  EntityType,
  StateValue,
  Precondition,
} from './core.js';

/** QA 文档中的 Requirement 与 Precondition 语义等价 */
export type Requirement = Precondition;

/**
 * 提案事件：写入世界之前的输入。
 * QA 的 E() 工厂产出全部字段齐全的对象，是 ProposedEvent 的合法子类型。
 */
export interface ProposedEvent {
  id?: ID;
  projectId: ID;
  branchId: ID;
  timelineId: ID;
  storyTime: StoryTick;
  type: string; // 'assert' | 'birth' | 'use' | 'move' | 'create' | 'destroy' ...
  entityId: ID;
  entityType: EntityType;
  attribute: string;
  value: StateValue;
  valid?: Interval; // 缺省时由引擎按 { from: storyTime, to: null } 补全
  causeEventIds?: ID[];
  requires?: Precondition[];
  source?: string;
  /** 提案来源（ai / template / user / kernel），由 Shell 依 adapter.kind 派生；仅审计用，不影响 H1–H7 */
  proposedBy?: string;
  contentHash?: string; // 幂等键；缺省时引擎按内容计算
  recordedAt?: ISODate; // 记录时间（写入先后），不得用于 H2/H4/H5 判定
}

/** 落库后的不可变世界事件：全部字段必填 */
export interface WorldEvent {
  id: ID;
  projectId: ID;
  branchId: ID;
  timelineId: ID;
  storyTime: StoryTick;
  type: string;
  entityId: ID;
  entityType: EntityType;
  attribute: string;
  value: StateValue;
  valid: Interval;
  causeEventIds: ID[];
  requires: Precondition[];
  source: string;
  contentHash: string;
  recordedAt: ISODate;
}

/** 由 WorldEvent 物化出的实体时态状态（可据此查询 T 时刻快照） */
export interface EntityState {
  id: ID; // = sourceEventId
  projectId: ID;
  branchId: ID;
  timelineId: ID;
  entityId: ID;
  entityType: EntityType;
  attribute: string;
  value: StateValue;
  valid: Interval;
  sourceEventId: ID;
  storyTime: StoryTick;
  contentHash: string;
}

/** T 时刻世界快照：筛 valid.from <= at < valid.to，按 entityType 分组 */
export interface WorldSnapshotAt {
  branchId: ID;
  timelineId: ID;
  at: StoryTick;
  characters: EntityState[];
  items: EntityState[];
  activePlots: EntityState[];
  factions: EntityState[];
  rules: EntityState[];
  locations: EntityState[];
}

/** 冲突检测所需的最小只读世界视图（内核内部构造，交互层不可见） */
export interface WorldView {
  /** 已提交事件（不含当前待提交批次） */
  readonly events: readonly WorldEvent[];
  /** 已物化状态 */
  readonly states: readonly EntityState[];
  hasEntity(key: { projectId: ID; branchId: ID; timelineId: ID; entityId: ID }): boolean;
  hasTimeline(key: { projectId: ID; branchId: ID; timelineId: ID }): boolean;
}
