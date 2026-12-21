/**
 * 「续写」的纯逻辑（零 DOM、零副作用，可在 node/vitest 下直接单测）。
 *
 * 核心模型（设计规范 D2/D3）：**续写只增不改**。
 * 所有续写入口（段尾 pill / ⌘↵ / 选区工具条 / 空段）最终都归一到同一个写入点 `at`
 * （段内字符偏移），产出写入公式恒为：
 *
 *   applyContinuation(before, at, cand) === before.slice(0, at) + cand + before.slice(at)
 *
 * - 「段尾续写」只是 `at === before.length` 的特例；
 * - 「选区续写」只是 `at = 选区.to` 的入口（永不替换选区）；
 * - `at === 0` 且段非空不是锚点（没有上文，也不做"前插"）→ 给指引文案。
 *
 * 本模块只负责「算」：锚点解析、请求拼装、输出清洗、去重复前缀、徽标文案。
 * 页面交互（ghost / 超时 / 回退）在 app.js。
 */

/** 锚点解析失败时的原因码（调用方据此选文案）。 */
export type AnchorErrorCode = 'need-first-line' | 'at-start' | 'no-context';

/** 锚点解析结果：成功给出写入点 + 给模型的上下文；失败给出原因码。 */
export type AnchorResolution =
  | { ok: true; at: number; context: string }
  | { ok: false; code: AnchorErrorCode };

export interface AnchorInput {
  /** 锚点段当前全文（paraText，不含 ghost）。 */
  before: string;
  /** 期望写入点（字符偏移）；null/undefined 表示段尾。 */
  at?: number | null;
  /** 前文段落文本，近 → 远（最多取 4 段）。 */
  prevTexts?: readonly string[];
}

/** 续写来源：model = 真实模型；template = 无可用模型/失败时的本地草稿（必须灰 + 标）。 */
export type GhostSource = 'model' | 'template';

/** 续写上下文（给模型的"锚点前文"）的软目标长度：少于它就用前一段补。 */
const CONTEXT_TARGET = 240;
/** 上下文的硬上限（超长保留尾部）。 */
const CONTEXT_MAX = 600;
/** 前文最多回看几段。 */
const PREV_LIMIT = 4;
/** 单次续写的输出字数上限（与 cleanContinuation 默认值一致）。 */
export const CONTINUATION_MAX_CHARS = 360;

/** 锚点前文的最大长度：小于它时向前补段落。 */
export const CONTEXT_TARGET_CHARS = CONTEXT_TARGET;
/** 上下文硬上限。 */
export const CONTEXT_MAX_CHARS = CONTEXT_MAX;

/**
 * 把候选文本写回原文：只增不改，原文逐字保留。
 * `applyContinuation(before, at, cand).slice(0, at) === before.slice(0, at)`
 * 且 `applyContinuation(before, at, cand).slice(at + cand.length) === before.slice(at)`。
 */
export function applyContinuation(before: string, at: number, cand: string): string {
  const src = String(before ?? '');
  const pos = clampOffset(at, src.length);
  return src.slice(0, pos) + String(cand ?? '') + src.slice(pos);
}

function clampOffset(at: unknown, len: number): number {
  if (at === null || at === undefined) return len;
  const n = Number(at);
  if (!Number.isFinite(n)) return len;
  return Math.max(0, Math.min(len, Math.floor(n)));
}

/** 前文段落清洗：去空、去空白、最多 4 段（保持近 → 远的原顺序）。 */
function cleanPrevs(prevTexts: readonly string[] | undefined): string[] {
  if (!prevTexts || !prevTexts.length) return [];
  const out: string[] = [];
  for (const raw of prevTexts) {
    const t = String(raw ?? '').trim();
    if (t) out.push(t);
    if (out.length >= PREV_LIMIT) break;
  }
  return out;
}

/**
 * 把前文段落（近 → 远）逐段补到 `prefix` 前面，直到总长达到 `target`。
 * 因为 prevTexts 是「近 → 远」，逐次前置即可得到正确的时间顺序（远 … 近 + 本段前文）。
 */
function prependPrev(prefix: string, prevs: string[], target: number): string {
  let ctx = prefix;
  for (const p of prevs) {
    if (ctx.length >= target) break;
    ctx = ctx ? p + '\n' + ctx : p;
  }
  return ctx;
}

/**
 * 解析续写锚点。
 *
 * - 空段：`at` 归零；上下文 = 前文段落拼起来的末尾 ≤240 字；
 *   没有前文 → `need-first-line`（「先写一句开头，续写才接得上」）。
 * - 非空段且 `at === 0` → `at-start`（「光标在句首…」）——段首之前不算锚点。
 * - 其余：`context = before.slice(0, at)`；不足 240 字时用前文段落补到 240；
 *   总长 ≤600（保留尾部）；全是空白 → `no-context`。
 */
export function resolveAnchor(input: AnchorInput): AnchorResolution {
  const before = String(input.before ?? '');
  const len = before.length;
  const at = clampOffset(input.at, len);
  const prevs = cleanPrevs(input.prevTexts);

  if (len === 0) {
    if (!prevs.length) return { ok: false, code: 'need-first-line' };
    let ctx = prependPrev('', prevs, CONTEXT_TARGET);
    if (ctx.length > CONTEXT_TARGET) ctx = ctx.slice(ctx.length - CONTEXT_TARGET);
    if (ctx.trim() === '') return { ok: false, code: 'no-context' };
    return { ok: true, at: 0, context: ctx };
  }

  if (at === 0) return { ok: false, code: 'at-start' };

  const prefix = before.slice(0, at);
  let ctx = prefix.length < CONTEXT_TARGET ? prependPrev(prefix, prevs, CONTEXT_TARGET) : prefix;
  if (ctx.length > CONTEXT_MAX) ctx = ctx.slice(ctx.length - CONTEXT_MAX);
  if (ctx.trim() === '') return { ok: false, code: 'no-context' };
  return { ok: true, at, context: ctx };
}

/**
 * 清洗模型/模板返回的续写文本：去 `\r`、去换行拼接、去首尾引号、压缩空格、
 * 按码点截断到 `maxChars`（默认 360，避免 surrogate pair 被截半）。
 * 规则沿用旧 app.js 的 cleanContinuation，只把截断长度参数化。
 */
export function cleanContinuation(text: string, maxChars: number = CONTINUATION_MAX_CHARS): string {
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : CONTINUATION_MAX_CHARS;
  let s = String(text ?? '').replace(/\r/g, '').trim();
  s = s.replace(/\s*\n+\s*/g, '');
  s = s.replace(/^[「『“"'《]+/, '').replace(/[」』”"'》]+$/, '');
  s = s.replace(/[ \t]{2,}/g, ' ');
  return Array.from(s).slice(0, limit).join('');
}

/**
 * 去掉模型"复述原文"的重复前缀：候选开头若与 `before` 的 `at` 前 6–24 字相同，
 * 就把它裁掉（只裁一次，取最长命中）。`at < 6` 或没命中原样返回。
 */
export function stripRepeatedPrefix(candidate: string, before: string, at: number): string {
  const cand = String(candidate ?? '');
  const src = String(before ?? '');
  const pos = clampOffset(at, src.length);
  const maxK = Math.min(24, cand.length, pos);
  for (let k = maxK; k >= 6; k--) {
    if (src.slice(pos - k, pos) === cand.slice(0, k)) {
      return cand.slice(k).replace(/^\s+/, '');
    }
  }
  return cand;
}

/** 续写请求体（与 GenerateRequest 对齐的最小集；零依赖、便于断言）。 */
export interface ContinuationRequest {
  messages: { role: 'system' | 'user'; content: string }[];
  temperature: number;
  maxTokens: number;
}

/** 续写的系统提示词：只接写、不解释、不重复原文、不换段。 */
export const CONTINUATION_SYSTEM_PROMPT =
  '你是中文小说写作助手。请紧接给出的正文继续往下写，只输出续写的正文，不要解释、不要重复原文、不要加引号或标题，不要另起一段，最多 300 字。';

/** 拼装续写请求：`context` 是锚点前文（≤600 字，由 resolveAnchor 给出）。 */
export function buildContinuationRequest(context: string): ContinuationRequest {
  return {
    messages: [
      { role: 'system', content: CONTINUATION_SYSTEM_PROMPT },
      { role: 'user', content: String(context ?? '') },
    ],
    temperature: 0.9,
    maxTokens: 420,
  };
}

/**
 * ghost 徽标文案：
 * - 模板来源必带「本地草稿」（四色来源协议：灰=模板，不能冒充 AI）；
 * - 多候选时追加 `i/n` 序号；模型来源单候选没有徽标。
 */
export function ghostBadgeText(source: GhostSource, idx: number, total: number): string {
  const many = total > 1;
  const seq = many ? `${idx + 1}/${total}` : '';
  if (source === 'template') return many ? `本地草稿 ${seq}` : '本地草稿';
  return seq;
}