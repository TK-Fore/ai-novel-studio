/**
 * 桌面端网络通道：Electron 下用 `window.novel.http.fetch` 替代浏览器 fetch。
 *
 * 为什么需要：浏览器 / WebView 直连 Ollama 或第三方模型 API 会受 CORS 限制；
 * 主进程 `net.fetch` 走 Chromium 网络栈，无 CORS，且响应体是真正的 `ReadableStream`
 * （主进程分块经 MessagePort 推来，支持 NDJSON / SSE 流式生成）。
 *
 * 代理策略：主进程 net.fetch 默认走 Chromium 的系统 / 环境代理；loopback 直连策略
 * 保留在 `desktop-fetch-proxy.ts`（纯逻辑，无桌面依赖）。
 *
 * 浏览器环境返回 undefined → 适配器回退 globalThis.fetch，行为与之前完全一致。
 */

import { getNovelBridge, isElectronRuntime } from './runtime-env.js';

let wrapped: typeof fetch | null = null;

export function getDesktopFetch(): typeof fetch | undefined {
  if (!isElectronRuntime()) return undefined;
  if (wrapped) return wrapped;

  const desktopFetch = function (input: unknown, init?: unknown): Promise<Response> {
    const bridge = getNovelBridge();
    if (!bridge) return Promise.reject(new Error('桌面网络通道不可用（window.novel 未注入）'));
    return bridge.http.fetch(input, init);
  };

  wrapped = desktopFetch as unknown as typeof fetch;
  return wrapped;
}