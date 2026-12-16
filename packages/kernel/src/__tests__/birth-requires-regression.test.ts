/**
 * 回归测试：H3「alive 未覆盖默认 true」裁决的配套保险。
 *
 * 背景：A-H3-4 要求「死亡前一刻 alive eq true」成立，因此 alive 在未覆盖时点
 * 默认 true。但这一默认值只在实体已存在时才有语义；若实体尚未出生，
 * 默认 true 会把「未出生却被当作活着」静默放行。
 *
 * 原实现 H5-birth 只按事件自身 entityId 分组，覆盖不到 requires 跨实体引用，
 * 造成漏报（实测 ok=true / codes=[]）。本测试锁定修复后的正确行为。
 */
import { describe, it, expect } from 'vitest';
import { createKernel } from '../index.js';
import type { ProposedEvent } from '@novel/contracts';

const scope = (branchId = 'b', timelineId = 't') => ({
  projectId: 'p',
  branchId,
  timelineId,
});

const base = (branchId = 'b', timelineId = 't') => ({
  ...scope(branchId, timelineId),
  entityType: 'character' as const,
  source: 'test' as const,
});

function makeKernel(entities: string[], branchId = 'b', timelineId = 't') {
  const kernel = createKernel();
  const k = scope(branchId, timelineId);
  kernel.world.registerTimeline(k);
  for (const entityId of entities) {
    kernel.world.registerEntity({ ...k, entityId });
  }
  return kernel;
}

const birth = (id: string, t: number, entityId = 'baby', branchId = 'b'): ProposedEvent => ({
  ...base(branchId),
  id,
  contentHash: `${id}-h`,
  storyTime: t,
  type: 'birth',
  entityId,
  attribute: 'alive',
  value: true,
  valid: { from: t, to: null },
});

const requiresBaby = (
  id: string,
  t: number,
  branchId = 'b',
  babyRef = 'baby',
): ProposedEvent => ({
  ...base(branchId),
  id,
  contentHash: `${id}-h`,
  storyTime: t,
  type: 'assert',
  entityId: 'observer',
  attribute: 'location',
  value: 'room-A',
  valid: { from: t, to: null },
  requires: [{ entityId: babyRef, attribute: 'alive', op: 'eq', value: true }],
});

describe('出生前引用保险（H3 alive 默认 true 的配套约束）', () => {
  it('跨实体 requires 引用尚未出生的实体 -> H5_TIME_MONOTONICITY', () => {
    const kernel = makeKernel(['observer', 'baby']);
    const res = kernel.world.commitEvents({
      branchId: 'b',
      events: [requiresBaby('obs-5', 5), birth('birth-20', 20)],
    });
    expect(res.ok).toBe(false);
    expect(res.hardConflicts.map((c) => c.code)).toContain('H5_TIME_MONOTONICITY');
    const c = res.hardConflicts.find((x) => x.code === 'H5_TIME_MONOTONICITY')!;
    expect(c.evidence?.eventIds).toEqual(['birth-20', 'obs-5']);
  });

  it('对照：实体先出生、后引用 -> 放行', () => {
    const kernel = makeKernel(['observer', 'baby']);
    const res = kernel.world.commitEvents({
      branchId: 'b',
      events: [birth('birth-0', 0), requiresBaby('obs-10', 10)],
    });
    expect(res.ok).toBe(true);
    expect(res.hardConflicts).toEqual([]);
  });

  it('历史 requires 已写入、本次才补 birth -> 同样拦截', () => {
    const kernel = makeKernel(['observer', 'baby']);
    const first = kernel.world.commitEvents({
      branchId: 'b',
      events: [requiresBaby('obs-5', 5)],
    });
    expect(first.ok).toBe(true); // 当时 baby 无 birth 事件，alive 默认 true

    const second = kernel.world.commitEvents({
      branchId: 'b',
      events: [birth('birth-20', 20)],
    });
    expect(second.ok).toBe(false);
    expect(second.hardConflicts.map((c) => c.code)).toContain('H5_TIME_MONOTONICITY');
  });

  it('跨 branch 隔离：另一分支的 birth 不应干扰本分支引用', () => {
    const kernel = makeKernel(['observer', 'baby'], 'b1', 't');
    kernel.world.registerTimeline(scope('b2', 't'));
    kernel.world.registerEntity({ ...scope('b2', 't'), entityId: 'baby' });

    const res = kernel.world.commitEvents({
      branchId: 'b1',
      events: [requiresBaby('obs-5', 5, 'b1'), birth('birth-20', 20, 'baby', 'b2')],
    });
    expect(res.ok).toBe(true);
    expect(res.hardConflicts).toEqual([]);
  });

  it('同实体自身事件早于出生（原 C-H5-2 路径）仍被拦截', () => {
    const kernel = makeKernel(['baby']);
    const res = kernel.world.commitEvents({
      branchId: 'b',
      events: [
        birth('birth-20', 20),
        {
          ...base(),
          id: 'baby-10',
          contentHash: 'baby-10-h',
          storyTime: 10,
          type: 'assert',
          entityId: 'baby',
          attribute: 'location',
          value: 'room-A',
          valid: { from: 10, to: 20 },
        },
      ],
    });
    expect(res.ok).toBe(false);
    expect(res.hardConflicts.map((c) => c.code)).toContain('H5_TIME_MONOTONICITY');
  });
});
