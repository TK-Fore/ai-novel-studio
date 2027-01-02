/**
 * 世界树仓储（SQLite）：分枝/节点 CRUD 口径 + 分岔单事务（fr-02）+ 回收站全书快照。
 */
import { expect, it } from 'vitest';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { planForkCopy } from '@novel/usecase';
import { Database } from './index.js';
import type { WorkspaceSnapshot } from './types.js';

function branch(over: Partial<TreeBranch> = {}): TreeBranch {
  return {
    id: 'main',
    workId: 'w1',
    name: '主线',
    isMain: true,
    createdAt: '2026-12-30T00:00:00.000Z',
    ...over,
  };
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

function makeDb(): Database {
  const db = Database.openInMemory();
  db.workCreate('测试书', 'w1');
  db.setCurrentWork('w1');
  return db;
}

it('treeSaveBranch / treeListBranches：主线优先、同 id 覆盖、status/note/updatedAt 往返', () => {
  const db = makeDb();
  db.treeSaveBranch(branch());
  db.treeSaveBranch(
    branch({
      id: 'fork1',
      name: '分岔 1',
      isMain: false,
      parentBranchId: 'main',
      forkedAtNodeId: 'n1',
      createdAt: '2026-12-30T01:00:00.000Z',
      updatedAt: '2026-12-30T02:00:00.000Z',
      status: 'archived',
      note: '备选线',
    }),
  );
  const list = db.treeListBranches('w1');
  expect(list.map((b) => b.id)).toEqual(['main', 'fork1']);
  expect(list[1]).toMatchObject({
    name: '分岔 1',
    isMain: false,
    parentBranchId: 'main',
    forkedAtNodeId: 'n1',
    status: 'archived',
    note: '备选线',
    updatedAt: '2026-12-30T02:00:00.000Z',
  });

  // 同 id 覆盖更新；created_at 不被改
  db.treeSaveBranch(
    branch({
      id: 'fork1',
      name: '改名后的分岔',
      isMain: false,
      parentBranchId: 'main',
      createdAt: '2099-01-01T00:00:00.000Z',
      status: 'active',
      note: '',
    }),
  );
  const again = db.treeListBranches('w1').find((b) => b.id === 'fork1')!;
  expect(again.name).toBe('改名后的分岔');
  expect(again.createdAt).toBe('2026-12-30T01:00:00.000Z');
  expect(again.status).toBeUndefined();
  expect(again.note).toBeUndefined();
  expect(db.treeListBranches('w1')).toHaveLength(2);

  // 非法形状
  expect(db.treeSaveBranch({} as unknown as TreeBranch)).toEqual({ ok: false });
  db.close();
});

it('treeAppendNode：同 id 幂等/冲突、父缺失或跨枝 stale、按创建顺序读出', () => {
  const db = makeDb();
  db.treeSaveBranch(branch());
  db.treeSaveBranch(branch({ id: 'fork1', name: '分岔 1', isMain: false }));

  expect(db.treeAppendNode(node({ id: 'n0' }))).toEqual({ ok: true, id: 'n0' });
  expect(db.treeAppendNode(node({ id: 'n1', parentId: 'n0', createdAt: '2026-12-30T00:00:01.000Z' }))).toEqual({
    ok: true,
    id: 'n1',
  });
  // 幂等：同内容再写一次 ok
  expect(db.treeAppendNode(node({ id: 'n1', parentId: 'n0', createdAt: '2026-12-30T00:00:01.000Z' }))).toEqual({
    ok: true,
    id: 'n1',
  });
  // 冲突：同 id 不同内容
  expect(db.treeAppendNode(node({ id: 'n1', parentId: 'n0', beat: '改词' }))).toEqual({ ok: false, code: 'conflict' });
  // 父不存在
  expect(db.treeAppendNode(node({ id: 'nx', parentId: 'nope' }))).toEqual({ ok: false, code: 'stale' });
  // 父在另一枝
  db.treeAppendNode(node({ id: 'f0', branchId: 'fork1' }));
  expect(db.treeAppendNode(node({ id: 'n2', parentId: 'f0' }))).toEqual({ ok: false, code: 'stale' });

  const list = db.treeListNodes('main');
  expect(list.map((n) => n.id)).toEqual(['n0', 'n1']);
  expect(list[1]!.parentId).toBe('n0');
  db.close();
});

it('节点进度 / 删节点 / 章纲 / p_refs 口径', () => {
  const db = makeDb();
  db.treeSaveBranch(branch());
  db.treeAppendNode(node({ id: 'n0', beat: '起点', progress: 'landed' }));
  db.treeAppendNode(node({ id: 'n1', parentId: 'n0', tier: 'minor', progress: 'planned' }));
  db.treeAppendNode(node({ id: 'n2', parentId: 'n0', tier: 'minor', progress: 'landed' }));

  // 进度：非法值 / 不存在 → false；合法 → 更新
  expect(db.treeUpdateNodeProgress('n1', 'bogus' as never)).toEqual({ ok: false });
  expect(db.treeUpdateNodeProgress('nope', 'writing')).toEqual({ ok: false });
  expect(db.treeUpdateNodeProgress('n1', 'writing')).toEqual({ ok: true });
  expect(db.treeListNodes('main').find((n) => n.id === 'n1')!.progress).toBe('writing');

  // 删节点：仅 minor 且未落地
  expect(db.treeDeleteNode('n0')).toEqual({ ok: false }); // major
  expect(db.treeDeleteNode('n2')).toEqual({ ok: false }); // landed
  expect(db.treeDeleteNode('n1')).toEqual({ ok: true });
  expect(db.treeDeleteNode('n1')).toEqual({ ok: false });
  expect(db.treeListNodes('main').map((n) => n.id)).toEqual(['n0', 'n2']);

  // 章纲：未落地可改 beat/plan；空串删字段；landed 只放行 hook-only
  db.treeAppendNode(node({ id: 'n3', parentId: 'n0', beat: '未落地' }));
  expect(db.treeUpdateNodePlan('n0', { plan: { when: '夜里', where: '渡口' } })).toEqual({ ok: false }); // landed 非 hook-only
  expect(db.treeUpdateNodePlan('n0', { beat: '不许改' })).toEqual({ ok: false });
  expect(db.treeUpdateNodePlan('n0', { plan: { hook: '谁敲门' } })).toEqual({ ok: true });
  let n0 = db.treeListNodes('main').find((n) => n.id === 'n0')!;
  expect(n0.plan).toEqual({ hook: '谁敲门' });
  expect(db.treeUpdateNodePlan('n3', { beat: '改标题', plan: { when: '夜里', where: '渡口' } })).toEqual({ ok: true });
  let n3 = db.treeListNodes('main').find((n) => n.id === 'n3')!;
  expect(n3.beat).toBe('改标题');
  expect(n3.plan).toEqual({ when: '夜里', where: '渡口' });
  expect(db.treeUpdateNodePlan('n3', { plan: { where: '' } })).toEqual({ ok: true });
  n3 = db.treeListNodes('main').find((n) => n.id === 'n3')!;
  expect(n3.plan).toEqual({ when: '夜里' });
  expect(db.treeUpdateNodePlan('n3', { beat: '   ' })).toEqual({ ok: false }); // 空标题拒绝
  expect(db.treeUpdateNodePlan('nope', { beat: 'x' })).toEqual({ ok: false });

  // p_refs：去重保序
  expect(db.treeAppendNodeRefs('n0', ['p1', 'p2', 'p1', ' ', 'p3'])).toEqual({ ok: true });
  expect(db.treeAppendNodeRefs('n0', ['p2', 'p4'])).toEqual({ ok: true });
  expect(db.treeListNodes('main').find((n) => n.id === 'n0')!.p_refs).toEqual(['p1', 'p2', 'p3', 'p4']);
  expect(db.treeAppendNodeRefs('nope', ['p1'])).toEqual({ ok: false });
  db.close();
});

it('treeDeleteBranch：主线拒绝；非主线连节点一起删', () => {
  const db = makeDb();
  db.treeSaveBranch(branch());
  db.treeSaveBranch(branch({ id: 'fork1', name: '分岔 1', isMain: false }));
  db.treeAppendNode(node({ id: 'f0', branchId: 'fork1' }));
  db.treeAppendNode(node({ id: 'f1', branchId: 'fork1', parentId: 'f0' }));

  expect(db.treeDeleteBranch('main')).toEqual({ ok: false });
  expect(db.treeDeleteBranch('nope')).toEqual({ ok: false });
  expect(db.treeDeleteBranch('fork1')).toEqual({ ok: true });
  expect(db.treeListBranches('w1').map((b) => b.id)).toEqual(['main']);
  expect(db.treeListNodes('fork1')).toEqual([]);
  db.close();
});

it('forkBranch：单事务建枝 + 复制节点/章 + 新枝设为当前，母枝不受影响', () => {
  const db = makeDb();
  db.treeSaveBranch(branch());
  const n0 = node({ id: 'n0', beat: '雨夜起点', progress: 'landed', p_refs: ['p1'] });
  const n1 = node({ id: 'n1', parentId: 'n0', beat: '他推开门', progress: 'writing' });
  const n2 = node({ id: 'n2', parentId: 'n1', beat: '屋里没人' });
  db.treeAppendNode(n0);
  db.treeAppendNode(n1);
  db.treeAppendNode(n2);
  const mainSnap: WorkspaceSnapshot = {
    docs: [
      { id: 'd1', title: '第 1 章', paras: [{ id: 'p1', text: '雨下了整夜。', ai: false }], nodeId: 'n0' },
      { id: 'd2', title: '第 2 章', paras: [{ id: 'p2', text: '他推开门。', ai: true }], nodeId: 'n1' },
      { id: 'd3', title: '第 3 章', paras: [{ id: 'p3', text: '屋里没人。', ai: false }], nodeId: 'n2' },
    ],
    activeId: 'd2',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    trash: [],
  };
  db.workspaceSaveFor('w1', mainSnap);

  let seq = 0;
  const plan = planForkCopy({
    sourceBranchId: 'main',
    newBranchId: 'fork1',
    forkNodeId: 'n1',
    nodes: [n0, n1, n2],
    chapters: mainSnap.docs,
    newId: (prefix) => `${prefix}-c${++seq}`,
    now: '2026-12-30T03:00:00.000Z',
  })!;
  const forkBranch: TreeBranch = {
    id: 'fork1',
    workId: 'w1',
    name: '分岔 1',
    isMain: false,
    parentBranchId: 'main',
    forkedAtNodeId: 'n1',
    createdAt: '2026-12-30T03:00:00.000Z',
  };
  expect(db.forkBranch({ workId: 'w1', branch: forkBranch, nodes: plan.nodes, chapters: plan.chapters })).toEqual({
    ok: true,
  });

  // 枝表 + 节点（祖先链 n0→n1 两个副本，p_refs 清空，parent 重映射）
  const branches = db.treeListBranches('w1');
  expect(branches.map((b) => b.name)).toEqual(['主线', '分岔 1']);
  expect(branches[1]).toMatchObject({ isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n1' });
  const copied = db.treeListNodes('fork1');
  expect(copied.map((n) => n.beat)).toEqual(['雨夜起点', '他推开门']);
  expect(copied.every((n) => n.p_refs.length === 0)).toBe(true);
  expect(copied[0]!.parentId).toBeNull();
  expect(copied[1]!.parentId).toBe(copied[0]!.id);
  expect(copied[0]!.snapshot).toEqual(n0.snapshot);

  // 新枝成为当前：当前章 = 复制后的最后一章（第 2 章副本）
  const cur = db.workspaceLoad()!;
  expect(cur.activeBranchId).toBe('fork1');
  expect(cur.docs.map((d) => d.title)).toEqual(['第 1 章', '第 2 章']);
  expect(cur.activeId).toBe(cur.docs[1]!.id);
  expect(cur.docs[0]).toMatchObject({ branchId: 'fork1', nodeId: copied[0]!.id, originChapterId: 'd1' });
  expect(cur.docs[1]).toMatchObject({ branchId: 'fork1', nodeId: copied[1]!.id, originChapterId: 'd2' });
  // 段落是新 id（不共享原文 id）
  expect(cur.docs[0]!.paras[0]!.id).not.toBe('p1');
  expect(cur.docs[0]!.paras[0]!.text).toBe('雨下了整夜。');

  // 母枝 3 章原样（分岔点之后的第 3 章不复制）
  const backMain = db.workspaceSetActiveBranch('w1', 'main')!;
  expect(backMain.docs.map((d) => d.id)).toEqual(['d1', 'd2', 'd3']);
  expect(backMain.docs[2]!.nodeId).toBe('n2');
  expect(db.treeListNodes('main').map((n) => n.id)).toEqual(['n0', 'n1', 'n2']);
  db.close();
});

it('forkBranch：参数非法 / 重复枝 id / 章 id 冲突 → 失败且整体回滚', () => {
  const db = makeDb();
  db.treeSaveBranch(branch());
  const n0 = node({ id: 'n0' });
  db.treeAppendNode(n0);
  const d1: WorkspaceSnapshot = {
    docs: [{ id: 'd1', title: '第 1 章', paras: [{ id: 'p1', text: '正文', ai: false }], nodeId: 'n0' }],
    activeId: 'd1',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    trash: [],
  };
  db.workspaceSaveFor('w1', d1);

  const goodBranch: TreeBranch = {
    id: 'fork1',
    workId: 'w1',
    name: '分岔 1',
    isMain: false,
    createdAt: '2026-12-30T03:00:00.000Z',
  };
  const goodNodes = [node({ id: 'n0c', branchId: 'fork1', parentId: null })];
  const goodChapters = [
    { id: 'd1c', title: '第 1 章', paras: [{ id: 'p1c', text: '正文', ai: false }], nodeId: 'n0c', originChapterId: 'd1' },
  ];

  expect(db.forkBranch({})).toEqual({ ok: false, code: 'bad-args' });
  expect(
    db.forkBranch({
      workId: 'w1',
      branch: { ...goodBranch, name: 123 as unknown as string },
      nodes: goodNodes,
      chapters: goodChapters,
    }),
  ).toEqual({ ok: false, code: 'bad-args' });
  expect(
    db.forkBranch({
      workId: 'w1',
      branch: goodBranch,
      nodes: [{ ...goodNodes[0]!, branchId: 'main' }],
      chapters: goodChapters,
    }),
  ).toEqual({ ok: false, code: 'bad-args' }); // 节点 branchId 必须等于新枝 id

  // 重复枝 id → fork-failed，且不落任何节点/章节
  const dupBranch = db.forkBranch({
    workId: 'w1',
    branch: { ...goodBranch, id: 'main' },
    nodes: [node({ id: 'dup-node', branchId: 'main' })],
    chapters: [],
  });
  expect(dupBranch).toEqual({ ok: false, code: 'fork-failed' });
  expect(db.treeListNodes('main').map((n) => n.id)).toEqual(['n0']);
  expect(db.countRows('chapters')).toBe(1);

  // 章节 id 冲突（d1 已存在）→ 事务回滚：新枝、新节点都不得留下
  const conflict = db.forkBranch({
    workId: 'w1',
    branch: goodBranch,
    nodes: goodNodes,
    chapters: [{ ...goodChapters[0]!, id: 'd1' }],
  });
  expect(conflict).toEqual({ ok: false, code: 'fork-failed' });
  expect(db.treeListBranches('w1').map((b) => b.id)).toEqual(['main']);
  expect(db.treeListNodes('fork1')).toEqual([]);
  expect(db.countRows('chapters')).toBe(1);
  // 当前枝未被切换
  expect(db.workspaceLoad()!.activeBranchId).toBeUndefined();

  // 作品不存在 → fork-failed
  expect(
    db.forkBranch({ workId: 'nope', branch: { ...goodBranch, id: 'fork2' }, nodes: [], chapters: [] }),
  ).toEqual({ ok: false, code: 'fork-failed' });
  db.close();
});

it('workDelete / workRestore：删书回收站保留所有分枝章节，恢复后各枝仍在', () => {
  const db = makeDb();
  db.workCreate('要被删的书', 'w2');
  db.workspaceSaveFor('w2', {
    docs: [{ id: 'a1', title: '主线 1', paras: [{ id: 'ap1', text: '主线正文', ai: false }] }],
    activeId: 'a1',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    trash: [],
  });
  db.workspaceSaveFor('w2', {
    docs: [
      { id: 'b1', title: '分岔 1', paras: [{ id: 'bp1', text: '分岔正文', ai: false }], branchId: 'fork1', nodeId: 'fn0' },
    ],
    activeId: 'b1',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    trash: [],
    activeBranchId: 'fork1',
  });
  // 当前枝是 fork1
  expect(db.workspaceLoadFor('w2')!.docs.map((d) => d.id)).toEqual(['b1']);

  db.workDelete('w2');
  expect(db.worksList().map((w) => w.id)).not.toContain('w2');

  const trash = db.workTrashList();
  const hit = trash.find((t) => t.id === 'w2')!;
  expect(hit).toBeTruthy();

  const restoredId = db.workRestore('w2', 'w2r');
  const restoredBranches = db.workspaceSetActiveBranch(restoredId, 'main')!;
  expect(restoredBranches.docs.map((d) => d.id)).toEqual(['a1']);
  expect(restoredBranches.docs[0]!.paras[0]!.text).toBe('主线正文');
  const restoredFork = db.workspaceSetActiveBranch(restoredId, 'fork1')!;
  expect(restoredFork.docs.map((d) => d.id)).toEqual(['b1']);
  expect(restoredFork.docs[0]!.nodeId).toBe('fn0');
  expect(restoredFork.docs[0]!.paras[0]!.text).toBe('分岔正文');
  db.close();
});

it('treeDeleteNodeCascade：任意节点可删（含 landed major）+ 子上挂一级 + 其它枝不动', () => {
  const db = makeDb();
  db.treeSaveBranch(branch());
  db.treeSaveBranch(branch({ id: 'fork1', name: '分岔 1', isMain: false, parentBranchId: 'main', forkedAtNodeId: 'n1' }));
  db.treeAppendNode(node({ id: 'n0', beat: '起点', progress: 'landed' }));
  db.treeAppendNode(node({ id: 'n1', parentId: 'n0', beat: '雨夜', progress: 'landed' }));
  db.treeAppendNode(node({ id: 'n2', parentId: 'n1', beat: '推门' }));
  db.treeAppendNode(node({ id: 'fn0', branchId: 'fork1', parentId: null, beat: '分岔起点' }));
  expect(db.treeDeleteNodeCascade('nope')).toEqual({ ok: false });
  expect(db.treeDeleteNodeCascade('n1')).toEqual({ ok: true });
  expect(db.treeListNodes('main').map((n) => [n.id, n.parentId])).toEqual([['n0', null], ['n2', 'n0']]);
  expect(db.treeListNodes('fork1').map((n) => n.id)).toEqual(['fn0']);
  db.close();
});

it('treeDeleteBranch：删非主线枝清该枝章节与节点，章节已在回收站可恢复，主线不受影响', () => {
  const db = makeDb();
  db.treeSaveBranch(branch());
  db.treeSaveBranch(branch({ id: 'fork1', name: '分岔 1', isMain: false, parentBranchId: 'main' }));
  db.treeAppendNode(node({ id: 'n0', beat: '起点' }));
  db.treeAppendNode(node({ id: 'fn0', branchId: 'fork1', beat: '分岔起点' }));
  const mainDoc = { id: 'a1', title: '主线章', paras: [{ id: 'ap1', text: '主线正文', ai: false }], branchId: 'main' };
  const forkDoc = { id: 'b1', title: '分岔章', paras: [{ id: 'bp1', text: '分岔正文', ai: false }], branchId: 'fork1', nodeId: 'fn0' };
  db.workspaceSaveFor('w1', {
    docs: [mainDoc, forkDoc], activeId: 'a1', activeBranchId: 'main',
    exportOpts: { indent: true, blank: true, skipEmpty: true }, trash: [],
  });
  // 命令层先把被删枝章节移入回收站（此时 chapters 表仍含两枝章）
  db.workspaceSaveFor('w1', {
    docs: [mainDoc], activeId: 'a1', activeBranchId: 'main',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    trash: [{ id: 'b1', title: '分岔章', paras: [{ id: 'bp1', text: '分岔正文', ai: false }], deletedAt: 1, origIndex: 0, branchId: 'fork1', nodeId: 'fn0' }],
  });
  expect(db.treeDeleteBranch('main')).toEqual({ ok: false });
  expect(db.treeDeleteBranch('fork1')).toEqual({ ok: true });
  expect(db.treeListNodes('fork1')).toEqual([]);
  expect(db.treeListBranches('w1').map((b) => b.id)).toEqual(['main']);
  const snap = db.workspaceLoadFor('w1')!;
  expect(snap.docs.map((d) => d.id)).toEqual(['a1']);
  expect(snap.trash.map((t) => [t.id, t.branchId])).toEqual([['b1', 'fork1']]);
  db.close();
});
