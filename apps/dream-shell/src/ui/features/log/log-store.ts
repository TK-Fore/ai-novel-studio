/**
 * F4 错误日志弹层 · 状态桥 + 纯逻辑（命令式 .ts，非 JSX）。
 *
 * ⚠ 唯一 ui→shell 依赖（lead 口径裁定）：`formatLogTime` 是纯函数、无副作用，从
 * `../../shell/error-log.ts` import 它保住单一真源（不复制一份）。除此之外本文件不碰 shell 任何东西。
 *
 * 业务状态（error-log.ts 的内存 + localStorage 单例、getErrorLog / clearErrorLog / getErrorLogText、
 * clipboard、showSheet 确认）全留在 app.js —— 这里只收快照（app.js 每次 renderLogUi→setLog 推一份）。
 */

import { formatLogTime } from '../../../shell/error-log';

export interface LogEntryLike {
  t: number;
  scope: string;
  message: string;
  detail?: string;
}

/* ================= 纯逻辑（旧 renderLogUi 逐字搬） ================= */

export { formatLogTime };

/** 旧 renderLogUi 的 footer 元信息（逐字）。 */
export function logMetaText(n: number): string {
  return n ? '共 ' + n + ' 条' : '暂无记录';
}

/** 设置面板「错误日志」那个计数（`#logCount` 在 index.html 设置面板里，不是弹层内）。 */
export function logCountText(n: number): string {
  return n + ' 条';
}

/* ================= 快照（app.js → 岛） ================= */

let entries: readonly LogEntryLike[] = [];
const listeners = new Set<() => void>();

function sameEntries(a: readonly LogEntryLike[], b: readonly LogEntryLike[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    if (x.t !== y.t || x.scope !== y.scope || x.message !== y.message || x.detail !== y.detail) return false;
  }
  return true;
}

/** 返回的引用只在 setLog 真有变化时换（useSyncExternalStore 比对用）。 */
export function getLog(): readonly LogEntryLike[] {
  return entries;
}

/** app.js 每次开弹层 / 改完日志后推一份快照；无变化不通知。 */
export function setLog(next: readonly LogEntryLike[]): void {
  const arr = next.slice();
  if (sameEntries(entries, arr)) return;
  entries = arr;
  for (const l of [...listeners]) l();
}

export function subscribeLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}