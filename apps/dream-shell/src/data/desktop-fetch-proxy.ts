/**
 * 桌面网络通道的 loopback 直连策略（纯逻辑，不 import @tauri-apps/*，可在 vitest node 环境直接导入）。
 *
 * 背景：tauri-plugin-http 的 Rust 侧 reqwest 默认启用 system-proxy，会自动读取环境变量
 * http_proxy / https_proxy。开发机终端若 export 了失效代理（例如 127.0.0.1:7897 并未监听），
 * 本来只想访问本机模型服务（127.0.0.1:18900）的请求也会被丢给死代理 → Connection refused，
 * 前端只看到通用文案 "error sending request for url (...)"，看不出「根本没到模型服务」。
 *
 * 一旦显式传 proxy，reqwest 就不再自动探测 env / 系统代理；noProxy 命中的 host 一律直连。
 * 因此对 loopback 目标注入 { all: { url: 占位, noProxy: LOOPBACK_NO_PROXY } }：
 * loopback 命中 noProxy 直连（占位 url 实际不会被用到），非 loopback 目标不注入、保留系统 / 环境代理行为。
 */

import { isLoopbackUrl } from '@novel/dream-core';

/** reqwest 的 noProxy 列表：loopback 的全部常见写法（主机名 / IPv4 / IPv6 / 127.0.0.0/8）。 */
export const LOOPBACK_NO_PROXY = '127.0.0.1,localhost,::1,[::1],127.0.0.0/8';
/** 占位代理地址（本机 9 端口通常无监听）；loopback 命中 noProxy 后不会真的连它。 */
export const DIRECT_PROXY_URL = 'http://127.0.0.1:9';

/** 与 plugin-http 的 Rust 侧 Proxy 结构对齐（只用 all 一个字段）。 */
export interface LoopbackProxyConfig {
  all: { url: string; noProxy: string };
}

const ABSOLUTE_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function locationHref(): string | undefined {
  const loc = (globalThis as { location?: { href?: unknown } }).location;
  return loc && typeof loc.href === 'string' && loc.href ? loc.href : undefined;
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 绝对地址原样返回；相对地址用 globalThis.location.href 补全；解析不出返回 ''。 */
function resolveUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (ABSOLUTE_SCHEME.test(s)) return s;
  const base = locationHref();
  if (!base) return '';
  try {
    return new URL(s, base).href;
  } catch {
    return '';
  }
}

/**
 * 本机目标 → 显式 proxy 配置；非本机 / 非法目标返回 null（调用方应原样发送，保留系统 / 环境代理行为）。
 *
 * 注意 isLoopbackUrl 会把不含 `://` 的串按 `http://` 补全，所以这里先自己解析确认是合法 http(s) URL，
 * 相对路径 / 空串 / 非 http(s) 一律判非本机，避免把「当前页的相对路径」误当成本机请求。
 */
export function loopbackProxy(target: string): LoopbackProxyConfig | null {
  const s = typeof target === 'string' ? target.trim() : '';
  if (!s || !isHttpUrl(s)) return null;
  if (!isLoopbackUrl(s)) return null;
  return { all: { url: DIRECT_PROXY_URL, noProxy: LOOPBACK_NO_PROXY } };
}

/** 从 fetch 的 input（string / URL / Request）读出绝对地址；取不到返回 ''。 */
export function readRequestUrl(input: unknown): string {
  if (typeof input === 'string') return resolveUrl(input);
  if (typeof URL !== 'undefined' && input instanceof URL) return input.href;
  if (typeof Request !== 'undefined' && input instanceof Request) return resolveUrl(input.url);
  // 兜底：类 Request 对象（mock / 跨 realm），只认字符串 url
  if (input && typeof input === 'object') {
    const url = (input as { url?: unknown }).url;
    if (typeof url === 'string') return resolveUrl(url);
  }
  return '';
}

/**
 * 给 loopback 请求补上 proxy 配置。
 * - 不修改传入的 init 原对象（命中时返回浅拷贝）；
 * - 调用方自带 proxy 时尊重调用方，不覆盖；
 * - 未命中返回 { init: 原 init（缺省 {}）, proxied: false }，调用方应原样发送。
 */
export function withLoopbackProxy(
  input: unknown,
  init: unknown,
): { init: Record<string, unknown>; proxied: boolean } {
  const base = init && typeof init === 'object' ? (init as Record<string, unknown>) : {};
  const proxy = loopbackProxy(readRequestUrl(input));
  if (!proxy) return { init: base, proxied: false };
  if ('proxy' in base && base.proxy) return { init: base, proxied: false };
  return { init: { ...base, proxy }, proxied: true };
}
