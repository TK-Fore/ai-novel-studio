// @vitest-environment jsdom
/**
 * delete-node（PRD §13 门禁）：FR-04 删节点二选一 + 待分节点占位卡 + 重新分节点。
 * 覆盖：无绑定章直删、三段弹窗数据、A 连章进回收站可恢复、B 重新分节点（子上挂 + pendingSplit）、
 * 根节点 B、占位卡四选一（全部归上 / 手写 / AI 降级）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, fireEvent, renderWithServices as render } from '../ui/test-utils';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { createLocalWorldTreeRepo, WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store';
import type { StorageLike } from '../data/style-card-store';
import { createWorldtreeCommands } from '../shell/commands/worldtree';
import { getWorldtree, resetWorldtree, setWorldtree, type WorldTreeSnapshot } from '../ui/features/worldtree/worldtree-store';
import { DeleteNodeDialog, PendingPanel } from '../ui/features/worldtree/WorldTreeIsland';
import { restoreTrashEntry } from '../shell/trash';
import { createIdSeq } from '../shell/id-seq';

vi.mock('../ui/features/feedback/toast-bridge', () => ({ toast: vi.fn() }));
import { toast } from '../ui/features/feedback/toast-bridge';

function makeKv(seed: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(seed));
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); } };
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

function setup(seed: { nodes?: TreeNode[]; docs?: any[]; trash?: any[] } = {}) {
  const nodes = seed.nodes || [node({ id: 'n0', beat: '起点' }), node({ id: 'n1', parentId: 'n0', beat: '雨夜' }), node({ id: 'n2', parentId: 'n1', beat: '推门' })];
  const kv = makeKv({ [WORLD_TREE_STORAGE_KEY]: JSON.stringify({ branches: [branch()], nodes }) });
  const repo = createLocalWorldTreeRepo({ storage: kv });
  const docs = seed.docs || [doc('d1', '第 1 章 雨夜', '第一章正文', { nodeId: 'n0' }), doc('d2', '第 2 章 推门', '第二章正文', { nodeId: 'n1' })];
  const state: any = { docs, activeId: docs[0]!.id, activeBranchId: 'main', trash: seed.trash || [] };
  const ctx: any = {
    state,
    doc: {
      getDocs: () => state.docs,
      getActiveDoc: () => state.docs.find((d: any) => d.id === state.activeId) || null,
      getActiveId: () => state.activeId,
      replaceDocs: (nd: any[], aid: string) => { state.docs = nd; state.activeId = aid; },
    },
    commands: {
      session: { persistNow: vi.fn() },
      shelf: { flushCurrentBookSync: vi.fn().mockResolvedValue(true), loadBranchDocs: () => Promise.resolve(state.docs.slice()) },
      chapters: { renderDocList: vi.fn() },
      system: { syncTrashStore: vi.fn() },
    },
  };
  const wt = createWorldtreeCommands(ctx, { repo, currentBookId: () => 'w1' });
  return { repo, state, ctx, wt };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetWorldtree();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('FR-04 · 删节点二选一', () => {
  it('无绑定章：直接删，子节点自动上挂一级，不弹三段窗', async () => {
    const { wt, repo } = setup({ docs: [doc('d1', '第 1 章', '正文', { nodeId: 'n0' })] });
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.askDeleteNode('n1'); });
    expect(getWorldtree().deleteNodeDialog).toBeNull();
    const nodes = await repo.listNodes('main');
    expect(nodes.map((n) => n.id)).toEqual(['n0', 'n2']);
    expect(nodes[1]!.parentId).toBe('n0');
    expect(toast).toHaveBeenCalledWith('已删除节点，子节点已上挂一级');
  });

  it('有绑定章：弹固定三段（将删节点 / 章数+字数+标题 / 不受影响 + 子上挂）', async () => {
    const { wt } = setup(); // n1 绑 d2
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.askDeleteNode('n1'); });
    const dlg = getWorldtree().deleteNodeDialog!;
    expect(dlg.nodeId).toBe('n1');
    expect(dlg.nodeLabel).toBe('雨夜');
    expect(dlg.chapterCount).toBe(1);
    expect(dlg.chapterWords).toBe(5);
    expect(dlg.chapters[0]).toMatchObject({ id: 'd2', title: '第 2 章 推门' });
    expect(dlg.childCount).toBe(1);
    render(<DeleteNodeDialog snap={getWorldtree()} actions={{ closeDeleteNodeDialog: vi.fn(), confirmDeleteNode: vi.fn() } as any} />);
    expect(screen.getByText('将删的节点')).toBeTruthy();
    expect(screen.getByText('它挂着的章')).toBeTruthy();
    expect(screen.getByText('不受影响')).toBeTruthy();
    expect(screen.getByTestId('wtDelWithChapters').textContent).toContain('A 连章节一起删');
    expect(screen.getByTestId('wtDelReparent').textContent).toContain('B 重新分节点');
  });

  it('A 连章节一起删：节点删、子上挂、章节进回收站可恢复', async () => {
    const { wt, state, repo } = setup();
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.doDeleteNode('n1', 'A'); });
    const nodes = await repo.listNodes('main');
    expect(nodes.map((n) => n.id)).toEqual(['n0', 'n2']);
    expect(nodes[1]!.parentId).toBe('n0');
    expect(state.docs.map((d: any) => d.id)).toEqual(['d1']);
    expect(state.trash).toHaveLength(1);
    expect(state.trash[0]).toMatchObject({ id: 'd2', title: '第 2 章 推门', nodeId: 'n1' });
    expect(toast).toHaveBeenCalledWith('已删除节点，1 章进回收站，可恢复；节点不可恢复');
    // 恢复：按删除前位置插回
    const restored = restoreTrashEntry(state.docs, state.trash, state.trash[0].id, createIdSeq());
    expect(restored.docs.map((d: any) => d.id)).toEqual(['d1', 'd2']);
  });

  it('B 重新分节点：节点删、子上挂、章节改绑父节点 + pendingSplit=true，正文不变', async () => {
    const { wt, state, repo } = setup();
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.doDeleteNode('n1', 'B'); });
    const nodes = await repo.listNodes('main');
    expect(nodes.map((n) => n.id)).toEqual(['n0', 'n2']);
    expect(nodes[1]!.parentId).toBe('n0');
    expect(state.docs[1]).toMatchObject({ id: 'd2', nodeId: 'n0', pendingSplit: true });
    expect(state.docs[1].paras[0].text).toBe('第二章正文');
    expect(getWorldtree().pendingCards).toHaveLength(1);
    expect(getWorldtree().pendingCards[0]).toMatchObject({ id: 'pending:n0', parentId: 'n0', count: 1, words: 5 });
    expect(toast).toHaveBeenCalledWith('已删除节点，1 章待重新分节点');
  });

  it('根节点 B：章节 nodeId=null + pendingSplit=true，占位卡在枝顶（pending:root）', async () => {
    const { wt, state } = setup({
      nodes: [node({ id: 'n0', beat: '起点' }), node({ id: 'n1', parentId: 'n0', beat: '雨夜' })],
      docs: [doc('d1', '第 1 章', '第一章正文', { nodeId: 'n0' })],
    });
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.doDeleteNode('n0', 'B'); });
    expect(state.docs[0]).toMatchObject({ nodeId: null, pendingSplit: true });
    expect(getWorldtree().pendingCards[0]).toMatchObject({ id: 'pending:root', parentId: null, count: 1 });
  });
});

describe('FR-04 · 待分节点占位卡四选一', () => {
  it('画布渲染虚线占位卡 +「重新分节点 →」', () => {
    const card = { id: 'pending:n0', branchId: 'main', parentId: 'n0', chapterIds: ['d2'], chapterTitles: ['第 2 章'], count: 1, words: 5 };
    const snap: WorldTreeSnapshot = { ...getWorldtree(), pendingCards: [card] };
    render(<PendingPanel snap={{ ...snap, pendingPanel: card.id }} actions={{ closePendingPanel: vi.fn(), resolvePending: vi.fn() } as any} />);
    expect(screen.getByText('1 章 · 约 5 字 · 待归属')).toBeTruthy();
    expect(screen.getByTestId('wtPendingAllPrev').textContent).toContain('全部归到上一个节点');
    expect(screen.getByTestId('wtPendingAiOne').textContent).toContain('AI 归纳 1 个');
    expect(screen.getByTestId('wtPendingAiTwo').textContent).toContain('AI 拆成 2 个');
    expect(screen.getByTestId('wtPendingManual').textContent).toContain('我自己手写');
  });

  it('「全部归到上一个节点」：清 pendingSplit，占位卡消失', async () => {
    const { wt, state, repo } = setup();
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.doDeleteNode('n1', 'B'); });
    const card = getWorldtree().pendingCards[0]!;
    await act(async () => { expect(await wt.resolvePending(card.id, 'all-prev')).toEqual({ ok: true }); });
    expect(state.docs[1]).toMatchObject({ nodeId: 'n0' });
    expect(state.docs[1].pendingSplit).toBeUndefined();
    expect(getWorldtree().pendingCards).toHaveLength(0);
    expect(toast).toHaveBeenCalledWith('已全部归到上一个节点');
    expect(await repo.listNodes('main')).toHaveLength(2);
  });

  it('「我自己手写」：建 1 个节点并绑章节，清 pendingSplit', async () => {
    const { wt, state, repo } = setup();
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.doDeleteNode('n1', 'B'); });
    const card = getWorldtree().pendingCards[0]!;
    await act(async () => { expect(await wt.resolvePending(card.id, 'manual', '阿绿出现')).toEqual({ ok: true }); });
    const nodes = await repo.listNodes('main');
    expect(nodes.map((n) => n.beat)).toEqual(['起点', '推门', '阿绿出现']);
    expect(nodes[2]).toMatchObject({ parentId: 'n0', tier: 'minor', progress: 'planned' });
    expect(state.docs[1]).toMatchObject({ nodeId: nodes[2]!.id });
    expect(state.docs[1].pendingSplit).toBeUndefined();
    expect(toast).toHaveBeenCalledWith('已重新分节点');
  });

  it('「AI 归纳 1 个」无模型降级为手写入口（不建节点，不阻断）', async () => {
    const { wt, state, repo } = setup();
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.doDeleteNode('n1', 'B'); });
    const card = getWorldtree().pendingCards[0]!;
    await act(async () => { expect(await wt.resolvePending(card.id, 'ai-one')).toEqual({ ok: false, reason: 'fallback-manual' }); });
    expect(getWorldtree().pendingPanel).toBe(card.id);
    expect(state.docs[1].pendingSplit).toBe(true);
    expect(await repo.listNodes('main')).toHaveLength(2);
    expect(toast).toHaveBeenCalledWith('AI 归纳暂不可用，请手写节点');
  });
});
