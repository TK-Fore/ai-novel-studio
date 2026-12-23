// @vitest-environment jsdom
/**
 * E6 阶段 1 · React 状态桥行为测试。
 * 场景②：useLayerCount 随 push/close 变化（LayerOpenEvent → size()）。
 * 场景③：useBlocked 随 hidden/class 变化（自建 MutationObserver 路径，
 *        真源仍是 blockedFor(blockersFromDom(...))，app.js 一字未动）。
 * 另附 useStore 的 React 订阅冒烟。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { services } from '../ui/services/registry';
import { useBlocked, useLayerCount } from '../ui/react/hooks';
import { createStore, useStore } from '../ui/store';

installDomStubs();

/**
 * 8 个 blocker 的最小 DOM（id/类名与 index.html、app.js 取法一致）。
 * ⚠ F3：#exportModal 节点已随导出弹层迁进 React 岛（Dialog.Portal），index.html 里没有了 →
 * 它的「开没开」真源是 layerStack 的 'export' 层（hooks.ts 的 readBlockers 传
 * `{ hidden: !stack.isOpen('export') }`）。故这里不再建 #exportModal 元素。
 * ⚠ F4：同理 #trashModal / #logModal（回收站 + 错误日志两个弹层）→ 真源是 layerStack 的
 * 'trash' / 'log' 层。DOM 侧只剩 dreamLayer / settingsModal / actionSheet 三个。
 */
const DOM_BLOCKER_IDS = ['dreamLayer', 'settingsModal', 'actionSheet'];
/** 走 layerStack 的三个层（hooks.ts readBlockers 用 `{ hidden: !stack.isOpen(名) }` 喂回 blockersFromDom）。 */
const STACK_BLOCKER_LAYERS = ['export', 'trash', 'log'];

function mountBlockers(): void {
  for (const id of DOM_BLOCKER_IDS) {
    const el = document.createElement('div');
    el.id = id;
    el.hidden = true;
    document.body.appendChild(el);
  }
  const drawer = document.createElement('aside');
  drawer.id = 'drawer';
  document.body.appendChild(drawer);
  const sidebar = document.createElement('aside');
  sidebar.className = 'sidebar';
  document.body.appendChild(sidebar);
}

function LayerProbe() {
  const n = useLayerCount();
  return <output data-testid="layers">{n}</output>;
}

function BlockedProbe() {
  const blocked = useBlocked();
  return <output data-testid="blocked">{String(blocked)}</output>;
}

beforeEach(() => {
  mountBlockers();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('useLayerCount（场景②）', () => {
  it('随 pushHistory / pushGuard / close 变化；onOpenChange 的事件对象被正确丢弃只取 size()', () => {
    const stack = createLayerStack({ history: null });
    renderWithServices(<LayerProbe />, { services: { ...services, layerStack: stack } });
    expect(screen.getByTestId('layers').textContent).toBe('0');

    act(() => stack.pushHistory('export', () => {}));
    expect(screen.getByTestId('layers').textContent).toBe('1');

    act(() => stack.pushGuard('xmore', () => {}));
    expect(screen.getByTestId('layers').textContent).toBe('2');

    act(() => stack.close('export'));
    expect(screen.getByTestId('layers').textContent).toBe('1');

    act(() => stack.closeTop()); // Esc 路径关 xmore
    expect(screen.getByTestId('layers').textContent).toBe('0');
  });
});

describe('useBlocked（场景③：DOM MutationObserver + layerStack 两路订阅）', () => {
  it('全关 → false；export / trash / log 任一入栈 → true；出栈 → false', async () => {
    // F3 / F4：三层（export / trash / log）的真源不再翻 DOM hidden，而是 layerStack.isOpen(名)，
    // 订阅必须同时挂 layerStack.onOpenChange，否则这边推栈那边 block 不更新。
    const stack = createLayerStack({ history: null });
    renderWithServices(<BlockedProbe />, { services: { ...services, layerStack: stack } });
    expect(screen.getByTestId('blocked').textContent).toBe('false');

    for (const layer of STACK_BLOCKER_LAYERS) {
      act(() => stack.pushHistory(layer, () => {}));
      await waitFor(() => expect(screen.getByTestId('blocked').textContent, `${layer} 入栈必须挡`).toBe('true'));

      act(() => stack.close(layer));
      await waitFor(() => expect(screen.getByTestId('blocked').textContent, `${layer} 出栈必须放行`).toBe('false'));
    }
  });

  it('class 路径：drawer / sidebar 加 .open → true，去掉 → false', async () => {
    const stack = createLayerStack({ history: null });
    renderWithServices(<BlockedProbe />, { services: { ...services, layerStack: stack } });
    const drawer = document.getElementById('drawer')!;
    const sidebar = document.querySelector('.sidebar')!;

    act(() => drawer.classList.add('open'));
    await waitFor(() => expect(screen.getByTestId('blocked').textContent).toBe('true'));
    act(() => drawer.classList.remove('open'));
    await waitFor(() => expect(screen.getByTestId('blocked').textContent).toBe('false'));

    act(() => sidebar.classList.add('open'));
    await waitFor(() => expect(screen.getByTestId('blocked').textContent).toBe('true'));
    act(() => sidebar.classList.remove('open'));
    await waitFor(() => expect(screen.getByTestId('blocked').textContent).toBe('false'));
  });

  it('8 个 blocker 任一翻开都挡（与 blockedFor 真源逐项一致；3 DOM + 2 class + 3 layerStack）', async () => {
    const stack = createLayerStack({ history: null });
    renderWithServices(<BlockedProbe />, { services: { ...services, layerStack: stack } });
    // 3 个 DOM blocker（dreamLayer / settingsModal / actionSheet）：hidden=false 挡 / hidden=true 放行
    for (const id of DOM_BLOCKER_IDS) {
      const el = document.getElementById(id)!;
      act(() => {
        el.hidden = false;
      });
      await waitFor(() => expect(screen.getByTestId('blocked').textContent, `${id} 开着必须挡`).toBe('true'));
      act(() => {
        el.hidden = true;
      });
      await waitFor(() => expect(screen.getByTestId('blocked').textContent, `${id} 合上必须放行`).toBe('false'));
    }
    // 2 个 class blocker（drawer / sidebar）
    for (const sel of ['#drawer', '.sidebar']) {
      const el = document.querySelector(sel)!;
      act(() => el.classList.add('open'));
      await waitFor(() => expect(screen.getByTestId('blocked').textContent, `${sel} 开着必须挡`).toBe('true'));
      act(() => el.classList.remove('open'));
      await waitFor(() => expect(screen.getByTestId('blocked').textContent, `${sel} 合上必须放行`).toBe('false'));
    }
    // 3 个 layerStack blocker（export / trash / log）：F3 / F4 起真源是各自的层，不是 DOM hidden
    for (const layer of STACK_BLOCKER_LAYERS) {
      act(() => stack.pushHistory(layer, () => {}));
      await waitFor(() => expect(screen.getByTestId('blocked').textContent, `${layer} 层在栈里必须挡`).toBe('true'));
      act(() => stack.close(layer));
      await waitFor(() => expect(screen.getByTestId('blocked').textContent, `${layer} 出栈必须放行`).toBe('false'));
    }
  });
});

describe('useStore（React 订阅冒烟）', () => {
  it('selector 切片随 setState 更新；同值 setState 不触发重渲染', () => {
    const store = createStore({ count: 0, other: 'x' });
    let renders = 0;
    function Probe() {
      renders += 1;
      const count = useStore(store, (s) => s.count);
      return <output data-testid="count">{count}</output>;
    }
    renderWithServices(<Probe />);
    const first = renders;
    expect(screen.getByTestId('count').textContent).toBe('0');

    act(() => store.setState({ count: 1 }));
    expect(screen.getByTestId('count').textContent).toBe('1');
    expect(renders).toBeGreaterThan(first);

    const before = renders;
    act(() => store.setState({ count: 1 })); // 引用相等不通知 → 无重渲染
    act(() => store.setState({ other: 'y' })); // 切片未变 → 无重渲染
    expect(renders).toBe(before);
  });
});