// @vitest-environment jsdom
/**
 * branch-switch（PRD §13 门禁）：FR-01 切枝（加载 / flush 失败中止 / 空枝 / 草稿确认 / 撤销栈）
 * + FR-02 分岔命令层接单事务（成功 / 失败文案 / flush 失败）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '../ui/test-utils';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import {
  BRANCH_DOCS_KEY,
  LocalStorageStore,
  LS_KEYS,
  buildWorkspaceSnapshot,
  serializeWorkspaceSnapshot,
  type KVStorage,
  type WorkspaceSnapshot,
} from '../data/workspace-store';
import { createLocalWorldTreeRepo, createWorldTreeRepo, WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store';
import { createElectronWorldTreeRepo } from '../data/electron-world-tree-store';
import { ElectronWorkspaceStore } from '../data/electron-store';
import type { StorageLike } from '../data/style-card-store';
import { createWorldtreeCommands } from '../shell/commands/worldtree';
import { getWorldtree, resetWorldtree } from '../ui/features/worldtree/worldtree-store';
import { resetChrome } from '../ui/features/chrome/chrome-store';

vi.mock('../ui/features/feedback/toast-bridge', () => ({ toast: vi.fn() }));
import { toast } from '../ui/features/feedback/toast-bridge';

/* ======================= 夹具 ======================= */

function makeKv(seed: Record<string, string> = {}): KVStorage & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function doc(id: string, title: string, text: string, over: Record<string, unknown> = {}) {
  return { id, title, paras: [{ id: `${id}-p1`, text, ai: false }], ...over };
}

function mainSnapshot(): WorkspaceSnapshot {
  return {
    docs: [doc('d1', '第 1 章', '主线第一章'), doc('d2', '第 2 章', '主线第二章')],
    activeId: 'd2',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    trash: [],
  };
}

function branch(over: Partial<TreeBranch> = {}): TreeBranch {
  return { id: 'main', workId: 'w1', name: '主线', isMain: true, createdAt: '2026-12-30T00:00:00.000Z', ...over };
}

function node(over: Partial<TreeNode> & { id: string }): TreeNode {
  return {
    branchId: 'main',
    parentId: null,
    tier: 'major',
    beat: `beat-${over.id}`,
    p_refs: [],
    progress: 'planned',
    snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
    factRefs: [],
    createdBy: 'human',
    createdAt: '2026-12-30T00:00:00.000Z',
    ...over,
  };
}

function memTreeStore(seed?: { branches: TreeBranch[]; nodes: TreeNode[] }): StorageLike {
  const data = new Map<string, string>();
  if (seed) data.set(WORLD_TREE_STORAGE_KEY, JSON.stringify(seed));
  return {
    getItem: (k) => (data.has(k) ? (data.get(k) as string) : null),
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

function makeCtx(shelf: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    commands: {
      shelf: { showEditorLayer: vi.fn(), getCurrentBookId: () => 'w1', ...shelf },
      overview: { isOpen: () => false, close: vi.fn() },
      ...extra,
    },
    doc: {
      getDocs: () => [doc('d1', '第 1 章', '主线第一章')],
      getActiveId: () => 'd1',
      getActiveDoc: () => doc('d1', '第 1 章', '主线第一章'),
      setActiveDoc: vi.fn(),
    },
  };
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  resetWorldtree();
  resetChrome();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { novel?: unknown }).novel;
});

/* ======================= 数据层：LocalStorageStore 切枝 / 读枝 / 分岔 ======================= */

describe('LocalStorageStore · 切枝与分枝隔离（FR-01）', () => {
  it('切枝把当前枝存缓存、装回目标枝，切回主线内容不变', async () => {
    const kv = makeKv({ [LS_KEYS.workspace]: serializeWorkspaceSnapshot(mainSnapshot()) });
    const store = new LocalStorageStore(kv);
    // 预置一条分岔枝缓存（模拟之前已分岔并保存）
    kv.map.set(
      BRANCH_DOCS_KEY,
      JSON.stringify({
        w1: { fork1: { docs: [doc('f1', '分岔章', '分岔正文', { branchId: 'fork1' })], activeId: 'f1' } },
      }),
    );

    const fork = (await store.switchBranch('w1', 'fork1'))!;
    expect(fork.activeBranchId).toBe('fork1');
    expect(fork.docs.map((d) => d.id)).toEqual(['f1']);
    expect(fork.activeId).toBe('f1');
    // workspace 键已换成目标枝；缓存里主线两章还在
    const raw = buildWorkspaceSnapshot(kv.map.get(LS_KEYS.workspace) ?? null)!;
    expect(raw.activeBranchId).toBe('fork1');
    expect(raw.docs.map((d) => d.id)).toEqual(['f1']);
    const cache = JSON.parse(kv.map.get(BRANCH_DOCS_KEY)!) as Record<string, any>;
    expect(cache.w1.main.docs.map((d: any) => d.id)).toEqual(['d1', 'd2']);

    // 切回主线：恢复 2 章、内容未变
    const main = (await store.switchBranch('w1', 'main'))!;
    expect(main.docs.map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(main.docs[1]!.paras[0]!.text).toBe('主线第二章');
    expect(main.activeId).toBe('d2');

    // 修改主线并保存后再切回分岔 → 分岔内容仍是旧的；再切回主线看到修改
    await store.saveWorkspace({
      ...main,
      docs: [doc('d1', '第 1 章', '主线改过'), doc('d2', '第 2 章', '主线第二章')],
    });
    const forkAgain = (await store.switchBranch('w1', 'fork1'))!;
    expect(forkAgain.docs[0]!.paras[0]!.text).toBe('分岔正文');
    const mainAgain = (await store.switchBranch('w1', 'main'))!;
    expect(mainAgain.docs[0]!.paras[0]!.text).toBe('主线改过');
  });

  it('切到空枝：返回 null，但 workspace 键记下空枝（重启仍停在该枝）', async () => {
    const kv = makeKv({ [LS_KEYS.workspace]: serializeWorkspaceSnapshot(mainSnapshot()) });
    const store = new LocalStorageStore(kv);
    const res = await store.switchBranch('w1', 'blank');
    expect(res).toBeNull();
    const loaded = buildWorkspaceSnapshot(kv.map.get(LS_KEYS.workspace) ?? null)!;
    expect(loaded.activeBranchId).toBe('blank');
    expect(loaded.docs).toEqual([]);
    expect(loaded.activeId).toBe('');
    // 当前枝（空枝）读回空快照；主线的缓存完好
    const curBlank = (await store.loadBranch('w1', 'blank'))!;
    expect(curBlank.activeBranchId).toBe('blank');
    expect(curBlank.docs).toEqual([]);
    expect((await store.loadBranch('w1', 'main'))!.docs.map((d) => d.id)).toEqual(['d1', 'd2']);
  });

  it('loadBranch：当前枝读 workspace 键；其它枝读缓存；空枝 null', async () => {
    const kv = makeKv({
      [LS_KEYS.workspace]: serializeWorkspaceSnapshot({ ...mainSnapshot(), activeBranchId: 'main' }),
      [BRANCH_DOCS_KEY]: JSON.stringify({
        w1: { fork1: { docs: [doc('f1', '分岔章', '分岔正文', { branchId: 'fork1' })], activeId: 'f1' } },
      }),
    });
    const store = new LocalStorageStore(kv);
    expect((await store.loadBranch('w1', 'main'))!.docs.map((d) => d.id)).toEqual(['d1', 'd2']);
    expect((await store.loadBranch('w1', 'fork1'))!.docs.map((d) => d.id)).toEqual(['f1']);
    expect(await store.loadBranch('w1', 'blank')).toBeNull();
    // 不切枝：workspace 键不变
    expect(buildWorkspaceSnapshot(kv.map.get(LS_KEYS.workspace) ?? null)!.activeBranchId).toBe('main');
  });

  it('空枝快照（docs:[] + activeBranchId）可被 buildWorkspaceSnapshot 接受，不再回落默认文档', () => {
    const snap = buildWorkspaceSnapshot(
      JSON.stringify({ docs: [], activeId: '', exportOpts: { indent: true, blank: true, skipEmpty: true }, trash: [], activeBranchId: 'blank' }),
    );
    expect(snap).not.toBeNull();
    expect(snap!.docs).toEqual([]);
    expect(snap!.activeBranchId).toBe('blank');
    // 老格式（无 activeBranchId）空 docs 仍 null
    expect(buildWorkspaceSnapshot(JSON.stringify({ docs: [] }))).toBeNull();
  });
});

describe('LocalStorageStore · forkBranch 分岔（FR-02）', () => {
  const forkBranch: TreeBranch = branch({
    id: 'fork1',
    name: '分岔 1',
    isMain: false,
    parentBranchId: 'main',
    forkedAtNodeId: 'n1',
  });
  const forkNodes = [
    node({ id: 'n0c', branchId: 'fork1', beat: '起点' }),
    node({ id: 'n1c', branchId: 'fork1', parentId: 'n0c', beat: '开门' }),
  ];
  const forkChapters = [
    doc('d1c', '第 1 章', '复制一', { branchId: 'fork1', nodeId: 'n0c', originChapterId: 'd1' }),
    doc('d2c', '第 2 章', '复制二', { branchId: 'fork1', nodeId: 'n1c', originChapterId: 'd2' }),
  ];

  it('写树键 + 复制章入缓存 + 工作区切到新枝（当前章=最后一章）', async () => {
    const kv = makeKv({ [LS_KEYS.workspace]: serializeWorkspaceSnapshot(mainSnapshot()) });
    const store = new LocalStorageStore(kv);
    const r = await store.forkBranch({
      workId: 'w1',
      branch: forkBranch,
      nodes: forkNodes,
      chapters: forkChapters,
    });
    expect(r).toEqual({ ok: true });

    // 树键：新枝 + 复制节点
    const tree = JSON.parse(kv.map.get(WORLD_TREE_STORAGE_KEY)!) as { branches: TreeBranch[]; nodes: TreeNode[] };
    expect(tree.branches.map((b) => b.id)).toContain('fork1');
    expect(tree.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['n0c', 'n1c']));

    // 工作区：新枝为当前，当前章=复制后的最后一章
    const cur = buildWorkspaceSnapshot(kv.map.get(LS_KEYS.workspace) ?? null)!;
    expect(cur.activeBranchId).toBe('fork1');
    expect(cur.docs.map((d) => d.id)).toEqual(['d1c', 'd2c']);
    expect(cur.activeId).toBe('d2c');

    // 主线在缓存里原样
    const main = await store.loadBranch('w1', 'main');
    expect(main!.docs.map((d) => d.id)).toEqual(['d1', 'd2']);
    // 切回主线再切回分岔：两枝互不影响
    expect((await store.switchBranch('w1', 'main'))!.docs.map((d) => d.id)).toEqual(['d1', 'd2']);
    expect((await store.switchBranch('w1', 'fork1'))!.docs.map((d) => d.id)).toEqual(['d1c', 'd2c']);
  });

  it('参数非法 / 写存储失败 → ok:false，不留下新枝', async () => {
    const kv = makeKv();
    const store = new LocalStorageStore(kv);
    expect(await store.forkBranch({ workId: '', branch: forkBranch, nodes: [], chapters: [] } as any)).toEqual({
      ok: false,
      code: 'bad-args',
    });
    expect(await store.forkBranch({ workId: 'w1', branch: null as any, nodes: [], chapters: [] })).toEqual({
      ok: false,
      code: 'bad-args',
    });

    // setItem 抛错（配额满）→ fork-failed
    const throwing: KVStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    const bad = new LocalStorageStore(throwing);
    expect(
      await bad.forkBranch({ workId: 'w1', branch: forkBranch, nodes: forkNodes, chapters: forkChapters }),
    ).toEqual({ ok: false, code: 'fork-failed' });
  });
});

/* ======================= 命令层：switchBranch / forkAt 与 flush 中止 ======================= */

describe('worldtree · switchBranch（FR-01）', () => {
  it('shelf.switchBranch 成功 → 换枝高亮 + 选中该枝首节点 + 新文案 toast', async () => {
    const repo = createLocalWorldTreeRepo({
      storage: memTreeStore({
        branches: [branch(), branch({ id: 'fork1', name: '分岔 1', isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n1' })],
        nodes: [node({ id: 'n0' }), node({ id: 'n1', parentId: 'n0' }), node({ id: 'f0', branchId: 'fork1', beat: '另一条路' })],
      }),
    });
    const shelfSwitch = vi.fn().mockResolvedValue({
      ok: true,
      snap: { docs: [doc('f1', '分岔章', '分岔正文')], activeId: 'f1', activeBranchId: 'fork1' },
    });
    const ctx = makeCtx({ switchBranch: shelfSwitch });
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'w1' });
    await act(async () => {
      await wt.open();
    });
    await act(async () => {
      await wt.switchBranch('fork1');
    });
    expect(shelfSwitch).toHaveBeenCalledWith('w1', 'fork1');
    expect(getWorldtree().activeBranchId).toBe('fork1');
    expect(getWorldtree().selectedId).toBe('f0');
    expect(toast).toHaveBeenCalledWith('已切到「分岔 1」，正文已换成该枝');
  });

  it('flush 失败（shelf.switchBranch 返回 flush-failed）→ 中止切枝、留在原枝 + toast「保存失败，未切换」', async () => {
    const repo = createLocalWorldTreeRepo({
      storage: memTreeStore({
        branches: [branch(), branch({ id: 'fork1', name: '分岔 1', isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n1' })],
        nodes: [node({ id: 'n0' }), node({ id: 'f0', branchId: 'fork1', beat: '另一条路' })],
      }),
    });
    const shelfSwitch = vi.fn().mockResolvedValue({ ok: false, reason: 'flush-failed' });
    const ctx = makeCtx({ switchBranch: shelfSwitch });
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'w1' });
    await act(async () => {
      await wt.open();
    });
    vi.mocked(toast).mockClear();
    await act(async () => {
      await wt.switchBranch('fork1');
    });
    expect(shelfSwitch).toHaveBeenCalledWith('w1', 'fork1');
    expect(getWorldtree().activeBranchId).toBe('main');
    expect(getWorldtree().selectedId).toBe('n0');
    expect(toast).toHaveBeenCalledWith('保存失败，未切换');
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('已切到'));
  });

  it('切到空枝 → 选中清空 + 空枝 toast', async () => {
    const repo = createLocalWorldTreeRepo({
      storage: memTreeStore({
        branches: [branch(), branch({ id: 'blank', name: '空枝甲', isMain: false })],
        nodes: [node({ id: 'n0' })],
      }),
    });
    const shelfSwitch = vi.fn().mockResolvedValue({ ok: true, snap: null });
    const ctx = makeCtx({ switchBranch: shelfSwitch });
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'w1' });
    await act(async () => {
      await wt.open();
    });
    await act(async () => {
      await wt.switchBranch('blank');
    });
    expect(getWorldtree().activeBranchId).toBe('blank');
    expect(getWorldtree().selectedId).toBe('');
    expect(toast).toHaveBeenCalledWith('已切到「空枝甲」（还没有章节）');
  });

  it('有未采纳 AI 草稿 → 先弹确认；取消则不调 shelf.switchBranch、不切枝', async () => {
    const repo = createLocalWorldTreeRepo({
      storage: memTreeStore({
        branches: [branch(), branch({ id: 'fork1', name: '分岔 1', isMain: false })],
        nodes: [node({ id: 'n0' }), node({ id: 'f0', branchId: 'fork1' })],
      }),
    });
    const shelfSwitch = vi.fn().mockResolvedValue({ ok: true, snap: null });
    const openConfirmDlg = vi.fn();
    const ctx = makeCtx(
      { switchBranch: shelfSwitch },
      {
        ghost: { getGhost: () => ({ state: 'ready' }) },
        system: { openConfirmDlg },
      },
    );
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'w1' });
    await act(async () => {
      await wt.open();
    });
    await act(async () => {
      await wt.switchBranch('fork1');
    });
    expect(openConfirmDlg).toHaveBeenCalledTimes(1);
    expect(String(openConfirmDlg.mock.calls[0]![0])).toContain('切枝会丢弃未采纳草稿，继续？');
    expect(shelfSwitch).not.toHaveBeenCalled();
    expect(getWorldtree().activeBranchId).toBe('main');

    // 确认后才真正切枝
    const cb = openConfirmDlg.mock.calls[0]![2] as () => void;
    await act(async () => {
      cb();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(shelfSwitch).toHaveBeenCalledWith('w1', 'fork1');
    expect(getWorldtree().activeBranchId).toBe('fork1');
  });
});

describe('worldtree · forkAt（FR-02 单事务提交）', () => {
  const seed = () =>
    memTreeStore({
      branches: [branch()],
      nodes: [
        node({ id: 'n0', beat: '雨夜起点' }),
        node({ id: 'n1', parentId: 'n0', beat: '他推开门' }),
        node({ id: 'n2', parentId: 'n1', beat: '屋里没人' }),
      ],
    });

  it('提交 plan：复制祖先链节点 + 绑定章节，成功 toast「已建立…已切到该枝」，选中新枝链尾', async () => {
    const repo = createLocalWorldTreeRepo({ storage: seed() });
    const forkBranch = vi.fn().mockResolvedValue({ ok: true });
    const ctx = makeCtx({ forkBranch });
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'w1' });
    await act(async () => {
      await wt.open();
    });
    // worldtree 从 ctx.doc 读源枝章节（1 章，未绑节点 → 不复制章）
    let res: any = null;
    await act(async () => {
      res = await wt.forkAt('n1');
    });
    expect(res.ok).toBe(true);
    expect(forkBranch).toHaveBeenCalledTimes(1);
    const plan = forkBranch.mock.calls[0]![0];
    expect(plan.workId).toBe('w1');
    expect(plan.branch).toMatchObject({ name: '分岔 1', isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n1' });
    expect(plan.nodes.map((n: TreeNode) => n.beat)).toEqual(['雨夜起点', '他推开门']);
    expect(plan.nodes.every((n: TreeNode) => n.branchId === plan.branch.id && n.p_refs.length === 0)).toBe(true);
    expect(plan.nodes[1].parentId).toBe(plan.nodes[0].id);
    expect(plan.chapters).toEqual([]);
    expect(toast).toHaveBeenCalledWith('已建立「分岔 1」，已切到该枝');
  });

  it('提交失败（fork-failed）→ toast「分岔失败，未改动任何内容」、不切当前枝', async () => {
    const repo = createLocalWorldTreeRepo({ storage: seed() });
    const ctx = makeCtx({ forkBranch: vi.fn().mockResolvedValue({ ok: false, reason: 'fork-failed' }) });
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'w1' });
    await act(async () => {
      await wt.open();
    });
    let res: any = null;
    await act(async () => {
      res = await wt.forkAt('n1');
    });
    expect(res).toEqual({ ok: false });
    expect(getWorldtree().activeBranchId).toBe('main');
    expect(toast).toHaveBeenCalledWith('分岔失败，未改动任何内容');
    expect(await repo.listBranches('w1')).toHaveLength(1);
  });

  it('提交前 flush 失败（flush-failed）→ toast「保存失败，未分岔」，不落新枝', async () => {
    const repo = createLocalWorldTreeRepo({ storage: seed() });
    const ctx = makeCtx({ forkBranch: vi.fn().mockResolvedValue({ ok: false, reason: 'flush-failed' }) });
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'w1' });
    await act(async () => {
      await wt.open();
    });
    await act(async () => {
      await wt.forkAt('n1');
    });
    expect(toast).toHaveBeenCalledWith('保存失败，未分岔');
    expect(await repo.listBranches('w1')).toHaveLength(1);
    expect(getWorldtree().activeBranchId).toBe('main');
  });
});


/* ======================= 桌面端适配器：桥接委托与失败回落 ======================= */

describe('桌面端适配器 · ElectronWorkspaceStore / ElectronWorldTreeRepo', () => {
  it('ElectronWorkspaceStore：switchBranch / loadBranch / forkBranch 走 window.novel 桥', async () => {
    const snap = { docs: [], activeId: '', activeBranchId: 'fork1', exportOpts: { indent: true, blank: true, skipEmpty: true }, trash: [] };
    const api: any = {
      workspace: {
        switchBranch: vi.fn().mockResolvedValue(snap),
        loadBranch: vi.fn().mockResolvedValue(snap),
      },
      worldtree: { fork: vi.fn().mockResolvedValue({ ok: true }) },
    };
    (window as any).novel = api;
    const store = new ElectronWorkspaceStore();
    expect(await store.switchBranch('w1', 'fork1')).toEqual(snap);
    expect(api.workspace.switchBranch).toHaveBeenCalledWith('w1', 'fork1');
    expect(await store.loadBranch('w1', 'fork1')).toEqual(snap);
    expect(api.workspace.loadBranch).toHaveBeenCalledWith('w1', 'fork1');
    const plan: any = {
      workId: 'w1',
      branch: branch({ id: 'fork1', name: '分岔 1', isMain: false }),
      nodes: [],
      chapters: [],
    };
    expect(await store.forkBranch(plan)).toEqual({ ok: true });
    expect(api.worldtree.fork).toHaveBeenCalledWith(plan);

    // 桥缺 worldtree → forkBranch 返回 unsupported（不抛）
    delete api.worldtree;
    expect(await store.forkBranch(plan)).toEqual({ ok: false, code: 'unsupported' });
  });

  it('ElectronWorldTreeRepo：十项方法都落到 worldtree 桥；读/写失败静默回落', async () => {
    const api: any = {
      worldtree: {
        listBranches: vi.fn().mockResolvedValue([branch()]),
        listNodes: vi.fn().mockResolvedValue([node({ id: 'n0' })]),
        saveBranch: vi.fn().mockResolvedValue({ ok: true }),
        appendNode: vi.fn().mockResolvedValue({ ok: true, id: 'n0' }),
        updateNodeProgress: vi.fn().mockResolvedValue({ ok: true }),
        deleteNode: vi.fn().mockResolvedValue({ ok: true }),
        updateNodePlan: vi.fn().mockResolvedValue({ ok: true }),
        appendNodeRefs: vi.fn().mockResolvedValue({ ok: true }),
        deleteBranch: vi.fn().mockResolvedValue({ ok: true }),
      },
    };
    (window as any).novel = api;
    const repo = createElectronWorldTreeRepo();
    expect((await repo.listBranches!('w1')).map((b) => b.id)).toEqual(['main']);
    expect((await repo.listNodes!('main')).map((n) => n.id)).toEqual(['n0']);
    expect(await repo.saveBranch!(branch())).toEqual({ ok: true });
    expect(await repo.appendNode!(node({ id: 'n0' }))).toEqual({ ok: true, id: 'n0' });
    expect(await repo.updateNodeProgress!('n0', 'writing')).toEqual({ ok: true });
    expect(await repo.deleteNode!('n0')).toEqual({ ok: true });
    expect(await repo.updateNodePlan!('n0', { beat: '改' })).toEqual({ ok: true });
    expect(await repo.appendNodeRefs!('n0', ['p1'])).toEqual({ ok: true });
    expect(await repo.deleteBranch!('fork1')).toEqual({ ok: true });

    // 桥异常 → 读 []，写 {ok:false}，appendNode stale
    api.worldtree.listBranches.mockRejectedValue(new Error('boom'));
    api.worldtree.appendNode.mockRejectedValue(new Error('boom'));
    api.worldtree.saveBranch.mockRejectedValue(new Error('boom'));
    expect(await repo.listBranches!('w1')).toEqual([]);
    expect(await repo.appendNode!(node({ id: 'n0' }))).toEqual({ ok: false, code: 'stale' });
    expect(await repo.saveBranch!(branch())).toEqual({ ok: false });
  });

  it('createWorldTreeRepo：桌面桥带头 worldtree → 走桌面实现；否则本地实现', async () => {
    const listBranches = vi.fn().mockResolvedValue([branch({ name: '桌面主线' })]);
    (window as any).novel = { worldtree: { listBranches, listNodes: vi.fn().mockResolvedValue([]) } };
    expect((await createWorldTreeRepo().listBranches!('w1'))[0]!.name).toBe('桌面主线');
    expect(listBranches).toHaveBeenCalledWith('w1');

    delete (window as any).novel;
    const kv = makeKv({ [WORLD_TREE_STORAGE_KEY]: JSON.stringify({ branches: [branch({ name: '本地主线' })], nodes: [] }) });
    const repo = createWorldTreeRepo({ storage: kv as StorageLike });
    expect((await repo.listBranches!('w1'))[0]!.name).toBe('本地主线');
  });
});
