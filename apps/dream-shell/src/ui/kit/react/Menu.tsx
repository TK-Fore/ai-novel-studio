/**
 * kit/Menu（React 薄封装，#6 ▾ 菜单 / #11 上下文菜单共用）。
 *
 * #11 裁决：两处都是「点 ⋯ 弹出」的**锚定菜单**，用 Menu 而非 ContextMenu。
 * 行为由原语给：初始焦点首项、↑↓ 循环、Esc 回焦 trigger、点外关闭。
 * ⚠ Menu.Popup 只有 finalFocus（没有 initialFocus —— 初始焦点由原语管，别覆写）。
 * 定位：Base UI Positioner 自带锚定；现网 fixed 坐标口径（services/anchor.placeMenu）
 * 在 feature 迁移时按白名单对账，这里不重复造定位。
 *
 * escClosable（F6，口径同 Dialog.tsx）：false = 否决 escape-key 触发的关闭，并
 * details.cancel() + allowPropagation() —— 否则原语会 preventDefault + stopPropagation
 * 把 Esc 吞在菜单里，document 上的 layerStack.closeTop() 收不到（「一次 Esc 关两层」）。
 * 仅受控用法生效；默认 true。
 */

import type { ComponentProps, RefObject } from 'react';
import { Menu as Base } from './primitives';
import { mergeClass } from './class-names';

export interface MenuRootProps extends Omit<ComponentProps<typeof Base.Root>, 'onOpenChange'> {
  onOpenChange?: (open: boolean, reason: string) => void;
  /** false = 否决 Esc 关闭（仅受控用法生效）。默认 true。 */
  escClosable?: boolean;
}

function MenuRoot({ escClosable = true, onOpenChange, ...rest }: MenuRootProps) {
  const handle: ComponentProps<typeof Base.Root>['onOpenChange'] = (open, details) => {
    if (!open && details.reason === 'escape-key' && !escClosable) {
      details.cancel();
      details.allowPropagation();
      return;
    }
    onOpenChange?.(open, details.reason);
  };
  return <Base.Root {...rest} onOpenChange={handle} />;
}

export interface MenuPopupProps extends ComponentProps<typeof Base.Popup> {
  /** 初始焦点目标（原语运行时支持，但 d.ts 漏声明；受控无 Trigger 打开时用来落首项）。 */
  initialFocus?: boolean | RefObject<HTMLElement | null> | (() => HTMLElement | null);
}

function MenuPopup({ className, ...rest }: MenuPopupProps) {
  return <Base.Popup {...rest} className={mergeClass('ui-menu-popup', className)} />;
}

function MenuItem({ className, ...rest }: ComponentProps<typeof Base.Item>) {
  return <Base.Item {...rest} className={mergeClass('ui-menu-item', className)} />;
}

export const Menu = {
  Root: MenuRoot,
  Trigger: Base.Trigger,
  Portal: Base.Portal,
  Positioner: Base.Positioner,
  Popup: MenuPopup,
  Item: MenuItem,
  CheckboxItem: Base.CheckboxItem,
  CheckboxItemIndicator: Base.CheckboxItemIndicator,
  RadioGroup: Base.RadioGroup,
  RadioItem: Base.RadioItem,
  RadioItemIndicator: Base.RadioItemIndicator,
  Separator: Base.Separator,
  Group: Base.Group,
  GroupLabel: Base.GroupLabel,
  Arrow: Base.Arrow,
  Backdrop: Base.Backdrop,
};