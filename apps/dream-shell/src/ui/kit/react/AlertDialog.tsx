/**
 * kit/AlertDialog（React 薄封装，#12 输入/确认对话框）。
 *
 * AlertDialog.Root 的 props 已被 Base UI Omit 掉 modal / disablePointerDismissal
 * —— **不许传**（类型上就传不进去）：alert 语义天然模态、点 backdrop 不关，
 * 必须显式选一个动作。Esc 取消 / Enter 提交 / 焦点回触发点由原语默认给。
 *
 * 与 Dialog 同款的两件薄事：onOpenChange 摊平 reason；escClosable（默认 true）。
 */

import type { ComponentProps } from 'react';
import { AlertDialog as Base } from './primitives';
import { mergeClass } from './class-names';

export interface AlertDialogRootProps extends Omit<ComponentProps<typeof Base.Root>, 'onOpenChange'> {
  onOpenChange?: (open: boolean, reason: string) => void;
  /** false = 否决 Esc 关闭（仅受控用法生效）。默认 true。 */
  escClosable?: boolean;
}

function AlertDialogRoot({ escClosable = true, onOpenChange, ...rest }: AlertDialogRootProps) {
  const handle: ComponentProps<typeof Base.Root>['onOpenChange'] = (open, details) => {
    if (!open && details.reason === 'escape-key' && !escClosable) {
      // 否决 Esc：原语在 cancel 之前已 setOpen(false)，且未 cancel 时会
      // preventDefault + stopPropagation 把 Esc 吞掉（连 layerStack 都收不到）。
      // cancel 让它回滚到 open，allowPropagation 把 Esc 放回文档流。
      details.cancel();
      details.allowPropagation();
      return;
    }
    onOpenChange?.(open, details.reason);
  };
  return <Base.Root {...rest} onOpenChange={handle} />;
}

function AlertDialogBackdrop({ className, ...rest }: ComponentProps<typeof Base.Backdrop>) {
  return <Base.Backdrop {...rest} className={mergeClass('ui-dialog-backdrop', className)} />;
}

function AlertDialogPopup({ className, ...rest }: ComponentProps<typeof Base.Popup>) {
  return <Base.Popup {...rest} className={mergeClass('ui-dialog-popup', className)} />;
}

export const AlertDialog = {
  Root: AlertDialogRoot,
  Trigger: Base.Trigger,
  Portal: Base.Portal,
  Backdrop: AlertDialogBackdrop,
  Popup: AlertDialogPopup,
  Close: Base.Close,
  Title: Base.Title,
  Description: Base.Description,
  Viewport: Base.Viewport,
};