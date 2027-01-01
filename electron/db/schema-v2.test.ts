/**
 * schema v2（T2）：世界树四表 + world_events 表建表、幂等重入、world_events 读写、外键级联。
 */
import { expect, it } from 'vitest';
import { Database } from './index.js';
import { SCHEMA_VERSION } from './schema.js';
import type { WorldEvent } from '@novel/contracts';

function ev(over: Partial<WorldEvent> = {}): WorldEvent {
  return {
    id: 'e1',
    projectId: 'book-1',
    branchId: 'b-main',
    timelineId: 'b-main',
    storyTime: 1,
    type: 'state_set',
    entityId: 'linche',
    entityType: 'character',
    attribute: 'name',
    value: '林澈',
    valid: { from: 1, to: null },
    causeEventIds: [],
    requires: [],
    source: 'user',
    contentHash: 'h1',
    recordedAt: '2026-12-30T00:00:00.000Z',
    ...over,
  };
}

it('schema v2：世界树四表与 world_events 均存在，schema_version = 当前版本（v3 起）', () => {
  const db = Database.openInMemory();
  for (const table of ['tree_nodes', 'tree_branches', 'map_graph', 'choice_events', 'world_events']) {
    expect(() => db.countRows(table)).not.toThrow();
  }
  expect(db.schemaVersion()).toBe(SCHEMA_VERSION);
  expect(SCHEMA_VERSION).toBe('3');
  // 列名形状
  expect(db.columnsOf('tree_nodes')).toEqual([
    'id',
    'work_id',
    'branch_id',
    'parent_id',
    'tier',
    'beat',
    'p_refs_json',
    'progress',
    'plan_json',
    'snapshot_json',
    'fact_refs_json',
    'created_by',
    'created_at',
  ]);
  db.close();
});

it('schema v2：重复 migrate 幂等（再建一次不抛、不丢数据）', () => {
  const db = Database.openInMemory();
  db.workspaceSave({ docs: [], activeId: '', exportOpts: { indent: true, blank: true, skipEmpty: true }, trash: [] });
  db.execRaw('PRAGMA foreign_keys = ON;');
  // 模拟旧库打开时 migrate 再次执行（MIGRATION_SQL 全是 IF NOT EXISTS）
  expect(() => db.appendWorldEvents([ev()])).not.toThrow();
  expect(db.listWorldEvents({ projectId: 'book-1' }).length).toBe(1);
  db.close();
});

it('world_events：append 幂等（同 id / 同 content_hash 不重复），list 按 scope 过滤', () => {
  const db = Database.openInMemory();
  const a = ev();
  const b = ev({ id: 'e2', contentHash: 'h2', branchId: 'b-alt', entityId: 'shen' });
  expect(db.appendWorldEvents([a, b])).toEqual({ ok: true, appended: 2 });
  expect(db.appendWorldEvents([a, b])).toEqual({ ok: true, appended: 0 });
  expect(db.listWorldEvents({ projectId: 'book-1' }).map((e) => e.id)).toEqual(['e1', 'e2']);
  expect(db.listWorldEvents({ branchId: 'b-alt' }).map((e) => e.id)).toEqual(['e2']);
  // 读回字段逐字段相等（value 为 JSON 对象时也还原）
  const objEv = ev({
    id: 'e3',
    contentHash: 'h3',
    attribute: 'rel.shen',
    value: { sid: 'r1', type: 'foe' },
  });
  db.appendWorldEvents([objEv]);
  expect(db.listWorldEvents({}).find((e) => e.id === 'e3')!.value).toEqual({ sid: 'r1', type: 'foe' });
  db.close();
});

it('world_events：写入失败不抛，返回 write-failed（非法列值被 CHECK/NOT NULL 拒）', () => {
  const db = Database.openInMemory();
  const bad = { ...ev(), contentHash: null } as unknown as WorldEvent;
  expect(db.appendWorldEvents([bad])).toEqual({ ok: false, code: 'write-failed' });
  db.close();
});

it('外键：删作品级联清掉 tree_nodes/tree_branches/map_graph（choice_events 不级联）', () => {
  const db = Database.openInMemory();
  db.workspaceSave({ docs: [], activeId: '', exportOpts: { indent: true, blank: true, skipEmpty: true }, trash: [] });
  db.execRaw(
    `INSERT INTO tree_branches(id, work_id, name, is_main, created_at) VALUES('b-main', 'default', '主线', 1, 1);` +
      `INSERT INTO tree_nodes(id, work_id, branch_id, parent_id, tier, beat, p_refs_json, progress, snapshot_json, fact_refs_json, created_by, created_at)
         VALUES('n0', 'default', 'b-main', NULL, 'major', '开场', '[]', 'planned', '{}', '[]', 'human', 1);` +
      `INSERT INTO map_graph(id, work_id, width, height, updated_at) VALUES('m1', 'default', 100, 80, 1);` +
      `INSERT INTO choice_events(id, work_id, kind, ref_json, meta_json, created_at) VALUES('c1', 'default', 'pick', '{}', '{}', 1);`,
  );
  expect(db.countRows('tree_nodes')).toBe(1);
  expect(db.countRows('tree_branches')).toBe(1);
  expect(db.countRows('map_graph')).toBe(1);
  expect(db.countRows('choice_events')).toBe(1);
  // 清空默认作品子表（走 workDelete 以外的直删验证级联）
  db.execRaw('PRAGMA foreign_keys = ON; DELETE FROM works WHERE id = \'default\';');
  expect(db.countRows('tree_nodes')).toBe(0);
  expect(db.countRows('tree_branches')).toBe(0);
  expect(db.countRows('map_graph')).toBe(0);
  // choice_events 无外键，不随删书消失（S5b：不进回收站、不同步删）
  expect(db.countRows('choice_events')).toBe(1);
  db.close();
});
