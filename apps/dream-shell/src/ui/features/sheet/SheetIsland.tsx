/**
 * F7 底部操作 sheet 岛（#3：旧 `.action-sheet` / `#actionSheet` → kit/Sheet = Dialog 预设）。
 *
 * 结构：HostedDialog(host, id='sheet', escClosable={false}) → Sheet.Portal
 *      > Sheet.Backdrop(.ui-dialog-backdrop.sheet-backdrop) + Sheet.Popup(.ui-sheet-popup.sheet-panel)。
 *  - 抓杆 / 62dvh / overscroll-contain 由 kit/Sheet（Kit.css）给；
 *  - 开合真源在 app.js 的 sheetHost（createReactDialogHost(layerStack) → layer:'sheet'，prio 100）；
 *  - Esc 单一权威：escClosable={false} → cancel + allowPropagation，document 的 layerStack.closeTop()
 *    按 M4 表关（sheet 100 仅次于 xmore 110）；backdrop / 取消走原语关闭（host.close）；
 *  - 条目点击 → actions.pick(index)：app.js 关 sheet 后 70ms 再执行旧 onPick（节拍不变）；
 *  - 文案一律 React 文本节点；.sheet-title / .sheet-list / .sheet-item / .sheet-sub / .sheet-cancel
 *    布局在 shell.css（开合与旧 .action-* 视觉对等）。
 */

import { createRoot, type Root } from 'react-dom/client';
import { HostedDialog, Sheet, type ReactDialogHost } from '../../kit/react';
import { useSheet } from './sheet-store';

export interface SheetActions {
  /** 点中第 index 项：app.js 关 sheet + 70ms 后执行该项 onPick（旧 showSheet 行为）。 */
  pick(index: number): void;
}

export function SheetIsland({ host, actions }: { host: ReactDialogHost; actions: SheetActions }) {
  const title = useSheet((s) => s.title);
  const items = useSheet((s) => s.items);

  return (
    <HostedDialog host={host} id="sheet" escClosable={false}>
      <Sheet.Portal>
        <Sheet.Backdrop className="sheet-backdrop" />
        <Sheet.Popup className="sheet-panel" aria-modal="true" aria-label={title ? undefined : '操作'}>
          {title ? <Sheet.Title className="sheet-title">{title}</Sheet.Title> : null}
          <div className="sheet-list">
            {items.map((it, i) => (
              <button
                key={i}
                type="button"
                className={'sheet-item' + (it.danger ? ' is-danger' : '')}
                onClick={() => actions.pick(i)}
              >
                <span>{it.label}</span>
                {it.sub ? <span className="sheet-sub">{it.sub}</span> : null}
              </button>
            ))}
          </div>
          <Sheet.Close type="button" className="sheet-cancel">
            取消
          </Sheet.Close>
        </Sheet.Popup>
      </Sheet.Portal>
    </HostedDialog>
  );
}

/** app.js 启动时调一次；容器缺失退化 no-op。host 由 app.js 建（与 sheetDlg 同一个）。 */
export function mountSheet(
  container: HTMLElement | null,
  deps: { host: ReactDialogHost; actions: SheetActions },
): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<SheetIsland host={deps.host} actions={deps.actions} />);
  return root;
}