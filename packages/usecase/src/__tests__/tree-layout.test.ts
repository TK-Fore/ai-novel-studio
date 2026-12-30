/**
 * 世界树 · 坐标布局（T3）纯函数测试。
 * 覆盖：空树、单行（根 → 子 → 孙 x 递增、同 y）、多枝多行（y 递增不重叠）、node 宽高显式、
 * parentId 仅保留同行内的边、rowCenters 与画布尺寸。
 */
import { describe, expect, it } from 'vitest';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { buildTreeView } from '../tree/view.js';
import {
  TREE_NODE_H,
  TREE_NODE_W,
  TREE_PAD_X,
  TREE_ROW_GAP,
  buildTreeEdges,
  layoutTree,
} from '../tree/layout.js';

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
    name: id === 'main' ? '主线' : id,
    isMain: id === 'main',
    createdAt: '2026-12-30T00:00:00.000Z',
    ...over,
  };
}

describe('layoutTree · 空树与单行', () => {
  it('空树 → 空布局', () => {
    expect(layoutTree(buildTreeView([], []))).toEqual({ nodes: [], width: 0, height: 0, rowCenters: [] });
  });

  it('根 → 子 → 孙：x 严格递增（列 0/1/2）、同 y、显式宽高、parentId 保留', () => {
    const nodes = [
      node('n0', 'main', null),
      node('n1', 'main', 'n0'),
      node('n2', 'main', 'n1'),
    ];
    const layout = layoutTree(buildTreeView([branch('main')], nodes));
    expect(layout.nodes).toHaveLength(3);
    const byId = new Map(layout.nodes.map((p) => [p.id, p]));
    const a = byId.get('n0')!;
    const b = byId.get('n1')!;
    const c = byId.get('n2')!;
    expect(a.x).toBeLessThan(b.x);
    expect(b.x).toBeLessThan(c.x);
    expect(a.y).toBe(b.y);
    expect(b.y).toBe(c.y);
    expect([a.col, b.col, c.col]).toEqual([0, 1, 2]);
    expect([a.row, b.row, c.row]).toEqual([0, 0, 0]);
    for (const p of layout.nodes) {
      expect(p.w).toBe(TREE_NODE_W);
      expect(p.h).toBe(TREE_NODE_H);
      expect(p.label).toMatch(/^N\d+$/);
    }
    expect(a.parentId).toBe('');
    expect(b.parentId).toBe('n0');
    expect(c.parentId).toBe('n1');
    expect(a.x).toBeGreaterThanOrEqual(TREE_PAD_X - 1);
    expect(layout.width).toBeGreaterThanOrEqual(TREE_PAD_X * 2 + TREE_NODE_W);
    expect(layout.height).toBeGreaterThanOrEqual(TREE_NODE_H);
    expect(layout.rowCenters).toHaveLength(1);
    expect(layout.rowCenters[0]!.branchId).toBe('main');
    expect(layout.rowCenters[0]!.x0).toBeLessThan(layout.rowCenters[0]!.x1);
  });

  it('分叉：同父两子（不同行）各自独立布局；不同枝 y 递增不重叠', () => {
    const branches = [
      branch('main'),
      branch('fork1', { name: '分岔 1', parentBranchId: 'main', forkedAtNodeId: 'n1' }),
    ];
    const nodes = [
      node('n0', 'main', null),
      node('n1', 'main', 'n0'),
      // fork1 从 n1 分岔：枝内根是 f0（枝内父为空），再 f1
      node('f0', 'fork1', null),
      node('f1', 'fork1', 'f0'),
    ];
    const layout = layoutTree(buildTreeView(branches, nodes));
    expect(layout.nodes).toHaveLength(4);
    expect(layout.rowCenters.map((r) => r.branchId)).toEqual(['main', 'fork1']);
    const mainMaxY = Math.max(...layout.nodes.filter((p) => p.branchId === 'main').map((p) => p.y + p.h));
    const forkMinY = Math.min(...layout.nodes.filter((p) => p.branchId === 'fork1').map((p) => p.y));
    expect(forkMinY).toBeGreaterThanOrEqual(mainMaxY + TREE_ROW_GAP - 1);
    expect(layout.rowCenters[1]!.y).toBeGreaterThan(layout.rowCenters[0]!.y);
    // 跨行的 parentId 不当作本行边（f0 是本行根）
    expect(layout.nodes.find((p) => p.id === 'f0')!.parentId).toBe('');
    expect(layout.nodes.find((p) => p.id === 'f1')!.parentId).toBe('f0');
  });

  it('buildTreeEdges：枝内按 parentId 连；分岔枝头从母枝分岔点连虚线边', () => {
    const branches = [
      branch('main'),
      branch('fork1', { name: '分岔 1', parentBranchId: 'main', forkedAtNodeId: 'n1' }),
    ];
    const nodes = [
      node('n0', 'main', null),
      node('n1', 'main', 'n0'),
      node('f0', 'fork1', null),
      node('f1', 'fork1', 'f0'),
    ];
    const view = buildTreeView(branches, nodes);
    const layout = layoutTree(view);
    const edges = buildTreeEdges(view, layout);
    expect(edges.filter((e) => !e.fork).map((e) => `${e.source}>${e.target}`).sort()).toEqual(['f0>f1', 'n0>n1']);
    expect(edges.filter((e) => e.fork).map((e) => `${e.source}>${e.target}`)).toEqual(['n1>f0']);
    // 空树 → 无连线
    expect(buildTreeEdges(buildTreeView([], []), layoutTree(buildTreeView([], [])))).toEqual([]);
  });

  it('同一行多子（同 rank）：同列但上下错开不重叠', () => {
    const nodes = [
      node('n0', 'main', null),
      node('a', 'main', 'n0'),
      node('b', 'main', 'n0'),
    ];
    const layout = layoutTree(buildTreeView([branch('main')], nodes));
    const a = layout.nodes.find((p) => p.id === 'a')!;
    const b = layout.nodes.find((p) => p.id === 'b')!;
    expect(a.x).toBe(b.x);
    expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(TREE_NODE_H);
    expect(a.col).toBe(b.col);
    // 行中心使用实际行中点
    const rc = layout.rowCenters[0]!;
    expect(rc.y).toBeGreaterThan(Math.min(a.y, b.y));
    expect(rc.y).toBeLessThan(Math.max(a.y, b.y) + TREE_NODE_H);
  });
});