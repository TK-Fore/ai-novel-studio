/**
 * F8 梦境壳层（#13 #dreamTabs / #stagedDiffSeg + #10 originToggle/originReopen）· 状态桥（命令式 .ts，非 JSX）。
 *
 * 梦境业务状态机（dream 对象 / 步骤推演 / 暂存稿合并）仍在 app.js；
 * 本文件只存「壳层这一屏显示什么」：tab / view / 计数 / meta 文案 / 合并按钮禁用态 / 原文栏收起。
 * app.js 在 openDream / renderStaged / renderOrigin / renderDream / 折叠切换时推补丁，岛经 useDream 订阅。
 * 梦境正文三块（#dreamBody / #stagedBody / #originBody）是 React 渲的空容器，内容仍由 app.js 命令式填。
 */

import { createStore, useStore } from '../../store';

export type DreamTab = 'steps' | 'staged' | 'origin';
export type StagedView = 'full' | 'diff';

export interface DreamSnapshot {
  tab: DreamTab;
  view: StagedView;
  /** 原文栏收起态（大屏三栏；localStorage 键 STORAGE_KEYS.originCollapsed 仍在 app.js 读写）。 */
  originCollapsed: boolean;
  /** 原文非空段数（#originCount → `${n} 段 · 只读`）。 */
  originCount: number;
  /** 暂存稿可见块数（#stagedCount / #dreamTabStaged）。 */
  stagedCount: number;
  /** 暂存稿新增字数（#stagedDelta → `+N 字`；两条 meta 也复用它）。 */
  stagedDelta: number;
  /** 已选步数（dream.history.length）。 */
  steps: number;
  /** #dreamStepMeta 文案（`第 N 步 / 共 M 步` / `已完成`）。 */
  stepMeta: string;
  /** 合并按钮禁用态（steps === 0 || busy）。 */
  mergeDisabled: boolean;
}

export const DREAM_INITIAL: DreamSnapshot = {
  tab: 'steps',
  view: 'full',
  originCollapsed: false,
  originCount: 0,
  stagedCount: 0,
  stagedDelta: 0,
  steps: 0,
  stepMeta: '',
  mergeDisabled: true,
};

const store = createStore<DreamSnapshot>(DREAM_INITIAL);

export function getDream(): DreamSnapshot {
  return store.getState();
}

export function subscribeDream(listener: () => void): () => void {
  return store.subscribe(listener);
}

/** app.js 推增量补丁（createStore 引用相等短路：同值不通知）。 */
export function setDream(patch: Partial<DreamSnapshot>): void {
  store.setState(patch);
}

/** 回到初始快照（测试用）。 */
export function resetDream(): void {
  store.setState({ ...DREAM_INITIAL });
}

export function useDream<T>(selector: (state: DreamSnapshot) => T): T {
  return useStore(store, selector);
}

/** 两条 meta 共用文案（旧 renderStaged 的 barTxt 逐字）。 */
export function dreamMetaText(steps: number, stagedDelta: number): string {
  return `${steps} 步 · 暂存稿 +${stagedDelta} 字`;
}

/** 暂存稿计数文案（旧 renderStaged：`diff · N 段` / `全文 · N 段`）。 */
export function stagedCountText(view: StagedView, stagedCount: number): string {
  return `${view === 'diff' ? 'diff' : '全文'} · ${stagedCount} 段`;
}