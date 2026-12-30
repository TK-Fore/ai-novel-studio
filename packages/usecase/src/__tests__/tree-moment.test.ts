/**
 * 世界树 · 时刻面板投影（T3 §12.4）纯函数测试。
 * 覆盖：节点不存在 → null；世界变化来自自身 delta；人物/物品来自 snapshotAt（链式累加）；
 * 正文段 p_refs 映射（主段 / 缺失 / 空白）；节点卡编号与进度标记。
 */
import { describe, expect, it } from 'vitest';
import type { NodeEntityDiff, TreeNode } from '@novel/contracts';
import { buildMomentView } from '../tree/moment.js';
import type { ParaLike } from '../tree/progress.js';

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

function diff(over: Partial<NodeEntityDiff> = {}): NodeEntityDiff {
  return { entityId: 'linche', entityType: 'character', attribute: 'name', value: '林澈', ...over };
}

const PARAS: ParaLike[] = [
  { id: 'p1', text: '雨下了整夜，他推开门。' },
  { id: 'p2', text: '   ' },
  { id: 'p3', text: '屋里没有人。' },
];

describe('buildMomentView', () => {
  it('节点不存在 → null', () => {
    expect(buildMomentView(node({ id: 'n0' }), [], PARAS)).not.toBeNull();
    expect(buildMomentView({ ...node({ id: 'n0' }), id: '' } as TreeNode, [], PARAS)).toBeNull();
  });

  it('世界变化 = 自身 delta；人物/物品 = snapshotAt 累加（COW 覆盖）', () => {
    const n0 = node({
      id: 'n0',
      p_refs: ['p1', 'p2'],
      snapshot: {
        baseSnapshotId: null,
        delta: {
          entityDiffs: [
            diff({ attribute: 'name', value: '林澈' }),
            diff({ attribute: 'location', value: { id: 'hall', label: '前厅' } }),
            diff({ entityId: 'key', entityType: 'item', attribute: 'name', value: '铜钥匙' }),
            diff({ entityId: 'key', entityType: 'item', attribute: 'holder', value: '林澈' }),
          ],
        },
      },
    });
    const n1 = node({
      id: 'n1',
      parentId: 'n0',
      progress: 'landed',
      snapshot: {
        baseSnapshotId: null,
        delta: { entityDiffs: [diff({ attribute: 'name', value: '林澈·改' }), diff({ entityId: 'key', entityType: 'item', attribute: 'holder', value: '苏九' })] },
      },
    });
    const all = [n0, n1];
    const m0 = buildMomentView(n0, all, PARAS)!;
    expect(m0.label).toBe('N0');
    expect(m0.storyTime).toBe(0);
    expect(m0.changes).toHaveLength(4);
    expect(m0.changes.map((c) => c.summary)).toContain('linche · name → 林澈');
    expect(m0.changes.map((c) => c.summary)).toContain('key · holder → 林澈');
    expect(m0.people).toEqual([{ id: 'linche', name: '林澈', where: '前厅', role: '' }]);
    expect(m0.items).toEqual([{ id: 'key', name: '铜钥匙', note: '林澈' }]);

    const m1 = buildMomentView(n1, all, PARAS)!;
    expect(m1.label).toBe('N1');
    expect(m1.storyTime).toBe(1);
    expect(m1.progress).toBe('landed');
    expect(m1.glyph).toBe('●');
    // n1 只列自己的 delta（不是整条链）
    expect(m1.changes.map((c) => c.summary)).toEqual([
      'linche · name → 林澈·改',
      'key · holder → 苏九',
    ]);
    // 人物/物品是此刻快照：子覆盖父
    expect(m1.people[0]!.name).toBe('林澈·改');
    expect(m1.items[0]!.note).toBe('苏九');
  });

  it('p_refs：主段标 main、缺失段标 missing、空白段标 missing', () => {
    const n0 = node({ id: 'n0', p_refs: ['p1', 'p2', 'ghost'], progress: 'writing' });
    const m = buildMomentView(n0, [n0], PARAS)!;
    expect(m.paras.map((p) => [p.id, p.main, p.missing])).toEqual([
      ['p1', true, false],
      ['p2', false, true],
      ['ghost', false, true],
    ]);
    expect(m.paras[0]!.excerpt).toContain('雨下了整夜');
    expect(m.paras[2]!.excerpt).toContain('还没写');
  });

  it('断链节点：变化仍列自身 delta，人物/物品为空', () => {
    const n1 = node({ id: 'n1', parentId: 'gone', snapshot: { baseSnapshotId: null, delta: { entityDiffs: [diff()] } } });
    const m = buildMomentView(n1, [n1], [])!;
    expect(m.changes).toHaveLength(1);
    expect(m.people).toEqual([]);
    expect(m.items).toEqual([]);
  });
});
