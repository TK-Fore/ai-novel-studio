/**
 * 设定总览 · 整页视图（§14.3；岛只吃这一个对象）。
 *
 * 把 usecase 里已有纯函数拼起来：
 *   buildOverview（六类计数 + 人物 + 关系） + projectAllEntries（左栏条目） +
 *   layoutRelations（中栏关系网坐标） + personCard（右栏人物卡） + timelineRange（顶部时间切片）。
 * 零 IO、零 DOM：命令层给快照与事件，这里只算。
 */

import type { EntityState, StoryTick, WorldEvent, WorldSnapshotAt } from '@novel/contracts';
import { buildOverview, type OverviewView } from './overview.js';
import { projectAllEntries, personCard, personAliases, presenceOf, recentChange, type EntryView, type PersonCardView, type Presence, type RecentChangeView } from './entries.js';
import { layoutRelations, type RelationGraph } from './layout.js';

export interface TimelineRange {
  min: number;
  max: number;
  /** 滑块当前值。 */
  at: number;
  /** 全部候选 tick（升序去重：0 + 事件 storyTime），供刻度/跳选。 */
  ticks: number[];
}

/** 时间切片范围：min 从 0 起（N0 = 世界初成），max = 当前 scope 最大 storyTime。 */
export function timelineRange(events: readonly WorldEvent[], at?: number): TimelineRange {
  const set = new Set<number>([0]);
  for (const e of events) {
    if (e && Number.isFinite(e.storyTime)) set.add(e.storyTime);
  }
  const ticks = Array.from(set).sort((a, b) => a - b);
  const max = ticks.length ? (ticks[ticks.length - 1] as number) : 0;
  const cur = typeof at === 'number' && Number.isFinite(at) ? Math.max(0, Math.min(max, Math.floor(at))) : max;
  return { min: 0, max, at: cur, ticks };
}

/** 只取某属性在一个实体上的当前值（给资料侧栏一行身份用）。 */
function roleOf(attrs: ReadonlyArray<{ attribute: string; value: string }>): string {
  return attrs.find((a) => a.attribute === 'role')?.value || attrs.find((a) => a.attribute === 'identity')?.value || '';
}

export interface OverviewPageView {
  /** 当前快照的 at（= 时间切片值）。 */
  at: StoryTick;
  timeline: TimelineRange;
  counts: OverviewView['counts'];
  total: number;
  /** 左栏六类条目。 */
  entries: Record<string, EntryView[]>;
  people: OverviewView['people'];
  relations: OverviewView['relations'];
  unconnected: string[];
  focusId: string;
  focusRelations: OverviewView['focusRelations'];
  graph: RelationGraph;
  card: PersonCardView | null;
  cardAliases: string;
  recent: RecentChangeView | null;
  /** 人物 id → 显示名（未选时也给，供 UI 图例/列表用）。 */
  nameOf: Record<string, string>;
  /** 人物 id → 一行身份（role/identity 属性，空串则无）。 */
  roleOf: Record<string, string>;
  /** 人物 id → 四态（关系网节点状态点；与 personCard 同口径）。 */
  presence: Record<string, Presence>;
  /** 人物 id → 此刻位置显示文本（location/locationId 属性的当前值；没有则缺省）。 */
  locationOf: Record<string, string>;
  /** 待复核（§5.8）：本期没有冲突扫描落库，恒 0（UI 占位显示「0 条」）。 */
  pendingReview: number;
}

export function buildOverviewPage(
  snap: WorldSnapshotAt,
  events: readonly WorldEvent[],
  focusId = '',
  at?: number,
): OverviewPageView {
  const timeline = timelineRange(events, at);
  const ov = buildOverview(snap, focusId);
  const entries = projectAllEntries(snap);
  const total = entries ? Object.values(entries).reduce((n, list) => n + list.length, 0) : 0;
  const graph = layoutRelations(ov.people, ov.relations, focusId);
  const card = focusId ? personCard(snap, focusId) : null;

  const nameOf: Record<string, string> = {};
  const roleOfMap: Record<string, string> = {};
  const locationOf: Record<string, string> = {};
  for (const p of ov.people) nameOf[p.id] = p.name;
  for (const ent of entries.characters ?? []) {
    roleOfMap[ent.id] = roleOf(ent.attrs);
    const loc = ent.attrs.find((a) => a.attribute === 'location')?.value || ent.attrs.find((a) => a.attribute === 'locationId')?.value || '';
    if (loc) locationOf[ent.id] = loc;
  }

  return {
    at: typeof snap?.at === 'number' ? snap.at : timeline.at,
    timeline,
    counts: ov.counts,
    total,
    entries,
    people: ov.people,
    relations: ov.relations,
    unconnected: ov.unconnected,
    focusId: ov.focusId,
    focusRelations: ov.focusRelations,
    graph,
    card,
    cardAliases: card ? personAliases(card.attrs) : '',
    recent: focusId ? recentChange(events, focusId) : null,
    nameOf,
    roleOf: roleOfMap,
    presence: presenceOf(snap),
    locationOf,
    pendingReview: 0,
  };
}

/** 该 tick 时刻的某类实体列表（左栏点条目时取一行摘要用；零快照时返回 []）。 */
export function entriesAt(snap: WorldSnapshotAt, key: string): EntityState[] {
  return (snap as unknown as Record<string, EntityState[] | undefined>)[key] ?? [];
}
