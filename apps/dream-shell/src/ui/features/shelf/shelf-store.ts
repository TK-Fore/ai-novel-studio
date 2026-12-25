/**
 * F9 书架层·状态桥（命令式 .ts，非 JSX）。
 *
 * 真源仍在 app.js：books / shelfSort / shelfView / currentBookId / shelfTrash / 更新状态 / 导出选项。
 * 本文件只存「给书架岛渲染用的快照」+ 订阅：
 *  - renderShelf() → setShelf({ cards, picker, empty, curName, shelfView, … })
 *  - renderShelfStatus() → setShelf({ trashCount })
 *  - paintUpdate() → setShelf({ versionText, dotNew, statusText, statusTitle, statusBusy })
 *  - updateStatusBar() → setShelf({ exportText })
 * 岛里的点击经 actions 回注 app.js，app.js 改真源后再推新快照。
 */

import { createStore, useStore } from '../../store';

export type ShelfView = 'grid' | 'list';

/** 网格卡（.book）与列表行（.list-row）共用的视图模型；文本在 app.js 算好，岛只负责排版。 */
export interface ShelfCardVM {
  id: string;
  name: string;
  pinned: boolean;
  /** 封面首字水印（.cv .wm）。 */
  initial: string;
  /** 卡下第二行：章节名 / 「N 章」/「还没有章节」。 */
  chLabel: string;
  /** 「1,234 字」。 */
  wordsText: string;
  /** 相对时间（今天 / 昨天 / N 天前 / …）。 */
  timeText: string;
  /** 列表行副标题（章节 · 字数 · 时间[ · 已置顶]）。 */
  listSub: string;
}

/** 作品切换菜单（picker）条目。 */
export interface ShelfPickerItemVM {
  id: string;
  name: string;
  isCur: boolean;
  /** 「★ 章节名 · 今天」。 */
  meta: string;
}

export interface ShelfSnapshot {
  cards: ShelfCardVM[];
  picker: ShelfPickerItemVM[];
  empty: boolean;
  /** 顶栏书名列文案（#bookPickName）。 */
  curName: string;
  /** 当前书 id（picker 的 RadioGroup 受控值）。 */
  curBookId: string;
  /** 书架标题计数文案（#shelfCount：共 N 本）。 */
  countText: string;
  /** 书架视图（#shelfGrid / #shelfList 互斥显示；真源仍是 app.js 的 shelfView）。 */
  shelfView: ShelfView;
  /** 回收站徽标数（#shelfTrashCount）。 */
  trashCount: number;
  /** 书架状态条统计文案（#sbShelfStats：N 本 · N 章 · N 字）。 */
  statsText: string;
  /** 书架状态条回收站文案（#sbShelfTrashMeta：回收站 N 本）。 */
  trashMeta: string;
  /** 卡片菜单（#cardMenu）当前针对的书；null = 关闭态。 */
  cardMenuBookId: string | null;
  /** 卡片菜单「置顶」项文案来源（当前书的 pinned）。 */
  cardMenuPinned: boolean;
  /** 编辑器状态条导出文案（#sbExport）。 */
  exportText: string;
  /** 更新状态（#sbVersion / #sbUpdate + tooltip）。 */
  versionText: string;
  dotNew: boolean;
  statusText: string;
  statusTitle: string;
  statusBusy: boolean;
}

export const SHELF_INITIAL: ShelfSnapshot = {
  cards: [],
  picker: [],
  empty: false,
  curName: '未命名作品',
  curBookId: '',
  countText: '共 0 本',
  shelfView: 'grid',
  trashCount: 0,
  statsText: '0 本 · 0 章 · 0 字',
  trashMeta: '回收站 0 本',
  cardMenuBookId: null,
  cardMenuPinned: false,
  exportText: 'TXT · 缩进 · 空行',
  versionText: 'v0.2.0',
  dotNew: false,
  statusText: '检查更新',
  statusTitle: '检查更新',
  statusBusy: false,
};

const store = createStore<ShelfSnapshot>(SHELF_INITIAL);

export function getShelf(): ShelfSnapshot {
  return store.getState();
}

export function subscribeShelf(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function setShelf(patch: Partial<ShelfSnapshot>): void {
  store.setState(patch);
}

export function resetShelf(): void {
  store.setState({ ...SHELF_INITIAL });
}

export function useShelf<T>(selector: (state: ShelfSnapshot) => T): T {
  return useStore(store, selector);
}
