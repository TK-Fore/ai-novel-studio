/**
 * 世界地图契约（补篇 §3.2 / 设计 §12.5.1；T4 落地）。
 *
 * 口径：
 *  - **一份图 / 一个世界**：`MapDef` 存一张图（默认 64×64 网格），节点只在 `snapshot.delta.mapDiffs`
 *    里记增量（新增/移动/改名 Place），不是每个节点复制一张图；
 *  - 人物位置**不存坐标**：`locationId` → 渲染时查 `PlaceDef` 中心（单向轴：人物 → locationId → Place）；
 *  - 版式编辑（拖 block/Place、改名、删）= 改 `MapDef`，**不产生节点、不写世界事件**（§12.5.6 #1）；
 *  - 人物位置四态（§12.5.6 #3）：`at` 落点 / `traveling` 在途（路径中点）/ `unknown` 未知 / `absent` 离场。
 *  - 多张图下钻（§12.5.6 #2）：先留 `parentMapId?` + `kind` 字段，先做 world/city 两级。
 */

import type { ID } from './core.js';

export type MapCoord = 'grid' | 'free';
export type MapKind = 'world' | 'city' | 'building' | 'floor';
export type BlockKind = 'region' | 'building' | 'passage' | 'water' | 'void';
export type PlaceKind = 'site' | 'room' | 'outdoor';

export const MAP_KINDS: readonly MapKind[] = ['world', 'city', 'building', 'floor'];
export const BLOCK_KINDS: readonly BlockKind[] = ['region', 'building', 'passage', 'water', 'void'];
export const PLACE_KINDS: readonly PlaceKind[] = ['site', 'room', 'outdoor'];

/** 世界地图（一本书/世界一份；版式改动不写事件）。 */
export interface MapDef {
  id: ID;
  /** 所属作品（书）id —— 仓按它索引。 */
  workId: ID;
  /** 世界 id（默认 'default'，对齐 map_graph.world_id）。 */
  worldId: ID;
  width: number;
  height: number;
  coord: MapCoord;
  blocks: BlockDef[];
  /** 地点（位于某个 block 内；有自己的 x/y/w/h 与 kind/aliases）。 */
  places: PlaceDef[];
  /** 多张图下钻（world/city 两级；空 = 顶层世界图）。 */
  parentMapId?: ID;
  kind?: MapKind;
}

export interface BlockDef {
  id: ID;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: BlockKind;
}

export interface PlaceDef {
  id: ID;
  blockId: ID;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: PlaceKind;
  aliases: string[];
}

/** 地图增量（§12.5.1）：新增/移动/改名 Place（节点快照 delta.mapDiffs）。 */
export interface NodeMapDiff {
  op: 'add' | 'move' | 'rename';
  placeId?: ID;
  blockId?: ID;
  patch?: Record<string, unknown>;
}
