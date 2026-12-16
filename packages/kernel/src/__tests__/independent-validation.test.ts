/**
 * 独立验证（fresh eyes）—— novel-qa-engineer，Task #16
 *
 * 目的：从契约与源码重新构造测试，独立证明 H1–H7 真的工作，并探测基线之外的缺口。
 * 独立性声明：本文件不 import golden-cases.ts，不复用其 E()/BASE。所有数据自行构造，
 *   使用不同的 projectId / branchId / timelineId / 实体名 / storyTime / contentHash，
 *   以区别于工程师与 QA 基线已有用例，避免"过同一批测试"的假象。
 *
 * 分组：
 *   A. 规格确认（严格断言，规格要求必须成立）
 *   B. 边界探针（严格断言）
 *   C. 缺口探测（预测当前实现行为并打印真实观测值，供报告判断，非规格断言）
 */
import { describe, it, expect } from 'vitest';
import { createKernel, InMemoryDomainEventBus } from '../index.js';
import type { ProposedEvent, MutationResult, HardConflictCode } from '@novel/contracts';

// ---------- 自造 fixture 基础设施（与 golden-cases 的 E()/BASE 完全独立）----------
const PROJ = 'iv-proj';           // independent-validation
const BR = 'iv-main';
const TL = 'iv-line-1';

let hashSeq = 1000;
/** 自造事件工厂：默认字段与 golden-cases 的 BASE 刻意不同 */
function ev(over: Partial<ProposedEvent> & { storyTime: number }): ProposedEvent {
  const h = `iv-h-${++hashSeq}`;
  return {
    projectId: PROJ,
    branchId: BR,
    timelineId: TL,
    type: 'assert',
    entityId: 'iv-actor',
    entityType: 'character',
    attribute: 'location',
    value: 'iv-room',
    valid: { from: over.storyTime, to: null },
    source: 'test',
    contentHash: h,
    ...over,
  };
}

interface Scope { b: string; t: string }
function kernelWith(entityIds: string[], scopes: Scope[] = [{ b: BR, t: TL }]) {
  const k = createKernel();
  for (const s of scopes) {
    k.world.registerTimeline({ projectId: PROJ, branchId: s.b, timelineId: s.t });
    for (const id of entityIds) {
      k.world.registerEntity({ projectId: PROJ, branchId: s.b, timelineId: s.t, entityId: id });
    }
  }
  return k;
}
const codes = (r: MutationResult): HardConflictCode[] => r.hardConflicts.map((c) => c.code);

// =====================================================================
// A. 规格确认：H3 alive 默认 true 的漏报保险（最高优先级）
// =====================================================================
describe('A 规格确认：出生时序 + alive 默认 true', () => {
  it('A1 跨实体 requires 引用尚未出生的实体 -> 必须 H5_TIME_MONOTONICITY（复验本轮修复的漏报）', () => {
    const k = kernelWith(['iv-observer', 'iv-infant']);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({
          id: 'iv-obs-5', storyTime: 5, entityId: 'iv-observer',
          requires: [{ entityId: 'iv-infant', attribute: 'alive', op: 'eq', value: true }],
        }),
        ev({ id: 'iv-birth-20', storyTime: 20, type: 'birth', entityId: 'iv-infant',
             entityType: 'character', attribute: 'alive', value: true }),
      ],
    });
    console.log('[A1] ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(false);
    expect(codes(r)).toContain('H5_TIME_MONOTONICITY');
    const c = r.hardConflicts.find((x) => x.code === 'H5_TIME_MONOTONICITY')!;
    expect(c.evidence.eventIds).toEqual(['iv-birth-20', 'iv-obs-5']);
  });

  it('A2 反向：先出生(t=0)、后引用(t=10) -> 必须放行', () => {
    const k = kernelWith(['iv-observer', 'iv-infant']);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-birth-0', storyTime: 0, type: 'birth', entityId: 'iv-infant',
             entityType: 'character', attribute: 'alive', value: true }),
        ev({ id: 'iv-obs-10', storyTime: 10, entityId: 'iv-observer',
             requires: [{ entityId: 'iv-infant', attribute: 'alive', op: 'eq', value: true }] }),
      ],
    });
    console.log('[A2] ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(true);
    expect(r.hardConflicts).toEqual([]);
  });

  it('A3 requires 一个永远不存在的非 alive 属性 eq true -> 必须 H3_PRECONDITION（确认非 alive 无默认值兜底）', () => {
    const k = kernelWith(['iv-observer', 'iv-shieldless']);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-obs-7', storyTime: 7, entityId: 'iv-observer',
             requires: [{ entityId: 'iv-shieldless', attribute: 'magic_shield', op: 'eq', value: true }] }),
      ],
    });
    console.log('[A3] ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(false);
    expect(codes(r)).toContain('H3_PRECONDITION');
    expect(codes(r)).not.toContain('H7_DANGLING_REF'); // 实体已注册，不应被 H7 干扰
  });

  it('A4 历史 requires 已写入、本次才补 birth -> 仍须拦截（回归防护）', () => {
    const k = kernelWith(['iv-observer', 'iv-infant']);
    const first = k.world.commitEvents({
      branchId: BR,
      events: [ev({ id: 'iv-obs-3', storyTime: 3, entityId: 'iv-observer',
        requires: [{ entityId: 'iv-infant', attribute: 'alive', op: 'eq', value: true }] })],
    });
    console.log('[A4-first] ok=', first.ok, 'codes=', codes(first));
    expect(first.ok).toBe(true); // 无 birth 时 alive 默认 true
    const second = k.world.commitEvents({
      branchId: BR,
      events: [ev({ id: 'iv-birth-20b', storyTime: 20, type: 'birth', entityId: 'iv-infant',
        entityType: 'character', attribute: 'alive', value: true })],
    });
    console.log('[A4-second] ok=', second.ok, 'codes=', codes(second));
    expect(second.ok).toBe(false);
    expect(codes(second)).toContain('H5_TIME_MONOTONICITY');
  });

  it('A5 跨 branch 的 birth 不应干扰本分支引用 -> 放行', () => {
    const k = kernelWith(['iv-observer', 'iv-infant'], [{ b: BR, t: TL }, { b: 'iv-fork', t: TL }]);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-obs-5b', storyTime: 5, branchId: BR, entityId: 'iv-observer',
             requires: [{ entityId: 'iv-infant', attribute: 'alive', op: 'eq', value: true }] }),
        ev({ id: 'iv-birth-20c', storyTime: 20, branchId: 'iv-fork', type: 'birth',
             entityId: 'iv-infant', entityType: 'character', attribute: 'alive', value: true }),
      ],
    });
    console.log('[A5] ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(true);
    expect(r.hardConflicts).toEqual([]);
  });
});

// =====================================================================
// B. 边界探针（严格断言）
// =====================================================================
describe('B 边界探针', () => {
  it('B1 半开区间端点相等 [0,10)/[10,20) 不同值 -> 无 H1', () => {
    const k = kernelWith(['iv-blade']);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-b1a', storyTime: 0, entityId: 'iv-blade', entityType: 'item',
             value: 'shelf', valid: { from: 0, to: 10 } }),
        ev({ id: 'iv-b1b', storyTime: 10, entityId: 'iv-blade', entityType: 'item',
             value: 'hand', valid: { from: 10, to: 20 } }),
      ],
    });
    console.log('[B1] ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(true);
    expect(r.hardConflicts).toEqual([]);
  });

  it('B2 同刻不同 hash(值不同) -> 仅 H1_DUPLICATE_AT，不叠加 H1_OVERLAP', () => {
    const k = kernelWith(['iv-blade']);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-b2a', storyTime: 11, entityId: 'iv-blade', entityType: 'item',
             value: 'A', contentHash: 'iv-dup-h1' }),
        ev({ id: 'iv-b2b', storyTime: 11, entityId: 'iv-blade', entityType: 'item',
             value: 'B', contentHash: 'iv-dup-h2' }),
      ],
    });
    console.log('[B2] ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(['H1_DUPLICATE_AT']);
  });

  it('B3 owner 唯一属性重叠 -> 只报 H6，不叠加 H1', () => {
    const k = kernelWith(['iv-blade']);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-b3a', storyTime: 3, entityId: 'iv-blade', entityType: 'item',
             attribute: 'owner', value: 'alice', valid: { from: 3, to: 18 } }),
        ev({ id: 'iv-b3b', storyTime: 9, entityId: 'iv-blade', entityType: 'item',
             attribute: 'owner', value: 'bob', valid: { from: 9, to: 25 } }),
      ],
    });
    console.log('[B3] ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(['H6_UNIQUENESS']);
  });

  it('B4 跨 branch 同名实体互不冲突 -> 放行', () => {
    const k = kernelWith(['iv-blade'], [{ b: 'iv-bA', t: TL }, { b: 'iv-bB', t: TL }]);
    const r = k.world.commitEvents({
      branchId: 'iv-bA',
      events: [
        ev({ id: 'iv-b4a', storyTime: 5, branchId: 'iv-bA', entityId: 'iv-blade',
             entityType: 'item', value: 'A', valid: { from: 5, to: 30 } }),
        ev({ id: 'iv-b4b', storyTime: 5, branchId: 'iv-bB', entityId: 'iv-blade',
             entityType: 'item', value: 'B', valid: { from: 5, to: 30 } }),
      ],
    });
    console.log('[B4] ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(true);
    expect(r.hardConflicts).toEqual([]);
  });

  it('B5 跨 timeline 同名实体互不冲突 -> 放行', () => {
    const k = kernelWith(['iv-blade'], [{ b: BR, t: 'iv-tA' }, { b: BR, t: 'iv-tB' }]);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-b5a', storyTime: 5, timelineId: 'iv-tA', entityId: 'iv-blade',
             entityType: 'item', value: 'A', valid: { from: 5, to: 30 } }),
        ev({ id: 'iv-b5b', storyTime: 5, timelineId: 'iv-tB', entityId: 'iv-blade',
             entityType: 'item', value: 'B', valid: { from: 5, to: 30 } }),
      ],
    });
    console.log('[B5] ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(true);
    expect(r.hardConflicts).toEqual([]);
  });

  it('B6 批次原子性：一批含 1 个冲突事件 -> 用 snapshotAt 证明好事件也不落库', () => {
    const k = kernelWith(['iv-good', 'iv-bad']);
    // 先落库 iv-bad 的基线状态 [0,20)
    k.world.commitEvents({
      branchId: BR,
      events: [ev({ id: 'iv-b6base', storyTime: 0, entityId: 'iv-bad',
                    value: 'original', valid: { from: 0, to: 20 } })],
    });
    // 再提交 [好事件(iv-good), 坏事件(iv-bad 与基线重叠)]
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-b6good', storyTime: 15, entityId: 'iv-good', value: 'should-not-persist' }),
        ev({ id: 'iv-b6bad', storyTime: 10, entityId: 'iv-bad', value: 'clash',
             valid: { from: 10, to: 30 } }),
      ],
    });
    console.log('[B6] ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(false);
    const snap = k.world.snapshotAt({ branchId: BR, timelineId: TL, at: 15 });
    const goodAt15 = snap.characters.filter((s) => s.entityId === 'iv-good');
    const badClashAt15 = snap.characters.filter((s) => s.entityId === 'iv-bad' && s.value === 'clash');
    console.log('[B6] goodAt15=', goodAt15.length, 'badClashAt15=', badClashAt15.length);
    expect(goodAt15.length).toBe(0);      // 好事件整批回滚
    expect(badClashAt15.length).toBe(0);  // 坏事件也未落库
  });

  it('B7 幂等：相同 contentHash 重复提交 -> ok:true 且事件总线 size 不增', () => {
    const bus = new InMemoryDomainEventBus();
    const k = createKernel({ bus });
    k.world.registerTimeline({ projectId: PROJ, branchId: BR, timelineId: TL });
    k.world.registerEntity({ projectId: PROJ, branchId: BR, timelineId: TL, entityId: 'iv-idem' });
    const batch = [ev({ id: 'iv-idem-1', storyTime: 4, entityId: 'iv-idem',
                        value: 'once', contentHash: 'iv-idem-hash' })];
    const r1 = k.world.commitEvents({ branchId: BR, events: batch });
    const sizeAfter1 = bus.size;
    const r2 = k.world.commitEvents({ branchId: BR, events: batch });
    const sizeAfter2 = bus.size;
    console.log('[B7] r1.ok=', r1.ok, 'r2.ok=', r2.ok, 'sizeAfter1=', sizeAfter1, 'sizeAfter2=', sizeAfter2);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(sizeAfter2).toBe(sizeAfter1); // 第二次未产生 WORLD_EVENTS_COMMITTED
  });

  it('B8 事件总线 since 回放：只回放指定 id 之后的事件', () => {
    const bus = new InMemoryDomainEventBus();
    const mkDevt = (id: string) => ({ id, type: 'iv-type', at: '2026-01-01T00:00:00.000Z',
      projectId: PROJ, traceId: `tr-${id}`, payload: {} });
    bus.publish(mkDevt('iv-d1'));
    bus.publish(mkDevt('iv-d2'));
    bus.publish(mkDevt('iv-d3'));
    const seen: string[] = [];
    bus.subscribe([], (e) => seen.push(e.id), { since: 'iv-d1' });
    console.log('[B8] seen=', JSON.stringify(seen), 'size=', bus.size);
    expect(seen).toEqual(['iv-d2', 'iv-d3']);
    expect(bus.size).toBe(3);
  });

  it('B9 H4/H7 区分：cause 悬空 -> H7；cause 存在但不早于结果 -> H4', () => {
    const k = kernelWith(['iv-src', 'iv-dst']);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-cause-missing', storyTime: 12, entityId: 'iv-dst', causeEventIds: ['iv-no-such'] }),
        ev({ id: 'iv-cause-invert', storyTime: 6, entityId: 'iv-src', contentHash: 'iv-c-inv' }),
        ev({ id: 'iv-effect', storyTime: 5, entityId: 'iv-dst', causeEventIds: ['iv-cause-invert'] }),
      ],
    });
    console.log('[B9] ok=', r.ok, 'codes=', codes(r));
    expect(codes(r)).toContain('H7_DANGLING_REF');
    expect(codes(r)).toContain('H4_CAUSAL_INVERSION');
  });
});

// =====================================================================
// C. 缺口探测（预测当前实现行为，打印真实值；用于报告判断，非"规格应然"断言）
// =====================================================================
describe('C 缺口探测（观测真实行为）', () => {
  it('C1【核心判断】无 birth 的实体被 requires alive eq true 引用 -> 观测是否放行', () => {
    const k = kernelWith(['iv-observer', 'iv-ancient']); // iv-ancient 无任何 birth 事件
    const r = k.world.commitEvents({
      branchId: BR,
      events: [ev({ id: 'iv-anc-5', storyTime: 5, entityId: 'iv-observer',
        requires: [{ entityId: 'iv-ancient', attribute: 'alive', op: 'eq', value: true }] })],
    });
    // 预测：无 birth -> H5-birth 不触发；alive 未覆盖 -> 默认 true -> H3 不报 -> 放行
    console.log('[C1] 无birth实体+requires alive -> ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(true);
    expect(codes(r)).toEqual([]);
  });

  it('C2 同刻同值不同 hash -> 观测是否漏报 H1_DUPLICATE_AT', () => {
    const k = kernelWith(['iv-blade']);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-c2a', storyTime: 21, entityId: 'iv-blade', entityType: 'item',
             value: 'same', contentHash: 'iv-c2-h1' }),
        ev({ id: 'iv-c2b', storyTime: 21, entityId: 'iv-blade', entityType: 'item',
             value: 'same', contentHash: 'iv-c2-h2' }),
      ],
    });
    // 预测：valueEq(same,same)=true -> continue -> 不报任何 H1
    console.log('[C2] 同刻同值不同hash -> ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(true);
    expect(codes(r)).toEqual([]);
  });

  it('C3 progress=destroyed 后恢复 -> 观测 H2 是否触发（非 alive 终止态）', () => {
    const k = kernelWith(['iv-blade']);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-c3a', storyTime: 3, entityId: 'iv-blade', entityType: 'item',
             attribute: 'progress', value: 'destroyed', valid: { from: 3, to: 9 } }),
        ev({ id: 'iv-c3b', storyTime: 9, entityId: 'iv-blade', entityType: 'item',
             attribute: 'progress', value: 'in_repair', valid: { from: 9, to: null } }),
      ],
    });
    // 预测：H2 门控 group.some(isTerminal) 成立 -> destroyed@t3 后有非终止@t9 -> H2
    console.log('[C3] destroyed->in_repair -> ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(false);
    expect(codes(r)).toContain('H2_ILLEGAL_TRANSITION');
  });

  it('C4 precheck 与 commit 对同一批返回一致 code（R9）', () => {
    const k = kernelWith(['iv-blade']);
    const batch = [
      ev({ id: 'iv-c4a', storyTime: 3, entityId: 'iv-blade', entityType: 'item',
           value: 'left', valid: { from: 3, to: 12 } }),
      ev({ id: 'iv-c4b', storyTime: 8, entityId: 'iv-blade', entityType: 'item',
           value: 'right', valid: { from: 8, to: 20 } }),
    ];
    const pre = k.world.precheck({ branchId: BR, events: batch });
    const com = k.world.commitEvents({ branchId: BR, events: batch });
    console.log('[C4] pre=', codes(pre), 'commit=', codes(com));
    expect(codes(pre)).toEqual(codes(com));
    expect(codes(pre)).toContain('H1_OVERLAP');
  });

  it('C5 作用域不一致（预注册 line-1、事件用 line-9）-> 观测 H7（证明隔离是调用方责任）', () => {
    const k = kernelWith(['iv-actor']); // 只注册了 iv-line-1
    const r = k.world.commitEvents({
      branchId: BR,
      events: [ev({ id: 'iv-c5', storyTime: 2, timelineId: 'iv-line-9', entityId: 'iv-actor' })],
    });
    // 预测：timeline 未注册 -> H7_DANGLING_REF（干扰项，非守门员 bug）
    console.log('[C5] 作用域不一致 -> ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(false);
    expect(codes(r)).toContain('H7_DANGLING_REF');
  });

  it('C6 跨 timeline 的 birth 不干扰 requires（作用域隔离）', () => {
    const k = kernelWith(['iv-observer', 'iv-infant'], [{ b: BR, t: 'iv-tX' }, { b: BR, t: 'iv-tY' }]);
    const r = k.world.commitEvents({
      branchId: BR,
      events: [
        ev({ id: 'iv-c6obs', storyTime: 5, timelineId: 'iv-tX', entityId: 'iv-observer',
             requires: [{ entityId: 'iv-infant', attribute: 'alive', op: 'eq', value: true }] }),
        ev({ id: 'iv-c6birth', storyTime: 20, timelineId: 'iv-tY', type: 'birth',
             entityId: 'iv-infant', entityType: 'character', attribute: 'alive', value: true }),
      ],
    });
    console.log('[C6] 跨timeline birth -> ok=', r.ok, 'codes=', codes(r));
    expect(r.ok).toBe(true);
    expect(r.hardConflicts).toEqual([]);
  });
});
