/**
 * 撤销栈：全站唯一的 pushUndo / undo 真源。
 *
 * 原来 `undoStack` 是 app.js 的裸数组（264 行），被 9 处 `undoStack = []` 直接赋空、
 * 靠 531 行 push + 535 行 pop 操作。裸数组的问题：
 *  - 清栈有 9 个入口，漏一处就出现「撤销跳回上一章」；
 *  - 上限 30 与 shift 逻辑散在 push 里，别人想加「只在同文档有效」得再改。
 * 这里收成一个最小对象：快照是**调用方深拷贝好的**（不在这里 JSON 往返，
 * 因为 undo 的快照与存档形状必须一致，深拷贝策略留给调用方）。
 *
 * 语义与旧实现逐点一致：
 *  - 上限 30（超出丢最旧）；
 *  - pop 后若目标 doc 已不存在，直接丢弃这条快照（旧代码也是 return，不再 pop）；
 *  - 切章 / 切书 / 输入 / 粘贴 / 删章 / 恢复回收站都走 clear()。
 */

export const UNDO_MAX = 30;

export interface UndoTarget {
  id: string;
  title?: string;
  paras?: unknown;
}

export interface UndoSnapshot<T = unknown> {
  docId: string;
  title: string;
  paras: T;
}

export interface UndoStack<T = unknown> {
  /** 压一份快照（深拷贝由调用方完成 —— 这里只负责「上限裁剪」与入栈）。 */
  push(snapshot: UndoSnapshot<T>): void;
  /** 弹出最近一份；空栈返回 null。 */
  pop(): UndoSnapshot<T> | null;
  /** 清栈（切章 / 切书 / 输入 / 删章 都走这里）。 */
  clear(): void;
  size(): number;
  /** 最近的快照（不弹）；空栈 null。给测试与调试用。 */
  peek(): UndoSnapshot<T> | null;
  /** 按上限裁剪（push 已自带；单测直接验边界）。 */
  trim(): void;
}

export function createUndoStack<T = unknown>(max: number = UNDO_MAX): UndoStack<T> {
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : UNDO_MAX;
  const items: Array<UndoSnapshot<T>> = [];
  return {
    push: (snapshot) => {
      items.push(snapshot);
      while (items.length > limit) items.shift();
    },
    pop: () => items.pop() ?? null,
    clear: () => {
      items.length = 0;
    },
    size: () => items.length,
    peek: () => (items.length ? (items[items.length - 1] as UndoSnapshot<T>) : null),
    trim: () => {
      while (items.length > limit) items.shift();
    },
  };
}

/**
 * 撤销的完整动作（含「快照目标还在不在」的守卫）：
 * 传进来的是 findDoc(docId) 与 apply(snapshot) 两个回调，
 * 好处是 undo 的「找不到 doc → 丢弃这条、不再继续弹」这条规则只有一份，可单测。
 */
export function undoOnce<T>(stack: UndoStack<T>, findDoc: (docId: string) => UndoTarget | null, apply: (snap: UndoSnapshot<T>, target: UndoTarget) => void): boolean {
  const snap = stack.pop();
  if (!snap) return false;
  const target = findDoc(snap.docId);
  if (!target) return false;
  apply(snap, target);
  return true;
}