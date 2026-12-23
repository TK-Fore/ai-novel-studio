// @vitest-environment jsdom
/**
 * F1 全局反馈层（#9 toast）桥级行为断言。
 *
 * e2-kit「app.js · toast 接线」两条静态断言的行为面迁到这里（静态面仍读 app.js/桥文本）：
 * 桥 show → React 岛渲染、单条替换（data-limited）、动作先关再回调、时长常量唯一来源、
 * mount 前调用安全（manager 命令式独立于 React）。
 *
 * 不用全局 setupFiles：installDomStubs() 幂等补 stub（ResizeObserver/rAF/visualViewport…）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Root } from 'react-dom/client';
import { installDomStubs, cleanup, screen, fireEvent, waitFor, act } from '../ui/test-utils';
import { toast, toastManager } from '../ui/features/feedback/toast-bridge';
import { mountFeedback } from '../ui/features/feedback/FeedbackIsland';
import { TOAST_MS_ACTION, TOAST_MS_PLAIN } from '../ui/kit/toast';

let container: HTMLElement;
let root: Root | null = null;

beforeEach(() => {
  installDomStubs();
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = mountFeedback(container);
  });
});

afterEach(() => {
  cleanup();
  root?.unmount();
  root = null;
  container.remove();
  toastManager.close(); // 清掉残留 toast，避免跨用例串条
  vi.useRealTimers();
});

describe('F1 toast 桥 → React 岛（#9 行为面）', () => {
  it('桥级 toast() 渲染 .ui-toast，不抢焦点', async () => {
    const before = document.activeElement;
    act(() => {
      toast('已复制导出文本');
    });
    const title = await screen.findByText('已复制导出文本');
    expect(title.closest('.ui-toast')).not.toBeNull();
    expect(document.activeElement).toBe(before);
  });

  it('同时只 1 条：第二条进来，第一条标 data-limited（newest-first，按文本定位）', async () => {
    act(() => {
      toast('第一条');
    });
    await screen.findByText('第一条');
    act(() => {
      toast('第二条');
    });
    await screen.findByText('第二条');

    const roots = document.querySelectorAll('.ui-toast');
    expect(roots.length).toBe(2); // Base UI 不删除旧条 —— 标记 + kit.css display:none
    expect(screen.getByText('第一条').closest('.ui-toast')!.hasAttribute('data-limited')).toBe(true);
    expect(screen.getByText('第二条').closest('.ui-toast')!.hasAttribute('data-limited')).toBe(false);
  });

  it('带动作：点动作先关再回调；回调抛错不卡主路径', async () => {
    const cb = vi.fn();
    act(() => {
      toast('已写入', '撤销', cb);
    });
    await screen.findByText('撤销');
    fireEvent.click(screen.getByText('撤销'));
    expect(cb).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText('已写入')).toBeNull());

    act(() => {
      toast('再来', '撤销', () => {
        throw new Error('回调炸了');
      });
    });
    await screen.findByText('再来');
    expect(() => fireEvent.click(screen.getByText('撤销'))).not.toThrow();
    await waitFor(() => expect(screen.queryByText('再来')).toBeNull());
  });

  it('时长走手写常量：无动作 2600 / 带动作 5200（manager add 事件实证，不另抄数字）', () => {
    const events: Array<{ action: string; options: { timeout?: number } }> = [];
    // 1.10.0 的 manager 订阅键带前导空格（createToastManager.mjs:13，源码注释自标
    // 「should be private aside from ToastProvider」）—— 类型与运行时都是 ' subscribe'，照实读。
    const unsub = toastManager[' subscribe']((e) => events.push(e));
    act(() => {
      toast('普通');
    });
    act(() => {
      toast('动作', '撤销', () => {});
    });
    unsub();
    const adds = events.filter((e) => e.action === 'add');
    expect(adds[0]!.options.timeout).toBe(TOAST_MS_PLAIN);
    expect(adds[1]!.options.timeout).toBe(TOAST_MS_ACTION);
  });

  it('岛未挂载时调 toast() 不抛；manager 是纯事件总线，无监听者时该条丢弃（app.js 启动即挂载，真实调用都在其后）', async () => {
    act(() => {
      root?.unmount();
    });
    root = null;
    expect(() => toast('早于挂载')).not.toThrow();
    await act(async () => {
      root = mountFeedback(container);
    });
    // 实证语义：Provider 挂载时才订阅（ToastProvider.mjs:38），挂载前的 add 无监听者 → 丢弃。
    // 这不是缺陷掩盖：app.js 在启动区（工具段）就 mountFeedback，~58 处调用全在用户交互期。
    expect(screen.queryByText('早于挂载')).toBeNull();
    act(() => {
      toast('挂载之后');
    });
    expect(await screen.findByText('挂载之后')).toBeTruthy();
  });

  it('容器缺失退化 no-op（宁可没有 toast，也不要每处调用都抛）', () => {
    expect(mountFeedback(null)).toBeNull();
    expect(() => toast('无容器')).not.toThrow();
  });
});