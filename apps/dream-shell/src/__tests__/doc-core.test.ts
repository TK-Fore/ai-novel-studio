/**
 * Phase 0 地基：无头文档核心 doc-core / event bus / headless ctx 的单测。
 * 断言口径：纯数据进出、零 DOM、revision 单调、tx 合并、commit 乐观并发、subscribe 通知。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ConflictError, createDocCore, type Doc } from '../shell/core/doc-core.js';
import { createHeadlessCtx } from '../shell/core/ctx.js';
import { createEventBus } from '../shell/core/events.js';
import { createUndoStack, undoOnce } from '../ui/services/undo.js';

function mkDoc(id: string, texts: string[]): Doc {
  return { id, title: '章 ' + id, paras: texts.map((t, i) => ({ id: `${id}p${i}`, text: t, ai: false })) };
}

function mkCore(opts: { undo?: boolean } = {}) {
  const undoStack = createUndoStack();
  const docs = [mkDoc('d1', ['一段', '二段']), mkDoc('d2', ['另一章'])];
  const core = createDocCore({ docs, activeId: 'd1', undoStack });
  void opts;
  return { core, undoStack };
}

describe('doc-core · 段落读写', () => {
  it('insertPara / replacePara / removePara 改数据并返回 ChangeSet', () => {
    const { core } = mkCore();
    const ins = core.insertPara('d1', 1, { id: 'px', text: '插入', ai: true });
    expect(ins).toMatchObject({ docId: 'd1', kind: 'insert', revision: core.revision });
    expect(core.getDoc('d1')!.paras.map((p) => p.id)).toEqual(['d1p0', 'px', 'd1p1']);

    const rep = core.replacePara('d1', 'px', '改写后', { ai: false });
    expect(rep.kind).toBe('replace');
    expect(core.getDoc('d1')!.paras.find((p) => p.id === 'px')).toEqual({ id: 'px', text: '改写后', ai: false });

    // 不改 ai 时沿用旧值
    core.replacePara('d1', 'px', '再改');
    expect(core.getDoc('d1')!.paras.find((p) => p.id === 'px')!.ai).toBe(false);

    const rm = core.removePara('d1', 'px');
    expect(rm.kind).toBe('remove');
    expect(core.getDoc('d1')!.paras.map((p) => p.id)).toEqual(['d1p0', 'd1p1']);
  });

  it('insertPara 越界夹到两端；找不到 doc 抛错；找不到 para 是 noop 不涨 revision', () => {
    const { core } = mkCore();
    core.insertPara('d1', 99, { id: 'pz', text: '尾部', ai: false });
    expect(core.getDoc('d1')!.paras.at(-1)!.id).toBe('pz');
    core.insertPara('d1', -5, { id: 'p0', text: '头部', ai: false });
    expect(core.getDoc('d1')!.paras[0]!.id).toBe('p0');

    const rev = core.revision;
    expect(() => core.insertPara('nope', 0, { id: 'q', text: 'x', ai: false })).toThrow();
    expect(core.replacePara('d1', 'missing', 'x').kind).toBe('noop');
    expect(core.removePara('d1', 'missing').kind).toBe('noop');
    expect(core.revision).toBe(rev);
  });

  it('revision 单调：每次成功写入严格 +1', () => {
    const { core } = mkCore();
    expect(core.revision).toBe(0);
    const revs = [
      core.setActiveDoc('d2').revision,
      core.setActiveDoc('d1').revision,
      core.setTitle('d1', '新标题').revision,
      core.setParas('d1', [{ id: 'a', text: 'a', ai: false }]).revision,
      core.addDoc(mkDoc('d3', ['三章']), true).revision,
    ];
    expect(revs).toEqual([1, 2, 3, 4, 5]);
    for (let i = 1; i < revs.length; i += 1) expect(revs[i]!).toBeGreaterThan(revs[i - 1]!);
  });

  it('等值写入是 noop：不涨 revision、不发通知（syncActiveFromDom 每 800ms 回写同一份 DOM）', () => {
    const { core } = mkCore();
    const calls: number[] = [];
    core.subscribe((e) => calls.push(e.revision));

    const same = core.setParas('d1', [
      { id: 'd1p0', text: '一段', ai: false },
      { id: 'd1p1', text: '二段', ai: false },
    ]);
    expect(same.kind).toBe('noop');
    expect(core.setTitle('d1', '章 d1').kind).toBe('noop');
    expect(core.setActiveDoc('d1').kind).toBe('noop');
    expect(core.replacePara('d1', 'd1p0', '一段').kind).toBe('noop');
    expect(core.revision).toBe(0);
    expect(calls).toEqual([]);

    // ai 标记变了就不算等值
    core.setParas('d1', [
      { id: 'd1p0', text: '一段', ai: true },
      { id: 'd1p1', text: '二段', ai: false },
    ]);
    expect(core.revision).toBe(1);
  });

  it('注入 state：docs / activeId 读写的就是调用方那一个对象（多书镜像共享引用）', () => {
    const state = { docs: [mkDoc('d1', ['a'])], activeId: 'd1' };
    const core = createDocCore({ state });
    core.setTitle('d1', '改名');
    expect(state.docs[0]!.title).toBe('改名');

    const shared = [mkDoc('d2', ['b'])];
    core.replaceDocs(shared, 'd2');
    expect(state.docs).toBe(shared); // 引用不复制
    expect(state.activeId).toBe('d2');
  });

  it('setActiveDoc / addDoc / replaceDocs / restoreDoc / getActiveDoc', () => {
    const { core } = mkCore();
    expect(core.getActiveId()).toBe('d1');
    expect(core.getActiveDoc()!.id).toBe('d1');

    core.setActiveDoc('d2');
    expect(core.getActiveDoc()!.id).toBe('d2');

    core.addDoc(mkDoc('d9', ['新增']), true);
    expect(core.getActiveId()).toBe('d9');
    expect(core.getDocs().map((d) => d.id)).toEqual(['d1', 'd2', 'd9']);

    const nextDocs = [mkDoc('dx', ['换书'])];
    core.replaceDocs(nextDocs, 'dx');
    expect(core.getDocs()).toBe(nextDocs); // 引用不复制：多书镜像靠同一数组
    expect(core.getActiveId()).toBe('dx');

    core.restoreDoc('dx', '旧标题', [{ id: 'r1', text: '恢复段', ai: false }]);
    expect(core.getDoc('dx')).toMatchObject({ title: '旧标题', paras: [{ id: 'r1', text: '恢复段', ai: false }] });
  });
});

describe('doc-core · 事务 / 并发 / 订阅', () => {
  it('tx：多次写入只涨 1 次 revision、只发 1 次通知，undoStack 只压 1 条且能还原', () => {
    const { core, undoStack } = mkCore();
    const events: Array<{ revision: number; reason: string; kind: string | undefined }> = [];
    core.subscribe((e) => events.push({ revision: e.revision, reason: e.reason, kind: e.change?.kind }));

    const before = core.getDoc('d1')!.paras.map((p) => p.text);
    core.tx('applyCandidate', () => {
      core.replacePara('d1', 'd1p0', '改一');
      core.insertPara('d1', 0, { id: 'new', text: '插入', ai: true });
      core.removePara('d1', 'd1p1');
    });

    expect(core.revision).toBe(1);
    expect(events).toEqual([{ revision: 1, reason: 'tx:applyCandidate', kind: 'batch' }]);
    expect(undoStack.size()).toBe(1);

    const ok = undoOnce(undoStack, (id) => core.getDoc(id), (snap, target) => {
      target.title = snap.title;
      target.paras = snap.paras as typeof target.paras;
    });
    expect(ok).toBe(true);
    expect(core.getDoc('d1')!.paras.map((p) => p.text)).toEqual(before);
  });

  it('tx：fn 抛错时异常冒泡、不涨 revision、不发通知', () => {
    const { core } = mkCore();
    const calls: number[] = [];
    core.subscribe((e) => calls.push(e.revision));
    expect(() => core.tx('boom', () => {
      core.setTitle('d1', '半途');
      throw new Error('失败');
    })).toThrow('失败');
    expect(core.revision).toBe(0);
    expect(calls).toEqual([]);
    // 内层写入仍在（与原 pushUndo 语义一致：快照已压、状态可能改）
    expect(core.getDoc('d1')!.title).toBe('半途');
  });

  it('tx({ undo: false }) 不压快照（调用方自己按原时序 pushUndo）', () => {
    const { core, undoStack } = mkCore();
    core.tx('manual', () => core.setTitle('d1', '手写快照'), { undo: false });
    expect(undoStack.size()).toBe(0);
    expect(core.revision).toBe(1);
  });

  it('commit：revision 相符才执行；不符抛 ConflictError（带 expected / actual）', () => {
    const { core } = mkCore();
    const rev0 = core.revision;
    core.commit(rev0, () => core.replacePara('d1', 'd1p0', 'Agent 写入'));
    expect(core.revision).toBe(rev0 + 1);

    let caught: unknown;
    try {
      core.commit(rev0, () => core.replacePara('d1', 'd1p0', '过期提案'));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ConflictError);
    expect((caught as ConflictError).expected).toBe(rev0);
    expect((caught as ConflictError).actual).toBe(rev0 + 1);
    expect(core.getDoc('d1')!.paras[0]!.text).toBe('Agent 写入'); // 绝不静默覆盖
  });

  it('subscribe：写法同步通知（revision / reason / change），取消订阅后不再收', () => {
    const { core } = mkCore();
    const got: Array<[number, string, string | undefined]> = [];
    const off = core.subscribe((e) => got.push([e.revision, e.reason, e.change?.kind]));
    core.setTitle('d1', 'T');
    expect(got).toEqual([[1, 'setTitle', 'title']]);
    off();
    core.setTitle('d1', 'T2');
    expect(got).toHaveLength(1);
    expect(core.revision).toBe(2);
  });
});

describe('event bus 与无头 ctx', () => {
  it('event bus：on / emit / count，取消订阅幂等，单个监听者抛错不影响其他', () => {
    const bus = createEventBus();
    const seen: unknown[] = [];
    const off1 = bus.on('doc-changed', (p) => { throw new Error('bad listener'); });
    bus.on('doc-changed', (p) => seen.push(p));
    bus.emit('doc-changed', { revision: 1 });
    expect(seen).toEqual([{ revision: 1 }]);
    expect(bus.count('doc-changed')).toBe(2);
    off1();
    off1();
    expect(bus.count('doc-changed')).toBe(1);
    bus.emit('nobody', {});
  });

  it('无头 ctx：只有 doc + bus，isMobile 恒 false，可直接当 Agent 入口写文档', () => {
    const ctx = createHeadlessCtx(createDocCore({ docs: [mkDoc('d1', ['a'])], activeId: 'd1' }));
    expect(ctx.env.isMobile()).toBe(false);
    expect(ctx.dom).toEqual({});
    expect(ctx.commands).toEqual({});
    const seen: number[] = [];
    ctx.bus.on('doc-changed', () => seen.push(ctx.doc.revision));
    ctx.doc.setParas('d1', [{ id: 'a', text: 'b', ai: true }]);
    expect(seen).toEqual([1]);
    expect(ctx.doc.getActiveDoc()!.paras[0]!.text).toBe('b');
  });

  it('doc-core.ts 零 DOM：源码不出现 document / window / $( / documentElement', () => {
    const src = readFileSync(new URL('../shell/core/doc-core.ts', import.meta.url), 'utf8');
    // 剥注释后检查（注释里可以提 DOM 字样）
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    expect(code).not.toMatch(/(?<![\w$.])document\b/);
    expect(code).not.toMatch(/(?<![\w$.])window\b/);
    expect(code).not.toContain('documentElement');
    expect(code).not.toMatch(/[$]\s*\(/);
  });
});
