/**
 * T5 · 章纲视图岛状态桥（命令式 .ts，非 JSX）。
 *
 * 真源在 commands/outline.ts：读 WorldTreeRepo（一条枝的节点）+ 当前正文段落
 * → usecase `buildOutlineView`（卷分组 / 当前卷窗口 / 历史卷折叠 / 下个 planned）→ setOutline 推到这里；
 * 岛只吃快照（OutlineView）、发 actions（回注命令层）。
 * 字段全部可序列化纯数据（无 DOM 引用）。
 */
import type { OutlineView } from '@novel/usecase';
import { createStore, useStore } from '../../store';

/** 章末钩子软提示（章写完且这一章还没留 hook 时问一次；“以后不再问”记在 data/outline-prefs-store）。 */
export interface OutlineHookPrompt {
  nodeId: string;
  label: string;
}

export interface OutlineSnapshot {
  /** 章纲层显隐（body.outline-open 的镜像）。 */
  open: boolean;
  /** 章纲投影（空树 view.cards=[]）。 */
  view: OutlineView | null;
  /** 当前写作节点 id（缺省由 usecase 推：第一个 planned/writing，否则最后 landed）。 */
  currentId: string;
  /** 选中的节点 id（只做 UI 高亮，不改当前写作节点）。 */
  selectedId: string;
  /** 已点开的历史卷号（当前卷恒展开，不用进这里）。 */
  expandedVolumes: number[];
  loading: boolean;
  error: string;
  bookId: string;
  /** 章末钩子软提示（null = 不显示）。 */
  hookPrompt: OutlineHookPrompt | null;
}

export const OUTLINE_INITIAL: OutlineSnapshot = {
  open: false,
  view: null,
  currentId: '',
  selectedId: '',
  expandedVolumes: [],
  loading: false,
  error: '',
  bookId: '',
  hookPrompt: null,
};

const store = createStore<OutlineSnapshot>(OUTLINE_INITIAL);

export function getOutline(): OutlineSnapshot {
  return store.getState();
}

export function subscribeOutline(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function setOutline(patch: Partial<OutlineSnapshot>): void {
  store.setState(patch);
}

export function resetOutline(): void {
  store.setState({ ...OUTLINE_INITIAL, expandedVolumes: [] });
}

export function useOutline<T>(selector: (state: OutlineSnapshot) => T): T {
  return useStore(store, selector);
}
