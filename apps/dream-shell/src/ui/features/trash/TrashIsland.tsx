/**
 * F4 回收站弹层岛（#8 弹层 ×4 的第 2 块；照 F3 ExportIsland 样板）。
 *
 * 结构：HostedDialog(host, id='trash', escClosable={false}) → Dialog.Portal > Dialog.Backdrop(.modal-backdrop)
 * + Dialog.Viewport(.modal) > Dialog.Popup(.modal-panel)。旧类名/结构逐字照搬（.modal-head / .modal-body /
 * .modal-foot / .trash-list / .trash-item* / #trashMeta / #trashEmptyBtn），shell.css 的规则照旧命中。
 *
 * 开合真源在 host.store（app.js 建 trashHost 并 register layer:'trash'）；业务操作（恢复/彻底删除/清空）
 * 仍在 app.js —— 经 actions 回调注入，岛只负责「点了哪个 id / entry」。
 * Esc 单一权威：escClosable={false} → Dialog.Root 分支 cancel+allowPropagation → 冒泡回 document 由
 * layerStack.closeTop() 按 M4 prio 表关（trash 90 > log 80 > export 70）。
 *
 * 空态用 kit 的 EmptyState（#17 自建件，文案/结构由它给；.ui-empty.trash-empty 在 shell.css 适配回旧观感）。
 */

import { createRoot, type Root } from 'react-dom/client';
import { useSyncExternalStore } from 'react';
import { Button, Dialog, EmptyState, HostedDialog, type ReactDialogHost } from '../../kit/react';
import {
  getTrash,
  subscribeTrash,
  trashItemMeta,
  trashItemTitle,
  trashMetaText,
  type TrashEntryLike,
} from './trash-store';

export interface TrashActions {
  /** 点「恢复」：旧 restoreTrash(id)。 */
  restore(id: string): void;
  /** 点「彻底删除」：旧 confirmPurgeTrash(entry)（带确认 sheet 后 purgeTrash）。 */
  purge(entry: TrashEntryLike): void;
  /** 点「清空回收站」：旧 trashEmptyBtn 的确认 sheet（带确认后 emptyTrash）。 */
  empty(): void;
}

export function TrashIsland({ host, actions }: { host: ReactDialogHost; actions: TrashActions }) {
  const list = useSyncExternalStore(subscribeTrash, getTrash);
  const n = list.length;

  return (
    <HostedDialog host={host} id="trash" escClosable={false}>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Viewport className="modal">
          <Dialog.Popup className="modal-panel" aria-modal="true">
            <header className="modal-head">
              <Dialog.Title>回收站</Dialog.Title>
              <span className="grow" />
              <Dialog.Close type="button" className="icon-btn" aria-label="关闭回收站">
                ×
              </Dialog.Close>
            </header>
            <div className="modal-body">
              {n > 0 ? (
                <ul className="trash-list" id="trashList">
                  {list.map((e) => (
                    <li key={e.id} className="trash-item" data-trash-id={e.id}>
                      <div className="trash-item-main">
                        <div className="trash-item-title">{trashItemTitle(e)}</div>
                        <div className="trash-item-meta">{trashItemMeta(e)}</div>
                      </div>
                      <div className="trash-item-acts">
                        <button type="button" className="mini-btn" onClick={() => actions.restore(e.id)}>
                          恢复
                        </button>
                        <button type="button" className="mini-btn is-danger" onClick={() => actions.purge(e)}>
                          彻底删除
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState className="trash-empty" title="回收站是空的" />
              )}
            </div>
            <footer className="modal-foot">
              <span className="meta" id="trashMeta">
                {trashMetaText(n)}
              </span>
              <Button variant="ghost" danger id="trashEmptyBtn" disabled={n === 0} onClick={() => actions.empty()}>
                清空回收站
              </Button>
            </footer>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </HostedDialog>
  );
}

/** app.js 启动时调一次；容器缺失退化 no-op。host 由 app.js 建（与 trashDlg 同一个）。 */
export function mountTrash(
  container: HTMLElement | null,
  deps: { host: ReactDialogHost; actions: TrashActions },
): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<TrashIsland host={deps.host} actions={deps.actions} />);
  return root;
}