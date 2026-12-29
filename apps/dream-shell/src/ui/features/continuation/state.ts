/**
 * 续写 feature（E3）的纯状态与文案 —— **零 DOM、零 IO**，node 环境可直接单测。
 *
 * 这一层只做三件事：
 *   1) 文风卡面板（`换个写法…`）的状态机：open / layer / anchor / card / cardStatus +
 *      S5a 的规则开关草稿（applied / draft / dirty / status）；
 *   2) 全部用户可见文案（`STYLE_COPY`，集中一处，便于逐字断言）；
 *   3) 把 `StyleCard` 摊成「只读行」与「规则卡行」的纯映射。
 *
 * 口径（与设计/PM 定稿一致，别改）：
 *   - 「空态」= 无卡 或 `card.ready === false`。usecase 的 `buildStyleCard` **永不返回 null**，
 *     所以 `card===null` 只有「还没读到」这一种情况；两者都按空态渲染；
 *   - 攒卡进度分母恒为 8（`CARD_READY_CHOICES`），`已攒 N / 8`；
 *   - `metrics === null` → 读感行直接返回 `[]`（**不造读数**，少一块但不编数字）；
 *   - S5a 起：规则卡只读文字、**每条一个开关**（开关只改草稿 draft，不写盘）；
 *     点「重新写」才算生效（由命令层写 `styleRepo.setRuleEnabled` 并以同一 (el, at) 重开 ghost）；
 *     dirty 时关闭 → 丢弃草稿 + toast；「恢复上次」→ draft = applied（不碰正文 undo 栈）。
 *     空态仍没有任何输入控件（也不渲染开关）。
 *
 * 注意：本文件在 `apps/dream-shell/src/ui/**` 下 → 受 check-arch `ui-boundary` 约束，
 * 不得出现接口/模型侧的标识符（invoke / fetch / adapter / generate 之类）。
 */
import { RULES_MAX } from '@novel/usecase';
import type { StyleCard, StyleRule } from '@novel/usecase';

export type StyleLayer = 'tune' | 'mine';

/** 面板锚点：打开面板时那一段与写入点（关面板后用来把光标放回去）。 */
export interface StylePanelAnchor {
  docId: string;
  paraId: string;
  at: number;
}

export type StyleCardStatus = 'idle' | 'loading' | 'ready' | 'error';

/** 规则开关应用状态（S5a）：applying = 「重新写」正在写盘；failed = 写盘失败（可重试，草稿保留）。 */
export type StyleApplyStatus = 'idle' | 'applying' | 'applied' | 'failed';

export interface StylePanelState {
  open: boolean;
  layer: StyleLayer;
  anchor: StylePanelAnchor | null;
  card: StyleCard | null;
  cardStatus: StyleCardStatus;
  /** 已被卡「记住」的开关快照（= 上次真正生效过的那份；null = 还没读到卡）。 */
  applied: Record<string, boolean> | null;
  /** 面板里正在拨动的开关草稿（点「重新写」之前不落盘）。 */
  draft: Record<string, boolean> | null;
  /** 草稿与 applied 不一致（任一开关被拨过）。 */
  dirty: boolean;
  status: StyleApplyStatus;
}

/** 出卡门槛（与 usecase `CARD_READY_CHOICES` 同一个数：8 次决策）。 */
export const STYLE_TOTAL_CHOICES = 8;

/** 规则上限（与 usecase `RULES_MAX` 同一个数：12；分类型 ≤4 由 buildStyleCard 管）。 */
export const STYLE_RULES_MAX = RULES_MAX;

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
  /** 规则卡右上计数：`9/12`（总上限 12，与 usecase `RULES_MAX` 一致）。 */
  ruleCount: (n: number): string => `${n}/${STYLE_RULES_MAX}`,
  /** 每条规则开关的无障碍名（prefix + 规则文案）。 */
  ruleSwitchLabel: (text: string): string => `开关规则：${text}`,
  /** `这张卡从你写的 ${paras} 段、${choices} 次选择里攒出来。只影响这一版。` */
  cardLine: (paras: number, choices: number): string =>
    `这张卡从你写的 ${paras} 段、${choices} 次选择里攒出来。只影响这一版。`,
  /** 面板顶的诚实说明（S5a）：只开关，不改字。 */
  readOnlyNote: '本期只能开关，不能改字。',
  /** layer='tune' 本期只占位（不渲染任何表单）。 */
  tuneNote: '本次微调先占个位：现在只有「我的文风卡」这一版。',
  loadingText: '正在读你的文风卡…',
  errorText: '文风卡没读出来。',
  errorRetry: '重试',
  /* ---- S5a：待生效条 / 底部两个按钮 / 恢复上次 ---- */
  pendingLabel: '待生效',
  pendingHint: '点「重新写」，这一次才用这张卡。',
  appliedFlag: '本次用这张卡',
  applyBtn: '重新写',
  dismissBtn: '先不用',
  resetBtn: '恢复上次',
  applyingText: '正在记下这几个开关…',
  discardToast: '改动没有用上',
  applyFailedToast: '开关没记上，已改回上次的。',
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
  return {
    open: false,
    layer: 'mine',
    anchor: null,
    card: null,
    cardStatus: 'idle',
    applied: null,
    draft: null,
    dirty: false,
    status: 'idle',
  };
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
    applied: null,
    draft: null,
    dirty: false,
    status: 'idle',
  };
}

/** 重新读卡（重试）：保留 open / anchor / layer，回到 loading 并清掉上一张卡与草稿。 */
export function stylePanelLoading(state: StylePanelState): StylePanelState {
  return { ...state, card: null, cardStatus: 'loading', applied: null, draft: null, dirty: false, status: 'idle' };
}

/** 卡上的规则开关快照（`enabled !== false` 为准；顺序与卡一致）。 */
function ruleMapOf(card: StyleCard | null | undefined): Record<string, boolean> {
  const rules: StyleRule[] = Array.isArray(card?.rules) ? (card as StyleCard).rules : [];
  const out: Record<string, boolean> = {};
  for (const r of rules) {
    const id = String(r.id ?? '');
    if (!id) continue;
    out[id] = r.enabled !== false;
  }
  return out;
}

function sameRuleMap(a: Record<string, boolean> | null, b: Record<string, boolean> | null): boolean {
  if (!a || !b) return a === b;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if ((a[k] !== false) !== (b[k] !== false)) return false;
  }
  return true;
}

/** 读到卡：`cardStatus: 'ready'`，并用卡上的规则开关初始化 applied / draft（dirty=false）。 */
export function stylePanelWithCard(state: StylePanelState, card: StyleCard): StylePanelState {
  const map = ruleMapOf(card);
  return {
    ...state,
    card,
    cardStatus: 'ready',
    applied: { ...map },
    draft: { ...map },
    dirty: false,
    status: 'idle',
  };
}

/** 读卡失败：`cardStatus: 'error'`（走错误态 + 重试，**不走空态**）。 */
export function stylePanelFailed(state: StylePanelState): StylePanelState {
  return { ...state, card: null, cardStatus: 'error', applied: null, draft: null, dirty: false, status: 'idle' };
}

/** 关闭面板：open:false / anchor:null / card:null / cardStatus:'idle'，草稿一并清掉；`layer` 保留。 */
export function closeStylePanelState(state: StylePanelState): StylePanelState {
  return {
    ...state,
    open: false,
    anchor: null,
    card: null,
    cardStatus: 'idle',
    applied: null,
    draft: null,
    dirty: false,
    status: 'idle',
  };
}

/* ======================= S5a：规则开关草稿（纯函数） ======================= */

/** 拨一条开关（只改 draft）：dirty = 草稿与 applied 不一致；编辑即清掉上次的 failed。 */
export function styleToggleRule(state: StylePanelState, ruleId: string, enabled: boolean): StylePanelState {
  const id = String(ruleId ?? '');
  if (!state || !id || !state.draft) return state;
  const draft = { ...state.draft, [id]: Boolean(enabled) };
  return {
    ...state,
    draft,
    dirty: !sameRuleMap(draft, state.applied),
    status: state.status === 'failed' ? 'idle' : state.status,
  };
}

/** 恢复上次：draft = applied（不碰正文，也不碰 undo 栈）；没有 applied 时原样返回。 */
export function styleResetDraft(state: StylePanelState): StylePanelState {
  if (!state || !state.applied) return state;
  return { ...state, draft: { ...state.applied }, dirty: false, status: 'idle' };
}

/** 草稿里「真正变了」的开关（draft 与 applied 不一致的条目；顺序跟 draft）。 */
export function styleApplyDiff(state: StylePanelState): { id: string; enabled: boolean }[] {
  if (!state || !state.draft) return [];
  const applied = state.applied ?? {};
  const out: { id: string; enabled: boolean }[] = [];
  for (const [id, v] of Object.entries(state.draft)) {
    const next = v !== false;
    const prev = applied[id] !== false;
    if (next !== prev) out.push({ id, enabled: next });
  }
  return out;
}

/** 当前草稿下「开着」的规则（给「重新写」的续写请求用；顺序固定 禁止→风险→鼓励 随卡序）。 */
export function styleEnabledRules(state: StylePanelState): { kind: string; text: string }[] {
  const card = state?.card ?? null;
  const rules: StyleRule[] = Array.isArray(card?.rules) ? card.rules : [];
  const draft = state?.draft ?? null;
  const out: { kind: string; text: string }[] = [];
  for (const r of rules) {
    const id = String(r.id ?? '');
    const on = draft && Object.prototype.hasOwnProperty.call(draft, id) ? draft[id] !== false : r.enabled !== false;
    const text = String(r.text ?? '').trim();
    if (on && text) out.push({ kind: String(r.kind ?? ''), text });
  }
  return out.slice(0, STYLE_RULES_MAX);
}

/** 「重新写」开始写盘：status='applying'（草稿保留，等结果）。 */
export function stylePanelApplying(state: StylePanelState): StylePanelState {
  return { ...state, status: 'applying' };
}

/** 写盘成功并生效：applied = draft，dirty=false，status='applied'；给了新 card 就用它（保持卡最新）。 */
export function stylePanelApplied(state: StylePanelState, card?: StyleCard | null): StylePanelState {
  const draft = state.draft ? { ...state.draft } : null;
  return {
    ...state,
    card: card ?? state.card,
    applied: draft,
    draft: draft ? { ...draft } : null,
    dirty: false,
    status: 'applied',
  };
}

/** 写盘失败并回滚：applied 不动、草稿回到 applied（开关拨回去），status='failed'。 */
export function stylePanelApplyFailed(state: StylePanelState): StylePanelState {
  return {
    ...state,
    draft: state.applied ? { ...state.applied } : state.draft,
    dirty: false,
    status: 'failed',
  };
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

/**
 * 规则卡行：符号取自 `kind`，开关状态以 `draft` 为准（没给 draft 就用卡上的 enabled）。
 * 只取卡上已有的规则（≤12），不造「添加」入口。
 */
export function styleRuleRows(
  card: StyleCard | null | undefined,
  draft?: Record<string, boolean> | null,
): StyleRuleRow[] {
  const rules: StyleRule[] = Array.isArray(card?.rules) ? (card as StyleCard).rules : [];
  return rules.map((r) => {
    const id = String(r.id ?? '');
    const fromDraft = draft && Object.prototype.hasOwnProperty.call(draft, id) ? draft[id] !== false : null;
    return {
      id,
      symbol: RULE_SYMBOL[String(r.kind)] ?? '＋',
      text: String(r.text ?? ''),
      enabled: fromDraft === null ? r.enabled !== false : fromDraft,
    };
  });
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
