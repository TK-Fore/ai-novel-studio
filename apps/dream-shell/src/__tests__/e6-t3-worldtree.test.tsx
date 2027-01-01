// @vitest-environment jsdom
/**
 * T3 · 世界树（顶栏「世界树」）行为 + 岛 + 静态接线测试。
 *
 * 覆盖：
 *  - commands/worldtree：open（body.worldtree-open + chrome.activeView=worldtree + 读树出视图/布局/边）；
 *    close；pickNode 选中/再点开时刻面板/点空白取消；enterNode；switchBranch；createRoot（空世界＋起点）；
 *    forkAt（新枝「分岔 N」+ 枝头节点 + 新枝成为当前 + toast）；rollback/askRollback（移动指针不删历史）；
 *    jumpToPara（按段落 id 高亮 1.2s 后摘；找不到返 false）；读失败置 error 不抛；
 *  - WorldTreeIsland / buildFlowElements：xyflow 只读节点/边渲染（3 节点 2 边 + 分岔虚线边；handles 显式、
 *    width/height 显式、不可拖不可连）；点节点 → actions.pickNode；时刻面板（世界变化/人物/物品/事件）；
 *    空态「＋ 起点」；错误态；
 *  - 静态接线：index.html 挂载点；registry 命令与岛两行；ChromeIsland 世界树档启用；shell.css 样式。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { act, cleanup, fireEvent, installDomStubs } from '../ui/test-utils';
import { createWorldtreeCommands } from '../shell/commands/worldtree';
import { WorldTreeIsland, buildFlowElements, mountWorldtree, type WorldTreeActions } from '../ui/features/worldtree/WorldTreeIsland';
import { getWorldtree, resetWorldtree, setWorldtree } from '../ui/features/worldtree/worldtree-store';
import { resetChrome } from '../ui/features/chrome/chrome-store';
import { createLocalWorldTreeRepo, WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store';
import type { StorageLike } from '../data/style-card-store';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('../ui/features/feedback/toast-bridge', () => ({ toast: vi.fn() }));

import { toast } from '../ui/features/feedback/toast-bridge';

/* jsdom 无 ResizeObserver 或为空实现：xyflow 需要 observe 时立刻回调尺寸（spike 实测坑 1） */
class RO {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element) {
    const entry = {
      target: el,
      contentRect: { width: 800, height: 400, top: 0, left: 0, right: 800, bottom: 400, x: 0, y: 0 },
      borderBoxSize: [{ inlineSize: 800, blockSize: 400 }],
      contentBoxSize: [{ inlineSize: 800, blockSize: 400 }],
      devicePixelContentBoxSize: [{ inlineSize: 800, blockSize: 400 }],
    } as unknown as ResizeObserverEntry;
    this.cb([entry], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
installDomStubs();

const REGISTRY = readFileSync('apps/dream-shell/src/shell/registry.js', 'utf8');
const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');
const SHELL_CSS = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');
const ISLAND_SRC = readFileSync('apps/dream-shell/src/ui/features/worldtree/WorldTreeIsland.tsx', 'utf8');

function memStore(seed?: { branches: TreeBranch[]; nodes: TreeNode[] }): StorageLike {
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

function branch(over: Partial<TreeBranch> = {}): TreeBranch {
  return { id: 'main', workId: 'book1', name: '主线', isMain: true, createdAt: '2026-12-30T00:00:00.000Z', ...over };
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

const SEED_NODES: TreeNode[] = [
  node({
    id: 'n0',
    beat: '雨夜起点',
    progress: 'landed',
    p_refs: ['p1'],
    snapshot: { baseSnapshotId: null, delta: { entityDiffs: [{ entityId: 'linche', entityType: 'character', attribute: 'name', value: '林澈' }] } },
  }),
  node({ id: 'n1', parentId: 'n0', beat: '他推开门', progress: 'writing' }),
  node({ id: 'n2', parentId: 'n1', beat: '屋里没人', progress: 'planned' }),
];

function makeCtx(over: Record<string, any> = {}) {
  return {
    commands: {
      shelf: { showEditorLayer: vi.fn(), getCurrentBookId: () => 'book1' },
      overview: { isOpen: () => false, close: vi.fn() },
      ...over,
    },
    doc: {
      getDocs: () => [{ id: 'd1', title: '第 1 章', paras: [{ id: 'p1', text: '雨下了整夜。', ai: false }] }],
      getActiveId: () => 'd1',
      getActiveDoc: () => ({ id: 'd1', title: '第 1 章', paras: [{ id: 'p1', text: '雨下了整夜。', ai: false }] }),
      setActiveDoc: vi.fn(),
    },
  };
}

let roots: Root[] = [];

function mountWT(actions: WorldTreeActions): void {
  const box = document.createElement('div');
  document.body.appendChild(box);
  act(() => {
    const r = mountWorldtree(box, { actions });
    if (r) roots.push(r);
  });
}

function wtActions(): WorldTreeActions & Record<string, ReturnType<typeof vi.fn>> {
  return {
    pickNode: vi.fn(),
    enterNode: vi.fn(),
    closeMoment: vi.fn(),
    switchBranch: vi.fn(),
    forkAt: vi.fn(),
    askRollback: vi.fn(),
    createRoot: vi.fn(),
    jumpToPara: vi.fn(),
    close: vi.fn(),
    refresh: vi.fn(),
    setProgress: vi.fn(),
    enterMoment: vi.fn(),
    setPage: vi.fn(),
    switchToBranch: vi.fn(),
    askRenameBranch: vi.fn(),
    askNoteBranch: vi.fn(),
    archiveBranch: vi.fn(),
    askDiscard: vi.fn(),
    askDeleteBranch: vi.fn(),
    newBranch: vi.fn(),
  } as unknown as WorldTreeActions & Record<string, ReturnType<typeof vi.fn>>;
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  document.body.className = '';
  document.body.innerHTML = '';
  resetWorldtree();
  resetChrome();
});

afterEach(() => {
  for (const r of roots) act(() => r.unmount());
  roots = [];
  cleanup();
  document.body.innerHTML = '';
});

/* ======================= commands/worldtree ======================= */

describe('T3 · commands/worldtree', () => {
  it('open：body.worldtree-open + chrome.activeView=worldtree + 读树出视图/布局/边；close 还原', async () => {
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches: [branch()], nodes: SEED_NODES }) });
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    expect(document.body.classList.contains('worldtree-open')).toBe(true);
    expect(wt.isOpen()).toBe(true);
    const snap = getWorldtree();
    expect(snap.open).toBe(true);
    expect(snap.bookId).toBe('book1');
    expect(snap.view!.rows).toHaveLength(1);
    expect(snap.view!.rows[0]!.nodes.map((n) => n.label)).toEqual(['N0', 'N1', 'N2']);
    expect(snap.layout!.nodes.map((n) => n.id)).toEqual(['n0', 'n1', 'n2']);
    expect(snap.layout!.nodes[0]!.x).toBeLessThan(snap.layout!.nodes[1]!.x);
    expect(snap.layout!.nodes[1]!.x).toBeLessThan(snap.layout!.nodes[2]!.x);
    expect(snap.edges.map((e) => `${e.source}>${e.target}`).sort()).toEqual(['n0>n1', 'n1>n2']);
    expect(snap.selectedId).toBe('n0');
    // 读库调了 showEditorLayer（互斥层先切回编辑器）
    expect(ctx.commands.shelf.showEditorLayer).toHaveBeenCalled();
    wt.close();
    expect(document.body.classList.contains('worldtree-open')).toBe(false);
    expect(wt.isOpen()).toBe(false);
    expect(getWorldtree().open).toBe(false);
  });

  it('pickNode：单击节点选中并开时刻面板；再点同节点收起；点空白取消选中', async () => {
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches: [branch()], nodes: SEED_NODES }) });
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    await act(async () => {
      await wt.pickNode('n1');
    });
    expect(getWorldtree().selectedId).toBe('n1');
    expect(getWorldtree().detailOpen).toBe(true);
    expect(getWorldtree().moment!.label).toBe('N1');
    // 再点同一节点 → 收起时刻面板
    await act(async () => {
      await wt.pickNode('n1');
    });
    expect(getWorldtree().detailOpen).toBe(false);
    expect(getWorldtree().selectedId).toBe('n1');
    // enterNode 直接开面板
    await act(async () => {
      await wt.enterNode('n2');
    });
    expect(getWorldtree().selectedId).toBe('n2');
    expect(getWorldtree().detailOpen).toBe(true);
    expect(getWorldtree().moment!.label).toBe('N2');
    expect(getWorldtree().moment!.storyTime).toBe(2);
    // 世界变化/人物来自快照链
    expect(getWorldtree().moment!.people[0]!.name).toBe('林澈');
    // 事件段：n2 无 p_refs → 空
    expect(getWorldtree().moment!.paras).toEqual([]);
    wt.closeMoment();
    expect(getWorldtree().detailOpen).toBe(false);
    // 点空白 → 取消选中
    await act(async () => {
      await wt.pickNode('');
    });
    expect(getWorldtree().selectedId).toBe('');
  });

  it('空世界：rows=[] → createRoot 建主线 + 根节点 N0；toast 提示', async () => {
    const repo = createLocalWorldTreeRepo({ storage: memStore() });
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    expect(getWorldtree().view!.rows).toEqual([]);
    expect(getWorldtree().layout!.nodes).toEqual([]);
    await act(async () => {
      await wt.createRoot();
    });
    const snap = getWorldtree();
    expect(snap.view!.rows).toHaveLength(1);
    expect(snap.view!.rows[0]!.isMain).toBe(true);
    expect(snap.view!.rows[0]!.nodes[0]!.label).toBe('N0');
    expect(snap.view!.rows[0]!.nodes[0]!.beat).toBe('起点');
    expect(snap.selectedId).toBe(snap.layout!.nodes[0]!.id);
    expect((await repo.listBranches('book1')).length).toBe(1);
    expect(toast).toHaveBeenCalled();
  });

  it('forkAt：新枝「分岔 1」+ 复制祖先链与分岔点 + 新枝成为当前 + toast「已建立「分岔 1」，已切到该枝」', async () => {
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches: [branch()], nodes: SEED_NODES }) });
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    let res: any = null;
    await act(async () => {
      res = await wt.forkAt('n1');
    });
    expect(res.ok).toBe(true);
    const snap = getWorldtree();
    expect(snap.view!.rows.map((r) => r.name)).toEqual(['主线', '分岔 1']);
    expect(snap.view!.rows[1]!.isFork).toBe(true);
    expect(snap.view!.rows[1]!.forkedAtNodeId).toBe('n1');
    expect(snap.activeBranchId).toBe(res.branchId);
    expect(snap.selectedId).toBe(res.nodeId);
    expect(snap.view!.forks).toBe(1);
    // 分岔枝头从母枝分岔点连虚线边
    const forkEdge = snap.edges.find((e) => e.fork)!;
    expect(forkEdge.source).toBe('n1');
    // 边连到新枝行的枝头节点（祖先链根副本）；res.nodeId 是分岔点副本（新枝尾、新枝当前选中）
    const copiedRowTarget = forkEdge.target;
    expect(copiedRowTarget).not.toBe(res.nodeId);
    expect(toast).toHaveBeenCalledWith('已建立「分岔 1」，已切到该枝');
    // 枝表 + 节点都落库：FR-02 复制祖先链 + 分岔点（n0→n1 两个副本，新 id）
    const branches = await repo.listBranches('book1');
    expect(branches.map((b) => b.name)).toEqual(['主线', '分岔 1']);
    const copied = await repo.listNodes(res.branchId);
    expect(copied).toHaveLength(2);
    expect(copied.map((n) => n.beat)).toEqual(['雨夜起点', '他推开门']);
    expect(copied[1]!.id).toBe(res.nodeId);
    expect(copied[0]!.id).toBe(copiedRowTarget);
    expect(copied[0]!.parentId).toBeNull();
    expect(copied[1]!.parentId).toBe(copied[0]!.id);

    // 再分岔一次 → 「分岔 2」（号递增）
    await act(async () => {
      await wt.open();
    });
    let res2: any = null;
    await act(async () => {
      res2 = await wt.forkAt('n2');
    });
    expect(res2.ok).toBe(true);
    expect(getWorldtree().view!.rows.map((r) => r.name)).toEqual(['主线', '分岔 1', '分岔 2']);
  });

  it('rollback：移动指针不删历史 + toast 说明后面节点还在；askRollback 走确认弹窗', async () => {
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches: [branch()], nodes: SEED_NODES }) });
    const openConfirmDlg = vi.fn((_t: string, _d: string, cb: () => void) => cb());
    const ctx = makeCtx({ system: { openConfirmDlg } });
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    let res: any = null;
    await act(async () => {
      res = await wt.rollback('n0');
    });
    expect(res).toEqual({ ok: true, behind: 2 });
    expect(getWorldtree().pointerId).toBe('n0');
    expect(getWorldtree().selectedId).toBe('n0');
    expect(getWorldtree().view!.rows[0]!.nodes).toHaveLength(3); // 历史没被删
    expect(toast).toHaveBeenCalledWith('已回到这里；后面 2 个节点还在，可再切回去');

    openConfirmDlg.mockClear();
    await act(async () => {
      wt.askRollback('n1');
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(openConfirmDlg).toHaveBeenCalledTimes(1);
    expect(String(openConfirmDlg.mock.calls[0]![0])).toContain('回到 N1？');
    expect(getWorldtree().pointerId).toBe('n1');
  });

  it('switchBranch：切当前枝并选中该枝首节点', async () => {
    const branches = [branch(), branch({ id: 'fork1', name: '分岔 1', isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n1' })];
    const nodes = [...SEED_NODES, node({ id: 'f0', branchId: 'fork1', beat: '另一条路' })];
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches, nodes }) });
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    await act(async () => {
      await wt.switchBranch('fork1');
    });
    expect(getWorldtree().activeBranchId).toBe('fork1');
    expect(getWorldtree().selectedId).toBe('f0');
    // 分岔枝的节点编号按枝内深度：f0 = N0
    expect(getWorldtree().moment!.label).toBe('N0');
    // 切枝 toast：有节点 → 「正文跟着换了」
    expect(toast).toHaveBeenCalledWith('已切到「分岔 1」，正文已换成该枝');
    // 再切同一枝不重复提示；切到空枝 → 空枝文案
    vi.mocked(toast).mockClear();
    await act(async () => {
      await wt.switchBranch('fork1');
    });
    expect(toast).not.toHaveBeenCalled();
  });

  it('switchBranch：切到空枝 → 选中清空 + 空枝 toast', async () => {
    const branches = [branch(), branch({ id: 'blank', name: '空枝甲', isMain: false })];
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches, nodes: SEED_NODES }) });
    const wt = createWorldtreeCommands(makeCtx() as any, { repo, currentBookId: () => 'book1' });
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

  it('jumpToPara：按段落 id 在高亮 1.2s 后摘；找不到返 false', async () => {
    document.body.innerHTML = '<div id="prose"><p class="para" data-id="p1">雨下了整夜。</p></div>';
    const repo = createLocalWorldTreeRepo({ storage: memStore() });
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    expect(wt.jumpToPara('p1')).toBe(true);
    const el = document.querySelector('#prose p.para[data-id="p1"]')!;
    expect(el.classList.contains('ref-hit')).toBe(true);
    expect(wt.jumpToPara('nope')).toBe(false);
    await new Promise((r) => setTimeout(r, 1300));
    expect(el.classList.contains('ref-hit')).toBe(false);
  });

  it('setProgress：手改四态落库 + 重读 + toast；非法值/不存在的节点 ok:false', async () => {
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches: [branch()], nodes: SEED_NODES }) });
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    let res: any = null;
    await act(async () => {
      res = await wt.setProgress('n2', 'skipped');
    });
    expect(res).toEqual({ ok: true });
    const row = getWorldtree().view!.rows[0]!;
    const n2 = row.nodes.find((c) => c.id === 'n2')!;
    expect(n2.progress).toBe('skipped');
    expect(n2.glyph).toBe('◇');
    expect(toast).toHaveBeenCalledWith('节点已标为「已忽略」');
    const saved = (await repo.listNodes('main')).find((n) => n.id === 'n2')!;
    expect(saved.progress).toBe('skipped');
    // 非法进度值 / 不存在节点
    expect(await wt.setProgress('n2', 'bogus')).toEqual({ ok: false });
    expect(await wt.setProgress('nope', 'landed')).toEqual({ ok: false });
  });

  it('enterMoment：有正文段 → 关树并跳主段高亮；没绑正文 → 关树把光标放到正文末段', async () => {
    document.body.innerHTML = '<div id="prose"><p class="para" data-id="p1">雨下了整夜。</p><p class="para" data-id="p9">屋里没有人。</p></div>';
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches: [branch()], nodes: SEED_NODES }) });
    const placeCaretEnd = vi.fn();
    const ctx = makeCtx({ editor: { placeCaretEnd } });
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    // n0 有 p_refs=['p1'] → 跳主段并关树
    let res: any = null;
    await act(async () => {
      res = await wt.enterMoment('n0');
    });
    expect(res).toEqual({ ok: true });
    expect(wt.isOpen()).toBe(false);
    expect(document.querySelector('#prose p.para[data-id="p1"]')!.classList.contains('ref-hit')).toBe(true);

    // n2 没绑正文 → 重新开树进 n2 → 关树 + 光标落末段 + toast
    await act(async () => {
      await wt.open();
      await wt.enterNode('n2');
    });
    vi.mocked(toast).mockClear();
    await act(async () => {
      res = await wt.enterMoment('n2');
    });
    expect(res).toEqual({ ok: true });
    expect(wt.isOpen()).toBe(false);
    expect(placeCaretEnd).toHaveBeenCalledTimes(1);
    const last = document.querySelector('#prose p.para[data-id="p9"]')!;
    expect(placeCaretEnd.mock.calls[0]![0]).toBe(last);
    expect(toast).toHaveBeenCalledWith('光标已放到正文（N2），从这里开始写');
  });

  it('S6 分枝管理命令：setPage / renameBranch（空名 + 重名只提示）/ setBranchNote / archiveBranch（主线拒绝 + 恢复）', async () => {
    const branches = [branch(), branch({ id: 'fork1', name: '分岔 1', isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n1' })];
    const nodes = [...SEED_NODES, node({ id: 'f0', branchId: 'fork1', beat: '另一条路' })];
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches, nodes }) });
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    expect(getWorldtree().page).toBe('tree');
    wt.setPage('list');
    expect(getWorldtree().page).toBe('list');
    wt.setPage('tree');
    expect(getWorldtree().page).toBe('tree');
    expect(getWorldtree().branchList!.rows.map((r) => r.branchId)).toEqual(['main', 'fork1']);

    // 重命名：改成与主线同名 → 成功但 toast 只提示；空名 → 占位「未命名分枝」
    vi.mocked(toast).mockClear();
    let r: any = null;
    await act(async () => {
      r = await wt.renameBranch('fork1', '主线');
    });
    expect(r).toEqual({ ok: true, duplicated: true });
    expect(toast).toHaveBeenCalledWith('已有同名分枝（只提示，不拦）');
    expect((await repo.listBranches('book1')).find((b) => b.id === 'fork1')!.name).toBe('主线');
    await act(async () => {
      r = await wt.renameBranch('fork1', '   ');
    });
    expect(r).toEqual({ ok: true, duplicated: false });
    const row = getWorldtree().branchList!.rows.find((x) => x.branchId === 'fork1')!;
    expect(row.displayName).toBe('未命名分枝');
    expect(row.name).toBe('');
    // 改备注（空串清掉）
    await act(async () => {
      r = await wt.setBranchNote('fork1', ' 试过一次 ');
    });
    expect(r).toEqual({ ok: true });
    expect(getWorldtree().branchList!.rows.find((x) => x.branchId === 'fork1')!.note).toBe('试过一次');
    await act(async () => {
      await wt.setBranchNote('fork1', '');
    });
    expect(getWorldtree().branchList!.rows.find((x) => x.branchId === 'fork1')!.note).toBe('');

    // 归档：主线不能归档；分岔枝归档后状态翻转 + toast；再调恢复 active
    vi.mocked(toast).mockClear();
    await act(async () => {
      r = await wt.archiveBranch('main');
    });
    expect(r).toEqual({ ok: false });
    expect(toast).toHaveBeenCalledWith('主线不能归档');
    await act(async () => {
      r = await wt.archiveBranch('fork1');
    });
    expect(r).toEqual({ ok: true });
    let list = getWorldtree().branchList!;
    expect(list.rows.find((x) => x.branchId === 'fork1')!.status).toBe('archived');
    expect(list.archivedCount).toBe(1);
    expect(toast).toHaveBeenCalledWith('已归档（列表折叠，随时可恢复）');
    await act(async () => {
      r = await wt.archiveBranch('fork1');
    });
    expect(getWorldtree().branchList!.rows.find((x) => x.branchId === 'fork1')!.status).toBe('active');
    expect(toast).toHaveBeenCalledWith('已恢复在用');
    // 归档不影响正文与指针：节点还在
    expect((await repo.listNodes('fork1')).map((n) => n.id)).toEqual(['f0']);
  });

  it('S6 废弃 / 删除分枝：主线/当前枝拒绝废弃 + 确认弹窗；删除非主线枝（有节点/空枝）确认后连带节点删除，删当前枝回母枝', async () => {
    const branches = [
      branch(),
      branch({ id: 'fork1', name: '分岔 1', isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n1' }),
      branch({ id: 'fork2', name: '分岔 2', isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n2' }),
      branch({ id: 'empty1', name: '分岔 3', isMain: false, parentBranchId: 'main' }),
    ];
    const nodes = [...SEED_NODES, node({ id: 'f0', branchId: 'fork1', beat: '另一条路' }), node({ id: 'g0', branchId: 'fork2', beat: '又一条路' })];
    const openConfirmDlg = vi.fn((_t: string, _d: string, cb: () => void) => cb());
    const openInputDlg = vi.fn((_t: string, _d: string, _v: string, cb: (v: string) => void) => cb('手改的名字'));
    const ctx = makeCtx({ system: { openConfirmDlg, openInputDlg } });
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches, nodes }) });
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    // 主线不能废弃 / 不能删除
    vi.mocked(toast).mockClear();
    let r: any = null;
    await act(async () => {
      r = await wt.discardBranch('main');
    });
    expect(r).toEqual({ ok: false });
    expect(toast).toHaveBeenCalledWith('主线不能废弃');
    expect(wt.askDeleteBranch('main')).toBe(false);
    expect(await wt.deleteBranch('main')).toEqual({ ok: false });
    expect(toast).toHaveBeenCalledWith('主线不能删除');
    // 当前枝（切到 fork1 后）不能废弃
    await act(async () => {
      await wt.switchBranch('fork1');
    });
    vi.mocked(toast).mockClear();
    await act(async () => {
      r = await wt.discardBranch('fork1');
    });
    expect(r).toEqual({ ok: false });
    expect(toast).toHaveBeenCalledWith('当前分枝不能废弃，先切到别的分枝');
    // 非当前非主线枝：askDiscard 走确认弹窗 → 状态 discarded；再 askDiscard 直接恢复
    openConfirmDlg.mockClear();
    vi.mocked(toast).mockClear();
    await act(async () => {
      wt.askDiscard('fork2');
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(openConfirmDlg).toHaveBeenCalledTimes(1);
    expect(String(openConfirmDlg.mock.calls[0]![0])).toContain('废弃这条分枝？');
    expect(String(openConfirmDlg.mock.calls[0]![1])).toContain('仍占着名字');
    let list = getWorldtree().branchList!;
    expect(list.rows.find((x) => x.branchId === 'fork2')!.status).toBe('discarded');
    expect(list.discardedCount).toBe(1);
    expect(toast).toHaveBeenCalledWith('已废弃（默认不显示，仍占名字）');
    vi.mocked(toast).mockClear();
    openConfirmDlg.mockClear();
    await act(async () => {
      wt.askDiscard('fork2');
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(openConfirmDlg).not.toHaveBeenCalled();
    expect(getWorldtree().branchList!.rows.find((x) => x.branchId === 'fork2')!.status).toBe('active');
    expect(toast).toHaveBeenCalledWith('已恢复在用');

    // 删除有节点的非当前枝：确认弹窗写明连带节点数 → 枝与节点一并删、名字释放
    openConfirmDlg.mockClear();
    vi.mocked(toast).mockClear();
    await act(async () => {
      wt.askDeleteBranch('fork2');
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(openConfirmDlg).toHaveBeenCalledTimes(1);
    expect(String(openConfirmDlg.mock.calls[0]![0])).toContain('删除这条分枝？');
    expect(String(openConfirmDlg.mock.calls[0]![1])).toContain('1 个节点');
    expect(toast).toHaveBeenCalledWith('已删除分枝「分岔 2」（连带 1 个节点，不可恢复）');
    expect(getWorldtree().branchList!.rows.map((x) => x.branchId)).toEqual(['main', 'fork1', 'empty1']);
    expect(await repo.listNodes('fork2')).toEqual([]);
    expect((await repo.listBranches('book1')).map((b) => b.id)).toEqual(['main', 'fork1', 'empty1']);

    // 删除当前枝（fork1 当前）：自动回到母枝（main）
    await act(async () => {
      wt.askDeleteBranch('fork1');
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(getWorldtree().activeBranchId).toBe('main');
    expect(getWorldtree().selectedId).toBe('n0');
    // 删除空枝：确认弹窗标题「删除这条空枝？」；成功
    openConfirmDlg.mockClear();
    await act(async () => {
      wt.askDeleteBranch('empty1');
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(String(openConfirmDlg.mock.calls[0]![0])).toContain('删除这条空枝？');
    expect(getWorldtree().branchList!.rows.map((x) => x.branchId)).toEqual(['main']);
    expect((await repo.listBranches('book1')).map((b) => b.id)).toEqual(['main']);

    // 重命名 / 改备注弹窗入口：走系统输入弹窗并落库（用 fork1 已删 → 换 main 不能删但可改名）
    await act(async () => {
      wt.askRenameBranch('main');
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(openInputDlg).toHaveBeenCalledTimes(1);
    expect(String(openInputDlg.mock.calls[0]![0])).toBe('重命名分枝');
    expect((await repo.listBranches('book1')).find((b) => b.id === 'main')!.name).toBe('手改的名字');
    await act(async () => {
      wt.askNoteBranch('main');
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(String(openInputDlg.mock.calls[1]![0])).toBe('改备注');
    expect(getWorldtree().branchList!.rows.find((x) => x.branchId === 'main')!.note).toBe('手改的名字');
  });

  it('S6 newBranch / switchToBranch：新建空枝默认「分岔 N」、成为当前、空枝选中清空；切回该枝回世界树视图', async () => {
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches: [branch()], nodes: SEED_NODES }) });
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    vi.mocked(toast).mockClear();
    let res: any = null;
    await act(async () => {
      res = await wt.newBranch();
    });
    expect(res.ok).toBe(true);
    expect(toast).toHaveBeenCalledWith('已新建空分枝；可以先从某一点分岔，或直接切过去写');
    let snap = getWorldtree();
    expect(snap.activeBranchId).toBe(res.branchId);
    expect(snap.selectedId).toBe('');
    expect(snap.detailOpen).toBe(false);
    const row = snap.branchList!.rows.find((r) => r.branchId === res.branchId)!;
    expect(row.displayName).toBe('分岔 1');
    expect(row.isEmpty).toBe(true);
    expect(row.isCurrent).toBe(true);
    expect(row.isFork).toBe(true);
    // 再建一条 → 「分岔 2」
    let res2: any = null;
    await act(async () => {
      res2 = await wt.newBranch();
    });
    expect(getWorldtree().branchList!.rows.find((r) => r.branchId === res2.branchId)!.displayName).toBe('分岔 2');
    // 切到这里：空枝也可切 + 自动回 tree 页
    await act(async () => {
      wt.setPage('list');
      await wt.switchToBranch('main');
    });
    snap = getWorldtree();
    expect(snap.page).toBe('tree');
    expect(snap.activeBranchId).toBe('main');
    expect(snap.selectedId).toBe('n0');
    // 切到空枝：选中清空、不替它挑节点
    await act(async () => {
      await wt.switchToBranch(res.branchId);
    });
    snap = getWorldtree();
    expect(snap.activeBranchId).toBe(res.branchId);
    expect(snap.selectedId).toBe('');
    // 删除当前空枝 → 自动切回主线
    let del: any = null;
    await act(async () => {
      del = await wt.deleteBranch(res.branchId);
    });
    expect(del).toEqual({ ok: true });
    expect(toast).toHaveBeenCalledWith('已删除分枝「分岔 1」（名字已释放）');
    snap = getWorldtree();
    expect(snap.activeBranchId).toBe('main');
    expect(snap.branchList!.rows.map((r) => r.branchId)).toEqual(['main', res2.branchId]);
  });

  it('读失败：置 error 不抛', async () => {
    const repo = {
      listBranches: async () => {
        throw new Error('disk');
      },
      listNodes: async () => [],
      appendNode: async () => ({ ok: false as const, code: 'stale' as const }),
      updateNodeProgress: async () => ({ ok: false }),
      deleteNode: async () => ({ ok: false }),
    };
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo: repo as any, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    expect(getWorldtree().error).toContain('读取世界树失败');
    expect(getWorldtree().loading).toBe(false);
  });
});

/* ======================= 岛：元素投影 + 渲染 ======================= */

describe('T3 · WorldTreeIsland + buildFlowElements', () => {
  async function loadIntoStore(): Promise<void> {
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches: [branch()], nodes: SEED_NODES }) });
    const ctx = makeCtx();
    const wt = createWorldtreeCommands(ctx as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
  }

  it('buildFlowElements：3 节点 2 边、显式宽高 + handles、只读属性；分岔虚线边', async () => {
    await loadIntoStore();
    const snap = getWorldtree();
    const { nodes, edges } = buildFlowElements(snap);
    expect(nodes).toHaveLength(3);
    expect(edges).toHaveLength(2);
    for (const n of nodes) {
      expect(n.width).toBe(168);
      expect(n.height).toBe(58);
      expect(n.draggable).toBe(false);
      expect(n.selectable).toBe(false);
      expect((n as any).handles).toHaveLength(2);
      expect(n.type).toBe('wt');
    }
    const first = nodes.find((n) => n.id === 'n0')!;
    expect((first.data as any).label).toBe('N0');
    expect((first.data as any).glyph).toBe('●');
    expect((first.data as any).rowHead).toBe(true);
    expect((first.data as any).isCurrent).toBe(true);
    expect((nodes.find((n) => n.id === 'n1')!.data as any).rowHead).toBe(false);

    setWorldtree({ view: null, layout: null, edges: [] });
    expect(buildFlowElements(getWorldtree())).toEqual({ nodes: [], edges: [] });
  });

  it('挂载：xyflow 只读树渲染 3 节点 2 边；点节点 → actions.pickNode；时刻面板显示该刻世界', async () => {
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches: [branch()], nodes: SEED_NODES }) });
    const wt = createWorldtreeCommands(makeCtx() as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    await act(async () => {
      await wt.enterNode('n0');
    });
    const actions = wtActions();
    mountWT(actions);
    expect(document.querySelectorAll('.react-flow__node').length).toBe(3);
    expect(document.querySelectorAll('.react-flow__edge').length).toBe(2);
    expect(document.querySelectorAll('[data-testid="wtNode"]').length).toBe(3);
    expect(document.querySelectorAll('.react-flow__handle.connectable').length).toBe(0);
    // 点节点 → pickNode
    const nodeEl = document.querySelector('.react-flow__node[data-id="n1"]') as HTMLElement;
    expect(nodeEl).not.toBeNull();
    fireEvent.click(nodeEl);
    expect(actions.pickNode).toHaveBeenCalledWith('n1');
    // 时刻面板（n0 选中 + detailOpen）
    const moment = document.querySelector('[data-testid="wtMoment"]') as HTMLElement;
    expect(moment).not.toBeNull();
    expect(moment.textContent).toContain('N0');
    expect(moment.textContent).toContain('故事时间 N0');
    expect(moment.textContent).toContain('linche · name → 林澈');
    expect(moment.textContent).toContain('林澈');
    expect(moment.textContent).toContain('雨下了整夜');
    // 节点卡摘要（§12.3）：n0 有 1 个角色 → 显示 1人；hover 浮层有自身 stateDelta
    const n0el = document.querySelector('[data-testid="wtNode"][data-node-id="n0"]') as HTMLElement;
    expect(n0el.querySelector('[data-testid="wtMeta"]')!.textContent).toContain('1人');
    expect(n0el.querySelector('[data-testid="wtDelta"]')!.textContent).toContain('linche · name → 林澈');
    // 进度点 → 弹四选一 → 点「已忽略」→ actions.setProgress(id, 'skipped')
    fireEvent.click(n0el.querySelector('[data-testid="wtProgBtn"]')!);
    expect(n0el.querySelectorAll('[data-testid="wtProgOpt"]').length).toBe(4);
    fireEvent.click(n0el.querySelector('[data-progress-value="skipped"]')!);
    expect(actions.setProgress).toHaveBeenCalledWith('n0', 'skipped');
    // 时刻面板页脚：有正文段 → 「进入这一刻」
    const enterBtn = document.querySelector('[data-testid="wtEnterBtn"]') as HTMLButtonElement;
    expect(enterBtn.textContent).toBe('进入这一刻');
    fireEvent.click(enterBtn);
    expect(actions.enterMoment).toHaveBeenCalledWith('n0');
    fireEvent.click(document.querySelector('[data-testid="wtForkBtn"]')!);
    expect(actions.forkAt).toHaveBeenCalledWith('n0');
    fireEvent.click(document.querySelector('[data-testid="wtRollbackBtn"]')!);
    expect(actions.askRollback).toHaveBeenCalledWith('n0');
    fireEvent.click(document.querySelector('[data-testid="wtMoment"] .wt-moment-close')!);
    expect(actions.closeMoment).toHaveBeenCalled();
    // 枝行点选 → switchBranch
    fireEvent.click(document.querySelector('[data-branch-row="main"]')!);
    expect(actions.switchBranch).toHaveBeenCalledWith('main');
    // 刷新 / 列表
    fireEvent.click(document.querySelector('[data-testid="wtRefreshBtn"]')!);
    expect(actions.refresh).toHaveBeenCalled();
    fireEvent.click(document.querySelector('[data-testid="wtCloseBtn"]')!);
    expect(actions.close).toHaveBeenCalled();
  });

  it('S6 分枝列表页：页签互切、行状态点/名字/备注/节点数、⋯ 行菜单、展开节点链、空态', async () => {
    const branches = [
      branch(),
      branch({ id: 'fork1', name: '分岔 1', isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n1', note: '试过一次', updatedAt: '2026-12-31T08:00:00.000Z' }),
      branch({ id: 'empty1', name: '', isMain: false }),
    ];
    const nodes = [...SEED_NODES, node({ id: 'f0', branchId: 'fork1', beat: '另一条路' })];
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches, nodes }) });
    const wt = createWorldtreeCommands(makeCtx() as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    wt.setPage('list');
    const actions = wtActions();
    mountWT(actions);
    // 头部页签：分枝列表高亮；点「世界树」→ setPage('tree')
    const listTab = document.querySelector('[data-testid="wtPageList"]') as HTMLButtonElement;
    expect(listTab.className).toContain('on');
    expect(listTab.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(document.querySelector('[data-testid="wtPageTree"]')!);
    expect(actions.setPage).toHaveBeenCalledWith('tree');
    // 关闭按钮语义已改为「← 编辑」
    expect(document.querySelector('[data-testid="wtCloseBtn"]')!.textContent).toContain('← 编辑');
    // 列表：3 行（主线当前 ● / 分岔 1 ○ / 空名占位「未命名分枝」）
    const rows = Array.from(document.querySelectorAll('[data-testid="wtBranchRow"]')) as HTMLElement[];
    expect(rows.length).toBe(3);
    const mainRow = rows.find((r) => r.dataset.branchId === 'main')!;
    expect(mainRow.dataset.current).toBe('1');
    expect(mainRow.querySelector('.wt-brow-dot')!.textContent).toBe('●');
    expect(mainRow.querySelector('[data-testid="wtBranchName"]')!.textContent).toBe('主线');
    expect(mainRow.querySelector('[data-testid="wtBranchCount"]')!.textContent).toContain('3 个节点');
    const forkRow = rows.find((r) => r.dataset.branchId === 'fork1')!;
    expect(forkRow.querySelector('.wt-brow-dot')!.textContent).toBe('○');
    expect(forkRow.querySelector('[data-testid="wtBranchNote"]')!.textContent).toBe('试过一次');
    expect(forkRow.querySelector('.wt-fork-badge')).not.toBeNull();
    // P1：最后改动时间 + 新世界徽标槽位（无 settingDiff 不挂）
    expect(forkRow.querySelector('[data-testid="wtBranchTime"]')).not.toBeNull();
    expect(forkRow.querySelector('[data-testid="wtNewWorldBadge"]')).toBeNull();
    const emptyRow = rows.find((r) => r.dataset.branchId === 'empty1')!;
    expect(emptyRow.querySelector('[data-testid="wtBranchName"]')!.textContent).toBe('未命名分枝');
    // P2：统计条不再重复「当前：X」（由行 ● 表达）
    expect(document.querySelector('[data-testid="wtListStats"]')!.textContent).toContain('共 3 条');
    expect(document.querySelector('[data-testid="wtListStats"]')!.textContent).not.toContain('当前：');
    // P0：行操作收进 ⋯ 菜单（默认不展开，菜单项不占行）
    expect(document.querySelector('[data-testid="wtBranchMenu"]')).toBeNull();
    expect(document.querySelector('[data-testid="wtBranchSwitch"]')).toBeNull();
    // 展开节点链
    expect(document.querySelector('[data-testid="wtBranchNodes"]')).toBeNull();
    fireEvent.click(mainRow.querySelector('[data-testid="wtBranchExpand"]')!);
    const nodesBox = mainRow.querySelector('[data-testid="wtBranchNodes"]') as HTMLElement;
    expect(nodesBox).not.toBeNull();
    expect(nodesBox.querySelectorAll('.wt-brow-node').length).toBe(3);
    expect(nodesBox.textContent).toContain('N0');
    // 打开 ⋯ 菜单 → 行操作回调 + 菜单收合
    fireEvent.click(mainRow.querySelector('[data-testid="wtBranchMore"]')!);
    const menu = mainRow.querySelector('[data-testid="wtBranchMenu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(mainRow.querySelector('[data-testid="wtBranchMore"]')!.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(menu.querySelector('[data-testid="wtBranchSwitch"]')!);
    expect(actions.switchToBranch).toHaveBeenCalledWith('main');
    expect(mainRow.querySelector('[data-testid="wtBranchMenu"]')).toBeNull();
    // 主线菜单没有归档/废弃/删除
    fireEvent.click(mainRow.querySelector('[data-testid="wtBranchMore"]')!);
    expect(mainRow.querySelector('[data-testid="wtBranchArchive"]')).toBeNull();
    expect(mainRow.querySelector('[data-testid="wtBranchDiscard"]')).toBeNull();
    expect(mainRow.querySelector('[data-testid="wtBranchDelete"]')).toBeNull();
    // 分岔枝菜单：重命名 / 改备注 / 归档 / 废弃 / 删除
    fireEvent.click(forkRow.querySelector('[data-testid="wtBranchMore"]')!);
    const fm = forkRow.querySelector('[data-testid="wtBranchMenu"]') as HTMLElement;
    fireEvent.click(fm.querySelector('[data-testid="wtBranchRename"]')!);
    expect(actions.askRenameBranch).toHaveBeenCalledWith('fork1');
    fireEvent.click(forkRow.querySelector('[data-testid="wtBranchMore"]')!);
    fireEvent.click(forkRow.querySelector('[data-testid="wtBranchNoteBtn"]')!);
    expect(actions.askNoteBranch).toHaveBeenCalledWith('fork1');
    fireEvent.click(forkRow.querySelector('[data-testid="wtBranchMore"]')!);
    fireEvent.click(forkRow.querySelector('[data-testid="wtBranchArchive"]')!);
    expect(actions.archiveBranch).toHaveBeenCalledWith('fork1');
    fireEvent.click(forkRow.querySelector('[data-testid="wtBranchMore"]')!);
    fireEvent.click(forkRow.querySelector('[data-testid="wtBranchDiscard"]')!);
    expect(actions.askDiscard).toHaveBeenCalledWith('fork1');
    fireEvent.click(forkRow.querySelector('[data-testid="wtBranchMore"]')!);
    fireEvent.click(forkRow.querySelector('[data-testid="wtBranchDelete"]')!);
    expect(actions.askDeleteBranch).toHaveBeenCalledWith('fork1');
    // 空枝也有删除
    fireEvent.click(emptyRow.querySelector('[data-testid="wtBranchMore"]')!);
    fireEvent.click(emptyRow.querySelector('[data-testid="wtBranchDelete"]')!);
    expect(actions.askDeleteBranch).toHaveBeenCalledWith('empty1');
    // Escape 关菜单
    fireEvent.click(forkRow.querySelector('[data-testid="wtBranchMore"]')!);
    fireEvent.keyDown(forkRow.querySelector('[data-testid="wtBranchMenu"]')!, { key: 'Escape' });
    expect(forkRow.querySelector('[data-testid="wtBranchMenu"]')).toBeNull();
    // 危险项颜色走 --hard 令牌（不是不存在的 --danger）
    expect(SHELL_CSS).toContain('.wt-brow-menu-item.is-danger { color: var(--hard); }');
    expect(SHELL_CSS).not.toContain('var(--danger');
    // 新建分枝
    fireEvent.click(document.querySelector('[data-testid="wtNewBranchBtn"]')!);
    expect(actions.newBranch).toHaveBeenCalled();
    // 空态（无分枝）
    act(() => {
      setWorldtree({
        branchList: { rows: [], activeCount: 0, archivedCount: 0, discardedCount: 0, currentName: '' },
      });
    });
    const emptyBox = document.querySelector('[data-testid="wtListEmpty"]') as HTMLElement;
    expect(emptyBox).not.toBeNull();
    expect(emptyBox.textContent).toContain('还没有分岔');
    expect(emptyBox.textContent).toContain('在这里分岔');
    fireEvent.click(emptyBox.querySelector('[data-testid="wtListWriteBtn"]')!);
    expect(actions.close).toHaveBeenCalled();
  });

  it('时间视图：归档/废弃枝降淡（is-dimmed + data-status + 徽标），仍可点；新世界徽标按 settingDiff 挂出', async () => {
    const branches = [
      branch(),
      branch({ id: 'arch', name: '归档枝', isMain: false, status: 'archived' }),
      branch({ id: 'disc', name: '废弃枝', isMain: false, status: 'discarded' }),
      branch({ id: 'nw', name: '新世界枝', isMain: false }),
    ];
    const nodes = [
      ...SEED_NODES,
      node({ id: 'a0', branchId: 'arch', beat: '归档枝头' }),
      node({ id: 'd0', branchId: 'disc', beat: '废弃枝头' }),
      node({
        id: 'w0',
        branchId: 'nw',
        beat: '新世界枝头',
        snapshot: { baseSnapshotId: null, delta: { entityDiffs: [], settingDiff: { magic: '有魔法' } } as never },
      }),
    ];
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches, nodes }) });
    const wt = createWorldtreeCommands(makeCtx() as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    const actions = wtActions();
    mountWT(actions);
    const archBtn = document.querySelector('[data-branch-row="arch"]') as HTMLElement;
    expect(archBtn.className).toContain('is-dimmed');
    expect(archBtn.dataset.status).toBe('archived');
    expect(archBtn.getAttribute('title')).toBe('归档枝（归档）');
    expect(archBtn.querySelector('.wt-st-badge')!.textContent).toBe('归档');
    const discBtn = document.querySelector('[data-branch-row="disc"]') as HTMLElement;
    expect(discBtn.className).toContain('is-dimmed');
    expect(discBtn.dataset.status).toBe('discarded');
    expect(discBtn.getAttribute('title')).toBe('废弃枝（废弃）');
    expect(discBtn.querySelector('.wt-st-badge')!.textContent).toBe('废弃');
    // 降淡只是视觉，仍可点 → switchBranch
    fireEvent.click(archBtn);
    expect(actions.switchBranch).toHaveBeenCalledWith('arch');
    // 普通在用枝不降淡、不带状态徽标
    const nwBtn = document.querySelector('[data-branch-row="nw"]') as HTMLElement;
    expect(nwBtn.className).not.toContain('is-dimmed');
    expect(nwBtn.dataset.status).toBe('active');
    expect(nwBtn.querySelector('.wt-st-badge')).toBeNull();
    // 新世界徽标（列表页）：只有带 settingDiff 的枝有
    act(() => {
      wt.setPage('list');
    });
    const nwRow = document.querySelector('[data-testid="wtBranchRow"][data-branch-id="nw"]') as HTMLElement;
    expect(nwRow.querySelector('[data-testid="wtNewWorldBadge"]')).not.toBeNull();
    expect(nwRow.querySelector('[data-testid="wtNewWorldBadge"]')!.textContent).toBe('新世界');
    const archRow = document.querySelector('[data-testid="wtBranchRow"][data-branch-id="arch"]') as HTMLElement;
    expect(archRow.querySelector('[data-testid="wtNewWorldBadge"]')).toBeNull();
    expect(archRow.dataset.status).toBe('archived');
  });

  it('空树判定：已有空分枝但 0 节点 → 仍显示空世界「＋ 起点」，desc 提示已有分枝', async () => {
    const branches = [branch(), branch({ id: 'blank', name: '空枝甲', isMain: false })];
    const repo = createLocalWorldTreeRepo({ storage: memStore({ branches, nodes: [] }) });
    const wt = createWorldtreeCommands(makeCtx() as any, { repo, currentBookId: () => 'book1' });
    await act(async () => {
      await wt.open();
    });
    const view = getWorldtree().view!;
    expect(view.totalNodes).toBe(0);
    expect(view.rows.length).toBe(2);
    const actions = wtActions();
    mountWT(actions);
    const empty = document.querySelector('[data-testid="wtEmpty"]') as HTMLElement;
    expect(empty).not.toBeNull();
    expect(empty.textContent).toContain('已有分枝但还没有节点');
    fireEvent.click(empty.querySelector('[data-testid="wtCreateRootBtn"]')!);
    expect(actions.createRoot).toHaveBeenCalled();
  });

  it('空态：＋ 起点 按钮 → actions.createRoot；错误态 → 重试', async () => {
    act(() => {
      setWorldtree({
        open: true,
        view: { rows: [], totalNodes: 0, landed: 0, forks: 0, activeBranchId: '' },
        layout: { nodes: [], width: 0, height: 0, rowCenters: [] },
        edges: [],
        loading: false,
        error: '',
      });
    });
    const actions = wtActions();
    mountWT(actions);
    expect(document.querySelector('[data-testid="wtEmpty"]')).not.toBeNull();
    fireEvent.click(document.querySelector('[data-testid="wtCreateRootBtn"]')!);
    expect(actions.createRoot).toHaveBeenCalled();
    act(() => {
      setWorldtree({ error: '读取世界树失败（存储不可用）' });
    });
    expect(document.querySelector('[data-testid="wtError"]')).not.toBeNull();
    fireEvent.click(document.querySelector('[data-testid="wtError"] button')!);
    expect(actions.refresh).toHaveBeenCalled();
  });
});

/* ======================= 静态接线 ======================= */

describe('T3 · 静态接线（index.html / registry / island / shell.css）', () => {
  it('index.html：reactWorldTree 挂载点在、title=" 为 0 处', () => {
    expect(INDEX_HTML).toContain('id="reactWorldTree"');
    expect((INDEX_HTML.match(/\btitle="/g) ?? []).length).toBe(0);
  });

  it('registry.js：worldtree 命令 + 岛 mount 一行；setView 路由 worldtree；sheet 类清理', () => {
    expect(REGISTRY).toContain('createWorldtreeCommands(ctx, { repo: worldTreeRepo, currentBookId: commandsDeps.currentBookId');
    expect(REGISTRY).toContain("mountWorldtree(document.getElementById('reactWorldTree')");
    expect(REGISTRY).toContain("if (view === 'worldtree') { ctx.commands.worldtree.open(); return; }");
    expect(REGISTRY).toContain('var worldTreeRepo = createWorldTreeRepo();');
  });

  it('岛源码：xyflow 只读（不可拖/不可连/不可选）；节点尺寸来自 usecase layoutTree；nodeTypes 放组件外', () => {
    expect(ISLAND_SRC).toContain('nodesDraggable={false}');
    expect(ISLAND_SRC).toContain('nodesConnectable={false}');
    expect(ISLAND_SRC).toContain('elementsSelectable={false}');
    expect(ISLAND_SRC).toContain('const NODE_TYPES = { wt: WorldTreeNode };');
    expect(ISLAND_SRC).toContain("from '@xyflow/react'");
    expect(ISLAND_SRC).not.toContain('@dagrejs/dagre');
  });

  it('shell.css：世界树层/节点卡/时刻面板/手机横向样式在；不新增 layerStack 层', () => {
    expect(SHELL_CSS).toContain('.worldtree-layer {');
    expect(SHELL_CSS).toContain('body.worldtree-open .worldtree-layer');
    expect(SHELL_CSS).toContain('.wt-node {');
    expect(SHELL_CSS).toContain('.wt-moment {');
    expect(SHELL_CSS).toContain('.wt-canvas .react-flow__edge.wt-edge-fork');
    // T3b 段：进度弹层 / hover 变化 / 摘要（纯令牌，不写裸 hex）
    const seg = SHELL_CSS.slice(SHELL_CSS.indexOf('T3b · 节点卡摘要'), SHELL_CSS.indexOf('T4 世界地图'));
    expect(seg.length).toBeGreaterThan(600);
    expect(seg).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(seg).toContain('.wt-prog-pop');
    expect(seg).toContain('.wt-hover');
  });

  it('registry.js：世界树岛 actions 回注 setProgress / enterMoment；岛源码进度四选一 + 页脚「进入这一刻」', () => {
    expect(REGISTRY).toContain('setProgress: function (id, p) { return ctx.commands.worldtree.setProgress(id, p); }');
    expect(REGISTRY).toContain('enterMoment: function (id) { return ctx.commands.worldtree.enterMoment(id); }');
    expect(ISLAND_SRC).toContain('data-testid="wtProgOpt"');
    expect(ISLAND_SRC).toContain('data-testid="wtEnterBtn"');
    expect(ISLAND_SRC).toContain('从这一刻开始写');
    expect(ISLAND_SRC).toContain('data-testid="wtMeta"');
    expect(ISLAND_SRC).toContain('data-testid="wtDelta"');
  });

  it('S6 静态接线：registry 回注分枝管理命令；岛源码列表结构 + 纯令牌 CSS；页签在、关闭按钮改「← 编辑」', () => {
    expect(REGISTRY).toContain('setPage: function (page) { ctx.commands.worldtree.setPage(page); }');
    expect(REGISTRY).toContain('switchToBranch: function (id) { return ctx.commands.worldtree.switchToBranch(id); }');
    expect(REGISTRY).toContain('askRenameBranch: function (id) { ctx.commands.worldtree.askRenameBranch(id); }');
    expect(REGISTRY).toContain('askNoteBranch: function (id) { ctx.commands.worldtree.askNoteBranch(id); }');
    expect(REGISTRY).toContain('archiveBranch: function (id) { return ctx.commands.worldtree.archiveBranch(id); }');
    expect(REGISTRY).toContain('askDiscard: function (id) { ctx.commands.worldtree.askDiscard(id); }');
    expect(REGISTRY).toContain('askDeleteBranch: function (id) { ctx.commands.worldtree.askDeleteBranch(id); }');
    expect(REGISTRY).toContain('newBranch: function () { return ctx.commands.worldtree.newBranch(); }');
    expect(ISLAND_SRC).toContain('data-testid="wtPageTree"');
    expect(ISLAND_SRC).toContain('data-testid="wtPageList"');
    expect(ISLAND_SRC).toContain('data-testid="wtBranchRow"');
    expect(ISLAND_SRC).toContain('data-testid="wtBranchNodes"');
    expect(ISLAND_SRC).toContain('data-testid="wtListEmpty"');
    expect(ISLAND_SRC).toContain('← 编辑');
    expect(ISLAND_SRC).not.toContain('>列表<');
    // S6 CSS 段：在 T4 段前、纯令牌无裸 hex
    const seg = SHELL_CSS.slice(SHELL_CSS.indexOf('S6 · 分枝管理列表'), SHELL_CSS.indexOf('T4 世界地图'));
    expect(seg.length).toBeGreaterThan(600);
    expect(seg).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(seg).toContain('.wt-brow');
    expect(seg).toContain('.wt-pageseg');
    expect(seg).toContain('.wt-brow-menu');
    expect(seg).toContain('.wt-newworld-badge');
    expect(seg).toContain('var(--hard)');
    expect(ISLAND_SRC).toContain('data-testid="wtBranchMore"');
    expect(ISLAND_SRC).toContain('data-testid="wtBranchMenu"');
  });
});
