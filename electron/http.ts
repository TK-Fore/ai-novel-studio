/**
 * 主进程网络代理（替代旧 `@tauri-apps/plugin-http`）。
 *
 * 为什么需要：渲染层直连 Ollama 或第三方模型 API 会受 CORS 限制；主进程 `net.fetch`
 * 走 Chromium 网络栈，无 CORS，且响应体按块转发（NDJSON / SSE 逐块到达）。
 *
 * 通道设计（实测约束：contextBridge 的返回值不能携带 `Response` / `ReadableStream` / `MessagePort`）：
 *   渲染层调用 `window.novel.http.fetch(url, init)`
 *   → 主世界（preload 用 executeInMainWorld 装配）调 preload 私有桥 `http.start(id, onMessage)`
 *   → preload `ipcRenderer.invoke('novel:http:fetch', { id, url, method, headers, body })`
 *   → 主进程建 `MessageChannelMain` 一对 port：port2 经 `webContents.postMessage('novel:http:port:<id>', null, [port2])`
 *     送到渲染进程，port1 留在主进程发消息。
 *   → port1 发 `{type:'head'}` → `{type:'chunk', data:<base64>}`* → `{type:'end'}`；
 *      失败发 `{type:'error', name, message}`（AbortError 用 name:'AbortError'）。
 *   → 主世界用这些消息构造真 `Response(new ReadableStream(…))`，`res.body.getReader()` 可逐块读。
 *
 * 二进制安全：chunk 走 base64（contextBridge / MessagePort 对二进制形态支持不一致，base64 最稳）。
 * 只允许 http: / https:（主进程侧再校验一次 scheme，不信任渲染层）。
 * 超时由调用方传 `AbortSignal.timeout(...)` 管；渲染侧 abort → `novel:http:abort` → 这里 abort controller。
 */

import { MessageChannelMain, net, type WebContents } from 'electron';

/** 主进程 → 渲染进程的 port 通道名前缀（后面接请求 id）。 */
export const PORT_CHANNEL_PREFIX = 'novel:http:port:';

/** 渲染层交给主进程的请求形状（body 只支持 string / null）。 */
export interface HttpProxyRequest {
  id: string;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | null;
}

/** 主进程经 port 发给渲染层的消息。 */
export type HttpPortMessage =
  | { type: 'head'; status: number; statusText: string; headers: Array<[string, string]> }
  | { type: 'chunk'; data: string }
  | { type: 'end' }
  | { type: 'error'; name: 'Error' | 'AbortError'; message: string };

/** 只放行 http / https（不信任渲染层）。 */
export function isAllowedHttpUrl(raw: string): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 规范化请求来源字段（headers 只接受字符串值；body 只接受 string / null）。 */
export function normalizeProxyRequest(raw: unknown): HttpProxyRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('请求参数不合法');
  }
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id ? obj.id : '';
  if (!id) throw new Error('请求缺少 id');
  const url = typeof obj.url === 'string' ? obj.url.trim() : '';
  if (!isAllowedHttpUrl(url)) throw new Error('只允许 http:// 或 https:// 地址');
  const method = typeof obj.method === 'string' && obj.method ? obj.method.toUpperCase() : 'GET';
  const headers: Record<string, string> = {};
  if (obj.headers && typeof obj.headers === 'object' && !Array.isArray(obj.headers)) {
    for (const [k, v] of Object.entries(obj.headers as Record<string, unknown>)) {
      if (typeof v === 'string') headers[k] = v;
    }
  }
  let body: string | null = null;
  if (typeof obj.body === 'string') body = obj.body;
  else if (obj.body !== null && obj.body !== undefined) throw new Error('请求 body 只支持字符串');
  return { id, url, method, headers, body };
}

interface LiveRequest {
  controller: AbortController;
  sender: WebContents;
  port: Electron.MessagePortMain;
}

/** 流式 HTTP 代理（每个渲染进程一个实例，请求间用 id 隔离）。 */
export class HttpProxy {
  private readonly live = new Map<string, LiveRequest>();

  /** 发起请求（同步返回；进度经 port 推给渲染层）。 */
  start(sender: WebContents, request: HttpProxyRequest): void {
    if (sender.isDestroyed()) throw new Error('窗口已关闭');
    // 同一个 id 重复使用：先中止旧请求，避免两条流抢同一个 port 通道。
    if (this.live.has(request.id)) this.abort(request.id);

    const controller = new AbortController();
    const { port1, port2 } = new MessageChannelMain();
    this.live.set(request.id, { controller, sender, port: port1 });
    sender.postMessage(PORT_CHANNEL_PREFIX + request.id, null, [port2]);
    port1.start();

    const post = (message: HttpPortMessage): void => {
      try {
        port1.postMessage(message);
      } catch {
        /* 端口已关闭：放弃这条消息 */
      }
    };
    const finish = (): void => {
      this.live.delete(request.id);
      try {
        port1.close();
      } catch {
        /* 已关闭 */
      }
    };

    const run = async (): Promise<void> => {
      try {
        const init: RequestInit = {
          method: request.method ?? 'GET',
          headers: request.headers ?? {},
          signal: controller.signal,
        };
        if (request.body !== null && request.body !== undefined) init.body = request.body;
        const res = await net.fetch(request.url, init);
        const headerPairs: Array<[string, string]> = [];
        res.headers.forEach((value, key) => {
          headerPairs.push([key, value]);
        });
        post({
          type: 'head',
          status: res.status,
          statusText: res.statusText,
          headers: headerPairs,
        });
        if (res.body) {
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.length > 0) {
              post({ type: 'chunk', data: Buffer.from(value).toString('base64') });
            }
          }
        }
        post({ type: 'end' });
      } catch (err) {
        const aborted =
          controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
        if (aborted) {
          post({ type: 'error', name: 'AbortError', message: 'The operation was aborted' });
        } else {
          const message = err instanceof Error ? err.message : String(err);
          post({ type: 'error', name: 'Error', message: message.trim() || '网络请求失败' });
        }
      } finally {
        finish();
      }
    };
    void run();
  }

  /**
   * 中止某条请求（幂等）：只掐 controller，让 run() 的 catch 统一发 `{type:'error',name:'AbortError'}`
   * 并关端口 —— 这样渲染层拿到的正是 `DOMException('Aborted','AbortError')` 而不是莫名断流。
   */
  abort(id: string): void {
    const live = this.live.get(id);
    if (!live) return;
    try {
      live.controller.abort();
    } catch {
      /* 已中止 */
    }
  }

  /** 中止全部在途请求（窗口关闭 / 应用退出）。 */
  abortAll(): void {
    for (const id of [...this.live.keys()]) this.abort(id);
  }
}