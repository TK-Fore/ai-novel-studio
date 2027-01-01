/**
 * 章节回收站（纯函数，零 DOM 依赖，可单测）。
 *
 * 语义：删除章节只是「移入回收站」；回收站里的章节可恢复；只有「彻底删除 / 清空回收站」
 * 才真正丢弃。回收站快照随工作区一起持久化（浏览器 localStorage / 桌面 SQLite）。
 *
 * 本模块不依赖 workspace-store，避免循环依赖；`IdSeq` 仅作类型引用（id-seq.ts 不依赖本文件）。
 */

import type { IdSeq } from './id-seq.js';

export interface TrashPara {
  id: string;
  text: string;
  ai: boolean;
}

/** 回收站条目 = 被删章节的完整内容 + 删除时间 + 删除前在 docs 中的下标（恢复时按它插回）。 */
export interface TrashEntry {
  id: string;
  title: string;
  paras: TrashPara[];
  /** epoch ms；非法值在 sanitize 时归一为 0。 */
  deletedAt: number;
  /** 删除前在 docs 数组中的下标（>= 0）。 */
  origIndex: number;
  /** schema v3：恢复时按原值写回（缺省则按当前枝 / 未绑定处理）。 */
  branchId?: string;
  nodeId?: string | null;
  pendingSplit?: boolean;
}

/** 章节的最小结构约束（app.js 的 doc 与 WorkspaceDoc 都满足）。 */
export interface TrashableDoc {
  id: string;
  title: string;
  paras: TrashPara[];
  branchId?: string;
  nodeId?: string | null;
  pendingSplit?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 逐条容错地解析回收站数组（旧数据没有 trash 字段时调用方传 undefined → 返回 []）：
 * - 条目必须是对象，且 id / title 为字符串、paras 为数组，否则丢弃；
 * - 段落必须是对象且 text 为字符串，缺 id 记 ''（由 healDocumentIds 统一补），ai 强制布尔；
 * - deletedAt 非有限数字 → 0；origIndex 非有限整数或 < 0 → 0（正小数向下取整）。
 */
export function sanitizeTrashEntries(raw: unknown): TrashEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: TrashEntry[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    if (typeof item.id !== 'string' || typeof item.title !== 'string' || !Array.isArray(item.paras)) {
      continue;
    }
    const paras: TrashPara[] = [];
    for (const p of item.paras) {
      if (!isPlainObject(p) || typeof p.text !== 'string') continue;
      paras.push({
        id: typeof p.id === 'string' ? p.id : '',
        text: p.text,
        ai: Boolean(p.ai),
      });
    }
    const deletedAt =
      typeof item.deletedAt === 'number' && Number.isFinite(item.deletedAt) ? item.deletedAt : 0;
    const rawIndex = item.origIndex;
    const origIndex =
      typeof rawIndex === 'number' && Number.isFinite(rawIndex) && rawIndex >= 0
        ? Math.floor(rawIndex)
        : 0;
    const entry: TrashEntry = { id: item.id, title: item.title, paras, deletedAt, origIndex };
    if (typeof item.branchId === 'string' && item.branchId) entry.branchId = item.branchId;
    if (typeof item.nodeId === 'string' && item.nodeId) entry.nodeId = item.nodeId;
    if (item.pendingSplit === true) entry.pendingSplit = true;
    out.push(entry);
  }
  return out;
}

export interface MoveToTrashResult<D extends TrashableDoc> {
  /** 新数组（不含被删章节）；找不到 id 时原样返回入参。 */
  docs: D[];
  /** 新数组（entry 在头部）；找不到 id 时原样返回入参。 */
  trash: TrashEntry[];
  entry: TrashEntry | null;
}

/**
 * 把 docs 中 id 命中的章节移入回收站：不改原数组；entry 的段落是深拷贝；
 * entry.origIndex = 删除前在 docs 中的下标；entry 放在新 trash 数组最前（最近删除在前）。
 */
export function moveDocToTrash<D extends TrashableDoc>(
  docs: D[],
  trash: TrashEntry[],
  id: string,
  now: number = Date.now(),
): MoveToTrashResult<D> {
  const idx = docs.findIndex((d) => d.id === id);
  if (idx < 0) return { docs, trash, entry: null };

  const nextDocs = docs.slice();
  const removed = nextDocs.splice(idx, 1)[0]!;
  const entry: TrashEntry = {
    id: removed.id,
    title: removed.title,
    paras: removed.paras.map((p) => ({ id: p.id, text: p.text, ai: !!p.ai })),
    deletedAt: now,
    origIndex: idx,
  };
  if (typeof removed.branchId === 'string' && removed.branchId) entry.branchId = removed.branchId;
  if (typeof removed.nodeId === 'string' && removed.nodeId) entry.nodeId = removed.nodeId;
  if (removed.pendingSplit === true) entry.pendingSplit = true;
  return { docs: nextDocs, trash: [entry, ...trash], entry };
}

export interface RestoreTrashResult {
  /** 新数组（恢复的章节已插回）；找不到 entry 时原样返回入参。 */
  docs: TrashableDoc[];
  /** 新数组（已移除该条）；找不到 entry 时原样返回入参。 */
  trash: TrashEntry[];
  /** 恢复后的章节（不含 deletedAt / origIndex）；找不到时为 null。 */
  entry: TrashableDoc | null;
  /** 实际插入位置；找不到时为 -1。 */
  index: number;
}

/**
 * 从回收站恢复一条：按 min(origIndex, docs.length) 插回（负数按 0，越界夹到末尾）。
 * 若恢复的章节 id 或段落 id 与现存 docs 中任何章节 / 段落 id 冲突，就用 seq.next('d'/'p') 重新分配；
 * 不冲突则保留原 id。恢复后把最终 id 全部吸收回 seq，保证之后新生成的 id 不再撞上它们。
 */
export function restoreTrashEntry(
  docs: TrashableDoc[],
  trash: TrashEntry[],
  entryId: string,
  seq: IdSeq,
): RestoreTrashResult {
  const ti = trash.findIndex((e) => e.id === entryId);
  if (ti < 0) return { docs, trash, entry: null, index: -1 };

  const src = trash[ti]!;
  const nextTrash = trash.slice(0, ti).concat(trash.slice(ti + 1));

  // 现状 id 集合（现存章节 + 段落，id 全局唯一）；先吸收序号，保证新生成的 id 不会撞上它们。
  const taken = new Set<string>();
  for (const d of docs) {
    taken.add(d.id);
    for (const p of d.paras) taken.add(p.id);
  }
  seq.absorbAll(taken);

  const allocate = (prefix: 'd' | 'p'): string => {
    let candidate = seq.next(prefix);
    while (taken.has(candidate)) candidate = seq.next(prefix);
    taken.add(candidate);
    return candidate;
  };

  const id = !src.id || taken.has(src.id) ? allocate('d') : src.id;
  taken.add(id);

  const paras: TrashPara[] = src.paras.map((p) => {
    const pid = !p.id || taken.has(p.id) ? allocate('p') : p.id;
    taken.add(pid);
    return { id: pid, text: p.text, ai: !!p.ai };
  });

  const restored: TrashableDoc = { id, title: src.title, paras };
  if (typeof src.branchId === 'string' && src.branchId) restored.branchId = src.branchId;
  if (typeof src.nodeId === 'string' && src.nodeId) restored.nodeId = src.nodeId;
  if (src.pendingSplit === true) restored.pendingSplit = true;

  const rawIndex = Number.isFinite(src.origIndex) ? Math.floor(src.origIndex) : 0;
  const index = Math.min(Math.max(0, rawIndex), docs.length);
  const nextDocs = docs.slice();
  nextDocs.splice(index, 0, restored);

  // 保留原 id 的那些编号也要吸收：之后任何 uid() 都不会再生成同样的编号
  seq.absorbAll([restored.id, ...paras.map((p) => p.id)]);

  return { docs: nextDocs, trash: nextTrash, entry: restored, index };
}

/** 从回收站彻底移除一条（返回新数组，不改原数组）。 */
export function purgeTrashEntry(trash: TrashEntry[], id: string): TrashEntry[] {
  return trash.filter((e) => e.id !== id);
}

/** 清空回收站。 */
export function clearTrash(): TrashEntry[] {
  return [];
}
