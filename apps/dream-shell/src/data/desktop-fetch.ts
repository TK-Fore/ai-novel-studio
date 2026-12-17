/**
 * 桌面端网络通道：Tauri 下用 @tauri-apps/plugin-http 的 fetch 替代浏览器 fetch。
 *
 * 为什么需要：浏览器 / WebView 直连 Ollama 或第三方模型 API 会受 CORS 限制；
 * plugin-http 走 Rust 网络栈，无 CORS，且其响应体是真正的 ReadableStream
 * （按块 invoke('plugin:http|fetch_read_body')），支持 NDJSON / SSE 流式生成。
 * 请求 URL 仍受 capabilities 的 http:default 作用域约束（仅本机 + https）。
 *
 * 浏览器环境返回 undefined → 适配器回退 globalThis.fetch，行为与之前完全一致。
 */

import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriRuntime } from './tauri-env.js';

export function getDesktopFetch(): typeof fetch | undefined {
  if (!isTauriRuntime()) return undefined;
  return tauriFetch as unknown as typeof fetch;
}
