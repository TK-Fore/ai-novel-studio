// @vitest-environment jsdom
/**
 * v1.2 切片测试：推演改名（FR-13.1）、场景摘要进 prompt（D12）、
 * 节点时刻地图编辑写 delta.mapDiffs（FR-12 未接环 2）、改地名三选、推演节点形态（FR-13.2）。
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { act, installDomStubs } from '../ui/test-utils';
import { createMapCommands } from '../shell/commands/map';
import { createInferenceCommands, parseCandidates, seedNodeCandidates } from '../shell/commands/inference';
import { getMapUi, resetMapUi } from '../ui/features/map/map-store';
import { createLocalMapRepo, MAP_STORAGE_KEY } from '../data/map-store';
import { createLocalWorldTreeRepo, WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store';
import { createRoot, type Root } from 'react-dom/client';
import { DreamIsland } from '../ui/features/dream/DreamIsland';
import type { StorageLike } from '../data/style-card-store';

vi.mock('../ui/features/feedback/toast-bridge', () => ({ toast: vi.fn() }));
vi.mock('../shell/model-settings', () => ({ getActiveAdapter: () => null }));
installDomStubs();

const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');
const ISLAND_SRC = readFileSync('apps/dream-shell/src/ui/features/map/MapIsland.tsx', 'utf8');
const GHOST_SRC = readFileSync('apps/dream-shell/src/shell/commands/ghost.ts', 'utf8');
const REGISTRY = readFileSync('apps/dream-shell/src/shell/registry.js', 'utf8');

function memStore(): StorageLike & { raw(k: string): string | null } {
  const data = new Map<string, string>();
  return {
    getItem: (k) => (data.has(k) ? (data.get(k) as string) : null),
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
    raw: (k) => (data.has(k) ? (data.get(k) as string) : null),
  };
}

function mapDef(): any {
  return {
    id: 'map-world', workId: 'book1', worldId: 'default', width: 64, height: 64, coord: 'grid',
    blocks: [{ id: 'b1', name: '北境', x: 2, y: 2, w: 20, h: 14, kind: 'region' }],
    places: [{ id: 'p1', blockId: 'b1', name: '渡口', x: 4, y: 4, w: 8, h: 6, kind: 'site', aliases: ['旧渡'] }],
  };
}

function branch(): TreeBranch {
  return { id: 'main', workId: 'book1', name: '主线', isMain: true, createdAt: '2026-12-30T00:00:00.000Z' };
}

function node(id: string, parentId: string | null, beat: string, createdAt: string): TreeNode {
  return {
    id, branchId: 'main', parentId, tier: 'major', beat, p_refs: [], progress: 'planned',
    snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
    factRefs: [], createdBy: 'human', createdAt,
  };
}

const TREE_NODES: TreeNode[] = [
  node('n0', null, '起点', '2026-12-30T00:00:00.000Z'),
  node('n1', 'n0', '他到渡口', '2026-12-30T01:00:00.000Z'),
];

function seedTree(storage: StorageLike): void {
  storage.setItem(WORLD_TREE_STORAGE_KEY, JSON.stringify({ branches: [branch()], nodes: TREE_NODES }));
}

function mapCtx(over: Record<string, any> = {}): any {
  const docs = [
    { id: 'd1', title: '第一章', paras: [{ id: 'pp1', text: '他走到渡口，看渡口的船。' }, { id: 'pp2', text: '旧渡那边没人。' }] },
    { id: 'd2', title: '第二章', paras: [{ id: 'pp3', text: '没有提到。' }] },
  ];
  return {
    commands: { shelf: { showEditorLayer: vi.fn() }, ...over },
    doc: {
      getDocs: () => docs,
      getActiveId: () => 'd1',
    },
    ...over,
  };
}

function makeMapSuite(nodeId = '') {
  const mapStorage = memStore();
  mapStorage.setItem(MAP_STORAGE_KEY, JSON.stringify({ book1: mapDef() }));
  const treeStorage = memStore();
  seedTree(treeStorage);
  const treeRepo = createLocalWorldTreeRepo({ storage: treeStorage });
  const mapRepo = createLocalMapRepo({ storage: mapStorage });
  const ctx = mapCtx();
  const map = createMapCommands(ctx, { repo: mapRepo, treeRepo, currentBookId: () => 'book1' });
  return { map, treeRepo, treeStorage, ctx };
}

beforeEach(() => {
  document.body.className = '';
  document.body.innerHTML = '';
  resetMapUi();
});

describe('v1.2 · FR-13.1 推演改名（文案改「推演」，内部标识 dream 保留）', () => {
  it('index.html 顶栏入口与推演层都是「推演」，不再出现用户可见「梦境」', () => {
    expect(INDEX_HTML).toContain('✦</span> 推演 <kbd>⌘⇧D</kbd>');
    expect(INDEX_HTML).toContain('aria-label="推演（抉择模式）"');
    expect(INDEX_HTML).not.toContain('✦</span> 梦境');
    // 内部标识保留
    expect(INDEX_HTML).toContain('id="dreamLayer"');
  });

  it('DreamIsland tablist/步骤栏 aria 用「推演」', async () => {
    const box = document.createElement('div');
    document.body.appendChild(box);
    let root: Root | null = null;
    act(() => {
      root = createRoot(box);
      root.render(<DreamIsland actions={{ setTab: vi.fn(), setView: vi.fn(), setOriginCollapsed: vi.fn(), merge: vi.fn(), discard: vi.fn() }} />);
    });
    const list = box.querySelector('[role="tablist"]');
    expect(list?.getAttribute('aria-label')).toBe('推演视图');
    const h3 = Array.from(box.querySelectorAll('h3')).find((x) => x.textContent?.includes('推演'));
    expect(h3?.textContent).toContain('推演');
    act(() => root?.unmount());
  });
});

describe('v1.2 · FR-12 未接环 2：节点时刻地图编辑写 delta.mapDiffs', () => {
  it('仓储层 appendNodeMapDiffs：追加进 snapshot.delta.mapDiffs 且保持顺序', async () => {
    const treeStorage = memStore();
    seedTree(treeStorage);
    const repo = createLocalWorldTreeRepo({ storage: treeStorage });
    const r = await repo.appendNodeMapDiffs!('n0', [
      { op: 'rename', placeId: 'p1', patch: { name: '旧渡' } },
      { op: 'move', placeId: 'p1', patch: { x: 9, y: 9 } },
    ]);
    expect(r.ok).toBe(true);
    const nodes = await repo.listNodes('main');
    const n0 = nodes.find((x) => x.id === 'n0')!;
    expect(n0.snapshot.delta.mapDiffs).toEqual([
      { op: 'rename', placeId: 'p1', patch: { name: '旧渡' } },
      { op: 'move', placeId: 'p1', patch: { x: 9, y: 9 } },
    ]);
    expect((await repo.appendNodeMapDiffs!('missing', [])).ok).toBe(false);
  });

  it('节点时刻：rename/move/addPlace 写增量，底图不动；sceneSummary 含新名', async () => {
    const { map, treeRepo } = makeMapSuite();
    await act(async () => { await map.openAt('n1'); });
    expect(getMapUi().atNodeId).toBe('n1');
    // 改名走增量
    await act(async () => { await map.rename('place', 'p1', '旧渡'); });
    const snap = getMapUi();
    expect(snap.map!.places.find((p) => p.id === 'p1')!.name).toBe('旧渡');
    expect(snap.base!.places.find((p) => p.id === 'p1')!.name).toBe('渡口'); // 底图没动
    const nodes = await treeRepo.listNodes('main');
    const n1 = nodes.find((x) => x.id === 'n1')!;
    expect(n1.snapshot.delta.mapDiffs).toContainEqual({ op: 'rename', placeId: 'p1', patch: { name: '旧渡' } });
    // 移动走增量
    await act(async () => { await map.movePlace('p1', { x: 10, y: 8 }); });
    expect((await treeRepo.listNodes('main')).find((x) => x.id === 'n1')!.snapshot.delta.mapDiffs).toContainEqual({ op: 'move', placeId: 'p1', patch: { x: 10, y: 8 } });
    // 新增地点走增量
    let added = '';
    await act(async () => { added = await map.addPlace('b1', 6, 6, 6, 4, '哨塔'); });
    expect(added).toBeTruthy();
    const diffs = (await treeRepo.listNodes('main')).find((x) => x.id === 'n1')!.snapshot.delta.mapDiffs!;
    expect(diffs.some((d) => d.op === 'add' && d.placeId === added)).toBe(true);
    // D12：场景摘要含人物/地点名，无坐标
    const s = map.sceneSummary();
    expect(s).toContain('旧渡');
    expect(s).toContain('哨塔');
    expect(s.length).toBeLessThanOrEqual(200);
  });

  it('非节点时刻：编辑仍走底图（不写增量）', async () => {
    const { map, treeRepo } = makeMapSuite();
    await act(async () => { await map.open(); });
    await act(async () => { await map.rename('place', 'p1', '新渡口'); });
    expect(getMapUi().base!.places.find((p) => p.id === 'p1')!.name).toBe('新渡口');
    const n1 = (await treeRepo.listNodes('main')).find((x) => x.id === 'n1')!;
    expect(n1.snapshot.delta.mapDiffs?.length ?? 0).toBe(0);
  });

  it('MapIsland：地点改名走 renameSmart；节点时刻图例提示写增量', () => {
    expect(ISLAND_SRC).toContain('renameSmart');
    expect(ISLAND_SRC).toContain('节点时刻');
  });

  it('ghost 续写请求接【场景】行（有摘要才拼）', () => {
    expect(GHOST_SRC).toContain('scenePromptLines');
    expect(GHOST_SRC).toContain('sceneSummary');
  });
});

describe('v1.2 · FR-12 屏 3：改地名弱感知三选', () => {
  function sheetCtx(): { ctx: any; sheets: any[] } {
    const sheets: any[] = [];
    const ctx = mapCtx({
      chapters: { showSheet: vi.fn((opts: any) => sheets.push(opts)) },
    });
    return { ctx, sheets };
  }

  it('正文有提及 → 弹三选；「只改图」正文不变、地图新名', async () => {
    const mapStorage = memStore();
    mapStorage.setItem(MAP_STORAGE_KEY, JSON.stringify({ book1: mapDef() }));
    const treeStorage = memStore();
    seedTree(treeStorage);
    const { ctx, sheets } = sheetCtx();
    const map = createMapCommands(ctx, { repo: createLocalMapRepo({ storage: mapStorage }), treeRepo: createLocalWorldTreeRepo({ storage: treeStorage }), currentBookId: () => 'book1' });
    await act(async () => { await map.open(); });
    map.renameSmart('place', 'p1', '新渡');
    expect(sheets.length).toBe(1);
    expect(sheets[0]!.title).toContain('正文 3 处提到「渡口」');
    expect(sheets[0]!.items.map((x: any) => x.label)).toEqual(['只改图', '逐条去改', '一起替换']);
    await act(async () => { sheets[0]!.items[0]!.onPick(); });
    expect(getMapUi().base!.places.find((p) => p.id === 'p1')!.name).toBe('新渡');
    const doc = ctx.doc.getDocs()[0]!;
    expect(doc.paras[0]!.text).toContain('渡口'); // 正文没动
  });

  it('「一起替换」：正文旧名（含别名）全部替换为新名', async () => {
    const mapStorage = memStore();
    mapStorage.setItem(MAP_STORAGE_KEY, JSON.stringify({ book1: mapDef() }));
    const treeStorage = memStore();
    seedTree(treeStorage);
    const { ctx, sheets } = sheetCtx();
    const map = createMapCommands(ctx, { repo: createLocalMapRepo({ storage: mapStorage }), treeRepo: createLocalWorldTreeRepo({ storage: treeStorage }), currentBookId: () => 'book1' });
    await act(async () => { await map.open(); });
    map.renameSmart('place', 'p1', '新渡');
    await act(async () => { sheets[0]!.items[2]!.onPick(); });
    const doc = ctx.doc.getDocs()[0]!;
    expect(doc.paras[0]!.text).toBe('他走到新渡，看新渡的船。');
    expect(doc.paras[1]!.text).toBe('新渡那边没人。'); // 别名「旧渡」也替换
  });

  it('正文没有提及 → 不弹三选直接改', async () => {
    const mapStorage = memStore();
    mapStorage.setItem(MAP_STORAGE_KEY, JSON.stringify({ book1: mapDef() }));
    const treeStorage = memStore();
    seedTree(treeStorage);
    const { ctx, sheets } = sheetCtx();
    ctx.doc.getDocs = () => [{ id: 'd1', title: '第一章', paras: [{ id: 'pp1', text: '无关正文。' }] }];
    const map = createMapCommands(ctx, { repo: createLocalMapRepo({ storage: mapStorage }), treeRepo: createLocalWorldTreeRepo({ storage: treeStorage }), currentBookId: () => 'book1' });
    await act(async () => { await map.open(); });
    map.renameSmart('place', 'p1', '新渡');
    expect(sheets.length).toBe(0);
    expect(getMapUi().base!.places.find((p) => p.id === 'p1')!.name).toBe('新渡');
  });
});

describe('v1.2 · FR-13.2 推演节点形态', () => {
  function infCtx(repo: any, over: Record<string, any> = {}): any {
    return {
      commands: { shelf: {}, worldtree: {}, ...over },
      state: { activeBranchId: 'main' },
      ...over,
      doc: { getDocs: () => [], getActiveId: () => '' },
    };
  }

  function infSuite() {
    const treeStorage = memStore();
    seedTree(treeStorage);
    const repo = createLocalWorldTreeRepo({ storage: treeStorage });
    const ctx = infCtx(repo);
    const inf = createInferenceCommands(ctx, {
      treeRepo: repo, currentBookId: () => 'book1',
      uid: ((n: number) => () => `tn-gen-${++n}`)(0) as any,
      nowIso: () => '2027-01-02T00:00:00.000Z',
      activeDoc: () => ({ id: 'd1', title: '第一章', paras: [{ id: 'pp1', text: '他走到渡口。' }] }),
    });
    return { inf, repo, ctx, treeStorage };
  }

  it('离线降级：seedNodeCandidates 确定性出 3 个候选；parseCandidates 解析 JSON/文本', () => {
    const c = seedNodeCandidates('他推开门');
    expect(c.length).toBe(3);
    expect(seedNodeCandidates('他推开门')).toEqual(c);
    expect(parseCandidates('["甲","乙","丙","丁"]')).toEqual(['甲', '乙', '丙']);
    expect(parseCandidates('1. 甲\n2. 乙')).toEqual(['甲', '乙']);
  });

  it('三选一 → 追加到当前枝：新 planned 节点落在当前枝尾；不确认不入库', async () => {
    const { inf, repo } = infSuite();
    const cands = await inf.generate();
    expect(cands.length).toBe(3);
    // 不 pick 不 commit：节点数不变
    let nodes = await repo.listNodes('main');
    expect(nodes.length).toBe(2);
    inf.pick(0);
    expect(inf.staged()).toBe(cands[0]!.beat);
    const r = await inf.commit('append');
    expect(r.ok).toBe(true);
    expect(r.branchId).toBe('main');
    nodes = await repo.listNodes('main');
    expect(nodes.length).toBe(3);
    const tail = nodes[2]!;
    expect(tail.beat).toBe(cands[0]!.beat);
    expect(tail.progress).toBe('planned');
    expect(tail.parentId).toBe('n1');
  });

  it('选「分岔并追加」：新枝建立且新节点落在该枝', async () => {
    const treeStorage = memStore();
    seedTree(treeStorage);
    const repo = createLocalWorldTreeRepo({ storage: treeStorage });
    // forkAt 桩：模拟 worldtree 命令的单事务分岔（建枝成功，枝头 = n1）
    const ctx = infCtx(repo, {
      worldtree: {
        forkAt: vi.fn(async () => {
          await repo.saveBranch!({ id: 'fork1', workId: 'book1', name: '分岔 1', isMain: false, createdAt: '2027-01-02T00:00:00.000Z' });
          // 真实 forkAt 会把祖先链复制进新枝；这里放一个新枝内的枝头副本
          const head = { ...TREE_NODES[1]!, id: 'f-head', branchId: 'fork1', parentId: null } as TreeNode;
          await repo.appendNode(head);
          return { ok: true, branchId: 'fork1', nodeId: 'f-head' };
        }),
      },
    });
    const inf = createInferenceCommands(ctx, {
      treeRepo: repo, currentBookId: () => 'book1',
      uid: ((n: number) => () => `tn-gen-${++n}`)(0) as any,
      nowIso: () => '2027-01-02T00:00:00.000Z',
      activeDoc: () => ({ id: 'd1', title: '第一章', paras: [{ id: 'pp1', text: '他走到渡口。' }] }),
    });
    await inf.generate();
    const picked = inf.list()[1]!.beat;
    inf.pick(1);
    const r = await inf.commit('fork');
    expect(r.ok).toBe(true);
    expect(r.branchId).toBe('fork1');
    const nodes = await repo.listNodes('fork1');
    expect(nodes.length).toBe(2); // 枝头副本 + 新节点
    const appended = nodes.find((x) => x.id !== 'f-head')!;
    expect(appended.beat).toBe(picked);
    expect(appended.branchId).toBe('fork1');
    expect(appended.parentId).toBe('f-head');
    // 新枝已登记
    const branches = await repo.listBranches('book1');
    expect(branches.some((b) => b.id === 'fork1')).toBe(true);
  });

  it('「不要」与不确认：什么都不写', async () => {
    const { inf, repo } = infSuite();
    await inf.generate();
    const r = await inf.commit('none');
    expect(r.ok).toBe(true);
    expect((await repo.listNodes('main')).length).toBe(2);
    // 只 generate 不 commit 也不入库
    await inf.generate();
    expect((await repo.listNodes('main')).length).toBe(2);
  });

  it('undoLast：删掉刚追加的节点（一条可退）', async () => {
    const { inf, repo } = infSuite();
    await inf.generate();
    inf.pick(0);
    await inf.commit('append');
    expect((await repo.listNodes('main')).length).toBe(3);
    const u = await inf.undoLast();
    expect(u.ok).toBe(true);
    expect((await repo.listNodes('main')).length).toBe(2);
  });

  it('open()：走 showSheet 三选 → 动作三选；registry 注册 inference 域', async () => {
    const sheets: any[] = [];
    const treeStorage = memStore();
    seedTree(treeStorage);
    const repo = createLocalWorldTreeRepo({ storage: treeStorage });
    const ctx = infCtx(repo, { chapters: { showSheet: vi.fn((o: any) => sheets.push(o)) } });
    const inf = createInferenceCommands(ctx, {
      treeRepo: repo, currentBookId: () => 'book1', uid: ((n: number) => () => `tn-open-${++n}`) as any,
      nowIso: () => '2027-01-02T00:00:00.000Z', activeDoc: () => null,
    });
    let ok = false;
    await act(async () => { ok = (await inf.open()).ok; });
    expect(ok).toBe(true);
    expect(sheets.length).toBe(1);
    expect(sheets[0]!.title).toContain('三选一');
    expect(sheets[0]!.items.length).toBe(3);
    // 选候选 2 → 第二张 sheet 动作三选
    await act(async () => { sheets[0]!.items[1]!.onPick(); await Promise.resolve(); });
    expect(sheets.length).toBe(2);
    expect(sheets[1]!.items.map((x: any) => x.label)).toEqual(['追加到当前枝', '分岔并追加', '不要']);
    expect(REGISTRY).toContain("createInferenceCommands");
    expect(REGISTRY).toContain("key: 'inference'");
  });
});
