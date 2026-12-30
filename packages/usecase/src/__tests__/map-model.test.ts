/**
 * 世界地图 · 纯函数模型（T4 §12.5.1–12.5.6）测试。
 * 覆盖：emptyMap；applyMapDelta（add/move/rename、已有改、未知 op 跳过、不改入参）；
 * placeOf 4 态；validateMap（重叠/越界/不在所属 block/上限）；snapToGrid/clampRect；
 * buildMapPeople（落点/多人环形/未知/在途/离场）。
 */
import { describe, expect, it } from 'vitest';
import type { EntityState, MapDef, NodeMapDiff, StateValue } from '@novel/contracts';
import {
  MAP_DEFAULT_SIZE,
  applyMapDelta,
  buildMapPeople,
  clampRect,
  emptyMap,
  placeCenter,
  placeContains,
  placeOf,
  rectsOverlap,
  snapToGrid,
  validateMap,
} from '../map/model.js';

function block(id: string, x: number, y: number, w = 16, h = 12, over: Partial<MapDef['blocks'][number]> = {}) {
  return { id, name: id, x, y, w, h, kind: 'region' as const, ...over };
}

function place(id: string, blockId: string, x: number, y: number, w = 6, h = 4, over: Partial<MapDef['places'][number]> = {}) {
  return { id, blockId, name: id, x, y, w, h, kind: 'site' as const, aliases: [], ...over };
}

function mapWith(over: Partial<MapDef> = {}): MapDef {
  return {
    id: 'map-world',
    workId: 'book1',
    worldId: 'default',
    width: 64,
    height: 64,
    coord: 'grid',
    blocks: [block('b1', 2, 2)],
    places: [place('p1', 'b1', 4, 4)],
    ...over,
  };
}

function cs(entityId: string, attribute: string, value: StateValue): EntityState {
  return {
    id: `${entityId}:${attribute}`,
    projectId: 'book1',
    branchId: 'main',
    timelineId: 'main',
    entityId,
    entityType: 'character',
    attribute,
    value,
    valid: { from: 0, to: null },
    sourceEventId: 'n0',
    storyTime: 0,
    contentHash: 'h',
  };
}

describe('emptyMap / placeCenter / placeContains / rectsOverlap / snapToGrid / clampRect', () => {
  it('emptyMap：默认 64×64 网格、无块无地点、kind=world', () => {
    const m = emptyMap('book1');
    expect(m.workId).toBe('book1');
    expect(m.width).toBe(MAP_DEFAULT_SIZE);
    expect(m.height).toBe(MAP_DEFAULT_SIZE);
    expect(m.coord).toBe('grid');
    expect(m.blocks).toEqual([]);
    expect(m.places).toEqual([]);
    expect(m.kind).toBe('world');
    expect(emptyMap('').workId).toBe('local');
  });

  it('placeCenter 是矩形中心；placeContains 含边界、不含外面', () => {
    expect(placeCenter({ x: 4, y: 4, w: 6, h: 4 })).toEqual({ x: 7, y: 6 });
    expect(placeContains({ x: 4, y: 4, w: 6, h: 4 }, 4, 4)).toBe(true);
    expect(placeContains({ x: 4, y: 4, w: 6, h: 4 }, 10, 8)).toBe(true);
    expect(placeContains({ x: 4, y: 4, w: 6, h: 4 }, 10.1, 8)).toBe(false);
  });

  it('rectsOverlap：正面积交集才算，贴边不算', () => {
    expect(rectsOverlap({ x: 0, y: 0, w: 4, h: 4 }, { x: 3, y: 3, w: 4, h: 4 })).toBe(true);
    expect(rectsOverlap({ x: 0, y: 0, w: 4, h: 4 }, { x: 4, y: 0, w: 4, h: 4 })).toBe(false);
  });

  it('snapToGrid 取整到格；clampRect 夹回图内并保最少 1', () => {
    expect(snapToGrid(3.4)).toBe(3);
    expect(snapToGrid(3.5)).toBe(4);
    expect(snapToGrid(5, 2)).toBe(6);
    expect(clampRect({ x: 60, y: -2, w: 8, h: 4 }, 64, 64)).toEqual({ x: 56, y: 0, w: 8, h: 4 });
    expect(clampRect({ x: 0, y: 0, w: 0, h: 0 }, 64, 64)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(clampRect({ x: 0, y: 0, w: 99, h: 99 }, 64, 64)).toEqual({ x: 0, y: 0, w: 64, h: 64 });
  });
});

describe('applyMapDelta', () => {
  it('不修改入参：叠加 add/move/rename 返回新图', () => {
    const base = mapWith({ places: [] });
    const diffs: NodeMapDiff[] = [
      { op: 'add', placeId: 'p1', blockId: 'b1', patch: { name: '实验室', x: 4, y: 4, w: 6, h: 4, kind: 'room' } },
      { op: 'move', placeId: 'p1', patch: { x: 8, y: 6 } },
      { op: 'rename', placeId: 'p1', patch: { name: '废弃实验室', aliases: ['实验室B'] } },
    ];
    const out = applyMapDelta(base, diffs);
    expect(base.places).toEqual([]);
    expect(out.places).toHaveLength(1);
    expect(out.places[0]).toMatchObject({ id: 'p1', blockId: 'b1', name: '废弃实验室', x: 8, y: 6, w: 6, h: 4, kind: 'room', aliases: ['实验室B'] });
  });

  it('add 已有 placeId → 视为改；空 diffs / 未知 op / 缺 placeId 跳过', () => {
    const base = mapWith();
    const out = applyMapDelta(base, [
      { op: 'add', placeId: 'p1', patch: { name: '改名', w: 8 } },
      { op: 'bogus' as any, placeId: 'p1', patch: { name: '不该改' } },
      { op: 'move', patch: { x: 9 } },
    ]);
    expect(out.places).toHaveLength(1);
    expect(out.places[0]!.name).toBe('改名');
    expect(out.places[0]!.w).toBe(8);
    expect(out.places[0]!.x).toBe(4);
    expect(applyMapDelta(base, [])).toEqual(base);
  });

  it('move 到不存在的 place 跳过；move 可换 blockId', () => {
    const base = mapWith({ blocks: [block('b1', 2, 2), block('b2', 20, 2)] });
    const a = applyMapDelta(base, [{ op: 'move', placeId: 'nope', patch: { x: 1 } }]);
    expect(a.places[0]!.x).toBe(4);
    const b = applyMapDelta(base, [{ op: 'move', placeId: 'p1', blockId: 'b2', patch: { x: 22, y: 4 } }]);
    expect(b.places[0]).toMatchObject({ blockId: 'b2', x: 22, y: 4 });
  });

  it('rename 只改 name/aliases；空名忽略', () => {
    const base = mapWith();
    const a = applyMapDelta(base, [{ op: 'rename', placeId: 'p1', patch: { name: '   ', aliases: ['a', '', ' b '] } }]);
    expect(a.places[0]!.name).toBe('p1');
    expect(a.places[0]!.aliases).toEqual(['a', 'b']);
    const b = applyMapDelta(base, [{ op: 'rename', placeId: 'p1', patch: { name: '新名', aliases: ['x', 'y'] } }]);
    expect(b.places[0]).toMatchObject({ name: '新名', aliases: ['x', 'y'] });
  });
});

describe('placeOf（4 态）', () => {
  it('字符串 / locationId / location / placeId → at；where=traveling/unknown/absent 保留状态', () => {
    expect(placeOf('p1')).toEqual({ state: 'at', placeId: 'p1' });
    expect(placeOf({ locationId: 'p2' })).toEqual({ state: 'at', placeId: 'p2' });
    expect(placeOf({ location: 'p3' })).toEqual({ state: 'at', placeId: 'p3' });
    expect(placeOf({ id: 'p4' })).toEqual({ state: 'at', placeId: 'p4' });
    expect(placeOf({ where: 'traveling', locationId: 'p1' })).toEqual({ state: 'traveling', placeId: '' });
    expect(placeOf({ where: 'unknown' })).toEqual({ state: 'unknown', placeId: '' });
    expect(placeOf({ where: 'absent' })).toEqual({ state: 'absent', placeId: '' });
    expect(placeOf(null)).toEqual({ state: 'none', placeId: '' });
    expect(placeOf('   ')).toEqual({ state: 'none', placeId: '' });
    expect(placeOf({})).toEqual({ state: 'none', placeId: '' });
  });
});

describe('validateMap', () => {
  it('合法的图没有问题', () => {
    expect(validateMap(mapWith())).toEqual([]);
  });

  it('block 重叠 / 越界 / place 重叠 / 不在所属 block / 越界', () => {
    const m = mapWith({
      blocks: [block('b1', 2, 2), block('b2', 10, 2), block('b3', 60, 60)],
      places: [
        place('p1', 'b1', 4, 4),
        place('p2', 'b1', 6, 4), // 与 p1 重叠
        place('p3', 'ghost', 20, 20), // 不在任何 block
        place('p4', 'b1', 14, 4), // 超出 b1（b1.x+w=18，p4.x+w=20）
      ],
    });
    const codes = validateMap(m).map((x) => x.code);
    expect(codes).toContain('block-overlap');
    expect(codes).toContain('block-out-of-map');
    expect(codes).toContain('place-overlap');
    expect(codes).toContain('place-out-of-block');
    const msgs = validateMap(m).map((x) => x.message).join('\n');
    expect(msgs).toContain('区域「b1」与「b2」重叠');
    expect(msgs).toContain('把'); // 哪里错 + 怎么办
  });

  it('place 超出地图边界单独报 place-out-of-map', () => {
    const m = mapWith({
      blocks: [block('b1', 58, 58, 6, 6)], // b1 本身越界（58+6=64 合法；改 60,60 才能越）
      places: [],
    });
    m.blocks = [block('b1', 60, 60, 8, 8)];
    m.places = [place('p1', 'b1', 60, 60, 8, 8)];
    const codes = validateMap(m).map((c) => c.code);
    expect(codes).toContain('block-out-of-map');
    expect(codes).toContain('place-out-of-map');
  });

  it('超上限（block > 60）报 too-many-blocks', () => {
    const blocks = Array.from({ length: 61 }, (_, i) => block('b' + i, 0, 0, 1, 1));
    const m = mapWith({ blocks, places: [] });
    expect(validateMap(m).some((x) => x.code === 'too-many-blocks')).toBe(true);
  });
});

describe('buildMapPeople', () => {
  it('at 且命中 Place → 落中心；不在 Place / 没记 / 未知 → unknown；在途/离场 → 各自名单', () => {
    const m = mapWith({ places: [place('p1', 'b1', 4, 4, 6, 4)] }); // 中心 (7,6)
    const states: EntityState[] = [
      cs('lin', 'name', '林澈'),
      cs('lin', 'locationId', 'p1'),
      cs('green', 'name', '阿绿'),
      cs('green', 'locationId', 'p-missing'),
      cs('ghost', 'name', '无名'),
      cs('ghost', 'where', 'unknown'),
      cs('walk', 'name', '行人'),
      cs('walk', 'where', 'traveling'),
      cs('gone', 'name', '已故'),
      cs('gone', 'where', 'absent'),
    ];
    const v = buildMapPeople(m, states);
    expect(v.markers.map((x) => x.id)).toEqual(['lin']);
    expect(v.markers[0]).toMatchObject({ x: 7, y: 6, placeId: 'p1', state: 'at', name: '林澈' });
    expect(v.byPlace['p1']).toHaveLength(1);
    expect(v.unknown.map((x) => x.id).sort()).toEqual(['ghost', 'green']);
    expect(v.traveling.map((x) => x.id)).toEqual(['walk']);
    expect(v.absent.map((x) => x.id)).toEqual(['gone']);
  });

  it('同一 Place 多人时围绕中心环形排布（不重叠且仍在区域内）', () => {
    const m = mapWith({ places: [place('p1', 'b1', 4, 4, 12, 10)] }); // 中心 (10,9)
    const states = ['a', 'b', 'c'].flatMap((id) => [cs(id, 'name', id.toUpperCase()), cs(id, 'locationId', 'p1')]);
    const v = buildMapPeople(m, states);
    expect(v.markers).toHaveLength(3);
    const pts = v.markers.map((x) => ({ x: x.x, y: x.y }));
    const dist = (i: number, j: number) => Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y);
    expect(dist(0, 1)).toBeGreaterThan(0.5);
    expect(dist(1, 2)).toBeGreaterThan(0.5);
    expect(dist(0,2)).toBeGreaterThan(0.5);
    for (const p of pts) {
      expect(placeContains({ x: 4, y: 4, w: 12, h: 10 }, p.x, p.y)).toBe(true);
    }
    expect(v.byPlace['p1']).toHaveLength(3);
  });

  it('空角色 → 空结果（不抛）', () => {
    const v = buildMapPeople(mapWith(), []);
    expect(v).toEqual({ markers: [], traveling: [], unknown: [], absent: [], byPlace: {} });
  });
});
