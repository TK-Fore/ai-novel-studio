/**
 * HardConstraintEngine —— H1–H7 确定性冲突检测（纯函数，零 IO / 零 UI）。
 *
 * 对齐 QA 基线 docs/H1-H7-golden-cases.md 与 team-lead 4 条口径裁决：
 *  1) code 优先级：同刻不同 hash → H1_DUPLICATE_AT（不叠加 OVERLAP）；owner 重叠只报 H6。
 *  2) 出生用 type==='birth'；age 单调只对 attribute==='age'；birth.storyTime <= 任何引用事件。
 *  3) 悬空：entityId/timelineId 不存在、causeEventId 不存在 → H7；cause 存在但 storyTime>=自身 → H4。
 *  4) evidence 同时给出扁平字段与结构化对象，均可定位 eventIds + entityId/attribute。
 *
 * 时序一律用 storyTime（非 recordedAt）；半开区间端点相等不重叠。
 */

import type {
  HardConflict,
  HardConflictCode,
  ResolutionOption,
  StateValue,
  WorldEvent,
  WorldView,
  ConstraintRules,
  EntityState,
} from '@novel/contracts';

const RESOLUTIONS: ResolutionOption[] = [
  { kind: 'change_time', label: '改时间' },
  { kind: 'change_location', label: '改位置' },
  { kind: 'change_state', label: '改状态' },
  { kind: 'parallel_world', label: '标为平行世界' },
];

const DEFAULT_RULES: Required<ConstraintRules> = {
  uniqueAttributes: ['owner'],
  monotonicAttributes: ['age'],
  birthEventType: 'birth',
};

/** 半开区间重叠：from == 前一个 to 不重叠；to=null 视为 +∞ */
export const overlaps = (
  a: { from: number; to: number | null },
  b: { from: number; to: number | null },
): boolean => a.from < (b.to ?? Infinity) && b.from < (a.to ?? Infinity);

const valueEq = (a: StateValue, b: StateValue): boolean => {
  if (a === b) return true;
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
};

interface ConflictSeed {
  code: HardConflictCode;
  eventIds: string[];
  entityId?: string;
  attribute?: string;
  timelineId?: string;
  branchId?: string;
  interval?: { from: number; to: number | null };
  message: string;
}

const materialize = (seed: ConflictSeed): HardConflict => ({
  code: seed.code,
  severity: 'critical',
  eventIds: seed.eventIds,
  entityId: seed.entityId,
  attribute: seed.attribute,
  timelineId: seed.timelineId,
  branchId: seed.branchId,
  interval: seed.interval,
  message: seed.message,
  resolutionOptions: RESOLUTIONS,
  evidence: {
    eventIds: seed.eventIds,
    entityId: seed.entityId,
    attribute: seed.attribute,
    timelineId: seed.timelineId,
    branchId: seed.branchId,
    interval: seed.interval,
  },
});

const groupKey = (e: {
  branchId: string;
  timelineId: string;
  entityId: string;
  attribute: string;
}): string => `${e.branchId}|${e.timelineId}|${e.entityId}|${e.attribute}`;

/** 终止态值：alive=false 或 'destroyed' */
const isTerminal = (v: StateValue): boolean => v === false || v === 'destroyed';

/** 某 (entity,attribute) 在 storyTime=t 的当前值（作用域内、区间覆盖 t） */
function valueAt(
  states: readonly EntityState[],
  entityId: string,
  attribute: string,
  t: number,
): { exists: boolean; value?: StateValue } {
  const covering = states.filter(
    (s) =>
      s.entityId === entityId &&
      s.attribute === attribute &&
      s.valid.from <= t &&
      t < (s.valid.to ?? Infinity),
  );
  if (covering.length === 0) {
    // A-H3-4 裁决：alive 在未覆盖时点默认存续(true)，使"死亡前一刻仍活着"成立
    if (attribute === 'alive') return { exists: true, value: true };
    return { exists: false };
  }
  return { exists: true, value: covering[covering.length - 1]!.value };
}

/**
 * 检测一批提案事件的确定性冲突。
 * @param proposed 提案（已由引擎规范化、幂等去重）
 * @param view 已提交世界视图（含 hasEntity/hasTimeline 注册表）
 */
export function detectHardConflicts(
  proposed: readonly WorldEvent[],
  view: WorldView,
  rules?: ConstraintRules,
): HardConflict[] {
  const R = { ...DEFAULT_RULES, ...rules };
  const proposedIds = new Set(proposed.map((e) => e.id));
  const eventById = new Map<string, WorldEvent>();
  for (const e of view.events) eventById.set(e.id, e);
  for (const e of proposed) eventById.set(e.id, e);

  // combined：已提交 + 提案。冲突在合并视角下检测，但每次冲突必须牵涉至少一个提案事件。
  const combinedEvents: WorldEvent[] = [...view.events, ...proposed];
  const combinedStates: EntityState[] = [...view.states];
  for (const e of proposed) {
    combinedStates.push({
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
  }

  const seeds: ConflictSeed[] = [];
  const seen = new Set<string>();
  const push = (s: ConflictSeed): void => {
    const k = `${s.code}|${[...s.eventIds].sort().join(',')}|${s.entityId ?? ''}|${s.attribute ?? ''}`;
    if (seen.has(k)) return;
    seen.add(k);
    seeds.push(s);
  };
  const touchesProposed = (a: WorldEvent, b: WorldEvent): boolean =>
    proposedIds.has(a.id) || proposedIds.has(b.id);

  // ---- 按 (branch,timeline,entity,attribute) 分组 ----
  const groups = new Map<string, WorldEvent[]>();
  for (const e of combinedEvents) {
    const k = groupKey(e);
    const arr = groups.get(k) ?? [];
    arr.push(e);
    groups.set(k, arr);
  }

  for (const [, group] of groups) {
    const first = group[0]!;
    const isUnique = R.uniqueAttributes.includes(first.attribute);
    const isAge = R.monotonicAttributes.includes(first.attribute);

    // H1 / H6：同组两两区间重叠
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i]!;
        const b = group[j]!;
        if (!touchesProposed(a, b)) continue;
        if (!overlaps(a.valid, b.valid)) continue;
        if (valueEq(a.value, b.value)) continue; // 值相等不构成多值冲突

        // H6：owner 唯一属性重叠多值，只报 H6（不报 H1）
        if (isUnique) {
          push({
            code: 'H6_UNIQUENESS',
            eventIds: [a.id, b.id],
            entityId: a.entityId,
            attribute: a.attribute,
            timelineId: a.timelineId,
            branchId: a.branchId,
            interval: { from: Math.max(a.valid.from, b.valid.from), to: null },
            message: `唯一属性 ${a.attribute} 在区间内被多个主体持有`,
          });
          continue;
        }

        // H1 code 优先级：同刻不同 hash → DUP，不叠加 OVERLAP
        if (a.storyTime === b.storyTime && a.contentHash !== b.contentHash) {
          push({
            code: 'H1_DUPLICATE_AT',
            eventIds: [a.id, b.id],
            entityId: a.entityId,
            attribute: a.attribute,
            timelineId: a.timelineId,
            branchId: a.branchId,
            interval: a.valid,
            message: `同一时刻对 ${a.entityId}.${a.attribute} 存在重复断言`,
          });
        } else {
          push({
            code: 'H1_OVERLAP',
            eventIds: [a.id, b.id],
            entityId: a.entityId,
            attribute: a.attribute,
            timelineId: a.timelineId,
            branchId: a.branchId,
            interval: { from: Math.max(a.valid.from, b.valid.from), to: null },
            message: `${a.entityId}.${a.attribute} 在重叠区间有多个不同值`,
          });
        }
      }
    }

    // H2：按 storyTime 排序的属性序列，终止态之后不得出现非终止态
    if (first.attribute === 'alive' || group.some((e) => isTerminal(e.value))) {
      for (const a of group) {
        if (!isTerminal(a.value)) continue;
        for (const b of group) {
          if (!touchesProposed(a, b)) continue;
          if (isTerminal(b.value)) continue;
          if (b.storyTime > a.storyTime) {
            push({
              code: 'H2_ILLEGAL_TRANSITION',
              eventIds: [a.id, b.id],
              entityId: a.entityId,
              attribute: a.attribute,
              timelineId: a.timelineId,
              branchId: a.branchId,
              message: `${a.entityId}.${a.attribute} 在终止态之后出现非法恢复`,
            });
          }
        }
      }
    }

    // H5-age：age 随 storyTime 不得递减（仅 attribute==='age'）
    if (isAge) {
      const nums = group.filter((e) => typeof e.value === 'number');
      for (const a of nums) {
        for (const b of nums) {
          if (!touchesProposed(a, b)) continue;
          if (b.storyTime > a.storyTime && (b.value as number) < (a.value as number)) {
            push({
              code: 'H5_TIME_MONOTONICITY',
              eventIds: [b.id, a.id],
              entityId: b.entityId,
              attribute: b.attribute,
              timelineId: b.timelineId,
              branchId: b.branchId,
              message: `${b.entityId}.age 随时间倒退`,
            });
          }
        }
      }
    }
  }

  // H5-birth：任何事件不得在目标实体出生之前引用它（type==='birth' 判据）。
  // 覆盖两条引用路径：
  //   1) 事件自身 entityId（原逻辑，如 C-H5-2）
  //   2) requires 跨实体引用（新增）——这是 A-H3-4「alive 未覆盖默认 true」的必要保险：
  //      alive 默认 true 只在实体已存在的时点才有意义；出生前引用必须按时序违规拦截，
  //      否则默认 true 会把「未出生却被当作活着」静默放行。
  // 同时覆盖「历史 requires 已经写了、本次才补 birth」的情况（touchesProposed 允许一侧为提案）。
  for (const birth of combinedEvents.filter((e) => e.type === R.birthEventType)) {
    for (const e of combinedEvents) {
      if (e.id === birth.id) continue;
      if (!touchesProposed(birth, e)) continue;
      if (e.storyTime >= birth.storyTime) continue;

      const sameScope =
        e.branchId === birth.branchId && e.timelineId === birth.timelineId;
      const selfRef = sameScope && e.entityId === birth.entityId;
      const reqRef =
        sameScope && (e.requires ?? []).some((req) => req.entityId === birth.entityId);
      if (!selfRef && !reqRef) continue;

      push({
        code: 'H5_TIME_MONOTONICITY',
        eventIds: [birth.id, e.id],
        entityId: birth.entityId,
        attribute: e.attribute,
        timelineId: birth.timelineId,
        branchId: birth.branchId,
        message: `${e.id} 在 ${birth.entityId} 出生（t=${birth.storyTime}）之前引用了它（t=${e.storyTime}）`,
      });
    }
  }

  // 逐提案事件：H3 / H4 / H7
  for (const e of proposed) {
    // H3：requires 在 storyTime 时点求值
    for (const req of e.requires ?? []) {
      const cur = valueAt(combinedStates, req.entityId, req.attribute, e.storyTime);
      let ok = false;
      if (req.op === 'exists') {
        ok = cur.exists;
      } else if (req.op === 'eq') {
        ok = cur.exists && valueEq(cur.value as StateValue, req.value as StateValue);
      } else {
        // neq：须存在且不等于
        ok = cur.exists && !valueEq(cur.value as StateValue, req.value as StateValue);
      }
      if (!ok) {
        push({
          code: 'H3_PRECONDITION',
          eventIds: [e.id],
          entityId: req.entityId,
          attribute: req.attribute,
          timelineId: e.timelineId,
          branchId: e.branchId,
          message: `${e.id} 的前置条件 ${req.entityId}.${req.attribute} ${req.op} 不成立`,
        });
      }
    }

    // H4 / H7-cause：causeEventIds
    for (const cid of e.causeEventIds ?? []) {
      const cause = eventById.get(cid);
      if (!cause) {
        push({
          code: 'H7_DANGLING_REF',
          eventIds: [e.id],
          entityId: e.entityId,
          attribute: e.attribute,
          timelineId: e.timelineId,
          branchId: e.branchId,
          message: `${e.id} 引用的原因事件 ${cid} 不存在`,
        });
      } else if (cause.storyTime >= e.storyTime) {
        push({
          code: 'H4_CAUSAL_INVERSION',
          eventIds: [e.id, cid],
          entityId: e.entityId,
          attribute: e.attribute,
          timelineId: e.timelineId,
          branchId: e.branchId,
          message: `原因事件 ${cid} 不早于结果事件 ${e.id}`,
        });
      }
    }

    // H7：自身 entityId / timelineId 悬空（作用域隔离）
    if (
      !view.hasEntity({
        projectId: e.projectId,
        branchId: e.branchId,
        timelineId: e.timelineId,
        entityId: e.entityId,
      })
    ) {
      push({
        code: 'H7_DANGLING_REF',
        eventIds: [e.id],
        entityId: e.entityId,
        attribute: e.attribute,
        timelineId: e.timelineId,
        branchId: e.branchId,
        message: `实体 ${e.entityId} 在作用域内不存在`,
      });
    }
    if (
      !view.hasTimeline({
        projectId: e.projectId,
        branchId: e.branchId,
        timelineId: e.timelineId,
      })
    ) {
      push({
        code: 'H7_DANGLING_REF',
        eventIds: [e.id],
        entityId: e.entityId,
        attribute: e.attribute,
        timelineId: e.timelineId,
        branchId: e.branchId,
        message: `时间线 ${e.timelineId} 在作用域内不存在`,
      });
    }
  }

  return seeds.map(materialize);
}
