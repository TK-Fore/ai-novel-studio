/**
 * 设定总览 · 人物关系网布局（§14.6 #8：自写固定/分层布局，不引图库；坐标与渲染分离）。
 *
 * 零 DOM / 零 IO 纯函数：`PersonSummary[] + RelationView[] + focusId` → 节点中心坐标 + 边端点 + 文字标签坐标。
 * 画布固定 520×470（与视觉稿 S10 中栏一致）：中心 (260,235)，内环 R1、外环 R2；节点 86×40 以中心定位。
 *
 * 布局口径：
 *  - 未选中（focusId 空）：所有人物均匀摆在内环（顺序 = 传入 people 顺序，稳定可复现）；
 *  - 选中某人：TA 在圆心（ring 0）；与 TA 直接相连（任一边两端命中）的人在 ring 1；
 *    其余人在 ring 2（UI 降淡，不隐藏 —— 左栏/「未连上」仍能点）；**边只保留与 TA 直接相关的**（只看 1 跳）；
 *  - 关系里引用了不在 people 里的端点 → 跳过该边（不编造节点）；
 *  - 边标签坐标 = 两端点中点（UI 用 paint-order 描边保证可读）。
 */

import type { RelationView } from './relations.js';
import type { PersonSummary } from './overview.js';

export const GRAPH_WIDTH = 520;
export const GRAPH_HEIGHT = 470;
export const GRAPH_CX = GRAPH_WIDTH / 2;
export const GRAPH_CY = GRAPH_HEIGHT / 2;
const RING1 = 140;
const RING2 = 200;

export interface GraphNode {
  id: string;
  name: string;
  /** 节点中心坐标（UI 以 translate(-50%,-50%) 定位）。 */
  x: number;
  y: number;
  /** 0 = 选中中心；1 = 内环；2 = 外环（非 1 跳，降淡）。 */
  ring: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  type: RelationView['type'];
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** 边标签（文字）锚点 = 两端中点。 */
  lx: number;
  ly: number;
}

export interface RelationGraph {
  width: number;
  height: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** 把一组 id 均匀摆到圆环上（角度从正上方开始，顺时针）。 */
function placeOnRing(nodes: GraphNode[], ids: string[], nameOf: Map<string, string>, ring: number, radius: number): void {
  const n = ids.length;
  if (n === 0) return;
  for (let i = 0; i < n; i++) {
    const id = ids[i] as string;
    const ang = -Math.PI / 2 + (Math.PI * 2 * i) / n;
    nodes.push({
      id,
      name: nameOf.get(id) ?? id,
      x: Math.round((GRAPH_CX + Math.cos(ang) * radius) * 100) / 100,
      y: Math.round((GRAPH_CY + Math.sin(ang) * radius) * 100) / 100,
      ring,
    });
  }
}

/**
 * 关系网布局。输出顺序：focus（若有）→ ring1 → ring2（未选时全部 ring1）。
 * 纯函数：同输入多次调用结果逐值相等。
 */
export function layoutRelations(
  people: readonly PersonSummary[],
  relations: readonly RelationView[],
  focusId = '',
): RelationGraph {
  const nameOf = new Map<string, string>();
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const p of people) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    ids.push(p.id);
    nameOf.set(p.id, p.name);
  }

  const hasFocus = !!focusId && seen.has(focusId);
  const direct = new Set<string>();
  if (hasFocus) {
    for (const r of relations) {
      if (r.from === focusId) direct.add(r.to);
      if (r.to === focusId) direct.add(r.from);
    }
  }

  const nodes: GraphNode[] = [];
  if (hasFocus) {
    nodes.push({ id: focusId, name: nameOf.get(focusId) ?? focusId, x: GRAPH_CX, y: GRAPH_CY, ring: 0 });
    const inner = ids.filter((id) => id !== focusId && direct.has(id));
    const outer = ids.filter((id) => id !== focusId && !direct.has(id));
    placeOnRing(nodes, inner, nameOf, 1, RING1);
    placeOnRing(nodes, outer, nameOf, 2, RING2);
  } else {
    placeOnRing(nodes, ids, nameOf, 1, RING1);
  }

  const pos = new Map<string, GraphNode>();
  for (const n of nodes) pos.set(n.id, n);

  const edges: GraphEdge[] = [];
  for (const r of relations) {
    if (hasFocus && r.from !== focusId && r.to !== focusId) continue;
    const a = pos.get(r.from);
    const b = pos.get(r.to);
    if (!a || !b) continue; // 悬空端点跳过
    edges.push({
      from: r.from,
      to: r.to,
      type: r.type,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      lx: Math.round(((a.x + b.x) / 2) * 100) / 100,
      ly: Math.round(((a.y + b.y) / 2) * 100) / 100,
    });
  }

  return { width: GRAPH_WIDTH, height: GRAPH_HEIGHT, nodes, edges };
}
