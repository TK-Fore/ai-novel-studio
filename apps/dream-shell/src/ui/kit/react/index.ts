/**
 * kit/react barrel：feature 的唯一组件入口（相对路径 import，不造 @/ 别名）。
 *
 * 20 件 = 9 原语薄封装 + 1 预设（Sheet）+ 2 Host + 8 自建展示件（F8 起含 TipButton）。
 * primitives.ts 不在 barrel 里 re-export —— Base UI 命名空间不外溢给 feature。
 * kit.css 由这里带入（组件样式归 kit/kit.css；shell.css 顶部 tokens @import 不动）。
 */

import '../kit.css';

export { Dialog, type DialogRootProps } from './Dialog';
export { AlertDialog, type AlertDialogRootProps } from './AlertDialog';
export { Menu, type MenuRootProps } from './Menu';
export { Popover, type PopoverRootProps } from './Popover';
export { Tabs } from './Tabs';
export { ToggleGroup, Toggle, type ToggleGroupProps, type ToggleProps } from './ToggleGroup';
export { Switch } from './Switch';
export { Toast, useToast, showToastOn, type ToastProviderProps, type ToastManager } from './Toast';
export { Tooltip, TOOLTIP_DELAY_MS } from './Tooltip';
export { Sheet } from './Sheet';
export {
  createReactDialogHost,
  HostedDialog,
  HostedAlertDialog,
  type HostedAlertDialogProps,
  type ReactDialogHost,
  type HostDialogHandle,
  type HostedDialogSpec,
  type HostedDialogProps,
  type HostStack,
  type HostChangeReason,
} from './DialogHost';
export {
  createReactMenuHost,
  HostedMenu,
  type ReactMenuHost,
  type MenuHostStack,
  type HostedMenuProps,
} from './MenuHost';
export { Button, type ButtonProps } from './Button';
export { IconButton, type IconButtonProps } from './IconButton';
export { SwitchRow, type SwitchRowProps } from './SwitchRow';
export { Field, type FieldProps } from './Field';
export { EmptyState, type EmptyStateProps } from './EmptyState';
export { Meter, type MeterProps } from './Meter';
export { Kbd, type KbdProps } from './Kbd';
export { TipButton, TipSpan, useHoverCapable, tipId, type TipButtonProps, type TipSpanProps } from './TipButton';