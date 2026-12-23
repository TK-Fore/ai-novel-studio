/**
 * kit/Toast（React 薄封装，#9）。
 *
 * 现网口径（手写 kit/toast.ts 的常量直接复用，不另抄数字）：
 *  - 同时只 1 条：Provider limit 钉死 1。Base UI 超限**不删除**旧条而是标
 *    data-limited → kit.css 把它 display:none，视觉上仍只 1 条；
 *  - 带动作 5.2s（TOAST_MS_ACTION）/ 无动作 2.6s（TOAST_MS_PLAIN）；
 *  - 点动作 → 先关再回调，回调抛错不卡 toast（与手写 createToast 一致）；
 *  - 不抢焦点（role=status / aria-live=polite 由原语给）。
 *
 * ⚠ #ghostLive 保留独立播报：ghost 状态走 #ghostLive，操作结果走 toast，
 * 不重复播报 —— 本件不碰 #ghostLive。
 */

import { useCallback, type ComponentProps } from 'react';
import { Toast as Base } from './primitives';
import { mergeClass } from './class-names';
import { TOAST_MS_ACTION, TOAST_MS_PLAIN } from '../toast';

export interface ToastProviderProps extends Omit<ComponentProps<typeof Base.Provider>, 'limit'> {
  /** 无动作 toast 的默认时长；单条 add 可覆写。默认 2.6s。 */
  timeout?: number;
}

function ToastProvider({ timeout = TOAST_MS_PLAIN, ...rest }: ToastProviderProps) {
  return <Base.Provider {...rest} limit={1} timeout={timeout} />;
}

function ToastViewport({ className, ...rest }: ComponentProps<typeof Base.Viewport>) {
  return <Base.Viewport {...rest} className={mergeClass('ui-toast-viewport', className)} />;
}

function ToastRoot({ className, ...rest }: ComponentProps<typeof Base.Root>) {
  return <Base.Root {...rest} className={mergeClass('ui-toast', className)} />;
}

/** createToastManager() 的返回形态：命令式 manager，可在 React 外使用（F1 桥）。 */
export type ToastManager = ReturnType<typeof Base.createToastManager>;

/**
 * 弹一条的纯函数语义（与手写 ToastService.show 同形）：msg + 可选动作。
 * useToast（React 内）与 feedback/toast-bridge（React 外）共用这一份，不抄两遍。
 * 返回 toast id（可提前 close）。
 */
export function showToastOn(
  manager: Pick<ToastManager, 'add' | 'close'>,
  msg: string,
  actLabel?: string | null,
  cb?: (() => void) | null,
): string {
  const withAction = !!actLabel && !!cb;
  let id = '';
  id = manager.add({
    title: msg,
    timeout: withAction ? TOAST_MS_ACTION : TOAST_MS_PLAIN,
    actionProps: withAction
      ? {
          children: actLabel,
          onClick: () => {
            manager.close(id); // 先关
            try {
              cb?.();
            } catch {
              /* 回调的锅不甩给 toast（已关） */
            }
          },
        }
      : undefined,
  });
  return id;
}

/** 弹一条（React 内）。必须在 <Toast.Provider> 内使用。 */
export function useToast() {
  const manager = Base.useToastManager();
  const show = useCallback(
    (msg: string, actLabel?: string | null, cb?: (() => void) | null): string =>
      showToastOn(manager, msg, actLabel, cb),
    [manager],
  );
  return { show, close: manager.close, toasts: manager.toasts };
}

export const Toast = {
  Provider: ToastProvider,
  Viewport: ToastViewport,
  Root: ToastRoot,
  Content: Base.Content,
  Title: Base.Title,
  Description: Base.Description,
  Action: Base.Action,
  Close: Base.Close,
  Portal: Base.Portal,
  /** 命令式 manager（React 外可用）：F1 toast-bridge 用它，Provider toastManager prop 接收。 */
  createToastManager: Base.createToastManager,
};