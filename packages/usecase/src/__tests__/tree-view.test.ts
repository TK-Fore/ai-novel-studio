/**
 * 世界树 · 视图投影（T3）纯函数测试。
 * 覆盖：orderNodes / nodeDepth / nodesByBranch / buildTreeView 三行镜像（主线 + 分岔枝 + 合成行）、
 * 节点 VM 字段（编号 N<深度> / 截断 / glyph / 分岔数 / refCount / plan / isCurrent）、isRootNode / nextOpenNode。
 */
import { describe, expect, it } from 'vitest';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import {
  buildTreeView,
  isRootNode,
  nextOpenNode,
  nodeDepth,
  nodesByBranch,
  orderNodes,
} from '../tree/view.js';

function node(id: string, branchId: string, parentId: string | null, over: Partial<TreeNode> = {}): TreeNode {
  return {
    id,
    branchId,
    parentId,
    tier: 'major',
    beat: `beat-${id}`,
    p_refs: [],
    progress: 'planned',
    snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
    factRefs: [],
    createdBy: 'human',
    createdAt: '2026-12-30T00:00:00.000Z',
    ...over,
  };
}

function branch(id: string, over: Partial<TreeBranch> = {}): TreeBranch {
  return {
    id,
    workId: 'w1',
    name: id === 'main' ? '主线' : `分岔 ${id}`,
    isMain: id === 'main',
    createdAt: '2026-12-30T00:00:00.000Z',
    ...over,
  };
}

const MAIN_NODES: TreeNode[] = [
  node('n0', 'main', null, { progress: 'landed', p_refs: ['p1', 'p2'] }),
  node('n1', 'main', 'n0', { progress: 'writing' }),
  node('n2', 'main', 'n1', { progress: 'planned' }),
];

describe('orderNodes · 父在前子在后', () => {
  it('乱序输入 → 拓扑序（同层保持输入顺序）', () => {
    const list = [MAIN_NODES[2]!, MAIN_NODES[0]!, MAIN_NODES[1]!];
    expect(orderNodes(list).map((n) => n.id)).toEqual(['n0', 'n1', 'n2']);
  });
  it('分支：父后子先的场景也能把父排前', () => {
    const list = [node('c', 'main', 'b'), node('b', 'main', 'a'), node('a', 'main', null)];
    expect(orderNodes(list).map((n) => n.id)).toEqual(['a', 'b', 'c']);
  });
  it('断链节点（父不在本枝）不丢：作为无父节点按输入顺序排在前面', () => {
    const list = [node('x', 'main', 'ghost'), node('n0', 'main', null), node('n1', 'main', 'n0')];
    const ids = orderNodes(list).map((n) => n.id);
    expect(ids).toContain('x');
    expect(ids.indexOf('n0')).toBeLessThan(ids.indexOf('n1'));
    expect(ids).toHaveLength(3);
  });
  it('环不死循环：全部节点都输出且不重复', () => {
    const list = [node('a', 'main', 'b'), node('b', 'main', 'a')];
    const ids = orderNodes(list).map((n) => n.id);
    expect(ids.sort()).toEqual(['a', 'b']);
  });
  it('脏项被跳过', () => {
    const list = [null as unknown as TreeNode, { id: 'ok' } as TreeNode];
    expect(orderNodes(list).map((n) => n.id)).toEqual(['ok']);
  });
});

describe('nodeDepth · 根 = 0', () => {
  it('链深度 0/1/2', () => {
    expect(nodeDepth(MAIN_NODES, 'n0')).toBe(0);
    expect(nodeDepth(MAIN_NODES, 'n1')).toBe(1);
    expect(nodeDepth(MAIN_NODES, 'n2')).toBe(2);
  });
  it('未知节点 → 0；断链停在能走到处', () => {
    expect(nodeDepth(MAIN_NODES, 'nope')).toBe(0);
    const broken = [node('b', 'main', 'ghost'), node('c', 'main', 'b')];
    expect(nodeDepth(broken, 'c')).toBe(1);
  });
  it('环不死循环', () => {
    const ring = [node('a', 'main', 'b'), node('b', 'main', 'a')];
    expect(nodeDepth(ring, 'a')).toBeLessThanOrEqual(2);
  });
});

describe('nodesByBranch · 按枝分组并排序', () => {
  it('两枝各自拓扑序', () => {
    const all = [...MAIN_NODES, node('f1', 'fork1', null), node('f0', 'fork1', 'f1')];
    const m = nodesByBranch(all);
    expect(m.get('main')!.map((n) => n.id)).toEqual(['n0', 'n1', 'n2']);
    // f0 的 parent 是 f1（不存在于输入？f1 存在），所以 f1 在 f0 前
    expect(m.get('fork1')!.map((n) => n.id)).toEqual(['f1', 'f0']);
    expect(m.size).toBe(2);
  });
});

describe('buildTreeView · 节点 VM', () => {
  it('主线：编号 N<深度>、glyph、refCount、children、beat 截断、plan', () => {
    const longBeat = '这是一个超过二十四个字的一句话节点描述用来验证截断逻辑';
    const nodes = [
      node('n0', 'main', null, { progress: 'landed', p_refs: ['p1', 'p2'], beat: longBeat }),
      node('n1', 'main', 'n0', { progress: 'skipped', plan: { when: '雨夜', where: '渡口', hook: '谁推门' } }),
      node('n2', 'main', 'n1', { progress: 'writing' }),
    ];
    const v = buildTreeView([branch('main')], nodes);
    expect(v.rows).toHaveLength(1);
    expect(v.totalNodes).toBe(3);
    expect(v.landed).toBe(1);
    expect(v.forks).toBe(0);
    expect(v.activeBranchId).toBe('main');
    const r = v.rows[0]!;
    expect(r.isMain).toBe(true);
    expect(r.isFork).toBe(false);
    expect(r.nodes.map((c) => c.label)).toEqual(['N0', 'N1', 'N2']);
    const c0 = r.nodes[0]!;
    expect(c0.glyph).toBe('●');
    expect(c0.progressLabel).toBe('已落地');
    expect(c0.refCount).toBe(2);
    expect(c0.children).toBe(1);
    expect(c0.beat.endsWith('…')).toBe(true);
    expect(c0.beat.length).toBe(24);
    const c1 = r.nodes[1]!;
    expect(c1.glyph).toBe('◇');
    expect(c1.progressLabel).toBe('已忽略');
    expect(c1.plan).toEqual({ when: '雨夜', where: '渡口', hook: '谁推门' });
    expect(c1.children).toBe(1);
    expect(r.nodes[2]!.children).toBe(0);
    // 默认 currentId 空 → 取 active 枝首节点
    expect(r.nodes[0]!.isCurrent).toBe(true);
    expect(r.nodes[1]!.isCurrent).toBe(false);
  });

  it('分岔枝：独立一行、isFork 小标、行序父枝在前、当前节点在分岔枝', () => {
    const branches = [
      branch('main', { name: '主线' }),
      branch('fork1', { name: '分岔 1', parentBranchId: 'main', forkedAtNodeId: 'n1' }),
    ];
    const nodes = [
      ...MAIN_NODES,
      node('f0', 'fork1', null),
      node('f1', 'fork1', 'f0'),
    ];
    const v = buildTreeView(branches, nodes, 'f1');
    expect(v.rows.map((r) => r.branchId)).toEqual(['main', 'fork1']);
    expect(v.rows[1]!.isFork).toBe(true);
    expect(v.rows[1]!.parentBranchId).toBe('main');
    expect(v.rows[1]!.forkedAtNodeId).toBe('n1');
    expect(v.rows[1]!.nodes.map((c) => c.label)).toEqual(['N0', 'N1']);
    expect(v.forks).toBe(1);
    expect(v.activeBranchId).toBe('fork1');
    expect(v.rows[1]!.nodes[1]!.isCurrent).toBe(true);
    expect(v.rows[0]!.nodes.every((c) => !c.isCurrent)).toBe(true);
  });

  it('枝表缺枝时合成：main 名「主线」、非 main 用 id 作名、不丢节点', () => {
    const v = buildTreeView([], [node('n0', 'main', null), node('x0', 'branch-x', null)]);
    expect(v.rows.map((r) => r.branchId)).toEqual(['main', 'branch-x']);
    expect(v.rows[0]!.name).toBe('主线');
    expect(v.rows[0]!.isMain).toBe(true);
    expect(v.rows[1]!.name).toBe('branch-x');
    expect(v.totalNodes).toBe(2);
  });

  it('行序：主线在前、子枝不排在父枝前（即使输入乱序）', () => {
    const branches = [
      branch('fork2', { name: '分岔 2', parentBranchId: 'fork1' }),
      branch('fork1', { name: '分岔 1', parentBranchId: 'main' }),
      branch('main'),
    ];
    const nodes = [
      node('n0', 'main', null),
      node('a0', 'fork1', null),
      node('b0', 'fork2', null),
    ];
    const v = buildTreeView(branches, nodes);
    expect(v.rows.map((r) => r.branchId)).toEqual(['main', 'fork1', 'fork2']);
  });

  it('status / dimmed：归档、废弃的枝行降淡（status 缺省 = active，不降淡）', () => {
    const branches = [
      branch('main'),
      branch('arch', { name: '归档枝', status: 'archived' }),
      branch('disc', { name: '废弃枝', status: 'discarded' }),
      branch('plain', { name: '普通枝' }),
    ];
    const v = buildTreeView(branches, [node('n0', 'main', null)]);
    const at = (id: string) => v.rows.find((r) => r.branchId === id)!;
    expect(at('main').status).toBe('active');
    expect(at('main').dimmed).toBe(false);
    expect(at('plain').status).toBe('active');
    expect(at('plain').dimmed).toBe(false);
    expect(at('arch').status).toBe('archived');
    expect(at('arch').dimmed).toBe(true);
    expect(at('disc').status).toBe('discarded');
    expect(at('disc').dimmed).toBe(true);
  });

  it('空输入 → 空树', () => {
    const v = buildTreeView([], []);
    expect(v).toEqual({ rows: [], totalNodes: 0, landed: 0, forks: 0, activeBranchId: '' });
  });

  it('currentId 不在树里 → 回落 active 枝首节点', () => {
    const v = buildTreeView([branch('main')], MAIN_NODES, 'ghost');
    expect(v.rows[0]!.nodes[0]!.isCurrent).toBe(true);
    expect(v.activeBranchId).toBe('main');
  });
});

describe('isRootNode / nextOpenNode', () => {
  it('根 = parentId null', () => {
    expect(isRootNode({ parentId: null })).toBe(true);
    expect(isRootNode({ parentId: 'n0' })).toBe(false);
  });
  it('nextOpenNode：父前子后首个 planned/writing；全 landed → null', () => {
    expect(nextOpenNode(MAIN_NODES)?.id).toBe('n1');
    const allDone = MAIN_NODES.map((n) => ({ ...n, progress: 'landed' as const }));
    expect(nextOpenNode(allDone)).toBeNull();
    const mixed = [node('b', 'main', 'a', { progress: 'planned' }), node('a', 'main', null, { progress: 'writing' })];
    expect(nextOpenNode(mixed)?.id).toBe('a');
  });
});
