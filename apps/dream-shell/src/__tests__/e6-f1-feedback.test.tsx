// @vitest-environment jsdom
/**
 * F1 / F1b 全局反馈层（#9 toast）桥级行为断言。
 *
 * e2-kit「app.js · toast 接线」两条静态断言的行为面迁到这里（静态面仍读 app.js/桥文本）：
 * 桥 show → React 岛渲染、单条替换（data-limited）、动作先关再回调、时长常量唯一来源、
 * mount 前调用安全（manager 命令式独立于 React）。
 *
 * F1b（能力回归修复）：旧 mountToast 是同步 DOM 服务，启动期任何 toast() 都能显示；
 * manager 是纯事件总线，Provider 挂载时才订阅 —— 故桥侧排队、岛内哨兵在订阅就绪后回放。
 * 断言：「挂载前调用的 toast 在挂载后必须出现」。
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

beforeEach(async () => {
  installDomStubs();
  container = document.createElement('div');
  document.body.appendChild(container);
  // async act：哨兵的回放排在微任务里（见 FeedbackIsland 的 PendingToastFlusher 注释），
  // 同步 act 会在此刻还没跑到 flushPendingToasts；挂载完成后桥应立刻进入「直弹」态。
  await act(async () => {
    root = mountFeedback(container);
  });
});

afterEach(() => {
  cleanup();
  // 包在 act 里：unmount 会同步跑哨兵 cleanup（markToastUnmounted → 桥回到排队态），
  // 保证下一个用例从「已卸载」起步、不背上一轮的 mounted=true / pending 残条。
  act(() => {
    root?.unmount();
  });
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

  it('挂载前调用的 toast 不抛，且在岛挂载后按序出现（F1b：桥侧排队 + 哨兵回放，等价旧 mountToast 同步服务）', async () => {
    act(() => {
      root?.unmount();
    });
    root = null;
    expect(() => toast('早于挂载')).not.toThrow();
    await act(async () => {
      root = mountFeedback(container);
    });
    // manager 是纯事件总线、Provider 挂载时才订阅 —— 靠桥侧 pending 队列 + 岛内哨兵回放补回能力。
    expect(await screen.findByText('早于挂载')).toBeTruthy();
    act(() => {
      toast('挂载之后');
    });
    expect(await screen.findByText('挂载之后')).toBeTruthy();
  });

  it('挂载前连弹 2 条（各带动作）：挂载后回放，点最新那条动作触发它自己的回调', async () => {
    act(() => {
      root?.unmount();
    });
    root = null;
    const cbA = vi.fn();
    const cbB = vi.fn();
    act(() => {
      toast('A', '撤销 A', cbA);
      toast('B', '重试 B', cbB);
    });
    await act(async () => {
      root = mountFeedback(container);
    });
    // 回放保入队顺序 + 保各自动作（不在桥里截断）；同时只 1 条由 Provider limit={1} 收敛。
    const b = await screen.findByText('B');
    expect(screen.getByText('A')).toBeTruthy();
    expect(screen.getByText('重试 B')).toBeTruthy();
    expect(screen.getByText('撤销 A')).toBeTruthy();
    expect(b.closest('.ui-toast')!.hasAttribute('data-limited')).toBe(false);
    expect(screen.getByText('A').closest('.ui-toast')!.hasAttribute('data-limited')).toBe(true);

    fireEvent.click(screen.getByText('重试 B'));
    expect(cbB).toHaveBeenCalledTimes(1);
    expect(cbA).not.toHaveBeenCalled();
  });

  it('卸载期间的 toast 进队列，重新挂载后出现（哨兵 cleanup 置回排队态，不丢）', async () => {
    await act(async () => {
      root?.unmount();
    });
    root = null;
    expect(() => toast('卸载期间')).not.toThrow();
    expect(screen.queryByText('卸载期间')).toBeNull();
    await act(async () => {
      root = mountFeedback(container);
    });
    expect(await screen.findByText('卸载期间')).toBeTruthy();
  });

  it('容器缺失退化 no-op（宁可没有 toast，也不要每处调用都抛）', async () => {
    expect(mountFeedback(null)).toBeNull();
    // 下一条走「卸载态排队」路径，顺带验证队列被排空（不留跨用例残条）。
    await act(async () => {
      root?.unmount();
    });
    root = null;
    expect(() => toast('无容器')).not.toThrow();
    await act(async () => {
      root = mountFeedback(container);
    });
    expect(await screen.findByText('无容器')).toBeTruthy();
  });
});