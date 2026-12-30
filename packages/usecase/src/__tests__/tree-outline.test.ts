/**
 * T5 · 章纲视图 + 续写到下一节点（纯函数）。
 *
 * 覆盖：buildOutlineView（卷分组、当前卷展开、历史卷折叠、当前节点缺省、剩余数、截断）；
 * nextPlannedNode / nextNodeAfter / nodeChapterNo；nextNodePromptLines / buildToNextNodeRequest /
 * resolveToNextNode；requestContinuation(mode:'to-next-node') 行为与默认逐字节不变。
 */
import { describe, expect, it } from 'vitest';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import {
  OUTLINE_RECENT_LIMIT,
  OUTLINE_VOLUME_SIZE,
  TO_NEXT_NODE_COPY,
  buildOutlineView,
  buildToNextNodeRequest,
  nextNodeAfter,
  nextNodePromptLines,
  nextPlannedNode,
  nodeChapterNo,
  requestContinuation,
  resolveToNextNode,
} from '../index.js';

function node(id: string, parentId: string | null, p: Partial<TreeNode> = {}): TreeNode {
  return {
    id,
    branchId: 'main',
    parentId,
    tier: 'major',
    beat: '节点' + id,
    p_refs: [],
    progress: 'planned',
    snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
    factRefs: [],
    createdBy: 'human',
    createdAt: '2026-12-29T00:00:00Z',
    ...p,
  };
}

const BRANCH: TreeBranch[] = [{ id: 'main', workId: 'w1', name: '主线', isMain: true, createdAt: '2026-12-29T00:00:00Z' }];

describe('T5 · tree/outline 纯函数', () => {
  it('nodeChapterNo：大节点计章（根=1），minor 继承章序', () => {
    const nodes = [
      node('a', null, { tier: 'major' }),
      node('b', 'a', { tier: 'minor' }),
      node('c', 'a', { tier: 'major' }),
    ];
    expect(nodeChapterNo(nodes, 'a')).toBe(1);
    expect(nodeChapterNo(nodes, 'b')).toBe(1);
    expect(nodeChapterNo(nodes, 'c')).toBe(2);
  });

  it('nextPlannedNode：从当前节点之后找下一个 planned，跳过 skipped/landed/writing', () => {
    const nodes = [
      node('n1', null, { progress: 'landed', p_refs: ['p1'], tier: 'major' }),
      node('n2', 'n1', { progress: 'skipped' }),
      node('n3', 'n2', { progress: 'landed', p_refs: ['p2'] }),
      node('n4', 'n3', { progress: 'planned' }),
      node('n5', 'n4', { progress: 'planned' }),
    ];
    const paras = [{ id: 'p1', text: '有字' }, { id: 'p2', text: '有字' }];
    expect(nextPlannedNode(nodes, 'n3', paras)?.id).toBe('n4');
    expect(nextPlannedNode(nodes, 'n4', paras)?.id).toBe('n5');
    expect(nextPlannedNode(nodes, 'n5', paras)).toBeNull();
    // 缺省 current → 从第一个节点起找
    expect(nextPlannedNode(nodes, undefined, paras)?.id).toBe('n4');
  });

  it('nextNodeAfter：紧邻下一节点；找不到 → null', () => {
    const nodes = [node('a', null), node('b', 'a')];
    expect(nextNodeAfter(nodes, 'a')?.id).toBe('b');
    expect(nextNodeAfter(nodes, 'b')).toBeNull();
    expect(nextNodeAfter(nodes, 'zzz')).toBeNull();
  });

  it('buildOutlineView：空输入 → 空视图不抛', () => {
    const v = buildOutlineView(BRANCH, [], []);
    expect(v.cards).toEqual([]);
    expect(v.volumes).toEqual([]);
    expect(v.currentId).toBe('');
    expect(v.nextPlannedId).toBe('');
  });

  it('buildOutlineView：卷分组 + 当前卷展开 + 历史卷折叠', () => {
    // 每卷 3 章（volumeSize=3）→ 7 章分 3 卷
    const nodes: TreeNode[] = [];
    for (let i = 1; i <= 7; i += 1) {
      nodes.push(node('n' + i, i === 1 ? null : 'n' + (i - 1)));
    }
    const v = buildOutlineView(BRANCH, nodes, [], { volumeSize: 3, currentId: 'n7' });
    expect(v.branchName).toBe('主线');
    expect(v.volumes.map((x) => x.volumeNo)).toEqual([1, 2, 3]);
    const vol1 = v.volumes.find((x) => x.volumeNo === 1)!;
    const vol3 = v.volumes.find((x) => x.volumeNo === 3)!;
    expect(vol1.folded).toBe(true);
    expect(vol1.current).toBe(false);
    expect(vol3.folded).toBe(false);
    expect(vol3.current).toBe(true);
    expect(v.cards.find((c) => c.id === 'n7')!.isCurrent).toBe(true);
    expect(OUTLINE_VOLUME_SIZE).toBe(30);
    // 当前卷还有未落地节点 → remaining ≥ 1
    expect(v.remaining).toBeGreaterThan(0);
  });

  it('buildOutlineView：缺省当前节点 = 第一个 planned/writing，否则最后 landed', () => {
    const nodes = [
      node('n1', null, { progress: 'landed', p_refs: ['p1'] }),
      node('n2', 'n1', { progress: 'landed', p_refs: ['p2'] }),
      node('n3', 'n2', { progress: 'writing', p_refs: ['p3'] }),
      node('n4', 'n3', { progress: 'planned' }),
    ];
    const paras = [{ id: 'p1', text: 'x' }, { id: 'p2', text: 'x' }];
    const v = buildOutlineView(BRANCH, nodes, paras);
    expect(v.currentId).toBe('n3');
    expect(v.nextPlannedId).toBe('n4');
    // 都已落地 → 取最后一个 landed
    const allLanded = nodes.map((n) => ({ ...n, progress: 'landed' as const, p_refs: ['p1'] }));
    expect(buildOutlineView(BRANCH, allLanded, paras).currentId).toBe('n4');
  });

  it('buildOutlineView：skipped 手改生效（不进入 nextPlannedId，不算 remaining）', () => {
    const nodes = [
      node('n1', null, { progress: 'landed', p_refs: ['p1'] }),
      node('n2', 'n1', { progress: 'skipped' }),
      node('n3', 'n2', { progress: 'planned' }),
    ];
    const v = buildOutlineView(BRANCH, nodes, [{ id: 'p1', text: '有字' }], { currentId: 'n1' });
    expect(v.nextPlannedId).toBe('n3');
    expect(v.cards.find((c) => c.id === 'n2')!.progress).toBe('skipped');
  });

  it('buildOutlineView：展开历史卷（expandedVolumes）→ 该卷 folded=false；当前卷恒展开', () => {
    const nodes: TreeNode[] = [];
    for (let i = 1; i <= 40; i += 1) nodes.push(node('n' + i, i === 1 ? null : 'n' + (i - 1)));
    const v = buildOutlineView(BRANCH, nodes, [], { volumeSize: 10, currentId: 'n35', recentLimit: 100, expandedVolumes: [1] });
    expect(v.volumes.find((x) => x.volumeNo === 1)!.folded).toBe(false);
    expect(v.volumes.find((x) => x.volumeNo === 2)!.folded).toBe(true);
    expect(v.volumes.find((x) => x.volumeNo === 4)!.folded).toBe(false); // 当前卷恒展开
  });

  it('buildOutlineView：当前卷窗口截断（truncated）；历史卷点开后整卷铺开（不受窗口限制）', () => {
    const nodes: TreeNode[] = [];
    for (let i = 1; i <= 30; i += 1) nodes.push(node('n' + i, i === 1 ? null : 'n' + (i - 1)));
    // 一卷 100 章 → 全在卷 1（当前卷）；当前节点 n25 → 窗口 n15..n30
    const v = buildOutlineView(BRANCH, nodes, [], { volumeSize: 100, currentId: 'n25' });
    expect(v.truncated).toBe(true);
    expect(v.cards.find((c) => c.id === 'n25')!.folded).toBe(false);
    expect(v.cards.find((c) => c.id === 'n30')!.folded).toBe(false);
    expect(v.cards.find((c) => c.id === 'n15')!.folded).toBe(false);
    expect(v.cards.find((c) => c.id === 'n14')!.folded).toBe(true); // 窗口外
    expect(v.cards.find((c) => c.id === 'n1')!.folded).toBe(true); // 窗口外
    // 一卷 10 章：当前 n25 在卷 3；未展开的卷 1 折叠，点开卷 1 后整卷铺开（即使不在 20 章窗口内）
    const v2 = buildOutlineView(BRANCH, nodes, [], { volumeSize: 10, currentId: 'n25' });
    expect(v2.cards.find((c) => c.id === 'n1')!.folded).toBe(true);
    const v3 = buildOutlineView(BRANCH, nodes, [], { volumeSize: 10, currentId: 'n25', expandedVolumes: [1] });
    expect(v3.volumes.find((x) => x.volumeNo === 1)!.folded).toBe(false);
    expect(v3.cards.filter((c) => c.volumeNo === 1).every((c) => !c.folded)).toBe(true);
    expect(OUTLINE_RECENT_LIMIT).toBe(20);
  });

  it('buildOutlineView：hook/plan/children/refCount 进卡片；minor 标记保留', () => {
    const nodes = [
      node('n1', null, { beat: '他推开门', plan: { hook: '那把小铜钥匙是谁的？' }, p_refs: ['p1'] }),
      node('n2', 'n1', { tier: 'minor', beat: '插曲' }),
      node('n3', 'n1', { tier: 'major', beat: '他留下', plan: { where: '旧礼堂' } }),
    ];
    const v = buildOutlineView(BRANCH, nodes, [{ id: 'p1', text: '正文' }]);
    const c1 = v.cards.find((c) => c.id === 'n1')!;
    expect(c1.beat).toBe('他推开门');
    expect(c1.hook).toBe('那把小铜钥匙是谁的？');
    expect(c1.children).toBe(2);
    expect(c1.refCount).toBe(1);
    expect(v.cards.find((c) => c.id === 'n2')!.tier).toBe('minor');
    expect(v.cards.find((c) => c.id === 'n3')!.plan!.where).toBe('旧礼堂');
  });
});

describe('T5 · 续写到下一节点（continuation）', () => {
  it('nextNodePromptLines：空 → 空串；有方向 → 【下一节点】+ 场景/钩子', () => {
    expect(nextNodePromptLines(null)).toBe('');
    expect(nextNodePromptLines({})).toBe('');
    expect(nextNodePromptLines({ beat: '他推开门' })).toContain('【下一节点】他推开门（方向：往这里写，不是硬约束）');
    const s = nextNodePromptLines({ label: 'N8', beat: '他推开门', plan: { where: '旧礼堂', hook: '钥匙' } });
    expect(s).toContain('【下一节点】N8 他推开门');
    expect(s).toContain('【场景】旧礼堂');
    expect(s).toContain('【钩子】钥匙');
  });

  it('buildToNextNodeRequest：默认请求 + 方向行；无 next → 与默认逐字节一致', () => {
    const base = buildToNextNodeRequest('前文', null);
    expect(base.messages[0]!.content).toContain('只输出续写的正文');
    const withNext = buildToNextNodeRequest('前文', { beat: '他推开门' });
    expect(withNext.messages[1]!.content).toContain('前文');
    expect(withNext.messages[1]!.content).toContain('【下一节点】他推开门');
    expect(withNext.messages[1]!.content.startsWith(base.messages[1]!.content)).toBe(true);
  });

  it('resolveToNextNode：有方向 ok；无方向 + hasNext → no-plan；无方向 + 无下一个 → at-end', () => {
    expect(resolveToNextNode({ nextNode: { beat: '他推开门' } })).toEqual({ ok: true, nextNode: { beat: '他推开门' } });
    expect(resolveToNextNode({ hasNext: true, nextNode: null })).toEqual({ ok: false, code: 'no-plan' });
    expect(resolveToNextNode({ hasNext: false, nextNode: null })).toEqual({ ok: false, code: 'at-end' });
    expect(TO_NEXT_NODE_COPY.done('N8')).toContain('N8');
    expect(TO_NEXT_NODE_COPY.atEnd).toContain('补下一个节点');
  });

  it('requestContinuation(mode:to-next-node)：走模型并带方向行；n 固定 1 段；默认行为不变', async () => {
    const seen: any[] = [];
    const model = {
      kind: 'mock' as const,
      name: 'mock',
      generate: async (req: any) => {
        seen.push(req);
        return '他推开门。\n\n屋里全是灰。';
      },
      cancel: () => {},
    };
    const res = await requestContinuation(
      { context: '前文', n: 2, mode: 'to-next-node', nextNode: { label: 'N8', beat: '他推开门' } },
      { model },
    );
    expect(res.source).toBe('model');
    expect(res.paras.length).toBe(1);
    expect(seen[0].messages[1].content).toContain('【下一节点】N8 他推开门');
    // 默认模式：同样输入（n=2）→ 请求仍走多段提示词（逐字节不变）
    const res2 = await requestContinuation({ context: '前文', n: 2 }, { model });
    expect(seen[1].messages[0].content).toContain('空行分成恰好 2 段');
    expect(res2.paras.length).toBe(2);
  });
});
