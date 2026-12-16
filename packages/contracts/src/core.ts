/**
 * 核心基础类型 —— 契约层地基。
 * 稳定级别：stable（遵循 semver）。
 */

export type ID = string;
export type StoryTick = number;
export type ISODate = string;

/** 半开区间 [from, to)，to=null 表示 +∞（开放区间） */
export interface Interval {
  from: StoryTick;
  to: StoryTick | null;
}

export type EntityType = 'character' | 'item' | 'location' | 'faction' | 'plot' | 'rule';

/** 世界事件类型（MVP：状态机所需最小集） */
export type EventType =
  | 'state_set'
  | 'state_clear'
  | 'move'
  | 'create'
  | 'destroy'
  | 'join'
  | 'leave'
  | 'assert';

export type EventSource = 'user' | 'llm-fast' | 'llm-workbench' | 'annotation' | 'inference' | 'test';

/** 结构化状态值：标量或带 id 的实体引用 */
export type StateValue =
  | string
  | number
  | boolean
  | null
  | { id: ID; label?: string }
  | Record<string, unknown>;

/** 前置条件断言（H3 用） */
export interface Precondition {
  entityId: ID;
  attribute: string;
  op: 'eq' | 'exists' | 'neq';
  value?: StateValue;
}

/** 确定性冲突码（H1–H7） */
export type HardConflictCode =
  | 'H1_OVERLAP'
  | 'H1_DUPLICATE_AT'
  | 'H2_ILLEGAL_TRANSITION'
  | 'H3_PRECONDITION'
  | 'H4_CAUSAL_INVERSION'
  | 'H5_TIME_MONOTONICITY'
  | 'H6_UNIQUENESS'
  | 'H7_DANGLING_REF';
