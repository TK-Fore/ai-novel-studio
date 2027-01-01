/**
 * SQLite schema（better-sqlite3）。
 *
 * 迁移已取消（用户确认「无人使用 Tauri 桌面版」，不做 localStorage → SQLite 导入），
 * 所以 schema 从 1 起：新库建表即全量，**没有** migration_archive / legacy_import 路径，
 * 也没有旧库补列的 ALTER 循环。`migrate()` 只做两件事：
 *   1) execute(MIGRATION_SQL)（全部 CREATE TABLE IF NOT EXISTS，幂等）；
 *   2) 把 migration_meta.schema_version 写成 SCHEMA_VERSION。
 *
 * 建表语句逐字照搬旧 `src-tauri/src/db.rs`（E5 删除该目录前的唯一真源），
 * 表结构与列名一个不改 —— 数据契约与语义守恒。
 */

/**
 * v2（2026-12-30，T2）：世界树四表（tree_nodes/tree_branches/map_graph/choice_events）+
 * world_events 表同形补 + tree_branches ix_tree_branches_work。
 * 迁移仍只 execute(MIGRATION_SQL) + 写版本号：全部 CREATE TABLE/INDEX IF NOT EXISTS，幂等、无 ALTER 循环。
 *
 * v3（2027-01-01，世界树分枝章节模型 v1.0）：
 *   chapters 加 branch_id / node_id / pending_split / origin_chapter_id；
 *   works 加 active_branch_id；tree_branches 加 status / note；
 *   trash_chapters 加 branch_id / node_id / pending_split。
 *   v2 → v3 走 `V3_COLUMN_MIGRATIONS`（逐列检查再 ALTER，幂等），迁移前 Database 负责备份旧库文件。
 */
export const SCHEMA_VERSION = '3';

export const DEFAULT_WORK_ID = 'default';

/** migration_meta 的键。 */
export const META_SCHEMA_VERSION = 'schema_version';
export const META_CURRENT_WORK = 'current_work_id';

export const MIGRATION_SQL = `
PRAGMA foreign_keys = ON;

-- 作品：多作品；每本书一行，存名称/置顶/排序与当前章节、导出排版偏好。
CREATE TABLE IF NOT EXISTS works (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '未命名书',
  pinned INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active_chapter_id TEXT NOT NULL DEFAULT '',
  export_indent INTEGER NOT NULL DEFAULT 1,
  export_blank INTEGER NOT NULL DEFAULT 1,
  export_skip_empty INTEGER NOT NULL DEFAULT 1,
  active_branch_id TEXT NOT NULL DEFAULT 'main',
  updated_at TEXT NOT NULL
);

-- 作品回收站：被删作品的完整快照（JSON payload），可恢复。
CREATE TABLE IF NOT EXISTS book_trash (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  payload TEXT NOT NULL,
  deleted_at INTEGER NOT NULL DEFAULT 0,
  orig_sort_order INTEGER NOT NULL DEFAULT 0
);

-- 章节：对应 WorkspaceSnapshot.docs
CREATE TABLE IF NOT EXISTS chapters (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  position INTEGER NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'main',
  node_id TEXT,
  pending_split INTEGER NOT NULL DEFAULT 0,
  origin_chapter_id TEXT
);
-- 注意：ix_chapters_branch 建在 V3_INDEX_SQL（迁移补列之后再建），不能放在这里：
-- v2 老库的 chapters 还没有 branch_id，先建索引会让 MIGRATION_SQL 整体失败。

-- 段落：origin 为 'ai' | 'user'（来源诚实；对应 snapshot 的 ai 布尔）
CREATE TABLE IF NOT EXISTS paragraphs (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'user',
  position INTEGER NOT NULL
);

-- 回收站章节：对应 WorkspaceSnapshot.trash（删除只是移入回收站，可恢复）
CREATE TABLE IF NOT EXISTS trash_chapters (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  deleted_at INTEGER NOT NULL DEFAULT 0,
  orig_index INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'main',
  node_id TEXT,
  pending_split INTEGER NOT NULL DEFAULT 0
);

-- 回收站段落：origin 同 paragraphs（'ai' | 'user'）
CREATE TABLE IF NOT EXISTS trash_paragraphs (
  id TEXT PRIMARY KEY,
  trash_chapter_id TEXT NOT NULL REFERENCES trash_chapters(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'user',
  position INTEGER NOT NULL
);

-- 模型提供商配置：绝不含密钥列
CREATE TABLE IF NOT EXISTS provider_configs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  protocol TEXT NOT NULL,
  models_json TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);

-- 当前模型选择：单行（id=1）
CREATE TABLE IF NOT EXISTS model_selection (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  kind TEXT NOT NULL DEFAULT 'mock',
  provider_id TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL DEFAULT ''
);

-- 应用偏好（主题/字号/折叠等，本轮仍留在 localStorage，表先建好备后续迁移）
CREATE TABLE IF NOT EXISTS app_prefs (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 迁移元信息（schema_version、current_work_id）
CREATE TABLE IF NOT EXISTS migration_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT OR IGNORE INTO model_selection(id, kind, provider_id, model_id) VALUES(1, 'mock', '', '');

-- ===== schema v2（T2，补篇 §4）=====

-- 世界树节点（append-only，写时复制 diff）
CREATE TABLE IF NOT EXISTS tree_nodes (
  id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL, parent_id TEXT, tier TEXT NOT NULL CHECK(tier IN ('major','minor')),
  beat TEXT NOT NULL DEFAULT '', p_refs_json TEXT NOT NULL DEFAULT '[]',
  progress TEXT NOT NULL DEFAULT 'planned' CHECK(progress IN ('planned','writing','landed','skipped')),
  plan_json TEXT, snapshot_json TEXT NOT NULL DEFAULT '{}', fact_refs_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL DEFAULT 'human', created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_tree_nodes_branch ON tree_nodes(work_id, branch_id, created_at);

-- 分枝（一条枝 = 一条时间线；主线 is_main=1）
CREATE TABLE IF NOT EXISTS tree_branches (
  id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  name TEXT NOT NULL, is_main INTEGER NOT NULL DEFAULT 0, parent_branch_id TEXT, forked_at_node_id TEXT,
  style_ref_json TEXT, created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', note TEXT NOT NULL DEFAULT '', updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_tree_branches_work ON tree_branches(work_id);

-- 地图（一本书/世界一份；版式改动不写事件）
CREATE TABLE IF NOT EXISTS map_graph (
  id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  world_id TEXT NOT NULL DEFAULT 'default', width INTEGER NOT NULL, height INTEGER NOT NULL,
  coord TEXT NOT NULL DEFAULT 'grid', blocks_json TEXT NOT NULL DEFAULT '[]',
  parent_map_id TEXT, kind TEXT NOT NULL DEFAULT 'world', updated_at INTEGER NOT NULL
);

-- 选择事件日志（S5b；append-only，不进回收站、不同步删）
CREATE TABLE IF NOT EXISTS choice_events (
  id TEXT PRIMARY KEY, work_id TEXT NOT NULL, kind TEXT NOT NULL,
  ref_json TEXT NOT NULL, meta_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_ce ON choice_events(work_id, created_at);

-- 世界事件（WorldEventRepo 的 SQLite 同形表；append-only，幂等键 id/content_hash）
CREATE TABLE IF NOT EXISTS world_events (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, branch_id TEXT NOT NULL, timeline_id TEXT NOT NULL,
  story_time REAL NOT NULL, type TEXT NOT NULL, entity_id TEXT NOT NULL, entity_type TEXT NOT NULL,
  attribute TEXT NOT NULL, value_json TEXT NOT NULL, valid_from REAL NOT NULL, valid_to REAL,
  cause_event_ids_json TEXT NOT NULL DEFAULT '[]', requires_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'user', content_hash TEXT NOT NULL, recorded_at TEXT NOT NULL,
  UNIQUE(content_hash)
);
CREATE INDEX IF NOT EXISTS ix_world_events_scope ON world_events(project_id, branch_id, timeline_id, story_time);
`;

/**
 * v3 增量列（老库 v2 升级用）：表名 → [列名, 列定义]。
 * Database.migrate() 在 `MIGRATION_SQL` 之后逐列 PRAGMA table_info 检查，缺哪列补哪列（幂等）。
 * 新库走上面的 CREATE TABLE 已经带齐，这些检查全部命中「已存在」。
 */
export const V3_COLUMN_MIGRATIONS: ReadonlyArray<readonly [string, string, string]> = [
  ['works', 'active_branch_id', "TEXT NOT NULL DEFAULT 'main'"],
  ['chapters', 'branch_id', "TEXT NOT NULL DEFAULT 'main'"],
  ['chapters', 'node_id', 'TEXT'],
  ['chapters', 'pending_split', 'INTEGER NOT NULL DEFAULT 0'],
  ['chapters', 'origin_chapter_id', 'TEXT'],
  ['trash_chapters', 'branch_id', "TEXT NOT NULL DEFAULT 'main'"],
  ['trash_chapters', 'node_id', 'TEXT'],
  ['trash_chapters', 'pending_split', 'INTEGER NOT NULL DEFAULT 0'],
  ['tree_branches', 'status', "TEXT NOT NULL DEFAULT 'active'"],
  ['tree_branches', 'note', "TEXT NOT NULL DEFAULT ''"],
  ['tree_branches', 'updated_at', 'INTEGER'],
];

/** v3 索引（老库升级时补建；IF NOT EXISTS 幂等）。 */
export const V3_INDEX_SQL = [
  'CREATE INDEX IF NOT EXISTS ix_chapters_branch ON chapters(work_id, branch_id, position)',
] as const;