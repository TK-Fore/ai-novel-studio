/**
 * 主题（明 / 暗）—— 纯 Shell 层外观偏好，与 Kernel / 世界状态无关。
 *
 * 规则：
 * - 默认暗色：用户没有存过选择时一律暗色（不跟随系统，与「梦境」产品基调一致）。
 * - 唯一持久化位置：localStorage['dream-shell.theme']。
 * - index.html 首屏内联脚本读取同一个键，避免刷新时先白后黑的闪烁。
 */

export type Theme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'dream-shell.theme';
export const DEFAULT_THEME: Theme = 'dark';

export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function isTheme(value: unknown): value is Theme {
  return value === 'dark' || value === 'light';
}

function safeLocalStorage(): ThemeStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * 读取已保存主题。无记录 / 值非法 / 存储不可用 → null，由调用方回落到默认暗色。
 * 显式传 storage=null 表示「明确没有存储」（供测试与无 DOM 环境使用）。
 */
export function readStoredTheme(storage?: ThemeStorage | null): Theme | null {
  const store = storage === undefined ? safeLocalStorage() : storage;
  if (!store) return null;
  try {
    const raw = store.getItem(THEME_STORAGE_KEY);
    return isTheme(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function resolveInitialTheme(storage?: ThemeStorage | null): Theme {
  return readStoredTheme(storage) ?? DEFAULT_THEME;
}

export function storeTheme(theme: Theme, storage?: ThemeStorage | null): void {
  const store = storage === undefined ? safeLocalStorage() : storage;
  if (!store) return;
  try {
    store.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // 隐私模式 / 配额满：仅本次会话生效，不打断使用
  }
}

/** 把主题写到 <html data-theme>，并同步原生控件配色（select / 滚动条 / 输入光标）。 */
export function applyTheme(theme: Theme, root?: HTMLElement | null): void {
  const el = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
  if (!el) return;
  el.dataset.theme = theme;
  el.style.colorScheme = theme;
}

export function nextTheme(theme: Theme): Theme {
  return theme === 'dark' ? 'light' : 'dark';
}
