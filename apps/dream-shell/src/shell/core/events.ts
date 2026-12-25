/**
 * 极简事件表（Phase 0 地基）：只给 doc-changed / view-changed 这类内部事件用。
 * 纯内存、零 DOM、零依赖；无监听者时 emit 是空操作。
 */

export interface EventBus {
  /** 订阅事件，返回取消订阅函数（可重复调用，幂等）。 */
  on(event: string, fn: (payload?: unknown) => void): () => void;
  /** 同步派发给当前监听者；某个监听者抛错不影响其它监听者。 */
  emit(event: string, payload?: unknown): void;
  /** 当前某事件的监听者数量（测试/调试用）。 */
  count(event: string): number;
}

export function createEventBus(): EventBus {
  const listeners = new Map<string, Set<(payload?: unknown) => void>>();
  return {
    on(event, fn) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
      return () => {
        set.delete(fn);
      };
    },
    emit(event, payload) {
      const set = listeners.get(event);
      if (!set || !set.size) return;
      for (const fn of [...set]) {
        try {
          fn(payload);
        } catch {
          /* 监听者异常隔离：不让一个订阅者打断其余订阅者 */
        }
      }
    },
    count(event) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}
