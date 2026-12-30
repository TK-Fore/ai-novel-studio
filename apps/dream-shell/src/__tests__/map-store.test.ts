/**
 * T4 · 本地地图仓适配器（createLocalMapRepo）测试。
 * 覆盖：空仓 getMap → null；saveMap → getMap 回读；按书隔离；脏数据跳过（非法块/地点）；
 * 非法 saveMap → ok:false 且不写入；坏 JSON 从空仓重来不抛。
 */
import { describe, expect, it } from 'vitest';
import type { MapDef } from '@novel/contracts';
import { createLocalMapRepo, isSavableMap, MAP_STORAGE_KEY } from '../data/map-store';
import type { StorageLike } from '../data/style-card-store';

function memStore(seed?: string): StorageLike & { dump(): string | null } {
  const data = new Map<string, string>();
  if (seed !== undefined) data.set(MAP_STORAGE_KEY, seed);
  return {
    getItem: (k) => (data.has(k) ? (data.get(k) as string) : null),
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
    dump: () => (data.has(MAP_STORAGE_KEY) ? (data.get(MAP_STORAGE_KEY) as string) : null),
  };
}

function map(over: Partial<MapDef> = {}): MapDef {
  return {
    id: 'map-world',
    workId: 'book1',
    worldId: 'default',
    width: 64,
    height: 64,
    coord: 'grid',
    blocks: [{ id: 'b1', name: '城', x: 2, y: 2, w: 16, h: 12, kind: 'region' }],
    places: [{ id: 'p1', blockId: 'b1', name: '广场', x: 4, y: 4, w: 6, h: 4, kind: 'site', aliases: ['中心广场'] }],
    ...over,
  };
}

describe('createLocalMapRepo', () => {
  it('空仓 getMap → null；saveMap 后回读同形；按书隔离', async () => {
    const repo = createLocalMapRepo({ storage: memStore() });
    expect(await repo.getMap('book1')).toBeNull();
    expect(await repo.saveMap(map())).toEqual({ ok: true });
    const got = await repo.getMap('book1');
    expect(got).toEqual(map());
    expect(await repo.getMap('book2')).toBeNull();
    await repo.saveMap(map({ workId: 'book2', id: 'map-b2', blocks: [], places: [] }));
    expect((await repo.getMap('book2'))!.id).toBe('map-b2');
    expect((await repo.getMap('book1'))!.blocks).toHaveLength(1);
  });

  it('isSavableMap：形状非法 → ok:false 且不写入', async () => {
    const store = memStore();
    const repo = createLocalMapRepo({ storage: store });
    expect(isSavableMap(map())).toBe(true);
    expect(isSavableMap({ ...map(), width: 0 })).toBe(false);
    expect(isSavableMap({ ...map(), coord: 'hex' })).toBe(false);
    expect(isSavableMap({ ...map(), blocks: 'x' })).toBe(false);
    expect(await repo.saveMap({ ...map(), width: 0 } as any)).toEqual({ ok: false });
    expect(store.dump()).toBeNull();
  });

  it('脏数据逐条跳过：非法块/地点被丢弃，合法保留', async () => {
    const raw = JSON.stringify({
      book1: {
        ...map(),
        blocks: [
          { id: 'b1', name: '城', x: 2, y: 2, w: 16, h: 12, kind: 'region' },
          { id: '', name: 'x', x: 0, y: 0, w: 1, h: 1, kind: 'region' }, // 缺 id
          { id: 'b2', name: '坏', x: 0, y: 0, w: 0, h: 1, kind: 'region' }, // w<=0
          { id: 'b3', name: '怪', x: 0, y: 0, w: 1, h: 1, kind: 'lava' }, // 未知 kind
        ],
        places: [
          { id: 'p1', blockId: 'b1', name: '广场', x: 4, y: 4, w: 6, h: 4, kind: 'site', aliases: ['中心', 3] },
          { id: 'p2', blockId: 'b1', name: '坏', x: 4, y: 4, w: 6, h: 4, kind: 'pool', aliases: [] }, // 未知 kind
          { id: 'p3', blockId: 'b1', name: '坏2', x: 4, y: 4, w: 6, h: 4, kind: 'site', aliases: 'x' }, // aliases 非数组
        ],
      },
    });
    const store = memStore(raw);
    const repo = createLocalMapRepo({ storage: store });
    const got = (await repo.getMap('book1'))!;
    expect(got.blocks.map((b) => b.id)).toEqual(['b1']);
    expect(got.places.map((p) => p.id)).toEqual(['p1']);
    expect(got.places[0]!.aliases).toEqual(['中心']);
  });

  it('坏 JSON / 读失败 → 不抛（getMap 返回 null）', async () => {
    const repo = createLocalMapRepo({ storage: memStore('{not json') });
    expect(await repo.getMap('book1')).toBeNull();
    const throwing: StorageLike = {
      getItem: () => { throw new Error('boom'); },
      setItem: () => { throw new Error('boom'); },
    };
    const r2 = createLocalMapRepo({ storage: throwing });
    expect(await r2.getMap('book1')).toBeNull();
    expect(await r2.saveMap(map())).toEqual({ ok: false });
  });
});
