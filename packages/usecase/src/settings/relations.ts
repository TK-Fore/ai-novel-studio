/**
 * 设定总览 · 人物关系投影（设计 §14.2）。
 *
 * 关系**不是**独立的表：它是 `EntityState` 的一个普通属性，走同一条 `WorldEvent` 时间线：
 *   character.rel.<对方id> = { sid, type:'ally'|'foe'|'mentor'|'kin'|'other', sinceEvent?, note? }
 *
 * 本文件只做纯投影：`WorldSnapshotAt` → `RelationView[]`。零 DOM、零 IO、可单测。
 * 为什么在 usecase 而不是 UI：UI 层不许自己拆世界快照（`ui-boundary` 红线），
 * 同一份投影要 Service / 云上都用，所以放纯函数在最内层。
 *
 * 容错口径：
 * - 属性名不是 `rel.` 开头 → 忽略（那是身份/位置等其它属性）；
 * - `value` 不是对象 / 缺 `type` / `type` 不在 5 枚举 → 忽略（脏数据不进图，不猜）；
 * - 同一 (from,to) 多条（不同 valid 区间）→ 只取**区间覆盖 at** 的那条，其次取最新 from 的一条。
 */

import type { EntityState, WorldSnapshotAt } from '@novel/contracts';

/** 关系类型 5 枚举（§14.2 固定；图例文字可改，**类型不能自造**）。 */
export const REL_TYPES = ['ally', 'foe', 'mentor', 'kin', 'other'] as const;
export type RelType = (typeof REL_TYPES)[number];

/** 一条关系的投影视图（UI 只吃这个，不摸 EntityState）。 */
export interface RelationView {
  /** 发起方实体 id（A 对 B 的这条关系写在 A 身上）。 */
  from: string;
  /** 对方实体 id（写成 `rel.<to>`）。 */
  to: string;
  /** 5 枚举之一（脏数据已过滤）。 */
  type: RelType;
  /** 关系的稳定 id（= value.sid；缺失时留空串，UI 按 from+to+type 兜底 key）。 */
  sid: string;
  /** 从哪个事件起成立（可选）。 */
  sinceEvent?: string;
  /** 备注（可选）。 */
  note?: string;
}

/** 关系属性前缀（`attribute` 以此开头）。 */
export const REL_ATTR_PREFIX = 'rel.';

export function isRelType(v: unknown): v is RelType {
  return typeof v === 'string' && (REL_TYPES as readonly string[]).includes(v);
}

/** 从 `attribute` 里取对方 id：`rel.shen` → `shen`；不是关系属性 → null。 */
export function relTargetOf(attribute: string): string | null {
  if (typeof attribute !== 'string' || !attribute.startsWith(REL_ATTR_PREFIX)) return null;
  const to = attribute.slice(REL_ATTR_PREFIX.length);
  return to.length ? to : null;
}

/**
 * 把一条 `EntityState` 解析成 `RelationView`；不合格（不是关系属性 / 值不合法）→ null。
 * 不抛异常：世界快照里可能混进脏数据，投影要「跳过」而不是「炸掉」。
 */
export function relationOf(state: EntityState): RelationView | null {
  const to = relTargetOf(state.attribute);
  if (!to) return null;
  const v = state.value;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const rec = v as Record<string, unknown>;
  const type = rec.type;
  if (!isRelType(type)) return null;
  const sid = typeof rec.sid === 'string' ? rec.sid : '';
  const sinceEvent = typeof rec.sinceEvent === 'string' ? rec.sinceEvent : undefined;
  const note = typeof rec.note === 'string' ? rec.note : undefined;
  return { from: state.entityId, to, type, sid, ...(sinceEvent ? { sinceEvent } : {}), ...(note ? { note } : {}) };
}

/**
 * 快照 → 关系列表（§14.3 关系网的数据源）。
 *
 * - 只看 `characters` 组（§14.2 已定：关系先放进 characters 的属性里，不新增分组）；
 * - 同一 (from,to) 去重：优先取 `valid.to === null`（仍成立）的那条，其次 `valid.from` 最大；
 * - 输出按 `from`→`to` 稳定排序，保证渲染/测试可复现。
 */
export function projectRelations(snap: Pick<WorldSnapshotAt, 'characters'>): RelationView[] {
  const list = Array.isArray(snap?.characters) ? snap.characters : [];
  const best = new Map<string, { rel: RelationView; from: number; open: boolean }>();
  for (const st of list) {
    const rel = relationOf(st);
    if (!rel) continue;
    const key = `${rel.from}\u0000${rel.to}`;
    const open = st.valid.to === null;
    const from = st.valid.from;
    const prev = best.get(key);
    if (!prev || (open && !prev.open) || (open === prev.open && from > prev.from)) {
      best.set(key, { rel, from, open });
    }
  }
  return Array.from(best.values())
    .map((x) => x.rel)
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
}

/** 把关系按「谁对谁」索引：from → 关系列表、to → 关系列表（点人只看 1 跳用）。 */
export function relationsAround(rels: readonly RelationView[], entityId: string): {
  outgoing: RelationView[];
  incoming: RelationView[];
} {
  const outgoing: RelationView[] = [];
  const incoming: RelationView[] = [];
  for (const r of rels) {
    if (r.from === entityId) outgoing.push(r);
    if (r.to === entityId) incoming.push(r);
  }
  return { outgoing, incoming };
}

/** 未连上任何关系的人（左栏「未连上关系 N 人」常驻，§14.6 #1）。 */
export function unconnectedPeople(characterIds: readonly string[], rels: readonly RelationView[]): string[] {
  const linked = new Set<string>();
  for (const r of rels) {
    linked.add(r.from);
    linked.add(r.to);
  }
  return characterIds.filter((id) => !linked.has(id));
}
