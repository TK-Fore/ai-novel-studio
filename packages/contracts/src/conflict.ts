/**
 * 冲突与变更结果类型 —— 与 QA 基线 §1.5 / §1.6 对齐。
 */

import type { ID } from './core.js';
import type { Interval, HardConflictCode } from './core.js';

/** 可裁决选项（供交互层渲染裁决 UI，属于稳定契约的一部分） */
export interface ResolutionOption {
  kind: 'change_time' | 'change_location' | 'change_state' | 'parallel_world';
  label: string;
}

/**
 * 确定性冲突。
 * 同时提供 QA 基线要求的扁平定位字段（eventIds/entityId/attribute/...）
 * 与语义化 evidence 对象——两者指向同一批要素，满足"字段名语义等价即可"。
 */
export interface HardConflict {
  code: HardConflictCode;
  severity: 'critical';
  /** 冲突涉及的事件 id（必填，用于定位）；倒置类用例为 [result, cause] */
  eventIds: ID[];
  entityId?: ID;
  attribute?: string;
  timelineId?: ID;
  branchId?: ID;
  interval?: Interval;
  message: string;
  resolutionOptions: ResolutionOption[];
  /** 语义等价的结构化证据，供 UI 跳转 */
  evidence: {
    eventIds: ID[];
    entityId?: ID;
    attribute?: string;
    timelineId?: ID;
    branchId?: ID;
    interval?: Interval;
  };
}

/** LLM 语义软提示：ignorable，不影响 ok */
export interface SoftWarning {
  code: string;
  severity: 'info' | 'warning';
  message: string;
  ignorable: true;
}

/** 所有写操作统一返回信封 */
export interface MutationResult {
  ok: boolean;
  hardConflicts: HardConflict[];
  softWarnings: SoftWarning[];
  snapshot?: { branchId: ID; nodeId: ID; snapshotId: ID };
}
