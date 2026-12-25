/**
 * kit/Popover（React 薄封装，#4 选区工具条）。
 *
 * 关键默认：modal={false} —— 选区工具条**不抢焦点**、不圈定、不 inert 背景，
 * 正文选区与键盘操作照常。定位/间距交 Positioner（floating-ui 自动 flip/shift）。
 *
 * escClosable（F10，口径同 Menu/Dialog）：false = 否决 escape-key 触发的关闭，并
 * details.cancel() + details.allowPropagation() —— 否则原语会 preventDefault + stopPropagation
 * 把 Esc 吞在浮层里，document 上的 layerStack.closeTop() 收不到（「一次 Esc 关两层」）。
 * 仅受控用法生效；默认 true。
 */

import type { ComponentProps, ComponentPropsWithRef } from 'react';
import { Popover as Base } from './primitives';
import { mergeClass } from './class-names';

type BasePopoverRootProps = ComponentProps<typeof Base.Root>;

export interface PopoverRootProps extends Omit<BasePopoverRootProps, 'onOpenChange'> {
  onOpenChange?: BasePopoverRootProps['onOpenChange'];
  /** false = 否决 Esc 关闭且不吞事件（仅受控用法生效）。默认 true。 */
  escClosable?: boolean;
}

function PopoverRoot({ modal = false, escClosable = true, onOpenChange, ...rest }: PopoverRootProps) {
  const handle: BasePopoverRootProps['onOpenChange'] = (open, details) => {
    if (!open && details.reason === 'escape-key' && !escClosable) {
      details.cancel();
      details.allowPropagation();
      return;
    }
    onOpenChange?.(open, details);
  };
  return <Base.Root {...rest} modal={modal} onOpenChange={handle} />;
}

function PopoverPopup({ className, ...rest }: ComponentPropsWithRef<typeof Base.Popup>) {
  return <Base.Popup {...rest} className={mergeClass('ui-popover-popup', className)} />;
}

export const Popover = {
  Root: PopoverRoot,
  Trigger: Base.Trigger,
  Portal: Base.Portal,
  Positioner: Base.Positioner,
  Popup: PopoverPopup,
  Arrow: Base.Arrow,
  Close: Base.Close,
  Title: Base.Title,
  Description: Base.Description,
  Backdrop: Base.Backdrop,
};