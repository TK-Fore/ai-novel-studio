//! 本地 SQLite 数据层（rusqlite bundled）—— 桌面端自带的数据管理。
//!
//! 设计要点：
//! - 单库文件 `workspace.sqlite3`，位于 Tauri app_data_dir；schema 迁移幂等（CREATE TABLE IF NOT EXISTS）。
//! - 工作区整树替换在**单个事务**内完成：失败自动回滚，不会留下半截数据。
//! - **不存密钥**：provider_configs 只有 id/name/base_url/protocol/models；ProviderConfig 结构体
//!   没有密钥字段，反序列化时未知字段（如误传的 apiKey）会被 serde 自动丢弃。
//! - legacy_import 幂等：首次迁移写表并置 migration_meta 标记；已迁移过则为 no-op（不覆盖新数据），
//!   原始 legacy 键值始终归档进 migration_archive（ON CONFLICT DO NOTHING，保留首份原始数据）。

use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

pub const DEFAULT_WORK_ID: &str = "default";
/// v3：works 增加 name/pinned/sort_order（多作品）；新增 book_trash（作品回收站）。
/// 老库通过 migrate() 里的幂等 ALTER 补列，CREATE TABLE IF NOT EXISTS 补表。
pub const SCHEMA_VERSION: &str = "3";

pub const LEGACY_KEY_PROVIDERS: &str = "dream-shell.providers";
pub const LEGACY_KEY_SELECTION: &str = "dream-shell.model-selection";
pub const LEGACY_ARCHIVE_KEY: &str = "legacy-localstorage-v1";
pub const META_LEGACY_IMPORTED: &str = "legacy_imported_v1";
pub const META_SCHEMA_VERSION: &str = "schema_version";
pub const META_CURRENT_WORK: &str = "current_work_id";

/* ================= 与 TS 侧对齐的数据契约（camelCase JSON） ================= */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExportOpts {
    pub indent: bool,
    pub blank: bool,
    #[serde(default = "default_true")]
    pub skip_empty: bool,
}

fn default_true() -> bool {
    true
}

impl Default for ExportOpts {
    fn default() -> Self {
        Self { indent: true, blank: true, skip_empty: true }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotPara {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub ai: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotDoc {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub paras: Vec<SnapshotPara>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub docs: Vec<SnapshotDoc>,
    pub active_id: String,
    #[serde(default)]
    pub export_opts: ExportOpts,
    /// 章节回收站（旧调用方不传该字段时为空 vec，向前兼容）。
    #[serde(default)]
    pub trash: Vec<TrashDoc>,
}

/// 作品元数据（书架卡片所需字段，不含正文，避免列表读取把整库捞进内存）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkMeta {
    pub id: String,
    pub name: String,
    pub pinned: bool,
    pub updated_at: String,
    pub chapter_count: i64,
    pub char_count: i64,
}

/// 作品回收站列表项（不含 payload 正文；payload 存的是完整 WorkspaceSnapshot JSON）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrashedWorkMeta {
    pub id: String,
    pub name: String,
    pub deleted_at: i64,
    pub orig_sort_order: i64,
    pub chapter_count: i64,
}

/// epoch 毫秒（与前端 Date.now() 同单位），避免引入 chrono 依赖。
fn chrono_now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 回收站条目：被删章节的完整内容 + 删除时间（epoch ms）+ 删除前在 docs 中的下标（恢复时插回原位置）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrashDoc {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub paras: Vec<SnapshotPara>,
    #[serde(default)]
    pub deleted_at: i64,
    #[serde(default)]
    pub orig_index: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// 提供商配置：**无密钥字段**（密钥永远只在会话内存，不落盘）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub protocol: String,
    #[serde(default)]
    pub models: Vec<ModelEntry>,
}

/// 与 TS 的 ModelSelection 联合类型对齐：{kind:'mock'} | {kind:'provider',providerId,modelId}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind")]
pub enum ModelSelection {
    #[serde(rename = "mock")]
    Mock,
    #[serde(rename = "provider")]
    Provider {
        #[serde(rename = "providerId")]
        provider_id: String,
        #[serde(rename = "modelId")]
        model_id: String,
    },
}

/// legacy localStorage 原始键值 + 解析好的快照（供首次启动迁移）。
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LegacyImportInput {
    #[serde(default)]
    pub entries: BTreeMap<String, Option<String>>,
    #[serde(default)]
    pub snapshot: Option<WorkspaceSnapshot>,
}

/* ================= 数据库 ================= */

pub struct Database {
    conn: Connection,
}

const MIGRATION_SQL: &str = r#"
PRAGMA foreign_keys = ON;

-- 作品：多作品；每本书一行，存名称/置顶/排序与当前章节、导出排版偏好。
-- 老库（v2 单作品）通过 migrate() 的幂等 ALTER 补 name/pinned/sort_order 三列。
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

-- 迁移元信息（schema_version、legacy_imported_v1 等）
CREATE TABLE IF NOT EXISTS migration_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 原始 legacy 快照归档（不丢原始数据，供后续审计/回滚）
CREATE TABLE IF NOT EXISTS migration_archive (
  key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  archived_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

INSERT OR IGNORE INTO model_selection(id, kind, provider_id, model_id) VALUES(1, 'mock', '', '');
"#;

impl Database {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        Self::from_conn(conn)
    }

    pub fn open_in_memory() -> rusqlite::Result<Self> {
        let conn = Connection::open_in_memory()?;
        Self::from_conn(conn)
    }

    fn from_conn(conn: Connection) -> rusqlite::Result<Self> {
        let db = Self { conn };
        db.migrate()?;
        Ok(db)
    }

    fn migrate(&self) -> rusqlite::Result<()> {
        self.conn.execute_batch(MIGRATION_SQL)?;
        // 老库（v2）works 表已存在但没有多书列：幂等补列。
        // 用 PRAGMA table_info 判断，避免重复 ALTER 报错。
        for (col, ddl) in [
            ("name", "ALTER TABLE works ADD COLUMN name TEXT NOT NULL DEFAULT '未命名书'"),
            ("pinned", "ALTER TABLE works ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0"),
            ("sort_order", "ALTER TABLE works ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0"),
        ] {
            let exists = {
                let mut stmt = self.conn.prepare("PRAGMA table_info(works)")?;
                let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
                let mut found = false;
                for r in rows {
                    if r? == col { found = true; break; }
                }
                found
            };
            if !exists {
                self.conn.execute(ddl, [])?;
            }
        }
        // 首次启用：把隐式单作品 default 纳入书架（老库本来就有这行，新库在首次 save 时创建）。
        // current_work_id 缺省为空，workspace_load 会回退到 default。
        self.conn.execute(
            "INSERT INTO migration_meta(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![META_SCHEMA_VERSION, SCHEMA_VERSION],
        )?;
        Ok(())
    }

    /* ---------- 工作区 ---------- */

    /// 当前作品 id：未设置时回退到 default（兼容老库与首次启动）。
    pub fn current_work_id(&self) -> rusqlite::Result<String> {
        let v: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM migration_meta WHERE key = ?1",
                params![META_CURRENT_WORK],
                |row| row.get(0),
            )
            .optional()?;
        Ok(v.filter(|s| !s.is_empty()).unwrap_or_else(|| DEFAULT_WORK_ID.to_string()))
    }

    /// 设置当前作品 id（前置校验：作品须存在）。
    pub fn set_current_work(&mut self, work_id: &str) -> rusqlite::Result<()> {
        let exists: Option<String> = self
            .conn
            .query_row("SELECT id FROM works WHERE id = ?1", params![work_id], |row| row.get(0))
            .optional()?;
        if exists.is_none() {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        self.conn.execute(
            "INSERT INTO migration_meta(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![META_CURRENT_WORK, work_id],
        )?;
        Ok(())
    }

    /// 读取当前作品快照；空库 / 无章节 → None。
    pub fn workspace_load(&self) -> rusqlite::Result<Option<WorkspaceSnapshot>> {
        let wid = self.current_work_id()?;
        self.workspace_load_for(&wid)
    }

    /// 读取指定作品快照（书架切书用）；空库 / 无章节 → None。
    pub fn workspace_load_for(&self, work_id: &str) -> rusqlite::Result<Option<WorkspaceSnapshot>> {
        let work: Option<(String, bool, bool, bool)> = self
            .conn
            .query_row(
                "SELECT active_chapter_id, export_indent, export_blank, export_skip_empty
                 FROM works WHERE id = ?1",
                params![work_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)? != 0,
                        row.get::<_, i64>(2)? != 0,
                        row.get::<_, i64>(3)? != 0,
                    ))
                },
            )
            .optional()?;
        let Some((active_id, indent, blank, skip_empty)) = work else {
            return Ok(None);
        };

        let chapter_rows: Vec<(String, String)> = {
            let mut stmt = self.conn.prepare(
                "SELECT id, title FROM chapters WHERE work_id = ?1 ORDER BY position ASC, id ASC",
            )?;
            let mapped = stmt.query_map(params![work_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            mapped.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if chapter_rows.is_empty() {
            return Ok(None);
        }

        let mut docs = Vec::with_capacity(chapter_rows.len());
        {
            let mut p_stmt = self.conn.prepare(
                "SELECT id, text, origin FROM paragraphs WHERE chapter_id = ?1
                 ORDER BY position ASC, id ASC",
            )?;
            for (cid, title) in chapter_rows {
                let paras = p_stmt
                    .query_map(params![cid.as_str()], |row| {
                        let origin: String = row.get(2)?;
                        Ok(SnapshotPara { id: row.get(0)?, text: row.get(1)?, ai: origin == "ai" })
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                docs.push(SnapshotDoc { id: cid, title, paras });
            }
        }

        // 回收站：按 position 还原数组顺序（最近删除在前），每条带 deleted_at / orig_index 与段落 origin
        let mut trash = Vec::new();
        {
            let mut tc_stmt = self.conn.prepare(
                "SELECT id, title, deleted_at, orig_index FROM trash_chapters
                 WHERE work_id = ?1 ORDER BY position ASC, id ASC",
            )?;
            let trash_rows = tc_stmt
                .query_map(params![work_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut tp_stmt = self.conn.prepare(
                "SELECT id, text, origin FROM trash_paragraphs WHERE trash_chapter_id = ?1
                 ORDER BY position ASC, id ASC",
            )?;
            for (tid, title, deleted_at, orig_index) in trash_rows {
                let paras = tp_stmt
                    .query_map(params![tid.as_str()], |row| {
                        let origin: String = row.get(2)?;
                        Ok(SnapshotPara { id: row.get(0)?, text: row.get(1)?, ai: origin == "ai" })
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                trash.push(TrashDoc { id: tid, title, paras, deleted_at, orig_index });
            }
        }

        let active_id = if docs.iter().any(|d| d.id == active_id) {
            active_id
        } else {
            docs[0].id.clone()
        };
        Ok(Some(WorkspaceSnapshot {
            docs,
            active_id,
            export_opts: ExportOpts { indent, blank, skip_empty },
            trash,
        }))
    }

    /// 保存当前作品：单事务整树替换。
    pub fn workspace_save(&mut self, snapshot: &WorkspaceSnapshot) -> rusqlite::Result<()> {
        let wid = self.current_work_id()?;
        self.workspace_save_for(&wid, snapshot)
    }

    /// 保存指定作品（书架/恢复时用）：单事务；任何一步失败 → 回滚，旧数据不动。
    pub fn workspace_save_for(&mut self, work_id: &str, snapshot: &WorkspaceSnapshot) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        write_workspace_tx(&tx, work_id, snapshot)?;
        tx.commit()?;
        Ok(())
    }

    /* ---------- 模型提供商 / 选择 ---------- */

    pub fn providers_list(&self) -> rusqlite::Result<Vec<ProviderConfig>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, base_url, protocol, models_json
             FROM provider_configs ORDER BY position ASC, id ASC",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut out = Vec::with_capacity(rows.len());
        for (id, name, base_url, protocol, models_json) in rows {
            let models: Vec<ModelEntry> = serde_json::from_str(&models_json).unwrap_or_default();
            out.push(ProviderConfig { id, name, base_url, protocol, models });
        }
        Ok(out)
    }

    pub fn providers_save(&mut self, list: &[ProviderConfig]) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        write_providers_tx(&tx, list)?;
        tx.commit()?;
        Ok(())
    }

    pub fn selection_get(&self) -> rusqlite::Result<ModelSelection> {
        let row: Option<(String, String, String)> = self
            .conn
            .query_row(
                "SELECT kind, provider_id, model_id FROM model_selection WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        Ok(match row {
            Some((kind, pid, mid)) if kind == "provider" => {
                ModelSelection::Provider { provider_id: pid, model_id: mid }
            }
            _ => ModelSelection::Mock,
        })
    }

    pub fn selection_set(&mut self, selection: &ModelSelection) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        write_selection_tx(&tx, selection)?;
        tx.commit()?;
        Ok(())
    }

    /* ---------- legacy 迁移 ---------- */

    /// 把 localStorage 原始键值归档并**幂等**写入各表。
    /// - 归档：migration_archive 保留首次原始数据（ON CONFLICT DO NOTHING）；
    /// - 首次迁移：写 providers / selection / workspace 并置标记；
    /// - 已迁移过：不改动现有表（防止覆盖用户新数据），直接返回当前工作区。
    pub fn legacy_import(&mut self, raw: &LegacyImportInput) -> rusqlite::Result<Option<WorkspaceSnapshot>> {
        let payload = serde_json::to_string(&raw.entries).unwrap_or_else(|_| "{}".to_string());
        self.conn.execute(
            "INSERT INTO migration_archive(key, payload)
             VALUES(?1, ?2)
             ON CONFLICT(key) DO NOTHING",
            params![LEGACY_ARCHIVE_KEY, payload],
        )?;

        let already: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM migration_meta WHERE key = ?1",
                params![META_LEGACY_IMPORTED],
                |row| row.get(0),
            )
            .optional()?;

        if already.as_deref() == Some("1") {
            return self.workspace_load();
        }

        let tx = self.conn.transaction()?;
        if let Some(providers_json) = raw.entries.get(LEGACY_KEY_PROVIDERS).and_then(|v| v.as_deref()) {
            if let Ok(list) = serde_json::from_str::<Vec<ProviderConfig>>(providers_json) {
                write_providers_tx(&tx, &list)?;
            }
        }
        if let Some(selection_json) = raw.entries.get(LEGACY_KEY_SELECTION).and_then(|v| v.as_deref()) {
            if let Ok(sel) = serde_json::from_str::<ModelSelection>(selection_json) {
                write_selection_tx(&tx, &sel)?;
            }
        }
        if let Some(snap) = &raw.snapshot {
            write_workspace_tx(&tx, DEFAULT_WORK_ID, snap)?;
        }
        tx.execute(
            "INSERT INTO migration_meta(key, value) VALUES(?1, '1')
             ON CONFLICT(key) DO UPDATE SET value = '1'",
            params![META_LEGACY_IMPORTED],
        )?;
        tx.commit()?;
        self.workspace_load()
    }

    /* ---------- 作品（书架） ---------- */

    /// 列出全部作品（不含正文），置顶优先、其次按 sort_order。
    /// char_count 用字符数（与前端 Array.from 一致：中文按 1 字计），SQL length 对 UTF-8 是字节数，
    /// 故逐段在 Rust 侧用 chars().count() 累加；规模为单机小说，可接受。
    pub fn works_list(&self) -> rusqlite::Result<Vec<WorkMeta>> {
        let rows: Vec<(String, String, i64, String)> = {
            let mut stmt = self.conn.prepare(
                "SELECT id, name, pinned, updated_at FROM works
                 ORDER BY pinned DESC, sort_order ASC, updated_at DESC",
            )?;
            let mapped = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, String>(3)?))
            })?;
            mapped.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut out = Vec::with_capacity(rows.len());
        for (id, name, pinned, updated_at) in rows {
            let chapter_count: i64 = self.conn.query_row(
                "SELECT COUNT(*) FROM chapters WHERE work_id = ?1",
                params![id.as_str()],
                |row| row.get(0),
            )?;
            let char_count: i64 = {
                let mut stmt = self.conn.prepare(
                    "SELECT p.text FROM paragraphs p
                     JOIN chapters c ON c.id = p.chapter_id WHERE c.work_id = ?1",
                )?;
                let texts = stmt.query_map(params![id.as_str()], |row| row.get::<_, String>(0))?;
                let mut total = 0i64;
                for t in texts {
                    total += t?.chars().count() as i64;
                }
                total
            };
            out.push(WorkMeta {
                id,
                name,
                pinned: pinned != 0,
                updated_at,
                chapter_count,
                char_count,
            });
        }
        Ok(out)
    }

    /// 新建作品：生成一个带 1 个空章节的初始快照（保证打开即有正文可写），返回新 id。
    pub fn work_create(&mut self, name: &str, id: &str) -> rusqlite::Result<String> {
        let snap = WorkspaceSnapshot {
            docs: vec![SnapshotDoc {
                id: format!("{id}-d1"),
                title: "第 1 章".into(),
                paras: vec![SnapshotPara { id: format!("{id}-p1"), text: String::new(), ai: false }],
            }],
            active_id: format!("{id}-d1"),
            export_opts: ExportOpts::default(),
            trash: vec![],
        };
        let max_order: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) FROM works",
            [],
            |row| row.get(0),
        )?;
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO works(id, name, pinned, sort_order, updated_at)
             VALUES(?1, ?2, 0, ?3, strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
            params![id, name, max_order + 1],
        )?;
        write_workspace_tx(&tx, id, &snap)?;
        tx.commit()?;
        Ok(id.to_string())
    }

    pub fn work_rename(&mut self, work_id: &str, name: &str) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE works SET name = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?1",
            params![work_id, name],
        )?;
        Ok(())
    }

    pub fn work_pin(&mut self, work_id: &str, pinned: bool) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE works SET pinned = ?2 WHERE id = ?1",
            params![work_id, pinned as i64],
        )?;
        Ok(())
    }

    /// 删除作品：把完整快照打包进 book_trash，再删子表与作品行。事务保证原子。
    /// 若删的是当前作品，把 current_work_id 指向剩下的第一本（无则置空）。
    pub fn work_delete(&mut self, work_id: &str) -> rusqlite::Result<()> {
        let cur = self.current_work_id()?;
        let snapshot = self.workspace_load_for(work_id)?;
        let name: String = self.conn.query_row(
            "SELECT name FROM works WHERE id = ?1", params![work_id], |row| row.get(0),
        )?;
        let sort_order: i64 = self.conn.query_row(
            "SELECT sort_order FROM works WHERE id = ?1", params![work_id], |row| row.get(0),
        )?;
        let deleted_at = chrono_now_ms();
        let payload = serde_json::to_string(&snapshot).unwrap_or_else(|_| "null".to_string());
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO book_trash(id, name, payload, deleted_at, orig_sort_order)
             VALUES(?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, payload=excluded.payload,
               deleted_at=excluded.deleted_at, orig_sort_order=excluded.orig_sort_order",
            params![work_id, name, payload, deleted_at, sort_order],
        )?;
        tx.execute(
            "DELETE FROM paragraphs WHERE chapter_id IN (SELECT id FROM chapters WHERE work_id = ?1)",
            params![work_id],
        )?;
        tx.execute("DELETE FROM chapters WHERE work_id = ?1", params![work_id])?;
        tx.execute(
            "DELETE FROM trash_paragraphs WHERE trash_chapter_id IN (SELECT id FROM trash_chapters WHERE work_id = ?1)",
            params![work_id],
        )?;
        tx.execute("DELETE FROM trash_chapters WHERE work_id = ?1", params![work_id])?;
        tx.execute("DELETE FROM works WHERE id = ?1", params![work_id])?;
        if cur == work_id {
            let next: Option<String> = tx.query_row(
                "SELECT id FROM works ORDER BY pinned DESC, sort_order ASC LIMIT 1",
                [],
                |row| row.get(0),
            ).optional()?;
            tx.execute(
                "INSERT INTO migration_meta(key, value) VALUES(?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![META_CURRENT_WORK, next.unwrap_or_default()],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// 回收站列表（不含 payload 正文，避免列表读取整库）。
    pub fn work_trash_list(&self) -> rusqlite::Result<Vec<TrashedWorkMeta>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, deleted_at, orig_sort_order FROM book_trash ORDER BY deleted_at DESC",
        )?;
        let rows: Vec<(String, String, i64, i64)> = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut out = Vec::new();
        for (id, name, deleted_at, orig_sort_order) in rows {
            let chapter_count: i64 = {
                let payload: String = self.conn.query_row(
                    "SELECT payload FROM book_trash WHERE id = ?1", params![id.as_str()],
                    |row| row.get(0),
                )?;
                match serde_json::from_str::<Option<WorkspaceSnapshot>>(&payload) {
                    Ok(Some(s)) => s.docs.len() as i64,
                    _ => 0,
                }
            };
            out.push(TrashedWorkMeta { id, name, deleted_at, orig_sort_order, chapter_count });
        }
        Ok(out)
    }

    /// 从回收站恢复作品：payload 还原为 books 表 + 子表；若 id 冲突则改用 new_id。
    pub fn work_restore(&mut self, trash_id: &str, new_id: &str) -> rusqlite::Result<String> {
        let payload: String = self.conn.query_row(
            "SELECT payload FROM book_trash WHERE id = ?1", params![trash_id], |row| row.get(0),
        )?;
        let snapshot: Option<WorkspaceSnapshot> = serde_json::from_str(&payload).unwrap_or(None);
        let snapshot = snapshot.unwrap_or(WorkspaceSnapshot {
            docs: vec![], active_id: String::new(), export_opts: ExportOpts::default(), trash: vec![],
        });
        let name: String = self.conn.query_row(
            "SELECT name FROM book_trash WHERE id = ?1", params![trash_id], |row| row.get(0),
        )?;
        let orig_order: i64 = self.conn.query_row(
            "SELECT orig_sort_order FROM book_trash WHERE id = ?1", params![trash_id], |row| row.get(0),
        )?;
        // 若原 id 已被占用，则用 new_id；否则沿用原 id。
        let occupied: Option<String> = self.conn.query_row(
            "SELECT id FROM works WHERE id = ?1", params![trash_id], |row| row.get(0),
        ).optional()?;
        let restore_id = if occupied.is_some() { new_id } else { trash_id };
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO works(id, name, pinned, sort_order, updated_at)
             VALUES(?1, ?2, 0, ?3, strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
            params![restore_id, name, orig_order],
        )?;
        write_workspace_tx(&tx, restore_id, &snapshot)?;
        tx.execute("DELETE FROM book_trash WHERE id = ?1", params![trash_id])?;
        tx.commit()?;
        Ok(restore_id.to_string())
    }

    /// 彻底删除回收站中的一条（不可恢复）。
    pub fn work_trash_purge(&mut self, trash_id: &str) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM book_trash WHERE id = ?1", params![trash_id])?;
        Ok(())
    }

    /// 清空回收站。
    pub fn work_trash_empty(&mut self) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM book_trash", [])?;
        Ok(())
    }

    /// 测试/诊断用：读取归档原始 payload。
    pub fn migration_archive_payload(&self) -> rusqlite::Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT payload FROM migration_archive WHERE key = ?1",
                params![LEGACY_ARCHIVE_KEY],
                |row| row.get(0),
            )
            .optional()
    }
}

/* ================= 复用的事务内写入 ================= */

fn write_workspace_tx(tx: &Transaction<'_>, work_id: &str, snap: &WorkspaceSnapshot) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT INTO works(id, active_chapter_id, export_indent, export_blank, export_skip_empty, updated_at)
         VALUES(?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
         ON CONFLICT(id) DO UPDATE SET
           active_chapter_id = excluded.active_chapter_id,
           export_indent = excluded.export_indent,
           export_blank = excluded.export_blank,
           export_skip_empty = excluded.export_skip_empty,
           updated_at = excluded.updated_at",
        params![
            work_id,
            snap.active_id,
            snap.export_opts.indent as i64,
            snap.export_opts.blank as i64,
            snap.export_opts.skip_empty as i64,
        ],
    )?;
    // 整树替换：只清本作品的子表（外键顺序），绝不能 DELETE 全表——否则切书保存会删掉别的作品。
    // paragraphs / trash_paragraphs 通过所属 chapter / trash_chapter 间接限定 work_id。
    tx.execute(
        "DELETE FROM paragraphs WHERE chapter_id IN (SELECT id FROM chapters WHERE work_id = ?1)",
        params![work_id],
    )?;
    tx.execute("DELETE FROM chapters WHERE work_id = ?1", params![work_id])?;
    tx.execute(
        "DELETE FROM trash_paragraphs WHERE trash_chapter_id IN (SELECT id FROM trash_chapters WHERE work_id = ?1)",
        params![work_id],
    )?;
    tx.execute("DELETE FROM trash_chapters WHERE work_id = ?1", params![work_id])?;
    for (ci, doc) in snap.docs.iter().enumerate() {
        tx.execute(
            "INSERT INTO chapters(id, work_id, title, position) VALUES(?1, ?2, ?3, ?4)",
            params![doc.id, work_id, doc.title, ci as i64],
        )?;
        for (pi, para) in doc.paras.iter().enumerate() {
            tx.execute(
                "INSERT INTO paragraphs(id, chapter_id, text, origin, position)
                 VALUES(?1, ?2, ?3, ?4, ?5)",
                params![
                    para.id,
                    doc.id,
                    para.text,
                    if para.ai { "ai" } else { "user" },
                    pi as i64
                ],
            )?;
        }
    }
    // 回收站：同样整表替换，按数组顺序写 position（最近删除在前）；空 trash 即清空旧回收站
    for (ti, t) in snap.trash.iter().enumerate() {
        tx.execute(
            "INSERT INTO trash_chapters(id, work_id, title, deleted_at, orig_index, position)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![t.id, work_id, t.title, t.deleted_at, t.orig_index, ti as i64],
        )?;
        for (pi, para) in t.paras.iter().enumerate() {
            tx.execute(
                "INSERT INTO trash_paragraphs(id, trash_chapter_id, text, origin, position)
                 VALUES(?1, ?2, ?3, ?4, ?5)",
                params![
                    para.id,
                    t.id,
                    para.text,
                    if para.ai { "ai" } else { "user" },
                    pi as i64
                ],
            )?;
        }
    }
    Ok(())
}

fn write_providers_tx(tx: &Transaction<'_>, list: &[ProviderConfig]) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM provider_configs", [])?;
    for (i, p) in list.iter().enumerate() {
        let models_json = serde_json::to_string(&p.models).unwrap_or_else(|_| "[]".to_string());
        tx.execute(
            "INSERT INTO provider_configs(id, name, base_url, protocol, models_json, position)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![p.id, p.name, p.base_url, p.protocol, models_json, i as i64],
        )?;
    }
    Ok(())
}

fn write_selection_tx(tx: &Transaction<'_>, selection: &ModelSelection) -> rusqlite::Result<()> {
    let (kind, provider_id, model_id) = match selection {
        ModelSelection::Mock => ("mock", "", ""),
        ModelSelection::Provider { provider_id, model_id } => {
            ("provider", provider_id.as_str(), model_id.as_str())
        }
    };
    tx.execute(
        "INSERT INTO model_selection(id, kind, provider_id, model_id) VALUES(1, ?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           provider_id = excluded.provider_id,
           model_id = excluded.model_id",
        params![kind, provider_id, model_id],
    )?;
    Ok(())
}

/* ================= 单元测试 ================= */

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_snapshot() -> WorkspaceSnapshot {
        WorkspaceSnapshot {
            docs: vec![
                SnapshotDoc {
                    id: "d1".into(),
                    title: "第 1 章 雨夜".into(),
                    paras: vec![
                        SnapshotPara { id: "p1".into(), text: "雨下了整夜。".into(), ai: false },
                        SnapshotPara { id: "p2".into(), text: "他推开门。".into(), ai: true },
                    ],
                },
                SnapshotDoc {
                    id: "d2".into(),
                    title: "第 2 章 钥匙".into(),
                    paras: vec![SnapshotPara { id: "p3".into(), text: "钥匙在桌上。".into(), ai: false }],
                },
            ],
            active_id: "d2".into(),
            export_opts: ExportOpts { indent: true, blank: false, skip_empty: true },
            trash: vec![],
        }
    }

    fn trash_entry(id: &str, title: &str, orig_index: i64, deleted_at: i64, paras: Vec<SnapshotPara>) -> TrashDoc {
        TrashDoc { id: id.into(), title: title.into(), paras, deleted_at, orig_index }
    }

    #[test]
    fn empty_db_loads_none_and_defaults() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.workspace_load().unwrap(), None);
        assert_eq!(db.providers_list().unwrap(), vec![]);
        assert_eq!(db.selection_get().unwrap(), ModelSelection::Mock);
    }

    #[test]
    fn save_then_load_roundtrip() {
        let mut db = Database::open_in_memory().unwrap();
        let snap = sample_snapshot();
        db.workspace_save(&snap).unwrap();
        let loaded = db.workspace_load().unwrap().expect("snapshot should exist");
        assert_eq!(loaded, snap);
        // 人工确认 origin 映射：p2 是 ai，其余 user
        let p2 = &loaded.docs[0].paras[1];
        assert!(p2.ai);
        assert!(!loaded.docs[0].paras[0].ai);
    }

    #[test]
    fn save_replaces_whole_tree_and_orders_positions() {
        let mut db = Database::open_in_memory().unwrap();
        db.workspace_save(&sample_snapshot()).unwrap();
        let mut next = sample_snapshot();
        next.docs = vec![SnapshotDoc {
            id: "d9".into(),
            title: "只留一章".into(),
            paras: vec![
                SnapshotPara { id: "p9".into(), text: "第一段".into(), ai: false },
                SnapshotPara { id: "p10".into(), text: "第二段".into(), ai: true },
            ],
        }];
        next.active_id = "d9".into();
        db.workspace_save(&next).unwrap();
        let loaded = db.workspace_load().unwrap().unwrap();
        assert_eq!(loaded, next);
        assert_eq!(loaded.docs.len(), 1);
        assert_eq!(loaded.docs[0].paras.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["p9", "p10"]);
    }

    #[test]
    fn transaction_rolls_back_on_failure() {
        let mut db = Database::open_in_memory().unwrap();
        let good = sample_snapshot();
        db.workspace_save(&good).unwrap();

        // 构造重复章节 id（违反 PRIMARY KEY）：插入到一半失败 → 事务回滚 → 旧数据仍在
        let mut bad = sample_snapshot();
        bad.docs.push(SnapshotDoc {
            id: "d1".into(), // 与第一份重复
            title: "重复章节".into(),
            paras: vec![SnapshotPara { id: "pX".into(), text: "x".into(), ai: false }],
        });
        let err = db.workspace_save(&bad);
        assert!(err.is_err(), "duplicate chapter id must fail");
        // 回滚后状态必须与第一次保存完全一致
        assert_eq!(db.workspace_load().unwrap().unwrap(), good);
    }

    #[test]
    fn providers_roundtrip_and_no_secret_column() {
        let mut db = Database::open_in_memory().unwrap();
        let list = vec![
            ProviderConfig {
                id: "deepseek".into(),
                name: "DeepSeek".into(),
                base_url: "https://api.deepseek.com/v1".into(),
                protocol: "openai-chat".into(),
                models: vec![
                    ModelEntry { id: "deepseek-chat".into(), label: None },
                    ModelEntry { id: "deepseek-reasoner".into(), label: Some("R1".into()) },
                ],
            },
            ProviderConfig {
                id: "ollama-local".into(),
                name: "本机 Ollama".into(),
                base_url: "http://127.0.0.1:11434".into(),
                protocol: "ollama-native".into(),
                models: vec![ModelEntry { id: "llama3.2:latest".into(), label: None }],
            },
        ];
        db.providers_save(&list).unwrap();
        assert_eq!(db.providers_list().unwrap(), list);

        // 反序列化时误传的 apiKey 被 serde 忽略，不会入库
        let with_key: ProviderConfig = serde_json::from_str(
            r#"{"id":"x","name":"X","baseUrl":"https://x.example/v1","protocol":"openai-chat","models":[],"apiKey":"sk-should-be-dropped"}"#,
        )
        .unwrap();
        assert!(!serde_json::to_string(&with_key).unwrap().contains("apiKey"));
        // provider_configs 表结构中不存在密钥列
        let cols: Vec<String> = {
            let mut stmt = db.conn.prepare("PRAGMA table_info(provider_configs)").unwrap();
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(1))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap();
            rows
        };
        assert!(!cols.iter().any(|c| c.to_lowercase().contains("key")));
        assert!(!cols.iter().any(|c| c.to_lowercase().contains("secret")));
    }

    #[test]
    fn selection_roundtrip() {
        let mut db = Database::open_in_memory().unwrap();
        let sel = ModelSelection::Provider {
            provider_id: "deepseek".into(),
            model_id: "deepseek-chat".into(),
        };
        db.selection_set(&sel).unwrap();
        assert_eq!(db.selection_get().unwrap(), sel);
        db.selection_set(&ModelSelection::Mock).unwrap();
        assert_eq!(db.selection_get().unwrap(), ModelSelection::Mock);
    }

    #[test]
    fn legacy_import_is_idempotent_and_archives_raw() {
        let mut db = Database::open_in_memory().unwrap();
        let snap = sample_snapshot();
        let providers = vec![ProviderConfig {
            id: "deepseek".into(),
            name: "DeepSeek".into(),
            base_url: "https://api.deepseek.com/v1".into(),
            protocol: "openai-chat".into(),
            models: vec![ModelEntry { id: "deepseek-chat".into(), label: None }],
        }];
        let mut entries: BTreeMap<String, Option<String>> = BTreeMap::new();
        entries.insert("ai-novel-studio:theme".into(), Some("graphite".into()));
        entries.insert(LEGACY_KEY_PROVIDERS.into(), Some(serde_json::to_string(&providers).unwrap()));
        entries.insert(
            LEGACY_KEY_SELECTION.into(),
            Some(r#"{"kind":"provider","providerId":"deepseek","modelId":"deepseek-chat"}"#.into()),
        );
        let raw = LegacyImportInput { entries, snapshot: Some(snap.clone()) };

        let first = db.legacy_import(&raw).unwrap();
        assert_eq!(first, Some(snap.clone()));
        assert_eq!(db.providers_list().unwrap(), providers);
        assert_eq!(
            db.selection_get().unwrap(),
            ModelSelection::Provider { provider_id: "deepseek".into(), model_id: "deepseek-chat".into() }
        );
        let payload = db.migration_archive_payload().unwrap().unwrap();
        assert!(payload.contains("ai-novel-studio:theme"));
        assert!(payload.contains("graphite"));

        // 模拟用户迁移后继续编辑：用新快照覆盖
        let mut edited = sample_snapshot();
        edited.docs[0].title = "第 1 章 改名".into();
        db.workspace_save(&edited).unwrap();

        // 再次 legacy_import：幂等 no-op，不覆盖用户新数据
        let second = db.legacy_import(&raw).unwrap();
        assert_eq!(second, Some(edited.clone()));
        assert_eq!(db.workspace_load().unwrap().unwrap(), edited);

        // 归档保持首份（1 行），不会重复累积
        let count: i64 = db
            .conn
            .query_row("SELECT COUNT(*) FROM migration_archive", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn legacy_import_without_snapshot_still_imports_providers() {
        let mut db = Database::open_in_memory().unwrap();
        let mut entries: BTreeMap<String, Option<String>> = BTreeMap::new();
        entries.insert(LEGACY_KEY_PROVIDERS.into(), Some(r#"[{"id":"acme","name":"Acme","baseUrl":"https://a.example/v1","protocol":"openai-chat","models":[]}]"#.into()));
        let raw = LegacyImportInput { entries, snapshot: None };
        let got = db.legacy_import(&raw).unwrap();
        assert_eq!(got, None);
        assert_eq!(db.providers_list().unwrap().len(), 1);
        assert_eq!(db.providers_list().unwrap()[0].id, "acme");
    }

    #[test]
    fn trash_roundtrip_preserves_order_metadata_and_origin() {
        let mut db = Database::open_in_memory().unwrap();
        let mut snap = sample_snapshot();
        snap.trash = vec![
            trash_entry(
                "d8",
                "被删的第八章",
                2,
                1_700_000_000_000,
                vec![
                    SnapshotPara { id: "p20".into(), text: "回收第一段".into(), ai: false },
                    SnapshotPara { id: "p21".into(), text: "回收第二段".into(), ai: true },
                ],
            ),
            trash_entry("d7", "被删的第七章（无段落）", 0, 1_600_000_000_000, vec![]),
        ];
        db.workspace_save(&snap).unwrap();
        let loaded = db.workspace_load().unwrap().unwrap();
        assert_eq!(loaded, snap);
        // 数组顺序按 position 保留（最近删除在前）
        assert_eq!(loaded.trash.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), vec!["d8", "d7"]);
        assert_eq!(loaded.trash[0].deleted_at, 1_700_000_000_000);
        assert_eq!(loaded.trash[0].orig_index, 2);
        assert_eq!(
            loaded.trash[0].paras.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec!["p20", "p21"]
        );
        assert!(loaded.trash[0].paras[1].ai);
        assert!(!loaded.trash[0].paras[0].ai);
    }

    #[test]
    fn snapshot_json_without_trash_defaults_to_empty() {
        let snap: WorkspaceSnapshot = serde_json::from_str(
            r#"{"docs":[{"id":"d1","title":"t","paras":[{"id":"p1","text":"x","ai":false}]}],"activeId":"d1","exportOpts":{"indent":true,"blank":true,"skipEmpty":true}}"#,
        )
        .unwrap();
        assert!(snap.trash.is_empty());
        // 序列化输出字段顺序：docs, activeId, exportOpts, trash
        let json = serde_json::to_string(&snap).unwrap();
        assert!(json.ends_with(",\"trash\":[]}"), "trash 应序列化在末尾且为数组：{json}");
    }

    #[test]
    fn saving_without_trash_clears_old_trash() {
        let mut db = Database::open_in_memory().unwrap();
        let mut with_trash = sample_snapshot();
        with_trash.trash = vec![trash_entry(
            "d8",
            "被删",
            0,
            1,
            vec![SnapshotPara { id: "p20".into(), text: "x".into(), ai: false }],
        )];
        db.workspace_save(&with_trash).unwrap();
        assert_eq!(db.workspace_load().unwrap().unwrap().trash.len(), 1);

        db.workspace_save(&sample_snapshot()).unwrap(); // trash 为空 → 旧回收站应被清空
        let loaded = db.workspace_load().unwrap().unwrap();
        assert!(loaded.trash.is_empty());
        let count = |table: &str| -> i64 {
            db.conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap()
        };
        assert_eq!(count("trash_chapters"), 0);
        assert_eq!(count("trash_paragraphs"), 0);
    }

    #[test]
    fn v1_database_gains_trash_tables_on_open() {
        let path = std::env::temp_dir().join(format!("ai_novel_trash_mig_{}.sqlite3", std::process::id()));
        let _ = std::fs::remove_file(&path);
        {
            // 模拟旧版（schema v1）的库：只有 works/chapters/paragraphs/migration_meta，没有 trash_* 表
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                PRAGMA foreign_keys = ON;
                CREATE TABLE works (id TEXT PRIMARY KEY, active_chapter_id TEXT NOT NULL DEFAULT '', export_indent INTEGER NOT NULL DEFAULT 1, export_blank INTEGER NOT NULL DEFAULT 1, export_skip_empty INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL);
                CREATE TABLE chapters (id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE, title TEXT NOT NULL, position INTEGER NOT NULL);
                CREATE TABLE paragraphs (id TEXT PRIMARY KEY, chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE, text TEXT NOT NULL, origin TEXT NOT NULL DEFAULT 'user', position INTEGER NOT NULL);
                CREATE TABLE migration_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                INSERT INTO works(id, active_chapter_id, updated_at) VALUES('default', 'd1', '2026-01-01T00:00:00Z');
                INSERT INTO chapters(id, work_id, title, position) VALUES('d1', 'default', '旧第 1 章', 0);
                INSERT INTO paragraphs(id, chapter_id, text, origin, position) VALUES('p1', 'd1', '旧正文', 'user', 0);
                INSERT INTO migration_meta(key, value) VALUES('schema_version', '1');
                "#,
            )
            .unwrap();
        }

        let mut db = Database::open(&path).unwrap();
        // 老数据读得出来，此时没有回收站
        let before = db.workspace_load().unwrap().unwrap();
        assert_eq!(before.docs[0].paras[0].text, "旧正文");
        assert!(before.trash.is_empty());
        // schema_version 升到 2
        let ver: String = db
            .conn
            .query_row("SELECT value FROM migration_meta WHERE key = 'schema_version'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, SCHEMA_VERSION);
        // trash 表已补建，可正常保存 / 读取回收站
        let mut snap = before;
        snap.trash = vec![trash_entry(
            "d9",
            "回收站章节",
            1,
            1_234_567_890,
            vec![SnapshotPara { id: "p9".into(), text: "回收内容".into(), ai: true }],
        )];
        db.workspace_save(&snap).unwrap();
        let after = db.workspace_load().unwrap().unwrap();
        assert_eq!(after, snap);

        drop(db);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn multi_work_save_does_not_touch_other_works() {
        let mut db = Database::open_in_memory().unwrap();
        // 默认作品写入两章
        let a = sample_snapshot();
        db.workspace_save(&a).unwrap();
        // 新建第二本
        db.work_create("第二本", "w2").unwrap();
        assert_eq!(db.current_work_id().unwrap(), DEFAULT_WORK_ID);
        // 切到第二本，改成一章不同内容并保存
        db.set_current_work("w2").unwrap();
        let mut b = db.workspace_load().unwrap().unwrap();
        b.docs[0].title = "第二本的章".into();
        b.docs[0].paras[0].text = "第二本独有正文".into();
        db.workspace_save(&b).unwrap();
        // 切回默认作品，内容应原封不动（这是多书改造最关键的回归点）
        db.set_current_work(DEFAULT_WORK_ID).unwrap();
        let a2 = db.workspace_load().unwrap().unwrap();
        assert_eq!(a2, a);
        // 第二本也仍是自己的内容
        db.set_current_work("w2").unwrap();
        let b2 = db.workspace_load().unwrap().unwrap();
        assert_eq!(b2, b);
    }

    #[test]
    fn works_list_reports_metadata_and_sorting() {
        let mut db = Database::open_in_memory().unwrap();
        db.workspace_save(&sample_snapshot()).unwrap(); // default：2 章，含 ai 段落
        db.work_create("乙书", "w-b").unwrap();
        db.work_create("甲书", "w-a").unwrap();
        db.work_pin("w-a", true).unwrap();
        let list = db.works_list().unwrap();
        assert_eq!(list.len(), 3);
        // 置顶的甲书排第一
        assert_eq!(list[0].name, "甲书");
        assert!(list[0].pinned);
        assert_eq!(list[0].chapter_count, 1);
        // default 有 2 章；“雨下了整夜。”(6) + “他推开门。”(5) + “钥匙在桌上。”(6) 按字符计
        let def = list.iter().find(|w| w.id == DEFAULT_WORK_ID).unwrap();
        assert_eq!(def.chapter_count, 2);
        assert_eq!(def.char_count, (6 + 5 + 6) as i64);
    }

    #[test]
    fn work_delete_to_trash_and_restore_roundtrip() {
        let mut db = Database::open_in_memory().unwrap();
        db.workspace_save(&sample_snapshot()).unwrap();
        db.work_create("待删书", "w-del").unwrap();
        let full = db.workspace_load_for("w-del").unwrap().unwrap();
        // 删除第二本（非当前），应进回收站且不影响当前作品
        db.work_delete("w-del").unwrap();
        assert_eq!(db.current_work_id().unwrap(), DEFAULT_WORK_ID);
        assert!(db.workspace_load_for("w-del").unwrap().is_none());
        let trash = db.work_trash_list().unwrap();
        assert_eq!(trash.len(), 1);
        assert_eq!(trash[0].name, "待删书");
        assert_eq!(trash[0].chapter_count, 1);
        // 恢复
        let rid = db.work_restore("w-del", "w-del-new").unwrap();
        assert_eq!(rid, "w-del"); // 原 id 未冲突，沿用
        assert_eq!(db.workspace_load_for("w-del").unwrap().unwrap(), full);
        assert!(db.work_trash_list().unwrap().is_empty());
    }

    #[test]
    fn deleting_current_work_repoints_to_next() {
        let mut db = Database::open_in_memory().unwrap();
        db.workspace_save(&sample_snapshot()).unwrap();
        db.work_create("另一本", "w-next").unwrap();
        db.set_current_work("w-next").unwrap();
        // 删除当前作品后，current 应自动指向剩下的 default
        db.work_delete("w-next").unwrap();
        assert_eq!(db.current_work_id().unwrap(), DEFAULT_WORK_ID);
        assert!(db.workspace_load().unwrap().is_some());
    }

    #[test]
    fn purge_and_empty_trash() {
        let mut db = Database::open_in_memory().unwrap();
        db.workspace_save(&sample_snapshot()).unwrap();
        db.work_create("A", "w-a").unwrap();
        db.work_create("B", "w-b").unwrap();
        db.work_delete("w-a").unwrap();
        db.work_delete("w-b").unwrap();
        assert_eq!(db.work_trash_list().unwrap().len(), 2);
        db.work_trash_purge("w-a").unwrap();
        assert_eq!(db.work_trash_list().unwrap().len(), 1);
        db.work_trash_empty().unwrap();
        assert!(db.work_trash_list().unwrap().is_empty());
    }
}
