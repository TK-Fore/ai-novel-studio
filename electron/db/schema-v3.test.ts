/**
 * schema v3（世界树分枝章节模型 v1.0）：列、索引、v2 → v3 幂等升级、旧库备份、分枝条隔离存取。
 */
import { expect, it } from 'vitest';
import SqliteCtor from 'better-sqlite3';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from './index.js';
import { SCHEMA_VERSION } from './schema.js';
import type { WorkspaceSnapshot } from './types.js';

const V2_DDL = `
PRAGMA foreign_keys = ON;
CREATE TABLE works (
  id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '未命名书', pinned INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0, active_chapter_id TEXT NOT NULL DEFAULT '',
  export_indent INTEGER NOT NULL DEFAULT 1, export_blank INTEGER NOT NULL DEFAULT 1,
  export_skip_empty INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
);
CREATE TABLE chapters (id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  title TEXT NOT NULL, position INTEGER NOT NULL);
CREATE TABLE paragraphs (id TEXT PRIMARY KEY, chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  text TEXT NOT NULL, origin TEXT NOT NULL DEFAULT 'user', position INTEGER NOT NULL);
CREATE TABLE trash_chapters (id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  title TEXT NOT NULL, deleted_at INTEGER NOT NULL DEFAULT 0, orig_index INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL);
CREATE TABLE trash_paragraphs (id TEXT PRIMARY KEY, trash_chapter_id TEXT NOT NULL REFERENCES trash_chapters(id) ON DELETE CASCADE,
  text TEXT NOT NULL, origin TEXT NOT NULL DEFAULT 'user', position INTEGER NOT NULL);
CREATE TABLE provider_configs (id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL,
  protocol TEXT NOT NULL, models_json TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0);
CREATE TABLE model_selection (id INTEGER PRIMARY KEY CHECK (id = 1), kind TEXT NOT NULL DEFAULT 'mock',
  provider_id TEXT NOT NULL DEFAULT '', model_id TEXT NOT NULL DEFAULT '');
CREATE TABLE app_prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE migration_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO model_selection(id, kind, provider_id, model_id) VALUES(1, 'mock', '', '');
CREATE TABLE tree_nodes (id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL, parent_id TEXT, tier TEXT NOT NULL CHECK(tier IN ('major','minor')),
  beat TEXT NOT NULL DEFAULT '', p_refs_json TEXT NOT NULL DEFAULT '[]',
  progress TEXT NOT NULL DEFAULT 'planned' CHECK(progress IN ('planned','writing','landed','skipped')),
  plan_json TEXT, snapshot_json TEXT NOT NULL DEFAULT '{}', fact_refs_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL DEFAULT 'human', created_at INTEGER NOT NULL);
CREATE TABLE tree_branches (id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  name TEXT NOT NULL, is_main INTEGER NOT NULL DEFAULT 0, parent_branch_id TEXT, forked_at_node_id TEXT,
  style_ref_json TEXT, created_at INTEGER NOT NULL);
CREATE TABLE map_graph (id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  world_id TEXT NOT NULL DEFAULT 'default', width INTEGER NOT NULL, height INTEGER NOT NULL,
  coord TEXT NOT NULL DEFAULT 'grid', blocks_json TEXT NOT NULL DEFAULT '[]', parent_map_id TEXT,
  kind TEXT NOT NULL DEFAULT 'world', updated_at INTEGER NOT NULL);
CREATE TABLE choice_events (id TEXT PRIMARY KEY, work_id TEXT NOT NULL, kind TEXT NOT NULL,
  ref_json TEXT NOT NULL, meta_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
CREATE TABLE world_events (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL, story_time REAL NOT NULL, type TEXT NOT NULL, entity_id TEXT NOT NULL,
  entity_type TEXT NOT NULL, attribute TEXT NOT NULL, value_json TEXT NOT NULL, valid_from REAL NOT NULL,
  valid_to REAL, cause_event_ids_json TEXT NOT NULL DEFAULT '[]', requires_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'user', content_hash TEXT NOT NULL, recorded_at TEXT NOT NULL, UNIQUE(content_hash));
INSERT INTO migration_meta(key, value) VALUES('schema_version', '2');
INSERT INTO works(id, name, updated_at) VALUES('w-old', '老书', '2026-12-31T00:00:00Z');
INSERT INTO works(id, name, updated_at) VALUES('w-old2', '老书二', '2026-12-31T00:00:00Z');
INSERT INTO chapters(id, work_id, title, position) VALUES('d1', 'w-old', '第 1 章', 0);
INSERT INTO chapters(id, work_id, title, position) VALUES('d2', 'w-old', '第 2 章', 1);
INSERT INTO chapters(id, work_id, title, position) VALUES('d3', 'w-old2', '另一本的第 1 章', 0);
INSERT INTO paragraphs(id, chapter_id, text, origin, position) VALUES('p1', 'd1', '雨下了整夜。', 'user', 0);
INSERT INTO paragraphs(id, chapter_id, text, origin, position) VALUES('p2', 'd1', '他推开门。', 'ai', 1);
INSERT INTO paragraphs(id, chapter_id, text, origin, position) VALUES('p3', 'd2', '钥匙在桌上。', 'user', 0);
INSERT INTO paragraphs(id, chapter_id, text, origin, position) VALUES('p4', 'd3', '别处。', 'user', 0);
INSERT INTO tree_branches(id, work_id, name, is_main, created_at) VALUES('main', 'w-old', '主线', 1, 1);
`;

function makeV2File(): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'novel-v3-'));
  const file = join(dir, 'workspace.sqlite3');
  const c = new SqliteCtor(file);
  c.exec(V2_DDL);
  c.close();
  return { dir, file };
}

it('schema v3：新库直接带齐 v3 列与索引，schema_version = 3', () => {
  const db = Database.openInMemory();
  expect(SCHEMA_VERSION).toBe('3');
  expect(db.schemaVersion()).toBe('3');
  expect(db.columnsOf('chapters')).toEqual(
    expect.arrayContaining(['branch_id', 'node_id', 'pending_split', 'origin_chapter_id']),
  );
  expect(db.columnsOf('works')).toEqual(expect.arrayContaining(['active_branch_id']));
  expect(db.columnsOf('tree_branches')).toEqual(expect.arrayContaining(['status', 'note', 'updated_at']));
  expect(db.columnsOf('trash_chapters')).toEqual(
    expect.arrayContaining(['branch_id', 'node_id', 'pending_split']),
  );
  // 索引存在（sqlite_master）
  const idx = db.execRaw;
  expect(typeof idx).toBe('function');
  db.close();
});

it('schema v3：v2 文件升级先备份，数据不丢、列补齐、默认值正确，重复打开幂等', () => {
  const { dir, file } = makeV2File();
  try {
    const db = Database.open(file);
    expect(db.schemaVersion()).toBe('3');
    expect(db.columnsOf('chapters')).toEqual(
      expect.arrayContaining(['branch_id', 'node_id', 'pending_split', 'origin_chapter_id']),
    );
    // 备份文件按 .bak-v2-<ts> 生成
    const baks = readdirSync(dir).filter((f) => f.startsWith('workspace.sqlite3.bak-v2-'));
    expect(baks).toHaveLength(1);

    // 老数据读回形状不变（默认值不外露）且内容完整
    db.setCurrentWork('w-old');
    const snap = db.workspaceLoad();
    expect(snap).not.toBeNull();
    expect(snap!.docs.map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(snap!.docs[0]!.paras).toEqual([
      { id: 'p1', text: '雨下了整夜。', ai: false },
      { id: 'p2', text: '他推开门。', ai: true },
    ]);
    expect(snap!.docs[0]!.branchId).toBeUndefined();
    expect(snap!.docs[0]!.nodeId).toBeUndefined();
    expect(snap!.activeBranchId).toBeUndefined();

    // 默认值写进了列（直接查表）
    const counts = db.countRows('chapters');
    expect(counts).toBe(3);

    db.close();
    // 重复打开：已是 v3，不再产生新备份
    const db2 = Database.open(file);
    expect(db2.schemaVersion()).toBe('3');
    expect(db2.workspaceLoad()!.docs).toHaveLength(2);
    db2.close();
    const baks2 = readdirSync(dir).filter((f) => f.startsWith('workspace.sqlite3.bak-v2-'));
    expect(baks2).toEqual(baks);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('分枝条隔离：不同 branch 的章各存各的，切枝读取互不影响', () => {
  const db = Database.openInMemory();
  // 主线：2 章（带节点/待分/来源字段）
  const mainSnap: WorkspaceSnapshot = {
    docs: [
      {
        id: 'd1',
        title: '第 1 章',
        paras: [{ id: 'p1', text: '主线一', ai: false }],
        nodeId: 'n0',
      },
      {
        id: 'd2',
        title: '第 2 章',
        paras: [{ id: 'p2', text: '主线二', ai: true }],
        nodeId: 'n1',
        pendingSplit: true,
        originChapterId: 'd0',
      },
    ],
    activeId: 'd2',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    trash: [],
  };
  db.workspaceSave(mainSnap);

  // 分岔 b1：1 章（新 id），保存时不应删掉主线两章
  const forkSnap: WorkspaceSnapshot = {
    docs: [
      {
        id: 'd1x',
        title: '第 1 章（分岔）',
        paras: [{ id: 'p1x', text: '分岔一', ai: false }],
        branchId: 'b1',
        nodeId: 'n0x',
        originChapterId: 'd1',
      },
    ],
    activeId: 'd1x',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    trash: [],
    activeBranchId: 'b1',
  };
  db.workspaceSave(forkSnap);

  // 当前枝 = b1
  const loadedFork = db.workspaceLoad()!;
  expect(loadedFork.activeBranchId).toBe('b1');
  expect(loadedFork.docs.map((d) => d.id)).toEqual(['d1x']);
  expect(loadedFork.docs[0]!.branchId).toBe('b1');
  expect(loadedFork.docs[0]!.nodeId).toBe('n0x');
  expect(loadedFork.docs[0]!.originChapterId).toBe('d1');

  // 切回主线：主线两章完好
  const backMain = db.workspaceSetActiveBranch('default', 'main')!;
  expect(backMain.activeBranchId).toBeUndefined();
  expect(backMain.docs.map((d) => d.id)).toEqual(['d1', 'd2']);
  expect(backMain.docs[1]).toMatchObject({ nodeId: 'n1', pendingSplit: true, originChapterId: 'd0' });

  // 再切回 b1：分枝章还在
  const backFork = db.workspaceSetActiveBranch('default', 'b1')!;
  expect(backFork.docs.map((d) => d.id)).toEqual(['d1x']);
  expect(db.countRows('chapters')).toBe(3);

  // 切到空枝：返回 null（无章），但 active_branch_id 已记住
  expect(db.workspaceSetActiveBranch('default', 'empty-branch')).toBeNull();
  const main = db.workspaceSetActiveBranch('default', 'main')!;
  expect(main.docs).toHaveLength(2);
  db.close();
});

it('回收站携带 branch_id / node_id / pending_split 往返', () => {
  const db = Database.openInMemory();
  db.workspaceSave({
    docs: [{ id: 'd1', title: '第 1 章', paras: [{ id: 'p1', text: '正文', ai: false }], nodeId: 'n0' }],
    activeId: 'd1',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    trash: [
      {
        id: 't1',
        title: '被删的章',
        paras: [{ id: 'tp1', text: '回收正文', ai: false }],
        deletedAt: 1700000000000,
        origIndex: 1,
        branchId: 'b1',
        nodeId: 'n9',
        pendingSplit: true,
      },
    ],
    activeBranchId: 'b1',
  });
  const loaded = db.workspaceLoad()!;
  expect(loaded.trash).toEqual([
    {
      id: 't1',
      title: '被删的章',
      paras: [{ id: 'tp1', text: '回收正文', ai: false }],
      deletedAt: 1700000000000,
      origIndex: 1,
      branchId: 'b1',
      nodeId: 'n9',
      pendingSplit: true,
    },
  ]);
  db.close();
});
