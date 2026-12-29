/**
 * 世界设定（WorldEvent 数据源）快照桥：命令层推快照 → 设置弹窗「世界设定」段订阅。
 *
 * 纯状态，不碰 DOM / 存储 / shell（岛只吃快照、发 actions；写/读都在 commands/world.ts）。
 * 快照字段全是可序列化纯数据：scope、events（事件）、tick（此刻 = 最大 storyTime）、counts（六类实体计数）。
 */
import type { WorldEvent } from '@novel/contracts';
import { createStore } from '../../store';

export interface WorldCounts {
  characters: number;
  items: number;
  locations: number;
  factions: number;
  plots: number;
  rules: number;
}

export interface WorldUiSnapshot {
  scope: { projectId: string; branchId: string; timelineId: string };
  events: readonly WorldEvent[];
  /** 此刻 = 当前 scope 里最大的 storyTime（没有事件时为 0）。 */
  tick: number;
  counts: WorldCounts;
  /** 最近一次刷新/提交的错误文案（成功为空串）。 */
  error: string;
}

const EMPTY_COUNTS: WorldCounts = { characters: 0, items: 0, locations: 0, factions: 0, plots: 0, rules: 0 };

export const WORLD_UI_INITIAL: WorldUiSnapshot = {
  scope: { projectId: '', branchId: 'main', timelineId: 'T1' },
  events: [],
  tick: 0,
  counts: EMPTY_COUNTS,
  error: '',
};

const store = createStore<WorldUiSnapshot>(WORLD_UI_INITIAL);

export function getWorldUi(): WorldUiSnapshot {
  return store.getState();
}

export function subscribeWorldUi(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function setWorldUi(patch: Partial<WorldUiSnapshot>): void {
  store.setState(patch);
}

export function resetWorldUi(): void {
  store.setState({ ...WORLD_UI_INITIAL, scope: { ...WORLD_UI_INITIAL.scope }, events: [], counts: { ...EMPTY_COUNTS } });
}
