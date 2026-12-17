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
/// v2：新增章节回收站表 trash_chapters / trash_paragraphs（老库打开时 CREATE TABLE IF NOT EXISTS 自动补建）。
pub const SCHEMA_VERSION: &str = "2";

pub const LEGACY_KEY_PROVIDERS: &str = "dream-shell.providers";
pub const LEGACY_KEY_SELECTION: &str = "dream-shell.model-selection";
pub const LEGACY_ARCHIVE_KEY: &str = "legacy-localstorage-v1";
pub const META_LEGACY_IMPORTED: &str = "legacy_imported_v1";
pub const META_SCHEMA_VERSION: &str = "schema_version";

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

-- 作品：当前快照是一个隐式单作品（id='default'），存 activeId 与导出排版偏好
CREATE TABLE IF NOT EXISTS works (
  id TEXT PRIMARY KEY,
  active_chapter_id TEXT NOT NULL DEFAULT '',
  export_indent INTEGER NOT NULL DEFAULT 1,
  export_blank INTEGER NOT NULL DEFAULT 1,
  export_skip_empty INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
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
        self.conn.execute(
            "INSERT INTO migration_meta(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![META_SCHEMA_VERSION, SCHEMA_VERSION],
        )?;
        Ok(())
    }

    /* ---------- 工作区 ---------- */

    /// 读取工作区快照；空库 / 无章节 → None。
    pub fn workspace_load(&self) -> rusqlite::Result<Option<WorkspaceSnapshot>> {
        let work: Option<(String, bool, bool, bool)> = self
            .conn
            .query_row(
                "SELECT active_chapter_id, export_indent, export_blank, export_skip_empty
                 FROM works WHERE id = ?1",
                params![DEFAULT_WORK_ID],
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
            let mapped = stmt.query_map(params![DEFAULT_WORK_ID], |row| {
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
                .query_map(params![DEFAULT_WORK_ID], |row| {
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

    /// 整树替换保存：单事务；任何一步失败（如重复 id）→ 事务回滚，旧数据保持不动。
    pub fn workspace_save(&mut self, snapshot: &WorkspaceSnapshot) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        write_workspace_tx(&tx, snapshot)?;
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
            write_workspace_tx(&tx, snap)?;
        }
        tx.execute(
            "INSERT INTO migration_meta(key, value) VALUES(?1, '1')
             ON CONFLICT(key) DO UPDATE SET value = '1'",
            params![META_LEGACY_IMPORTED],
        )?;
        tx.commit()?;
        self.workspace_load()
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

fn write_workspace_tx(tx: &Transaction<'_>, snap: &WorkspaceSnapshot) -> rusqlite::Result<()> {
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
            DEFAULT_WORK_ID,
            snap.active_id,
            snap.export_opts.indent as i64,
            snap.export_opts.blank as i64,
            snap.export_opts.skip_empty as i64,
        ],
    )?;
    // 整树替换：先清子表再清父表（外键顺序），随后按 position 插入
    tx.execute("DELETE FROM paragraphs", [])?;
    tx.execute("DELETE FROM chapters", [])?;
    tx.execute("DELETE FROM trash_paragraphs", [])?;
    tx.execute("DELETE FROM trash_chapters", [])?;
    for (ci, doc) in snap.docs.iter().enumerate() {
        tx.execute(
            "INSERT INTO chapters(id, work_id, title, position) VALUES(?1, ?2, ?3, ?4)",
            params![doc.id, DEFAULT_WORK_ID, doc.title, ci as i64],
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
            params![t.id, DEFAULT_WORK_ID, t.title, t.deleted_at, t.orig_index, ti as i64],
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
}
