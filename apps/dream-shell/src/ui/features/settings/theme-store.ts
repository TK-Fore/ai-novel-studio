/**
 * F2 主题桥（命令式岛，.ts 非 JSX —— 静态断言可用 blankComments 读文本）。
 *
 * 从 app.js 搬出的「设置 / 主题」纯逻辑（THEME_LIST / themeInfo / applyTheme /
 * rememberThemePair / lastOf / toggleTheme），唯一行为变化是**多了一份订阅**：
 * React 侧（SettingsIsland 的 ThemeButton / SbThemeButton / ThemeGrid）用
 * useSyncExternalStore 读 getTheme()，命令式侧（app.js 手机动作表 / 打开设置）照旧调函数。
 *
 * 口径（与现网逐字一致）：
 *  - 5 套主题：暗 3（graphite / charcoal / contrast）+ 明 2（paper / day）；
 *    `dark` / `light` 是别名 → graphite / paper；未知 id 回落第一套。
 *  - 写 `<html data-theme>` + `style.colorScheme`（首屏防闪的内联脚本读同一个键）；
 *  - 持久化键只认 STORAGE_KEYS.theme（不写裸串）；明/暗各自最近一套走 lastThemeKey(mode)；
 *  - 切换前先 rememberThemePair()（记住「切换前」那套），与旧 toggleTheme 的次序一致。
 *
 * ⚠ 不许与 src/theme.ts（旧 React demo 的）混用：那份是别的页面用的，这是 app.js 的现网 5 套。
 */
import { STORAGE_KEYS, lastThemeKey } from '../../services/persist';

export type ThemeMode = 'dark' | 'light';

export interface ThemeInfo {
  id: string;
  name: string;
  mode: ThemeMode;
  /** 主题卡的副标题（原 index.html 的 .tc-desc 文案，随节点迁到数据里）。 */
  desc: string;
}

/** 主题目录：暗色 3 套 + 明色 2 套；全部颜色在 shell.css 里按 data-theme 定义。 */
export const THEME_LIST: readonly ThemeInfo[] = [
  { id: 'graphite', name: '石墨靛', mode: 'dark', desc: '暗色 · 冷调深蓝' },
  { id: 'charcoal', name: '中性炭', mode: 'dark', desc: '暗色 · 零色温' },
  { id: 'contrast', name: '高对比', mode: 'dark', desc: '暗色 · 强对比' },
  { id: 'paper', name: '暖纸', mode: 'light', desc: '明色 · 暖米纸' },
  { id: 'day', name: '素白', mode: 'light', desc: '明色 · 冷白' },
];

/** 主题卡的三个色块（原 index.html 各卡 .tc-swatch 的内联 hex，原样迁来）。 */
export const THEME_SWATCH: Record<string, readonly [string, string, string]> = {
  graphite: ['#0d1016', '#202733', '#f1f0eb'],
  charcoal: ['#131314', '#232325', '#f0f0ee'],
  contrast: ['#000000', '#1c1c22', '#ffffff'],
  paper: ['#f4f2ec', '#fffefb', '#23211d'],
  day: ['#f1f3f5', '#ffffff', '#1a1e24'],
};

const ALIAS: Record<string, string> = { dark: 'graphite', light: 'paper' };

/** id（含 dark / light 别名）→ 主题信息；未知回落第一套（与旧 themeInfo 一致）。 */
export function themeInfo(id: string | null | undefined): ThemeInfo {
  const key = ALIAS[id ?? ''] || id;
  for (const t of THEME_LIST) if (t.id === key) return t;
  return THEME_LIST[0]!;
}

let current = THEME_LIST[0]!.id;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((l) => l());
}

/** 当前主题 id（React 的 getSnapshot：返回原始字符串，天然稳定）。 */
export function getTheme(): string {
  return current;
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 记住明 / 暗各自最近用的一套，☀/☾ 一键在两组之间来回切。 */
function rememberThemePair(): void {
  try {
    const mode = themeInfo(current).mode;
    localStorage.setItem(lastThemeKey(mode), current);
  } catch {
    /* 隐私模式无 localStorage：记住最近一套是锦上添花，失败不打断切换 */
  }
}

function lastOf(mode: ThemeMode, fallback: string): string {
  try {
    const v = localStorage.getItem(lastThemeKey(mode));
    if (v && themeInfo(v).id === v) return v;
  } catch {
    /* 读不到就回落 */
  }
  return fallback;
}

/** 把主题写到根元素（data-theme 由 shell.css / tokens.css 的 5 套主题消费）。 */
function applyThemeDom(): void {
  if (typeof document === 'undefined') return;
  const info = themeInfo(current);
  document.documentElement.setAttribute('data-theme', info.id);
  document.documentElement.style.colorScheme = info.mode;
}

/** 启动时调一次：从 localStorage 读回主题（首屏防闪的内联脚本读的是同一个键）并落到 DOM。 */
export function initTheme(): void {
  current = THEME_LIST[0]!.id;
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.theme);
    if (saved) current = themeInfo(saved).id;
  } catch {
    /* 读不到 → 用默认那套 */
  }
  applyThemeDom();
  notify();
}

/** 切到指定主题：先记住切换前那套（明/暗各记一套）→ 落 DOM → 写 localStorage → 通知 React。 */
export function setTheme(id: string): void {
  rememberThemePair();
  const info = themeInfo(id);
  current = info.id;
  try {
    localStorage.setItem(STORAGE_KEYS.theme, current);
  } catch {
    /* 写不进就只在本次会话生效（与旧实现一致） */
  }
  applyThemeDom();
  notify();
}

/** ☀ / ☾：在明暗两组之间来回切，各自回到最近用过的那套。 */
export function toggleTheme(): void {
  const mode = themeInfo(current).mode;
  setTheme(mode === 'dark' ? lastOf('light', 'paper') : lastOf('dark', 'graphite'));
}
