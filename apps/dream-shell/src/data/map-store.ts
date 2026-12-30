/**
 * 世界地图仓的本地实现（MapRepo → localStorage / 内存兜底；T4 §12.5.1）。
 *
 * 分层位置：`ui → usecase → ports ← adapters`，本文件是 adapter（浏览器端）。
 * 桌面端（SQLite `map_graph` 表，blocks_json）与云端以后各写一份同形状实现即可换掉它。
 *
 * 口径（对齐 ports.ts 的 MapRepo）：
 *  - **一本书一张世界图**：`getMap(workId)` 按书取，没有返回 null；
 *  - `saveMap` 整图覆盖（版式编辑只改这里，不写世界事件、不产生节点）；
 *  - 脏数据逐条跳过（块/地点缺字段丢弃），坏 JSON 从空仓重来；读/写失败不抛。
 *
 * 键名只在本文件出现。
 */
import type { BlockDef, BlockKind, MapDef, PlaceDef, PlaceKind } from '@novel/contracts';
import type { MapRepo } from '@novel/usecase';
import type { StorageLike } from './style-card-store.js';

export const MAP_STORAGE_KEY = 'ai-novel-studio:map-v1';

export interface MapRepoOptions {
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

const BLOCK_KINDS = new Set(['region', 'building', 'passage', 'water', 'void']);
const PLACE_KINDS = new Set(['site', 'room', 'outdoor']);

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isBlockLike(item: unknown): item is BlockDef {
  if (!item || typeof item !== 'object') return false;
  const b = item as Partial<BlockDef>;
  if (typeof b.id !== 'string' || !b.id) return false;
  if (typeof b.name !== 'string') return false;
  if (!isNum(b.x) || !isNum(b.y) || !isNum(b.w) || !isNum(b.h)) return false;
  if (b.w <= 0 || b.h <= 0) return false;
  if (typeof b.kind !== 'string' || !BLOCK_KINDS.has(b.kind)) return false;
  return true;
}

function isPlaceLike(item: unknown): item is PlaceDef {
  if (!item || typeof item !== 'object') return false;
  const p = item as Partial<PlaceDef>;
  if (typeof p.id !== 'string' || !p.id) return false;
  if (typeof p.blockId !== 'string') return false;
  if (typeof p.name !== 'string') return false;
  if (!isNum(p.x) || !isNum(p.y) || !isNum(p.w) || !isNum(p.h)) return false;
  if (p.w <= 0 || p.h <= 0) return false;
  if (typeof p.kind !== 'string' || !PLACE_KINDS.has(p.kind)) return false;
  if (!Array.isArray(p.aliases)) return false;
  return true;
}

function normalizeMap(raw: unknown): MapDef | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Partial<MapDef>;
  if (typeof m.id !== 'string' || !m.id) return null;
  if (typeof m.workId !== 'string' || !m.workId) return null;
  if (typeof m.worldId !== 'string' || !m.worldId) return null;
  if (!isNum(m.width) || !isNum(m.height) || m.width <= 0 || m.height <= 0) return null;
  const coord = m.coord === 'free' ? 'free' : 'grid';
  const blocks = Array.isArray(m.blocks) ? m.blocks.filter(isBlockLike) : [];
  const places = Array.isArray(m.places)
    ? (m.places as unknown[]).filter(isPlaceLike).map((p) => ({ ...p, aliases: p.aliases.filter((a) => typeof a === 'string') }))
    : [];
  const out: MapDef = {
    id: m.id,
    workId: m.workId,
    worldId: m.worldId,
    width: m.width,
    height: m.height,
    coord,
    blocks: blocks.map((b) => ({ ...b, kind: b.kind as BlockKind })),
    places: places.map((p) => ({ ...p, kind: p.kind as PlaceKind })),
  };
  if (typeof m.parentMapId === 'string' && m.parentMapId) out.parentMapId = m.parentMapId;
  if (m.kind === 'world' || m.kind === 'city' || m.kind === 'building' || m.kind === 'floor') out.kind = m.kind;
  return out;
}

function parseStore(raw: string | null | undefined): Record<string, MapDef> {
  if (raw === null || raw === undefined || raw === '') return {};
  const parsed: unknown = JSON.parse(raw);
  const out: Record<string, MapDef> = {};
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      const m = normalizeMap(item);
      if (m) out[m.workId] = m;
    }
    return out;
  }
  if (parsed && typeof parsed === 'object') {
    for (const item of Object.values(parsed as Record<string, unknown>)) {
      const m = normalizeMap(item);
      if (m) out[m.workId] = m;
    }
  }
  return out;
}

/** 保存前的最小形状校验（非法 → ok:false，不写入）。 */
export function isSavableMap(m: unknown): m is MapDef {
  if (!m || typeof m !== 'object') return false;
  const x = m as Partial<MapDef>;
  if (typeof x.id !== 'string' || !x.id) return false;
  if (typeof x.workId !== 'string' || !x.workId) return false;
  if (typeof x.worldId !== 'string' || !x.worldId) return false;
  if (!isNum(x.width) || !isNum(x.height) || x.width <= 0 || x.height <= 0) return false;
  if (x.coord !== 'grid' && x.coord !== 'free') return false;
  if (!Array.isArray(x.blocks) || !Array.isArray(x.places)) return false;
  return true;
}

export function createLocalMapRepo(opts: MapRepoOptions = {}): MapRepo {
  const store: StorageLike = opts?.storage ?? defaultStorage() ?? memoryStorage();

  const read = (): Record<string, MapDef> | null => {
    try {
      return parseStore(store.getItem(MAP_STORAGE_KEY));
    } catch {
      return null;
    }
  };
  const write = (all: Record<string, MapDef>): boolean => {
    try {
      store.setItem(MAP_STORAGE_KEY, JSON.stringify(all));
      return true;
    } catch {
      return false;
    }
  };

  const getMap = async (workId: string): Promise<MapDef | null> => {
    const all = read();
    if (!all) return null;
    return all[workId] ?? null;
  };

  const saveMap = async (m: MapDef): Promise<{ ok: boolean }> => {
    if (!isSavableMap(m)) return { ok: false };
    const all = read();
    if (!all) return { ok: false };
    all[m.workId] = m;
    return { ok: write(all) };
  };

  return { getMap, saveMap };
}
