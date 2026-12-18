/**
 * 运行期错误日志：可查、已脱敏、自动裁剪、可主动清空。
 *
 * 三件事：把错误记进内存数组（新的在前）→ 同步进 localStorage（键 ERROR_LOG_KEY）→
 * 供设置弹窗渲染 / 复制 / 清空。纯 TS、不依赖 DOM；node 下没有 localStorage 时退化为纯内存。
 * 不在模块加载时读 localStorage（由 initErrorLog() 显式调用），也不在这里碰任何 DOM。
 *
 * 存储失败（配额 / 隐私模式 / 禁用存储）一律静默忽略：日志是旁路观测，绝不能让写日志本身把主流程弄挂。
 *
 * 安全边界（已知，非穷举）：写入前做**模式化**脱敏（Bearer / Basic 认证头、sk- 长串、
 * api_key / apiKey 键值、URL 查询参数与 userinfo），只覆盖已知常见形态，不保证拦住所有凭据写法；
 * detail 里可能保留请求 URL 与本机堆栈路径。日志只写本机 localStorage，不回传、不上报。
 */

export interface LogEntry {
  t: number;
  scope: string;
  message: string;
  detail?: string;
}

export const ERROR_LOG_KEY = 'novel-dream:error-log:v1';
export const LOG_MAX_ENTRIES = 100;
export const LOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const LOG_DEDUPE_MS = 60_000;
export const LOG_MESSAGE_MAX = 500;
export const LOG_DETAIL_MAX = 2000;

/** 时间戳明显在未来（超过 1 天）视为脏数据丢弃。 */
const LOG_FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;
const REDACTED = '[已脱敏]';

/* ================= 脱敏 ================= */

/**
 * 把可能出现在错误文案 / 堆栈 / 地址里的凭据替换成 `[已脱敏]`。幂等（重复脱敏结果不变）。
 *
 * **仅覆盖已知形态的兜底，不保证穷尽所有凭据形态**（自定义头名、私钥正文、编码后的密钥等不保证命中）：
 * - `Authorization: Bearer <token>` / `Authorization: Basic <base64>`（Bearer / Basic 不区分大小写）
 * - `sk-` 开头的长串（OpenAI 风格密钥）
 * - `api_key` / `apiKey` / `apikey` 的 `=` / `:` / JSON 字符串值
 * - URL 查询参数 `?key=` / `&key=` / `&token=` / `&api_key=` / `&access_token=` / `&secret=`
 * - URL userinfo：`https://user:pass@host` → `https://[已脱敏]@host`（保留协议）
 */
export function redactSecrets(text: string): string {
  const s = String(text ?? '');
  if (!s) return s;
  return (
    s
      // Authorization: Bearer <token>
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, `Bearer ${REDACTED}`)
      // Authorization: Basic <base64>（保留原大小写与前缀）
      .replace(/\b(Authorization\s*:\s*Basic\s+)[^\s,;]+/gi, `$1${REDACTED}`)
      // URL userinfo：https://user:pass@host（保留协议；只认带冒号的 user:pass 形态）
      .replace(/(https?:\/\/)[^/@\s]+:[^/@\s]+@/gi, `$1${REDACTED}@`)
      // sk- 开头的长串（OpenAI 风格密钥）
      .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, REDACTED)
      // "apiKey": "..." / api_key='...'（键可带引号，值保留原引号）
      .replace(
        /\b(api[_-]?key|apikey)\b(["']?)(\s*[:=]\s*)(["'])(?:[^"'\\]|\\.)*\4/gi,
        `$1$2$3$4${REDACTED}$4`,
      )
      // api_key=... / apikey: ...（裸值，到空白 / 分隔符为止）
      // 不排除 ] ：已脱敏的值形如 [已脱敏]，排除它会让重复脱敏不幂等
      .replace(
        /\b(api[_-]?key|apikey)\b(["']?)(\s*[:=]\s*)([^\s"'&,;}]+)/gi,
        `$1$2$3${REDACTED}`,
      )
      // URL 查询参数：?key= / &token= / &api_key= ...
      .replace(
        /([?&](?:key|token|api[_-]?key|apikey|access[_-]?token|secret)=)([^&\s"'#]+)/gi,
        `$1${REDACTED}`,
      )
  );
}

/* ================= 纯函数 ================= */

function sanitizeEntry(entry: LogEntry): LogEntry {
  const out: LogEntry = {
    t: entry.t,
    scope: redactSecrets(entry.scope),
    // 先脱敏再截断：截断在前可能把密钥切成半截，反而绕过正则。
    message: redactSecrets(entry.message).slice(0, LOG_MESSAGE_MAX),
  };
  if (entry.detail) out.detail = redactSecrets(entry.detail).slice(0, LOG_DETAIL_MAX);
  return out;
}

/**
 * 解析 localStorage 里的原始 JSON：坏 JSON / 非数组 → []；逐条校验字段类型；
 * 丢弃超过 LOG_MAX_AGE_MS 或明显在未来的条目；按 t 降序取最新 LOG_MAX_ENTRIES 条；脱敏 + 截断。
 */
export function parseStoredEntries(raw: string | null, now: number): LogEntry[] {
  if (typeof raw !== 'string' || !raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const kept: LogEntry[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const t = rec['t'];
    if (typeof t !== 'number' || !Number.isFinite(t)) continue;
    if (now - t > LOG_MAX_AGE_MS) continue;
    if (t - now > LOG_FUTURE_TOLERANCE_MS) continue;
    const scope = rec['scope'];
    const message = rec['message'];
    if (typeof scope !== 'string' || typeof message !== 'string') continue;
    const detail = rec['detail'];
    const entry: LogEntry = { t, scope, message };
    if (typeof detail === 'string' && detail) entry.detail = detail;
    kept.push(sanitizeEntry(entry));
  }
  kept.sort((a, b) => b.t - a.t);
  return kept.slice(0, LOG_MAX_ENTRIES);
}

/**
 * 追加一条（不修改入参数组，返回新数组、新的在前）。
 * 同一 scope + message 且最新同类条目距 now < LOG_DEDUPE_MS 时直接返回原数组（去重）。
 */
export function appendEntry(
  entries: LogEntry[],
  entry: Omit<LogEntry, 't'>,
  now: number,
): LogEntry[] {
  const draft: LogEntry = { t: now, scope: entry.scope, message: entry.message };
  if (entry.detail) draft.detail = entry.detail;
  const fresh = sanitizeEntry(draft);

  let latestSame = -Infinity;
  for (const e of entries) {
    if (e.scope === fresh.scope && e.message === fresh.message && e.t > latestSame) latestSame = e.t;
  }
  // 60s 内重复的同一错误（例如 800ms 一次的持久化失败）只留第一条，避免刷屏
  if (now - latestSame < LOG_DEDUPE_MS) return entries;

  const next = [fresh, ...entries];
  next.sort((a, b) => b.t - a.t);
  return next.slice(0, LOG_MAX_ENTRIES);
}

/** 本地时间 `YYYY-MM-DD HH:mm:ss`。 */
export function formatLogTime(t: number): string {
  const d = new Date(t);
  const pad = (n: number): string => (n < 10 ? '0' + n : String(n));
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

/** 每条形如 `2026-12-17 16:32:05 [model.fetch] message`；有 detail 时下一行缩进两格输出。 */
export function formatLogText(entries: readonly LogEntry[]): string {
  if (!entries.length) return '';
  return entries
    .map((e) => {
      const head = `${formatLogTime(e.t)} [${e.scope}] ${e.message}`;
      if (!e.detail) return head;
      const indented = e.detail
        .split('\n')
        .map((line) => '  ' + line)
        .join('\n');
      return `${head}\n${indented}`;
    })
    .join('\n');
}

/* ================= 单例运行时（localStorage 全 try/catch，缺失则纯内存） ================= */

let entries: LogEntry[] = [];

function getStorage(): Storage | null {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (!ls || typeof ls.getItem !== 'function') return null;
    return ls;
  } catch {
    return null;
  }
}

function loadRaw(): string | null {
  const ls = getStorage();
  if (!ls) return null;
  try {
    return ls.getItem(ERROR_LOG_KEY);
  } catch {
    return null;
  }
}

function saveRaw(text: string): void {
  const ls = getStorage();
  if (!ls) return;
  try {
    ls.setItem(ERROR_LOG_KEY, text);
  } catch {
    // 配额满 / 隐私模式：退化为纯内存，不抛
  }
}

function removeRaw(): void {
  const ls = getStorage();
  if (!ls) return;
  try {
    ls.removeItem(ERROR_LOG_KEY);
  } catch {
    // 忽略
  }
}

/**
 * 从 localStorage 载入并裁剪；裁剪过（内容不是规范值）就写回。
 *
 * 没有 localStorage（node / 禁用存储 / 隐私模式）时直接返回、**不动内存数组**：
 * main.js 与 app.js 启动时各调一次，内存本就是唯一真源，重复调用绝不能把 boot 期已记录的条目清掉。
 * 存储可用时每次都按盘上数据重新载入（`raw === null` 表示键不存在 → 视为空日志）。
 */
export function initErrorLog(): void {
  if (!getStorage()) return;
  const raw = loadRaw();
  if (raw === null) {
    entries = [];
    return;
  }
  const parsed = parseStoredEntries(raw, Date.now());
  entries = parsed;
  let canonical: string;
  try {
    canonical = JSON.stringify(parsed);
  } catch {
    return;
  }
  if (canonical !== raw) saveRaw(canonical);
}

function errorName(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'name' in err) {
    const name = (err as { name?: unknown }).name;
    return typeof name === 'string' ? name : undefined;
  }
  return undefined;
}

/** 记录一条错误。AbortError（用户主动取消）不入库；Error 取 `${name}: ${message}` + stack，其余取 String(err)。 */
export function recordError(scope: string, err: unknown, extra?: string): void {
  if (errorName(err) === 'AbortError') return;

  let message: string;
  let detail: string | undefined;
  const errLike =
    err instanceof Error ||
    (err !== null &&
      typeof err === 'object' &&
      typeof (err as { message?: unknown }).message === 'string' &&
      typeof (err as { name?: unknown }).name === 'string');

  if (errLike) {
    const e = err as { name: string; message: string; stack?: unknown };
    message = `${e.name || 'Error'}: ${e.message}`;
    if (typeof e.stack === 'string' && e.stack) detail = e.stack;
  } else {
    message = String(err);
  }

  const parts: string[] = [];
  if (detail) parts.push(detail);
  if (extra) parts.push(String(extra));
  recordMessage(scope, message, parts.length ? parts.join('\n') : undefined);
}

/** 记录一条自定义消息（scope 为功能域，如 model.generate / persist.local）。 */
export function recordMessage(scope: string, message: string, detail?: string): void {
  const next = appendEntry(
    entries,
    {
      scope: String(scope ?? ''),
      message: String(message ?? ''),
      ...(detail ? { detail: String(detail) } : {}),
    },
    Date.now(),
  );
  if (next === entries) return; // 60s 内重复 → 不写盘
  entries = next;
  saveRaw(JSON.stringify(entries));
}

export function getErrorLog(): readonly LogEntry[] {
  return entries;
}

export function getErrorLogText(): string {
  return formatLogText(entries);
}

/** 主动清空：内存与 localStorage 键一并移除。 */
export function clearErrorLog(): void {
  entries = [];
  removeRaw();
}
