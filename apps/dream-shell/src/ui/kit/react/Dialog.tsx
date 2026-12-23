/**
 * kit/Dialog（React 薄封装，#8 弹层 ×4 / #2 抽屉窄屏态共用）。
 *
 * 只加两件事，其余原样透传：
 *  1. Root 的 onOpenChange 第二参从 eventDetails 对象摊平成 reason 字符串
 *     （Host/feature 不需要整个 details；要原始对象请直接走 primitives）；
 *  2. escClosable=false 时否决 escape-key 触发的关闭（默认 true）。
 *     ⚠ 否决只对**受控**用法生效（open 由调用方持有）；非受控时 Base UI 内部
 *     状态仍会关 —— 需要硬禁 Esc 的场景必须受控。
 *     ⚠ F3 实测补的两句（Esc 单一权威）：只 return 不够 —— 原语在 onOpenChange 之后
 *     仍会 event.preventDefault() + stopPropagation()（useDismiss.mjs closeOnEscapeKeyDown），
 *     把 Esc 吞在弹层里，layerStack 的 document keydown（Esc → closeTop()）收不到 →
 *     「一次 Esc 关两层」（trash 90 + export 70 同开时 app.js 先关 trash，原语再关 export）
 *     或「priority 被绕过」。故这里连同 details.cancel() + details.allowPropagation()：
 *     原语不关、不吞事件，Esc 唯一权威仍是 layerStack.closeTop()（M4 顺序表）。
 *
 * 焦点圈定/归还走 Base UI 默认（modal=true：trap-focus；Popup 的 initialFocus/
 * finalFocus 默认 = 首个 tabbable / trigger），白名单 #1 的默认行为即满足，不覆写。
 * 面板壳布局仍是我们的 CSS（.modal-panel），这里只挂 kit 基类。
 */

import type { ComponentProps } from 'react';
import { Dialog as Base } from './primitives';
import { mergeClass } from './class-names';

export interface DialogRootProps extends Omit<ComponentProps<typeof Base.Root>, 'onOpenChange'> {
  onOpenChange?: (open: boolean, reason: string) => void;
  /** false = 否决 Esc 关闭（仅受控用法生效）。默认 true。 */
  escClosable?: boolean;
}

function DialogRoot({ escClosable = true, onOpenChange, ...rest }: DialogRootProps) {
  const handle: ComponentProps<typeof Base.Root>['onOpenChange'] = (open, details) => {
    if (!open && details.reason === 'escape-key' && !escClosable) {
      // cancel + allowPropagation：原语不改状态，也不 preventDefault/stopPropagation
      //（否则 Esc 被吞、layerStack.closeTop() 收不到 —— 见文件头 F3 实测）。
      details.cancel();
      details.allowPropagation();
      return;
    }
    onOpenChange?.(open, details.reason);
  };
  return <Base.Root {...rest} onOpenChange={handle} />;
}

function DialogBackdrop({ className, ...rest }: ComponentProps<typeof Base.Backdrop>) {
  return <Base.Backdrop {...rest} className={mergeClass('ui-dialog-backdrop', className)} />;
}

function DialogPopup({ className, ...rest }: ComponentProps<typeof Base.Popup>) {
  return <Base.Popup {...rest} className={mergeClass('ui-dialog-popup', className)} />;
}

export const Dialog = {
  Root: DialogRoot,
  Trigger: Base.Trigger,
  Portal: Base.Portal,
  Backdrop: DialogBackdrop,
  Popup: DialogPopup,
  Close: Base.Close,
  Title: Base.Title,
  Description: Base.Description,
  Viewport: Base.Viewport,
};