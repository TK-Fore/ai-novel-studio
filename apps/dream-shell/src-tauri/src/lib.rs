//! Tauri 2 桌面端入口：注册插件、打开本地 SQLite、暴露语义化命令。
//!
//! 命令是「语义化 invoke」而非通用 SQL 透传：前端通过 WorkspacePort（tauri-store.ts）调用，
//! 与浏览器版 LocalStorageStore 同接口，未来替换存储不影响 UI。

mod db;
mod secrets;

use db::{
    Database, LegacyImportInput, ModelSelection, ProviderConfig, TrashedWorkMeta, WorkMeta,
    WorkspaceSnapshot,
};
use std::sync::Mutex;
use tauri::{Manager, State};

/// 全局数据库句柄（Connection 非 Sync，用 Mutex 包裹供 Tauri State 共享）。
pub struct AppDb(pub Mutex<Database>);

fn db_err(e: impl std::fmt::Display) -> String {
    format!("数据库错误：{e}")
}

fn lock_err() -> String {
    "数据库正忙，请稍后重试".to_string()
}

#[tauri::command]
fn workspace_load(db: State<'_, AppDb>) -> Result<Option<WorkspaceSnapshot>, String> {
    let guard = db.0.lock().map_err(|_| lock_err())?;
    guard.workspace_load().map_err(db_err)
}

#[tauri::command]
fn workspace_save(db: State<'_, AppDb>, snapshot: WorkspaceSnapshot) -> Result<(), String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.workspace_save(&snapshot).map_err(db_err)
}

/* ---- 作品（书架）命令：语义化 invoke，前端经 WorkspacePort 调用 ---- */

#[tauri::command]
fn works_list(db: State<'_, AppDb>) -> Result<Vec<WorkMeta>, String> {
    let guard = db.0.lock().map_err(|_| lock_err())?;
    guard.works_list().map_err(db_err)
}

#[tauri::command]
fn current_work_id(db: State<'_, AppDb>) -> Result<String, String> {
    let guard = db.0.lock().map_err(|_| lock_err())?;
    guard.current_work_id().map_err(db_err)
}

#[tauri::command]
fn work_open(db: State<'_, AppDb>, work_id: String) -> Result<Option<WorkspaceSnapshot>, String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.set_current_work(&work_id).map_err(db_err)?;
    guard.workspace_load().map_err(db_err)
}

/// id 由前端生成（time + 随机），避免 Rust 侧引入 rand 依赖。
#[tauri::command]
fn work_create(db: State<'_, AppDb>, id: String, name: String) -> Result<String, String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.work_create(&name, &id).map_err(db_err)
}

#[tauri::command]
fn work_rename(db: State<'_, AppDb>, work_id: String, name: String) -> Result<(), String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.work_rename(&work_id, &name).map_err(db_err)
}

#[tauri::command]
fn work_pin(db: State<'_, AppDb>, work_id: String, pinned: bool) -> Result<(), String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.work_pin(&work_id, pinned).map_err(db_err)
}

#[tauri::command]
fn work_delete(db: State<'_, AppDb>, work_id: String) -> Result<(), String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.work_delete(&work_id).map_err(db_err)
}

#[tauri::command]
fn work_trash_list(db: State<'_, AppDb>) -> Result<Vec<TrashedWorkMeta>, String> {
    let guard = db.0.lock().map_err(|_| lock_err())?;
    guard.work_trash_list().map_err(db_err)
}

/// new_id 由前端生成，用于原 id 冲突时改派。
#[tauri::command]
fn work_restore(db: State<'_, AppDb>, trash_id: String, new_id: String) -> Result<String, String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.work_restore(&trash_id, &new_id).map_err(db_err)
}

#[tauri::command]
fn work_trash_purge(db: State<'_, AppDb>, trash_id: String) -> Result<(), String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.work_trash_purge(&trash_id).map_err(db_err)
}

#[tauri::command]
fn work_trash_empty(db: State<'_, AppDb>) -> Result<(), String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.work_trash_empty().map_err(db_err)
}

#[tauri::command]
fn providers_list(db: State<'_, AppDb>) -> Result<Vec<ProviderConfig>, String> {
    let guard = db.0.lock().map_err(|_| lock_err())?;
    guard.providers_list().map_err(db_err)
}

#[tauri::command]
fn providers_save(db: State<'_, AppDb>, list: Vec<ProviderConfig>) -> Result<(), String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.providers_save(&list).map_err(db_err)
}

#[tauri::command]
fn selection_get(db: State<'_, AppDb>) -> Result<ModelSelection, String> {
    let guard = db.0.lock().map_err(|_| lock_err())?;
    guard.selection_get().map_err(db_err)
}

#[tauri::command]
fn selection_set(db: State<'_, AppDb>, selection: ModelSelection) -> Result<(), String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.selection_set(&selection).map_err(db_err)
}

#[tauri::command]
fn legacy_import(
    db: State<'_, AppDb>,
    raw: LegacyImportInput,
) -> Result<Option<WorkspaceSnapshot>, String> {
    let mut guard = db.0.lock().map_err(|_| lock_err())?;
    guard.legacy_import(&raw).map_err(db_err)
}

/// 以下四个命令操作**系统钥匙串**（macOS Keychain / Windows Credential Manager），
/// 不经过 SQLite、不打印密钥；错误文本也不含密钥原文。参数由 Tauri 按 camelCase 接收：
/// 前端 `invoke('secret_set', { providerId, secret })`。

#[tauri::command]
fn secret_set(provider_id: String, secret: String) -> Result<(), String> {
    secrets::secret_set(&provider_id, &secret)
}

#[tauri::command]
fn secret_get(provider_id: String) -> Result<Option<String>, String> {
    secrets::secret_get(&provider_id)
}

#[tauri::command]
fn secret_has(provider_id: String) -> Result<bool, String> {
    secrets::secret_has(&provider_id)
}

#[tauri::command]
fn secret_delete(provider_id: String) -> Result<(), String> {
    secrets::secret_delete(&provider_id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        // plugin-http：走 Rust 网络栈绕开 WebView CORS；其 fetch 支持流式响应体，
        // 前端把它作为 fetchImpl 注入 Ollama / BYOK 适配器（见 desktop-fetch.ts）。
        .plugin(tauri_plugin_http::init());

    // 自动更新（仅桌面）：updater 检查 / 下载 / 校验 minisign 签名 / 安装，process 提供 relaunch()。
    // 公钥与 endpoints 在 tauri.conf.json 的 plugins.updater；签名校验是信任根，不可关闭。
    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init());
    }

    builder
        .setup(|app| {
            let dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("无法获取应用数据目录：{e}"))?;
            std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用数据目录：{e}"))?;
            let db_path = dir.join("workspace.sqlite3");
            let database =
                Database::open(&db_path).map_err(|e| format!("无法打开本地数据库：{e}"))?;
            app.manage(AppDb(Mutex::new(database)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            workspace_load,
            workspace_save,
            works_list,
            current_work_id,
            work_open,
            work_create,
            work_rename,
            work_pin,
            work_delete,
            work_trash_list,
            work_restore,
            work_trash_purge,
            work_trash_empty,
            providers_list,
            providers_save,
            selection_get,
            selection_set,
            legacy_import,
            secret_set,
            secret_get,
            secret_has,
            secret_delete
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
