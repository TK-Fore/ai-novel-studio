/**
 * 设定总览 · 条目 / 人物卡投影（§14.3 左栏 + 右栏；零 IO 纯函数）。
 *
 * 与 overview.ts 分工：overview 只给「六类计数 + 人名摘要 + 关系」；本文件给「某一类的条目清单」和
 * 「某个人物卡要显示的行」——仍然只做读，不改契约、不建表、不写世界。
 *
 * 容错口径（与 relations.ts 一致）：
 *  - 属性值可能是字符串 / 对象 `{id,label}` / 数组；`rel.*` 不当普通属性展示（关系走 projectRelations）；
 *  - 同名属性多条时取「仍成立（valid.to===null）」且 valid.from 最大的那条（与 overview.currentAttr 同口径）；
 *  - 四态 `where` 属性：`at | traveling | unknown | absent`，缺省时按「有位置=在场、没位置=未知」；
 *    脏值不猜，按缺省口径。
 */

import type { EntityState, WorldEvent, WorldSnapshotAt } from '@novel/contracts';
import { OVERVIEW_GROUPS, type OverviewGroupKey, type PersonSummary } from './overview.js';
import { projectRelations, relationOf, REL_ATTR_PREFIX, type RelationView } from './relations.js';

/** 四态（§12.5.6 #3 / §14.3 #3）：在场 / 在途 / 未知 / 离场。 */
export const PRESENCE_STATES = ['at', 'traveling', 'unknown', 'absent'] as const;
export type Presence = (typeof PRESENCE_STATES)[number];

export interface PresenceMark {
  key: Presence;
  /** 节点/卡片上的状态点（沿用四态，不新造）。 */
  glyph: string;
  label: string;
}

export const PRESENCE_MARKS: readonly PresenceMark[] = [
  { key: 'at', glyph: '●', label: '在场' },
  { key: 'traveling', glyph: '◐', label: '在途' },
  { key: 'unknown', glyph: '？', label: '未知' },
  { key: 'absent', glyph: '○', label: '离场' },
];

export function presenceMark(p: Presence): PresenceMark {
  return PRESENCE_MARKS.find((m) => m.key === p) ?? PRESENCE_MARKS[2]!;
}

export function isPresence(v: unknown): v is Presence {
  return typeof v === 'string' && (PRESENCE_STATES as readonly string[]).includes(v);
}

/** 设定条目的一个属性行（UI 只吃这个）。 */
export interface EntryAttr {
  attribute: string;
  /** 已经转成可显示字符串（对象值取 label / JSON）。 */
  value: string;
}

export interface EntryView {
  id: string;
  name: string;
  attrs: EntryAttr[];
}

function valueToText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v && typeof v === 'object') {
    const rec = v as { label?: unknown; id?: unknown };
    if (typeof rec.label === 'string' && rec.label.trim()) return rec.label.trim();
    if (typeof rec.id === 'string' && rec.id.trim()) return rec.id.trim();
    try {
      return JSON.stringify(v);
    } catch {
      return '';
    }
  }
  return '';
}

function groupList(snap: WorldSnapshotAt, key: OverviewGroupKey): readonly EntityState[] {
  return (snap?.[key] as readonly EntityState[]) ?? [];
}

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

/** 某实体某属性的原始当前值（open 优先、from 最大）；给引用 id 解析用（不经过文本化）。 */
function rawCurrentAttr(list: readonly EntityState[], entityId: string, ...attrs: string[]): unknown {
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

/** 引用值可能是 `{id,label}` 或纯字符串；统一取 id 字符串。 */
function refIdOfValue(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string') {
    return ((v as { id: string }).id || '').trim();
  }
  return '';
}

/** 某实体每个属性的当前值（同名多条取 open 优先、from 最大）；`rel.*` 不算普通属性。 */
function currentAttrs(list: readonly EntityState[], entityId: string): EntryAttr[] {
  const best = new Map<string, { text: string; from: number; open: boolean }>();
  for (const st of list) {
    if (st.entityId !== entityId) continue;
    if (st.attribute.startsWith(REL_ATTR_PREFIX)) continue;
    const text = valueToText(st.value);
    if (!text.trim()) continue;
    const open = st.valid.to === null;
    const from = st.valid.from;
    const prev = best.get(st.attribute);
    if (!prev || (open && !prev.open) || (open === prev.open && from >= prev.from)) {
      best.set(st.attribute, { text, from, open });
    }
  }
  return Array.from(best.entries()).map(([attribute, v]) => ({ attribute, value: v.text }));
}

/** 左栏某一类的条目清单（名字优先 attribute='name'，缺省用 id 兜底；顺序 = 首次出现顺序）。 */
export function projectEntries(snap: WorldSnapshotAt, key: OverviewGroupKey): EntryView[] {
  const list = groupList(snap, key);
  return entityIds(list).map((id) => {
    const attrs = currentAttrs(list, id);
    const nameAttr = attrs.find((a) => a.attribute === 'name');
    return { id, name: nameAttr ? nameAttr.value : id, attrs };
  });
}

/** 六类条目的整页列表（左栏切类时直接取）。 */
export function projectAllEntries(snap: WorldSnapshotAt): Record<OverviewGroupKey, EntryView[]> {
  const out = {} as Record<OverviewGroupKey, EntryView[]>;
  for (const g of OVERVIEW_GROUPS) out[g.key] = projectEntries(snap, g.key);
  return out;
}

/** 人物卡（§14.3 右栏）：名字 / 属性行 / 此刻位置 + 四态 / 关系一览 / 未连上。 */
export interface PersonCardView {
  id: string;
  name: string;
  attrs: EntryAttr[];
  locationId: string;
  locationName: string;
  presence: Presence;
  /** 与 TA 直接相关的关系（出 + 入合并，顺序稳定）。 */
  relations: RelationView[];
  /** 关系对方显示名：id → 名字（缺省 id）。 */
  relationNames: Record<string, string>;
  /** 是否一条关系都没有。 */
  unconnected: boolean;
}

function attrText(attrs: readonly EntryAttr[], attribute: string): string {
  return attrs.find((a) => a.attribute === attribute)?.value ?? '';
}

export function personCard(snap: WorldSnapshotAt, entityId: string): PersonCardView | null {
  const chars = groupList(snap, 'characters');
  if (!chars.some((s) => s.entityId === entityId)) return null;
  const attrs = currentAttrs(chars, entityId);
  const name = attrText(attrs, 'name') || entityId;
  const locationId =
    refIdOfValue(rawCurrentAttr(chars, entityId, 'location')) ||
    refIdOfValue(rawCurrentAttr(chars, entityId, 'locationId'));

  const locList = groupList(snap, 'locations');
  const locAttrs = locationId ? currentAttrs(locList, locationId) : [];
  const locationName = locationId ? attrText(locAttrs, 'name') || locationId : '';

  const whereRaw = attrText(attrs, 'where');
  const presence: Presence = isPresence(whereRaw) ? whereRaw : locationId ? 'at' : 'unknown';

  const allRels = projectRelations(snap);
  const relations = allRels.filter((r) => r.from === entityId || r.to === entityId);
  const relationNames: Record<string, string> = {};
  for (const r of relations) {
    const other = r.from === entityId ? r.to : r.from;
    if (relationNames[other] !== undefined) continue;
    const otherAttrs = currentAttrs(chars, other);
    relationNames[other] = attrText(otherAttrs, 'name') || other;
  }

  return {
    id: entityId,
    name,
    attrs,
    locationId,
    locationName,
    presence,
    relations,
    relationNames,
    unconnected: relations.length === 0,
  };
}

/** 最近一次改变（§14.6 #9）：该实体属性上 storyTime 最大的一条 WorldEvent；同 tick 取后写入的。 */
export interface RecentChangeView {
  eventId: string;
  storyTime: number;
  attribute: string;
  /** 文本化后的值（如「前厅」）。 */
  valueText: string;
  type: string;
}

export function recentChange(events: readonly WorldEvent[], entityId: string): RecentChangeView | null {
  let best: WorldEvent | null = null;
  for (const e of events) {
    if (!e || e.entityId !== entityId) continue;
    if (!best || e.storyTime > best.storyTime || (e.storyTime === best.storyTime && e.recordedAt >= best.recordedAt)) {
      best = e;
    }
  }
  if (!best) return null;
  return {
    eventId: best.id,
    storyTime: best.storyTime,
    attribute: best.attribute,
    valueText: valueToText(best.value),
    type: best.type,
  };
}

/** 给「人物卡」的别名行：attribute in alias/aliases/aka。 */
export function personAliases(attrs: readonly EntryAttr[]): string {
  return attrText(attrs, 'alias') || attrText(attrs, 'aliases') || attrText(attrs, 'aka');
}

/** 快照里每个人物的四态（关系网节点状态点用；与 personCard 同口径，缺省有位置=在场）。 */
export function presenceOf(snap: WorldSnapshotAt): Record<string, Presence> {
  const chars = groupList(snap, 'characters');
  const out: Record<string, Presence> = {};
  for (const id of entityIds(chars)) {
    const attrs = currentAttrs(chars, id);
    const whereRaw = attrText(attrs, 'where');
    if (isPresence(whereRaw)) {
      out[id] = whereRaw;
      continue;
    }
    const loc = refIdOfValue(rawCurrentAttr(chars, id, 'location')) || refIdOfValue(rawCurrentAttr(chars, id, 'locationId'));
    out[id] = loc ? 'at' : 'unknown';
  }
  return out;
}

/** 类型别名（便于调用方只 import 一处）。 */
export type { PersonSummary };
export type { RelationView };
export { relationOf };
