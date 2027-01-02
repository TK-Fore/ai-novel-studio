/**
 * 壳层 v2 · 标签页 session store（FR-09 规则 8 / FR-11）。
 *
 * 纯逻辑、无 DOM 写入；只有 `safeStorage()` 读 window.localStorage，测试可注入内存 Storage。
 * 标签保留滚动位置与光标：`viewState` 按 tabId 记录，切标签时由装配层恢复。
 */
export type TabKind = 'chapter' | 'tree' | 'overview' | 'push' | 'map';

export interface ShellTab {
  id: string;
  kind: TabKind;
  refId: string;
  title: string;
  dirty: boolean;
}

export interface TabInput {
  id?: string;
  kind: TabKind;
  refId: string;
  title: string;
  dirty?: boolean;
}

export interface TabStore {
  getTabs(): ShellTab[];
  getActiveId(): string | null;
  getActive(): ShellTab | null;
  open(input: TabInput): ShellTab;
  /** ⌘W：dirty 标签不直接关，返回 needsConfirm=true 供调用方先问。 */
  close(id: string): { closed: ShellTab | null; needsConfirm: boolean };
  /** 确认后强制关：压入恢复栈。 */
  forceClose(id: string): ShellTab | null;
  /** ⌘⇧T：恢复最近关闭的标签。 */
  restore(): ShellTab | null;
  activate(id: string): boolean;
  reorder(fromId: string, toId: string): boolean;
  markDirty(id: string, dirty: boolean): void;
  capture(id: string, state: unknown): void;
  viewState(id: string): unknown;
  subscribe(fn: () => void): () => void;
  save(): void;
}

export const TABS_STORAGE_KEY = 'ai-novel-studio:v2-tabs-v1';

interface TabSnapshot {
  tabs: ShellTab[];
  activeId: string | null;
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function loadSnapshot(storage: Storage | null): TabSnapshot {
  if (!storage) return { tabs: [], activeId: null };
  try {
    const raw = storage.getItem(TABS_STORAGE_KEY);
    if (!raw) return { tabs: [], activeId: null };
    const parsed = JSON.parse(raw) as TabSnapshot;
    if (!parsed || !Array.isArray(parsed.tabs)) return { tabs: [], activeId: null };
    const tabs = parsed.tabs.filter(
      (t): t is ShellTab =>
        Boolean(t && typeof t.id === 'string' && typeof t.kind === 'string' && typeof t.title === 'string'),
    ).map((t) => ({ ...t, dirty: Boolean(t.dirty), refId: String(t.refId ?? '') }));
    const activeId = tabs.some((t) => t.id === parsed.activeId) ? parsed.activeId : (tabs[0]?.id ?? null);
    return { tabs, activeId };
  } catch {
    return { tabs: [], activeId: null };
  }
}

export function createTabStore(options: {
  storage?: Storage | null;
  idSeq?: () => string;
  initial?: TabInput[];
} = {}): TabStore {
  const storage = options.storage === undefined ? safeStorage() : options.storage;
  let seq = 0;
  const uid = options.idSeq ?? (() => `tab-${Date.now().toString(36)}-${++seq}`);
  const init = loadSnapshot(storage);
  let tabs: ShellTab[] = init.tabs.length ? init.tabs : (options.initial ?? []).map((t) => ({
    id: t.id ?? uid(), kind: t.kind, refId: t.refId, title: t.title, dirty: Boolean(t.dirty),
  }));
  let activeId: string | null = init.tabs.length ? init.activeId : (tabs[0]?.id ?? null);
  let closedStack: ShellTab[] = [];
  const viewStates = new Map<string, unknown>();
  const listeners = new Set<() => void>();

  function emit(): void { listeners.forEach((fn) => fn()); }
  function save(): void {
    if (!storage) return;
    try { storage.setItem(TABS_STORAGE_KEY, JSON.stringify({ tabs, activeId })); } catch { /* 配额满不打断 */ }
  }
  function commit(): void { save(); emit(); }
  function find(id: string): ShellTab | undefined { return tabs.find((t) => t.id === id); }

  return {
    getTabs: () => tabs.slice(),
    getActiveId: () => activeId,
    getActive: () => (activeId ? find(activeId) ?? null : null),
    open(input) {
      const existing = tabs.find((t) => t.kind === input.kind && t.refId === input.refId);
      if (existing) {
        activeId = existing.id;
        commit();
        return existing;
      }
      const tab: ShellTab = {
        id: input.id ?? uid(),
        kind: input.kind,
        refId: input.refId,
        title: input.title,
        dirty: Boolean(input.dirty),
      };
      tabs = [...tabs, tab];
      activeId = tab.id;
      commit();
      return tab;
    },
    close(id) {
      const tab = find(id);
      if (!tab) return { closed: null, needsConfirm: false };
      if (tab.dirty) return { closed: null, needsConfirm: true };
      return { closed: this.forceClose(id), needsConfirm: false };
    },
    forceClose(id) {
      const idx = tabs.findIndex((t) => t.id === id);
      if (idx < 0) return null;
      const [tab] = tabs.splice(idx, 1);
      if (!tab) return null;
      closedStack = [...closedStack, tab];
      if (activeId === id) activeId = tabs[Math.min(idx, tabs.length - 1)]?.id ?? null;
      commit();
      return tab;
    },
    restore() {
      const tab = closedStack.pop();
      if (!tab) return null;
      tabs = [...tabs, tab];
      activeId = tab.id;
      commit();
      return tab;
    },
    activate(id) {
      if (!find(id)) return false;
      activeId = id;
      commit();
      return true;
    },
    reorder(fromId, toId) {
      const from = tabs.findIndex((t) => t.id === fromId);
      const to = tabs.findIndex((t) => t.id === toId);
      if (from < 0 || to < 0 || from === to) return false;
      const next = tabs.slice();
      const [moved] = next.splice(from, 1);
      if (!moved) return false;
      next.splice(to, 0, moved);
      tabs = next;
      commit();
      return true;
    },
    markDirty(id, dirty) {
      const tab = find(id);
      if (!tab || tab.dirty === dirty) return;
      tab.dirty = dirty;
      commit();
    },
    capture(id, state) { viewStates.set(id, state); },
    viewState(id) { return viewStates.get(id); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    save,
  };
}
