// @vitest-environment jsdom
/**
 * bind-node（PRD §13 门禁）：FR-03 章必绑节点 + D11 启用判定 + FR-06 无树自由写。
 * 覆盖：老书不弹条不亮黄点、绑定条三选一（A/B/C）、C 静默标记两轮、
 * 树视图软提示「从章建节点」、直接写静默建起点、S5 底栏 UI。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, fireEvent, renderWithServices as render } from '../ui/test-utils';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { createLocalWorldTreeRepo, WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store';
import type { StorageLike } from '../data/style-card-store';
import { createBindNodeCommands, unboundCountOf } from '../shell/commands/bind-node';
import { createWorldtreeCommands } from '../shell/commands/worldtree';
import { getBindNode, setBindNode, resetBindNode } from '../ui/features/bind-node/bind-node-store';
import { BIND_SKIP_KEY, isBindSkipped } from '../ui/features/bind-node/skip-store';
import { getEditor, resetEditor } from '../ui/features/editor/editor-store';
import { getChrome, resetChrome } from '../ui/features/chrome/chrome-store';
import { getWorldtree, resetWorldtree } from '../ui/features/worldtree/worldtree-store';
import { BindNodeBar } from '../ui/features/bind-node/BindNodeBar';

vi.mock('../ui/features/feedback/toast-bridge', () => ({ toast: vi.fn() }));
import { toast } from '../ui/features/feedback/toast-bridge';

function makeKv(seed: Record<string, string> = {}): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

function doc(id: string, title: string, text = '正文', over: Record<string, unknown> = {}): any {
  return { id, title, paras: [{ id: `${id}-p1`, text, ai: false }], ...over };
}
function branch(over: Partial<TreeBranch> = {}): TreeBranch {
  return { id: 'main', workId: 'w1', name: '主线', isMain: true, createdAt: '2026-12-30T00:00:00.000Z', ...over };
}
function node(over: Partial<TreeNode> & { id: string }): TreeNode {
  return {
    branchId: 'main', parentId: null, tier: 'major', beat: `beat-${over.id}`,
    p_refs: [], progress: 'planned', snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
    factRefs: [], createdBy: 'human', createdAt: '2026-12-30T00:00:00.000Z', ...over,
  };
}

function setup(seed: { branches?: TreeBranch[]; nodes?: TreeNode[]; docs?: any[]; activeId?: string } = {}) {
  const kv = makeKv();
  if (seed.branches || seed.nodes) {
    kv.map.set(WORLD_TREE_STORAGE_KEY, JSON.stringify({ branches: seed.branches || [branch()], nodes: seed.nodes || [] }));
  }
  const repo = createLocalWorldTreeRepo({ storage: kv });
  const docs = seed.docs || [doc('d1', '第 1 章 雨夜', '第一章正文')];
  const state: any = { docs, activeId: seed.activeId || docs[0]!.id, activeBranchId: 'main', trash: [] };
  const persistNow = vi.fn();
  const flushCurrentBookSync = vi.fn().mockResolvedValue(true);
  const ctx: any = {
    state,
    doc: {
      getDocs: () => state.docs,
      getActiveDoc: () => state.docs.find((d: any) => d.id === state.activeId) || null,
      getActiveId: () => state.activeId,
      setActiveDoc: (id: string) => { state.activeId = id; },
    },
    commands: {
      session: { persistNow },
      shelf: { flushCurrentBookSync, loadBranchDocs: (_w: string, _b: string) => Promise.resolve(state.docs.slice()) },
      worldtree: { isOpen: () => true, refresh: vi.fn().mockResolvedValue(null) },
    },
  };
  const bind = createBindNodeCommands(ctx, { repo, currentBookId: () => 'w1' });
  const worldtree = createWorldtreeCommands(ctx, { repo, currentBookId: () => 'w1' });
  return { kv, repo, state, ctx, bind, worldtree, persistNow, flushCurrentBookSync };
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  resetBindNode(); resetEditor(); resetChrome(); resetWorldtree();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('FR-03 · 启用判定与老书不打扰（D11）', () => {
  it('老书（无 tree_nodes）保存：不弹绑定条、不亮黄点、状态栏不显示「未绑定节点」；树视图给软提示', async () => {
    const { bind, worldtree } = setup({ docs: [doc('d1', '第 1 章', '老书正文')] });
    await act(async () => { await bind.onChapterSaved(); });
    expect(getBindNode().open).toBe(false);
    expect(getEditor().bindWarn).toBe(false);
    expect(getChrome().worldtreeDot).toBe(false);
    expect(toast).not.toHaveBeenCalled();
    expect(unboundCountOf([doc('d1', 'x'), doc('d2', 'y', 'z', { nodeId: 'n0' })])).toBe(1);

    await act(async () => { await worldtree.load(); });
    expect(getWorldtree().softHint).toEqual({ unbound: 1, enabled: false });
  });

  it('已启用作品：已绑定章保存不弹条；未绑定章保存才弹条且正文不丢', async () => {
    const { state, bind } = setup({
      nodes: [node({ id: 'n0', beat: '起点' })],
      docs: [doc('d1', '第 1 章', '正文还在', { nodeId: 'n0' })],
    });
    await act(async () => { await bind.onChapterSaved(); });
    expect(getBindNode().open).toBe(false);
    expect(getEditor().bindWarn).toBe(false);

    state.docs.push(doc('d2', '第 2 章 渡口雾起', '第二章正文'));
    state.activeId = 'd2';
    await act(async () => { await bind.onChapterSaved(); });
    expect(getBindNode().open).toBe(true);
    expect(getBindNode().docTitle).toBe('第 2 章 渡口雾起');
    expect(getBindNode().choice).toBe('B'); // 默认 B
    expect(getBindNode().currentNodeId).toBe('n0');
    expect(getEditor().bindWarn).toBe(true);
    expect(getChrome().worldtreeDot).toBe(true);
    expect(state.docs[1]!.paras[0]!.text).toBe('第二章正文'); // 字先存，不阻断
  });
});

describe('FR-03 · 绑定条三选一（A / B / C）', () => {
  it('B 按标题建空节点并绑（默认）：新节点 beat=章标题、minor/planned、挂枝尾，状态栏提示消失', async () => {
    const { state, repo, bind } = setup({
      nodes: [node({ id: 'n0', beat: '起点' })],
      docs: [doc('d1', '第 1 章', '正文', { nodeId: 'n0' }), doc('d2', '第 2 章 渡口雾起', '第二章')],
      activeId: 'd2',
    });
    await act(async () => { await bind.onChapterSaved(); });
    await act(async () => { await bind.bindNew(); });
    const nodes = await repo.listNodes('main');
    expect(nodes).toHaveLength(2);
    expect(nodes[1]).toMatchObject({ beat: '第 2 章 渡口雾起', parentId: 'n0', tier: 'minor', progress: 'planned' });
    expect(state.docs[1]!.nodeId).toBe(nodes[1]!.id);
    expect(getBindNode().open).toBe(false);
    expect(getEditor().bindWarn).toBe(false);
    expect(getChrome().worldtreeDot).toBe(false);
    expect(toast).toHaveBeenCalledWith('已按章名建节点并绑定');
  });

  it('A 绑到当前节点：不新建节点，直接挂枝尾', async () => {
    const { state, repo, bind } = setup({
      nodes: [node({ id: 'n0', beat: '起点' }), node({ id: 'n1', parentId: 'n0', beat: '雨夜' })],
      docs: [doc('d1', '第 1 章')],
    });
    await act(async () => { await bind.onChapterSaved(); });
    expect(getBindNode().currentNodeId).toBe('n1');
    expect(getBindNode().currentNodeLabel).toBe('雨夜');
    await act(async () => { await bind.bindCurrent(); });
    expect(await repo.listNodes('main')).toHaveLength(2);
    expect(state.docs[0]!.nodeId).toBe('n1');
    expect(toast).toHaveBeenCalledWith('已绑到「雨夜」');
  });

  it('C 先不绑：本次有效；切章重开再次保存提醒一次；再点 C 后不再提醒（持久化标记）', async () => {
    const { state, bind } = setup({
      nodes: [node({ id: 'n0', beat: '起点' })],
      docs: [doc('d1', '第 1 章', '一', { nodeId: 'n0' }), doc('d2', '第 2 章', '二')],
      activeId: 'd2',
    });
    await act(async () => { await bind.onChapterSaved(); });
    expect(getBindNode().open).toBe(true);
    await act(async () => { bind.skipOnce(); });
    expect(getBindNode().open).toBe(false);
    expect(getEditor().bindWarn).toBe(true); // 状态栏保留提示
    expect(isBindSkipped('w1', 'd2')).toBe(true);
    expect(JSON.parse(localStorage.getItem(BIND_SKIP_KEY)!)).toEqual({ w1: { d2: true } });

    await act(async () => { await bind.onChapterSaved(); });
    expect(getBindNode().open).toBe(false); // 本次不再提醒

    // 切走再切回该章 → 再提醒一次
    state.activeId = 'd1';
    await act(async () => { await bind.onChapterSaved(); });
    state.activeId = 'd2';
    await act(async () => { await bind.onChapterSaved(); });
    expect(getBindNode().open).toBe(true);
    await act(async () => { bind.skipOnce(); });
    await act(async () => { await bind.onChapterSaved(); });
    expect(getBindNode().open).toBe(false); // 再点 C 后不再打扰
  });
});

describe('FR-03 / FR-06 · 从章建节点与无树自由写', () => {
  it('树视图软提示「从章建节点」：为每章建节点并绑定，启用世界树', async () => {
    const { repo, state, bind } = setup({
      docs: [doc('d1', '第 1 章 雨夜'), doc('d2', '第 2 章 钥匙')],
    });
    expect(await bind.isEnabled('w1')).toBe(false);
    await act(async () => { expect(await bind.createNodesFromChapters()).toEqual({ ok: true, count: 2 }); });
    const nodes = await repo.listNodes('main');
    expect(nodes.map((n) => n.beat)).toEqual(['第 1 章 雨夜', '第 2 章 钥匙']);
    expect(nodes[1]!.parentId).toBe(nodes[0]!.id);
    expect(state.docs.map((d: any) => d.nodeId)).toEqual([nodes[0]!.id, nodes[1]!.id]);
    expect(await bind.isEnabled('w1')).toBe(true);
    expect(getBindNode().open).toBe(false);
    expect(toast).toHaveBeenCalledWith('已启用世界树：2 章已建节点并绑定');
  });

  it('FR-06 直接写首次保存：静默建「起点」并绑定，不弹任何条/窗', async () => {
    const { repo, state, bind } = setup({ docs: [doc('d1', '第 1 章')] });
    await act(async () => { expect(await bind.ensureOriginNode()).toEqual({ ok: true, nodeId: expect.any(String) }); });
    const nodes = await repo.listNodes('main');
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.beat).toBe('起点');
    expect(nodes[0]!.tier).toBe('major');
    expect(state.docs[0]!.nodeId).toBe(nodes[0]!.id);
    expect(getBindNode().open).toBe(false);
    expect(toast).not.toHaveBeenCalled();
    // 幂等：已启用不再重复建
    await act(async () => { await bind.ensureOriginNode(); });
    expect(await repo.listNodes('main')).toHaveLength(1);
  });
});

describe('FR-03 · S5 绑定条 UI', () => {
  it('三选一卡片 + 默认 B +「保存并绑定」；选 C 后按钮变「先不绑」', () => {
    const actions = { bindCurrent: vi.fn(), bindNew: vi.fn(), skipOnce: vi.fn() };
    act(() => {
      setBindNode({ open: true, docId: 'd2', docTitle: '第 2 章 渡口雾起', currentNodeId: 'n0', currentNodeLabel: '起点', recentNodes: [], choice: 'B' });
    });
    render(<BindNodeBar actions={actions} />);
    expect(screen.getByTestId('bindNodeBar')).toBeTruthy();
    expect(screen.getByText('这一章还没绑到世界树的节点')).toBeTruthy();
    expect(screen.getByText('用章名「第 2 章 渡口雾起」生成一个空状态节点')).toBeTruthy();
    expect(document.querySelector('[data-choice="B"]')?.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByTestId('bnSubmit'));
    expect(actions.bindNew).toHaveBeenCalledTimes(1);

    fireEvent.click(document.querySelector('[data-choice="C"]')!);
    expect(screen.getByTestId('bnSubmit').textContent).toBe('先不绑');
    fireEvent.click(screen.getByTestId('bnSubmit'));
    expect(actions.skipOnce).toHaveBeenCalledTimes(1);
  });
});
