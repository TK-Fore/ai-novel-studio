/**
 * 世界地图 · 纯函数模型（T4 补篇 §3.2 / 设计 §12.5.1–12.5.6；零 IO）。
 *
 * 四件事：
 *  1. `emptyMap(workId)` —— 默认 64×64 网格空白图（§12.5.6 #5 默认尺度）；
 *  2. `applyMapDelta(map, mapDiffs)` —— 该节点时刻的地图（Map 定义 + 从 N0 到本节点的 mapDiffs 累加）；
 *  3. `placeOf(value)` —— 人物位置 4 态解析（at / traveling / unknown / absent）；
 *  4. `validateMap(map)` —— 校验（Block/Place 重叠、Place 越界、不在所属 Block 内）→「哪里错 + 怎么办」。
 *
 * 口径：
 *  - 人物位置**不存坐标**：`locationId` → `placeCenter(place)`；地图上不能拖人（改位置 = 改 locationId）；
 *  - 版式编辑（拖 block/Place）只改 `MapDef`，不产生节点、不走冲突检查（§12.5.6 #1）；
 *  - 校验只报告问题（`MapIssue[]`），不抛；坐标用数字，`grid` 默认 1 格 = 1 单位。
 */

import type { BlockDef, EntityState, MapDef, NodeMapDiff, PlaceDef, StateValue } from '@novel/contracts';

/** 世界默认尺度（§12.5.6 #5：64×64；可扩）。 */
export const MAP_DEFAULT_SIZE = 64;

/** 上限（§12.5.6 #5）：block ≤ 60、Place ≤ 300（按图计）。 */
export const MAP_MAX_BLOCKS = 60;
export const MAP_MAX_PLACES = 300;

export type WhereState = 'at' | 'traveling' | 'unknown' | 'absent';

export interface CharWhere {
  /** at = 落点；traveling = 在途；unknown = 未知；absent = 离场/死亡；none = 没记 */
  state: WhereState | 'none';
  placeId: string;
}

/** 空白世界图（默认 64×64 网格；workId 必填，用于仓按书索引）。 */
export function emptyMap(workId: string, worldId = 'default'): MapDef {
  return {
    id: 'map-world',
    workId: workId || 'local',
    worldId,
    width: MAP_DEFAULT_SIZE,
    height: MAP_DEFAULT_SIZE,
    coord: 'grid',
    blocks: [],
    places: [],
    kind: 'world',
  };
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown, fallback: number): number {
  return isNum(v) ? v : fallback;
}

function numOr(v: unknown): number | null {
  return isNum(v) ? v : null;
}

function cloneMap(m: MapDef): MapDef {
  const out: MapDef = {
    ...m,
    blocks: m.blocks.map((b) => ({ ...b })),
    places: m.places.map((p) => ({ ...p, aliases: [...(p.aliases || [])] })),
  };
  return out;
}

/** 只取本函数的字段，非法 patch 字段忽略（脏数据跳过，不抛）。 */
function applyPlacePatch(place: PlaceDef, patch: Record<string, unknown> | undefined): PlaceDef {
  if (!patch || typeof patch !== 'object') return place;
  const next: PlaceDef = { ...place, aliases: [...place.aliases] };
  if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim();
  if (typeof patch.blockId === 'string' && patch.blockId) next.blockId = patch.blockId;
  if (patch.kind === 'site' || patch.kind === 'room' || patch.kind === 'outdoor') next.kind = patch.kind;
  const x = numOr(patch.x);
  const y = numOr(patch.y);
  const w = numOr(patch.w);
  const h = numOr(patch.h);
  if (x !== null) next.x = x;
  if (y !== null) next.y = y;
  if (w !== null && w > 0) next.w = w;
  if (h !== null && h > 0) next.h = h;
  if (Array.isArray(patch.aliases)) next.aliases = (patch.aliases as unknown[]).filter((a): a is string => typeof a === 'string' && !!a.trim());
  return next;
}

/**
 * 把本节点（及其祖先）的 `delta.mapDiffs` 按顺序叠到 `Map` 定义上，得到该节点时刻的地图。
 * 不修改入参（返回新图）。口径：
 *  - `add`：placeId 已有 → 视为改；没有则按 `blockId` + `patch`（name/x/y/w/h/kind/aliases）新建 Place；
 *  - `move`：只改 x/y/w/h（可带 blockId 换块）；
 *  - `rename`：只改 name（可带 aliases）；
 *  - 缺 placeId / 未知 op → 跳过；
 *  - `add` 的 blockId 不在 blocks 里 → 仍创建（但 `validateMap` 会报「不在所属 block 内」）。
 */
export function applyMapDelta(map: MapDef, mapDiffs: readonly NodeMapDiff[]): MapDef {
  const out = cloneMap(map);
  if (!Array.isArray(mapDiffs) || mapDiffs.length === 0) return out;
  for (const d of mapDiffs) {
    if (!d || typeof d !== 'object') continue;
    const op = d.op;
    if (op !== 'add' && op !== 'move' && op !== 'rename') continue;
    const placeId = str(d.placeId);
    if (!placeId) continue;
    const patch = d.patch && typeof d.patch === 'object' ? d.patch : undefined;
    const idx = out.places.findIndex((p) => p.id === placeId);
    if (op === 'add') {
      if (idx >= 0) {
        out.places[idx] = applyPlacePatch(out.places[idx]!, patch);
      } else {
        const base: PlaceDef = {
          id: placeId,
          blockId: str(d.blockId) || str(patch && patch.blockId),
          name: str(patch && patch.name) || placeId,
          x: num(patch && patch.x, 0),
          y: num(patch && patch.y, 0),
          w: num(patch && patch.w, 6),
          h: num(patch && patch.h, 4),
          kind: 'site',
          aliases: [],
        };
        out.places.push(applyPlacePatch(base, patch));
      }
    } else if (op === 'move') {
      if (idx < 0) continue;
      out.places[idx] = applyPlacePatch(out.places[idx]!, patch);
      if (typeof d.blockId === 'string' && d.blockId) out.places[idx]!.blockId = d.blockId;
    } else {
      if (idx < 0) continue;
      if (patch && typeof patch.name === 'string' && patch.name.trim()) out.places[idx]!.name = patch.name.trim();
      if (patch && Array.isArray(patch.aliases)) {
        out.places[idx]!.aliases = (patch.aliases as unknown[]).filter((a): a is string => typeof a === 'string' && !!a.trim()).map((a) => a.trim());
      }
    }
  }
  return out;
}

/** Place 中心点（渲染人物标记用；x/y 是左上角，w/h 是占地）。 */
export function placeCenter(p: Pick<PlaceDef, 'x' | 'y' | 'w' | 'h'>): { x: number; y: number } {
  return { x: p.x + p.w / 2, y: p.y + p.h / 2 };
}

/** Place 是否包含某点（含边界）。 */
export function placeContains(p: Pick<PlaceDef, 'x' | 'y' | 'w' | 'h'>, x: number, y: number): boolean {
  return x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h;
}

/** 人物位置快照值（EntityState.value）→ 4 态解析；只认 `locationId`/`location`/`where` 三键。 */
export function placeOf(value: StateValue | undefined | null): CharWhere {
  if (value === null || value === undefined) return { state: 'none', placeId: '' };
  if (typeof value === 'string') {
    const s = value.trim();
    return s ? { state: 'at', placeId: s } : { state: 'none', placeId: '' };
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    const where = rec.where;
    if (where === 'traveling' || where === 'unknown' || where === 'absent') {
      return { state: where, placeId: '' };
    }
    const raw = rec.locationId ?? rec.location ?? rec.placeId;
    if (typeof raw === 'string' && raw.trim()) return { state: 'at', placeId: raw.trim() };
    if (typeof rec.id === 'string' && rec.id.trim()) return { state: 'at', placeId: rec.id.trim() };
    if (where === 'at') return { state: 'at', placeId: '' };
  }
  return { state: 'none', placeId: '' };
}

/** 矩形是否重叠（正面积交集才算；边贴边不算）。 */
export function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  const ax2 = a.x + a.w;
  const ay2 = a.y + a.h;
  const bx2 = b.x + b.w;
  const by2 = b.y + b.h;
  return a.x < bx2 && b.x < ax2 && a.y < by2 && b.y < ay2;
}

export type MapIssueCode =
  | 'block-overlap'
  | 'place-overlap'
  | 'place-out-of-block'
  | 'place-out-of-map'
  | 'block-out-of-map'
  | 'too-many-blocks'
  | 'too-many-places';

export interface MapIssue {
  code: MapIssueCode;
  /** 涉及的图元 id（高亮用；重叠给两个） */
  ids: string[];
  /** 哪里错 + 怎么办（一句话，不弹窗） */
  message: string;
}

/**
 * 校验一张图（版式编辑时调；只报告、不修改、不抛）。
 * 口径（§12.5.6 #6）：Block/Place 重叠、Place 越界、不在所属 Block 内、超上限。
 */
export function validateMap(map: MapDef): MapIssue[] {
  const issues: MapIssue[] = [];
  const W = map.width;
  const H = map.height;
  const blocks = Array.isArray(map.blocks) ? map.blocks : [];
  const places = Array.isArray(map.places) ? map.places : [];
  if (blocks.length > MAP_MAX_BLOCKS) {
    issues.push({ code: 'too-many-blocks', ids: [], message: `区域太多（${blocks.length} > ${MAP_MAX_BLOCKS}），请分层或归档一些。` });
  }
  if (places.length > MAP_MAX_PLACES) {
    issues.push({ code: 'too-many-places', ids: [], message: `地点太多（${places.length} > ${MAP_MAX_PLACES}），请分层或归档一些。` });
  }
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.x < 0 || b.y < 0 || b.x + b.w > W || b.y + b.h > H) {
      issues.push({ code: 'block-out-of-map', ids: [b.id], message: `区域「${b.name || b.id}」超出地图边界，把它挪回 ${W}×${H} 内。` });
    }
    for (let j = i + 1; j < blocks.length; j++) {
      const o = blocks[j]!;
      if (rectsOverlap(b, o)) {
        issues.push({ code: 'block-overlap', ids: [b.id, o.id], message: `区域「${b.name || b.id}」与「${o.name || o.id}」重叠，挪开一个。` });
      }
    }
  }
  const blockById = new Map<string, BlockDef>();
  for (const b of blocks) blockById.set(b.id, b);
  for (let i = 0; i < places.length; i++) {
    const p = places[i]!;
    const parent = blockById.get(p.blockId);
    if (!parent) {
      issues.push({ code: 'place-out-of-block', ids: [p.id], message: `地点「${p.name || p.id}」不在任何区域里，把它放进某个区域。` });
    } else if (p.x < parent.x || p.y < parent.y || p.x + p.w > parent.x + parent.w || p.y + p.h > parent.y + parent.h) {
      issues.push({ code: 'place-out-of-block', ids: [p.id, parent.id], message: `地点「${p.name || p.id}」超出区域「${parent.name || parent.id}」，拖回区域内或缩小占地。` });
    }
    if (p.x < 0 || p.y < 0 || p.x + p.w > W || p.y + p.h > H) {
      issues.push({ code: 'place-out-of-map', ids: [p.id], message: `地点「${p.name || p.id}」超出地图边界，把它挪回 ${W}×${H} 内。` });
    }
    for (let j = i + 1; j < places.length; j++) {
      const o = places[j]!;
      if (rectsOverlap(p, o)) {
        issues.push({ code: 'place-overlap', ids: [p.id, o.id], message: `地点「${p.name || p.id}」与「${o.name || o.id}」重叠，挪开一个。` });
      }
    }
  }
  return issues;
}

/** 网格吸附（拖/缩放时用；`grid` 坐标默认 1 格 = 1 单位，取整）。 */
export function snapToGrid(v: number, step = 1): number {
  if (!isNum(v) || !isNum(step) || step <= 0) return 0;
  return Math.round(v / step) * step;
}

/** 把一个矩形夹回地图内（拖 block/Place 时防越界）。 */
export function clampRect(
  r: { x: number; y: number; w: number; h: number },
  width: number,
  height: number,
): { x: number; y: number; w: number; h: number } {
  const w = Math.max(1, Math.min(r.w, width));
  const h = Math.max(1, Math.min(r.h, height));
  return {
    x: Math.max(0, Math.min(r.x, width - w)),
    y: Math.max(0, Math.min(r.y, height - h)),
    w,
    h,
  };
}

/* ================= 人物落位（§12.5.4：单向轴 人物 → locationId → Place 中心） ================= */

export interface MapMarker {
  id: string;
  name: string;
  /** 落点坐标（state==='at' 且找到 Place 时有效） */
  x: number;
  y: number;
  /** 命中的 Place id（空串 = 没找到地点） */
  placeId: string;
  state: WhereState | 'none';
}

export interface MapPeopleView {
  /** at 且命中 Place：落在地图上的标记 */
  markers: MapMarker[];
  /** 在途 / 未知 / 离场 / 没记位置 的名单（不进地图） */
  traveling: MapMarker[];
  unknown: MapMarker[];
  absent: MapMarker[];
  /** placeId → 在该地点的角色 id（含落点标记） */
  byPlace: Record<string, MapMarker[]>;
}

/** 人物位置属性的候选名（与 moment.ts 同口径）。 */
const LOC_ATTRS = ['locationId', 'location', 'where'] as const;

/** 单个角色的位置属性（属性名 + 值）：open 优先、from 最大。 */
function locPair(states: readonly EntityState[], entityId: string): { attr: string; value: StateValue } | null {
  let best: EntityState | null = null;
  let bestAttr = '';
  for (const attribute of LOC_ATTRS) {
    for (const s of states) {
      if (!s || s.entityId !== entityId || s.attribute !== attribute) continue;
      const open = !s.valid || s.valid.to === null;
      const bestOpen = best ? !best.valid || best.valid.to === null : false;
      const from = s.valid ? s.valid.from : 0;
      const bestFrom = best && best.valid ? best.valid.from : -1;
      if (!best || (open && !bestOpen) || (open === bestOpen && from >= bestFrom)) {
        best = s;
        bestAttr = attribute;
      }
    }
  }
  return best ? { attr: bestAttr, value: best.value } : null;
}

function nameOf(states: readonly EntityState[], entityId: string): string {
  let name = '';
  for (const s of states) {
    if (s && s.entityId === entityId && s.attribute === 'name' && typeof s.value === 'string' && s.value.trim()) {
      name = s.value.trim();
    }
  }
  return name || entityId;
}

/**
 * 把该刻的角色快照投影到地图标记（§12.5.4）：
 *  - 只认 `locationId`/`location`/`where` 属性（不存坐标）；找到 Place → 落中心；
 *  - 找不到 Place 或 `at` 无地点 → 留在 unknown（不臆造位置）；
 *  - 同一 Place 多人时按环形围绕中心排布（不重叠，§12.5.2 人物落位）。
 */
export function buildMapPeople(map: MapDef, characters: readonly EntityState[]): MapPeopleView {
  const out: MapPeopleView = { markers: [], traveling: [], unknown: [], absent: [], byPlace: {} };
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const s of characters) {
    if (!s || typeof s.entityId !== 'string' || !s.entityId || seen.has(s.entityId)) continue;
    seen.add(s.entityId);
    ids.push(s.entityId);
  }
  const placeById = new Map<string, PlaceDef>();
  for (const p of map.places || []) placeById.set(p.id, p);
  const pending: MapMarker[] = [];
  for (const id of ids) {
    const name = nameOf(characters, id);
    const pair = locPair(characters, id);
    let w: CharWhere;
    if (pair && pair.attr === 'where' && typeof pair.value === 'string' && (pair.value === 'traveling' || pair.value === 'unknown' || pair.value === 'absent')) {
      w = { state: pair.value, placeId: '' };
    } else {
      w = placeOf(pair ? pair.value : undefined);
    }
    const base: MapMarker = { id, name, x: 0, y: 0, placeId: '', state: w.state };
    if (w.state === 'at') {
      const p = placeById.get(w.placeId);
      if (p) {
        base.placeId = p.id;
        base.x = p.x + p.w / 2;
        base.y = p.y + p.h / 2;
        pending.push(base);
        (out.byPlace[p.id] ||= []).push(base);
      } else {
        out.unknown.push(base);
      }
    } else if (w.state === 'traveling') {
      out.traveling.push(base);
    } else if (w.state === 'absent') {
      out.absent.push(base);
    } else {
      out.unknown.push(base);
    }
  }
  // 同一 Place 多人：围绕中心环形排布（半径 0.9 格，不重叠）
  for (const list of Object.values(out.byPlace)) {
    if (list.length <= 1) {
      out.markers.push(...list);
      continue;
    }
    const cx = list[0]!.x;
    const cy = list[0]!.y;
    const r = Math.min(2.2, 0.7 + list.length * 0.28);
    list.forEach((m, i) => {
      const a = (Math.PI * 2 * i) / list.length - Math.PI / 2;
      m.x = cx + Math.cos(a) * r;
      m.y = cy + Math.sin(a) * r;
      out.markers.push(m);
    });
  }
  return out;
}

/* ---------- D12（v1.2 FR-12 未接环 3）：地点文字进续写 prompt【场景】 ---------- */

/** 场景摘要默认上限（D12：≤200 字；不塞坐标、不驱动剧情）。 */
export const SCENE_SUMMARY_MAX = 200;

/**
 * 聚合「当前节点时刻」的地点名与人物所在地点，拼 ≤200 字【场景】摘要。
 *
 * 口径（D12 · v1.1 拍板 P6）：
 *  - 人物所在地点在前（`人物A在渡口`），没有落位的人物只计名不计地；
 *  - 其余地点名去重追加（`地点：…、…`），只写名字，**不写坐标/尺寸**；
 *  - 空图 / 全空 → 空串（保持默认请求逐字节一致）；
 *  - 超限截断到 maxChars（截前留句号，避免半个词）。
 */
export function buildSceneSummary(
  map: MapDef,
  characters: readonly EntityState[],
  opts?: { maxChars?: number },
): string {
  const max = Math.max(0, Math.floor(opts?.maxChars ?? SCENE_SUMMARY_MAX));
  if (!map || !Array.isArray(map.places) || map.places.length === 0) return '';
  const placeById = new Map<string, PlaceDef>();
  for (const p of map.places) placeById.set(p.id, p);
  const people = buildMapPeople(map, characters);
  const parts: string[] = [];
  const saidPlaces = new Set<string>();
  // 人物所在地点在前：`人物A在渡口`（同一地点多人合并一句）
  const byPlace = people.byPlace;
  for (const [pid, list] of Object.entries(byPlace)) {
    const p = placeById.get(pid);
    if (!p || !list.length) continue;
    const names = list.map((m) => m.name).filter(Boolean);
    if (!names.length) continue;
    parts.push(`${names.join('、')}在${p.name}`);
    saidPlaces.add(pid);
  }
  // 其余地点名（去重、按图上顺序）
  const rest = map.places.filter((p) => !saidPlaces.has(p.id) && p.name.trim()).map((p) => p.name.trim());
  if (rest.length) parts.push(`地点：${rest.join('、')}`);
  if (!parts.length) return '';
  let summary = parts.join('；');
  if (summary.length <= max) return summary;
  // 超限：硬截到 max，末尾留到最近的句界（无句界则硬截）
  summary = summary.slice(0, max);
  const cut = Math.max(summary.lastIndexOf('；'), summary.lastIndexOf('，'));
  if (cut >= Math.floor(max * 0.6)) summary = summary.slice(0, cut);
  return summary;
}

/* ---------- 改地名弱感知（v1.2 FR-12 屏 3）：正文提及段扫描 ---------- */

/** 单段提及：段落 id + 命中次数（name 与 aliases 都算）。 */
export interface NameMention {
  paraId: string;
  count: number;
}

/**
 * 扫一段段文里 `names`（地点名 + 别名）的出现次数（改地名三选的依据）。
 * 口径：包含匹配（不做分词）；一段内多个别名各计各的；空名忽略。
 */
export function findNameMentions(paras: readonly { id: string; text: string }[], names: readonly string[]): NameMention[] {
  const needles = Array.from(new Set(names.map((n) => String(n || '').trim()).filter(Boolean)));
  if (!needles.length) return [];
  const out: NameMention[] = [];
  for (const p of Array.isArray(paras) ? paras : []) {
    const text = String((p as { text?: unknown })?.text ?? '');
    if (!text) continue;
    let count = 0;
    for (const n of needles) {
      let from = 0;
      for (;;) {
        const hit = text.indexOf(n, from);
        if (hit < 0) break;
        count += 1;
        from = hit + n.length;
      }
    }
    if (count > 0) out.push({ paraId: String((p as { id?: unknown })?.id ?? ''), count });
  }
  return out;
}
