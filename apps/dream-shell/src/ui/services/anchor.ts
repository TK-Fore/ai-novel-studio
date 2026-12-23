/**
 * fixed 浮标定位（pill / bar / ▾ 菜单）。
 *
 * 原来 app.js 里有两套各算一遍的边界逻辑：
 *   placeAfter(rect, box, gap)      —— 贴段落末尾右侧
 *   placeXMore()                    —— 贴在 pill 下方/上方，还要再读一次 editorPane
 * 两处都把「翻到上方 / 夹回容器」写了一遍，改一处漏一处。
 *
 * 这里只保留**坐标计算**（纯函数，零 DOM），DOM 读写留在调用方：
 *   placeAfter — 贴锚点：右侧；右边放不下就折到下方并夹回容器。
 *   placeMenu  — 贴已定位的浮标（pill）：正下方 6px；下方越界翻到上方。
 * 单位 px；rect / pane 都是 getBoundingClientRect() 的形状。
 */

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width?: number;
  height?: number;
}

export interface BoxSize {
  w: number;
  h: number;
}

export interface Point {
  left: number;
  top: number;
}

/** 现网 placeAfter 的四个夹边常量（10 / 4 / 4 / 4）原样保留，别偷偷改。 */
export const ANCHOR_EDGE = { side: 10, vertical: 4, menu: 8, menuGap: 6 } as const;

/**
 * 贴锚点：默认放锚点右侧垂直居中；右边放不下 → 折到锚点下方并夹回容器。
 * 与旧 `placeAfter(rect, box, gap)` 等价（gap 默认 8，是 pill 的间距）。
 */
export function placeAfter(rect: RectLike, box: BoxSize, pane: RectLike, gap = 8): Point {
  const w = box.w || 90;
  const h = box.h || 26;
  let left = rect.right + gap;
  let below = false;
  if (left + w > pane.right - ANCHOR_EDGE.side) {
    left = Math.max(pane.left + ANCHOR_EDGE.side, pane.right - w - ANCHOR_EDGE.side);
    below = true;
  }
  // 写法与旧 placeAfter 逐字等价：`rect.top + (rect.height - h) / 2`
  let top = below ? rect.bottom + ANCHOR_EDGE.vertical : rect.top + ((rect.height ?? 0) - h) / 2;
  if (top < pane.top + ANCHOR_EDGE.vertical) top = pane.top + ANCHOR_EDGE.vertical;
  if (top + h > pane.bottom - ANCHOR_EDGE.vertical) {
    top = Math.max(pane.top + ANCHOR_EDGE.vertical, pane.bottom - h - ANCHOR_EDGE.vertical);
  }
  return { left: Math.round(left), top: Math.round(top) };
}

/**
 * 贴浮标（▾ 菜单）：默认在 pill 正下方 6px；下方越界翻到 pill 上方；
 * 水平方向夹回容器（左 8 / 右 8），垂直不越出容器顶 8 与底部（容器底与视口底取小）。
 */
export function placeMenu(
  pillRect: RectLike,
  box: BoxSize,
  pane: RectLike,
  viewport: { innerWidth: number; innerHeight: number },
): Point {
  const w = box.w || 220;
  const h = box.h || 150;
  const bottomLimit = Math.min(pane.bottom, viewport.innerHeight) - ANCHOR_EDGE.menu;
  let left = Math.min(pillRect.left, viewport.innerWidth - w - ANCHOR_EDGE.menu);
  if (left < pane.left + ANCHOR_EDGE.menu) left = pane.left + ANCHOR_EDGE.menu;
  if (left > pane.right - w - ANCHOR_EDGE.menu) {
    left = Math.max(pane.left + ANCHOR_EDGE.menu, pane.right - w - ANCHOR_EDGE.menu);
  }
  let top = pillRect.bottom + ANCHOR_EDGE.menuGap;
  if (top + h > bottomLimit) top = pillRect.top - h - ANCHOR_EDGE.menuGap;
  if (top < pane.top + ANCHOR_EDGE.menu) top = pane.top + ANCHOR_EDGE.menu;
  return { left: Math.round(left), top: Math.round(top) };
}

/** 锚点是否还在可视区里（上下各留 4px 余量，和旧判据一致）。 */
export function isInPane(rect: RectLike, pane: RectLike): boolean {
  if (rect.bottom < pane.top + ANCHOR_EDGE.vertical) return false;
  if (rect.top > pane.bottom - ANCHOR_EDGE.vertical) return false;
  return true;
}

/**
 * rAF 合并的浮动重算调度器：同一帧里多次 schedule 只跑一次。
 * app.js 原来用 `floatRaf` 手写这一段，抽出来免得每处再抄一遍。
 */
export interface RafScheduler {
  schedule(): void;
  cancel(): void;
  pending(): boolean;
}

export function createRafScheduler(run: () => void): RafScheduler {
  let id = 0;
  const raf =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (fn: (t: number) => void) => setTimeout(() => fn(Date.now()), 16);
  const caf = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout;
  return {
    schedule: () => {
      if (id) return;
      id = raf(() => {
        id = 0;
        run();
      }) as unknown as number;
    },
    cancel: () => {
      if (!id) return;
      caf(id as unknown as number);
      id = 0;
    },
    pending: () => id !== 0,
  };
}

/** 把算好的点写到元素上（唯一一处碰 style 的地方）。 */
export interface StyledBox {
  style: { left: string; top: string };
}

export function applyPoint(el: StyledBox | null | undefined, p: Point): void {
  if (!el) return;
  el.style.left = `${Math.round(p.left)}px`;
  el.style.top = `${Math.round(p.top)}px`;
}