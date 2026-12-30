/**
 * 世界树 · 坐标布局（T3；纯函数，dagre LR 左→右）。
 *
 * 「坐标计算」与「渲染」彻底分开（补篇 §6.3）：本文件只把 `TreeView` 算成每个节点的
 * `{x, y, w, h}`（左上角坐标，dagre 给的是中心点）；UI 层（xyflow）只负责画。
 *
 * 口径：
 *  - 一行 = 一条分枝（`TreeRow`）；同一分枝内节点沿 x 从左到右、y 固定（该行中心线）；
 *  - 每条枝单独跑一次 dagre（`rankdir:'LR'`），这样分叉后的两条枝不会互相挤乱；
 *  - 节点尺寸固定 `TREE_NODE_W × TREE_NODE_H`（与岛里的卡片 CSS 一致），显式给 width/height
 *    （spike 坑 3：不给宽高边不画）；
 *  - 行间距 `TREE_ROW_GAP`；有分岔节点时两条枝共享同一「分岔节点」的绝对 x 起点视觉对齐交给 UI 画；
 *    这里只保证同深度（N 编号相同）的节点 x 尽量对齐：按 dagre 的 rank 输出即可。
 */

import dagre from '@dagrejs/dagre';
import type { TreeView, TreeRow } from './view.js';

export const TREE_NODE_W = 168;
export const TREE_NODE_H = 58;
export const TREE_ROW_GAP = 26;
export const TREE_COL_GAP = 34;
export const TREE_PAD_X = 16;
export const TREE_PAD_Y = 16;

export interface PlacedNode {
  id: string;
  branchId: string;
  /** 左上角 x/y（px） */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 节点编号 N<深度> */
  label: string;
  /** 所在行号（rows 下标） */
  row: number;
  /** 同一行内的 x 序（0 起） */
  col: number;
  /** 父节点 id（空串 = 根/断链） */
  parentId: string;
}

export interface TreeLayout {
  nodes: PlacedNode[];
  /** 画布内容尺寸（含 padding） */
  width: number;
  height: number;
  /** 每条行中心线的 y（画分枝名/连线用） */
  rowCenters: Array<{ branchId: string; y: number; x0: number; x1: number }>;
}

function layoutRow(row: TreeRow, rowIndex: number, topY: number): PlacedNode[] {
  const ids = new Set(row.nodes.map((n) => n.id));
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: TREE_ROW_GAP, ranksep: TREE_COL_GAP, marginx: TREE_PAD_X, marginy: TREE_PAD_Y });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of row.nodes) g.setNode(n.id, { width: TREE_NODE_W, height: TREE_NODE_H });
  const hasEdge = new Set<string>();
  for (const n of row.nodes) {
    if (n.parentId && ids.has(n.parentId)) {
      g.setEdge(n.parentId, n.id);
      hasEdge.add(n.id);
    }
  }
  dagre.layout(g);
  const ordered = row.nodes
    .map((n) => ({ n, p: g.node(n.id) as { x: number; y: number } | undefined }))
    .filter((x) => x.p);
  if (ordered.length === 0) return [];
  const minX = Math.min(...ordered.map((x) => x.p!.x));
  // 列号：按「相对最小 x 的圆整值」排序后编号（节点多时不会因 1px 抖动重复编号）
  const uniqX = Array.from(new Set(ordered.map((x) => Math.round(x.p!.x - minX)))).sort((a, b) => a - b);
  return ordered.map(({ n, p }) => {
    const px = p!.x - TREE_NODE_W / 2;
    const py = topY + TREE_PAD_Y + (p!.y - TREE_NODE_H / 2);
    const col = uniqX.indexOf(Math.round(p!.x - minX));
    return {
      id: n.id,
      branchId: row.branchId,
      x: Math.round(px),
      y: Math.round(py),
      w: TREE_NODE_W,
      h: TREE_NODE_H,
      label: n.label,
      row: rowIndex,
      col: col < 0 ? 0 : col,
      parentId: n.parentId && hasEdge.has(n.id) ? n.parentId : '',
    };
  });
}

/**
 * `TreeView` → 坐标布局。空树 → `{ nodes: [], width: 0, height: 0, rowCenters: [] }`。
 */
export function layoutTree(view: TreeView): TreeLayout {
  if (!view || view.rows.length === 0) return { nodes: [], width: 0, height: 0, rowCenters: [] };
  const nodes: PlacedNode[] = [];
  const rowCenters: TreeLayout['rowCenters'] = [];
  let topY = TREE_PAD_Y;
  let maxRight = 0;
  view.rows.forEach((row, i) => {
    const placed = layoutRow(row, i, topY);
    nodes.push(...placed);
    const right = placed.reduce((m, p) => Math.max(m, p.x + p.w), 0);
    const left = placed.reduce((m, p) => Math.min(m, p.x), TREE_PAD_X);
    maxRight = Math.max(maxRight, right);
    const rowTop = placed.length > 0 ? Math.min(...placed.map((p) => p.y)) : topY + TREE_PAD_Y;
    const rowBottom = placed.length > 0 ? Math.max(...placed.map((p) => p.y + p.h)) : rowTop + TREE_NODE_H;
    const centerY = Math.round((rowTop + rowBottom) / 2);
    rowCenters.push({ branchId: row.branchId, y: centerY, x0: left, x1: right });
    const rowH = rowBottom - topY;
    topY += Math.max(rowH, TREE_NODE_H) + TREE_ROW_GAP;
  });
  return {
    nodes,
    width: Math.round(Math.max(maxRight + TREE_PAD_X, TREE_PAD_X * 2 + TREE_NODE_W)),
    height: Math.round(topY + TREE_PAD_Y),
    rowCenters,
  };
}

/** 世界树连线（父 → 子 + 分岔枝头 ↔ 分岔点）；`fork=true` 为跨行分岔连线（虚线）。 */
export interface TreeEdge {
  id: string;
  source: string;
  target: string;
  fork: boolean;
}

/**
 * 从 `TreeView + TreeLayout` 推连线：枝内按 `parentId` 连；分岔枝的枝头（本行根）从母枝
 * `forkedAtNodeId` 连一条 `fork` 边。两端节点必须都在布局里，否则跳过（不画悬空线）。
 */
export function buildTreeEdges(view: TreeView, layout: TreeLayout): TreeEdge[] {
  const placed = new Set(layout.nodes.map((p) => p.id));
  const edges: TreeEdge[] = [];
  const seen = new Set<string>();
  for (const p of layout.nodes) {
    if (!p.parentId || !placed.has(p.parentId)) continue;
    const id = `e:${p.parentId}>${p.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    edges.push({ id, source: p.parentId, target: p.id, fork: false });
  }
  for (const row of view.rows) {
    if (!row.isFork || !row.forkedAtNodeId) continue;
    const head = layout.nodes.find((p) => p.branchId === row.branchId);
    if (!head || head.parentId || head.id === row.forkedAtNodeId) continue;
    if (!placed.has(row.forkedAtNodeId)) continue;
    const id = `f:${row.forkedAtNodeId}>${head.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    edges.push({ id, source: row.forkedAtNodeId, target: head.id, fork: true });
  }
  return edges;
}
