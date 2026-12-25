/**
 * F11 候选抽屉 / 文风卡面板 · 状态桥（命令式 .ts，非 JSX）。
 *
 * 真源仍在 app.js：drawerState / stylePanelState / 候选项文案与模型调用；
 * 本文件只存「给 DrawerIsland 渲染的快照」：
 *  - mode: 'cand'（候选/连写方案）| 'style'（文风卡面板，复用了 cand 层）；
 *  - title / ctx（带入：<b>书名</b> · 选区 N 字）
 *  - cands（已算好的卡片 VM）/ loading / loadingText / isCont / source
 *  - style：continuation/state.ts 的纯状态（StylePanel 组件渲染，Meter 走 kit/Meter）
 * 开合真源是 app.js 的 candHost（createReactDialogHost(layerStack) → layer:'cand'，prio 50）。
 */

import { createStore, useStore } from '../../store';
import type { StylePanelState } from '../continuation/state';

export type DrawerMode = 'cand' | 'style';
export type DrawerSource = 'model' | 'template' | '';

export interface DrawerCandVM {
  idx: number;
  active: boolean;
  text: string;
  /** 改写族：字数变化文案（+12 字 / -3 字）。 */
  delta?: string;
  /** 连写族：planner 卡头（方案 i · n 段 · 共 M 字）。 */
  label?: string;
}

export interface DrawerContextVM {
  lead: string;
  doc: string;
  tail: string;
}

export interface DrawerSnapshot {
  mode: DrawerMode;
  title: string;
  ctx: DrawerContextVM;
  loading: boolean;
  loadingText: string;
  isCont: boolean;
  source: DrawerSource;
  cands: DrawerCandVM[];
  style: StylePanelState | null;
}

const EMPTY_CTX: DrawerContextVM = { lead: '', doc: '', tail: '' };

export const DRAWER_INITIAL: DrawerSnapshot = {
  mode: 'cand',
  title: '',
  ctx: EMPTY_CTX,
  loading: false,
  loadingText: '',
  isCont: false,
  source: '',
  cands: [],
  style: null,
};

const store = createStore<DrawerSnapshot>(DRAWER_INITIAL);

export function getDrawer(): DrawerSnapshot {
  return store.getState();
}

export function subscribeDrawer(listener: () => void): () => void {
  return store.subscribe(listener);
}

/** app.js 推快照（浅合并；cands 数组由调用方每次给新数组）。 */
export function setDrawer(patch: Partial<DrawerSnapshot>): void {
  store.setState(patch);
}

export function resetDrawer(): void {
  store.setState({
    ...DRAWER_INITIAL,
    ctx: EMPTY_CTX,
    cands: [],
  });
}

export function useDrawer<T>(selector: (state: DrawerSnapshot) => T): T {
  return useStore(store, selector);
}
