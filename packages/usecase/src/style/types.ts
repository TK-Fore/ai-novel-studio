/**
 * 文风卡领域类型（零依赖：本文件不 import 任何东西，是整个 usecase 包的叶子节点）。
 *
 * 分层理由：`ports.ts` 需要 `StyleCard`，`style/card.ts` 需要 `ChoiceEvent`。
 * 若把两份类型分别写在 ports.ts 与 card.ts 里就会形成 types 环；
 * 抽到叶子文件后依赖图是 DAG：types → { ports, style/stats, style/card }。
 *
 * 口径来自产品裁决（许周全，2026-12-22 勘误）与设计 §3：
 * - `ready` 唯一判据 = `choiceCount >= 8`（不掺段数，否则一个只采纳 AI 续写的用户永远出不了卡）；
 * - `choiceCount` = **去重后的决策数**（同一锚点连续换版折叠成 1 次；n 段采纳也算 1 次）；
 * - `paraCount` = 用户**自己写的段**数（排除带 AI 标记的段），只门控 `sample`；
 * - 读感数值一律取真实统计，凑不出就留空，不显假读数。
 */

/** 用户对 AI 的每一次「决策」—— 5 种，覆盖空态文案承诺的四个动作（采纳/换一版/丢掉/自己改）+ 挑一个。 */
export type ChoiceKind = 'accept' | 'cycle' | 'dismiss' | 'pick' | 'edit';

/** 决策锚点：定位到「哪一章的哪一段的哪个写入点」。 */
export interface ChoiceAnchor {
  docId: string;
  paraId: string;
  /** 段内字符偏移（即 applyContinuation 的写入点）。 */
  at: number;
}

/** 「记进卡」的规则类别：禁止 / 风险 / 鼓励。顺序即展示顺序（设计 §3 固定 禁止→风险→鼓励）。 */
export type StyleRuleKind = 'ban' | 'risk' | 'boost';

/** 规则卡条目。本期文字不可编辑，面板只能开关。 */
export interface StyleRule {
  id: string;
  kind: StyleRuleKind;
  text: string;
  enabled: boolean;
}

/**
 * 选择事件（append-only 事件日志的一条）。
 *
 * `id` 必须是**稳定派生 id**（不要把随机 uid 当 id）：同一决策重复写入时 id 相同，
 * 落库侧 `INSERT OR IGNORE` 才真能兜住幂等；`buildStyleCard` 也会按 id 先去重一次。
 */
export interface ChoiceEvent {
  id: string;
  workId: string;
  kind: ChoiceKind;
  anchorRef: ChoiceAnchor;
  /** 事件时间（毫秒）。仅记账，不参与折叠判定（折叠只看输入顺序）。 */
  createdAt?: number;
  meta?: ChoiceMeta;
}

export interface ChoiceMeta {
  /** 本次决策顺带「记进卡」的规则（用户已认可的风格要求）。 */
  rule?: { kind: StyleRuleKind; text: string };
  [key: string]: unknown;
}

/** 用户真实段落样本（喂给读感统计与原文样例）。 */
export interface StyleSample {
  /** 章节名/标题。 */
  chapter: string;
  /** 段号（字符串，如 '3'）。 */
  para: string;
  text: string;
  /** true = 模型写的段（带 AI 标记）；**不进** paraCount，**不进** sample。 */
  ai?: boolean;
}

/** 句长分档。 */
export type SentenceLenBand = 'short' | 'mid' | 'long';
/** 描写浓度分档。 */
export type DescDensityBand = 'low' | 'mid' | 'high';

/** 读感四项（只读，不可在面板里改）。 */
export interface StyleMetrics {
  sentenceLen: SentenceLenBand;
  /** 对白密度：对白字符 / 非空白字符，0..1，两位小数。 */
  dialogueDensity: number;
  descDensity: DescDensityBand;
  /** 视角（本期只给「第一人称 / 第三人称 / 未定」，限知与全知需语义判断 → 不猜）。 */
  pov: string;
}

/** 对比对的一条（只列差最大的 2 条）。 */
export interface StyleContrastItem {
  metric: string;
  mine: string;
  ai: string;
  hint: string;
}

/** 原文样例：用户自己的段，≤80 字 + 章节段号。不做「AI 按卡反写样例」。 */
export interface StyleCardSample {
  text: string;
  chapter: string;
  para: string;
}

/**
 * 文风卡。`buildStyleCard` **永不返回 null**：新用户就是 `{ ready:false, choiceCount:0 }`。
 * `null`（端口层表达为 `ok:false`）只留给「读取异常」——UI 走错误态 + 重试，不走空态。
 */
export interface StyleCard {
  id: string;
  name: string;
  /** = choiceCount >= 8（唯一判据）。 */
  ready: boolean;
  /** 去重后的决策数（跨书累计，删书不归零）。 */
  choiceCount: number;
  /** 用户自己写的段数（排除 AI 段）→ 只门控 sample。 */
  paraCount: number;
  /** ready=false 或没有任何可用样本时为 null（不显假读数）。 */
  metrics: StyleMetrics | null;
  contrast: StyleContrastItem[];
  rules: StyleRule[];
  sample?: StyleCardSample;
}