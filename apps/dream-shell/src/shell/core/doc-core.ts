/**
 * 无头文档核心（Phase 0 地基）：docs / activeId 的唯一写入口。
 *
 * - 纯数据、零 DOM：不碰 document / window / 选区 / 焦点，node 环境可直接单测，Agent 也能复用；
 * - 每次成功写入 revision +1（单调），`commit(expected, fn)` 做乐观并发，不符抛 ConflictError；
 * - `tx(label, fn)`：进栈前压一条 undo 快照（形状与旧 pushUndo 一致），fn 里多次写入只算一次
 *   撤销、只涨 1 次 revision、只发 1 次通知（kind: 'batch'）；
 * - `subscribe(fn)`：每次写入后同步通知 `{ revision, reason, change }`（不碰 DOM，谁收到谁负责渲染）。
 *
 * 数据容器可以由调用方注入（`state`）：app.js 的 `state.docs / state.activeId` 仍是同一份真源，
 * 多书镜像（books[i].docs === state.docs）依赖同一引用 —— doc-core 不复制数组，只通过
 * `state.docs = next` / `state.activeId = id` 回写，保证共享引用不破。
 * 等值写入（syncActiveFromDom 每 800ms 回写同一份 DOM 内容）返回 kind:'noop'，不涨 revision、不通知。
 */

import type { UndoStack } from '../../ui/services/undo.js';

export interface Para {
  id: string;
  text: string;
  ai: boolean;
}

export interface Doc {
  id: string;
  title: string;
  paras: Para[];
}

/** 文档状态的持有壳（app.js 的 `state` 满足；单测用裸对象）。 */
export interface DocState {
  docs: Doc[];
  activeId: string;
}

export type ChangeKind = 'insert' | 'replace' | 'remove' | 'title' | 'active' | 'doc' | 'batch' | 'noop';

export interface ChangeSet {
  docId: string;
  revision: number;
  kind: ChangeKind;
}

export interface DocChangeEvent {
  revision: number;
  reason: string;
  change: ChangeSet | null;
}

/** 乐观并发冲突：expectedRevision 与当前 revision 不符（文档已被别人改过，必须重算）。 */
export class ConflictError extends Error {
  readonly expected: number;
  readonly actual: number;
  constructor(expected: number, actual: number) {
    super(`文档已变更（期望 revision ${expected}，当前 ${actual}），请重算`);
    this.name = 'ConflictError';
    this.expected = expected;
    this.actual = actual;
  }
}

export interface DocCoreOptions {
  /** 注入的持有壳（app.js 的 state）；不传则 doc-core 自带一份 { docs, activeId }。 */
  state?: DocState;
  docs?: Doc[];
  activeId?: string;
  /** 撤销栈（ui/services/undo.ts）；不传则 tx() 不留撤销记录（无头场景）。 */
  undoStack?: UndoStack;
}

export interface DocCore {
  /** 每次成功写入 +1（单调），Agent 乐观并发用。 */
  readonly revision: number;
  getDocs(): readonly Doc[];
  getActiveDoc(): Doc | null;
  getActiveId(): string;
  getDoc(id: string): Doc | null;

  setActiveDoc(id: string): ChangeSet;
  addDoc(doc: Doc, makeActive?: boolean): ChangeSet;
  insertPara(docId: string, at: number, para: Para): ChangeSet;
  replacePara(docId: string, paraId: string, text: string, opts?: { ai?: boolean }): ChangeSet;
  removePara(docId: string, paraId: string): ChangeSet;
  setParas(docId: string, paras: Para[]): ChangeSet;
  setTitle(docId: string, title: string): ChangeSet;
  replaceDocs(docs: Doc[], activeId: string): ChangeSet;
  /** 撤销 / 恢复用：覆盖某章的 title + paras。 */
  restoreDoc(docId: string, title: string, paras: Para[]): ChangeSet;

  /** 乐观并发提交：revision 不符抛 ConflictError；成功则与 tx() 等价。 */
  commit<T>(expectedRevision: number, fn: () => T): T;
  /**
   * 事务：一次动作 = 一条 undo 记录 / 一次 revision / 一次通知。
   * opts.undo === false：不进栈压快照（app.js 保留自己的 pushUndo 时序）；
   * opts.docId：快照目标章节（缺省 = 当前激活章）。
   */
  tx<T>(label: string, fn: () => T, opts?: { docId?: string; undo?: boolean }): T;

  subscribe(fn: (e: DocChangeEvent) => void): () => void;
}

/** 段落内容逐字段相等（id / text / ai 都相同才算没变）。 */
function sameParas(a: readonly Para[], b: readonly Para[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] as Para;
    const y = b[i] as Para;
    if (x.id !== y.id || x.text !== y.text || !!x.ai !== !!y.ai) return false;
  }
  return true;
}

export function createDocCore(options: DocCoreOptions = {}): DocCore {
  const store: DocState = options.state ?? {
    docs: options.docs ?? [],
    activeId: options.activeId ?? '',
  };
  if (!options.state && store.docs.length && !store.activeId) store.activeId = store.docs[0]!.id;

  let revision = 0;
  let batchDepth = 0;
  const listeners = new Set<(e: DocChangeEvent) => void>();

  const findDoc = (id: string): Doc | null => store.docs.find((d) => d.id === id) ?? null;
  const getActiveDoc = (): Doc | null => findDoc(store.activeId);

  const notify = (change: ChangeSet, reason: string): void => {
    for (const fn of [...listeners]) fn({ revision, reason, change });
  };

  const noop = (docId: string): ChangeSet => ({ docId, revision, kind: 'noop' });

  const bump = (kind: ChangeKind, docId: string, reason: string): ChangeSet => {
    // 事务内不单独涨 revision / 不发通知，留到 tx 收尾合并成一次
    if (batchDepth > 0) return { docId, revision: revision + 1, kind };
    revision += 1;
    const cs: ChangeSet = { docId, revision, kind };
    notify(cs, reason);
    return cs;
  };

  const snapshotUndo = (docId?: string): void => {
    const stack = options.undoStack;
    if (!stack) return;
    const target = docId ? findDoc(docId) : getActiveDoc();
    if (!target) return;
    stack.push({
      docId: target.id,
      title: target.title,
      paras: JSON.parse(JSON.stringify(target.paras)) as Para[],
    });
  };

  const requireDoc = (docId: string): Doc => {
    const d = findDoc(docId);
    if (!d) throw new Error(`doc-core: 找不到章节 ${docId}`);
    return d;
  };

  const tx = <T>(label: string, fn: () => T, opts?: { docId?: string; undo?: boolean }): T => {
    if (opts?.undo !== false) snapshotUndo(opts?.docId);
    batchDepth += 1;
    let out: T;
    try {
      out = fn();
    } catch (err) {
      batchDepth -= 1;
      throw err; // 失败不涨 revision、不通知（同旧 pushUndo 语义：快照已压，状态可能已改）
    }
    batchDepth -= 1;
    if (batchDepth === 0) {
      revision += 1;
      const cs: ChangeSet = { docId: opts?.docId ?? store.activeId, revision, kind: 'batch' };
      notify(cs, `tx:${label}`);
    }
    return out;
  };

  const core: DocCore = {
    get revision() {
      return revision;
    },
    getDocs: () => store.docs,
    getActiveDoc,
    getActiveId: () => store.activeId,
    getDoc: findDoc,

    setActiveDoc(id) {
      if (store.activeId === id) return noop(id);
      store.activeId = id;
      return bump('active', id, 'setActiveDoc');
    },

    addDoc(doc, makeActive = true) {
      store.docs.push(doc);
      if (makeActive) store.activeId = doc.id;
      return bump('doc', doc.id, 'addDoc');
    },

    insertPara(docId, at, para) {
      const d = requireDoc(docId);
      const idx = Math.max(0, Math.min(d.paras.length, Math.trunc(at)));
      d.paras.splice(idx, 0, para);
      return bump('insert', docId, 'insertPara');
    },

    replacePara(docId, paraId, text, opts) {
      const d = requireDoc(docId);
      const i = d.paras.findIndex((p) => p.id === paraId);
      if (i < 0) return noop(docId); // 段落已被外部删掉（撤销/异步落笔竞态）：静默无操作，不造幽灵段
      const prev = d.paras[i] as Para;
      if (prev.text === text && (opts?.ai === undefined || prev.ai === opts.ai)) return noop(docId);
      const next: Para = { id: prev.id, text, ai: opts?.ai === undefined ? prev.ai : opts.ai };
      d.paras = d.paras.map((p, k) => (k === i ? next : p));
      return bump('replace', docId, 'replacePara');
    },

    removePara(docId, paraId) {
      const d = requireDoc(docId);
      if (!d.paras.some((p) => p.id === paraId)) return noop(docId);
      d.paras = d.paras.filter((p) => p.id !== paraId);
      return bump('remove', docId, 'removePara');
    },

    setParas(docId, paras) {
      const d = requireDoc(docId);
      // syncActiveFromDom 每 800ms 用 DOM 回写一次：内容没变必须无操作（否则 revision 狂涨）
      if (sameParas(d.paras, paras)) return noop(docId);
      d.paras = paras;
      return bump('replace', docId, 'setParas');
    },

    setTitle(docId, title) {
      const d = requireDoc(docId);
      if (d.title === title) return noop(docId);
      d.title = title;
      return bump('title', docId, 'setTitle');
    },

    replaceDocs(nextDocs, nextActiveId) {
      store.docs = nextDocs;
      store.activeId = nextActiveId;
      return bump('doc', nextActiveId, 'replaceDocs');
    },

    restoreDoc(docId, title, paras) {
      const d = requireDoc(docId);
      if (d.title === title && sameParas(d.paras, paras)) return noop(docId);
      d.title = title;
      d.paras = paras;
      return bump('replace', docId, 'restoreDoc');
    },

    commit<T>(expectedRevision: number, fn: () => T): T {
      if (expectedRevision !== revision) throw new ConflictError(expectedRevision, revision);
      return tx('commit', fn);
    },

    tx,

    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };

  return core;
}
