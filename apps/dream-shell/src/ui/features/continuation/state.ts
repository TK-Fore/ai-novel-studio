/**
 * 续写 feature（E3）的纯状态与文案 —— **零 DOM、零 IO**，node 环境可直接单测。
 *
 * 这一层只做三件事：
 *   1) 文风卡面板（`换个写法…`）的状态机：open / layer / anchor / card / cardStatus；
 *   2) 全部用户可见文案（`STYLE_COPY`，集中一处，便于逐字断言）；
 *   3) 把 `StyleCard` 摊成「只读行」与「规则卡行」的纯映射。
 *
 * 口径（与设计/PM 定稿一致，别改）：
 *   - 「空态」= 无卡 或 `card.ready === false`。usecase 的 `buildStyleCard` **永不返回 null**，
 *     所以 `card===null` 只有「还没读到」这一种情况；两者都按空态渲染；
 *   - 攒卡进度分母恒为 8（`CARD_READY_CHOICES`），`已攒 N / 8`；
 *   - `metrics === null` → 读感行直接返回 `[]`（**不造读数**，少一块但不编数字）；
 *   - 本期只读：规则卡只列符号 + 文案，不渲染开关、不加输入框（空态也没有任何输入控件）。
 *
 * 注意：本文件在 `apps/dream-shell/src/ui/**` 下 → 受 check-arch `ui-boundary` 约束，
 * 不得出现接口/模型侧的标识符（invoke / fetch / adapter / generate 之类）。
 */
import type { StyleCard, StyleRule } from '@novel/usecase';

export type StyleLayer = 'tune' | 'mine';

/** 面板锚点：打开面板时那一段与写入点（关面板后用来把光标放回去）。 */
export interface StylePanelAnchor {
  docId: string;
  paraId: string;
  at: number;
}

export type StyleCardStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface StylePanelState {
  open: boolean;
  layer: StyleLayer;
  anchor: StylePanelAnchor | null;
  card: StyleCard | null;
  cardStatus: StyleCardStatus;
}

/** 出卡门槛（与 usecase `CARD_READY_CHOICES` 同一个数：8 次决策）。 */
export const STYLE_TOTAL_CHOICES = 8;

/** 规则符号（禁止 / 风险 / 鼓励），只作视觉前缀；文案本身来自规则卡。 */
export const RULE_SYMBOL: Record<string, '⊘' | '!' | '＋'> = {
  ban: '⊘',
  risk: '!',
  boost: '＋',
};

/** 全部用户可见文案（空态 / 读感 / 规则 / 续写方案 / 采纳 toast）。 */
export const STYLE_COPY = {
  title: '换个写法',
  emptyTitle: '还没有你的文风卡',
  emptyBody: '它从你每次对 AI 的选择里长出来：采纳、换一版、丢掉、自己改。攒到 8 次，这里就会出现你的卡。',
  ctaWrite: '先去写',
  ctaGuide: '了解规则卡是什么',
  /** 3 行静态：⊘ 禁止 / ! 风险 / ＋ 鼓励（点「了解规则卡是什么」才展开）。 */
  guideLines: [
    '⊘ 禁止：你改掉或丢掉过的写法，以后别再写。',
    '! 风险：你反复换过的地方，会提醒一次。',
    '＋ 鼓励：你采纳过的写法，会继续沿着走。',
  ] as string[],
  tabs: { tune: '本次微调', mine: '我的文风卡' } as Record<StyleLayer, string>,
  /** 进度文案：`已攒 N / 8`（N 见 `styleProgress`）。 */
  progressText: (n: number): string => `已攒 ${n} / ${STYLE_TOTAL_CHOICES}`,
  /** 读感区小标题与四行标签。 */
  readoutTitle: '你的读感（只读）',
  readoutLabels: {
    sentenceLen: '句长',
    dialogueDensity: '对白密度',
    descDensity: '描写浓度',
    pov: '视角',
  } as Record<string, string>,
  contrastTitle: '你和 AI 的差别',
  sampleTitle: '你的原文样例',
  rulesTitle: '规则卡',
  /** `这张卡从你写的 ${paras} 段、${choices} 次选择里攒出来。只影响这一版。` */
  cardLine: (paras: number, choices: number): string =>
    `这张卡从你写的 ${paras} 段、${choices} 次选择里攒出来。只影响这一版。`,
  readOnlyNote: '本期只读：还不能改字，也先不开开关。',
  /** layer='tune' 本期只占位（不渲染任何表单）。 */
  tuneNote: '本次微调先占个位：现在只有「我的文风卡」这一版。',
  loadingText: '正在读你的文风卡…',
  errorText: '文风卡没读出来。',
  errorRetry: '重试',
  /** 续写方案抽屉（T26 / T27 / T28）。 */
  planTitle: (n: number): string => `续写 · ${n} 段`,
  planContext: (book: string, paraIndex1: number): string => `带入：${book} · 从第 ${paraIndex1} 段末尾`,
  planCardHead: (index: number, paras: string[]): string =>
    `方案 ${index + 1} · ${paras.length} 段 · 共 ${countChars(paras.join(''))} 字`,
  planLoading: '正在写…',
  arrangeHint: '点一张方案就接上；原段一字不动。',
  /** 采纳 toast（T5 / T30）。 */
  acceptToast: (n: number): string => (n === 1 ? '已接上 · 标为 ✦ AI 写入' : `已接上 ${n} 段 · 标为 ✦ AI 写入`),
  localDraft: '本地草稿',
} as const;

/** 去空白后的码点数（字符数口径与 app.js 的 `textLen` 一致）。 */
export function countChars(s: string): number {
  return Array.from(String(s ?? '').replace(/\s+/g, '')).length;
}

export function createStylePanel(): StylePanelState {
  return { open: false, layer: 'mine', anchor: null, card: null, cardStatus: 'idle' };
}

/** 打开面板：默认在「我的文风卡」这一版，状态直接进 loading（马上要读卡）。 */
export function openStylePanelState(
  anchor: StylePanelAnchor,
  opts?: { layer?: StyleLayer },
): StylePanelState {
  return {
    open: true,
    layer: opts?.layer === 'tune' ? 'tune' : 'mine',
    anchor: anchor ? { docId: anchor.docId, paraId: anchor.paraId, at: anchor.at } : null,
    card: null,
    cardStatus: 'loading',
  };
}

/** 重新读卡（重试）：保留 open / anchor / layer，回到 loading 并清掉上一张卡。 */
export function stylePanelLoading(state: StylePanelState): StylePanelState {
  return { ...state, card: null, cardStatus: 'loading' };
}

/** 读到卡：`cardStatus: 'ready'`（`card.ready===false` 时 UI 仍按空态渲染，见 `isStyleEmpty`）。 */
export function stylePanelWithCard(state: StylePanelState, card: StyleCard): StylePanelState {
  return { ...state, card, cardStatus: 'ready' };
}

/** 读卡失败：`cardStatus: 'error'`（走错误态 + 重试，**不走空态**）。 */
export function stylePanelFailed(state: StylePanelState): StylePanelState {
  return { ...state, card: null, cardStatus: 'error' };
}

/** 关闭面板：open:false / anchor:null / card:null / cardStatus:'idle'；`layer` 保留（下次记得上次那版）。 */
export function closeStylePanelState(state: StylePanelState): StylePanelState {
  return { ...state, open: false, anchor: null, card: null, cardStatus: 'idle' };
}

/**
 * 空态判据：无卡 或 卡 `ready === false`（choiceCount < 8）。
 * （usecase 的 `buildStyleCard` 永不返回 null，所以「空」只有这两种来源。）
 */
export function isStyleEmpty(state: StylePanelState): boolean {
  if (!state || !state.card) return true;
  return state.card.ready !== true;
}

/** 攒卡进度：`已攒 N / 8` + 0..100 的整数百分比。 */
export function styleProgress(state: StylePanelState): { n: number; total: number; pct: number; text: string } {
  const n = state && state.card && Number.isFinite(state.card.choiceCount) ? Math.max(0, state.card.choiceCount) : 0;
  const total = STYLE_TOTAL_CHOICES;
  const pct = Math.max(0, Math.min(100, Math.round((n / total) * 100)));
  return { n, total, pct, text: STYLE_COPY.progressText(n) };
}

export interface StyleTabView {
  layer: StyleLayer;
  label: string;
  active: boolean;
  ariaSelected: 'true' | 'false';
}

/** 两个 tab（顺序固定：本次微调 → 我的文风卡）。 */
export function styleTabs(state: StylePanelState): StyleTabView[] {
  const cur: StyleLayer = state?.layer === 'tune' ? 'tune' : 'mine';
  return (['tune', 'mine'] as StyleLayer[]).map((layer) => ({
    layer,
    label: STYLE_COPY.tabs[layer],
    active: layer === cur,
    ariaSelected: layer === cur ? 'true' : 'false',
  }));
}

function bandLabel(v: string): string {
  if (v === 'short') return '短';
  if (v === 'long') return '长';
  if (v === 'mid') return '中';
  if (v === 'low') return '低';
  if (v === 'high') return '高';
  return String(v ?? '');
}

export interface StyleReadoutRow {
  label: string;
  value: string;
}

/** 读感四行（句长 / 对白密度 / 描写浓度 / 视角）。`metrics===null` → `[]`（不造读数）。 */
export function styleReadoutRows(card: StyleCard | null | undefined): StyleReadoutRow[] {
  const m = card?.metrics ?? null;
  if (!m) return [];
  const L = STYLE_COPY.readoutLabels;
  const density = Number.isFinite(m.dialogueDensity) ? Math.round(m.dialogueDensity * 100) : 0;
  return [
    { label: L.sentenceLen ?? '句长', value: bandLabel(m.sentenceLen) },
    { label: L.dialogueDensity ?? '对白密度', value: `${density}%` },
    { label: L.descDensity ?? '描写浓度', value: bandLabel(m.descDensity) },
    { label: L.pov ?? '视角', value: String(m.pov ?? '未定') },
  ];
}

export interface StyleRuleRow {
  id: string;
  symbol: '⊘' | '!' | '＋';
  text: string;
  enabled: boolean;
}

/** 规则卡行（只读渲染用）：符号取自 `kind`，本期没有开关。 */
export function styleRuleRows(card: StyleCard | null | undefined): StyleRuleRow[] {
  const rules: StyleRule[] = Array.isArray(card?.rules) ? (card as StyleCard).rules : [];
  return rules.map((r) => ({
    id: String(r.id ?? ''),
    symbol: RULE_SYMBOL[String(r.kind)] ?? '＋',
    text: String(r.text ?? ''),
    enabled: r.enabled !== false,
  }));
}

/**
 * 把一个续写方案拆成段落数组：
 * 优先用方案自带的 `paras`（模型多段解析的结果）；否则按空行切（`/\n\s*\n+/`），
 * 去空、最多 `n` 段，兜底 `[text]`（保证调用方拿到至少 1 段）。
 */
export function splitPlan(plan: { text: string; paras?: string[] } | null | undefined, n: number): string[] {
  const limit = Math.max(1, Math.floor(Number(n) || 1));
  const given = Array.isArray(plan?.paras) ? (plan?.paras ?? []).map((s) => String(s).trim()).filter((s) => s.length > 0) : [];
  if (given.length) return given.slice(0, limit);
  const text = String(plan?.text ?? '');
  const out = text
    .split(/\n\s*\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (!out.length) {
    const t = text.trim();
    return t ? [t] : [];
  }
  return out.slice(0, limit);
}