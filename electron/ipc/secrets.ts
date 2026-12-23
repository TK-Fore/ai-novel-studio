/**
 * IPC 通道：系统钥匙串（对齐旧 Tauri 命令 secret_set / secret_get / secret_has / secret_delete）。
 *
 * 参数形状与旧命令一致：`{ providerId, secret }` / `{ providerId }`。
 * 错误经 IPC 传到渲染层后由 preload 去掉 Electron 的
 * 「Error invoking remote method 'x': Error: 」外壳，剩下的就是 secrets.ts 的原文案
 * （「系统钥匙串访问失败（写入）：…」「密钥过长（上限 4096 字符）」等）。
 */

import { ipcMain } from 'electron';
import type { SecretStore } from '../secrets.js';

function reqString(args: unknown, key: string): string {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>)[key] : undefined;
  if (typeof value !== 'string') throw new Error(`参数 ${key} 必须是字符串`);
  return value;
}

/** 注册四个密钥通道。`getStore()` 延迟取（数据库与 safeStorage 都依赖 app ready）。 */
export function registerSecretsIpc(getStore: () => SecretStore): void {
  ipcMain.handle('novel:secret:set', (_event, args: unknown) => {
    getStore().set(reqString(args, 'providerId'), reqString(args, 'secret'));
    return true;
  });

  ipcMain.handle('novel:secret:get', (_event, args: unknown) => {
    return getStore().get(reqString(args, 'providerId'));
  });

  ipcMain.handle('novel:secret:has', (_event, args: unknown) => {
    return getStore().has(reqString(args, 'providerId'));
  });

  ipcMain.handle('novel:secret:delete', (_event, args: unknown) => {
    getStore().delete(reqString(args, 'providerId'));
    return true;
  });
}