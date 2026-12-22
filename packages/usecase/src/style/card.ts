/**
 * 文风卡（`buildStyleCard`）—— 纯函数：吃「真实段落样本 + 选择事件」，吐一张卡。
 *
 * 四条口径（产品裁决 + 设计 §3，写死在代码里，由单测钉住）：
 *
 * 1. **8 次 = 决策数，不是段落数**。`ready = choiceCount >= 8`，唯一判据。
 *    不掺 `paraCount`：一个全程只点「采纳 AI 续写」、自己一个字没打的用户也必须能出卡。
 *
 * 2. **去重折叠在这里做**（不在存储层）。计数单位是「一次决策」而不是「一次点击」：
 *    - 同一 `(docId, paraId, at)` 上的**连续** `cycle` 折叠成 1 次，直到该锚点被结算
 *      （`accept` / `dismiss` / `pick` / `edit`），**或用户在别处产生新事件**；
 *    - `accept` 一段是 1 次；**一次采纳 n 段也只算 1 次**（同一次决策）；
 *    - `dismiss` = 1，`pick` = 1，`edit` = 1；
 *    - 不按字数/段数加权。
 *    存储层的 `INSERT OR IGNORE` 只防「同一事件重复写」，防不了「用户真点了 5 次产生 5 个不同 id」
 *    —— 所以折叠必须在这里（也可单测）。
 *
 * 3. **永不返回 null**。新用户就是 `{ ready:false, choiceCount:0, paraCount:0, metrics:null, ... }`。
 *    「读取异常」（repo 读失败 / JSON 坏）由端口层 `{ok:false}` 表达 → UI 走错误态 + 重试。
 *
 * 4. **不显假读数**：`ready=false` 时 `metrics: null` / `contrast: []` / `sample` 缺省；
 *    规则卡照常给（它来自真实的选择事件，不是读数）。
 */

import {
  averageSentenceLen,
  computeMetrics,
  countUserParas,
  descMarkerDensity,
  dialogueDensity,
  pickSample,
  SAMPLE_MAX_CHARS,
} from './stats.js';
import type {
  ChoiceEvent,
  StyleCard,
  StyleContrastItem,
  StyleRule,
  StyleRuleKind,
  StyleSample,
} from './types.js';

/** 出卡门槛：**决策数**（不是段落数）。 */
export const CARD_READY_CHOICES = 8;
/** 规则卡总上限。 */
export const RULES_MAX = 12;
/** 规则卡分类型上限（禁止 / 风险 / 鼓励各 ≤4）。 */
export const RULES_PER_KIND_MAX = 4;
/** 原文样例至少要有几段「你自己的段」才展示（0 段 → 少一块，不显假读数）。 */
export const SAMPLE_MIN_PARAS = 2;
/** 对比对最多几条（设计：只列差最大的 2 条）。 */
export const CONTRAST_MAX = 2;

/** 规则卡的固定顺序（设计 §3：顺序固定 禁止 / 风险 / 鼓励）。 */
export const RULE_KIND_ORDER: readonly StyleRuleKind[] = ['ban', 'risk', 'boost'];

/** 卡名：用户可见的固定文案（不做重命名 UI）。 */
export const CARD_NAME = '我的文风卡';

/**
 * 一次「决策单元」：把原始事件流按口径折叠后的最小计数单位。
 * 导出它是为了让单测能直接断言「折叠结果」，而不只是透过 choiceCount 间接看。
 */
export interface DecisionUnit {
  /** 首个事件 id（作为折叠组的代表）。 */
  id: string;
  kind: ChoiceEvent['kind'];
  docId: string;
  paraId: string;
  at: number;
}

/** 锚点键：注意 `at` 参与键——同段不同写入点是两次不同决策。 */
function anchorKey(e: ChoiceEvent): string {
  const a = e.anchorRef;
  return `${String(a.docId)}\u0000${String(a.paraId)}\u0000${String(a.at)}`;
}

/**
 * 按 id 去重（保序）：同一事件重复写入只算一次。
 * `id` 为空的事件视为无效，直接丢弃（不做「补一个」的猜测）。
 */
function dedupeById(events: readonly ChoiceEvent[]): ChoiceEvent[] {
  const seen = new Set<string>();
  const out: ChoiceEvent[] = [];
  for (const e of events) {
    const id = String(e?.id ?? '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(e);
  }
  return out;
}

/**
 * 把事件流折叠成「决策单元」。
 *
 * 折叠规则（产品口径逐字落地，一条一句话，便于逐条测）：
 * 「同一 `(docId, paraId, at)` 上的**连续** `cycle` 合并为 1 次，
 *   **直到该锚点被 `accept`/`dismiss`/`pick`/`edit` 结算，或用户在别处产生新事件**。」
 *
 * 所以实现只需要一个「当前还开着的那一组 cycle」：
 * - `cycle` 且与开着的组同锚点 → 并进同一组（不新增单元）；
 * - `cycle` 且锚点不同（= 用户在别处产生了事件）→ 关掉旧组、新开一组；
 * - 任何结算型事件 → 自己成一组，并把开着的 cycle 组**无条件**关掉
 *   （`accept` 即使一次采纳多段也只是一个事件 → 1 个单元）。
 */
export function foldDecisions(events: readonly ChoiceEvent[]): DecisionUnit[] {
  const units: DecisionUnit[] = [];
  /** 当前仍「开着」的 cycle 组的锚点键；null = 没有开着的组。 */
  let openCycleAnchor: string | null = null;

  for (const e of dedupeById(events)) {
    const key = anchorKey(e);
    const a = e.anchorRef;
    if (e.kind === 'cycle') {
      if (openCycleAnchor === key) continue; // 连续换版：并进已有的那一组
      openCycleAnchor = key;
      units.push({
        id: e.id,
        kind: e.kind,
        docId: String(a.docId),
        paraId: String(a.paraId),
        at: Number(a.at),
      });
      continue;
    }
    // 结算型事件：无条件结算（把开着的 cycle 组关掉），自己成一个单元
    openCycleAnchor = null;
    units.push({
      id: e.id,
      kind: e.kind,
      docId: String(a.docId),
      paraId: String(a.paraId),
      at: Number(a.at),
    });
  }
  return units;
}

/**
 * 从决策单元里收集「记进卡」的规则：只看事件 `meta.rule`。
 * 去重口径：同 (kind, text) 只留一条；按「禁止 → 风险 → 鼓励」固定排序；
 * 上限：总 12、每类 4（超出的按先来后到**丢弃**，不是静默截断已有条目）。
 */
export function collectRules(events: readonly ChoiceEvent[]): StyleRule[] {
  const byKind: Record<StyleRuleKind, StyleRule[]> = { ban: [], risk: [], boost: [] };
  const seen = new Set<string>();
  for (const e of dedupeById(events)) {
    const rule = e.meta?.rule;
    if (!rule) continue;
    const kind = rule.kind;
    if (kind !== 'ban' && kind !== 'risk' && kind !== 'boost') continue;
    const text = String(rule.text ?? '').trim();
    if (!text) continue;
    const key = `${kind}\u0000${text}`;
    if (seen.has(key)) continue;
    if (byKind[kind].length >= RULES_PER_KIND_MAX) continue;
    seen.add(key);
    byKind[kind].push({
      id: `rule:${kind}:${byKind[kind].length + 1}`,
      kind,
      text,
      enabled: true,
    });
  }
  const out: StyleRule[] = [];
  for (const kind of RULE_KIND_ORDER) out.push(...byKind[kind]);
  return out.slice(0, RULES_MAX);
}

/** 应用规则开关（面板只做这件事）后，就地更新卡。找不到规则 → 原样返回（不改 enabled 状态）。 */
export function applyRuleEnabled(card: StyleCard, ruleId: string, enabled: boolean): StyleCard {
  let hit = false;
  const rules = card.rules.map((r) => {
    if (r.id !== ruleId) return r;
    hit = true;
    return { ...r, enabled: Boolean(enabled) };
  });
  if (!hit) return card;
  return { ...card, rules };
}

/** 卡的 id：确定性派生（同一份输入 → 同一张卡），便于单测与幂等。 */
function cardId(choiceCount: number, paraCount: number): string {
  return `style-card:${choiceCount}:${paraCount}`;
}

/**
 * 对比对：**只比真实统计**——你的段 vs 带 AI 标记的段，两边都要有真实文本才出对比。
 *
 * 为什么不用「常量参照值」或「AI 按卡反写样例」：
 * 设计 §3 明令不做「AI 按卡反写样例」，而一个凭空写死的参照值就是假读数。
 * 所以没有 AI 段时 `contrast` 就是 `[]`（少一块），绝不编一个「AI：32 字」出来。
 * 只列差最大的 2 条（`CONTRAST_MAX`），`hint` 若命中已收集的规则则回指「已记进卡」。
 */
function buildContrast(
  userSamples: readonly StyleSample[],
  aiSamples: readonly StyleSample[],
  rules: readonly StyleRule[],
): StyleContrastItem[] {
  if (userSamples.length === 0 || aiSamples.length === 0) return [];
  const mineText = userSamples.map((s) => String(s.text)).join('\n');
  const aiText = aiSamples.map((s) => String(s.text)).join('\n');

  const specs = [
    { metric: '句长', keyword: '句', unit: ' 字/句', mine: averageSentenceLen(mineText), ai: averageSentenceLen(aiText), digits: 1 },
    {
      metric: '对白密度',
      keyword: '对白',
      unit: '%',
      mine: dialogueDensity(mineText) * 100,
      ai: dialogueDensity(aiText) * 100,
      digits: 0,
    },
    { metric: '描写浓度', keyword: '描写', unit: ' 个/百字', mine: descMarkerDensity(mineText), ai: descMarkerDensity(aiText), digits: 1 },
  ];

  const scored = specs.map((s) => {
    const gap = Math.abs(s.mine - s.ai);
    const scale = Math.max(s.mine, s.ai, 1e-6);
    return { spec: s, gap, rel: gap / scale };
  });
  scored.sort((a, b) => b.rel - a.rel);

  const items: StyleContrastItem[] = [];
  for (const { spec } of scored) {
    if (items.length >= CONTRAST_MAX) break;
    const hit = rules.find((r) => r.text.includes(spec.keyword));
    items.push({
      metric: spec.metric,
      mine: `${spec.mine.toFixed(spec.digits)}${spec.unit}`,
      ai: `${spec.ai.toFixed(spec.digits)}${spec.unit}`,
      hint: hit ? `已记进卡：${hit.text}` : `差 ${Math.abs(spec.mine - spec.ai).toFixed(spec.digits)}${spec.unit}`,
    });
  }
  return items;
}

/**
 * 造卡：吃「真实段落样本」与「选择事件」，吐一张**永远非 null** 的 `StyleCard`。
 *
 * 字段来源一览（便于核对没有一处假读数）：
 * - `choiceCount` ← `foldDecisions(events).length`（去重折叠后的决策数，唯一 ready 判据）；
 * - `paraCount`   ← 用户自己写的段数（`!ai`），只门控 `sample`；
 * - `metrics`     ← `computeMetrics`（真实统计）；`ready=false` 或没有可用样本 → `null`；
 * - `contrast`    ← 同上；`ready=false` → `[]`；
 * - `rules`       ← 事件 `meta.rule`（总 ≤12、每类 ≤4），与 ready 无关；
 * - `sample`      ← `paraCount >= 2` 时才有；只取用户自己的段，≤80 字。
 */
export function buildStyleCard(
  samples: readonly StyleSample[] = [],
  choices: readonly ChoiceEvent[] = [],
): StyleCard {
  const safeSamples = Array.isArray(samples) ? samples : [];
  const safeChoices = Array.isArray(choices) ? choices : [];

  const choiceCount = foldDecisions(safeChoices).length;
  const paraCount = countUserParas(safeSamples);
  const ready = choiceCount >= CARD_READY_CHOICES;

  // 读感只统计「你自己的段」：把模型写的段混进「你的文风」就是最隐蔽的假读数。
  const userSamples = safeSamples.filter((s) => s.ai !== true);
  const aiSamples = safeSamples.filter((s) => s.ai === true);

  const metrics = ready ? computeMetrics(userSamples) : null;
  const rules = collectRules(safeChoices);
  const contrast = ready ? buildContrast(userSamples, aiSamples, rules) : [];

  const card: StyleCard = {
    id: cardId(choiceCount, paraCount),
    name: CARD_NAME,
    ready,
    choiceCount,
    paraCount,
    metrics,
    contrast,
    rules,
  };

  if (paraCount >= SAMPLE_MIN_PARAS) {
    const sample = pickSample(safeSamples, SAMPLE_MAX_CHARS);
    if (sample) card.sample = sample;
  }
  return card;
}

/** 卡是否可序列化（纯数据：JSON.parse(JSON.stringify(card)) 逐字相等）。E1 只用它做单测断言。 */
export function isSerializableCard(card: StyleCard): boolean {
  try {
    return JSON.stringify(JSON.parse(JSON.stringify(card))) === JSON.stringify(card);
  } catch {
    return false;
  }
}