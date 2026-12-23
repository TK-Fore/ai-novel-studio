/**
 * F1 toast 桥（命令式岛，.ts 非 JSX —— 静态断言可用 blankComments 读文本）。
 *
 * app.js 的 ~58 处 toast(...) 调用点零改：同名薄壳 import 自这里。
 * 行为语义唯一来源 = kit/react/Toast 的 showToastOn（useToast 与本桥共用一份）；
 * 时长常量仍源手写 kit/toast.ts（保护件，不动）：动作 5.2s / 普通 2.6s。
 *
 * manager 命令式建（Base UI 1.10.0 原生支持「React 外 manager」，
 * ToastProvider 的 toastManager prop 接收）。manager 是**纯事件总线**（无状态）：
 * Provider 挂载时才订阅，订阅前的 add 会被丢弃 —— 而旧 mountToast 是同步 DOM 服务，
 * 启动期任何 toast() 都能显示。**行为要求不随库变**（清单第 8 行），
 * 故桥侧挂载前排队、岛挂载后按序回放（F1b），恢复与旧实现的能力等价。
 */
import { Toast, showToastOn } from '../../kit/react';

/** 命令式 manager：独立于 React 树，FeedbackIsland 的 Provider 接收它。 */
export const toastManager = Toast.createToastManager();

type ToastCall = [msg: string, actLabel?: string | null, cb?: (() => void) | null];

/** 挂载前排队（F1b）：保入队顺序，保 actionProps/cb，不在桥里截断（limit=1 由 Provider 收敛）。 */
const pending: ToastCall[] = [];
let mounted = false;
let pendingSeq = 0;

/** 与手写 ToastService.show 同形：msg + 可选动作（actLabel + cb）。返回 toast id。 */
export function toast(msg: string, actLabel?: string | null, cb?: (() => void) | null): string {
  if (!mounted) {
    pending.push([msg, actLabel, cb]);
    // 占位 id：保持返回 string 签名不变（调用点零改）；挂载前调用方无法用 id 提前关，
    // 现网 ~58 处调用均忽略返回值，不构成能力缺口。
    return `pending-toast-${++pendingSeq}`;
  }
  return showToastOn(toastManager, msg, actLabel, cb);
}

/**
 * 岛内哨兵在 Provider 订阅就绪后调：置 mounted 并按入队顺序逐条回放，然后清空。
 * 幂等：重复调只回放空队列。多条回放仍由 Provider limit={1} + data-limited 收敛「同时只 1 条」。
 */
export function flushPendingToasts(): void {
  mounted = true;
  const calls = pending.splice(0, pending.length);
  for (const [msg, actLabel, cb] of calls) {
    showToastOn(toastManager, msg, actLabel, cb);
  }
}

/** 岛卸载时调：回到排队态 —— 卸载期间的 toast 不丢，重新挂载后回放。 */
export function markToastUnmounted(): void {
  mounted = false;
}