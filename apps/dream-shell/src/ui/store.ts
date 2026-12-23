/**
 * 最小外部 store：createStore + useStore（E6 阶段 1）。
 *
 * 为什么不用 Redux/Zustand：React 岛需要的只是「组件外可变状态 + 订阅」，
 * React 19 内置的 useSyncExternalStore 就是官方桥 —— 零新增依赖。
 * ⚠ 一律用 `react` 内置的 useSyncExternalStore，**不许** import
 * `use-sync-external-store` shim 包（它是 Base UI 自己的依赖，不是我们的入口）。
 *
 * 语义（测试按此打表）：
 *  - setState 收 partial 或 updater（updater 拿当前 state，返回 partial）；
 *  - **引用相等不通知**：patch 的每个键都与现值 Object.is 相等 → 不换 state 引用、
 *    不通知订阅者（getState() 前后同一引用）；
 *  - 有变化才浅合并出新引用，再逐个通知（快照复制，订阅者中途退订不影响本轮）；
 *  - useStore 的 getServerSnapshot 与客户端同源（getState）——SSR/水合不产生第二份真源。
 *    selector 必须返回原语或稳定引用（返回新对象会触发 useSyncExternalStore 的
 *    「getSnapshot should be cached」死循环，这是 React 的契约，不是本 store 的）。
 */

import { useSyncExternalStore } from 'react';

export interface Store<S extends object> {
  getState(): S;
  setState(partial: Partial<S> | ((state: S) => Partial<S>)): void;
  subscribe(listener: () => void): () => void;
}

export function createStore<S extends object>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<() => void>();

  return {
    getState: () => state,
    setState: (partial) => {
      const patch = typeof partial === 'function' ? partial(state) : partial;
      let changed = false;
      for (const key of Object.keys(patch) as Array<keyof S>) {
        if (!Object.is(state[key], patch[key])) {
          changed = true;
          break;
        }
      }
      if (!changed) return; // 引用相等：不换引用、不通知
      state = { ...state, ...patch };
      // 逐个隔离（与 layerStack.emit 同款）：订阅者抛错不拦住其余订阅者
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          /* 订阅者的锅，不甩给 store */
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** 订阅整个 state（默认）或一个稳定切片。getServerSnapshot 与客户端同一真源。 */
export function useStore<S extends object, T = S>(store: Store<S>, selector?: (state: S) => T): T {
  const select = (selector ?? ((s: S) => s)) as (state: S) => T;
  const getSnapshot = (): T => select(store.getState());
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}