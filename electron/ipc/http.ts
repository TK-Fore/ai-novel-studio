/**
 * IPC 通道：流式 HTTP 代理（见 electron/http.ts 的通道设计说明）。
 *
 * - `novel:http:fetch`（invoke）：校验请求 → 建 MessageChannelMain → port2 经
 *   `webContents.postMessage('novel:http:port:<id>', null, [port2])` 送到渲染进程 → 开始转发；
 * - `novel:http:abort`（send）：渲染侧 AbortSignal 触发 → 中止 controller。
 */

import { ipcMain } from 'electron';
import { HttpProxy, normalizeProxyRequest } from '../http.js';

/** 注册 HTTP 代相关通道（一次性；proxy 实例全局共享，窗口关闭时 abortAll）。 */
export function registerHttpIpc(proxy: HttpProxy): void {
  ipcMain.handle('novel:http:fetch', (event, args: unknown) => {
    const request = normalizeProxyRequest(args);
    proxy.start(event.sender, request);
    return true;
  });

  ipcMain.on('novel:http:abort', (_event, args: unknown) => {
    const id = args && typeof args === 'object' ? (args as { id?: unknown }).id : args;
    if (typeof id === 'string' && id) proxy.abort(id);
  });
}