/**
 * F8 壳层控件（#10 sideToggle + #13 #shelfViewSeg）· 状态桥（命令式 .ts，非 JSX）。
 *
 * 真源仍在 app.js：sideCollapsed（workbench.side-collapsed + localStorage）与 shelfView（renderShelf 分流）。
 * 本文件只存快照 + 订阅；岛的按钮点击经 actions 回注 app.js，由 app.js 改真源后再推新快照。
 */

import { createStore, useStore } from '../../store';

export type ShelfView = 'grid' | 'list';

/** T1：顶栏四档视图（列表=编辑台；章纲/世界树占位；设定=总览页互斥视图，不新增 Esc 层）。 */
export type ActiveView = 'editor' | 'outline' | 'worldtree' | 'overview';

export interface ChromeSnapshot {
  /** 桌面侧栏收起（≥1024；STORAGE_KEYS.sidebarCollapsed 仍在 app.js 读写）。 */
  sideCollapsed: boolean;
  /** 书架视图（#shelfGrid / #shelfList 互斥显示）。 */
  shelfView: ShelfView;
  /** 顶栏四档 seg 当前档（#slotViewSeg；设定 = 设定总览页）。 */
  activeView: ActiveView;
  /** FR-03：已启用世界树且有章未绑节点时，「世界树」入口亮黄点（D10）。 */
  worldtreeDot: boolean;
}

export const CHROME_INITIAL: ChromeSnapshot = { sideCollapsed: false, shelfView: 'grid', activeView: 'editor', worldtreeDot: false };

const store = createStore<ChromeSnapshot>(CHROME_INITIAL);

export function getChrome(): ChromeSnapshot {
  return store.getState();
}

export function subscribeChrome(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function setChrome(patch: Partial<ChromeSnapshot>): void {
  store.setState(patch);
}

export function resetChrome(): void {
  store.setState({ ...CHROME_INITIAL });
}

export function useChrome<T>(selector: (state: ChromeSnapshot) => T): T {
  return useStore(store, selector);
}
