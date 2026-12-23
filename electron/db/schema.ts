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

export const SCHEMA_VERSION = '1';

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
  position INTEGER NOT NULL
);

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
  position INTEGER NOT NULL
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
`;