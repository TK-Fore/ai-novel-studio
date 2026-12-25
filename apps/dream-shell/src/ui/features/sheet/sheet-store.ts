/**
 * F7 底部操作 sheet（#3）· 状态桥（命令式 .ts，非 JSX）。
 *
 * 开合真源 = app.js 的 sheetHost（createReactDialogHost → layer:'sheet'，prio 100）；
 * 本文件只存「这一屏显示什么」：title + items（危险态 / 副文案 / onPick 回调全由 app.js 交进来，
 * 业务不回迁到岛里）。showSheet(opts) 每次推一份新快照，岛经 useSheet 订阅重渲染。
 */

import { createStore, useStore } from '../../store';

export interface SheetItem {
  label: string;
  sub?: string;
  danger?: boolean;
  /** 点中该项后由 app.js 延后 70ms 执行（保留旧 showSheet 的关后回调节拍）。 */
  onPick?: (() => void) | null;
}

export interface SheetSnapshot {
  title: string;
  items: readonly SheetItem[];
}

const store = createStore<SheetSnapshot>({ title: '', items: [] });

export function getSheet(): SheetSnapshot {
  return store.getState();
}

export function subscribeSheet(listener: () => void): () => void {
  return store.subscribe(listener);
}

/** app.js 的 showSheet(opts) 推快照（副本：调用方之后改原数组不影响已渲染的这一屏）。 */
export function setSheet(next: SheetSnapshot): void {
  store.setState({ title: next.title, items: next.items.slice() });
}

/** 取一片快照（selector 必须返回原语或稳定引用）。 */
export function useSheet<T>(selector: (state: SheetSnapshot) => T): T {
  return useStore(store, selector);
}
