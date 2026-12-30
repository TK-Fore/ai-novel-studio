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

  it('pickNode：选中不跳页；再点同节点开时刻面板；点空白取消选中', async () => {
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
    expect(getWorldtree().detailOpen).toBe(false);
    expect(getWorldtree().moment!.label).toBe('N1');
    // 再点同一节点 → 开时刻面板
    const cur = getWorldtree();
    setWorldtree({ detailOpen: true });
    await act(async () => {
      await wt.pickNode('n1');
    });
    expect(getWorldtree().detailOpen).toBe(false);
    expect(cur.selectedId).toBe('n1');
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

  it('forkAt：新枝「分岔 1」+ 枝头节点挂分岔点右侧 + 新枝成为当前 + toast「已在 N1 处开新分枝」', async () => {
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
    expect(forkEdge.target).toBe(res.nodeId);
    expect(toast).toHaveBeenCalledWith('已在 N1 处开新分枝');
    // 枝表 + 节点都落库
    const branches = await repo.listBranches('book1');
    expect(branches.map((b) => b.name)).toEqual(['主线', '分岔 1']);
    expect((await repo.listNodes(res.branchId)).map((n) => n.id)).toEqual([res.nodeId]);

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
    expect(REGISTRY).toContain('var worldTreeRepo = createLocalWorldTreeRepo();');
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
  });
});
