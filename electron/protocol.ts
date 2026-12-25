/**
 * 自定义协议 `app://novel/` —— 承载 `apps/dream-shell/dist` 的静态站点。
 *
 * 为什么不用 `file://`：file 协议下 origin 是 `null`，`fetch` / `localStorage` 跨区、
 * CSP 的 `'self'` 无意义；自定义标准 scheme 有稳定 origin（`app://novel`），
 * `'self'` 才真正约束到本应用自己的脚本与样式。
 *
 * 安全边界：
 * - 根目录固定（`apps/dream-shell/dist`），请求路径先 `decodeURIComponent` 再规范化，
 *   任何解析后逃出根目录的路径（`..` / 绝对路径 / NUL）→ 403；
 * - 目录请求回落到 `index.html`；未知路径 404，不回显任何文件系统信息；
 * - **每个响应都带 CSP 头**（HTML 内联脚本用 sha256 白名单，不放开 `'unsafe-inline'`）；
 * - 只接受 GET / HEAD（其它方法 405）。
 *
 * dev 模式（`ELECTRON_DEV_URL` 设了时）：`index.html` 直接从 Vite dev server 取，
 * CSP 换成允许 `'unsafe-inline' 'unsafe-eval'` 与 HMR websocket 的宽松版本 ——
 * 只在显式设置环境变量时启用，生产包不设该变量，走的就是严格票据。
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 协议名与主机名：完整 origin 为 `app://novel`。 */
export const APP_SCHEME = 'app';
export const APP_HOST = 'novel';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
export const APP_INDEX_URL = `${APP_ORIGIN}/index.html`;

/**
 * index.html 内联脚本（首屏定主题）的 sha256。
 * 改动 apps/dream-shell/index.html 的那段内联脚本就必须同步改这里，否则 CSP 会拦截它。
 */
export const INLINE_SCRIPT_SHA256 = 'sha256-xhshhUQ2nPjhh+st/YpNx2mCBGVoWcuqYXtQjwKC4Y8=';

/** 生产 CSP：不允许 inline script（只认上面那一条 sha256）、不允许 eval、不允许外连 iframe。 */
export const PROD_CSP = [
  "default-src 'none'",
  `script-src 'self' '${INLINE_SCRIPT_SHA256}'`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self' https: http://127.0.0.1:* http://localhost:*",
  "base-uri 'none'",
  "frame-src 'none'",
  "object-src 'none'",
].join('; ');

/** dev CSP：Vite 的 HMR 需要 eval 与 ws。只在 ELECTRON_DEV_URL 存在时用。 */
export const DEV_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self' https: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:5173",
  "base-uri 'none'",
  "frame-src 'none'",
  "object-src 'none'",
].join('; ');

/** 扩展名 → MIME（只列用得到的；查不到用 octet-stream）。 */
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export function mimeTypeFor(pathname: string): string {
  const lower = pathname.toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  return MIME_TYPES[lower.slice(dot)] ?? 'application/octet-stream';
}

/**
 * 把 `app://novel/<path>` 的 pathname 映射到根目录内的绝对路径。
 * 越界（`..` / 规范化后不在根内 / 非法编码）返回 null。
 */
export function resolveDistPath(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  // 去掉前导斜杠；空路径 → index.html
  const rel = decoded.replace(/^\/+/, '') || 'index.html';
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, normalize(rel));
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) return null;
  return target;
}

/** 构造静态文件响应（含 CSP 与 `X-Content-Type-Options`）。 */
export function buildFileResponse(
  distRoot: string,
  pathname: string,
  options: { csp?: string; method?: string } = {},
): Response {
  const csp = options.csp ?? PROD_CSP;
  const method = (options.method ?? 'GET').toUpperCase();
  const baseHeaders: Record<string, string> = {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: baseHeaders });
  }
  const target = resolveDistPath(distRoot, pathname);
  if (!target) {
    return new Response('Forbidden', { status: 403, headers: baseHeaders });
  }

  let filePath = target;
  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    // 目录（含 `/`）→ index.html；不存在的路径 → 404（不做 SPA 通配回落）
    const candidate = join(target, 'index.html');
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      filePath = candidate;
    } else {
      return new Response('Not Found', { status: 404, headers: baseHeaders });
    }
  }

  const body = readFileSync(filePath);
  const headers: Record<string, string> = {
    ...baseHeaders,
    'Content-Type': mimeTypeFor(filePath),
    'Cache-Control': 'no-cache',
  };
  return new Response(method === 'HEAD' ? null : body, { status: 200, headers });
}

/** 协议 handler：把 `app://novel/...` 的请求交给 buildFileResponse。 */
export function createAppProtocolHandler(options: { distRoot: string; devCsp?: boolean }): (request: Request) => Response {
  return (request: Request): Response => {
    let pathname = '/';
    try {
      const parsed = new URL(request.url);
      if (parsed.protocol !== `${APP_SCHEME}:` || parsed.host !== APP_HOST) {
        return new Response('Forbidden', { status: 403, headers: { 'X-Content-Type-Options': 'nosniff' } });
      }
      pathname = parsed.pathname;
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    return buildFileResponse(options.distRoot, pathname, {
      csp: options.devCsp ? DEV_CSP : PROD_CSP,
      method: request.method,
    });
  };
}

/** 本地文件路径 → file:// URL（测试 / 诊断用）。 */
export function fileUrlFor(path: string): string {
  return pathToFileURL(path).href;
}