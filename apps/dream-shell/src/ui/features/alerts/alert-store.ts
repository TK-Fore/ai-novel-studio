/**
 * F5 对话框（#12）· 状态桥 + 纯逻辑（命令式 .ts，非 JSX）。
 *
 * 4 份快照（app.js 开对话框前 / 内容变化后推一份，岛经 useAlerts 订阅）：
 *  - input：标题 / 说明 / 初始值（重命名、新建作品）
 *  - confirm：标题 / 说明（移入回收站、彻底删除、清空回收站）
 *  - update：UpdateView 的结构子集（软件更新：desc / meta / notes / 按钮文案与可用态）
 *  - shelfTrash：书架回收站条目（按 deletedAt 降序由 app.js 排好）
 *
 * 业务（回调 cb、worksStore、updater、toast、shelfTrash 状态）全留在 app.js ——
 * 这里只存快照 + 纯函数；无变化不通知（引用与内容都相同 → 订阅者收不到）。
 */

import { createStore, useStore } from '../../store';

export interface InputAlertSnapshot {
  title: string;
  desc: string;
  value: string;
}

export interface ConfirmAlertSnapshot {
  title: string;
  desc: string;
}

export interface UpdateAlertSnapshot {
  desc: string;
  notes: string;
  meta: Array<[string, string]>;
  primaryLabel: string;
  primaryEnabled: boolean;
  secondaryLabel: string;
}

export interface ShelfTrashEntry {
  id: string;
  name: string;
  deletedAt: number;
  chapterCount: number;
}

export interface AlertsSnapshot {
  input: InputAlertSnapshot;
  confirm: ConfirmAlertSnapshot;
  update: UpdateAlertSnapshot | null;
  shelfTrash: readonly ShelfTrashEntry[];
}

/* ================= 纯逻辑（旧 app.js / index.html 文案逐字搬） ================= */

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 书架回收站条目的删除时间：'YYYY-MM-DD HH:mm'（本地时区，旧 renderTrashList 逐字）。非法值 → ''。 */
export function fmtShelfTrashTime(ms: number): string {
  const d = new Date(Number(ms));
  if (!isFinite(d.getTime())) return '';
  return (
    d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
    ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  );
}

/** 书架回收站条目副标题：'<N> 章 · 删除于 <YYYY-MM-DD HH:mm>'。 */
export function shelfTrashSub(e: Pick<ShelfTrashEntry, 'chapterCount' | 'deletedAt'>): string {
  return e.chapterCount + ' 章 · 删除于 ' + fmtShelfTrashTime(e.deletedAt);
}

/* ================= 快照（app.js → 岛） ================= */

const store = createStore<AlertsSnapshot>({
  input: { title: '', desc: '', value: '' },
  confirm: { title: '', desc: '' },
  update: null,
  shelfTrash: [],
});

export function getAlerts(): AlertsSnapshot {
  return store.getState();
}

export function subscribeAlerts(listener: () => void): () => void {
  return store.subscribe(listener);
}

/** 取一片快照（selector 必须返回原语或稳定引用 —— 本文件各 set* 无变化时保留原引用）。 */
export function useAlerts<T>(selector: (state: AlertsSnapshot) => T): T {
  return useStore(store, selector);
}

function sameInput(a: InputAlertSnapshot, b: InputAlertSnapshot): boolean {
  return a === b || (a.title === b.title && a.desc === b.desc && a.value === b.value);
}

export function setInputAlert(next: InputAlertSnapshot): void {
  const cur = store.getState().input;
  if (sameInput(cur, next)) return;
  store.setState({ input: { title: next.title, desc: next.desc, value: next.value } });
}

function sameConfirm(a: ConfirmAlertSnapshot, b: ConfirmAlertSnapshot): boolean {
  return a === b || (a.title === b.title && a.desc === b.desc);
}

export function setConfirmAlert(next: ConfirmAlertSnapshot): void {
  const cur = store.getState().confirm;
  if (sameConfirm(cur, next)) return;
  store.setState({ confirm: { title: next.title, desc: next.desc } });
}

function sameUpdate(a: UpdateAlertSnapshot | null, b: UpdateAlertSnapshot | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.desc !== b.desc ||
    a.notes !== b.notes ||
    a.primaryLabel !== b.primaryLabel ||
    a.primaryEnabled !== b.primaryEnabled ||
    a.secondaryLabel !== b.secondaryLabel
  ) {
    return false;
  }
  if (a.meta.length !== b.meta.length) return false;
  for (let i = 0; i < a.meta.length; i++) {
    const x = a.meta[i]!;
    const y = b.meta[i]!;
    if (x[0] !== y[0] || x[1] !== y[1]) return false;
  }
  return true;
}

export function setUpdateAlert(next: UpdateAlertSnapshot | null): void {
  const cur = store.getState().update;
  if (sameUpdate(cur, next)) return;
  if (!next) {
    store.setState({ update: null });
    return;
  }
  store.setState({
    update: {
      desc: next.desc,
      notes: next.notes,
      meta: next.meta.map((r) => [r[0], r[1]] as [string, string]),
      primaryLabel: next.primaryLabel,
      primaryEnabled: next.primaryEnabled,
      secondaryLabel: next.secondaryLabel,
    },
  });
}

function sameShelfTrash(a: readonly ShelfTrashEntry[], b: readonly ShelfTrashEntry[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    if (x.id !== y.id || x.name !== y.name || x.deletedAt !== y.deletedAt || x.chapterCount !== y.chapterCount) {
      return false;
    }
  }
  return true;
}

export function setShelfTrashAlert(next: readonly ShelfTrashEntry[]): void {
  const cur = store.getState().shelfTrash;
  const arr = next.slice();
  if (sameShelfTrash(cur, arr)) return;
  store.setState({ shelfTrash: arr });
}