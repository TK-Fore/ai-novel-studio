/**
 * E2 单测的最小假件（Node 环境没有 DOM / 没有 localStorage）。
 *
 * 只造被测代码真正会碰的字段，避免为了几条断言引 jsdom。
 * **文件名不带 `.test`** → vitest 不会收集它（include 是 `**\/*.test.ts`），
 * 基线门禁（scripts/check-test-baseline.mjs）也只数 `*.test.ts`，两边都对得上。
 */
import type { HistoryLike } from '../ui/services/layer-stack.js';

export interface FakeClassList {
  contains(c: string): boolean;
  add(c: string): void;
  remove(c: string): void;
  toggle(c: string, on?: boolean): boolean;
}

export interface FakeStyle {
  left: string;
  top: string;
  setProperty(name: string, value: string): void;
  [k: string]: unknown;
}

export interface FakeEl {
  tagName: string;
  hidden: boolean;
  textContent: string;
  className: string;
  id: string;
  disabled: boolean;
  dataset: Record<string, string>;
  style: FakeStyle;
  attrs: Record<string, string>;
  children: FakeEl[];
  parentElement: FakeEl | null;
  isConnected: boolean;
  focusCount: number;
  /** 假 `offsetParent`：恒为 null（fixed 定位元素在真浏览器里也是 null）。 */
  offsetParent: null;
  /** 假「有没有盒子」：getClientRects() 据此返回 [] 或 [{}]。 */
  visible: boolean;
  /** querySelectorAll 一律返回它（测试直接塞要给的那几项）。 */
  items: FakeEl[];
  listeners: Map<string, Array<(e: unknown) => void>>;
  classList: FakeClassList;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  hasAttribute(k: string): boolean;
  removeAttribute(k: string): void;
  addEventListener(t: string, fn: (e: unknown) => void): void;
  removeEventListener(t: string, fn: (e: unknown) => void): void;
  /** 触发已登记的监听（测试用）。 */
  emit(t: string, ev?: unknown): void;
  focus(opts?: unknown): void;
  getClientRects(): unknown[];
  appendChild(c: FakeEl): void;
  querySelectorAll(_sel: string): FakeEl[];
  querySelector(_sel: string): FakeEl | null;
}

function makeClassList(get: () => string, set: (s: string) => void): FakeClassList {
  const parts = (): string[] => get().split(/\s+/).filter(Boolean);
  return {
    contains: (c) => parts().includes(c),
    add: (c) => {
      const cur = parts();
      if (!cur.includes(c)) cur.push(c);
      set(cur.join(' '));
    },
    remove: (c) => set(parts().filter((x) => x !== c).join(' ')),
    toggle: (c, on) => {
      const has = parts().includes(c);
      const want = on === undefined ? !has : on;
      if (want) {
        if (!has) set([...parts(), c].join(' '));
      } else {
        set(parts().filter((x) => x !== c).join(' '));
      }
      return want;
    },
  };
}

export function fakeEl(tag = 'div'): FakeEl {
  const attrs: Record<string, string> = {};
  const style: FakeStyle = {
    left: '',
    top: '',
    setProperty(name: string, value: string) {
      style[name] = value;
    },
  };
  const el: FakeEl = {
    tagName: tag.toUpperCase(),
    hidden: false,
    textContent: '',
    className: '',
    id: '',
    disabled: false,
    dataset: {},
    style,
    attrs,
    children: [],
    parentElement: null,
    isConnected: true,
    focusCount: 0,
    offsetParent: null,
    visible: true,
    items: [],
    listeners: new Map(),
    classList: makeClassList(
      () => el.className,
      (s) => {
        el.className = s;
      },
    ),
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
    getAttribute(k) {
      return k in attrs ? (attrs[k] as string) : null;
    },
    hasAttribute(k) {
      return k in attrs;
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    addEventListener(t, fn) {
      const list = el.listeners.get(t) ?? [];
      list.push(fn);
      el.listeners.set(t, list);
    },
    removeEventListener(t, fn) {
      const list = el.listeners.get(t);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    emit(t, ev) {
      for (const fn of el.listeners.get(t) ?? []) fn(ev ?? {});
    },
    focus() {
      el.focusCount += 1;
    },
    getClientRects() {
      return el.visible ? [{}] : [];
    },
    appendChild(c) {
      c.parentElement = el;
      el.children.push(c);
    },
    querySelectorAll() {
      return el.items;
    },
    querySelector() {
      return el.items[0] ?? null;
    },
  };
  return el;
}

/** 记录调用次数的假 history（不碰真浏览器历史）。 */
export interface FakeHistory extends HistoryLike {
  pushed: unknown[];
  backs: number;
  /** 设成 true → pushState 抛错（隐私模式/配额）。 */
  failPush: boolean;
  /** 设成 true → back() 抛错（历史退不动）。 */
  backThrows: boolean;
}

export function fakeHistory(): FakeHistory {
  const h: FakeHistory = {
    pushed: [],
    backs: 0,
    failPush: false,
    backThrows: false,
    pushState(state) {
      if (h.failPush) throw new Error('quota');
      h.pushed.push(state);
    },
    back() {
      h.backs += 1;
      if (h.backThrows) throw new Error('back failed');
    },
  };
  return h;
}

/** 假 localStorage（Map 版）。 */
export function fakeStorage(seed: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(seed));
  return {
    data,
    getItem: (k: string): string | null => (data.has(k) ? (data.get(k) as string) : null),
    setItem: (k: string, v: string): void => {
      data.set(k, v);
    },
    removeItem: (k: string): void => {
      data.delete(k);
    },
  };
}
