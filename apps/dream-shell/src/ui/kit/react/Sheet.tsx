/**
 * kit/Sheet（#3 底部 sheet）—— **Dialog 的预设，不是独立原语**。
 *
 * 62dvh + 自写抓杆 + overscroll-contain 全在 kit.css / 本文件；**不引 vaul**
 * （README 自标 unmaintained，门禁 ui-other-kit-lib 也拒）。
 * Esc 关最上（M4 栈序）/ 焦点圈定由 Dialog（Base UI）给；抓杆拖动的高度上限
 * 用 --vvh（services/viewport 的真源），这里只留 CSS 钩子。
 */

import type { ComponentProps } from 'react';
import { Dialog } from './Dialog';
import { mergeClass } from './class-names';

function SheetPopup({ className, children, ...rest }: ComponentProps<typeof Dialog.Popup>) {
  return (
    <Dialog.Popup {...rest} className={mergeClass('ui-sheet-popup', className)}>
      <div className="ui-sheet-grabber" aria-hidden="true">
        <span />
      </div>
      {children}
    </Dialog.Popup>
  );
}

export const Sheet = {
  Root: Dialog.Root,
  Trigger: Dialog.Trigger,
  Portal: Dialog.Portal,
  Backdrop: Dialog.Backdrop,
  Popup: SheetPopup,
  Close: Dialog.Close,
  Title: Dialog.Title,
  Description: Dialog.Description,
};