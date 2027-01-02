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
 * 本模块分两层：
 *   - 上半部分「算」：锚点解析、请求拼装、输出清洗、去重复前缀、徽标文案、写法约束（P1）；
 *   - 下半部分「用例」：prepareContinuation / requestContinuation / commitContinuation / recordChoice
 *     （IO 一律经 ports 注入，零 DOM 零 IO）。
 * 页面交互（ghost / 超时 / 回退）在 app.js 与 src/ui/features/continuation。
 */

import type {
  DocView,
  DocWriter,
  ModelPort,
  ReplaceParaErrorCode,
  StyleCardRepo,
} from './ports.js';
import type { ChoiceAnchor, ChoiceKind, ChoiceMeta } from './style/types.js';
import { makeChoiceEvent } from './style/events.js';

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

/** 文风卡规则的 prompt 行输入（S5a：`开启` 的规则才传进来）。 */
export interface StyleCardPromptRule {
  kind: string;
  text: string;
}

/**
 * 文风卡开关行（S5a）：把「开着」的规则拼成 user 消息尾部一行：
 *   `\n【文风卡】禁止：别写「仿佛」；鼓励：多写短句`
 * 顺序随入参（卡上固定 禁止→风险→鼓励）；单条 ≤40 字、整行 ≤240 字；空 → 空串（保持请求逐字节不变）。
 */
export function styleCardPromptLines(rules?: readonly StyleCardPromptRule[] | null): string {
  if (!rules || !rules.length) return '';
  const label: Record<string, string> = { ban: '禁止', risk: '风险', boost: '鼓励' };
  const parts: string[] = [];
  let total = 0;
  for (const r of rules) {
    const kind = label[String(r?.kind ?? '')] ?? '';
    const text = String(r?.text ?? '').trim().replace(/\s*\n+\s*/g, ' ').slice(0, 40);
    if (!kind || !text) continue;
    const piece = `${kind}：${text}`;
    if (total + piece.length > 240) break;
    total += piece.length + 1;
    parts.push(piece);
  }
  return parts.length ? `\n【文风卡】${parts.join('；')}` : '';
}

/* ======================= P1：写法约束（style） ======================= */

/**
 * 写法约束选择器（§4）的可选字段。**默认全部为空 = 不加任何约束**。
 * 「保持接续」「跟原文」= 不约束，UI 不会把它们写进这里。
 */
export interface ContinuationStyle {
  /** 意图（§4.2）：对话 / 动作 / 心理 / 景物 / 转场 / 收束 / 留钩。 */
  intent?: string;
  /** 口吻（§4.2）：更冷 / 更热 / 多对话。 */
  tone?: string;
  /** 去 AI 味（§4.2）。 */
  deai?: boolean;
  /** 自由指令（§4.2，≤80 字）。 */
  extra?: string;
}

/**
 * 把 style 落成 prompt 的尾部两行（§4.5）：
 *   `\n【写法】意图：心理；口吻：更冷；去 AI 味：是`
 *   `\n【要求】<自由指令>`
 * 没有可写的内容 → 返回空串（调用方据此保持 P0 逐字节一致）。
 */
export function stylePromptLines(style?: ContinuationStyle | null): string {
  if (!style) return '';
  const parts: string[] = [];
  const intent = String(style.intent ?? '').trim();
  const tone = String(style.tone ?? '').trim();
  if (intent) parts.push(`意图：${intent}`);
  if (tone) parts.push(`口吻：${tone}`);
  if (style.deai) parts.push('去 AI 味：是');
  let out = parts.length ? `\n【写法】${parts.join('；')}` : '';
  const extra = String(style.extra ?? '').trim().replace(/\s*\n+\s*/g, ' ').slice(0, 80);
  if (extra) out += `\n【要求】${extra}`;
  return out;
}

/** 多段续写的 system 提示词（n 由调用方拼入）。 */
export function multiParagraphSystemPrompt(n: number): string {
  const count = Math.max(2, Math.min(3, Math.floor(Number(n) || 2)));
  return `你是中文小说写作助手。请紧接给出的正文继续往下写，用空行分成恰好 ${count} 段，只输出续写的正文，不要编号、不要标题、不要解释、不要重复原文、不要加引号。`;
}

/**
 * 拼装「连写 n 段」的请求（P1-2）：
 * - system 要求用空行分成恰好 n 段；
 * - user = 上下文 +（可选）【写法】/【要求】行（格式同 §4.5）；
 * - maxTokens = n * 420。
 */
export function buildMultiParagraphRequest(
  context: string,
  n: number,
  style?: ContinuationStyle | null,
  cardRules?: readonly StyleCardPromptRule[] | null,
): ContinuationRequest {
  const count = Math.max(2, Math.min(3, Math.floor(Number(n) || 2)));
  return {
    messages: [
      { role: 'system', content: multiParagraphSystemPrompt(count) },
      { role: 'user', content: String(context ?? '') + stylePromptLines(style) + styleCardPromptLines(cardRules) },
    ],
    temperature: 0.9,
    maxTokens: count * 420,
  };
}

/** 段落编号前缀（`1. ` / `1、` / `第 1 段：` / `方案 1：` 等）——解析时剥掉。 */
const PARAGRAPH_NUMBER_RE = /^(?:(?:\d+|[一二三四五六七八九十]+)\s*[.、)）]\s*|第\s*(?:\d+|[一二三四五六七八九十]+)\s*段\s*[:：]?\s*|方案\s*\d+\s*[:：]?\s*)/;
/** 模型回显的元信息行（【写法】/【要求】/意图：…）——整段丢弃。 */
const META_LINE_RE = /^(?:【(?:写法|要求|意图|口吻|风格|指令)】|(?:意图|口吻|去\s*AI\s*味|要求)\s*[:：])/;

/** 单段清洗：去编号、去首尾引号、压缩空白（不动段内换行为空格）。 */
function cleanParagraph(raw: string): string {
  let s = String(raw ?? '').replace(/\r/g, '').trim();
  s = s.replace(/\n+/g, ' ').replace(/[ \t]{2,}/g, ' ');
  s = s.replace(PARAGRAPH_NUMBER_RE, '');
  s = s.replace(/^[「『“"'《]+/, '').replace(/[」』”"'》]+$/, '');
  return s.trim();
}

/**
 * 解析「连写 n 段」的模型输出（P1-2）：
 * 按空行切段 → 去编号/引号 → 去空 → 丢掉元信息行 → 取前 n 段；不足 n 按实际；全空返回 []。
 * 模型若没用空行（只换行一次）→ 退化为按单个换行切（每行一段），避免整坨塞进一段。
 */
export function parseParagraphs(text: string, n: number): string[] {
  const limit = Math.max(1, Math.floor(Number(n) || 1));
  const src = String(text ?? '').replace(/\r/g, '').trim();
  if (!src) return [];
  let chunks = src.split(/\n\s*\n+/);
  if (chunks.length < 2) chunks = src.split(/\n+/);
  const out: string[] = [];
  for (const chunk of chunks) {
    if (META_LINE_RE.test(chunk.trim())) continue;
    const p = cleanParagraph(chunk);
    if (p && !META_LINE_RE.test(p)) out.push(p);
    if (out.length >= limit) break;
  }
  return out;
}

/** 离线/模板用的多段草稿池（2 个方案，每方案按 n 取前 n 段）。 */
const MULTI_POOL_A = [
  '门缝里透出一线冷光，落在他的鞋尖上。',
  '他下意识屏住呼吸，听见自己的心跳声。',
  '远处传来拖椅子的声音，一下，又一下。',
];
const MULTI_POOL_B = [
  '他停了一下，还是把手伸了过去。',
  '指尖触到一片冰凉，像碰到了水。',
  '身后有人轻轻叫了一声他的名字。',
];

/**
 * 无模型/离线时的「连写 n 段」方案（P1-2）：返回 2 个方案，每方案 n 段。
 * 纯模板，来源必须标 `template`（灰 + 「本地草稿」），不得冒充 AI 写入。
 */
export function ghostMultiCandidates(base: string, n: number): string[][] {
  const count = Math.max(2, Math.min(3, Math.floor(Number(n) || 2)));
  void base;
  return [MULTI_POOL_A.slice(0, count), MULTI_POOL_B.slice(0, count)];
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

/* ===================== E3：续写用例（prepare / request / commit / recordChoice） =====================
 *
 * 分工：本文件上半部分是「算」（纯函数），下半部分是四个用例 —— 它们把 IO 都收成注入的端口
 * （DocReader / DocWriter / ModelPort / StyleCardRepo），自身仍然零 DOM、零 IO、零 Node 依赖。
 * 依赖方向：ui → usecase（这里）→ ports；**usecase 不反向 import apps/**。
 */

/** 单段续写的本地草稿（无模型 / 模型失败兜底；纯模板，来源必须标 template）。 */
export const CONTINUATION_TEMPLATE_SINGLE = '空气忽然安静下来，像有人按下了暂停。';

/* ===================== T5：续写到下一节点（§13.5 B · mode:'to-next-node'） =====================
 *
 * 口径：
 *  - 从当前写作节点写到下一个 `planned` 节点（`skipped` 跳过）；
 *  - 写到该节点落地就停，不自动跨到下一个；草稿逐节点确认；
 *  - 没有下一个 planned / 计划到头 → 给文案（调用方据此 toast，不发请求）；
 *  - 上下文 = 当前节点上下文 + 下一个 planned 节点的 beat（方向，不强制）+ 已落地摘要。
 *  - 不新增锚点错误码；`mode` 缺省 = 'continue'（既有行为逐字节不变）。
 */

/** 续写模式：`continue` 默认续一段；`to-next-node` 写到下一节点（逐节点确认、落地即停）。 */
export type ContinuationMode = 'continue' | 'to-next-node';

/** 下一个节点的计划（方向提示，不是硬约束）。 */
export interface NextNodePlan {
  /** 节点编号（`N3`）或章号文案 */
  label?: string;
  /** 一句话走向 */
  beat?: string;
  /** 计划态才有：何时/何地/钩子 */
  plan?: { when?: string; where?: string; hook?: string } | null;
}

export const TO_NEXT_NODE_COPY = {
  /** 写到下一节点后的提示（§7 文案表）。 */
  done: (label: string): string => `这一段写到 ${label} 了。往下写，停在这一步等你。`,
  /** 下一个节点还没定走向。 */
  noPlan: '下一个节点还没定走向。先一句话写个打算，再写。',
  /** 计划到头。 */
  atEnd: '计划就到这里。要接着写，先补下一个节点。',
  /** 模式标题。 */
  title: '写到下一节点',
} as const;

/**
 * 把「下一个 planned 节点」拼成 prompt 行（非空才拼；没有 → 空串，保持默认请求逐字节一致）。
 * 输出：`\n【下一节点】N8 他推开门（方向，不是硬约束）` + 可选 ` 场景：…` / ` 钩子：…`
 */
export function nextNodePromptLines(next?: NextNodePlan | null): string {
  if (!next) return '';
  const beat = String(next.beat ?? '').trim();
  const label = String(next.label ?? '').trim();
  if (!beat && !label) return '';
  const parts: string[] = [];
  if (label) parts.push(label);
  if (beat) parts.push(beat);
  let out = `\n【下一节点】${parts.join(' ')}（方向：往这里写，不是硬约束）`;
  const where = String(next.plan?.where ?? '').trim();
  const hook = String(next.plan?.hook ?? '').trim();
  if (where) out += `\n【场景】${where}`;
  if (hook) out += `\n【钩子】${hook}`;
  return out;
}

/**
 * 地图【场景】行（D12 · v1.2）：有摘要才拼 `\n【场景】<摘要>`，没有 → 空串
 * （保持默认请求逐字节一致）。摘要由 `buildSceneSummary` 生成（≤200 字、无坐标）。
 */
export function scenePromptLines(summary?: string | null): string {
  const s = String(summary ?? '').trim();
  return s ? `\n【场景】${s}` : '';
}

/** 拼「写到下一节点」的请求：默认续写请求 + 下一节点方向行（不提供 next → 与默认逐字节一致）。 */
export function buildToNextNodeRequest(
  context: string,
  next?: NextNodePlan | null,
  style?: ContinuationStyle | null,
  cardRules?: readonly StyleCardPromptRule[] | null,
): ContinuationRequest {
  const req = buildContinuationRequest(context);
  const extra = nextNodePromptLines(next) + stylePromptLines(style) + styleCardPromptLines(cardRules);
  const last = req.messages[req.messages.length - 1];
  if (extra && last) last.content = last.content + extra;
  return req;
}

/** 段数归一：`1` 是显式单段（只在 request 里合法）；其余一律夹到 2..3，缺省 2。 */
function normN(n: unknown, allowSingle: boolean): number {
  if (allowSingle && Number(n) === 1) return 1;
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v)) return 2;
  return Math.max(2, Math.min(3, v));
}

/** 单段请求 + 写法约束行（`stylePromptLines` 落在 user 消息尾部，格式同 §4.5）。 */
function requestFor(
  context: string,
  n: number,
  style?: ContinuationStyle | null,
  cardRules?: readonly StyleCardPromptRule[] | null,
  mode?: ContinuationMode,
  nextNode?: NextNodePlan | null,
): ContinuationRequest {
  if (mode === 'to-next-node') return buildToNextNodeRequest(context, nextNode, style, cardRules);
  if (n !== 1) return buildMultiParagraphRequest(context, n, style, cardRules);
  const req = buildContinuationRequest(context);
  const extra = stylePromptLines(style) + styleCardPromptLines(cardRules);
  const last = req.messages[req.messages.length - 1];
  if (extra && last) last.content = last.content + extra;
  return req;
}

/* ---------------- 1) 锚点准备 ---------------- */

export interface PrepareContinuationInput {
  docId: string;
  paraId: string;
  at?: number | null;
  n?: number;
  style?: ContinuationStyle | null;
}

export type PrepareContinuationCode = AnchorErrorCode | 'no-doc' | 'no-para';

export type PrepareContinuationResult =
  | { ok: true; at: number; before: string; context: string; n: number }
  | { ok: false; code: PrepareContinuationCode };

/**
 * 从 `DocView` 取锚点段的 `before` / `prevTexts`，交给 `resolveAnchor` 算 `at` 与 `context`。
 * 前文段落：锚点段之前的各段非空文本，近 → 远最多 4 段。`at` 为 null/undefined → 段尾。
 */
export async function prepareContinuation(
  input: PrepareContinuationInput,
  deps: { getDoc: (docId: string) => Promise<DocView | null> | DocView | null },
): Promise<PrepareContinuationResult> {
  const doc = deps && typeof deps.getDoc === 'function' ? await deps.getDoc(input.docId) : null;
  if (!doc) return { ok: false, code: 'no-doc' };
  const paras = Array.isArray(doc.paras) ? doc.paras : [];
  const idx = paras.findIndex((p) => !!p && p.id === input.paraId);
  if (idx < 0) return { ok: false, code: 'no-para' };
  const target = paras[idx];
  const before = String(target?.text ?? '');
  const prevTexts: string[] = [];
  for (let i = idx - 1; i >= 0 && prevTexts.length < 4; i -= 1) {
    const t = String(paras[i]?.text ?? '').trim();
    if (t) prevTexts.push(t);
  }
  const anc = resolveAnchor({ before, at: input.at, prevTexts });
  if (!anc.ok) return { ok: false, code: anc.code };
  return { ok: true, at: anc.at, before, context: anc.context, n: normN(input.n, false) };
}

/* ---------------- 2) 请求续写（模型优先，失败/无模型回退本地草稿） ---------------- */

export interface RequestContinuationInput {
  context: string;
  n?: number;
  style?: ContinuationStyle | null;
  usedCard?: { id: string; name?: string } | null;
  /** T5：`to-next-node` = 写到下一节点（按 nextNode 方向行，n 夹为 1 段一节点）。缺省 = 'continue'。 */
  mode?: ContinuationMode;
  /** T5：下一个 planned 节点的方向（仅 mode='to-next-node' 时拼进请求）。 */
  nextNode?: NextNodePlan | null;
}

export interface RequestContinuationResult {
  text: string;
  paras: string[];
  source: GhostSource;
  usedCard: { id: string } | null;
}

export interface RequestContinuationDeps {
  model?: ModelPort | null;
  onToken?: (delta: string) => void;
  signal?: AbortSignal;
}

/**
 * 请求续写。
 * - 有模型：`generate(req, { onToken, signal })` → 清洗（n===1 `cleanContinuation`；n>=2 `parseParagraphs`）
 *   → 清洗后为空按失败处理（回退模板）；
 * - `AbortError` 直接向上抛（取消不是失败，不该被模板兜成「继续」）；
 * - 无模型 / 其它错误 → 本地草稿（source='template'）。
 * 返回恒满足 `paras.length >= 1` 且 `text === paras.join('\n\n')`。
 */
export async function requestContinuation(
  input: RequestContinuationInput,
  deps: RequestContinuationDeps = {},
): Promise<RequestContinuationResult> {
  const context = String(input?.context ?? '');
  const mode: ContinuationMode = input?.mode === 'to-next-node' ? 'to-next-node' : 'continue';
  // to-next-node：一节点一段（n 固定 1）；缺省仍走原 normN（既有行为逐字节不变）
  const n = mode === 'to-next-node' ? 1 : normN(input?.n, true);
  const style = input?.style ?? null;
  const usedCard = input?.usedCard && input.usedCard.id ? { id: String(input.usedCard.id) } : null;
  const nextNode = mode === 'to-next-node' ? input?.nextNode ?? null : undefined;
  const model = deps?.model ?? null;

  if (model) {
    try {
      const opts: { onToken?: (delta: string) => void; signal?: AbortSignal } = {};
      if (deps.onToken) opts.onToken = deps.onToken;
      if (deps.signal) opts.signal = deps.signal;
      const raw = await model.generate(requestFor(context, n, style, null, mode, nextNode), opts);
      const paras = n === 1
        ? [cleanContinuation(String(raw ?? ''))].filter((s) => s.length > 0)
        : parseParagraphs(String(raw ?? ''), n);
      if (paras.length > 0) {
        return { text: paras.join('\n\n'), paras, source: 'model', usedCard };
      }
      // 落到这里 = 清洗后为空（模型返回垃圾）→ 按失败处理，走下面的模板兜底
    } catch (err) {
      if (err && (err as { name?: string }).name === 'AbortError') throw err;
      // 其它错误：记在调用方，这里回退模板
    }
  }

  const paras = n === 1
    ? [CONTINUATION_TEMPLATE_SINGLE]
    : (() => {
        const first = ghostMultiCandidates(context, n)[0] ?? [];
        const out = first.slice(0, n).map((s) => String(s));
        return out.length ? out : [CONTINUATION_TEMPLATE_SINGLE];
      })();
  return { text: paras.join('\n\n'), paras, source: 'template', usedCard };
}

/* ---------------- 3) 提交单段写入（只增不改 + CAS，交给 DocWriter） ---------------- */

/**
 * 续写到下一节点：先判定能不能写（§13.5 B 的「无计划 / 计划到头」）。
 *  - `nextNode` 为空 → `{ ok:false, code: nextPlanned ? 'at-end' : 'no-plan' }`；
 *  - 有方向 → `{ ok:true, nextNode }`（调用方再走 requestContinuation(mode:'to-next-node')）。
 */
export interface ResolveNextNodeInput {
  /** 是否还有下一个 planned 节点（true 但没给 direction 也视为没定走向）。 */
  hasNext?: boolean;
  nextNode?: NextNodePlan | null;
}

export type ResolveNextNodeResult =
  | { ok: true; nextNode: NextNodePlan }
  | { ok: false; code: 'no-plan' | 'at-end' };

export function resolveToNextNode(input: ResolveNextNodeInput): ResolveNextNodeResult {
  const nn = input && input.nextNode ? input.nextNode : null;
  const hasContent = !!nn && (String(nn.beat ?? '').trim() !== '' || String(nn.label ?? '').trim() !== '');
  if (nn && hasContent) return { ok: true, nextNode: nn };
  return { ok: false, code: input && input.hasNext ? 'no-plan' : 'at-end' };
}

export interface CommitContinuationInput {
  docId: string;
  paraId: string;
  at: number;
  cand: string;
}

export type CommitContinuationResult =
  | { ok: true; snapshotId: string }
  | { ok: false; code: ReplaceParaErrorCode | 'no-before' | 'no-writer' };

/**
 * 单段写入用例：读 `before` → `applyContinuation(before, at, cand)`（只增不改）→
 * 把 `expectedBefore` 与 `nextText` 一起交给 `DocWriter.replaceParaText`（CAS）。
 * 名字注意：纯函数 `applyContinuation(before, at, cand)` 已占用该名，异步写入用例叫 `commitContinuation`。
 */
export async function commitContinuation(
  input: CommitContinuationInput,
  deps: { getDoc: (docId: string) => Promise<DocView | null> | DocView | null; writer?: DocWriter | null },
): Promise<CommitContinuationResult> {
  const doc = deps && typeof deps.getDoc === 'function' ? await deps.getDoc(input.docId) : null;
  if (!doc) return { ok: false, code: 'no-doc' };
  const paras = Array.isArray(doc.paras) ? doc.paras : [];
  const target = paras.find((p) => !!p && p.id === input.paraId);
  if (!target) return { ok: false, code: 'no-before' };
  const before = String(target.text ?? '');
  const nextText = applyContinuation(before, input.at, input.cand);
  const writer = deps?.writer ?? null;
  if (!writer) return { ok: false, code: 'no-writer' };
  const res = await writer.replaceParaText(input.docId, input.paraId, before, nextText);
  if (res && res.ok) return { ok: true, snapshotId: res.snapshotId };
  const code = res && !res.ok && res.code ? res.code : 'stale';
  return { ok: false, code };
}

/* ---------------- 4) 记账（事件 id 派生幂等；记账不阻塞交互） ---------------- */

export interface RecordChoiceDeps {
  styleCard?: StyleCardRepo | null;
}

/** 记账入参（与 ports.ts 的 `RecordChoiceInput`（= ChoiceEvent）区分开：这里是「还没派生 id」的输入）。 */
export interface ContinuationChoiceInput {
  kind: ChoiceKind;
  workId: string;
  anchorRef: ChoiceAnchor;
  createdAt?: number;
  meta?: ChoiceMeta;
}

/**
 * 造一条选择事件并写进 `StyleCardRepo`。
 * - `id` 由 `makeChoiceEvent` 派生（同 kind/锚点/时间桶 → 逐字相同 → 幂等）；
 * - 无 repo → `{ ok: false }`；repo 抛错也 `{ ok: false }`（记账失败不许打断交互）。
 */
export async function recordChoice(
  input: ContinuationChoiceInput,
  deps: RecordChoiceDeps = {},
): Promise<{ ok: boolean }> {
  const repo = deps?.styleCard ?? null;
  if (!repo) return { ok: false };
  try {
    const ev = makeChoiceEvent(input);
    await repo.recordChoice(ev);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
