/**
 * 桌面端网络通道：Tauri 下用 @tauri-apps/plugin-http 的 fetch 替代浏览器 fetch。
 *
 * 为什么需要：浏览器 / WebView 直连 Ollama 或第三方模型 API 会受 CORS 限制；
 * plugin-http 走 Rust 网络栈，无 CORS，且其响应体是真正的 ReadableStream
 * （按块 invoke('plugin:http|fetch_read_body')），支持 NDJSON / SSE 流式生成。
 * 请求 URL 仍受 capabilities 的 http:default 作用域约束（仅本机 + https）。
 *
 * 为什么 loopback 要显式 noProxy：plugin-http 的 reqwest 默认开启 system-proxy，会读环境变量
 * http_proxy / https_proxy；终端里若有失效代理（如 127.0.0.1:7897 无监听），发往 127.0.0.1 的本机
 * 模型请求也会被丢给死代理 → Connection refused。显式传 proxy + noProxy 后，loopback 直连，
 * 非 loopback 目标不注入、仍走系统 / 环境代理（策略见 desktop-fetch-proxy.ts）。
 *
 * 浏览器环境返回 undefined → 适配器回退 globalThis.fetch，行为与之前完全一致。
 */

import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriRuntime } from './tauri-env.js';
import { withLoopbackProxy } from './desktop-fetch-proxy.js';

type TauriFetchInput = Parameters<typeof tauriFetch>[0];
type TauriFetchInit = Parameters<typeof tauriFetch>[1];

let wrapped: typeof fetch | null = null;

export function getDesktopFetch(): typeof fetch | undefined {
  if (!isTauriRuntime()) return undefined;
  if (wrapped) return wrapped;

  const desktopFetch = function (input: unknown, init?: unknown): Promise<Response> {
    const resolved = withLoopbackProxy(input, init);
    // 命中 loopback → 用注入 proxy 的新 init；否则原样发送（保留系统 / 环境代理行为）。
    const payload = (resolved.proxied ? resolved.init : init) as unknown as TauriFetchInit;
    return tauriFetch(input as TauriFetchInput, payload);
  };

  wrapped = desktopFetch as unknown as typeof fetch;
  return wrapped;
}
