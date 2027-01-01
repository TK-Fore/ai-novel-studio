// @vitest-environment jsdom
/**
 * tree-view（PRD §13 门禁扩展示例）：FR-05 节点展开成章（只读 chip 投影 / 点 chip 打开章 / ＋ 章）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '../ui/test-utils';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { createLocalWorldTreeRepo, WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store';
import type { StorageLike } from '../data/style-card-store';
import { createWorldtreeCommands } from '../shell/commands/worldtree';
import { getWorldtree, resetWorldtree } from '../ui/features/worldtree/worldtree-store';

vi.mock('../ui/features/feedback/toast-bridge', () => ({ toast: vi.fn() }));
import { toast } from '../ui/features/feedback/toast-bridge';

function makeKv(seed: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(seed));
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); } };
}
function doc(id: string, title: string, over: Record<string, unknown> = {}): any {
  return { id, title, paras: [{ id: `${id}-p1`, text: '正文', ai: false }], ...over };
}
function branch(): TreeBranch {
  return { id: 'main', workId: 'w1', name: '主线', isMain: true, createdAt: '2026-12-30T00:00:00.000Z' };
}
function node(over: Partial<TreeNode> & { id: string }): TreeNode {
  return {
    branchId: 'main', parentId: null, tier: 'major', beat: `beat-${over.id}`,
    p_refs: [], progress: 'planned', snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
    factRefs: [], createdBy: 'human', createdAt: '2026-12-30T00:00:00.000Z', ...over,
  };
}

function setup() {
  const kv = makeKv({ [WORLD_TREE_STORAGE_KEY]: JSON.stringify({ branches: [branch()], nodes: [node({ id: 'n0', beat: '起点' }), node({ id: 'n1', parentId: 'n0', beat: '雨夜' })] }) });
  const repo = createLocalWorldTreeRepo({ storage: kv });
  const state: any = {
    docs: [
      doc('d1', '第 1 章 起点', { nodeId: 'n0' }),
      doc('d2', '第 2 章 雨夜上', { nodeId: 'n1' }),
      doc('d3', '第 3 章 雨夜下', { nodeId: 'n1' }),
    ],
    activeId: 'd1', activeBranchId: 'main', trash: [],
  };
  const ctx: any = {
    state,
    doc: {
      getDocs: () => state.docs,
      getActiveDoc: () => state.docs.find((d: any) => d.id === state.activeId) || null,
      getActiveId: () => state.activeId,
      setActiveDoc: (id: string) => { state.activeId = id; },
      addDoc: (d: any, activate: boolean) => { state.docs.push(d); if (activate) state.activeId = d.id; },
    },
    commands: {
      session: { persistNow: vi.fn() },
      shelf: { flushCurrentBookSync: vi.fn().mockResolvedValue(true), loadBranchDocs: () => Promise.resolve(state.docs.slice()) },
      chapters: { switchDoc: vi.fn(), renderDocList: vi.fn() },
      editor: { renderEditor: vi.fn() },
    },
  };
  const wt = createWorldtreeCommands(ctx, { repo, currentBookId: () => 'w1' });
  return { repo, state, ctx, wt };
}

beforeEach(() => { vi.clearAllMocks(); resetWorldtree(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('FR-05 · 节点展开成章', () => {
  it('nodeChapters 由 chapters.node_id 按 position 反查（只读投影，不写 p_refs）', async () => {
    const { wt, repo } = setup();
    await act(async () => { await wt.load(); });
    expect(getWorldtree().nodeChapters).toEqual({
      n0: [{ id: 'd1', title: '第 1 章 起点' }],
      n1: [{ id: 'd2', title: '第 2 章 雨夜上' }, { id: 'd3', title: '第 3 章 雨夜下' }],
    });
    const n1 = (await repo.listNodes('main')).find((n) => n.id === 'n1')!;
    expect(n1.p_refs).toEqual([]);
  });

  it('点 chip 打开对应章并回编辑台', async () => {
    const { wt, state, ctx } = setup();
    await act(async () => { await wt.load(); });
    await act(async () => { await wt.openChapterDoc('d3'); });
    expect(state.activeId).toBe('d3');
    expect(wt.isOpen()).toBe(false);
    expect(ctx.commands.chapters.switchDoc).toHaveBeenCalledWith('d3');
  });

  it('节点「＋ 章」：新章带 branchId + nodeId，chip 与侧栏同时出现', async () => {
    const { wt, state } = setup();
    await act(async () => { await wt.load(); });
    await act(async () => { expect(await wt.addChapterToNode('n1')).toEqual({ ok: true }); });
    expect(state.docs).toHaveLength(4);
    expect(state.docs[3]).toMatchObject({ branchId: 'main', nodeId: 'n1', title: '第 4 章 无题' });
    expect(state.activeId).toBe(state.docs[3].id);
    await act(async () => { await wt.load(); });
    expect(getWorldtree().nodeChapters['n1']!.map((c) => c.id)).toEqual(['d2', 'd3', state.docs[3].id]);
    expect(toast).toHaveBeenCalledWith('已在该节点下新建章');
  });
});
