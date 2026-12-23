/**
 * Base UI 的唯一直接进口（E6 阶段 1）。
 *
 * 门禁（check-arch ui-baseui-direct 的 except + eslint no-restricted-imports）
 * 只豁免本文件的**精确路径**；其余 ui 文件一律走 `kit/react` barrel。
 *
 * 形态（1.10.0 dist 实读核实，别凭印象改）：
 *  - dialog / alert-dialog / menu / popover / tabs / switch / toast / tooltip
 *    的子路径导出的是**命名空间对象**（`export * as X from './index.parts.mjs'`），
 *    用法 <Dialog.Root> / <Menu.Item>；
 *  - **ToggleGroup 与 Toggle 是单组件**（不是命名空间，写 ToggleGroup.Root 会 undefined）。
 *    ToggleGroup 只给一组 Toggle 提供共享状态，子项必须是 Toggle —— 所以比清单多
 *    第 10 条子路径 `@base-ui/react/toggle`（已报 lead 的偏差）。
 *  - AlertDialog.Root 的 props 已 Omit modal / disablePointerDismissal（不许传）；
 *    onOpenChange 第二参是 eventDetails 对象（reason 在其中），不是 string。
 */

export { Dialog } from '@base-ui/react/dialog';
export { AlertDialog } from '@base-ui/react/alert-dialog';
export { Menu } from '@base-ui/react/menu';
export { Popover } from '@base-ui/react/popover';
export { Tabs } from '@base-ui/react/tabs';
export { ToggleGroup } from '@base-ui/react/toggle-group';
export { Toggle } from '@base-ui/react/toggle';
export { Switch } from '@base-ui/react/switch';
export { Toast } from '@base-ui/react/toast';
export { Tooltip } from '@base-ui/react/tooltip';