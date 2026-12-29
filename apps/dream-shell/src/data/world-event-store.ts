/**
 * 世界事件仓的本地实现（WorldEventRepo → localStorage / 内存兜底）。
 *
 * 分层位置：`ui → usecase → ports ← adapters`，本文件是 **adapter**（浏览器端）。
 * 桌面端（SQLite `world_events` 表）与云端（Prisma）以后各写一份同形状实现即可换掉它。
 *
 * 语义（对齐 `packages/usecase/src/ports.ts` 的 `WorldEventRepo`）：
 *  - append-only：只增不改；按 `id` / `contentHash` 幂等（重复追加 = no-op）；
 *  - `list(scope)` 按 `projectId/branchId/timelineId` 过滤（给了才比）；
 *  - 读/写失败不往上抛：读 → []，写 → `{ok:false, code:'write-failed'}`；
 *  - 脏数据逐条跳过，不让坏行打断整仓读取。
 *
 * 不写 `window` / `document`：只用 `globalThis` 与注入的 `storage`，node 环境可直接单测。
 * 参照 `style-card-store.ts` 的写法（StorageLike、defaultStorage/memoryStorage、键名只在本文件出现）。
 */
import type { WorldEvent } from '@novel/contracts';
import type { WorldEventRepo, WorldEventScope } from '@novel/usecase';
import type { StorageLike } from './style-card-store.js';

/** 新键（键名只在本文件出现，app.js / commands 不许写裸串）。 */
export const WORLD_EVENT_STORAGE_KEY = 'ai-novel-studio:world-events-v1';

export interface WorldEventRepoOptions {
  /** 注入存储；缺省走全局 localStorage，再不行退化为内存。 */
  storage?: StorageLike | null;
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

const ENTITY_TYPES_SET = new Set(['character', 'item', 'location', 'faction', 'plot', 'rule']);

/** 逐条白名单：结构不对的事件直接跳过（脏数据不进快照）。 */
function isWorldEventLike(item: unknown): item is WorldEvent {
  if (!item || typeof item !== 'object') return false;
  const e = item as Partial<WorldEvent>;
  if (typeof e.id !== 'string' || !e.id) return false;
  if (typeof e.projectId !== 'string' || typeof e.branchId !== 'string' || typeof e.timelineId !== 'string') return false;
  if (typeof e.storyTime !== 'number' || !Number.isFinite(e.storyTime)) return false;
  if (typeof e.type !== 'string' || typeof e.entityId !== 'string' || typeof e.attribute !== 'string') return false;
  if (typeof e.entityType !== 'string' || !ENTITY_TYPES_SET.has(e.entityType)) return false;
  if (!e.valid || typeof e.valid !== 'object') return false;
  if (typeof e.valid.from !== 'number' || !Number.isFinite(e.valid.from)) return false;
  if (!(e.valid.to === null || (typeof e.valid.to === 'number' && Number.isFinite(e.valid.to)))) return false;
  if (typeof e.contentHash !== 'string' || !e.contentHash) return false;
  return true;
}

function parseEvents(raw: string | null | undefined): WorldEvent[] {
  if (raw === null || raw === undefined || raw === '') return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  const out: WorldEvent[] = [];
  for (const item of parsed) {
    if (!isWorldEventLike(item)) continue;
    out.push({
      ...item,
      valid: { from: item.valid.from, to: item.valid.to },
      causeEventIds: Array.isArray(item.causeEventIds) ? [...item.causeEventIds] : [],
      requires: Array.isArray(item.requires) ? [...item.requires] : [],
      source: typeof item.source === 'string' ? item.source : 'user',
      recordedAt: typeof item.recordedAt === 'string' ? item.recordedAt : new Date(0).toISOString(),
    });
  }
  return out;
}

function matchesScope(e: WorldEvent, scope: Partial<WorldEventScope>): boolean {
  if (scope.projectId !== undefined && e.projectId !== scope.projectId) return false;
  if (scope.branchId !== undefined && e.branchId !== scope.branchId) return false;
  if (scope.timelineId !== undefined && e.timelineId !== scope.timelineId) return false;
  return true;
}

/**
 * 建一个本地世界事件仓（append-only）。
 * `append` 幂等：同 id 或同 contentHash 再写是 no-op；写入条数以实际新增为准。
 */
export function createLocalWorldEventRepo(opts: WorldEventRepoOptions = {}): WorldEventRepo {
  const store: StorageLike = opts?.storage ?? defaultStorage() ?? memoryStorage();

  const readRaw = (): string | null | undefined => {
    try {
      return store.getItem(WORLD_EVENT_STORAGE_KEY);
    } catch {
      return undefined;
    }
  };
  const writeRaw = (value: string): boolean => {
    try {
      store.setItem(WORLD_EVENT_STORAGE_KEY, value);
      return true;
    } catch {
      return false;
    }
  };

  const list = async (scope: Partial<WorldEventScope>): Promise<WorldEvent[]> => {
    try {
      const raw = readRaw();
      if (raw === undefined) return [];
      return parseEvents(raw).filter((e) => matchesScope(e, scope));
    } catch {
      return [];
    }
  };

  const append = async (events: readonly WorldEvent[]): Promise<{ ok: true; appended: number } | { ok: false; code: 'write-failed' }> => {
    try {
      const raw = readRaw();
      if (raw === undefined) return { ok: false, code: 'write-failed' };
      let existing: WorldEvent[];
      try {
        existing = parseEvents(raw);
      } catch {
        existing = []; // 坏 JSON 不阻断新写入：从空仓重来（旧脏数据没有可救的）
      }
      const seenId = new Set(existing.map((e) => e.id));
      const seenHash = new Set(existing.map((e) => e.contentHash));
      let appended = 0;
      for (const e of events) {
        if (!isWorldEventLike(e)) continue;
        if (seenId.has(e.id) || seenHash.has(e.contentHash)) continue;
        seenId.add(e.id);
        seenHash.add(e.contentHash);
        existing.push(e);
        appended += 1;
      }
      if (appended === 0) return { ok: true, appended: 0 };
      if (!writeRaw(JSON.stringify(existing))) return { ok: false, code: 'write-failed' };
      return { ok: true, appended };
    } catch {
      return { ok: false, code: 'write-failed' };
    }
  };

  return { append, list };
}
