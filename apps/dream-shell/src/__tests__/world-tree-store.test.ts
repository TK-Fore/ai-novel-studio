/**
 * 世界树仓本地实现（WorldTreeRepo adapter）行为测试。
 * 覆盖：listNodes/listBranches 按 workId/branchId 过滤；appendNode 幂等/conflict/stale；
 * updateNodeProgress 手改四态；deleteNode 仅 minor 且非 landed；脏数据/坏 JSON 不抛。
 */
import { describe, expect, it } from 'vitest';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { createLocalWorldTreeRepo, WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store';
import type { StorageLike } from '../data/style-card-store';

function memStore(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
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
  return { id: 'b-main', workId: 'book-1', name: '主线', isMain: true, createdAt: '2026-12-30T00:00:00.000Z', ...over };
}

function node(over: Partial<TreeNode> & { id: string }): TreeNode {
  return {
    branchId: 'b-main',
    parentId: null,
    tier: 'minor',
    beat: '一句话',
    p_refs: [],
    progress: 'planned',
    snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
    factRefs: [],
    createdBy: 'human',
    createdAt: '2026-12-30T00:00:00.000Z',
    ...over,
  };
}

function seed(branches: TreeBranch[], nodes: TreeNode[]): StorageLike {
  const st = memStore();
  st.setItem(WORLD_TREE_STORAGE_KEY, JSON.stringify({ branches, nodes }));
  return st;
}

describe('createLocalWorldTreeRepo · 读', () => {
  it('空仓 → []；按 workId / branchId 过滤', async () => {
    const repo = createLocalWorldTreeRepo({ storage: memStore() });
    expect(await repo.listBranches('book-1')).toEqual([]);
    expect(await repo.listNodes('b-main')).toEqual([]);

    const st = seed(
      [branch(), branch({ id: 'b-alt', workId: 'book-2', isMain: false })],
      [node({ id: 'n1' }), node({ id: 'n2', branchId: 'b-other' })],
    );
    const r2 = createLocalWorldTreeRepo({ storage: st });
    expect((await r2.listBranches('book-1')).map((b) => b.id)).toEqual(['b-main']);
    expect((await r2.listBranches('book-2')).map((b) => b.id)).toEqual(['b-alt']);
    expect((await r2.listNodes('b-main')).map((n) => n.id)).toEqual(['n1']);
    expect((await r2.listNodes('b-other')).map((n) => n.id)).toEqual(['n2']);
  });

  it('坏 JSON / 缺字段脏数据 → 不抛，跳过', async () => {
    const st = memStore();
    st.setItem(WORLD_TREE_STORAGE_KEY, '{not json');
    expect(await createLocalWorldTreeRepo({ storage: st }).listNodes('b-main')).toEqual([]);

    st.setItem(
      WORLD_TREE_STORAGE_KEY,
      JSON.stringify({ branches: [{ id: 'x' }], nodes: [{ id: 'n1' }, { ...node({ id: 'n2' }), progress: 'bogus' }] }),
    );
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect(await repo.listBranches('book-1')).toEqual([]);
    expect(await repo.listNodes('b-main')).toEqual([]);
  });
});

describe('createLocalWorldTreeRepo · appendNode', () => {
  it('新节点追加成功；同 id 同内容幂等；同 id 不同内容 → conflict', async () => {
    const st = memStore();
    st.setItem(WORLD_TREE_STORAGE_KEY, JSON.stringify({ branches: [], nodes: [] }));
    const repo = createLocalWorldTreeRepo({ storage: st });
    const n = node({ id: 'n0' });
    expect(await repo.appendNode(n)).toEqual({ ok: true, id: 'n0' });
    expect(await repo.appendNode(n)).toEqual({ ok: true, id: 'n0' });
    expect((await repo.listNodes('b-main')).length).toBe(1);
    expect(await repo.appendNode({ ...n, beat: '改了' })).toEqual({ ok: false, code: 'conflict' });
  });

  it('父节点缺失 / 父节点在别的分枝 → stale', async () => {
    const st = memStore();
    st.setItem(WORLD_TREE_STORAGE_KEY, JSON.stringify({ branches: [], nodes: [] }));
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect(await repo.appendNode(node({ id: 'n1', parentId: 'gone' }))).toEqual({ ok: false, code: 'stale' });
    await repo.appendNode(node({ id: 'p' }));
    expect(await repo.appendNode(node({ id: 'n2', parentId: 'p', branchId: 'b-alt' }))).toEqual({ ok: false, code: 'stale' });
    expect(await repo.appendNode(node({ id: 'n3', parentId: 'p' }))).toEqual({ ok: true, id: 'n3' });
  });

  it('非法节点（progress 不在四态）→ conflict，不写入', async () => {
    const st = memStore();
    st.setItem(WORLD_TREE_STORAGE_KEY, JSON.stringify({ branches: [], nodes: [] }));
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect(await repo.appendNode({ ...node({ id: 'bad' }), progress: 'bogus' as never })).toEqual({ ok: false, code: 'conflict' });
    expect(await repo.listNodes('b-main')).toEqual([]);
  });
});

describe('createLocalWorldTreeRepo · updateNodeProgress / deleteNode', () => {
  it('手改进度（含 skipped）；节点不存在 / 非法值 → ok:false', async () => {
    const st = seed([], [node({ id: 'n1' })]);
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect(await repo.updateNodeProgress('n1', 'skipped')).toEqual({ ok: true });
    expect((await repo.listNodes('b-main'))[0]!.progress).toBe('skipped');
    expect(await repo.updateNodeProgress('nope', 'landed')).toEqual({ ok: false });
    expect(await repo.updateNodeProgress('n1', 'bogus' as never)).toEqual({ ok: false });
  });

  it('deleteNode 只允许 minor 且非 landed', async () => {
    const st = seed(
      [],
      [
        node({ id: 'm1', tier: 'major' }),
        node({ id: 'm2', tier: 'minor', progress: 'landed' }),
        node({ id: 'm3', tier: 'minor', progress: 'writing' }),
      ],
    );
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect(await repo.deleteNode('m1')).toEqual({ ok: false });
    expect(await repo.deleteNode('m2')).toEqual({ ok: false });
    expect(await repo.deleteNode('nope')).toEqual({ ok: false });
    expect(await repo.deleteNode('m3')).toEqual({ ok: true });
    expect((await repo.listNodes('b-main')).map((n) => n.id)).toEqual(['m1', 'm2']);
  });
});

describe('createLocalWorldTreeRepo · T5 updateNodePlan / appendNodeRefs', () => {
  it('updateNodePlan：planned 节点改 beat / plan（按字段合并、空串删字段、空 plan 删对象）', async () => {
    const st = seed([], [node({ id: 'n1', progress: 'planned', plan: { when: '夜', where: '雾港' } })]);
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect(await repo.updateNodePlan!('n1', { beat: '  新走向  ' })).toEqual({ ok: true });
    expect(await repo.updateNodePlan!('n1', { plan: { hook: ' 谁在门外 ' } })).toEqual({ ok: true });
    let n = (await repo.listNodes('b-main'))[0]!;
    expect(n.beat).toBe('新走向');
    expect(n.plan).toEqual({ when: '夜', where: '雾港', hook: '谁在门外' });
    // 空串 = 删字段；全空 = 删 plan
    expect(await repo.updateNodePlan!('n1', { plan: { when: '', where: '', hook: '' } })).toEqual({ ok: true });
    n = (await repo.listNodes('b-main'))[0]!;
    expect(n.plan).toBeUndefined();
    // 非法：空 beat / 节点不存在 / patch 非法
    expect(await repo.updateNodePlan!('n1', { beat: '   ' })).toEqual({ ok: false });
    expect(await repo.updateNodePlan!('nope', { beat: 'x' })).toEqual({ ok: false });
    expect(await repo.updateNodePlan!('n1', null as never)).toEqual({ ok: false });
  });

  it('updateNodePlan：landed 冻结成事实，但允许「只补 plan.hook」（章末钩子软提示）', async () => {
    const st = seed([], [node({ id: 'n1', progress: 'landed', p_refs: ['p1'], beat: '已写', plan: { where: '雾港' } })]);
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect(await repo.updateNodePlan!('n1', { beat: '改已落地' })).toEqual({ ok: false });
    expect(await repo.updateNodePlan!('n1', { plan: { where: '改地点' } })).toEqual({ ok: false });
    expect(await repo.updateNodePlan!('n1', { plan: { hook: '钥匙', where: 'x' } })).toEqual({ ok: false });
    expect(await repo.updateNodePlan!('n1', { plan: { hook: '钥匙', where: undefined } })).toEqual({ ok: false });
    expect(await repo.updateNodePlan!('n1', { beat: 'x', plan: { hook: '钥匙' } })).toEqual({ ok: false });
    expect(await repo.updateNodePlan!('n1', { plan: { hook: ' 那把小铜钥匙是谁的？ ' } })).toEqual({ ok: true });
    const n = (await repo.listNodes('b-main'))[0]!;
    expect(n.beat).toBe('已写');
    expect(n.plan).toEqual({ where: '雾港', hook: '那把小铜钥匙是谁的？' });
  });

  it('appendNodeRefs：去重、保序、不动 progress；节点不存在 → ok:false（空列表 → ok:true）', async () => {
    const st = seed([], [node({ id: 'n1', progress: 'planned', p_refs: ['p1'] })]);
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect(await repo.appendNodeRefs!('n1', ['p1', 'p2', ' p3 ', '', 'p2'])).toEqual({ ok: true });
    let n = (await repo.listNodes('b-main'))[0]!;
    expect(n.p_refs).toEqual(['p1', 'p2', 'p3']);
    expect(n.progress).toBe('planned');
    expect(await repo.appendNodeRefs!('n1', ['p2'])).toEqual({ ok: true });
    expect(await repo.appendNodeRefs!('n1', [])).toEqual({ ok: true });
    expect(await repo.appendNodeRefs!('nope', ['p1'])).toEqual({ ok: false });
    n = (await repo.listNodes('b-main'))[0]!;
    expect(n.p_refs).toEqual(['p1', 'p2', 'p3']);
  });
});

describe('createLocalWorldTreeRepo · S6 分枝管理（status / note / deleteBranch）', () => {
  it('saveBranch：status 合法值写入并回读；非法 status / note 非字符串 → ok:false 不写入', async () => {
    const st = seed([branch()], []);
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect(await repo.saveBranch!(branch({ status: 'archived', note: '先放着' }))).toEqual({ ok: true });
    const got = (await repo.listBranches('book-1'))[0]!;
    expect(got.status).toBe('archived');
    expect(got.note).toBe('先放着');
    expect(await repo.saveBranch!({ ...branch(), status: 'bogus' as never })).toEqual({ ok: false });
    expect(await repo.saveBranch!({ ...branch(), note: 123 as never })).toEqual({ ok: false });
    expect((await repo.listBranches('book-1'))[0]!.status).toBe('archived');
  });

  it('deleteBranch：删除非主线枝（空枝/有节点都删，连带该枝节点）；主枝 / 不存在 → ok:false', async () => {
    const branches = [
      branch(),
      branch({ id: 'empty', name: '分岔 1', isMain: false }),
      branch({ id: 'full', name: '分岔 2', isMain: false }),
    ];
    const st = seed(branches, [node({ id: 'n0' }), node({ id: 'f0', branchId: 'full' }), node({ id: 'f1', branchId: 'full', parentId: 'f0' })]);
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect(await repo.deleteBranch!('main')).toEqual({ ok: false });
    expect(await repo.deleteBranch!('nope')).toEqual({ ok: false });
    expect(await repo.deleteBranch!('full')).toEqual({ ok: true });
    expect((await repo.listBranches('book-1')).map((b) => b.id)).toEqual(['b-main', 'empty']);
    // 连带该枝节点一并删；别的枝节点不动
    expect(await repo.listNodes('full')).toEqual([]);
    expect((await repo.listNodes('b-main')).map((n) => n.id)).toEqual(['n0']);
    expect(await repo.deleteBranch!('empty')).toEqual({ ok: true });
    expect((await repo.listBranches('book-1')).map((b) => b.id)).toEqual(['b-main']);
    // 删除后可复用同名再建
    expect(await repo.saveBranch!(branch({ id: 'again', name: '分岔 2', isMain: false }))).toEqual({ ok: true });
    expect((await repo.listBranches('book-1')).map((b) => b.name)).toEqual(['主线', '分岔 2']);
  });

  it('脏 status（不在三态）的枝在读取时被跳过', async () => {
    const st = memStore();
    st.setItem(
      WORLD_TREE_STORAGE_KEY,
      JSON.stringify({ branches: [{ ...branch(), status: 'ghost' }, branch()], nodes: [] }),
    );
    const repo = createLocalWorldTreeRepo({ storage: st });
    expect((await repo.listBranches('book-1')).map((b) => b.id)).toEqual(['b-main']);
  });
});
