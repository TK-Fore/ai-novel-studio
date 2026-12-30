/**
 * 世界树 · 正文 ↔ 节点双向映射（§13.3，p_refs 用段落 id）纯函数测试。
 */
import { describe, expect, it } from 'vitest';
import type { TreeNode } from '@novel/contracts';
import {
  mainParaOf,
  missingRefs,
  nodesForPara,
  parasForNode,
  refsForParas,
  type ParaLike,
} from '../tree/mapping.js';

const PARAS: ParaLike[] = [
  { id: 'p1', text: '雨下了整夜。' },
  { id: 'p2', text: '他推开门。' },
  { id: 'p3', text: '钥匙在桌上。' },
];

function node(id: string, p_refs: string[]): TreeNode {
  return {
    id,
    branchId: 'main',
    parentId: null,
    tier: 'minor',
    beat: '',
    p_refs,
    progress: 'planned',
    snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
    factRefs: [],
    createdBy: 'human',
    createdAt: '2026-12-30T00:00:00.000Z',
  };
}

describe('节点 → 段落', () => {
  it('parasForNode 按 p_refs 顺序返回存在的段（p_refs[0] 为主段）', () => {
    expect(parasForNode(node('n1', ['p2', 'p1']), PARAS).map((p) => p.id)).toEqual(['p2', 'p1']);
    expect(mainParaOf(node('n1', ['p2', 'p1']), PARAS)!.id).toBe('p2');
  });

  it('refsForParas 只留实际存在的段 id（去重、保持顺序）', () => {
    expect(refsForParas(node('n1', ['p1', 'ghost', 'p1', 'p3']), PARAS)).toEqual(['p1', 'p3']);
  });

  it('missingRefs 列出断引用（正文里已不存在的段）', () => {
    expect(missingRefs(node('n1', ['p1', 'ghost', 'gone']), PARAS)).toEqual(['ghost', 'gone']);
  });

  it('没有 p_refs / 主段不存在 → null', () => {
    expect(mainParaOf(node('n1', []), PARAS)).toBeNull();
    expect(mainParaOf(node('n1', ['ghost']), PARAS)).toBeNull();
  });

  it('p_refs 里的脏值（空串 / 非字符串）跳过', () => {
    const dirty = { p_refs: ['', 'p1', null as never, 'p1'] } as unknown as TreeNode;
    expect(refsForParas(dirty, PARAS)).toEqual(['p1']);
  });
});

describe('段落 → 节点', () => {
  it('nodesForPara 返回引用该段的全部节点（原顺序）', () => {
    const nodes = [node('n1', ['p1']), node('n2', ['p2', 'p1']), node('n3', ['p3'])];
    expect(nodesForPara(nodes, 'p1').map((n) => n.id)).toEqual(['n1', 'n2']);
    expect(nodesForPara(nodes, 'p3').map((n) => n.id)).toEqual(['n3']);
    expect(nodesForPara(nodes, 'ghost')).toEqual([]);
    expect(nodesForPara(nodes, '')).toEqual([]);
  });
});
