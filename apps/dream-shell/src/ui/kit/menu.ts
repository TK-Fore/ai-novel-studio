/**
 * kit/Menu：锚定菜单（`.x-more` / `#cardMenu` / `#pickerMenu` 共用一套行为）。
 *
 * 现网的 ▾ 菜单（app.js:912 openXMore）手写了这些行为，逐条封进来：
 *   - 打开：`hidden=false`、触发器 `aria-expanded='true'`、聚焦第一个可用项；
 *   - ↑↓ 循环（到两端绕回）；Tab 交还浏览器（不开圈定，菜单不是模态）；
 *   - Esc → 关闭并把焦点还给触发器（**这是 M3 的要求**）；
 *   - 点外部（pointerdown 捕获阶段）→ 关闭；
 *   - 关闭时不抢焦点，除非调用方要 `refocus`。
 *
 * 这是"表示层之外"的行为层：**不负责定位**（定位交 services/anchor.placeMenu），
 * 也不负责"点某项之后做什么"（由调用方在 click 里按 data-* 分发）。
 *
 * 与 Base UI Menu 的关系：E2 先落自有行为，E6 换 `@base-ui/react` Menu 时
 * 只要它的行为与这里一致就换（`itemSelector` 之类保持不动）。
 */

export interface MenuItemLike {
  disabled?: boolean;
  focus?: () => void;
}

export interface MenuOptions {
  /** 菜单容器（`#xMore`）。 */
  root: HTMLElement;
  /** 触发器（`.gp-more`）：只用来设 aria-expanded 与还焦点。 */
  trigger?: HTMLElement | null;
  /** 菜单项选择器（`.x-more-item`）。 */
  itemSelector?: string;
  /** 打开后定位（调 services/anchor）。 */
  onOpen?: () => void;
  /** 关闭前定位/清理（比如把 pill 上的占位清掉）。 */
  onClose?: (reason: MenuCloseReason) => void;
  /** 关闭时是否把焦点还给触发器（Esc 关闭 = true）。 */
  refocusOnEsc?: boolean;
}

export type MenuCloseReason = 'esc' | 'outside' | 'pick' | 'program' | 'scroll';

export interface MenuController {
  isOpen(): boolean;
  open(): void;
  close(reason?: MenuCloseReason, refocus?: boolean): void;
  /** 处理一次 keydown，返回是否已消费（调用方据此 preventDefault）。 */
  handleKey(e: { key: string; preventDefault?: () => void }): boolean;
  /** 处理菜单内的一次 click：命中某项 → 返回该项的 `data-*` 值条（key = 属性名）。 */
  items(): HTMLElement[];
  activeIndex(): number;
}

export function itemsOf(root: HTMLElement, itemSelector: string): HTMLElement[] {
  const all = Array.prototype.slice.call(root.querySelectorAll(itemSelector)) as HTMLElement[];
  return all.filter((el) => !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true');
}

/** ↑↓ 循环取下标（当前不在列表里时 ↓→0、↑→末）。 */
export function stepIndex(current: number, count: number, dir: 1 | -1): number {
  if (count <= 0) return -1;
  return (current + dir + count) % count;
}

export function createMenu(opts: MenuOptions): MenuController {
  const itemSelector = opts.itemSelector ?? '.x-more-item';
  const refocusOnEsc = opts.refocusOnEsc !== false;
  let openFlag = false;
  let idx = -1;

  function items(): HTMLElement[] {
    return itemsOf(opts.root, itemSelector);
  }

  function setExpanded(v: boolean): void {
    if (opts.trigger) opts.trigger.setAttribute('aria-expanded', v ? 'true' : 'false');
  }

  function open(): void {
    if (openFlag) return;
    openFlag = true;
    opts.root.hidden = false;
    setExpanded(true);
    if (opts.onOpen) opts.onOpen();
    const list = items();
    idx = list.length ? 0 : -1;
    if (idx >= 0) {
      const first = list[idx];
      if (first && typeof first.focus === 'function') {
        try {
          first.focus();
        } catch {
          /* 聚焦失败不该影响可见性 */
        }
      }
    }
  }

  function close(reason: MenuCloseReason = 'program', refocus?: boolean): void {
    if (!openFlag) return;
    openFlag = false;
    idx = -1;
    opts.root.hidden = true;
    setExpanded(false);
    if (opts.onClose) opts.onClose(reason);
    const shouldRefocus = refocus === undefined ? reason === 'esc' && refocusOnEsc : refocus;
    if (shouldRefocus && opts.trigger) {
      const t = opts.trigger;
      // 触发器自己也可能刚被隐藏（pill 收起）：只有可见时还焦点才有意义
      const visible = t.hidden !== true && (t.offsetParent !== null || t.getClientRects().length > 0);
      if (visible) {
        try {
          t.focus();
        } catch {
          /* 忽略 */
        }
      }
    }
  }

  function handleKey(e: { key: string; preventDefault?: () => void }): boolean {
    if (!openFlag) return false;
    if (e.key === 'Escape') {
      if (e.preventDefault) e.preventDefault();
      // 不写死 refocus：交给 close() 按 reason + refocusOnEsc 决定（默认 Esc 会还焦点）
      close('esc');
      return true;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;
    const list = items();
    if (!list.length) return false;
    if (e.preventDefault) e.preventDefault();
    const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    let cur = active ? list.indexOf(active) : -1;
    // document.activeElement 不在菜单里（聚焦失败 / 无 DOM 环境）时回落到自己记的下标
    if (cur < 0 && idx >= 0 && idx < list.length) cur = idx;
    idx = stepIndex(cur, list.length, e.key === 'ArrowDown' ? 1 : -1);
    const next = idx >= 0 ? list[idx] : null;
    if (next && typeof next.focus === 'function') next.focus();
    return true;
  }

  return {
    isOpen: () => openFlag,
    open,
    close,
    handleKey,
    items,
    activeIndex: () => idx,
  };
}