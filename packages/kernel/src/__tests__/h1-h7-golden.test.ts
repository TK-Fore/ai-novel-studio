/**
 * QA 基线执行器：49 条 golden cases（18 必拦 / 31 必放）。
 * 达标线：零误报（allow 全放）、零漏报（conflict 全覆盖期望 code）。
 * 每条用例用全新引擎（作用域隔离 + R10 确定性）。
 */

import { describe, it, expect } from 'vitest';
import { WorldStateEngine } from '../world-state-engine.js';
import { InMemoryUnitOfWork } from '../unit-of-work.js';
import { GOLDEN_CASES, type GoldenCase } from './golden-cases.js';

/** 登记该用例中除显式"未登记"外的所有实体/时间线（模拟设定卡先行创建） */
function prepare(c: GoldenCase): WorldStateEngine {
  const eng = new WorldStateEngine(new InMemoryUnitOfWork());
  const unregE = new Set(c.unregisteredEntities ?? []);
  const unregT = new Set(c.unregisteredTimelines ?? []);
  for (const e of c.events) {
    if (!unregT.has(e.timelineId)) {
      eng.registerTimeline({ projectId: e.projectId, branchId: e.branchId, timelineId: e.timelineId });
    }
    if (!unregE.has(e.entityId)) {
      eng.registerEntity({ projectId: e.projectId, branchId: e.branchId, timelineId: e.timelineId, entityId: e.entityId });
    }
  }
  return eng;
}

describe('H1–H7 Golden Cases（QA 基线 49 条）', () => {
  const conflicts = GOLDEN_CASES.filter((c) => c.kind === 'conflict');
  const allows = GOLDEN_CASES.filter((c) => c.kind === 'allow');

  it('基线规模：18 conflict + 31 allow = 49', () => {
    expect(conflicts.length).toBe(18);
    expect(allows.length).toBe(31);
    expect(GOLDEN_CASES.length).toBe(49);
  });

  for (const c of conflicts) {
    it(`${c.id} [必拦] → ${c.expectCodes.join(',')}`, () => {
      const eng = prepare(c);
      const res = eng.commitEvents({ branchId: c.events[0]!.branchId, events: c.events });
      expect(res.ok, `${c.id} 必须 ok:false`).toBe(false);
      for (const code of c.expectCodes) {
        expect(res.hardConflicts.map((x) => x.code), `${c.id} 缺少 ${code}`).toContain(code);
      }
      // evidence 必能定位事件与实体/属性
      for (const hc of res.hardConflicts) {
        expect(hc.eventIds.length, `${c.id} evidence 缺 eventIds`).toBeGreaterThan(0);
        expect(hc.evidence.eventIds, `${c.id} evidence.eventIds 缺失`).toEqual(hc.eventIds);
      }
    });
  }

  for (const c of allows) {
    it(`${c.id} [必放] → 零误报`, () => {
      const eng = prepare(c);
      const res = eng.commitEvents({ branchId: c.events[0]!.branchId, events: c.events });
      expect(res.ok, `${c.id} 必须 ok:true，实际=${res.hardConflicts.map((x) => x.code).join(',')}`).toBe(true);
      expect(res.hardConflicts, `${c.id} allow 用例不得有硬冲突`).toHaveLength(0);
    });
  }
});

describe('R2 整批原子性 / R9 预检一致 / R8 幂等', () => {
  it('G-1：冲突批次中"好事件"也不得写入（整批回滚）', () => {
    const g1 = GOLDEN_CASES.find((c) => c.id === 'G-1')!;
    const eng = prepare(g1);
    const before = eng.snapshotAt({ branchId: 'branch-main', timelineId: 'tl-main', at: 5 });
    const res = eng.commitEvents({ branchId: 'branch-main', events: g1.events });
    expect(res.ok).toBe(false);
    const after = eng.snapshotAt({ branchId: 'branch-main', timelineId: 'tl-main', at: 5 });
    expect(after).toEqual(before);
    expect(eng.entityHistory({ branchId: 'branch-main', entityId: 'char-a' })).toHaveLength(0);
  });

  it('G-3：precheck 与 commitEvents 的 code 集合一致，且 precheck 零写入', () => {
    const g3 = GOLDEN_CASES.find((c) => c.id === 'G-3')!;
    const eng = prepare(g3);
    const cmd = { branchId: 'branch-main', events: g3.events };
    const pre = eng.precheck(cmd);
    expect(pre.hardConflicts.map((x) => x.code)).toContain('H2_ILLEGAL_TRANSITION');
    expect(eng.entityHistory({ branchId: 'branch-main', entityId: 'char-hero' })).toHaveLength(0);
    const commit = eng.commitEvents(cmd);
    expect(new Set(commit.hardConflicts.map((x) => x.code))).toEqual(
      new Set(pre.hardConflicts.map((x) => x.code)),
    );
  });

  it('G-2：相同 contentHash 重复提交 → 去重放行，只写一次', () => {
    const g2 = GOLDEN_CASES.find((c) => c.id === 'G-2')!;
    const eng = prepare(g2);
    const res = eng.commitEvents({ branchId: 'branch-main', events: g2.events });
    expect(res.ok).toBe(true);
    expect(res.hardConflicts).toHaveLength(0);
    expect(eng.entityHistory({ branchId: 'branch-main', entityId: 'char-a' })).toHaveLength(1);
  });
});
