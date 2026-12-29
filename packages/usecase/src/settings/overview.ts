/**
 * 设定总览的聚合投影（设计 §14.3）。
 *
 * 输入：T 时刻的世界快照（六组 `EntityState`）。
 * 输出：左栏六类计数 / 人物列表 / 每个人物卡要显示的那几行。
 *
 * 只做「读」：不写世界、不建表、不改契约。六类计数是**实体去重后**的数量
 * （同一实体多条属性只算 1 个人/地点），不是 `EntityState` 条数——否则「林澈」有 5 条属性会被算成 5 个人。
 */

import type { EntityState, WorldSnapshotAt } from '@novel/contracts';
import { projectRelations, relationsAround, type RelationView } from './relations.js';

/** 设定总览的六类（顺序即左栏顺序，§14.3 布局图；`activePlots` 在 UI 上叫「事件线」）。 */
export const OVERVIEW_GROUPS = [
  { key: 'characters', label: '人物' },
  { key: 'locations', label: '地点' },
  { key: 'factions', label: '势力' },
  { key: 'items', label: '物品' },
  { key: 'rules', label: '规则' },
  { key: 'activePlots', label: '事件线' },
] as const;

export type OverviewGroupKey = (typeof OVERVIEW_GROUPS)[number]['key'];

/** 每个人物的一个「当前值」小摘要（给人物卡用；没查到就空串，不编造）。 */
export interface PersonSummary {
  id: string;
  /** 名字：优先 attribute='name' 的值；没有就用 id 兜底（不猜）。 */
  name: string;
  /** 此刻位置：attribute='location'/'locationId' 的引用（§12.5.1 / 四态点）；没有则空串。 */
  locationId: string;
  /** 人物卡「此刻」那一行要展示的属性条数（身份/角色等）。 */
  attrCount: number;
}

/** 设定总览的整页视图（UI 只吃这个）。 */
export interface OverviewView {
  counts: Record<OverviewGroupKey, number>;
  people: PersonSummary[];
  relations: RelationView[];
  /** 未连上任何关系的人物 id（点进「未连上关系 N 人」用）。 */
  unconnected: string[];
  /** 当前被选中的人（= 传入的 focusId；没传则空串）。 */
  focusId: string;
  /** 选中的人 1 跳内关系（点人只看 1 跳，§14.3 #5）。 */
  focusRelations: RelationView[];
}

/** 取实体 id（同名属性可能多条，按 id 去重）。 */
function entityIds(list: readonly EntityState[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const st of list) {
    if (seen.has(st.entityId)) continue;
    seen.add(st.entityId);
    ids.push(st.entityId);
  }
  return ids;
}

/** 某实体某属性的「当前值」：取 valid.to===null 的那条（多条取 from 最大）；没有就 undefined。 */
function currentAttr(list: readonly EntityState[], entityId: string, ...attrs: string[]): unknown {
  let best: { v: unknown; from: number; open: boolean } | null = null;
  for (const st of list) {
    if (st.entityId !== entityId) continue;
    if (!attrs.includes(st.attribute)) continue;
    const open = st.valid.to === null;
    const from = st.valid.from;
    if (!best || (open && !best.open) || (open === best.open && from > best.from)) {
      best = { v: st.value, from, open };
    }
  }
  return best?.v;
}

/** 名字/位置这类引用值可能是 `{ id, label }` 或纯字符串；统一成字符串。 */
function refToString(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string') {
    return (v as { id: string }).id;
  }
  return '';
}

function displayName(v: unknown, id: string): string {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (v && typeof v === 'object' && typeof (v as { label?: unknown }).label === 'string') {
    const label = (v as { label: string }).label;
    if (label.trim()) return label.trim();
  }
  return id;
}

/** 构造某个人物的摘要（人物卡左半）。 */
export function personSummary(chars: readonly EntityState[], entityId: string): PersonSummary {
  const attrCount = chars.filter((s) => s.entityId === entityId).length;
  const name = displayName(currentAttr(chars, entityId, 'name'), entityId);
  const locationId = refToString(currentAttr(chars, entityId, 'location', 'locationId'));
  return { id: entityId, name, locationId, attrCount };
}

/**
 * 快照 → 设定总览视图。
 *
 * @param snap     T 时刻的世界快照（默认「此刻」；拖回 N0 就是 N0 的快照）
 * @param focusId  当前选中的人（可空；空 → `focusRelations` 为空）
 */
export function buildOverview(snap: WorldSnapshotAt, focusId = ''): OverviewView {
  const pick = (k: OverviewGroupKey): readonly EntityState[] => (snap[k] as readonly EntityState[]) ?? [];
  const counts = {} as Record<OverviewGroupKey, number>;
  for (const g of OVERVIEW_GROUPS) counts[g.key] = entityIds(pick(g.key)).length;

  const chars = pick('characters');
  const charIds = entityIds(chars);
  const people = charIds.map((id) => personSummary(chars, id));
  const relations = projectRelations(snap);
  const linked = new Set<string>();
  for (const r of relations) {
    linked.add(r.from);
    linked.add(r.to);
  }
  const unconnected = charIds.filter((id) => !linked.has(id));
  const focusRelations = focusId ? relationsAround(relations, focusId).outgoing.concat(relationsAround(relations, focusId).incoming) : [];

  return {
    counts,
    people,
    relations,
    unconnected,
    focusId,
    focusRelations,
  };
}
