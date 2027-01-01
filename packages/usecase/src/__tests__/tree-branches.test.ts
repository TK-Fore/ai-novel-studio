/**
 * 世界树 · 分枝管理列表投影（S6）纯函数测试。
 * 覆盖：buildBranchListView · 行序（active 主线优先 → archived → discarded）、空枝、空名占位「未命名分枝」、
 * isFork 自动名、forkLabel 分岔点编号、isCurrent 回落（缺省 → 主线 → 首条）、计数与 currentName、
 * 脏数据容错（空表 / 重复 id / 脏节点跳过）。
 */
import { describe, expect, it } from 'vitest';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { buildBranchListView } from '../tree/branches.js';

function branch(over: Partial<TreeBranch> = {}): TreeBranch {
  return { id: 'main', workId: 'book1', name: '主线', isMain: true, createdAt: '2026-12-30T00:00:00.000Z', ...over };
}

function node(id: string, branchId: string, parentId: string | null = null, over: Partial<TreeNode> = {}): TreeNode {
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

describe('buildBranchListView（S6 分枝管理列表）', () => {
  it('空表 / 空节点 → 全 0 与空串', () => {
    expect(buildBranchListView([], [])).toEqual({
      rows: [],
      activeCount: 0,
      archivedCount: 0,
      discardedCount: 0,
      currentName: '',
    });
  });

  it('行字段：显示名（空 → 未命名分枝）、备注、节点数、首末编号、分岔点编号、isFork、isCurrent、updatedAt 回落', () => {
    const branches = [
      branch(),
      branch({
        id: 'fork1',
        name: '分岔 1',
        isMain: false,
        parentBranchId: 'main',
        forkedAtNodeId: 'n1',
        note: '试过一次',
        updatedAt: '2026-12-31T10:00:00.000Z',
      }),
      branch({ id: 'blank', name: '   ', isMain: false }),
    ];
    const nodes = [
      node('n0', 'main'),
      node('n1', 'main', 'n0', { progress: 'landed', beat: '他推开门' }),
      node('n2', 'main', 'n1', { progress: 'writing' }),
      node('f0', 'fork1', null, { beat: '另一条路', progress: 'skipped' }),
    ];
    const view = buildBranchListView(branches, nodes, 'fork1');
    expect(view.rows.map((r) => r.branchId)).toEqual(['main', 'fork1', 'blank']);
    expect(view.activeCount).toBe(3);
    expect(view.archivedCount).toBe(0);
    expect(view.discardedCount).toBe(0);
    expect(view.currentName).toBe('分岔 1');

    const main = view.rows[0]!;
    expect(main.isMain).toBe(true);
    expect(main.isCurrent).toBe(false);
    expect(main.displayName).toBe('主线');
    expect(main.nodeCount).toBe(3);
    expect(main.isEmpty).toBe(false);
    expect(main.firstLabel).toBe('N0');
    expect(main.lastLabel).toBe('N2');
    expect(main.isFork).toBe(false);
    expect(main.forkLabel).toBe('');
    expect(main.updatedAt).toBe(main.createdAt);
    expect(main.nodes.map((c) => c.label)).toEqual(['N0', 'N1', 'N2']);
    expect(main.nodes[1]!.glyph).toBe('●');
    expect(main.nodes[1]!.progressLabel).toBe('已落地');
    expect(main.nodes[2]!.glyph).toBe('◐');

    const fork = view.rows[1]!;
    expect(fork.isFork).toBe(true);
    expect(fork.isCurrent).toBe(true);
    expect(fork.note).toBe('试过一次');
    expect(fork.parentBranchId).toBe('main');
    expect(fork.forkLabel).toBe('N1');
    expect(fork.firstLabel).toBe('N0');
    expect(fork.lastLabel).toBe('N0');
    expect(fork.updatedAt).toBe('2026-12-31T10:00:00.000Z');
    expect(fork.nodes[0]!.progressLabel).toBe('已忽略');

    const blank = view.rows[2]!;
    expect(blank.displayName).toBe('未命名分枝');
    expect(blank.name).toBe('   ');
    expect(blank.isEmpty).toBe(true);
    expect(blank.nodeCount).toBe(0);
    expect(blank.nodes).toEqual([]);
    expect(blank.firstLabel).toBe('');
  });

  it('状态行序：active（主线优先，其余按枝表原序）→ archived → discarded；计数正确', () => {
    const branches = [
      branch({ id: 'arch', name: '归档枝', isMain: false, status: 'archived' }),
      branch({ id: 'f2', name: '分岔 2', isMain: false }),
      branch(),
      branch({ id: 'disc', name: '废弃枝', isMain: false, status: 'discarded' }),
      branch({ id: 'f1', name: '分岔 1', isMain: false }),
    ];
    const view = buildBranchListView(branches, []);
    expect(view.rows.map((r) => r.branchId)).toEqual(['main', 'f2', 'f1', 'arch', 'disc']);
    expect(view.activeCount).toBe(3);
    expect(view.archivedCount).toBe(1);
    expect(view.discardedCount).toBe(1);
    expect(view.rows.find((r) => r.branchId === 'arch')!.status).toBe('archived');
    expect(view.rows.find((r) => r.branchId === 'disc')!.status).toBe('discarded');
    // 缺省 status 视为 active
    expect(view.rows.find((r) => r.branchId === 'main')!.status).toBe('active');
  });

  it('isCurrent 回落：activeBranchId 缺省/不存在 → 主线 → 首条', () => {
    const branches = [branch({ id: 'f1', name: '分岔 1', isMain: false }), branch()];
    expect(buildBranchListView(branches, []).currentName).toBe('主线');
    expect(buildBranchListView(branches, []).rows.find((r) => r.isCurrent)!.branchId).toBe('main');
    expect(buildBranchListView(branches, [], 'f1').rows.find((r) => r.isCurrent)!.branchId).toBe('f1');
    // 指向不存在的枝 → 回落主线
    expect(buildBranchListView(branches, [], 'gone').rows.find((r) => r.isCurrent)!.branchId).toBe('main');
    // 无主线 → 首条
    const noMain = [branch({ id: 'a', name: '甲', isMain: false }), branch({ id: 'b', name: '乙', isMain: false })];
    expect(buildBranchListView(noMain, []).rows.find((r) => r.isCurrent)!.branchId).toBe('a');
  });

  it('分岔点编号：在节点链里查不到 → 空串；自动名「分岔 N」才 isFork（手改名不是）', () => {
    const branches = [
      branch(),
      branch({ id: 'b1', name: '分岔 3', isMain: false, forkedAtNodeId: 'missing' }),
      branch({ id: 'b2', name: '雨夜另一条路', isMain: false, forkedAtNodeId: 'n1' }),
    ];
    const view = buildBranchListView(branches, [node('n0', 'main'), node('n1', 'main', 'n0')]);
    const b1 = view.rows.find((r) => r.branchId === 'b1')!;
    const b2 = view.rows.find((r) => r.branchId === 'b2')!;
    expect(b1.isFork).toBe(true);
    expect(b1.forkLabel).toBe('');
    expect(b2.isFork).toBe(false);
    expect(b2.forkLabel).toBe('N1');
  });

  it('updatedLabel：刚刚 / N 分钟前 / N 小时前 / 昨天 / N 天前 / 日期 / 无法解析空串', () => {
    const base = '2026-12-31T12:00:00.000Z';
    const now = Date.parse(base);
    const mk = (id: string, updatedAt: string) => branch({ id, name: id, isMain: false, updatedAt });
    const branches = [
      branch({ id: 'main', updatedAt: base }),
      mk('s', '2026-12-31T11:59:40.000Z'), // 20s 前 → 刚刚
      mk('m', '2026-12-31T11:25:00.000Z'), // 35 分钟前
      mk('h', '2026-12-31T09:00:00.000Z'), // 3 小时前
      mk('y', '2026-12-30T10:00:00.000Z'), // 26 小时前 → 昨天
      mk('d', '2026-12-27T12:00:00.000Z'), // 4 天前
      mk('o', '2026-10-01T00:00:00.000Z'), // 超 30 天 → 日期
      mk('bad', 'not-a-date'),
      branch({ id: 'none', name: '空时间', isMain: false, updatedAt: undefined, createdAt: '' }),
    ];
    const view = buildBranchListView(branches, [], '', now);
    const at = (id: string) => view.rows.find((r) => r.branchId === id)!.updatedLabel;
    expect(at('main')).toBe('刚刚');
    expect(at('s')).toBe('刚刚');
    expect(at('m')).toBe('35 分钟前');
    expect(at('h')).toBe('3 小时前');
    expect(at('y')).toBe('昨天');
    expect(at('d')).toBe('4 天前');
    expect(at('o')).toBe('2026-10-01');
    expect(at('bad')).toBe('');
    expect(at('none')).toBe('');
  });

  it('newWorld：枝内任一节点 snapshot.delta.settingDiff 非空才为 true', () => {
    const branches = [
      branch({ id: 'main', isMain: true, name: '主线' }),
      branch({ id: 'w', name: '带设定差异', isMain: false }),
      branch({ id: 'e', name: '空 settingDiff', isMain: false }),
    ];
    const nodes = [
      node('m0', 'main'),
      node('w0', 'w', null, {
        snapshot: { baseSnapshotId: null, delta: { entityDiffs: [], settingDiff: { magic: '有魔法' } } } as never,
      }),
      node('e0', 'e', null, {
        snapshot: { baseSnapshotId: null, delta: { entityDiffs: [], settingDiff: {} } } as never,
      }),
    ];
    const view = buildBranchListView(branches, nodes);
    expect(view.rows.find((r) => r.branchId === 'main')!.newWorld).toBe(false);
    expect(view.rows.find((r) => r.branchId === 'w')!.newWorld).toBe(true);
    expect(view.rows.find((r) => r.branchId === 'e')!.newWorld).toBe(false);
  });

  it('容错：重复 id 只取首个；脏节点（非对象 / 缺 id）跳过', () => {
    const branches = [branch(), branch({ id: 'main', name: '重复主线', isMain: false })];
    const nodes = [node('n0', 'main'), null as never, { id: '' } as never];
    const view = buildBranchListView(branches, nodes);
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0]!.name).toBe('主线');
    expect(view.rows[0]!.nodeCount).toBe(1);
  });
});
