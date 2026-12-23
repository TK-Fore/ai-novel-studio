/**
 * toast：单条、可带一个动作、自动收起。
 *
 * 现网 #toast 的行为逐点照抄（不能变，用户和测试都用惯了）：
 *  - 同时只 1 条：再调一次直接**替换**内容（不是排队）；
 *  - 带动作按钮 5.2s，普通 2.6s；
 *  - 点动作 → 先关 toast、再调回调（回调抛错不该让 toast 卡住）；
 *  - 不抢焦点（role=status、aria-live=polite，见 index.html）；
 *  - 点了动作之后再超时催收，回调不能触发第二次（回调取出即清空）。
 *
 * 抽成服务是为了 app.js 里那个闭包四处可见的 toast 变轻；也为了后面对话框/面板
 * 不用再自己去摸 #toast 三个节点。
 */

export interface ToastEls {
  root: HTMLElement;
  msg: HTMLElement;
  act: HTMLElement;
}

export const TOAST_MS_ACTION = 5200;
export const TOAST_MS_PLAIN = 2600;

export interface ToastTimers {
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
}

export interface ToastService {
  /** 弹一条。`actLabel` 有值时才显示动作按钮（无动作时给的 cb 不会被调用）。 */
  show(msg: string, actLabel?: string | null, cb?: (() => void) | null): void;
  /** 立刻收起（不触发回调）。 */
  hide(): void;
  /** 当前是否可见。 */
  visible(): boolean;
}

export function createToast(els: ToastEls, timers: ToastTimers = defaultTimers()): ToastService {
  let timer: unknown = null;
  let pendingCb: (() => void) | null = null;

  function clearTimer(): void {
    if (timer !== null) {
      timers.clearTimer(timer);
      timer = null;
    }
  }

  function hide(): void {
    els.root.hidden = true;
    clearTimer();
    pendingCb = null;
  }

  function show(msg: string, actLabel?: string | null, cb?: (() => void) | null): void {
    els.msg.textContent = msg;
    pendingCb = actLabel && cb ? cb : null;
    if (actLabel) {
      els.act.hidden = false;
      els.act.textContent = actLabel;
    } else {
      els.act.hidden = true;
    }
    els.root.hidden = false;
    clearTimer();
    timer = timers.setTimer(() => {
      timer = null;
      els.root.hidden = true;
      pendingCb = null;
    }, actLabel ? TOAST_MS_ACTION : TOAST_MS_PLAIN);
  }

  function onActClick(): void {
    const fn = pendingCb;
    hide();
    if (fn) {
      try {
        fn();
      } catch {
        /* 回调失败不该把 toast 卡在可见态（此处已 hide） */
      }
    }
  }

  els.act.addEventListener('click', onActClick);

  return {
    show,
    hide,
    visible: () => els.root.hidden === false,
  };
}

function defaultTimers(): ToastTimers {
  return {
    setTimer: (fn, ms) => setTimeout(fn, ms) as unknown as number,
    clearTimer: (id) => clearTimeout(id as unknown as number),
  };
}

/** 把 #toast 三件套接成服务（app.js 启动时调一次）。 */
export function mountToast(doc: Document = document): ToastService {
  const root = doc.querySelector('#toast') as HTMLElement | null;
  const msg = doc.querySelector('#toastMsg') as HTMLElement | null;
  const act = doc.querySelector('#toastAct') as HTMLElement | null;
  if (!root || !msg || !act) {
    // DOM 缺失时退化成 no-op：宁可没有 toast，也不要每处调用都抛
    return { show: () => {}, hide: () => {}, visible: () => false };
  }
  return createToast({ root, msg, act });
}