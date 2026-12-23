/**
 * localStorage 键的唯一注册处。
 *
 * 原来这些键以裸字符串散在 app.js 里（'ai-novel-studio:last-dark' 有几处是拼出来的），
 * 改键名只能全文搜索。这里集中成一张表，并提供「读写都不抛」的薄封装
 *（隐私模式下 localStorage 会直接抛，现网每处都套了 try/catch —— 收进来省得再抄）。
 *
 * **不改任何键名**：这些都是现网已经在用的键，改了等于清空用户存档。
 */

export const STORAGE_KEYS = {
  theme: 'ai-novel-studio:theme',
  workspace: 'ai-novel-studio:workspace',
  editorFontSize: 'ai-novel-studio:editor-font-size',
  originCollapsed: 'ai-novel-studio:origin-collapsed',
  sidebarCollapsed: 'ai-novel-studio:sidebar-collapsed',
  lastDark: 'ai-novel-studio:last-dark',
  lastLight: 'ai-novel-studio:last-light',
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];

/** 只依赖这三个方法 —— 测试塞个 Map 版即可。 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PersistService {
  /** 读字符串；不存在/读失败 → null（永不抛）。 */
  get(key: string): string | null;
  /** 写字符串；返回是否成功（失败不抛，交给调用方决定要不要记日志）。 */
  set(key: string, value: string): boolean;
  /** 删键；返回是否成功。 */
  remove(key: string): boolean;
  /** 读 JSON；解析失败 → null。 */
  getJSON<T = unknown>(key: string): T | null;
  /** 写 JSON；序列化失败或写失败 → false。 */
  setJSON(key: string, value: unknown): boolean;
}

export function defaultStorage(): StorageLike | null {
  try {
    const g = globalThis as { localStorage?: StorageLike };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

export function createPersist(storage?: StorageLike | null): PersistService {
  // undefined → 用真实 localStorage；显式 null → 「没有存储」（单测/隐私模式）
  const store = storage === undefined ? defaultStorage() : storage;
  return {
    get: (key) => {
      if (!store) return null;
      try {
        return store.getItem(key);
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      if (!store) return false;
      try {
        store.setItem(key, value);
        return true;
      } catch {
        return false;
      }
    },
    remove: (key) => {
      if (!store) return false;
      try {
        store.removeItem(key);
        return true;
      } catch {
        return false;
      }
    },
    getJSON: <T>(key: string): T | null => {
      const raw = ((): string | null => {
        if (!store) return null;
        try {
          return store.getItem(key);
        } catch {
          return null;
        }
      })();
      if (raw === null) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    },
    setJSON: (key, value) => {
      if (!store) return false;
      try {
        store.setItem(key, JSON.stringify(value));
        return true;
      } catch {
        return false;
      }
    },
  };
}

export const persist: PersistService = createPersist();

/** 「上次某个主题色模式下用的哪套主题」的键（app.js 原来在字符串里拼 `'last-' + mode`）。 */
export function lastThemeKey(mode: 'dark' | 'light'): StorageKey {
  return mode === 'dark' ? STORAGE_KEYS.lastDark : STORAGE_KEYS.lastLight;
}