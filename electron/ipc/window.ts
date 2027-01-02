/**
 * 无边框窗口控制 IPC（FR-09 规则 1）。
 *
 * 仅暴露四个白名单通道，操作对象固定为本应用主窗口，不接受窗口 id / 任意参数。
 */
import { ipcMain, type BrowserWindow } from 'electron';

export function registerWindowIpc(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle('novel:window:minimize', () => {
    getMainWindow()?.minimize();
  });
  ipcMain.handle('novel:window:maximize', () => {
    const win = getMainWindow();
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle('novel:window:close', () => {
    getMainWindow()?.close();
  });
  ipcMain.handle('novel:window:isMaximized', () => Boolean(getMainWindow()?.isMaximized()));
}
