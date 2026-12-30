/**
 * T4 · 世界地图岛状态桥（命令式 .ts，非 JSX）。
 *
 * 真源在 commands/map.ts：读 MapRepo → base（版式底图）+ 世界树节点链的 mapDiffs 增量叠
 * （usecase applyMapDelta）→ 该节点时刻的地图 + 人物落位（buildMapPeople）→ setMap 推到这里；
 * 岛只吃快照、发 actions。
 */
import type { MapDef, MapIssue, MapPeopleView } from '@novel/usecase';
import { createStore, useStore } from '../../store';

export type MapSelKind = '' | 'block' | 'place';

export interface MapSnapshot {
  /** 地图编辑层显隐（body.map-open 的镜像）。 */
  open: boolean;
  /** 该节点时刻的地图（base + 节点链增量叠完；编辑时也指这个视图）。 */
  map: MapDef | null;
  /** 版式底图（没有被增量改过的 Map 定义；编辑对象）。 */
  base: MapDef | null;
  /** 人物落位（at 落点 / traveling / unknown / absent）。 */
  people: MapPeopleView | null;
  /** 增量来源节点（空串 = 看底图，不叠增量）。 */
  atNodeId: string;
  /** `N<深度>`（空串 = 无节点）。 */
  atLabel: string;
  selectedKind: MapSelKind;
  selectedId: string;
  issues: MapIssue[];
  canUndo: boolean;
  canRedo: boolean;
  loading: boolean;
  error: string;
  bookId: string;
}

export const MAP_INITIAL: MapSnapshot = {
  open: false,
  map: null,
  base: null,
  people: null,
  atNodeId: '',
  atLabel: '',
  selectedKind: '',
  selectedId: '',
  issues: [],
  canUndo: false,
  canRedo: false,
  loading: false,
  error: '',
  bookId: '',
};

const store = createStore<MapSnapshot>(MAP_INITIAL);

export function getMapUi(): MapSnapshot {
  return store.getState();
}

export function subscribeMapUi(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function setMapUi(patch: Partial<MapSnapshot>): void {
  store.setState(patch);
}

export function resetMapUi(): void {
  store.setState({ ...MAP_INITIAL });
}

export function useMapUi<T>(selector: (state: MapSnapshot) => T): T {
  return useStore(store, selector);
}
