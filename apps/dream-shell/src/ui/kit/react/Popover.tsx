/**
 * kit/Popover（React 薄封装，#4 选区工具条）。
 *
 * 关键默认：modal={false} —— 选区工具条**不抢焦点**、不圈定、不 inert 背景，
 * 正文选区与键盘操作照常。定位/间距由 Positioner + services/anchor 口径对账。
 */

import type { ComponentProps } from 'react';
import { Popover as Base } from './primitives';
import { mergeClass } from './class-names';

export type PopoverRootProps = ComponentProps<typeof Base.Root>;

function PopoverRoot({ modal = false, ...rest }: PopoverRootProps) {
  return <Base.Root {...rest} modal={modal} />;
}

function PopoverPopup({ className, ...rest }: ComponentProps<typeof Base.Popup>) {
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