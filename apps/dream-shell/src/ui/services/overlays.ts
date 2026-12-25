/**
 * 遮挡判定唯一真源。
 *
 * 背景：原来 app.js 里有两份「浮标要不要让位」的条件——
 *   updateMobileBar（手机，8 项齐全）与 updateGhostPill（桌面，缺 sidebar.open + actionSheet）。
 * 两份清单靠人眼保持相等必然漂移（实测已漂移），所以收成一份 blockedFor(s)。
 *
 * 口径（与设计/PM 定稿一致，不要改）：
 *  - 入参是 8 个布尔，**没有 kind 参数**（"手机版/桌面版"两套清单不许靠参数分叉）；
 *  - 8 项：dreamLayer / exportModal / settingsModal / trashModal / logModal / drawer / actionSheet / sidebar.open；
 *  - `s.missing === true`（取不到元素）⇒ 视为被挡住。这是**保旧行为**：原来写的是
 *    `!dreamLayer || !dreamLayer.hidden`，元素没了就一律抑制，不显假读数；
 *  - 判定顺序（C10，也是 S8 曝光分母的口径）：blocked → 锚点 isConnected → 视口。
 *    三步的顺序由 lookAt() 一个函数钉住，调用方不许自己重排。
 *
 * 用户可见变化只有一条：768–1023 开侧栏时 pill/bar 不再盖住侧栏
 *（原来桌面路径根本没判 sidebar.open；≥1024 侧栏是内联栅格列、不置 .open，所以无影响）。
 */

/** 8 个 blocker 的完整清单（顺序即文档顺序，测试按此表逐项打表）。 */
export const BLOCKER_KEYS = [
  'dreamLayer',
  'exportModal',
  'settingsModal',
  'trashModal',
  'logModal',
  'drawer',
  'actionSheet',
  'sidebar',
] as const;

export type BlockerKey = (typeof BLOCKER_KEYS)[number];

/**
 * `true` = 这一项**开着**（会挡住浮标）。
 * `missing` = 取不到 DOM 元素（或没有可判定的状态）→ fault-safe 地当成被挡住。
 */
export interface BlockedSources {
  dreamLayer: boolean;
  exportModal: boolean;
  settingsModal: boolean;
  trashModal: boolean;
  logModal: boolean;
  drawer: boolean;
  actionSheet: boolean;
  sidebar: boolean;
  missing?: boolean;
}

/** 唯一的遮挡判定。无 kind 参数 —— 两处调用点必须传同一形状的 s。 */
export function blockedFor(s: BlockedSources): boolean {
  if (!s) return true; // 入参都没有：按 blocked 处理（fail-safe）
  if (s.missing === true) return true;
  return (
    s.dreamLayer === true ||
    s.exportModal === true ||
    s.settingsModal === true ||
    s.trashModal === true ||
    s.logModal === true ||
    s.drawer === true ||
    s.actionSheet === true ||
    s.sidebar === true
  );
}

/**
 * 从 DOM 元素取值 → BlockedSources。缺元素就在 `missing` 上留痕。
 *
 * 入参只要求 `{ hidden?: boolean; classList?: { contains(c: string): boolean } }`，
 * 不写死 HTMLElement，测试可以直接塞 `{hidden:false}` 这类最小对象。
 */
export interface LayerLike {
  hidden?: boolean;
  /** F11：layerStack 快照路径的「开着」标志（app.js 传 `{ open: drawerShown }`）。 */
  open?: boolean;
  classList?: { contains(c: string): boolean } | null;
}

export interface DomBlockerSet {
  dreamLayer?: LayerLike | null;
  exportModal?: LayerLike | null;
  settingsModal?: LayerLike | null;
  trashModal?: LayerLike | null;
  logModal?: LayerLike | null;
  /** 章节抽屉 / 候选抽屉：classList.contains('open') 或 open === true 任一算开（F11 起 app.js 传 `{open: drawerShown}`）。 */
  drawer?: LayerLike | null;
  /** 底部 action sheet：用 `hidden` 判。 */
  actionSheet?: LayerLike | null;
  /** 侧栏（移动端覆盖层态）：用 `classList.contains('open')` 判。 */
  sidebar?: LayerLike | null;
}

/** 用 `hidden` 判「开着」的层。 */
function isShown(el: LayerLike | null | undefined): boolean {
  return !!el && el.hidden === false;
}

/** 用 `.open` 类判「开着」的层（侧栏 / 旧抽屉）。 */
function hasOpenClass(el: LayerLike | null | undefined): boolean {
  return !!el && !!el.classList && el.classList.contains('open');
}

/** 抽屉：`.open` 类（旧 DOM 路径）或 `open === true`（F11 起 layerStack 快照路径）都算开。 */
function isDrawerOpen(el: LayerLike | null | undefined): boolean {
  return hasOpenClass(el) || (!!el && el.open === true);
}

/**
 * 把 DOM 元素摊成 BlockedSources。
 * 任何一个应当存在的元素为 null/undefined → `missing: true`（保旧 fail-safe）。
 */
export function blockersFromDom(els: DomBlockerSet): BlockedSources {
  const mustHave: Array<LayerLike | null | undefined> = [
    els.dreamLayer,
    els.exportModal,
    els.settingsModal,
    els.trashModal,
    els.logModal,
    els.drawer,
    els.actionSheet,
    els.sidebar,
  ];
  // 旧代码写的是 `!logModal || !logModal.hidden`：**缺了也算挡住**（fail-safe）。
  // 所以 logModal 同样进 mustHave；八项任一缺失都走 missing ⇒ blockedFor 返 true。
  const missing = mustHave.some((e) => !e);
  return {
    dreamLayer: isShown(els.dreamLayer),
    exportModal: isShown(els.exportModal),
    settingsModal: isShown(els.settingsModal),
    trashModal: isShown(els.trashModal),
    logModal: isShown(els.logModal),
    drawer: isDrawerOpen(els.drawer),
    actionSheet: isShown(els.actionSheet),
    sidebar: hasOpenClass(els.sidebar),
    missing,
  };
}

/* ================= C10：判定顺序 =================
 *
 * 三步顺序在 app.js 里由 `||` 短路 + 提前 return 保证：
 *   blocked（blockedFor） → 锚点 isConnected → 视口（anchor.isInPane）
 * 它们也是 S8 曝光分母（「曝光」= 未被遮挡）的口径，所以不许调序、不许合并。
 * app.js 的两处早退（updateMobileBar 的 `if (!blocked)` / updateGhostPill 的
 * `if (blocked) { ...; return; }`）都保持「blocked 先算先退」，见 e2-wiring 的静态断言。
 */