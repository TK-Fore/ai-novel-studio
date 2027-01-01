/**
 * FR-03 C「先不绑」静默标记（按作品 / 章节持久化）。
 * 键注册在本 feature（与 style-card-store / plugins host 同口径；STORAGE_KEYS 7 键保持不变）。
 */
import { createPersist } from '../../services/persist';

export const BIND_SKIP_KEY = 'ai-novel-studio:bind-skip-v1';

const persist = createPersist();

type SkipMap = Record<string, Record<string, boolean>>;

function read(): SkipMap {
  const raw = persist.getJSON<unknown>(BIND_SKIP_KEY);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as SkipMap) : {};
}

export function isBindSkipped(workId: string, docId: string): boolean {
  return read()[workId]?.[docId] === true;
}

export function markBindSkipped(workId: string, docId: string): void {
  const map = read();
  map[workId] = map[workId] || {};
  map[workId]![docId] = true;
  persist.setJSON(BIND_SKIP_KEY, map);
}

export function clearBindSkipped(workId: string, docId: string): void {
  const map = read();
  if (map[workId]?.[docId]) {
    delete map[workId]![docId];
    persist.setJSON(BIND_SKIP_KEY, map);
  }
}
