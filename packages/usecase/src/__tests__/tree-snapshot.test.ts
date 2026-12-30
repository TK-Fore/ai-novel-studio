/**
 * 世界树 · 节点快照物化（snapshotAt）纯函数测试（零 IO）。
 * 覆盖：链式累加、子覆盖父（COW）、valid 半开区间截断、六桶分类、断链/不存在 → null、脏 diff 跳过、分叉互不干扰。
 */
import { describe, expect, it } from 'vitest';
import type { NodeEntityDiff, TreeNode } from '@novel/contracts';
import { ancestorChain, snapshotAt } from '../tree/snapshot.js';

function node(over: Partial<TreeNode> & { id: string }): TreeNode {
  return {
    branchId: 'main',
    parentId: null,
    tier: 'minor',
    beat: '',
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

describe('ancestorChain', () => {
  it('沿 parentId 回溯到根并反转成 [根, …, node]', () => {
    const nodes = [node({ id: 'n0' }), node({ id: 'n1', parentId: 'n0' }), node({ id: 'n2', parentId: 'n1' })];
    expect(ancestorChain(nodes, 'n2')!.map((n) => n.id)).toEqual(['n0', 'n1', 'n2']);
  });
  it('不存在 → null；断链 → null；环 → null', () => {
    expect(ancestorChain([node({ id: 'n0' })], 'nope')).toBeNull();
    expect(ancestorChain([node({ id: 'n1', parentId: 'missing' })], 'n1')).toBeNull();
    const cyc = [node({ id: 'a', parentId: 'b' }), node({ id: 'b', parentId: 'a' })];
    expect(ancestorChain(cyc, 'a')).toBeNull();
  });
});

describe('snapshotAt · 链式累加与 COW', () => {
  const n0 = node({ id: 'n0', snapshot: { baseSnapshotId: null, delta: { entityDiffs: [diff()] } } });
  const n1 = node({
    id: 'n1',
    parentId: 'n0',
    snapshot: { baseSnapshotId: null, delta: { entityDiffs: [diff({ attribute: 'alive', value: true })] } },
  });
  const n2 = node({
    id: 'n2',
    parentId: 'n1',
    snapshot: { baseSnapshotId: null, delta: { entityDiffs: [diff({ value: '林澈·改' }), diff({ entityId: 'key', entityType: 'item', attribute: 'name', value: '铜钥匙' })] } },
  });
  const nodes = [n0, n1, n2];

  it('根节点：只有自己的 diff，at=0，六桶分好', () => {
    const s = snapshotAt(nodes, 'n0')!;
    expect(s.at).toBe(0);
    expect(s.characters.map((c) => c.attribute)).toEqual(['name']);
    expect(s.characters[0]!.value).toBe('林澈');
    expect(s.items).toEqual([]);
  });

  it('子节点继承父节点全部 diff（COW 同属性覆盖）', () => {
    const s = snapshotAt(nodes, 'n2')!;
    expect(s.at).toBe(2);
    const byAttr = Object.fromEntries(s.characters.map((c) => [c.attribute, c.value]));
    expect(byAttr).toEqual({ name: '林澈·改', alive: true });
    expect(s.items.map((i) => i.value)).toEqual(['铜钥匙']);
    // 每条状态带来源节点 id 与哈希
    expect(s.characters.every((c) => typeof c.contentHash === 'string' && c.contentHash.length > 0)).toBe(true);
    expect(s.characters.find((c) => c.attribute === 'name')!.sourceEventId).toBe('n2');
  });

  it('节点不存在 / 链断裂 → null（不抛）', () => {
    expect(snapshotAt(nodes, 'nope')).toBeNull();
    expect(snapshotAt([node({ id: 'x', parentId: 'gone' })], 'x')).toBeNull();
  });
});

describe('snapshotAt · valid 区间与容错', () => {
  it('valid.to 截断的 diff 在更深的节点上不再出现（半开区间）', () => {
    const n0 = node({
      id: 'n0',
      snapshot: { baseSnapshotId: null, delta: { entityDiffs: [diff({ attribute: 'mood', value: '紧', valid: { from: 0, to: 1 } })] } },
    });
    const n1 = node({ id: 'n1', parentId: 'n0' });
    const n2 = node({ id: 'n2', parentId: 'n1' });
    expect(snapshotAt([n0, n1, n2], 'n0')!.characters.map((c) => c.attribute)).toEqual(['mood']);
    expect(snapshotAt([n0, n1, n2], 'n1')!.characters).toEqual([]);
    expect(snapshotAt([n0, n1, n2], 'n2')!.characters).toEqual([]);
  });

  it('未写 valid → from=所在节点深度，to=null', () => {
    const n0 = node({ id: 'n0' });
    const n1 = node({ id: 'n1', parentId: 'n0', snapshot: { baseSnapshotId: null, delta: { entityDiffs: [diff()] } } });
    const s = snapshotAt([n0, n1], 'n1')!;
    expect(s.characters[0]!.valid).toEqual({ from: 1, to: null });
    expect(s.characters[0]!.storyTime).toBe(1);
  });

  it('脏 diff（entityType 非法 / entityId 空）逐条跳过', () => {
    const n0 = node({
      id: 'n0',
      snapshot: {
        baseSnapshotId: null,
        delta: {
          entityDiffs: [
            { entityId: '', entityType: 'character', attribute: 'name', value: 'x' } as NodeEntityDiff,
            { entityId: 'a', entityType: 'bogus' as never, attribute: 'name', value: 'x' },
            diff({ entityId: 'ok' }),
          ],
        },
      },
    });
    const s = snapshotAt([n0], 'n0')!;
    expect(s.characters.map((c) => c.entityId)).toEqual(['ok']);
  });

  it('分叉：两条枝共享父节点，各自 diff 互不干扰', () => {
    const n0 = node({ id: 'n0', snapshot: { baseSnapshotId: null, delta: { entityDiffs: [diff()] } } });
    const a = node({ id: 'a', parentId: 'n0', branchId: 'main', snapshot: { baseSnapshotId: null, delta: { entityDiffs: [diff({ attribute: 'alive', value: true })] } } });
    const b = node({ id: 'b', parentId: 'n0', branchId: 'fork1', snapshot: { baseSnapshotId: null, delta: { entityDiffs: [diff({ attribute: 'alive', value: false })] } } });
    const all = [n0, a, b];
    expect(snapshotAt(all, 'a')!.characters.find((c) => c.attribute === 'alive')!.value).toBe(true);
    expect(snapshotAt(all, 'b')!.characters.find((c) => c.attribute === 'alive')!.value).toBe(false);
    expect(snapshotAt(all, 'b')!.branchId).toBe('fork1');
  });

  it('六桶按 entityType 分类（plot → activePlots / location → locations）', () => {
    const n0 = node({
      id: 'n0',
      snapshot: {
        baseSnapshotId: null,
        delta: {
          entityDiffs: [
            diff({ entityId: 'p', entityType: 'plot', attribute: 'hook', value: '钥匙' }),
            diff({ entityId: 'h', entityType: 'location', attribute: 'name', value: '前厅' }),
          ],
        },
      },
    });
    const s = snapshotAt([n0], 'n0')!;
    expect(s.activePlots.map((x) => x.entityId)).toEqual(['p']);
    expect(s.locations.map((x) => x.entityId)).toEqual(['h']);
    expect(s.factions).toEqual([]);
    expect(s.rules).toEqual([]);
  });
});
