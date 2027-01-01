/**
 * IPC 通道：工作区（对齐旧 Tauri 命令 workspace_load / workspace_save / works_* / providers_* / selection_*）。
 *
 * 参数形状与旧 invoke 的 camelCase 参数**保持一致**（渲染层 `electron-store.ts` 直接照抄原调用）：
 *   workspaceSave(snapshot) / workOpen(workId) / workCreate(id, name) / workRename(workId, name) …
 *
 * 与旧 lib.rs 的对应：
 * - 错误文案：数据库层已包装「数据库错误：…」，这里不二次前缀；
 * - `workOpen` = 先 setCurrentWork 再 workspaceLoad（与原命令一致）；
 * - `workCreate(id, name)` 调 `db.workCreate(name, id)` —— 注意参数序相反（db 层签名与 Rust 一致）。
 */

import { ipcMain } from 'electron';
import type { Database } from '../db/index.js';
import type { ProviderConfig } from '../db/types.js';

/** 从 invoke 参数里取字符串字段（缺失 → 抛错，不静默传 undefined 进 SQL）。 */
function reqString(args: unknown, key: string): string {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>)[key] : undefined;
  if (typeof value !== 'string') throw new Error(`参数 ${key} 必须是字符串`);
  return value;
}

/** 注册全部工作区通道；`getDb()` 延迟取库（窗口创建晚于 app ready）。 */
export function registerWorkspaceIpc(getDb: () => Database): void {
  ipcMain.handle('novel:workspace:load', () => getDb().workspaceLoad());

  ipcMain.handle('novel:workspace:save', (_event, args: unknown) => {
    const snapshot = args && typeof args === 'object' ? (args as { snapshot?: unknown }).snapshot : undefined;
    if (!snapshot || typeof snapshot !== 'object') throw new Error('参数 snapshot 不合法');
    getDb().workspaceSave(snapshot as never);
    return true;
  });

  // 切枝（FR-01）：改 active_branch_id + active_chapter_id（该枝首章），返回该枝快照；空枝返回 null。
  ipcMain.handle('novel:workspace:switchBranch', (_event, args: unknown) =>
    getDb().workspaceSetActiveBranch(reqString(args, 'workId'), reqString(args, 'branchId')),
  );

  // 读某枝快照（不切当前枝；FR-02 分岔读母枝章节用）；无章返回 null。
  ipcMain.handle('novel:workspace:loadBranch', (_event, args: unknown) =>
    getDb().workspaceLoadBranch(reqString(args, 'workId'), reqString(args, 'branchId')),
  );

  ipcMain.handle('novel:workspace:worksList', () => getDb().worksList());
  ipcMain.handle('novel:workspace:currentWorkId', () => getDb().currentWorkId());

  ipcMain.handle('novel:workspace:workOpen', (_event, args: unknown) => {
    const workId = reqString(args, 'workId');
    const db = getDb();
    db.setCurrentWork(workId);
    return db.workspaceLoad();
  });

  ipcMain.handle('novel:workspace:workCreate', (_event, args: unknown) => {
    const id = reqString(args, 'id');
    const name = reqString(args, 'name');
    return getDb().workCreate(name, id);
  });

  ipcMain.handle('novel:workspace:workRename', (_event, args: unknown) => {
    getDb().workRename(reqString(args, 'workId'), reqString(args, 'name'));
    return true;
  });

  ipcMain.handle('novel:workspace:workPin', (_event, args: unknown) => {
    const argsObj = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
    getDb().workPin(reqString(args, 'workId'), argsObj.pinned === true);
    return true;
  });

  ipcMain.handle('novel:workspace:workDelete', (_event, args: unknown) => {
    getDb().workDelete(reqString(args, 'workId'));
    return true;
  });

  ipcMain.handle('novel:workspace:workTrashList', () => getDb().workTrashList());

  ipcMain.handle('novel:workspace:workRestore', (_event, args: unknown) => {
    return getDb().workRestore(reqString(args, 'trashId'), reqString(args, 'newId'));
  });

  ipcMain.handle('novel:workspace:workTrashPurge', (_event, args: unknown) => {
    getDb().workTrashPurge(reqString(args, 'trashId'));
    return true;
  });

  ipcMain.handle('novel:workspace:workTrashEmpty', () => {
    getDb().workTrashEmpty();
    return true;
  });

  ipcMain.handle('novel:workspace:providersList', () => getDb().providersList());

  ipcMain.handle('novel:workspace:providersSave', (_event, args: unknown) => {
    const list = args && typeof args === 'object' ? (args as { list?: unknown }).list : undefined;
    if (!Array.isArray(list)) throw new Error('参数 list 必须是数组');
    getDb().providersSave(list as ProviderConfig[]);
    return true;
  });

  ipcMain.handle('novel:workspace:selectionGet', () => getDb().selectionGet());

  ipcMain.handle('novel:workspace:selectionSet', (_event, args: unknown) => {
    const selection = args && typeof args === 'object' ? (args as { selection?: unknown }).selection : undefined;
    if (!selection || typeof selection !== 'object') throw new Error('参数 selection 不合法');
    getDb().selectionSet(selection as never);
    return true;
  });
}