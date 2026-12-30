// @vitest-environment jsdom
/**
 * T4 · 世界地图（命令 + 适配器 + 岛 + 静态接线）测试。
 *
 * 覆盖：
 *  - commands/map：openAt（body.map-open + 读底图 + 叠节点链 mapDiffs + 人物落位）；close；
 *    addBlock/addPlace/moveBlock/movePlace/rename/remove（含有人时走确认）；
 *    undo/redo（隔离栈，≥50 上限）；校验问题进入 issues；读/写失败 error 不抛；
 *  - MapIsland：SVG 画布渲染 block/place/marker；点图元 → actions.select；点空白 → clearSelect；
 *    ＋区域/＋地点/撤销/重做/关闭/刷新；问题列表与空态/错误态；
 *  - 静态接线：index.html #reactMap；registry map 命令 + 岛 mount 一行；shell.css 地图样式；
 *    session.ts 地图层 ⌘Z 走 map.undo；WorldTreeIsland 时刻面板「看地图」入口。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapDef, TreeBranch, TreeNode } from '@novel/contracts';
import { act, cleanup, fireEvent, installDomStubs } from '../ui/test-utils';
import { createMapCommands } from '../shell/commands/map';
import { MapIsland, mountMap, type MapActions } from '../ui/features/map/MapIsland';
import { getMapUi, resetMapUi, setMapUi } from '../ui/features/map/map-store';
import { createLocalMapRepo, MAP_STORAGE_KEY } from '../data/map-store';
import { createLocalWorldTreeRepo, WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store';
import type { StorageLike } from '../data/style-card-store';
import { resetChrome } from '../ui/features/chrome/chrome-store';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('../ui/features/feedback/toast-bridge', () => ({ toast: vi.fn() }));
installDomStubs();

const REGISTRY = readFileSync('apps/dream-shell/src/shell/registry.js', 'utf8');
const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');
const SHELL_CSS = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');
const ISLAND_SRC = readFileSync('apps/dream-shell/src/ui/features/map/MapIsland.tsx', 'utf8');
const SESSION = readFileSync('apps/dream-shell/src/shell/session.ts', 'utf8');
const WT_SRC = readFileSync('apps/dream-shell/src/ui/features/worldtree/WorldTreeIsland.tsx', 'utf8');

function memStore(): StorageLike & { raw(k: string): string | null } {
  const data = new Map<string, string>();
  return {
    getItem: (k) => (data.has(k) ? (data.get(k) as string) : null),
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
    raw: (k) => (data.has(k) ? (data.get(k) as string) : null),
  };
}

function mapDef(over: Partial<MapDef> = {}): MapDef {
  return {
    id: 'map-world',
    workId: 'book1',
    worldId: 'default',
    width: 64,
    height: 64,
    coord: 'grid',
    blocks: [{ id: 'b1', name: '北境', x: 2, y: 2, w: 20, h: 14, kind: 'region' }],
    places: [{ id: 'p1', blockId: 'b1', name: '废弃实验室', x: 4, y: 4, w: 8, h: 6, kind: 'site', aliases: ['实验室B'] }],
    ...over,
  };
}

function branch(): TreeBranch {
  return { id: 'main', workId: 'book1', name: '主线', isMain: true, createdAt: '2026-12-30T00:00:00.000Z' };
}

const TREE_NODES: TreeNode[] = [
  {
    id: 'n0', branchId: 'main', parentId: null, tier: 'major', beat: '起点', p_refs: [], progress: 'planned',
    snapshot: {
      baseSnapshotId: null,
      delta: {
        entityDiffs: [
          { entityId: 'lin', entityType: 'character', attribute: 'name', value: '林澈' },
          { entityId: 'lin', entityType: 'character', attribute: 'locationId', value: 'p1' },
        ],
        mapDiffs: [{ op: 'add', placeId: 'p2', blockId: 'b1', patch: { name: '秘密房间', x: 14, y: 10, w: 6, h: 4, kind: 'room' } }],
      },
    },
    factRefs: [], createdBy: 'human', createdAt: '2026-12-30T00:00:00.000Z',
  },
  {
    id: 'n1', branchId: 'main', parentId: 'n0', tier: 'major', beat: '改名', p_refs: [], progress: 'planned',
    snapshot: {
      baseSnapshotId: null,
      delta: { entityDiffs: [], mapDiffs: [{ op: 'rename', placeId: 'p2', patch: { name: '密室' } }] },
    },
    factRefs: [], createdBy: 'human', createdAt: '2026-12-30T00:00:00.000Z',
  },
];

function makeCtx(over: Record<string, any> = {}) {
  return {
    commands: {
      shelf: { showEditorLayer: vi.fn(), getCurrentBookId: () => 'book1' },
      ...over,
    },
  };
}

function makeRepos(seed = true) {
  const mapStorage = memStore();
  if (seed) mapStorage.setItem(MAP_STORAGE_KEY, JSON.stringify({ book1: mapDef() }));
  const treeStorage = memStore();
  treeStorage.setItem(WORLD_TREE_STORAGE_KEY, JSON.stringify({ branches: [branch()], nodes: TREE_NODES }));
  return {
    mapRepo: createLocalMapRepo({ storage: mapStorage }),
    treeRepo: createLocalWorldTreeRepo({ storage: treeStorage }),
    mapStorage,
  };
}

let roots: Root[] = [];

function mountMapIsland(actions: MapActions): void {
  const box = document.createElement('div');
  document.body.appendChild(box);
  act(() => {
    const r = mountMap(box, { actions });
    if (r) roots.push(r);
  });
}

function mapActions(): MapActions & Record<string, ReturnType<typeof vi.fn>> {
  return {
    select: vi.fn(), clearSelect: vi.fn(), addBlock: vi.fn(), addPlace: vi.fn(),
    moveBlock: vi.fn(), movePlace: vi.fn(), rename: vi.fn(), remove: vi.fn(),
    undo: vi.fn(), redo: vi.fn(), refresh: vi.fn(), close: vi.fn(),
  } as unknown as MapActions & Record<string, ReturnType<typeof vi.fn>>;
}

beforeEach(() => {
  document.body.className = '';
  document.body.innerHTML = '';
  resetMapUi();
  resetChrome();
});

afterEach(() => {
  for (const r of roots) act(() => r.unmount());
  roots = [];
  cleanup();
  document.body.innerHTML = '';
});

/* ======================= commands/map ======================= */

describe('T4 · commands/map', () => {
  it('openAt：body.map-open + 读底图 + 叠节点链 mapDiffs + 人物落位（at 落点）', async () => {
    const { mapRepo, treeRepo } = makeRepos();
    const ctx = makeCtx();
    const map = createMapCommands(ctx as any, { repo: mapRepo, treeRepo, currentBookId: () => 'book1' });
    let ok = false;
    await act(async () => {
      ok = await map.openAt('n1');
    });
    expect(ok).toBe(true);
    expect(document.body.classList.contains('map-open')).toBe(true);
    const snap = getMapUi();
    expect(snap.open).toBe(true);
    expect(snap.atNodeId).toBe('n1');
    expect(snap.atLabel).toBe('N1');
    // 底图 p1 还在；n0 加 p2、n1 把 p2 改名成密室
    expect(snap.base!.places.map((p) => p.id)).toEqual(['p1']);
    expect(snap.map!.places.map((p) => `${p.id}:${p.name}`)).toEqual(['p1:废弃实验室', 'p2:密室']);
    // 林澈 locationId=p1 → 落在 p1 中心 (8,7)
    const lin = snap.people!.markers.find((m) => m.id === 'lin')!;
    expect(lin).toMatchObject({ placeId: 'p1', x: 8, y: 7 });
    expect(snap.atLabel).toBe('N1');
  });

  it('open()（无节点）：只看底图，不叠增量；close 还原 class', async () => {
    const { mapRepo, treeRepo } = makeRepos();
    const map = createMapCommands(makeCtx() as any, { repo: mapRepo, treeRepo, currentBookId: () => 'book1' });
    await act(async () => {
      await map.open();
    });
    expect(getMapUi().atNodeId).toBe('');
    expect(getMapUi().map!.places.map((p) => p.id)).toEqual(['p1']);
    expect(getMapUi().people!.markers).toEqual([]);
    map.close();
    expect(document.body.classList.contains('map-open')).toBe(false);
    expect(getMapUi().open).toBe(false);
  });

  it('addBlock / addPlace / moveBlock / movePlace / rename / remove：改 MapDef 并落库；校验问题上报', async () => {
    const { mapRepo, treeRepo, mapStorage } = makeRepos();
    const ctx = makeCtx();
    const map = createMapCommands(ctx as any, { repo: mapRepo, treeRepo, currentBookId: () => 'book1' });
    await act(async () => {
      await map.open();
    });
    let bid = '';
    await act(async () => {
      bid = await map.addBlock(30, 30, 12, 10, '南城');
    });
    expect(bid).toMatch(/^blk-/);
    expect(getMapUi().selectedKind).toBe('block');
    expect(getMapUi().selectedId).toBe(bid);
    expect(getMapUi().base!.blocks.map((b) => b.name)).toEqual(['北境', '南城']);
    // 越界夹回
    await act(async () => {
      await map.moveBlock(bid, { x: 999, y: -5 });
    });
    const moved = getMapUi().base!.blocks.find((b) => b.id === bid)!;
    expect(moved.x).toBe(64 - 12);
    expect(moved.y).toBe(0);
    // 落库（存储里也是最新）
    const saved = JSON.parse(mapStorage.raw(MAP_STORAGE_KEY)!);
    expect(saved.book1.blocks.some((b: any) => b.id === bid)).toBe(true);

    // 放地点（夹回所属 block）
    let pid = '';
    await act(async () => {
      pid = await map.addPlace('b1', 99, 99, 6, 4, '新地点');
    });
    const np = getMapUi().base!.places.find((p) => p.id === pid)!;
    expect(np).toMatchObject({ blockId: 'b1', x: 2 + 20 - 6, y: 2 + 14 - 4 });
    // 挪 + 改名 + 别名
    await act(async () => {
      await map.movePlace(pid, { x: 6, y: 6 });
      await map.rename('place', pid, '旧礼堂', ['礼堂', '大厅']);
    });
    expect(getMapUi().base!.places.find((p) => p.id === pid)).toMatchObject({ x: 6, y: 6, name: '旧礼堂', aliases: ['礼堂', '大厅'] });
    // 制造重叠 → issues 上报
    await act(async () => {
      await map.movePlace(pid, { x: 4, y: 4 });
    });
    expect(getMapUi().issues.some((i) => i.code === 'place-overlap')).toBe(true);
    // 删地点
    await act(async () => {
      await map.remove('place', pid);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(getMapUi().base!.places.some((p) => p.id === pid)).toBe(false);
  });

  it('删除有人地点：走 system.openConfirmDlg（N 人在此），确认才删', async () => {
    const { mapRepo, treeRepo } = makeRepos();
    const openConfirmDlg = vi.fn((_t: string, _d: string, cb: () => void) => cb());
    const ctx = makeCtx({ system: { openConfirmDlg } });
    const map = createMapCommands(ctx as any, { repo: mapRepo, treeRepo, currentBookId: () => 'book1' });
    await act(async () => {
      await map.openAt('n0'); // 林澈在 p1
    });
    expect(map.peopleAt('place', 'p1')).toBe(1);
    await act(async () => {
      map.remove('place', 'p1');
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(openConfirmDlg).toHaveBeenCalledTimes(1);
    expect(String(openConfirmDlg.mock.calls[0]![0])).toContain('1 人在此');
    expect(getMapUi().base!.places.some((p) => p.id === 'p1')).toBe(false);
  });

  it('undo/redo：地图自己的栈（≥50 步），与正文隔离；canUndo/canRedo 同步', async () => {
    const { mapRepo, treeRepo } = makeRepos();
    const map = createMapCommands(makeCtx() as any, { repo: mapRepo, treeRepo, currentBookId: () => 'book1' });
    await act(async () => {
      await map.open();
    });
    expect(getMapUi().canUndo).toBe(false);
    let bid = '';
    await act(async () => {
      bid = await map.addBlock(30, 30, 10, 8);
      await map.rename('block', bid, '第三块');
    });
    expect(getMapUi().base!.blocks).toHaveLength(2);
    expect(getMapUi().base!.blocks[1]!.name).toBe('第三块');
    expect(getMapUi().canUndo).toBe(true);
    await act(async () => {
      await map.undo();
    });
    expect(getMapUi().base!.blocks[1]!.name).toBe('区域 2');
    expect(getMapUi().canRedo).toBe(true);
    await act(async () => {
      await map.undo();
    });
    expect(getMapUi().base!.blocks).toHaveLength(1);
    expect(getMapUi().canUndo).toBe(false);
    await act(async () => {
      await map.redo();
    });
    expect(getMapUi().base!.blocks).toHaveLength(2);
    // 超过 50 步：最老的被挤掉，不爆
    for (let i = 0; i < 55; i++) {
      await act(async () => {
        await map.moveBlock('b1', { x: 2 + (i % 5) });
      });
    }
    expect(getMapUi().canUndo).toBe(true);
    let undos = 0;
    while (getMapUi().canUndo && undos < 60) {
      await act(async () => {
        await map.undo();
      });
      undos += 1;
    }
    expect(undos).toBe(50);
    expect(getMapUi().canUndo).toBe(false);
  });

  it('空仓：open 用 emptyMap 起底（64×64，无块无地点）；读失败 → error', async () => {
    const mapRepo = createLocalMapRepo({ storage: memStore() });
    const map = createMapCommands(makeCtx() as any, { repo: mapRepo, currentBookId: () => 'book1' });
    await act(async () => {
      await map.open();
    });
    expect(getMapUi().base!.width).toBe(64);
    expect(getMapUi().base!.blocks).toEqual([]);
    expect(getMapUi().error).toBe('');
    const bad = createMapCommands(makeCtx() as any, { repo: { getMap: async () => { throw new Error('x'); }, saveMap: async () => ({ ok: true }) }, currentBookId: () => 'book1' });
    await act(async () => {
      await bad.open();
    });
    expect(getMapUi().error).toBe('读取地图失败（存储不可用）');
  });

  it('reset：清 class、清快照', async () => {
    const { mapRepo } = makeRepos();
    const map = createMapCommands(makeCtx() as any, { repo: mapRepo, currentBookId: () => 'book1' });
    await act(async () => {
      await map.open();
    });
    map.reset();
    expect(document.body.classList.contains('map-open')).toBe(false);
    expect(getMapUi().open).toBe(false);
    expect(getMapUi().base).toBeNull();
  });
});

/* ======================= MapIsland ======================= */

describe('T4 · MapIsland', () => {
  function seedSnap(over: Record<string, any> = {}) {
    act(() => {
      setMapUi({
        open: true,
        base: mapDef(),
        map: mapDef({
          places: [
            { id: 'p1', blockId: 'b1', name: '废弃实验室', x: 4, y: 4, w: 8, h: 6, kind: 'site', aliases: [] },
            { id: 'p2', blockId: 'b1', name: '密室', x: 14, y: 10, w: 6, h: 4, kind: 'room', aliases: [] },
          ],
        }),
        people: {
          markers: [{ id: 'lin', name: '林澈', x: 8, y: 7, placeId: 'p1', state: 'at' }],
          traveling: [{ id: 'walk', name: '行人', x: 0, y: 0, placeId: '', state: 'traveling' }],
          unknown: [],
          absent: [{ id: 'gone', name: '已故', x: 0, y: 0, placeId: '', state: 'absent' }],
          byPlace: { p1: [{ id: 'lin', name: '林澈', x: 8, y: 7, placeId: 'p1', state: 'at' }] },
        },
        atNodeId: 'n1',
        atLabel: 'N1',
        issues: [],
        ...over,
      });
    });
  }

  it('渲染 SVG：block / place / marker 按快照出；点图元 → select；点空白 → clearSelect', () => {
    seedSnap();
    const actions = mapActions();
    mountMapIsland(actions);
    expect(document.querySelectorAll('[data-testid="mapBlock"]').length).toBe(1);
    expect(document.querySelectorAll('[data-testid="mapPlace"]').length).toBe(2);
    expect(document.querySelectorAll('[data-testid="mapMarker"]').length).toBe(1);
    expect(document.querySelector('[data-testid="mapStats"]')!.textContent).toContain('1 块 · 2 个地点 · 1 人在地图上 · N1 时刻');
    expect(document.querySelector('[data-testid="mapPeople"]')!.textContent).toContain('◐ 在途 · 行人');
    expect(document.querySelector('[data-testid="mapPeople"]')!.textContent).toContain('○ 不在场 · 已故');
    fireEvent.pointerDown(document.querySelector('[data-place-id="p2"]')!);
    expect(actions.select).toHaveBeenCalledWith('place', 'p2');
    fireEvent.pointerDown(document.querySelector('[data-block-id="b1"]')!);
    expect(actions.select).toHaveBeenCalledWith('block', 'b1');
    fireEvent.pointerDown(document.querySelector('.map-svg')!);
    expect(actions.clearSelect).toHaveBeenCalled();
  });

  it('工具条：＋区域 / ＋地点 / 刷新 / 关闭 → actions；空态与错误态', () => {
    seedSnap();
    const actions = mapActions();
    mountMapIsland(actions);
    fireEvent.click(document.querySelector('[data-testid="mapAddBlockBtn"]')!);
    expect(actions.addBlock).toHaveBeenCalled();
    fireEvent.click(document.querySelector('[data-testid="mapAddPlaceBtn"]')!);
    expect(actions.addPlace).toHaveBeenCalled();
    fireEvent.click(document.querySelector('[data-testid="mapRefreshBtn"]')!);
    expect(actions.refresh).toHaveBeenCalled();
    fireEvent.click(document.querySelector('[data-testid="mapCloseBtn"]')!);
    expect(actions.close).toHaveBeenCalled();
    // 选中 block 后属性面板出现
    act(() => {
      setMapUi({ selectedKind: 'block', selectedId: 'b1' });
    });
    expect(document.querySelector('[data-testid="mapProp"]')).not.toBeNull();
    fireEvent.click(document.querySelector('[data-testid="mapDeleteBtn"]')!);
    expect(actions.remove).toHaveBeenCalledWith('block', 'b1');

    // 空态
    act(() => {
      setMapUi({ map: mapDef({ blocks: [], places: [] }), base: mapDef({ blocks: [], places: [] }), issues: [], selectedKind: '', selectedId: '' });
    });
    expect(document.querySelector('[data-testid="mapEmpty"]')).not.toBeNull();
    // 错误态
    act(() => {
      setMapUi({ error: '读取地图失败（存储不可用）' });
    });
    expect(document.querySelector('[data-testid="mapError"]')).not.toBeNull();
    fireEvent.click(document.querySelector('[data-testid="mapError"] button')!);
  });

  it('校验问题内联列出（哪里错 + 怎么办）+ 问题图元带 bad 类', () => {
    seedSnap({ issues: [{ code: 'place-overlap', ids: ['p1', 'p2'], message: '地点「废弃实验室」与「密室」重叠，挪开一个。' }] });
    const actions = mapActions();
    mountMapIsland(actions);
    const box = document.querySelector('[data-testid="mapIssues"]')!;
    expect(box.textContent).toContain('挪开一个');
    expect(document.querySelectorAll('.map-place.bad').length).toBe(2);
  });
});

/* ======================= 静态接线 ======================= */

describe('T4 · 静态接线（index.html / registry / island / shell.css / session）', () => {
  it('index.html：reactMap 挂载点在；title=" 仍为 0 处', () => {
    expect(INDEX_HTML).toContain('id="reactMap"');
    expect(INDEX_HTML).not.toContain('title="');
  });

  it('registry.js：map 命令 + 岛 mount 一行；island actions 齐全', () => {
    expect(REGISTRY).toContain("import { createMapCommands } from './commands/map.ts';");
    expect(REGISTRY).toContain("import { mountMap } from '../ui/features/map/MapIsland.tsx';");
    expect(REGISTRY).toContain('var mapRepo = createLocalMapRepo();');
    expect(REGISTRY).toContain('createMapCommands(ctx, { repo: mapRepo, treeRepo: worldTreeRepo, currentBookId: commandsDeps.currentBookId');
    expect(REGISTRY).toContain("mountMap(document.getElementById('reactMap')");
    expect(REGISTRY).toContain('openMap: function (id) { return ctx.commands.map.openAt(id); },');
  });

  it('岛源码：SVG 画布（viewBox / pointer 事件 / 无第三方地图库）；动作全部走 actions', () => {
    expect(ISLAND_SRC).toContain('<svg');
    expect(ISLAND_SRC).toContain('viewBox=');
    expect(ISLAND_SRC).toContain('onPointerDown');
    expect(ISLAND_SRC).not.toContain('@dagrejs/dagre');
    expect(ISLAND_SRC).not.toContain('leaflet');
    expect(ISLAND_SRC).not.toContain('mapbox');
  });

  it('shell.css：地图层/画布/块/地点/标记/问题/手机样式在；不新增 layerStack 层', () => {
    expect(SHELL_CSS).toContain('.map-layer {');
    expect(SHELL_CSS).toContain('body.map-open .map-layer');
    expect(SHELL_CSS).toContain('.map-svg {');
    expect(SHELL_CSS).toContain('.map-place rect');
    expect(SHELL_CSS).toContain('.map-marker circle');
    expect(SHELL_CSS).toContain('.map-issues');
    expect(SHELL_CSS).toContain('@media (max-width: 767px)');
  });

  it('session.ts：地图层内 ⌘Z / ⌘⇧Z 走 map.undo / map.redo（与正文隔离）', () => {
    expect(SESSION).toContain("if (document.body.classList.contains('map-open')) { if (e.shiftKey) ctx.commands.map.redo(); else ctx.commands.map.undo(); return; }");
    expect(SESSION).toContain("if (mod && e.shiftKey && (e.key === 'z' || e.key === 'Z') && document.body.classList.contains('map-open')) { e.preventDefault(); ctx.commands.map.redo(); return; }");
  });

  it('WorldTreeIsland：时刻面板有「看地图」入口（openMap，可选）', () => {
    expect(WT_SRC).toContain('openMap?(nodeId: string): void;');
    expect(WT_SRC).toContain('data-testid="wtMapBtn"');
    expect(WT_SRC).toContain('actions.openMap!(moment.nodeId)');
  });
});
