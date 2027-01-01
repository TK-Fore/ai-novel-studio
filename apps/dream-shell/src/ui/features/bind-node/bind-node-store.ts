/**
 * FR-03 · 章节绑节点底栏（S5 三选一）状态桥。
 * 真源在 commands/bind-node.ts：保存章后按「作品是否启用世界树」决定是否开条；
 * 岛只吃快照发 actions，不直接碰 repo / localStorage。
 */
import { createStore, useStore } from '../../store';

export type BindChoice = 'A' | 'B' | 'C';

export interface BindNodeSnapshot {
  open: boolean;
  docId: string;
  docTitle: string;
  /** A 选项：当前枝最近节点（空串 = 当前枝无节点，A 禁用）。 */
  currentNodeId: string;
  currentNodeLabel: string;
  /** 当前枝最近节点列表（供 A 展示；A 默认绑最近一个）。 */
  recentNodes: Array<{ id: string; label: string }>;
  choice: BindChoice;
}

export const BIND_NODE_INITIAL: BindNodeSnapshot = {
  open: false,
  docId: '',
  docTitle: '',
  currentNodeId: '',
  currentNodeLabel: '',
  recentNodes: [],
  choice: 'B',
};

const store = createStore<BindNodeSnapshot>(BIND_NODE_INITIAL);

export function getBindNode(): BindNodeSnapshot {
  return store.getState();
}

export function setBindNode(patch: Partial<BindNodeSnapshot>): void {
  store.setState(patch);
}

export function resetBindNode(): void {
  store.setState({ ...BIND_NODE_INITIAL });
}

export function useBindNode<T>(selector: (state: BindNodeSnapshot) => T): T {
  return useStore(store, selector);
}
