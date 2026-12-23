/**
 * F4 错误日志弹层岛（#8 弹层 ×4 的第 3 块；照 F3 ExportIsland 样板）。
 *
 * 结构：HostedDialog(host, id='log', escClosable={false}) → Dialog.Portal > Dialog.Backdrop(.modal-backdrop)
 * + Dialog.Viewport(.modal) > Dialog.Popup(.modal-panel)。旧类名/结构逐字照搬（.modal-head / .modal-body /
 * .modal-foot.log-foot / .log-list / .log-item / .log-head / .log-time / .log-scope / .log-msg /
 * .log-detail / #logMeta / #logCopyBtn / #logClearBtn）。
 * 文本一律 React 文本节点（绝不 dangerouslySetInnerHTML —— 错误文案来自外部接口）。
 *
 * 业务操作（clipboard / showSheet 确认 / clearErrorLog）都在 app.js：经 actions 注入。
 * Esc 单一权威：escClosable={false}（layerStack.closeTop()，log 80）。
 */

import { createRoot, type Root } from 'react-dom/client';
import { useSyncExternalStore } from 'react';
import { Button, Dialog, EmptyState, HostedDialog, type ReactDialogHost } from '../../kit/react';
import { formatLogTime, getLog, logMetaText, subscribeLog } from './log-store';

export interface LogActions {
  /** 点「复制全部」：旧 getErrorLogText + clipboard + 三路 toast（文案在 app.js）。 */
  copy(): void;
  /** 点「清空日志」：旧 showSheet 确认 → clearErrorLog + 同步快照 + toast。 */
  clear(): void;
}

export function LogIsland({ host, actions }: { host: ReactDialogHost; actions: LogActions }) {
  const list = useSyncExternalStore(subscribeLog, getLog);
  const n = list.length;

  return (
    <HostedDialog host={host} id="log" escClosable={false}>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Viewport className="modal">
          <Dialog.Popup className="modal-panel" aria-modal="true">
            <header className="modal-head">
              <Dialog.Title>错误日志</Dialog.Title>
              <span className="grow" />
              <Dialog.Close type="button" className="icon-btn" aria-label="关闭错误日志">
                ×
              </Dialog.Close>
            </header>
            <div className="modal-body">
              {n > 0 ? (
                <ul className="log-list" id="logList">
                  {list.map((e, i) => (
                    <li key={e.t + ':' + i} className="log-item">
                      <div className="log-head">
                        <time className="log-time">{formatLogTime(e.t)}</time>
                        <span className="log-scope">{e.scope}</span>
                      </div>
                      <div className="log-msg">{e.message}</div>
                      {e.detail ? <pre className="log-detail">{String(e.detail)}</pre> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState className="log-empty" title="暂无错误日志" />
              )}
            </div>
            <footer className="modal-foot log-foot">
              <span className="meta" id="logMeta">
                {logMetaText(n)}
              </span>
              <Button variant="ghost" id="logCopyBtn" disabled={n === 0} onClick={() => actions.copy()}>
                复制全部
              </Button>
              <Button variant="ghost" danger id="logClearBtn" disabled={n === 0} onClick={() => actions.clear()}>
                清空日志
              </Button>
            </footer>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </HostedDialog>
  );
}

/** app.js 启动时调一次；容器缺失退化 no-op。host 由 app.js 建（与 logDlg 同一个）。 */
export function mountLog(container: HTMLElement | null, deps: { host: ReactDialogHost; actions: LogActions }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<LogIsland host={deps.host} actions={deps.actions} />);
  return root;
}