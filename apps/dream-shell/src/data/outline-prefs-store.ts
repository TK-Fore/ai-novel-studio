/**
 * T5 · 章纲偏好（本地软偏好，不是核心数据）：只记两件事 ——
 *  - `noHookAsk`：作者点过「以后不再问」→ 章末钩子软提示不再弹；
 *  - `asked`：已提示过的节点 id（同一节点只问一次；§13.8「只在章写完时弹一次」）。
 *
 * 键名只在本文件出现（不动 ui/services/persist.ts 的 STORAGE_KEYS 精确形状）。
 * 读写失败不抛（提示是软的，绝不打断写作）。
 */
import type { StorageLike } from './style-card-store.js';

export const OUTLINE_PREFS_STORAGE_KEY = 'ai-novel-studio:outline-prefs-v1';

export interface OutlinePrefs {
  noHookAsk: boolean;
  asked: Record<string, true>;
}

export interface OutlinePrefsRepo {
  get(): OutlinePrefs;
  hasAsked(nodeId: string): boolean;
  markAsked(nodeId: string): void;
  setNoHookAsk(v: boolean): void;
}

function defaultStorage(): StorageLike | null {
  try {
    const g = globalThis as { localStorage?: StorageLike };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

export function createLocalOutlinePrefsRepo(opts: { storage?: StorageLike | null } = {}): OutlinePrefsRepo {
  const store: StorageLike = opts?.storage ?? defaultStorage() ?? memoryStorage();

  const read = (): OutlinePrefs => {
    try {
      const raw = store.getItem(OUTLINE_PREFS_STORAGE_KEY);
      if (!raw) return { noHookAsk: false, asked: {} };
      const parsed = JSON.parse(raw) as Partial<OutlinePrefs>;
      const asked: Record<string, true> = {};
      if (parsed && parsed.asked && typeof parsed.asked === 'object') {
        for (const k of Object.keys(parsed.asked)) if ((parsed.asked as Record<string, unknown>)[k]) asked[k] = true;
      }
      return { noHookAsk: !!(parsed && parsed.noHookAsk), asked };
    } catch {
      return { noHookAsk: false, asked: {} };
    }
  };

  const write = (p: OutlinePrefs): void => {
    try {
      store.setItem(OUTLINE_PREFS_STORAGE_KEY, JSON.stringify(p));
    } catch {
      /* 存不了就算了：提示是软的 */
    }
  };

  return {
    get: read,
    hasAsked: (nodeId) => !!nodeId && !!read().asked[nodeId],
    markAsked: (nodeId) => {
      if (!nodeId) return;
      const p = read();
      if (p.asked[nodeId]) return;
      p.asked[nodeId] = true;
      write(p);
    },
    setNoHookAsk: (v) => {
      const p = read();
      p.noHookAsk = !!v;
      write(p);
    },
  };
}
