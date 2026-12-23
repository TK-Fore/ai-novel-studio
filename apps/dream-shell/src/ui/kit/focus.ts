/**
 * 焦点管理：圈定（Tab 不跑出对话框）+ 记住/归还（关掉弹层回到触发它的按钮）。
 *
 * 现网手写弹层（#confirmDlg / #exportModal / #settingsModal / …）**没有**焦点圈定，
 * 关掉后也不归还焦点——Tab 能一路跑进正文。这是既有缺陷，kit/Dialog 上要修，
 * 但修复不能改掉「打开时把焦点放哪」的现网行为（confirmDlg 用 setTimeout 30 聚焦确定键）。
 *
 * 这里只给纯逻辑，不绑死任何具体组件：
 *   focusables(container) —— 取出可 Tab 到的元素（按 DOM 顺序）
 *   trapTab(container, e) —— 在 keydown 里调：Tab 到边界时绕回，返回是否已接管
 *   createFocusKeeper()   —— 打开时记下当前焦点，关闭时还回去（`preventScroll` 防跳动）
 */

const TABBABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** `hidden` 的元素在 DOM 里仍可能被 querySelectorAll 命中；这里逐级排除。 */
export function isVisibleish(node: HTMLElement): boolean {
  let cur: HTMLElement | null = node;
  while (cur) {
    if (cur.hidden === true) return false;
    const st = cur.getAttribute && cur.getAttribute('aria-hidden');
    if (st === 'true') return false;
    cur = cur.parentElement;
  }
  return true;
}

export function focusables(container: HTMLElement | null | undefined): HTMLElement[] {
  if (!container) return [];
  const list = Array.prototype.slice.call(container.querySelectorAll(TABBABLE_SELECTOR)) as HTMLElement[];
  return list.filter(isVisibleish);
}

/** Tab 方向（Shift 反向）。判断在当前可聚焦序列里应落到哪个元素。 */
export function nextFocusIndex(count: number, current: number, shift: boolean): number {
  if (count <= 0) return -1;
  if (current < 0) return shift ? count - 1 : 0;
  const delta = shift ? -1 : 1;
  return (current + delta + count) % count;
}

/**
 * 处理一次 Tab：若焦点在容器末尾（Shift 时在开头）就绕回另一端。
 * 返回值：`true` = 已接管（调用方应 preventDefault）；`false` = 让浏览器自己走。
 */
export function trapTab(container: HTMLElement | null | undefined, e: { key: string; shiftKey?: boolean; target?: EventTarget | null }): boolean {
  if (!container || e.key !== 'Tab') return false;
  const items = focusables(container);
  if (!items.length) return false;
  const active = (e.target as HTMLElement | null) ?? (typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);
  const cur = active ? items.indexOf(active) : -1;
  const atStart = cur <= 0;
  const atEnd = cur === items.length - 1 || cur < 0;
  const shift = e.shiftKey === true;
  if (shift && atStart) {
    items[items.length - 1]?.focus();
    return true;
  }
  if (!shift && atEnd) {
    items[0]?.focus();
    return true;
  }
  return false;
}

/** 装配一个 Dialog 的焦点圈定；返回解绑函数。 */
export function trapFocus(container: HTMLElement | null | undefined): () => void {
  if (!container) return () => {};
  const onKey = (e: Event) => {
    const ke = e as KeyboardEvent;
    if (trapTab(container, ke)) e.preventDefault();
  };
  container.addEventListener('keydown', onKey);
  return () => container.removeEventListener('keydown', onKey);
}

export interface FocusKeeper {
  /** 记下当前焦点（打开前调）。 */
  save(): void;
  /** 还回记下的焦点（关闭后调）。被记的元素已不在文档里则什么都不做。 */
  restore(): void;
  /** 把焦点移到容器里的第一个可聚焦元素（或容器自身，tabindex=-1）。 */
  focusFirst(container: HTMLElement | null | undefined): void;
  /** 记下的元素（没有则 null）。 */
  saved(): HTMLElement | null;
}

export function createFocusKeeper(): FocusKeeper {
  let prev: HTMLElement | null = null;
  const activeEl = (): HTMLElement | null => {
    if (typeof document === 'undefined') return null;
    return (document.activeElement as HTMLElement | null) ?? null;
  };
  return {
    save: () => {
      prev = activeEl();
    },
    restore: () => {
      const p = prev;
      prev = null;
      if (p && p.isConnected && typeof p.focus === 'function') {
        try {
          p.focus({ preventScroll: true });
        } catch {
          try {
            p.focus();
          } catch {
            /* 焦点还不上不该抛：关弹层本身是主路径 */
          }
        }
      }
    },
    focusFirst: (container) => {
      if (!container) return;
      const items = focusables(container);
      if (items.length) {
        try {
          items[0]?.focus();
        } catch {
          /* 忽略：聚焦失败不影响打开 */
        }
        return;
      }
      try {
        if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
        container.focus();
      } catch {
        /* 同上 */
      }
    },
    saved: () => prev,
  };
}