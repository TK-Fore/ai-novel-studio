/**
 * 壳层 v2 · 图标轨黄点语义（FR-09 规则 11）。
 *
 * 每个工作区最多 1 个点（只表「有」，数字在状态栏）；多类并存取最高优先：
 * 琥珀「待处理」> 紫「AI 草稿未采纳」。处理后点与状态栏文字同源消失。
 */
export type WorkspaceKey = 'shelf' | 'write' | 'tree' | 'chapters' | 'settings' | 'map' | 'push';
export type BadgeKind = 'pending' | 'draft';
export type BadgeTone = 'none' | 'pending' | 'draft';

export interface WorkspaceBadge {
  tone: BadgeTone;
  count: number;
  kinds: BadgeKind[];
}

const PRIORITY: readonly BadgeKind[] = ['pending', 'draft'];

export function createBadgeStore(): {
  set(workspace: WorkspaceKey, kind: BadgeKind, count: number): void;
  clear(workspace: WorkspaceKey, kind?: BadgeKind): void;
  get(workspace: WorkspaceKey): WorkspaceBadge;
  summary(): { pending: number; draft: number };
  subscribe(fn: () => void): () => void;
} {
  const counts = new Map<string, Partial<Record<BadgeKind, number>>>();
  const listeners = new Set<() => void>();
  const emit = (): void => { listeners.forEach((fn) => fn()); };

  function get(workspace: WorkspaceKey): WorkspaceBadge {
    const row = counts.get(workspace) ?? {};
    const kinds = PRIORITY.filter((k) => (row[k] ?? 0) > 0);
    const tone: BadgeTone = kinds.length ? kinds[0]! : 'none';
    return { tone, count: kinds.reduce((sum, k) => sum + (row[k] ?? 0), 0), kinds };
  }

  function summary(): { pending: number; draft: number } {
    let pending = 0;
    let draft = 0;
    counts.forEach((row) => {
      pending += row.pending ?? 0;
      draft += row.draft ?? 0;
    });
    return { pending, draft };
  }

  return {
    set(workspace, kind, count) {
      const row = { ...(counts.get(workspace) ?? {}) };
      const next = Math.max(0, Math.floor(count));
      if (next === 0) delete row[kind];
      else row[kind] = next;
      counts.set(workspace, row);
      emit();
    },
    clear(workspace, kind) {
      if (!kind) counts.delete(workspace);
      else {
        const row = { ...(counts.get(workspace) ?? {}) };
        delete row[kind];
        counts.set(workspace, row);
      }
      emit();
    },
    get,
    summary,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
