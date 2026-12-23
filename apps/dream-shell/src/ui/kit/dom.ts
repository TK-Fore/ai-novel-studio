/**
 * kit 的最小 DOM 助手。
 *
 * 这一层只做三件在 app.js 里被重复了上百遍的事：
 *   $ / $$  —— 查询（原来是全局的两个 helper）
 *   el(...)  —— 建元素（createElement + className + textContent，**绝不用 innerHTML**：
 *               章节标题/作品名都是用户输入，拼 HTML 会开出注入口）
 *   on(...)  —— 可解绑的监听（返回 off()，features 卸载时不留监听）
 *
 * 注意：这里不 import 任何东西（kit 唯一允许 import 第三方的地方是 primitives，
 * 本期还没接 Base UI，所以本文件刻意保持零依赖），也不碰业务状态。
 */

export type QueryRoot = ParentNode | null | undefined;

export function $(sel: string, root?: QueryRoot): HTMLElement | null {
  const r = root ?? (typeof document !== 'undefined' ? document : null);
  if (!r) return null;
  return r.querySelector(sel) as HTMLElement | null;
}

export function $$(sel: string, root?: QueryRoot): HTMLElement[] {
  const r = root ?? (typeof document !== 'undefined' ? document : null);
  if (!r) return [];
  return Array.prototype.slice.call(r.querySelectorAll(sel)) as HTMLElement[];
}

export interface ElOptions {
  /** class 名（字符串，或字符串数组，空值自动跳过）。 */
  cls?: string | string[] | null;
  /** 文本内容（一律 textContent，不解析 HTML）。 */
  text?: string | null;
  /** dataset 键值（键名照 dataset 写法，如 `xmore: 'style'`）。 */
  data?: Record<string, string> | null;
  /** 其他属性：键名照 HTML 属性名（`aria-label`、`type` …）。 */
  attrs?: Record<string, string | boolean | null | undefined> | null;
  /** 子节点（元素或文本）。 */
  children?: Array<Node | string | null | undefined> | null;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, opts: ElOptions = {}): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const cls = opts.cls;
  if (typeof cls === 'string' && cls) node.className = cls;
  else if (Array.isArray(cls)) {
    const joined = cls.filter(Boolean).join(' ');
    if (joined) node.className = joined;
  }
  if (opts.text !== undefined && opts.text !== null) node.textContent = opts.text;
  if (opts.data) {
    for (const k of Object.keys(opts.data)) node.dataset[k] = opts.data[k] as string;
  }
  if (opts.attrs) {
    for (const k of Object.keys(opts.attrs)) {
      const v = opts.attrs[k];
      if (v === false || v === null || v === undefined) continue;
      node.setAttribute(k, v === true ? '' : v);
    }
  }
  if (opts.children) {
    for (const c of opts.children) {
      if (c === null || c === undefined) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
  }
  return node;
}

/** 监听并返回解绑函数（features 卸载/重挂时不留悬挂监听）。 */
export function on<T extends EventTarget>(target: T | null | undefined, type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions | boolean): () => void {
  if (!target || typeof target.addEventListener !== 'function') return () => {};
  target.addEventListener(type, fn as EventListener, opts);
  return () => {
    try {
      target.removeEventListener(type, fn as EventListener, opts as EventListenerOptions | boolean);
    } catch {
      /* 目标已消失：无需再解绑 */
    }
  };
}

/** 显隐（现网的 `.hidden` 属性语义：`false` 显示 / `true` 隐藏）。 */
export function setHidden(node: HTMLElement | null | undefined, hidden: boolean): void {
  if (node) node.hidden = hidden;
}

export function isHidden(node: HTMLElement | null | undefined): boolean {
  return !node || node.hidden === true;
}

/** 安全赋值文本（`null`/`undefined` 归一成 ''）。 */
export function setText(node: HTMLElement | null | undefined, text: string | null | undefined): void {
  if (node) node.textContent = text === null || text === undefined ? '' : String(text);
}