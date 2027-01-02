// @vitest-environment jsdom
/**
 * v1.0 收尾（PRD §13 / D2 / D9 / FR-01 规则 4 / FR-02 规则 1,7）：
 * 删枝章节进回收站、分岔三段弹窗与 >300ms 进度态、画布多枝横向滚动与折叠。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices as render, screen } from '../ui/test-utils';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { createLocalWorldTreeRepo, WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store';
import { BRANCH_DOCS_KEY, buildWorkspaceSnapshot, LS_KEYS } from '../data/workspace-store';
import { createShelfCommands } from '../shell/commands/shelf';
import { createWorldtreeCommands } from '../shell/commands/worldtree';
import { ForkDialog, WorldTreeIsland } from '../ui/features/worldtree/WorldTreeIsland';
import { getWorldtree, resetWorldtree } from '../ui/features/worldtree/worldtree-store';
import { resetChrome } from '../ui/features/chrome/chrome-store';

vi.mock('../ui/features/feedback/toast-bridge', () => ({ toast: vi.fn() }));
import { toast } from '../ui/features/feedback/toast-bridge';

function doc(id: string, title: string, text: string, over: Record<string, unknown> = {}) {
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

/** 存 localStorage：主线 workspace + 分枝缓存 + 树数据。 */
function seed(opts: {
  branches?: TreeBranch[];
  nodes?: TreeNode[];
  mainDocs?: any[];
  forkDocs?: any[];
  forkId?: string;
}) {
  localStorage.clear();
  const mainDocs = opts.mainDocs ?? [doc('d1', '第 1 章 雨夜', '第一章正文', { nodeId: 'n0' })];
  const forkId = opts.forkId || 'fork1';
  const forkDocs = opts.forkDocs ?? [doc('f1', '第 1 章 分岔', '分岔正文', { branchId: forkId, nodeId: 'fn0' })];
  localStorage.setItem(LS_KEYS.workspace, JSON.stringify({
    docs: mainDocs, activeId: mainDocs[0]?.id || '', exportOpts: { indent: true, blank: true, skipEmpty: true }, trash: [],
  }));
  localStorage.setItem(BRANCH_DOCS_KEY, JSON.stringify({ w1: { [forkId]: { docs: forkDocs, activeId: forkDocs[0]?.id || '' } } }));
  localStorage.setItem(WORLD_TREE_STORAGE_KEY, JSON.stringify({
    branches: opts.branches ?? [branch(), branch({ id: forkId, name: '分岔 1', isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n0' })],
    nodes: opts.nodes ?? [
      node({ id: 'n0', beat: '雨夜起点', progress: 'landed' }),
      node({ id: 'n1', parentId: 'n0', beat: '他推开门', progress: 'landed' }),
      node({ id: 'fn0', branchId: forkId, beat: '分岔起点' }),
    ],
  }));
  return { forkId, forkDocs };
}

function setup(opts: Parameters<typeof seed>[0] = {}, extra: Record<string, unknown> = {}) {
  const { forkId, forkDocs } = seed(opts);
  const repo = createLocalWorldTreeRepo({ storage: localStorage });
  const state: any = { docs: [], activeId: '', activeBranchId: 'main', trash: [] };
  const ctx: any = {
    state,
    doc: {
      getDocs: () => state.docs,
      getActiveDoc: () => state.docs.find((d: any) => d.id === state.activeId) || null,
      getActiveId: () => state.activeId,
      replaceDocs: (ds: any[], id: string) => { state.docs = ds; state.activeId = id; },
    },
    commands: {
      chapters: { renderDocList: vi.fn() },
      editor: { renderEditor: vi.fn(), updateStatusBar: vi.fn(), syncActiveFromDom: vi.fn(), closeDream: vi.fn() },
      dream: { isOpen: () => false, closeDream: vi.fn() },
      shelf: {
        showEditorLayer: vi.fn(),
        getCurrentBookId: () => 'w1',
        flushCurrentBookSync: vi.fn().mockResolvedValue(true),
        loadBranchDocs: vi.fn(async (_w: string, b: string) => {
          if (b === 'main') return JSON.parse(localStorage.getItem(LS_KEYS.workspace) || '{}').docs || [];
          const cache = JSON.parse(localStorage.getItem(BRANCH_DOCS_KEY) || '{}');
          return cache.w1?.[b]?.docs || [];
        }),
        trashBranchDocs: vi.fn().mockResolvedValue({ ok: true, count: forkDocs.length, words: forkDocs.reduce((n: number, d: any) => n + (d.paras || []).reduce((m: number, p: any) => m + String(p.text || '').replace(/\s/g, '').length, 0), 0) }),
        docsWordCount: (ds: any[]) => ds.reduce((n: number, d: any) => n + (d.paras || []).reduce((m: number, p: any) => m + String(p.text || '').replace(/\s/g, '').length, 0), 0),
        forkBranch: vi.fn().mockResolvedValue({ ok: true }),
      },
      system: { syncTrashStore: vi.fn(), openConfirmDlg: vi.fn((_t: string, _d: string, cb: () => void) => cb()) },
      ...extra,
    },
  };
  const wt = createWorldtreeCommands(ctx, { repo, currentBookId: () => 'w1' });
  return { repo, state, ctx, wt, forkId, forkDocs };
}

beforeEach(() => {
  installDomStubs();
  vi.clearAllMocks();
  resetWorldtree(); resetChrome();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('FR-02 · 分岔三段弹窗与 >300ms 进度态', () => {
  it('askFork：三段预览（新枝名默认「分岔 1」/ 复制章节清单 + 字数 / 复制祖先链快照）', async () => {
    const { wt } = setup({
      mainDocs: [
        doc('d0', '第 1 章 雨夜', '夜里下着雨', { nodeId: 'n0' }),
        doc('d1', '第 2 章 推门', '门后有人', { nodeId: 'n1' }),
        doc('d2', '第 3 章 分岔后', '不要复制我', { nodeId: 'n1' }),
      ],
    });
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.askFork('n1'); });
    const d = getWorldtree().forkDialog;
    expect(d).not.toBeNull();
    expect(d!.defaultName).toBe('分岔 2'); // 种子已有「分岔 1」，顺延编号
    expect(d!.fromLabel).toBe('雨夜起点');
    expect(d!.nodeLabel).toBe('他推开门');
    expect(d!.chapters.map((c) => [c.title, c.words])).toEqual([
      ['第 1 章 雨夜', 5], ['第 2 章 推门', 4], ['第 3 章 分岔后', 5],
    ]); // N1 绑定的章全部复制，N1 之后（未绑定到链）的章不复制
    expect(d!.chapterCount).toBe(3);
    expect(d!.chapterWords).toBe(14);
    expect(d!.copying).toBe(false);
  });

  it('ForkDialog：固定三段 + 自定义名字；copying 时显示「正在复制…」并禁用确认按钮', () => {
    const actions = { confirmFork: vi.fn(), cancelFork: vi.fn() };
    const dialog = {
      nodeId: 'n1', nodeLabel: '他推开门', defaultName: '分岔 1', fromLabel: '雨夜起点',
      chapters: [{ id: 'd0', title: '第 1 章 雨夜', words: 5 }], chapterCount: 1, chapterWords: 5, copying: false,
    };
    resetWorldtree();
    const { rerender } = render(<ForkDialog snap={{ ...getWorldtree(), forkDialog: dialog }} actions={actions as any} />);
    expect(screen.getByText('新枝名')).toBeTruthy();
    expect(screen.getByText('复制章节（1 章 · 约 5 字）')).toBeTruthy();
    expect(screen.getByText('复制 雨夜起点–他推开门 的快照作为起点')).toBeTruthy();
    fireEvent.change(screen.getByTestId('wtForkName'), { target: { value: '黑暗线' } });
    fireEvent.click(screen.getByTestId('wtForkConfirm'));
    expect(actions.confirmFork).toHaveBeenCalledWith('n1', '黑暗线');

    rerender(<ForkDialog snap={{ ...getWorldtree(), forkDialog: { ...dialog, copying: true } }} actions={actions as any} />);
    expect(screen.getByTestId('wtForkCopying').textContent).toBe('正在复制…');
    expect((screen.getByTestId('wtForkConfirm') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('wtForkCancel') as HTMLButtonElement).disabled).toBe(true);
  });

  it('confirmFork：自定义名字落库；复制 >300ms 才置 copying，完成后关闭弹窗', async () => {
    const { wt, ctx, repo } = setup();
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.askFork('n1'); });
    let release: (() => void) | null = null;
    (ctx.commands.shelf.forkBranch as any).mockImplementation(() => new Promise((res: any) => { release = () => res({ ok: true }); }));
    await act(async () => { void wt.confirmFork('n1', '黑暗线'); });
    // 300ms 内不闪进度态
    expect(getWorldtree().forkDialog?.copying).toBe(false);
    await act(async () => { await new Promise((r) => setTimeout(r, 340)); });
    expect(getWorldtree().forkDialog?.copying).toBe(true);
    await act(async () => { release!(); await new Promise((r) => setTimeout(r, 10)); });
    expect(getWorldtree().forkDialog).toBeNull();
    expect(ctx.commands.shelf.forkBranch).toHaveBeenCalledWith(
      expect.objectContaining({ branch: expect.objectContaining({ name: '黑暗线' }) }),
    );
    expect(toast).toHaveBeenCalledWith('已建立「黑暗线」，已切到该枝');
    void repo;
  });

  it('cancelFork：关闭弹窗，不提交分岔', async () => {
    const { wt, ctx } = setup();
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.askFork('n1'); });
    expect(getWorldtree().forkDialog).not.toBeNull();
    act(() => { wt.cancelFork(); });
    expect(getWorldtree().forkDialog).toBeNull();
    expect(ctx.commands.shelf.forkBranch).not.toHaveBeenCalled();
  });
});

describe('FR-01 规则 4 / D2 · 删枝章节进回收站', () => {
  it('deleteBranch：章节进回收站、节点与枝删除；toast 写明章数与字数', async () => {
    const { wt, state, ctx, repo } = setup({
      forkDocs: [doc('f1', '第 1 章 分岔', '分岔正文'), doc('f2', '第 2 章 分岔', '继续写')],
    });
    await act(async () => { await wt.load(); });
    await act(async () => { expect(await wt.deleteBranch('fork1')).toEqual({ ok: true }); });
    expect(state.trash).toEqual([]); // 由 shelf.trashBranchDocs 负责真移入回收站
    expect(ctx.commands.shelf.trashBranchDocs).toHaveBeenCalledWith('w1', 'fork1', expect.any(Array));
    const args = (ctx.commands.shelf.trashBranchDocs as any).mock.calls[0];
    expect(args[2].map((d: any) => d.id)).toEqual(['f1', 'f2']);
    expect(toast).toHaveBeenCalledWith('已删除分枝「分岔 1」：2 章（7 字）已进回收站，1 个节点不可恢复');
    expect(await repo.listNodes('fork1')).toEqual([]);
    expect((await repo.listBranches('w1')).map((b) => b.id)).toEqual(['main']);
  });

  it('askDeleteBranch：确认弹窗写明将删章节数 / 字数 / 节点数', async () => {
    const { wt, ctx } = setup({
      forkDocs: [doc('f1', '第 1 章 分岔', '分岔正文')],
    });
    await act(async () => { await wt.load(); });
    act(() => { expect(wt.askDeleteBranch('fork1')).toBe(true); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const dlg = ctx.commands.system.openConfirmDlg;
    expect(dlg).toHaveBeenCalledTimes(1);
    expect(dlg.mock.calls[0][0]).toContain('删除这条分枝？');
    expect(dlg.mock.calls[0][1]).toContain('1 个节点');
    expect(dlg.mock.calls[0][1]).toContain('1 章（4 字）');
    expect(dlg.mock.calls[0][1]).toContain('回收站');
  });

  it('trashBranchDocs 真实实现：章节进 state.trash、落盘并清该枝缓存', async () => {
    seed({ forkDocs: [doc('f1', '第 1 章 分岔', '分岔正文')] });
    const state: any = { docs: [], activeId: '', activeBranchId: 'main', trash: [] };
    const ctx: any = {
      state,
      doc: { getDocs: () => state.docs, getActiveDoc: () => null, getActiveId: () => state.activeId, replaceDocs: vi.fn() },
      commands: { system: { syncTrashStore: vi.fn() }, editor: { syncActiveFromDom: vi.fn() } },
    };
    const shelf = createShelfCommands(ctx, { state, uid: (p: string) => `${p}1`, undoStack: { clear: vi.fn() }, activeDoc: () => null });
    const forkDocs = JSON.parse(localStorage.getItem(BRANCH_DOCS_KEY) || '{}').w1.fork1.docs;
    forkDocs[0].branchId = 'fork1';
    const r = await shelf.trashBranchDocs('w1', 'fork1', forkDocs);
    expect(r).toEqual({ ok: true, count: 1, words: 4 });
    expect(state.trash).toHaveLength(1);
    expect(state.trash[0].title).toBe('第 1 章 分岔');
    expect(state.trash[0].branchId).toBe('fork1');
    expect(JSON.parse(localStorage.getItem(BRANCH_DOCS_KEY) || '{}').w1?.fork1).toBeUndefined();
    expect(ctx.commands.system.syncTrashStore).toHaveBeenCalled();
  });
});

describe('D9 · 画布多枝横向滚动与折叠', () => {
  it('超 3 枝折叠子树、超 50 节点折叠，点开展开；画板宽 = 列数 × 224、高 360', async () => {
    const branches = [branch()];
    const nodes: TreeNode[] = [];
    for (let b = 1; b < 4; b++) {
      branches.push(branch({ id: `fork${b}`, name: `分岔 ${b}`, isMain: false, parentBranchId: 'main' }));
    }
    let id = 0;
    for (let b = 0; b < 4; b++) {
      const bid = b === 0 ? 'main' : `fork${b}`;
      let parent: string | null = null;
      for (let k = 0; k < 14; k++) {
        const nid = `n${id++}`;
        nodes.push(node({ id: nid, branchId: bid, parentId: parent, beat: `节点 ${nid}` }));
        parent = nid;
      }
    }
    const { wt } = setup({ branches, nodes, mainDocs: [] });
    await act(async () => { await wt.load(); });
    expect(getWorldtree().view!.totalNodes).toBe(56);
    expect(getWorldtree().layout!.nodes.length).toBe(42); // 3 枝 × 14 节点
    expect(getWorldtree().collapsed).toEqual({ branches: 1, nodes: 14 });

    render(<WorldTreeIsland actions={{
      pickNode: vi.fn(), enterNode: vi.fn(), closeMoment: vi.fn(), switchBranch: vi.fn(), forkAt: vi.fn(),
      askRollback: vi.fn(), createRoot: vi.fn(), jumpToPara: vi.fn(), close: vi.fn(), refresh: vi.fn(),
      toggleCollapse: (kind) => { void wt.toggleCollapse(kind); },
    }} />);
    const board = screen.getByTestId('wtFlowBoard') as HTMLElement;
    expect(board.style.height).toBe('360px');
    expect(Number.parseInt(board.style.width, 10) % 224).toBe(0);
    expect(screen.getByTestId('wtCollapseBar')).toBeTruthy();
    expect(screen.getByTestId('wtExpandBranches').textContent).toContain('还有 1 条分枝已折叠');
    expect(screen.getByTestId('wtExpandNodes').textContent).toContain('还有 14 个节点已折叠');

    await act(async () => { fireEvent.click(screen.getByTestId('wtExpandBranches')); });
    expect(getWorldtree().layout!.nodes.length).toBe(50); // 节点折叠仍在
    expect(getWorldtree().collapsed).toEqual({ branches: 0, nodes: 6 });
    await act(async () => { fireEvent.click(screen.getByTestId('wtExpandNodes')); });
    expect(getWorldtree().layout!.nodes.length).toBe(56);
    expect(getWorldtree().collapsed).toBeNull();
  });
});
