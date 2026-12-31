/**
 * T3 · 世界树岛状态桥（命令式 .ts，非 JSX）。
 *
 * 真源在 commands/worldtree.ts：读 WorldTreeRepo → usecase buildTreeView / layoutTree / buildTreeEdges /
 * buildMomentView → setWorldtree 推到这里；岛只吃快照（TreeView / TreeLayout / 节点位置 / 时刻面板）、发 actions。
 * 字段全部可序列化纯数据（坐标是普通数字，无 DOM 引用）。
 */
import type { BranchListView, MomentView, NodeCardDigest, TreeEdge, TreeLayout, TreeView } from '@novel/usecase';
import { createStore, useStore } from '../../store';

export interface WorldTreeSnapshot {
  /** 世界树层显隐（body.worldtree-open 的镜像）。 */
  open: boolean;
  /** 树投影（每枝一行；空树 rows=[]）。 */
  view: TreeView | null;
  /** 坐标布局（dagre 算好的左上角 + 宽高）。 */
  layout: TreeLayout | null;
  /** 连线（枝内父子 + 跨行分岔虚线）。 */
  edges: TreeEdge[];
  /** 当前选中节点 id（空串 = 未选）。 */
  selectedId: string;
  /** 当前分枝 id（分岔后新枝成为当前）。 */
  activeBranchId: string;
  /** 当前指针（「回到这里」移动的 current；空串 = 跟 selected 一致）。 */
  pointerId: string;
  /** 节点卡摘要（§12.3）：节点 id → 人数/物品/地点 + hover 的 stateDelta 前 2 条。 */
  digests: Record<string, NodeCardDigest>;
  /** S6 分枝管理列表投影（与世界树同源；page='list' 时渲染）。 */
  branchList: BranchListView | null;
  /** 页内切换：'tree' 世界树（时间视图，默认） / 'list' 分枝管理（管理视图，S6）。 */
  page: 'tree' | 'list';
  /** 时刻面板（点中节点后的该刻世界；detailOpen 为 true 时才显示）。 */
  moment: MomentView | null;
  detailOpen: boolean;
  loading: boolean;
  error: string;
  bookId: string;
}

export const WORLDTREE_INITIAL: WorldTreeSnapshot = {
  open: false,
  view: null,
  layout: null,
  edges: [],
  selectedId: '',
  activeBranchId: '',
  pointerId: '',
  digests: {},
  branchList: null,
  page: 'tree',
  moment: null,
  detailOpen: false,
  loading: false,
  error: '',
  bookId: '',
};

const store = createStore<WorldTreeSnapshot>(WORLDTREE_INITIAL);

export function getWorldtree(): WorldTreeSnapshot {
  return store.getState();
}

export function subscribeWorldtree(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function setWorldtree(patch: Partial<WorldTreeSnapshot>): void {
  store.setState(patch);
}

export function resetWorldtree(): void {
  store.setState({ ...WORLDTREE_INITIAL });
}

export function useWorldtree<T>(selector: (state: WorldTreeSnapshot) => T): T {
  return useStore(store, selector);
}
