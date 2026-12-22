/**
 * 读感统计（纯函数，零 DOM、零 IO、零依赖）。
 *
 * 设计 §3 要求「四块读感只读，数值取真实统计，**不写假数据**」。
 * 因此这里只做**确定性口径**的可数事实：句长、对白密度、描写浓度、视角。
 * 凡需要语义判断才能得到的结论（例如「第三人称限知 vs 全知」）一律不外推 —— 宁可说「未定」，
 * 也不把猜测摆在「这是你自己写的样子」的位置上。
 *
 * 所有阈值都是**显式常量**并写清理由，便于单测钉死与后续调参。
 */

import type { DescDensityBand, SentenceLenBand, StyleCardSample, StyleMetrics, StyleSample } from './types.js';

/* ================= 阈值（口径即契约，改这里要同时改单测） ================= */

/** 句长分档（平均每句「有效字数」，不含空白与标点）：< 15 短，15–28 中，> 28 长。 */
export const SENTENCE_LEN_SHORT_MAX = 15;
export const SENTENCE_LEN_LONG_MIN = 28;

/**
 * 描写浓度分档：每 100 个非对白有效字的「描写标记词」出现次数。
 * < 2 低，2–4.5 中，> 4.5 高。
 * 标记词是封闭小词表（的/地/得/着 + 比喻助词 + 叠词副词），只作**确定性代理**，
 * 不做词性分析（那要第三方分词，违背零依赖）。
 */
export const DESC_DENSITY_LOW_MAX = 2;
export const DESC_DENSITY_HIGH_MIN = 4.5;

/** 原文样例最大字数（按码点计，避免 surrogate pair 被截半）。 */
export const SAMPLE_MAX_CHARS = 80;

/** 判定「谁在说话」的代词表（视角只看人称，不看限知/全知）。 */
const POV_PRONOUNS = {
  first: ['我', '我们', '咱们'],
  second: ['你', '你们'],
  third: ['他', '她', '它', '他们', '她们', '他们', '它们'],
} as const;

/** 描写标记词（封闭词表）：的结构助词 + 比喻助词 + 常见叠词副词。 */
const DESC_MARKERS = ['的', '地', '得', '着', '似', '仿佛', '像', '般', '如同', '宛如', '缓缓', '轻轻', '淡淡', '微微'] as const;

/** 句末标点（中英文）。 */
const SENTENCE_END = /[。！？!?…]+/g;

/** 对白引号对（配对使用，只统计成对引号内的字符）。 */
const DIALOGUE_PAIRS: readonly [string, string][] = [
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
  ['"', '"'],
];

/* ================= 基础切分 ================= */

/** 去掉空白后的字符数（按码点计）。 */
function effectiveLen(text: string): number {
  return Array.from(text.replace(/\s+/g, '')).length;
}

/** 去掉空白与标点后的「有效字数」（用于句长，避免标点把短句算成长句）。 */
function contentLen(text: string): number {
  return Array.from(text.replace(/[\s\p{P}\p{S}]+/gu, '')).length;
}

/** 按句末标点切句，并有意义地丢弃空句。 */
export function splitSentences(text: string): string[] {
  const src = String(text ?? '');
  if (!src.trim()) return [];
  return src
    .split(SENTENCE_END)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * 抽出对白内容（成对引号内的文本，按出现顺序）。
 * 用「找开引号 → 找对应闭引号 → 继续」的方式逐对消费，避免嵌套/散落引号造成整段被吞。
 */
export function extractDialogue(text: string): string[] {
  let rest = String(text ?? '');
  const out: string[] = [];
  for (const [open, close] of DIALOGUE_PAIRS) {
    let guard = 0;
    while (rest.includes(open) && guard < 512) {
      guard += 1;
      const start = rest.indexOf(open);
      const end = rest.indexOf(close, start + open.length);
      if (end === -1) break; // 只有开引号没有闭引号：不计对白（不猜）
      out.push(rest.slice(start + open.length, end));
      rest = rest.slice(0, start) + rest.slice(end + close.length);
    }
  }
  return out;
}

/** 对白密度：对白内容的有效字符数 / 全文有效字符数，0..1，两位小数。无文本 → 0。 */
export function dialogueDensity(text: string): number {
  const total = effectiveLen(text);
  if (total === 0) return 0;
  const spoken = extractDialogue(text).reduce((n, s) => n + effectiveLen(s), 0);
  return Math.round(Math.min(1, spoken / total) * 100) / 100;
}

/** 平均句长（有效字数/句）。无句子 → 0。 */
export function averageSentenceLen(text: string): number {
  const sentences = splitSentences(text);
  if (sentences.length === 0) return 0;
  const total = sentences.reduce((n, s) => n + contentLen(s), 0);
  return Math.round((total / sentences.length) * 10) / 10;
}

/** 句长分档。0 句（纯标点/空）→ 'short'（最短，不猜）。 */
export function sentenceLenBand(avgLen: number): SentenceLenBand {
  if (avgLen < SENTENCE_LEN_SHORT_MAX) return 'short';
  if (avgLen > SENTENCE_LEN_LONG_MIN) return 'long';
  return 'mid';
}

/** 描写浓度原始值：每 100 个非对白有效字的描写标记词次数（0..无穷，一位小数）。 */
export function descMarkerDensity(text: string): number {
  const narration = removeDialogue(text);
  const body = contentLen(narration);
  if (body === 0) return 0;
  let hits = 0;
  for (const m of DESC_MARKERS) hits += countOccurrences(narration, m);
  return Math.round((hits / body) * 100 * 10) / 10;
}

/** 描写浓度分档。 */
export function descDensityBand(density: number): DescDensityBand {
  if (density < DESC_DENSITY_LOW_MAX) return 'low';
  if (density > DESC_DENSITY_HIGH_MIN) return 'high';
  return 'mid';
}

/** 视角：按人称代词出现次数取多数；全是 0 → '未定'（不猜）。 */
export function detectPov(text: string): string {
  const src = String(text ?? '');
  const countOf = (words: readonly string[]): number =>
    words.reduce((n, w) => n + countOccurrences(src, w), 0);
  const first = countOf(POV_PRONOUNS.first);
  const second = countOf(POV_PRONOUNS.second);
  const third = countOf(POV_PRONOUNS.third);
  if (first === 0 && second === 0 && third === 0) return '未定';
  if (first >= second && first >= third) return '第一人称';
  if (second >= third) return '第二人称';
  return '第三人称';
}

/* ================= 小工具 ================= */

/** 计数（按出现次数，不重叠）。 */
function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(needle, from);
    if (i === -1) return n;
    n += 1;
    from = i + needle.length;
  }
}

/** 去掉所有对白内容（保留叙述文本），用于描写浓度。 */
export function removeDialogue(text: string): string {
  let rest = String(text ?? '');
  for (const [open, close] of DIALOGUE_PAIRS) {
    let guard = 0;
    while (rest.includes(open) && guard < 512) {
      guard += 1;
      const start = rest.indexOf(open);
      const end = rest.indexOf(close, start + open.length);
      if (end === -1) break;
      rest = rest.slice(0, start) + rest.slice(end + close.length);
    }
  }
  return rest;
}

/* ================= 面向上层的聚合 ================= */

/** 一个样本是否有可统计的正文。 */
function usable(sample: StyleSample): boolean {
  return String(sample?.text ?? '').trim().length > 0;
}

/**
 * 对真实文本段落做读感统计。
 * 没有任何可用段落（全是空白 / 空数组）→ **返回 null**（调用方据此「不显假读数」）。
 * 多个段落按顺序拼接后统计（拼接口是换行，不额外插入标点，不改变原句数）。
 */
export function computeMetrics(samples: readonly StyleSample[]): StyleMetrics | null {
  const texts = samples.filter(usable).map((s) => String(s.text));
  if (texts.length === 0) return null;
  const joined = texts.join('\n');
  const avg = averageSentenceLen(joined);
  return {
    sentenceLen: sentenceLenBand(avg),
    dialogueDensity: dialogueDensity(joined),
    descDensity: descDensityBand(descMarkerDensity(joined)),
    pov: detectPov(joined),
  };
}

/**
 * 统计「用户自己写的段」数：**排除 ai 段**（带 AI 标记的段不算「你写的」）。
 * 空段不计。
 */
export function countUserParas(samples: readonly StyleSample[]): number {
  return samples.filter((s) => usable(s) && s.ai !== true).length;
}

/**
 * 取原文样例：**只取用户自己写的段**（排除 ai 段），按码点截断到 ≤80 字。
 * 优先取最长的一段（信息量最大且稳定可复现：同分取靠前者）。
 * 没有可用段落 → undefined（`sample?` 缺省，少一块但不显假读数）。
 */
export function pickSample(samples: readonly StyleSample[], maxChars: number = SAMPLE_MAX_CHARS): StyleCardSample | undefined {
  const limit = Math.max(1, Math.floor(maxChars));
  let best: { chars: string[]; chapter: string; para: string } | null = null;
  for (const s of samples) {
    if (s.ai === true || !usable(s)) continue;
    const chars = Array.from(String(s.text).trim());
    if (chars.length === 0) continue;
    if (!best || chars.length > best.chars.length) {
      best = { chars, chapter: String(s.chapter ?? ''), para: String(s.para ?? '') };
    }
  }
  if (!best) return undefined;
  return {
    text: best.chars.slice(0, limit).join(''),
    chapter: best.chapter,
    para: best.para,
  };
}