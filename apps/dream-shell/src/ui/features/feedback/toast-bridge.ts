/**
 * F1 toast 桥（命令式岛，.ts 非 JSX —— 静态断言可用 blankComments 读文本）。
 *
 * app.js 的 ~58 处 toast(...) 调用点零改：同名薄壳 import 自这里。
 * 行为语义唯一来源 = kit/react/Toast 的 showToastOn（useToast 与本桥共用一份）；
 * 时长常量仍源手写 kit/toast.ts（保护件，不动）：动作 5.2s / 普通 2.6s。
 *
 * manager 命令式建（Base UI 1.10.0 原生支持「React 外 manager」，
 * ToastProvider 的 toastManager prop 接收）。注意 manager 是**纯事件总线**（无状态）：
 * 岛挂载前调 toast() 不抛但该条丢弃（Provider 挂载时才订阅）——
 * app.js 在启动区就 mountFeedback，~58 处真实调用全在用户交互期，不受影响。
 */
import { Toast, showToastOn } from '../../kit/react';

/** 命令式 manager：独立于 React 树，FeedbackIsland 的 Provider 接收它。 */
export const toastManager = Toast.createToastManager();

/** 与手写 ToastService.show 同形：msg + 可选动作（actLabel + cb）。返回 toast id。 */
export function toast(msg: string, actLabel?: string | null, cb?: (() => void) | null): string {
  return showToastOn(toastManager, msg, actLabel, cb);
}