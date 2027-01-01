/**
 * 世界树 · 分岔复制计划（FR-02 / D1 / D3）纯函数测试。
 * 覆盖：祖先链 + 分岔点复制（新 id、parentId 重映射、branchId=新枝、p_refs 清空、snapshot 深拷贝独立）、
 * 只复制链上节点的章节（分岔点之后的章 / 未绑定章 / 其它枝节点不复制）、段落换新 id、
 * originChapterId 可追溯、分岔点不存在 / 父链断裂 / 成环 / 空链的容错。
 */
import { describe, expect, it } from 'vitest';
import type { TreeNode } from '@novel/contracts';
import { planForkCopy, type ForkableChapter, type ForkCopyInput } from '../tree/fork.js';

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

function chapter(id: string, nodeId: string | null, over: Partial<ForkableChapter> = {}): ForkableChapter {
  return {
    id,
    title: `章-${id}`,
    paras: [{ id: `p-${id}`, text: `正文-${id}`, ai: false }],
    nodeId,
    ...over,
  };
}

function makeIds(): ((p: 'n' | 'd' | 'p') => string) & { counts: Record<string, number> } {
  const counts: Record<string, number> = { n: 0, d: 0, p: 0 };
  const fn = ((p: 'n' | 'd' | 'p') => {
    counts[p] = (counts[p] ?? 0) + 1;
    return `${p}'${counts[p]}`;
  }) as ((p: 'n' | 'd' | 'p') => string) & { counts: Record<string, number> };
  fn.counts = counts;
  return fn;
}

const NOW = '2027-01-01T00:00:00.000Z';

function baseInput(over: Partial<ForkCopyInput> = {}): ForkCopyInput {
  return {
    sourceBranchId: 'main',
    newBranchId: 'b1',
    forkNodeId: 'n1',
    nodes: [
      node('n0', 'main', null),
      node('n1', 'main', 'n0'),
      node('n2', 'main', 'n1'),
    ],
    chapters: [chapter('d1', 'n1'), chapter('d2', 'n1'), chapter('d3', 'n2')],
    newId: makeIds(),
    now: NOW,
    ...over,
  };
}

describe('planForkCopy（FR-02）', () => {
  it('在 N1 分岔：复制 N0–N1 两节点与绑在 N1 的 2 章，N2 及其章不复制', () => {
    const plan = planForkCopy(baseInput())!;
    expect(plan).not.toBeNull();
    expect(plan.sourceNodeIds).toEqual(['n0', 'n1']);
    expect(plan.nodes.map((n) => n.id)).toEqual(["n'1", "n'2"]);
    expect(plan.nodes.every((n) => n.branchId === 'b1')).toBe(true);
    // parentId 重映射：新根为 null，第二个指向新根
    expect(plan.nodes[0]!.parentId).toBeNull();
    expect(plan.nodes[1]!.parentId).toBe("n'1");
    // 节点内容原样复制、p_refs 清空、createdAt = now
    expect(plan.nodes[1]!.beat).toBe('beat-n1');
    expect(plan.nodes[1]!.createdAt).toBe(NOW);
    expect(plan.nodes[1]!.p_refs).toEqual([]);

    expect(plan.chapters.map((c) => c.id)).toEqual(["d'1", "d'2"]);
    expect(plan.chapters.map((c) => c.nodeId)).toEqual(["n'2", "n'2"]);
    expect(plan.chapters.map((c) => c.branchId)).toEqual(['b1', 'b1']);
    expect(plan.chapters.map((c) => c.originChapterId)).toEqual(['d1', 'd2']);
    // 段落换新 id，文本保留
    expect(plan.chapters[0]!.paras).toEqual([{ id: "p'1", text: '正文-d1', ai: false }]);
    expect(plan.chapters[1]!.paras[0]!.id).toBe("p'2");
    // id 不共享
    const oldIds = new Set(['n0', 'n1', 'd1', 'd2', 'p-d1', 'p-d2']);
    for (const n of plan.nodes) expect(oldIds.has(n.id)).toBe(false);
    for (const c of plan.chapters) {
      expect(oldIds.has(c.id)).toBe(false);
      for (const p of c.paras) expect(oldIds.has(p.id)).toBe(false);
    }
  });

  it('snapshot / plan / factRefs 是深拷贝：改副本不影响原节点', () => {
    const delta = {
      entityDiffs: [{ entityId: 'linche', entityType: 'character' as const, attribute: 'state', value: '伤' }],
    };
    const nodes = [
      node('n0', 'main', null, { snapshot: { baseSnapshotId: null, delta }, factRefs: ['f1'], plan: { hook: '钩子' } }),
    ];
    const plan = planForkCopy(baseInput({ forkNodeId: 'n0', nodes, chapters: [] }))!;
    const copied = plan.nodes[0]!;
    expect(copied.snapshot).toEqual(nodes[0]!.snapshot);
    expect(copied.snapshot).not.toBe(nodes[0]!.snapshot);
    (copied.snapshot.delta.entityDiffs[0] as { value: string }).value = '改了';
    (copied.factRefs as string[]).push('f2');
    (copied.plan as { hook?: string }).hook = '改';
    expect((nodes[0]!.snapshot.delta.entityDiffs[0] as { value: string }).value).toBe('伤');
    expect(nodes[0]!.factRefs).toEqual(['f1']);
    expect(nodes[0]!.plan!.hook).toBe('钩子');
  });

  it('在 N0 分岔：只复制 N0 一个节点；只复制绑在 N0 的章', () => {
    const input = baseInput({
      forkNodeId: 'n0',
      chapters: [chapter('d0', 'n0'), chapter('d1', 'n1'), chapter('dx', null)],
    });
    const plan = planForkCopy(input)!;
    expect(plan.sourceNodeIds).toEqual(['n0']);
    expect(plan.nodes).toHaveLength(1);
    expect(plan.nodes[0]!.parentId).toBeNull();
    expect(plan.chapters.map((c) => c.originChapterId)).toEqual(['d0']);
    expect(plan.chapters[0]!.nodeId).toBe("n'1");
  });

  it('只取 sourceBranchId 的节点：别的枝同名节点 / 跨枝父链不参与', () => {
    const nodes = [
      node('n0', 'main', null),
      node('n1', 'main', 'n0'),
      // 其它枝节点与 main 节点 id 不冲突，即使 parentId 指向 main 也不进入链
      node('x0', 'other', 'n1'),
    ];
    const plan = planForkCopy(baseInput({ forkNodeId: 'x0', nodes }))!;
    expect(plan).toBeNull();
    // 在 main 的 n1 分岔：other 枝节点不被复制
    const plan2 = planForkCopy(baseInput({ forkNodeId: 'n1', nodes }))!;
    expect(plan2.nodes).toHaveLength(2);
  });

  it('容错：分岔点不存在 → null；父节点缺失 → 从断点起作为新根；成环 → 截断', () => {
    expect(planForkCopy(baseInput({ forkNodeId: 'nope' }))).toBeNull();

    // n1 的父 n0 不在节点表 / 不在同一枝 → 链只有 n1
    const orphan = planForkCopy(
      baseInput({ nodes: [node('n1', 'main', 'n0', { p_refs: ['p-x'] })], chapters: [] }),
    )!;
    expect(orphan.sourceNodeIds).toEqual(['n1']);
    expect(orphan.nodes[0]!.parentId).toBeNull();

    // 成环：a.parent=b, b.parent=a，从 a 分岔 → 链 [b, a]
    const cyc = planForkCopy(
      baseInput({
        forkNodeId: 'a',
        nodes: [node('a', 'main', 'b'), node('b', 'main', 'a')],
        chapters: [],
      }),
    )!;
    expect(cyc.sourceNodeIds).toEqual(['b', 'a']);
    expect(cyc.nodes.map((n) => n.parentId)).toEqual([null, "n'1"]);
  });

  it('没有 chapters / chapters 为空数组 → 只复制节点', () => {
    const plan = planForkCopy(baseInput({ chapters: undefined }))!;
    expect(plan.chapters).toEqual([]);
    const plan2 = planForkCopy(baseInput({ chapters: [] }))!;
    expect(plan2.nodes).toHaveLength(2);
  });
});
