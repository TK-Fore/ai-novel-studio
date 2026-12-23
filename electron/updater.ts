/**
 * 自动更新（主进程侧）—— 检查 GitHub Releases 的 `latest.json`，比较版本，返回可用更新。
 *
 * 与旧 `tauri-plugin-updater` 的差别（E5 起）：
 * - 不再下载并静默安装（没有签名信任根，也不做后台替换安装）；只**发现**新版本，
 *   由用户点「立即更新」→ 主进程 `shell.openExternal` 打开 Releases 下载页，手动安装。
 * - latest.json 的字段兼容两种形状：Tauri 的 `{version, notes, pub_date, platforms{…{url,signature}}}`
 *   与扁平的 `{version, notes?, url?, downloadUrl?, sha256?}`；解析失败 / 字段缺失都当作「无更新」而不是崩。
 *
 * 安全：
 * - 只请求固定 URL（`https://github.com/TK-Fore/ai-novel-studio/releases/latest/download/latest.json`）；
 * - `openDownload()` 零参数，目标由主进程自拼（或最近的 check 结果，仍需过白名单前缀）；
 * - `shell.openExternal` 只放行 `https://github.com/TK-Fore/ai-novel-studio/` 前缀的链接；
 * - 请求带 15 秒超时（`AbortSignal.timeout`），失败向上抛给渲染层的状态机落 `error`。
 */

import { app, net, shell } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LATEST_JSON_URL =
  'https://github.com/TK-Fore/ai-novel-studio/releases/latest/download/latest.json';

/** 打开下载页时允许的外链前缀（只放行本仓库 Releases）。 */
export const ALLOWED_DOWNLOAD_PREFIX = 'https://github.com/TK-Fore/ai-novel-studio/';

/** 默认下载页（拿不到 latest.json 的 url 时用）。 */
export const DEFAULT_DOWNLOAD_URL = 'https://github.com/TK-Fore/ai-novel-studio/releases/latest';

/** 检查更新的超时（毫秒）。 */
export const CHECK_TIMEOUT_MS = 15_000;

/** `check()` 的返回：有更新给出新版本，无更新为 null。 */
export interface UpdateInfo {
  version: string;
  notes: string;
  url: string;
  sha256: string;
}

/** 朴素 semver 解析：`v?1.2.3[-prerelease][+build]` → [major, minor, patch]；不合法返回 null。 */
export function parseVersion(raw: string): [number, number, number] | null {
  const s = typeof raw === 'string' ? raw.trim().replace(/^v/i, '') : '';
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(s);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** a 是否比 b 新（解析不出的一方视为 0.0.0）。 */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = parseVersion(candidate) ?? [0, 0, 0];
  const b = parseVersion(current) ?? [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return false;
}

/** 只放行本仓库 Releases 前缀的 https 链接。 */
export function isAllowedDownloadUrl(url: string): boolean {
  return typeof url === 'string' && url.startsWith(ALLOWED_DOWNLOAD_PREFIX);
}

/** latest.json 的解析结果（容忍多种字段命名）。 */
export function parseLatestJson(payload: unknown): {
  version: string;
  notes: string;
  url: string;
  sha256: string;
} | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const obj = payload as Record<string, unknown>;
  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  if (!version) return null;
  const notes =
    typeof obj.notes === 'string' ? obj.notes : typeof obj.body === 'string' ? obj.body : '';
  let url =
    typeof obj.url === 'string'
      ? obj.url
      : typeof obj.downloadUrl === 'string'
        ? obj.downloadUrl
        : '';
  if (!url && obj.platforms && typeof obj.platforms === 'object') {
    const platforms = obj.platforms as Record<string, unknown>;
    const plat = process.platform === 'darwin' ? `darwin-${process.arch}` : `${process.platform}-${process.arch}`;
    const entry = platforms[plat] ?? platforms[`darwin-${process.arch}`] ?? Object.values(platforms)[0];
    if (entry && typeof entry === 'object') {
      const e = entry as { url?: unknown; signature?: unknown };
      if (typeof e.url === 'string') url = e.url;
    }
  }
  const sha256 = typeof obj.sha256 === 'string' ? obj.sha256 : '';
  return { version, notes, url, sha256 };
}

let lastDownloadUrl = '';

/** 记录最近一次 check 给出的下载地址（仍需白名单校验）。 */
export function rememberDownloadUrl(url: string | null): void {
  lastDownloadUrl = typeof url === 'string' && isAllowedDownloadUrl(url) ? url : '';
}

/**
 * 读根 package.json 的 version（应用版本）。
 *
 * 为什么不直接用 `app.getVersion()`：开发态 `electron electron/dist/main.cjs` 下
 * `app.getAppPath()` = `<repo>/electron/dist`（那里没有 package.json），`app.getVersion()`
 * 会回退成 Electron 自己的版本号（45.8.2）。打包后两者一致（extraMetadata 只改 main，
 * version 仍来自根 package.json），所以统一以 package.json 为准、app.getVersion() 兜底。
 */
export function appVersion(): string {
  const candidates = [
    join(app.getAppPath(), 'package.json'),
    join(app.getAppPath(), '..', '..', 'package.json'),
    join(process.cwd(), 'package.json'),
  ];
  for (const file of candidates) {
    try {
      if (!existsSync(file)) continue;
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; name?: unknown };
      if (typeof parsed.version === 'string' && parsed.version.trim()) return parsed.version.trim();
    } catch {
      /* 坏文件：试下一个候选 */
    }
  }
  try {
    return app.getVersion();
  } catch {
    return '0.0.0';
  }
}

/** 取当前应用版本。 */
export function currentVersion(): string {
  return appVersion();
}

/** 检查更新：有新版本返回信息，没有返回 null；网络 / 解析失败抛错。 */
export async function checkForUpdate(options: { timeoutMs?: number } = {}): Promise<UpdateInfo | null> {
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  const res = await net.fetch(LATEST_JSON_URL, {
    method: 'GET',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`检查更新失败：HTTP ${res.status}`);
  const payload: unknown = await res.json();
  const parsed = parseLatestJson(payload);
  if (!parsed) throw new Error('检查更新失败：latest.json 缺少 version 字段');
  if (!isNewerVersion(parsed.version, currentVersion())) return null;
  const url = isAllowedDownloadUrl(parsed.url) ? parsed.url : DEFAULT_DOWNLOAD_URL;
  rememberDownloadUrl(url);
  return { version: parsed.version, notes: parsed.notes, url, sha256: parsed.sha256 };
}

/** 打开下载页（零参数：目标由主进程决定，不接受渲染层传入 URL）。 */
export async function openDownload(): Promise<void> {
  const target = isAllowedDownloadUrl(lastDownloadUrl) ? lastDownloadUrl : DEFAULT_DOWNLOAD_URL;
  await shell.openExternal(target);
}