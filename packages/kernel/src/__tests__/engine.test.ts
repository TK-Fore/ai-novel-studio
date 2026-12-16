/**
 * 补充单测：snapshotAt 时序查询、事务原子性、DomainEventBus 过滤/回放/退订、
 * 作用域隔离、overlaps 端点语义。
 */

import { describe, it, expect } from 'vitest';
import { WorldStateEngine } from '../world-state-engine.js';
import { InMemoryUnitOfWork } from '../unit-of-work.js';
import { InMemoryDomainEventBus } from '../domain-event-bus.js';
import { overlaps } from '../hard-constraint-engine.js';
import { E } from './golden-cases.js';
import type { DomainEvent } from '@novel/contracts';

const registerScope = (eng: WorldStateEngine, events: ReturnType<typeof E>[]): void => {
  for (const e of events) {
    eng.registerTimeline({ projectId: e.projectId, branchId: e.branchId, timelineId: e.timelineId });
    eng.registerEntity({ projectId: e.projectId, branchId: e.branchId, timelineId: e.timelineId, entityId: e.entityId });
  }
};

describe('overlaps 半开区间端点语义', () => {
  it('from == 前一个 to 不重叠；to=null 按 +∞', () => {
    expect(overlaps({ from: 10, to: 20 }, { from: 20, to: 40 })).toBe(false);
    expect(overlaps({ from: 10, to: 30 }, { from: 20, to: 40 })).toBe(true);
    expect(overlaps({ from: 5, to: null }, { from: 12, to: 20 })).toBe(true);
    expect(overlaps({ from: 5, to: 10 }, { from: 10, to: null })).toBe(false);
  });
});

describe('snapshotAt 时序查询（valid.from <= at < valid.to）', () => {
  it('按 entityType 分组，端点右开，跨 branch/timeline 隔离', () => {
    const eng = new WorldStateEngine();
    const events = [
      E({ id: 'a', contentHash: 'a', entityId: 'hero', entityType: 'character', attribute: 'location', value: 'A', storyTime: 0, valid: { from: 0, to: 10 } }),
      E({ id: 'b', contentHash: 'b', entityId: 'hero', entityType: 'character', attribute: 'location', value: 'B', storyTime: 10, valid: { from: 10, to: null } }),
      E({ id: 'c', contentHash: 'c', entityId: 'sword', entityType: 'item', attribute: 'owner', value: 'hero', storyTime: 3, valid: { from: 3, to: null } }),
    ];
    registerScope(eng, events);
    expect(eng.commitEvents({ branchId: 'branch-main', events })).toEqual(
      expect.objectContaining({ ok: true }),
    );

    const at5 = eng.snapshotAt({ branchId: 'branch-main', timelineId: 'tl-main', at: 5 });
    expect(at5.characters).toHaveLength(1);
    expect(at5.characters[0]!.value).toBe('A');
    expect(at5.items).toHaveLength(1);

    const at10 = eng.snapshotAt({ branchId: 'branch-main', timelineId: 'tl-main', at: 10 });
    expect(at10.characters[0]!.value).toBe('B'); // at==from 生效
    expect(at5.characters[0]!.value).toBe('A');

    const at20 = eng.snapshotAt({ branchId: 'branch-main', timelineId: 'tl-main', at: 20 });
    expect(at20.characters[0]!.value).toBe('B');

    const other = eng.snapshotAt({ branchId: 'branch-alt', timelineId: 'tl-main', at: 5 });
    expect(other.characters).toHaveLength(0); // 跨 branch 隔离
  });

  it('at == to 时失效（右开）', () => {
    const eng = new WorldStateEngine();
    const events = [E({ id: 'x', contentHash: 'x', entityId: 'p', attribute: 'location', value: 'L', storyTime: 0, valid: { from: 0, to: 10 } })];
    registerScope(eng, events);
    eng.commitEvents({ branchId: 'branch-main', events });
    expect(eng.snapshotAt({ branchId: 'branch-main', timelineId: 'tl-main', at: 10 }).characters).toHaveLength(0);
    expect(eng.snapshotAt({ branchId: 'branch-main', timelineId: 'tl-main', at: 9 }).characters).toHaveLength(1);
  });
});

describe('UnitOfWork 事务原子性', () => {
  it('fn 抛错 → 整体回滚，store 不变', () => {
    const uow = new InMemoryUnitOfWork();
    const seed = E({ id: 'seed', contentHash: 'seed' });
    uow.transaction((tx) => {
      tx.appendEvent({ ...seed, id: 'kept', contentHash: 'kept' } as never);
    });
    const baseline = uow.snapshot().events.length;
    expect(() =>
      uow.transaction((tx) => {
        tx.appendEvent({ ...seed, id: 'tmp', contentHash: 'tmp' } as never);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(uow.snapshot().events.length).toBe(baseline);
    expect(uow.snapshot().events.some((e) => e.id === 'tmp')).toBe(false);
  });
});

describe('DomainEventBus', () => {
  const mk = (id: string, type: string): DomainEvent => ({
    id, type, at: '2026-01-01T00:00:00.000Z', projectId: 'p', traceId: id, payload: {},
  });

  it('按类型过滤 + since 回放 + 退订', () => {
    const bus = new InMemoryDomainEventBus();
    bus.publish(mk('e1', 'A'));
    bus.publish(mk('e2', 'B'));
    bus.publish(mk('e3', 'A'));

    const seen: string[] = [];
    const off = bus.subscribe(['A'], (e) => seen.push(e.id));
    expect(seen).toEqual(['e1', 'e3']); // 回放历史并按类型过滤

    bus.publish(mk('e4', 'A'));
    expect(seen).toEqual(['e1', 'e3', 'e4']); // 未来事件

    off();
    bus.publish(mk('e5', 'A'));
    expect(seen).not.toContain('e5'); // 退订生效

    const after: string[] = [];
    bus.subscribe(['A'], (e) => after.push(e.id), { since: 'e2' });
    expect(after).toEqual(['e3', 'e4', 'e5']); // 从 e2 之后回放
  });
});

describe('内核零 UI 依赖（源码静态检查）', () => {
  it('kernel 源码不得出现 React/CSS/DOM 引用', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dir = path.resolve(process.cwd(), 'packages/kernel/src');
    const files = fs.readdirSync(dir, { recursive: true }) as string[];
    const src = files.filter((f) => f.endsWith('.ts') && !f.includes('__tests__'));
    for (const f of src) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      expect(text, `${f} 含 UI 依赖`).not.toMatch(/from ['"]react|document\.|window\.|\.css['"]/);
    }
  });
});
