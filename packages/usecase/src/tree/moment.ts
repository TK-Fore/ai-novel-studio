/**
 * 世界树 · 时刻面板投影（T3 §12.4；零 IO 纯函数）。
 *
 * `buildMomentView(node, allNodes, paras)`：点中节点后右侧（手机底部）「时刻地图」要显示的东西：
 *  - 标题：`N<深度>` + beat + 故事时间（= 节点深度，与 snapshotAt 的 at 同口径）；
 *  - 世界变化：该节点自己的 `snapshot.delta.entityDiffs`（相对父节点的增量，不臆造）；
 *  - 人物 / 物品：`snapshotAt(allNodes, node.id)` 物化出的此刻快照（沿 parentId 链累加、COW 覆盖）；
 *  - 事件：`p_refs` 对应的正文段（主段 = 第一条；正文里已不存在的标 missing，不猜）。
 *
 * 口径：
 *  - 人物 `where` 取 location/locationId 当前值 → 退 `where`，`role` 取 role/identity；
 *  - 物品 note 取 holder/owner/state/count 里第一个非空；
 *  - 节点不存在 → null；快照链断（snapshotAt 返 null）→ 人物/物品为空，变化仍列自己的 delta。
 */

import type { EntityState, NodeProgress, TreeNode } from '@novel/contracts';
import { PROGRESS_MARKS, type ParaLike } from './progress.js';
import { snapshotAt } from './snapshot.js';
import { nodeDepth } from './view.js';

export interface MomentChange {
  entityId: string;
  entityType: string;
  attribute: string;
  /** 值文本 */
  text: string;
  /** 一行摘要：`实体 · 属性 → 值` */
  summary: string;
}

export interface MomentPerson {
  id: string;
  name: string;
  where: string;
  role: string;
}

export interface MomentItem {
  id: string;
  name: string;
  note: string;
}

export interface MomentPara {
  id: string;
  /** 段序号（0 = 主段） */
  index: number;
  excerpt: string;
  missing: boolean;
  main: boolean;
}

export interface MomentView {
  nodeId: string;
  branchId: string;
  /** N<深度> */
  label: string;
  beat: string;
  progress: NodeProgress;
  glyph: string;
  storyTime: number;
  changes: MomentChange[];
  people: MomentPerson[];
  items: MomentItem[];
  paras: MomentPara[];
}

/** 节点卡摘要（§12.3：快照摘要 + hover 1–2 条 stateDelta）。 */
export interface NodeCardDigest {
  /** 该刻快照里的人数 / 物品数 / 地点数（snapshotAt 物化，链断为 0）。 */
  people: number;
  items: number;
  places: number;
  /** 该节点自己的增量前 2 条（hover 浮层用）：summary = `实体 · 属性 → 值`。 */
  deltas: string[];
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

/** 某实体某个属性的当前文本（open 优先、from 最大；兼容旧形状）。 */
function attrText(list: readonly EntityState[], entityId: string, attributes: readonly string[]): string {
  for (const attribute of attributes) {
    let best: EntityState | null = null;
    for (const s of list) {
      if (!s || s.entityId !== entityId || s.attribute !== attribute) continue;
      const open = !s.valid || s.valid.to === null;
      const bestOpen = best ? !best.valid || best.valid.to === null : false;
      const from = s.valid ? s.valid.from : 0;
      const bestFrom = best && best.valid ? best.valid.from : -1;
      if (!best || (open && !bestOpen) || (open === bestOpen && from >= bestFrom)) best = s;
    }
    if (best) {
      const text = valueToText(best.value);
      if (text.trim()) return text;
    }
  }
  return '';
}

function entityIds(list: readonly EntityState[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of list) {
    if (!s || typeof s.entityId !== 'string' || !s.entityId || seen.has(s.entityId)) continue;
    seen.add(s.entityId);
    out.push(s.entityId);
  }
  return out;
}

function cleanRefs(node: TreeNode): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of Array.isArray(node.p_refs) ? node.p_refs : []) {
    if (typeof r !== 'string' || !r || seen.has(r)) continue;
    seen.add(r);
    out.push(r);
  }
  return out;
}

export function buildMomentView(node: TreeNode, allNodes: readonly TreeNode[], paras: readonly ParaLike[]): MomentView | null {
  if (!node || typeof node.id !== 'string' || !node.id) return null;
  const depth = nodeDepth(allNodes, node.id);
  const prog = (node.progress || 'planned') as NodeProgress;
  const mark = PROGRESS_MARKS[prog] ?? PROGRESS_MARKS.planned;

  const diffs = node.snapshot && node.snapshot.delta && Array.isArray(node.snapshot.delta.entityDiffs) ? node.snapshot.delta.entityDiffs : [];
  const changes: MomentChange[] = [];
  for (const d of diffs) {
    if (!d || typeof d.entityId !== 'string' || !d.entityId || typeof d.attribute !== 'string') continue;
    const text = valueToText(d.value);
    changes.push({
      entityId: d.entityId,
      entityType: String(d.entityType ?? ''),
      attribute: d.attribute,
      text,
      summary: `${d.entityId} · ${d.attribute} → ${text || '—'}`,
    });
  }

  const snap = snapshotAt(allNodes, node.id);
  const people: MomentPerson[] = [];
  const items: MomentItem[] = [];
  if (snap) {
    for (const id of entityIds(snap.characters)) {
      people.push({
        id,
        name: attrText(snap.characters, id, ['name']) || id,
        where: attrText(snap.characters, id, ['location', 'locationId', 'where']),
        role: attrText(snap.characters, id, ['role', 'identity']),
      });
    }
    for (const id of entityIds(snap.items)) {
      items.push({
        id,
        name: attrText(snap.items, id, ['name']) || id,
        note: attrText(snap.items, id, ['holder', 'owner', 'state', 'count']),
      });
    }
  }

  const paraMap = new Map<string, ParaLike>();
  for (const p of paras) if (p && typeof p.id === 'string' && !paraMap.has(p.id)) paraMap.set(p.id, p);
  const refs = cleanRefs(node);
  const paraViews: MomentPara[] = refs.map((id, index) => {
    const p = paraMap.get(id);
    if (!p) return { id, index, excerpt: '（这段还没写或在别的章）', missing: true, main: index === 0 };
    const text = String(p.text ?? '').trim();
    return {
      id,
      index,
      excerpt: text.length > 40 ? text.slice(0, 39) + '…' : text || '（空白段）',
      missing: text.length === 0,
      main: index === 0,
    };
  });

  return {
    nodeId: node.id,
    branchId: node.branchId,
    label: `N${depth}`,
    beat: String(node.beat ?? ''),
    progress: prog,
    glyph: mark.glyph,
    storyTime: depth,
    changes,
    people,
    items,
    paras: paraViews,
  };
}

/**
 * 节点卡摘要（§12.3 / S2）：人数 / 物品 / 地点 + 自身 stateDelta 前 2 条。
 * 不臆造：快照链断 → 计数 0、deltas 仍列自己的 delta。
 */
export function buildNodeCardDigest(node: TreeNode, allNodes: readonly TreeNode[]): NodeCardDigest {
  const snap = node ? snapshotAt(allNodes, node.id) : null;
  const diffs = node && node.snapshot && node.snapshot.delta && Array.isArray(node.snapshot.delta.entityDiffs) ? node.snapshot.delta.entityDiffs : [];
  const deltas: string[] = [];
  for (const d of diffs) {
    if (!d || typeof d.entityId !== 'string' || !d.entityId || typeof d.attribute !== 'string') continue;
    const text = valueToText(d.value);
    deltas.push(`${d.entityId} · ${d.attribute} → ${text || '—'}`);
    if (deltas.length >= 2) break;
  }
  return {
    people: snap ? entityIds(snap.characters).length : 0,
    items: snap ? entityIds(snap.items).length : 0,
    places: snap ? entityIds(snap.locations).length : 0,
    deltas,
  };
}
