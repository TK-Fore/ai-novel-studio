/**
 * 世界事件仓（adapter：WorldEventRepo 本地实现）+ 壳体命令 `commands/world.ts` 的行为测试。
 *
 * 覆盖：
 *  - append-only + 按 id/contentHash 幂等；`list` 按 scope 过滤；
 *  - 脏数据/坏 JSON/存储抛错不抛异常（读 → []，写 → write-failed）；
 *  - commands/world：addEvent 校验失败不写、成功写 + 刷新快照（计数 / tick / 最近事件）；
 *    跨书/跨 branch 隔离；`snapshotAt` 给 T1 总览/关系网读快照。
 */
import { describe, expect, it, vi } from 'vitest';
import type { WorldEvent } from '@novel/contracts';
import { normalizeWorldEvent } from '@novel/usecase';
import { createLocalWorldEventRepo, WORLD_EVENT_STORAGE_KEY } from '../data/world-event-store';
import { createWorldCommands } from '../shell/commands/world';
import { getWorldUi, resetWorldUi } from '../ui/features/world/world-store';
import type { StorageLike } from '../data/style-card-store';

const SCOPE = { projectId: 'book-1', branchId: 'main', timelineId: 'T1' };

function memStore(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => (data.has(k) ? (data.get(k) as string) : null),
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

function mk(over: Record<string, unknown> = {}): WorldEvent {
  return normalizeWorldEvent({
    projectId: SCOPE.projectId,
    branchId: SCOPE.branchId,
    timelineId: SCOPE.timelineId,
    storyTime: 1,
    type: 'state_set',
    entityId: 'linche',
    entityType: 'character',
    attribute: 'name',
    value: '林澈',
    ...over,
  });
}

function makeCommands(over: { bookId?: string; storage?: StorageLike } = {}) {
  const repo = createLocalWorldEventRepo({ storage: over.storage ?? memStore() });
  const ctx: any = { commands: {} };
  const world = createWorldCommands(ctx, {
    repo,
    currentBookId: () => over.bookId ?? 'book-1',
    now: () => '2026-12-29T00:00:00.000Z',
  });
  return { world, repo, ctx };
}

describe('createLocalWorldEventRepo（WorldEventRepo 本地实现）', () => {
  it('append → list 读回；按 projectId/branchId/timelineId 过滤', async () => {
    const repo = createLocalWorldEventRepo({ storage: memStore() });
    const a = mk();
    const b = mk({ branchId: 'alt', entityId: 'x' });
    const c = mk({ projectId: 'book-2', entityId: 'y' });
    const r = await repo.append([a, b, c]);
    expect(r).toEqual({ ok: true, appended: 3 });
    expect((await repo.list(SCOPE)).map((e) => e.id)).toEqual([a.id]);
    expect((await repo.list({ branchId: 'alt' })).map((e) => e.id)).toEqual([b.id]);
    expect((await repo.list({})).length).toBe(3);
  });

  it('幂等：同 id / 同 contentHash 再追加是 no-op（appended=0）', async () => {
    const repo = createLocalWorldEventRepo({ storage: memStore() });
    const a = mk();
    await repo.append([a]);
    expect(await repo.append([a])).toEqual({ ok: true, appended: 0 });
    const sameContent = mk({ id: 'other-id' }); // 同内容不同显式 id → contentHash 相同
    expect(sameContent.contentHash).toBe(a.contentHash);
    expect(await repo.append([sameContent])).toEqual({ ok: true, appended: 0 });
    expect((await repo.list(SCOPE)).length).toBe(1);
  });

  it('脏数据 / 坏 JSON 不抛：读 → []（或丢弃坏行），写仍可用', async () => {
    const st = memStore();
    const repo = createLocalWorldEventRepo({ storage: st });
    st.setItem(WORLD_EVENT_STORAGE_KEY, '{not json');
    expect(await repo.list(SCOPE)).toEqual([]);
    expect(await repo.append([mk()])).toEqual({ ok: true, appended: 1 });
    // 混入脏行：只留合法事件
    st.setItem(WORLD_EVENT_STORAGE_KEY, JSON.stringify([{ id: 'bad' }, mk({ entityId: 'key', entityType: 'item' })]));
    const rows = await repo.list(SCOPE);
    expect(rows.map((e) => e.entityId)).toEqual(['key']);
  });

  it('存储抛错：读 → []，写 → write-failed（不往上抛）', async () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    const repo = createLocalWorldEventRepo({ storage: broken });
    expect(await repo.list(SCOPE)).toEqual([]);
    expect(await repo.append([mk()])).toEqual({ ok: false, code: 'write-failed' });
  });

  it('键名是 ai-novel-studio:world-events-v1（与既有键不重叠）', () => {
    expect(WORLD_EVENT_STORAGE_KEY).toBe('ai-novel-studio:world-events-v1');
    const st = memStore();
    const repo = createLocalWorldEventRepo({ storage: st });
    void repo.append([mk()]);
    expect(st.data.has(WORLD_EVENT_STORAGE_KEY)).toBe(true);
  });
});

describe('commands/world（录入 + 刷新 + 快照读）', () => {
  it('addEvent：合法草稿 → 落事件 + 刷新快照（计数 / tick / 事件列表）', async () => {
    resetWorldUi();
    const { world } = makeCommands();
    const r = await world.addEvent({ entityId: 'linche', entityType: 'character', attribute: 'name', value: '林澈', storyTime: '3', type: 'state_set' });
    expect(r.ok).toBe(true);
    const ui = getWorldUi();
    expect(ui.scope).toEqual(SCOPE);
    expect(ui.events).toHaveLength(1);
    expect(ui.tick).toBe(3);
    expect(ui.counts).toEqual({ characters: 1, items: 0, locations: 0, factions: 0, plots: 0, rules: 0 });
    expect(ui.error).toBe('');
    // 记录时间由命令层注入（now）
    expect(ui.events[0]!.recordedAt).toBe('2026-12-29T00:00:00.000Z');
    expect(ui.events[0]!.id).toBe(ui.events[0]!.contentHash);
  });

  it('addEvent：非法草稿不写入、不抛（返回 ok:false + 原因）', async () => {
    resetWorldUi();
    const { world, repo } = makeCommands();
    const r = await world.addEvent({ entityId: '', entityType: 'character', attribute: 'name', value: 'x', storyTime: '1', type: 'state_set' });
    expect(r.ok).toBe(false);
    expect(r.message).toBeTruthy();
    expect(await repo.list(SCOPE)).toHaveLength(0);
  });

  it('重复提交同一条事件 → 幂等（事件数不涨）', async () => {
    resetWorldUi();
    const { world } = makeCommands();
    const draft = { entityId: 'linche', entityType: 'character', attribute: 'name', value: '林澈', storyTime: '3', type: 'state_set' };
    await world.addEvent(draft);
    await world.addEvent(draft);
    expect(getWorldUi().events).toHaveLength(1);
  });

  it('同实体多属性才计数 1 个；不同实体计数累加；tick = 最大 storyTime', async () => {
    resetWorldUi();
    const { world } = makeCommands();
    await world.addEvent({ entityId: 'linche', entityType: 'character', attribute: 'name', value: '林澈', storyTime: '1', type: 'state_set' });
    await world.addEvent({ entityId: 'linche', entityType: 'character', attribute: 'alive', value: 'true', storyTime: '5', type: 'state_set' });
    await world.addEvent({ entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche', storyTime: '2', type: 'state_set' });
    const ui = getWorldUi();
    expect(ui.counts.characters).toBe(1);
    expect(ui.counts.items).toBe(1);
    expect(ui.tick).toBe(5);
  });

  it('跨书隔离：项目 A 的事件不进项目 B 的快照；snapshotAt 返回物化快照', async () => {
    resetWorldUi();
    const st = memStore();
    const repo = createLocalWorldEventRepo({ storage: st });
    const ctx: any = { commands: {} };
    let book = 'book-1';
    const world = createWorldCommands(ctx, { repo, currentBookId: () => book, now: () => '2026-12-29T00:00:00.000Z' });
    await world.addEvent({ entityId: 'linche', entityType: 'character', attribute: 'name', value: '林澈', storyTime: '1', type: 'state_set' });
    const snapA = await world.snapshotAt();
    expect(snapA.characters.map((e) => e.entityId)).toEqual(['linche']);
    book = 'book-2';
    expect((await world.snapshotAt()).characters).toEqual([]);
    await world.addEvent({ entityId: 'shen', entityType: 'character', attribute: 'name', value: '沈', storyTime: '2', type: 'state_set' });
    expect((await world.snapshotAt()).characters.map((e) => e.entityId)).toEqual(['shen']);
    // 回到 A：A 的快照还在、类型是 character
    book = 'book-1';
    expect((await world.snapshotAt()).characters.map((e) => e.entityId)).toEqual(['linche']);
  });

  it('repo.list 抛错时 refresh 走错误态但不抛', async () => {
    resetWorldUi();
    const ctx: any = { commands: {} };
    const world = createWorldCommands(ctx, {
      repo: {
        append: vi.fn(async () => ({ ok: true as const, appended: 1 })),
        list: vi.fn(async () => {
          throw new Error('boom');
        }),
      },
      currentBookId: () => 'book-1',
    });
    const r = await world.refresh();
    expect(r.events).toEqual([]);
    expect(getWorldUi().error).toBeTruthy();
  });
});
