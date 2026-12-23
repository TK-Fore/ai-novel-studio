/**
 * IPC 通道：应用信息（版本 / 平台）与自动更新（检查 / 打开下载页）。
 * 主进程侧逻辑见 electron/updater.ts。
 *
 * `novel:updater:openDownload` 不接受任何参数 —— 目标地址由主进程自己决定
 * （最近一次 check 的 url，或固定 Releases 页），渲染层无法诱导打开任意链接。
 */

import { ipcMain } from 'electron';
import { appVersion, checkForUpdate, openDownload } from '../updater.js';

export function registerUpdaterIpc(): void {
  ipcMain.handle('novel:app:version', () => appVersion());
  ipcMain.handle('novel:app:platform', () => process.platform);

  ipcMain.handle('novel:updater:check', () => checkForUpdate());

  // handle 的回调签名是 (event, ...args)；只允许零额外参数（目标由主进程自拼，不接受渲染层 URL）。
  ipcMain.handle('novel:updater:openDownload', (_event: unknown, ...args: unknown[]) => {
    if (args.length > 0) throw new Error('openDownload 不接受参数');
    return openDownload();
  });
}