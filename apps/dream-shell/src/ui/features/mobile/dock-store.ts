/**
 * F7 手机 dock（#7）· 状态桥（命令式 .ts，非 JSX）。
 *
 * 谁显示 / 什么态 / 慢写文案全由 app.js 的 updateMobileBar 判定后推快照（唯一真源不搬家）；
 * 本文件只存这一份快照 + 纯派生文案。--dockh 与 paraFab 仍在 app.js。
 */

import { createStore, useStore } from '../../store';

export type DockState = 'idle' | 'pending' | 'ready';

export interface DockSnapshot {
  hidden: boolean;
  state: DockState;
  /** ghost 8s 慢写标记（只在 pending 态影响主按钮文案）。 */
  slow: boolean;
}

const store = createStore<DockSnapshot>({ hidden: true, state: 'idle', slow: false });

export function getDock(): DockSnapshot {
  return store.getState();
}

export function subscribeDock(listener: () => void): () => void {
  return store.subscribe(listener);
}

/** 无变化不通知（createStore 引用相等短路；state/slow 原语）。 */
export function setDock(next: DockSnapshot): void {
  store.setState(next);
}

export function useDock<T>(selector: (state: DockSnapshot) => T): T {
  return useStore(store, selector);
}

/** idle 主按钮文案（旧 updateMobileBar 逐字）。 */
export function dockIdleText(state: DockState, slow: boolean): string {
  if (state !== 'pending') return '✦ 续写这一段';
  return slow ? '✦ 还在写…（点一下取消）' : '✦ 正在写…（点一下取消）';
}
