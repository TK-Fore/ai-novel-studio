/**
 * T1 · 设定总览岛状态桥（命令式 .ts，非 JSX）。
 *
 * 真源在 commands/overview.ts：它从 WorldEventRepo.list → snapshotFromEvents 物化快照 →
 * usecase 的 buildOverviewPage 出整页视图 → setOverview 推到这里；岛只吃快照、发 actions。
 * 字段全部可序列化纯数据（视图对象 + loading/error + 选中的人/分类/tick）。
 */
import type { OverviewPageView } from '@novel/usecase';
import { createStore, useStore } from '../../store';

export interface OverviewSnapshot {
  /** 整页视图（没数据时是空世界视图，不 null；card 可为 null）。 */
  view: OverviewPageView | null;
  /** 左栏当前选中类（六类 key；默认 characters）。 */
  group: string;
  /** 当前时间切片（此刻 = 事件最大 tick）。 */
  at: number;
  /** 加载中（首帧/切书）。 */
  loading: boolean;
  error: string;
  /** 当前书 id（调试/空态提示用）。 */
  bookId: string;
}

export const OVERVIEW_INITIAL: OverviewSnapshot = {
  view: null,
  group: 'characters',
  at: 0,
  loading: false,
  error: '',
  bookId: '',
};

const store = createStore<OverviewSnapshot>(OVERVIEW_INITIAL);

export function getOverview(): OverviewSnapshot {
  return store.getState();
}

export function subscribeOverview(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function setOverview(patch: Partial<OverviewSnapshot>): void {
  store.setState(patch);
}

export function resetOverview(): void {
  store.setState({ ...OVERVIEW_INITIAL });
}

export function useOverview<T>(selector: (state: OverviewSnapshot) => T): T {
  return useStore(store, selector);
}
