/**
 * F4 回收站弹层 · 状态桥 + 纯逻辑（命令式 .ts，非 JSX）。
 *
 * 搬的是 app.js「回收站」段里那三块纯函数（旧 fmtTrashTime / trashParaCount / renderTrashUi 的文案派生），
 * 业务状态（state.trash、restoreTrash / confirmPurgeTrash / purgeTrash / emptyTrash 的 state 与 undoStack 操作）
 * 仍全留在 app.js —— 这里只收**快照**（app.js 开弹层/变更后 setTrash 推一份）+ 给岛一个订阅。
 *
 * 数据形状用结构类型（不 import shell/trash.ts）：app.js 的 TrashEntry（id/title/paras/deletedAt/origIndex）
 * 直接喂得进来。
 */

export interface TrashParaLike {
  text?: string;
}

export interface TrashEntryLike {
  id: string;
  title?: string;
  paras?: ReadonlyArray<TrashParaLike | null | undefined>;
  /** epoch ms；非法值 → '未知时间'（旧 fmtTrashTime 口径）。 */
  deletedAt?: number;
}

/* ================= 纯逻辑（旧 app.js 逐字搬） ================= */

/** 旧 fmtTrashTime：非法 / <=0 → '未知时间'；当年 'M 月 D 日 HH:mm'；跨年 'YYYY 年 M 月 D 日 HH:mm'。 */
export function fmtTrashTime(ms: unknown, now: number = Date.now()): string {
  const t = Number(ms);
  if (!isFinite(t) || t <= 0) return '未知时间';
  const d = new Date(t);
  const hh = ('0' + d.getHours()).slice(-2);
  const mm = ('0' + d.getMinutes()).slice(-2);
  const md = d.getMonth() + 1 + ' 月 ' + d.getDate() + ' 日 ' + hh + ':' + mm;
  return d.getFullYear() === new Date(now).getFullYear() ? md : d.getFullYear() + ' 年 ' + md;
}

/** 旧 trashParaCount：只数非空段（trim 后非空）。 */
export function trashParaCount(paras: TrashEntryLike['paras']): number {
  return (paras || []).filter((p) => p && String(p.text || '').trim() !== '').length;
}

/** 旧 renderTrashUi 的条目副标题：'<时间> · <N> 段'。 */
export function trashItemTitle(e: TrashEntryLike): string {
  return e.title || '无题';
}

export function trashItemMeta(e: TrashEntryLike): string {
  return fmtTrashTime(e.deletedAt) + ' · ' + trashParaCount(e.paras) + ' 段';
}

/** 旧 renderTrashUi 的 footer 元信息（逐字）。 */
export function trashMetaText(n: number): string {
  return n ? '共 ' + n + ' 章 · 彻底删除后无法恢复' : '暂无已删除章节';
}

/* ================= 快照（app.js → 岛） ================= */

let entries: readonly TrashEntryLike[] = [];
const listeners = new Set<() => void>();

function sameEntries(a: readonly TrashEntryLike[], b: readonly TrashEntryLike[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    if (x.id !== y.id || x.title !== y.title || x.deletedAt !== y.deletedAt) return false;
    if (trashParaCount(x.paras) !== trashParaCount(y.paras)) return false;
  }
  return true;
}

/** 返回的引用只在 setTrash 真有变化时换（useSyncExternalStore 比对用）。 */
export function getTrash(): readonly TrashEntryLike[] {
  return entries;
}

/** app.js 每次开弹层 / 改完回收站后推一份快照；无变化不通知。 */
export function setTrash(next: readonly TrashEntryLike[]): void {
  const arr = next.slice();
  if (sameEntries(entries, arr)) return;
  entries = arr;
  for (const l of [...listeners]) l();
}

export function subscribeTrash(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}