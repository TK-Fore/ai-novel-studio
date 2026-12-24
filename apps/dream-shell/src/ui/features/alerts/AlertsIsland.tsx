/**
 * F5 对话框岛（#12：输入 / 确认 / 书架回收站 / 软件更新，4 个迁 Base UI AlertDialog）。
 *
 * 单 root 挂 #reactAlerts，里面 4 个独立 HostedAlertDialog（开合真源仍是 app.js 建的
 * createReactDialogHost(layerStack) → host.store；**四个都不带 layer**，不进 layerStack）。
 *
 * 结构：HostedAlertDialog → AlertDialog.Portal > AlertDialog.Backdrop(.alert-backdrop)
 *      + AlertDialog.Viewport(.alert-viewport) > AlertDialog.Popup(.alert-panel, aria-modal="true")。
 *  - role="alertdialog" 与 aria-labelledby / aria-describedby 原语给；**aria-modal 原语不给 → 显式补**；
 *  - 无 backdrop 关（AlertDialog 原语固有：disablePointerDismissal 恒真；旧 shelfTrash/update 的
 *    「点 backdrop 关」随迁移取消）；
 *  - Esc：input 对话框默认可关（取消）；confirm / shelfTrash / update 传 escClosable={false}
 *    → 关不掉且不吞 Esc（cancel + allowPropagation），document 上的 layerStack.closeTop() 照常收得到；
 *  - 初始焦点：input → 输入框（并全选）；confirm → 确定按钮；update → 主按钮（可用时，禁用则回默认）；
 *    shelfTrash → 原语默认（首个可聚焦）；关闭后焦点回打开前的元素（原语 FloatingFocusManager）。
 *  - 业务（cb、worksStore、updater、toast）全在 app.js —— 经 actions 注入；文本一律 React 文本节点。
 */

import { createRoot, type Root } from 'react-dom/client';
import { useRef, type CSSProperties, type KeyboardEvent } from 'react';
import { AlertDialog, Button, EmptyState, Field, HostedAlertDialog, type ReactDialogHost } from '../../kit/react';
import { coverVars } from '../shelf/cover';
import { shelfTrashSub, useAlerts, type ShelfTrashEntry } from './alert-store';

export interface AlertsActions {
  /** 输入框点确定 / Enter：value 已 trim 且非空。 */
  inputOk(value: string): void;
  /** 确认框点确定。 */
  confirmOk(): void;
  /** 更新弹层点主按钮（旧 applyUpdate：检查 / 安装 / 关闭三态由 app.js 判）。 */
  updatePrimary(): void;
  /** 书架回收站点「恢复」：旧 restoreBook(id)。 */
  trashRestore(id: string): void;
  /** 书架回收站点「彻底删除」：旧 purgeShelfTrash(id)（内部再弹 confirm）。 */
  trashPurge(id: string): void;
  /** 书架回收站点「清空回收站」：旧 emptyShelfTrash()（内部再弹 confirm）。 */
  trashEmpty(): void;
}

interface AlertProps {
  host: ReactDialogHost;
  actions: AlertsActions;
}

function AlertShell({ children }: { children: React.ReactNode }) {
  return (
    <>
      <AlertDialog.Backdrop className="alert-backdrop" />
      <AlertDialog.Viewport className="alert-viewport">{children}</AlertDialog.Viewport>
    </>
  );
}

/* ---------------- 输入（重命名 / 新建作品） ---------------- */

function InputAlert({ host, actions }: AlertProps) {
  const snapshot = useAlerts((s) => s.input);
  const fieldRef = useRef<HTMLInputElement>(null);

  const submit = (): void => {
    const el = fieldRef.current;
    const value = (el ? el.value : '').trim();
    if (!value) {
      // 旧 commitInputDlg：trim 空 → 不提交，焦点回输入框
      el?.focus();
      return;
    }
    actions.inputOk(value);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  };

  return (
    <HostedAlertDialog host={host} id="input">
      <AlertDialog.Portal>
        <AlertShell>
          <AlertDialog.Popup className="alert-panel" aria-modal="true" initialFocus={fieldRef}>
            <AlertDialog.Title>{snapshot.title}</AlertDialog.Title>
            <AlertDialog.Description className="alert-desc">{snapshot.desc}</AlertDialog.Description>
            <Field
              ref={fieldRef}
              label="输入内容"
              hideLabel
              className="alert-field"
              defaultValue={snapshot.value}
              autoComplete="off"
              spellCheck={false}
              onKeyDown={onKeyDown}
              onFocus={(e) => {
                // 旧 openInputDlg：focus + select 全选初始值
                try {
                  e.currentTarget.select();
                } catch {
                  /* jsdom 无选区时忽略 */
                }
              }}
            />
            <div className="alert-acts">
              <AlertDialog.Close type="button" className="btn-ghost">
                取消
              </AlertDialog.Close>
              <Button onClick={submit}>确定</Button>
            </div>
          </AlertDialog.Popup>
        </AlertShell>
      </AlertDialog.Portal>
    </HostedAlertDialog>
  );
}

/* ---------------- 确认（移入回收站 / 彻底删除 / 清空） ---------------- */

function ConfirmAlert({ host, actions }: AlertProps) {
  const snapshot = useAlerts((s) => s.confirm);
  const okRef = useRef<HTMLButtonElement>(null);

  return (
    <HostedAlertDialog host={host} id="confirm" escClosable={false}>
      <AlertDialog.Portal>
        <AlertShell>
          <AlertDialog.Popup className="alert-panel" aria-modal="true" initialFocus={okRef}>
            <AlertDialog.Title>{snapshot.title}</AlertDialog.Title>
            <AlertDialog.Description className="alert-desc">{snapshot.desc}</AlertDialog.Description>
            <div className="alert-acts">
              <AlertDialog.Close type="button" className="btn-ghost">
                取消
              </AlertDialog.Close>
              <Button ref={okRef} onClick={() => actions.confirmOk()}>
                确定
              </Button>
            </div>
          </AlertDialog.Popup>
        </AlertShell>
      </AlertDialog.Portal>
    </HostedAlertDialog>
  );
}

/* ---------------- 书架回收站 ---------------- */

function ShelfTrashRow({ entry, actions }: { entry: ShelfTrashEntry; actions: AlertsActions }) {
  const swatchStyle = coverVars(entry.id) as CSSProperties;
  return (
    <li className="shelf-trash-item" data-shelf-trash-id={entry.id}>
      <i className="shelf-trash-swatch" style={swatchStyle} />
      <div className="shelf-trash-info">
        <div className="shelf-trash-title">{entry.name}</div>
        <div className="shelf-trash-sub">{shelfTrashSub(entry)}</div>
      </div>
      <div className="shelf-trash-ops">
        <button type="button" onClick={() => actions.trashRestore(entry.id)}>
          恢复
        </button>
        <button type="button" className="is-danger" onClick={() => actions.trashPurge(entry.id)}>
          彻底删除
        </button>
      </div>
    </li>
  );
}

function ShelfTrashAlert({ host, actions }: AlertProps) {
  const list = useAlerts((s) => s.shelfTrash);

  return (
    <HostedAlertDialog host={host} id="shelfTrash" escClosable={false}>
      <AlertDialog.Portal>
        <AlertShell>
          <AlertDialog.Popup className="alert-panel alert-panel-wide" aria-modal="true">
            <header className="alert-head">
              <AlertDialog.Title>回收站</AlertDialog.Title>
              <AlertDialog.Close type="button" className="icon-btn" aria-label="关闭回收站">
                ×
              </AlertDialog.Close>
            </header>
            <AlertDialog.Description className="alert-desc">
              删除的作品会先放在这里，可随时恢复或彻底删除。
            </AlertDialog.Description>
            {list.length > 0 ? (
              <ul className="shelf-trash-list">
                {list.map((entry) => (
                  <ShelfTrashRow key={entry.id} entry={entry} actions={actions} />
                ))}
              </ul>
            ) : (
              <EmptyState className="alert-empty" title="回收站是空的。" />
            )}
            <div className="alert-acts alert-acts-split">
              <Button variant="ghost" danger onClick={() => actions.trashEmpty()}>
                清空回收站
              </Button>
              <AlertDialog.Close type="button" className="btn-ghost">
                完成
              </AlertDialog.Close>
            </div>
          </AlertDialog.Popup>
        </AlertShell>
      </AlertDialog.Portal>
    </HostedAlertDialog>
  );
}

/* ---------------- 软件更新 ---------------- */

function UpdateAlert({ host, actions }: AlertProps) {
  const view = useAlerts((s) => s.update);
  const primaryRef = useRef<HTMLButtonElement>(null);

  return (
    <HostedAlertDialog host={host} id="update" escClosable={false}>
      <AlertDialog.Portal>
        <AlertShell>
          <AlertDialog.Popup
            className="alert-panel"
            aria-modal="true"
            initialFocus={() => {
              // 旧 openUpdateDlg：focus 主按钮；主按钮 disabled 时焦点不可落 → 回原语默认
              const btn = primaryRef.current;
              return btn && !btn.disabled ? btn : null;
            }}
          >
            <header className="alert-head">
              <AlertDialog.Title>软件更新</AlertDialog.Title>
              <AlertDialog.Close type="button" className="icon-btn" aria-label="关闭">
                ×
              </AlertDialog.Close>
            </header>
            {view ? (
              <>
                <AlertDialog.Description className="alert-desc">{view.desc}</AlertDialog.Description>
                <div className="update-meta">
                  {view.meta.map((row, i) => (
                    <div key={i}>{row[0] + '：' + row[1]}</div>
                  ))}
                  {view.notes ? (
                    <div className="update-notes">
                      <b>更新内容</b>
                      {/* release notes 来自外部（GitHub）：按纯文本逐行渲染，绝不拼 HTML */}
                      {view.notes.split(/\r?\n/).map((line, i) => (
                        <div key={i} className="update-notes-line">
                          {line}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="alert-acts">
                  <AlertDialog.Close type="button" className="btn-ghost">
                    {view.secondaryLabel}
                  </AlertDialog.Close>
                  <Button ref={primaryRef} disabled={!view.primaryEnabled} onClick={() => actions.updatePrimary()}>
                    {view.primaryLabel}
                  </Button>
                </div>
              </>
            ) : null}
          </AlertDialog.Popup>
        </AlertShell>
      </AlertDialog.Portal>
    </HostedAlertDialog>
  );
}

/* ---------------- 岛根 ---------------- */

export function AlertsIsland({ host, actions }: { host: ReactDialogHost; actions: AlertsActions }) {
  return (
    <>
      <InputAlert host={host} actions={actions} />
      <ConfirmAlert host={host} actions={actions} />
      <ShelfTrashAlert host={host} actions={actions} />
      <UpdateAlert host={host} actions={actions} />
    </>
  );
}

/** app.js 启动时调一次；容器缺失退化 no-op。host 由 app.js 建（4 个 handle 都在它上面注册）。 */
export function mountAlerts(
  container: HTMLElement | null,
  deps: { host: ReactDialogHost; actions: AlertsActions },
): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<AlertsIsland host={deps.host} actions={deps.actions} />);
  return root;
}