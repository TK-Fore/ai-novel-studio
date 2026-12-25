/**
 * 浮层栈：全站唯一的「当前开着哪些层 + Esc 关哪一层」真源。
 *
 * 两个 API 对应两类层：
 *   pushHistory(name, close)   —— 有浏览器历史记录的层（弹层/抽屉/sheet）。会 pushState，
 *                                 系统返回键（popstate）也能关；对应 app.js 原来的 pushLayer。
 *   pushGuard(name, close, p)  —— 没有历史记录的「守卫」层（▾ 菜单 / ghost / 选区工具条）。
 *                                 只参与 Esc 排序，不碰 history。
 *
 * Esc 不再手写 if 链：document 的 keydown 只需调 closeTop()，它按 prio 取最高的一层去关。
 * 顺序来自 M4（现网 2706 行那条 if 链的实况），不许调；F9 新增书架侧两个锚定菜单守卫层
 * （cardMenu 105 / picker 104，紧贴 xmore 110 之下、sheet 100 之上 —— 旧 if 链里两处菜单
 * 没有 Esc 分支，迁 Base UI Menu 后纳入栈序）：
 *   xmore 110 > cardMenu 105 > picker 104 > sheet 100 > trash 90 > log 80 > export 70
 *   > settings 60 > cand 50 > side 40 > ghost 30 > sel 20 > dream 10
 * 注意 Esc 不是 LIFO：后开的低优先级层要等前面高优先级的先关。
 *
 * 关掉某层时是否调 history.back()：只有「它是当前最后一个历史层」才调（与旧 closeLayer
 * 的 wasTop 一致）。否则历史里会留一条脏记录，但那是既有行为，不在本步改。
 */

export type LayerName =
  | 'xmore'
  | 'cardMenu'
  | 'picker'
  | 'sheet'
  | 'trash'
  | 'log'
  | 'export'
  | 'settings'
  | 'cand'
  | 'side'
  | 'ghost'
  | 'sel'
  | 'dream';

/** Esc 关层顺序（数字大的先关）。改这里 = 改 M4 契约，必须同步改测试。 */
export const LAYER_PRIORITY = {
  xmore: 110,
  cardMenu: 105,
  picker: 104,
  sheet: 100,
  trash: 90,
  log: 80,
  export: 70,
  settings: 60,
  cand: 50,
  side: 40,
  ghost: 30,
  sel: 20,
  dream: 10,
} as const satisfies Record<LayerName, number>;

/** 栈变化的原因：`esc` = 键盘 Escape；`pop` = 浏览器返回键；`close` = 代码主动关。 */
export type LayerChangeReason = 'push' | 'close' | 'esc' | 'pop';

export interface LayerEntry {
  name: string;
  /** 越大越先被 Esc 关掉。 */
  prio: number;
  /** 单调递增，用于同 prio 时的确定性（后开的先关）与「哪个是最后一个历史层」。 */
  seq: number;
  /** 是否占一条浏览器历史。 */
  history: boolean;
  close: () => void;
}

export interface HistoryLike {
  pushState(state: unknown, title: string, url?: string | null): void;
  back(): void;
}

export interface LayerOpenEvent {
  reason: LayerChangeReason;
  /** 触发这次变化的层名（reset 时为 ''）。 */
  name: string;
  /** 变化之后仍开着的层，按 Esc 顺序（先关 → 后关）。 */
  open: string[];
}

export interface LayerStackOptions {
  /** 默认取 `globalThis.history`；测试可注入假的。传 null 表示「没有历史」。 */
  history?: HistoryLike | null;
  /** 默认 LAYER_PRIORITY；测试可注入小表。 */
  priority?: Record<string, number>;
}

export interface LayerStack {
  /** 有历史记录的层：pushState 一条，对应系统返回键。 */
  pushHistory(name: string, close: () => void): void;
  /** 无历史记录的守卫层（▾ 菜单 / ghost / 选区工具条）。prio 省略时查 LAYER_PRIORITY。 */
  pushGuard(name: string, close: () => void, prio?: number): void;
  /** 代码主动关某层（不调它的 close 回调，只摘栈 + 必要时回退一条历史）。返回是否真的摘到了。 */
  close(name: string): boolean;
  /** Esc 唯一入口：按 prio 关掉最高的一层，返回层名；空栈返回 null。 */
  closeTop(): string | null;
  /** 接 window 的 popstate（系统返回键）。 */
  handlePopState(): void;
  isOpen(name: string): boolean;
  /** 当前所有层，按 Esc 顺序（先关 → 后关）。 */
  names(): string[];
  /** Esc 下一个会关的层。 */
  top(): string | null;
  size(): number;
  onOpenChange(listener: (ev: LayerOpenEvent) => void): () => void;
  reset(): void;
}

function defaultHistory(): HistoryLike | null {
  const h = (globalThis as { history?: HistoryLike }).history;
  return h && typeof h.pushState === 'function' ? h : null;
}

export function createLayerStack(options: LayerStackOptions = {}): LayerStack {
  const history = options.history === undefined ? defaultHistory() : options.history;
  const priority = options.priority ?? (LAYER_PRIORITY as Record<string, number>);

  const entries: LayerEntry[] = [];
  const listeners: Array<(ev: LayerOpenEvent) => void> = [];
  let seq = 0;
  /** 我们自己触发的 history.back() 会产生一次 popstate，用它吃掉。 */
  let skipPop = 0;

  function escOrder(): string[] {
    return entries
      .slice()
      .sort((a, b) => b.prio - a.prio || b.seq - a.seq)
      .map((e) => e.name);
  }

  function emit(reason: LayerChangeReason, name: string): void {
    const ev: LayerOpenEvent = { reason, name, open: escOrder() };
    // 逐个隔离：某个订阅者抛错不许拦住其余订阅者，也不许把 Esc 的关层路径打断
    for (const fn of listeners.slice()) {
      try {
        fn(ev);
      } catch {
        /* 订阅者的锅，不甩给栈 */
      }
    }
  }

  /** 最后一个入栈的历史层在 entries 里的下标（没有则 -1）。 */
  function lastHistoryIndex(): number {
    let idx = -1;
    let bestEsc = -1;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!e || !e.history) continue;
      if (e.seq > bestEsc) {
        bestEsc = e.seq;
        idx = i;
      }
    }
    return idx;
  }

  /** 「它是最后一个历史层」→ 回退一条历史（skipPop 吃掉随之而来的 popstate）。 */
  function popHistoryIfLast(entry: LayerEntry, idx: number): void {
    if (!history || !entry.history) return;
    if (idx !== lastHistoryIndex()) return;
    skipPop += 1;
    try {
      history.back();
    } catch {
      skipPop -= 1;
    }
  }

  function pushEntry(name: string, close: () => void, hasHistory: boolean, prio?: number): void {
    seq += 1;
    const entry: LayerEntry = {
      name,
      prio: prio === undefined ? (priority[name] ?? 0) : prio,
      seq,
      history: hasHistory,
      close,
    };
    entries.push(entry);
    if (hasHistory && history) {
      try {
        history.pushState({ layer: name }, '');
      } catch {
        /* 隐私模式/配额：历史跳不动不该拦住浮层本身（与旧实现一致，静默降级） */
      }
    }
    emit('push', name);
  }

  function pushHistory(name: string, close: () => void): void {
    pushEntry(name, close, true);
  }

  function pushGuard(name: string, close: () => void, prio?: number): void {
    pushEntry(name, close, false, prio);
  }

  /** 取 Esc 下一个要关的下标（prio 最高；同 prio 取后开的）。 */
  function topIndex(): number {
    let idx = -1;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!e) continue;
      const cur = idx < 0 ? undefined : entries[idx];
      if (!cur || e.prio > cur.prio || (e.prio === cur.prio && e.seq > cur.seq)) idx = i;
    }
    return idx;
  }

  function close(name: string): boolean {
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (!e || e.name !== name) continue;
      popHistoryIfLast(e, i);
      entries.splice(i, 1);
      emit('close', name);
      return true;
    }
    return false;
  }

  function closeTop(): string | null {
    const idx = topIndex();
    if (idx < 0) return null;
    const entry = entries[idx];
    if (!entry) return null;
    popHistoryIfLast(entry, idx);
    entries.splice(idx, 1);
    emit('esc', entry.name);
    // 先摘栈再回调：回调里若再调 close(name) 是空操作，不会二次摘/二次回退历史。
    entry.close();
    return entry.name;
  }

  function handlePopState(): void {
    if (skipPop > 0) {
      skipPop -= 1;
      return;
    }
    const idx = lastHistoryIndex();
    if (idx < 0) return;
    const entry = entries[idx];
    if (!entry) return;
    entries.splice(idx, 1);
    emit('pop', entry.name);
    entry.close();
  }

  return {
    pushHistory,
    pushGuard,
    close,
    closeTop,
    handlePopState,
    isOpen: (name) => entries.some((e) => e.name === name),
    names: escOrder,
    top: () => {
      const idx = topIndex();
      if (idx < 0) return null;
      return entries[idx] ? (entries[idx] as LayerEntry).name : null;
    },
    size: () => entries.length,
    onOpenChange: (listener) => {
      listeners.push(listener);
      return () => {
        const i = listeners.indexOf(listener);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    reset: () => {
      entries.length = 0;
      seq = 0;
      skipPop = 0;
    },
  };
}

/** 应用级单例（浏览器里自动带上 window.history）。 */
export const layerStack: LayerStack = createLayerStack();