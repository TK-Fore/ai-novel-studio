/**
 * T1-UI ③ · 编辑器右侧「资料」抽屉状态桥（只读；命令式 .ts，非 JSX）。
 *
 * 真源在 commands/reference.ts：读 WorldEvent 快照 → usecase buildOverviewPage → setReference 推这里；
 * 岛只吃快照（人物 / 地点 / 关系三个 tab 与人物卡简化版）、发 actions。
 */
import type { OverviewPageView } from '@novel/usecase';
import { createStore, useStore } from '../../store';

export type ReferenceTab = 'characters' | 'locations' | 'relations';

export interface ReferenceSnapshot {
  open: boolean;
  tab: ReferenceTab;
  /** 展开的人物卡 id（空串 = 不展开）。 */
  profileId: string;
  /** 整页投影（只读；card 只对 focusId=profileId 有效）。 */
  view: OverviewPageView | null;
  at: number;
  bookId: string;
  error: string;
}

export const REFERENCE_INITIAL: ReferenceSnapshot = {
  open: false,
  tab: 'characters',
  profileId: '',
  view: null,
  at: 0,
  bookId: '',
  error: '',
};

const store = createStore<ReferenceSnapshot>(REFERENCE_INITIAL);

export function getReference(): ReferenceSnapshot {
  return store.getState();
}

export function subscribeReference(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function setReference(patch: Partial<ReferenceSnapshot>): void {
  store.setState(patch);
}

export function resetReference(): void {
  store.setState({ ...REFERENCE_INITIAL });
}

export function useReference<T>(selector: (state: ReferenceSnapshot) => T): T {
  return useStore(store, selector);
}
