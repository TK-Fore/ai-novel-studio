import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME,
  THEME_STORAGE_KEY,
  applyTheme,
  nextTheme,
  readStoredTheme,
  resolveInitialTheme,
  storeTheme,
  type ThemeStorage,
} from '../theme.js';

function memoryStorage(seed: Record<string, string> = {}): ThemeStorage & { data: Record<string, string> } {
  const data: Record<string, string> = { ...seed };
  return {
    data,
    getItem: (k) => (k in data ? data[k]! : null),
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

describe('主题偏好（默认暗色）', () => {
  it('没有任何记录时默认暗色，不跟随系统', () => {
    expect(DEFAULT_THEME).toBe('dark');
    expect(resolveInitialTheme(memoryStorage())).toBe('dark');
    expect(resolveInitialTheme(null)).toBe('dark');
  });

  it('非法值（旧版 / 脏数据）回落暗色', () => {
    expect(readStoredTheme(memoryStorage({ [THEME_STORAGE_KEY]: 'sepia' }))).toBeNull();
    expect(resolveInitialTheme(memoryStorage({ [THEME_STORAGE_KEY]: '' }))).toBe('dark');
  });

  it('存过的明色 / 暗色都被尊重', () => {
    expect(resolveInitialTheme(memoryStorage({ [THEME_STORAGE_KEY]: 'light' }))).toBe('light');
    expect(resolveInitialTheme(memoryStorage({ [THEME_STORAGE_KEY]: 'dark' }))).toBe('dark');
  });

  it('写入后可读回（保存键与 index.html 首屏脚本一致）', () => {
    const s = memoryStorage();
    storeTheme('light', s);
    expect(s.data[THEME_STORAGE_KEY]).toBe('light');
    expect(resolveInitialTheme(s)).toBe('light');
    expect(THEME_STORAGE_KEY).toBe('dream-shell.theme');
  });

  it('存储抛错（隐私模式）不崩，退回默认暗色 / 静默忽略写入', () => {
    const broken: ThemeStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readStoredTheme(broken)).toBeNull();
    expect(resolveInitialTheme(broken)).toBe('dark');
    expect(() => storeTheme('light', broken)).not.toThrow();
  });

  it('applyTheme 同步 data-theme 与原生控件 color-scheme', () => {
    const root = { dataset: {}, style: {} } as unknown as HTMLElement;
    applyTheme('light', root);
    expect(root.dataset.theme).toBe('light');
    expect(root.style.colorScheme).toBe('light');
    applyTheme('dark', root);
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
  });

  it('nextTheme 只在明 / 暗之间切换', () => {
    expect(nextTheme('dark')).toBe('light');
    expect(nextTheme('light')).toBe('dark');
  });
});
