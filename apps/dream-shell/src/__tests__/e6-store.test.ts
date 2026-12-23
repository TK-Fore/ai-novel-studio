/**
 * E6 阶段 1 · ui/store 行为测试（node 环境，纯 store 不需要 DOM）。
 * 场景①：引用相等不通知（getState 同一引用 + 订阅者零调用）。
 */
import { describe, expect, it, vi } from 'vitest';
import { createStore } from '../ui/store';

describe('createStore', () => {
  it('setState(partial) 浅合并并通知订阅者', () => {
    const store = createStore({ a: 1, b: 'x' });
    const spy = vi.fn();
    store.subscribe(spy);
    store.setState({ a: 2 });
    expect(store.getState()).toEqual({ a: 2, b: 'x' });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('setState(updater) 拿到当前 state', () => {
    const store = createStore({ n: 1 });
    store.setState((s) => ({ n: s.n + 1 }));
    store.setState((s) => ({ n: s.n + 1 }));
    expect(store.getState().n).toBe(3);
  });

  it('场景①：引用相等不通知 —— 同值 setState 不换引用、订阅者零调用', () => {
    const store = createStore({ a: 1, b: 'x' });
    const before = store.getState();
    const spy = vi.fn();
    store.subscribe(spy);
    store.setState({ a: 1 });
    store.setState({ b: 'x' });
    store.setState((s) => ({ a: s.a }));
    store.setState({});
    expect(store.getState()).toBe(before); // 同一引用
    expect(spy).not.toHaveBeenCalled();
  });

  it('有变化才换引用（新 state ≠ 旧 state），未改的键值保持', () => {
    const store = createStore({ a: 1, b: 'x' });
    const before = store.getState();
    store.setState({ a: 2 });
    expect(store.getState()).not.toBe(before);
    expect(store.getState().b).toBe('x');
  });

  it('退订后不再通知；多个订阅者互不影响', () => {
    const store = createStore({ n: 0 });
    const a = vi.fn();
    const b = vi.fn();
    const offA = store.subscribe(a);
    store.subscribe(b);
    store.setState({ n: 1 });
    offA();
    store.setState({ n: 2 });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it('订阅者抛错不拦住其余订阅者（快照遍历）', () => {
    const store = createStore({ n: 0 });
    const bad = vi.fn(() => {
      throw new Error('subscriber bug');
    });
    const good = vi.fn();
    store.subscribe(bad);
    store.subscribe(good);
    // 与 layerStack.emit 同款隔离：订阅者的锅不甩给 store，也不拦住其余订阅者
    expect(() => store.setState({ n: 1 })).not.toThrow();
    expect(bad).toHaveBeenCalledTimes(1);
    expect(good).toHaveBeenCalledTimes(1);
  });
});