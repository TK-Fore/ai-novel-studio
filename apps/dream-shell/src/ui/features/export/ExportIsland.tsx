/**
 * F3 导出弹层岛（React DialogHost 样板；#8 弹层 ×4 的第一块）。
 *
 * 结构：`HostedDialog`（kit/react，受控绑定 app.js 的 host）→ `Dialog.Portal`（默认挂 body）
 * → `Dialog.Backdrop`（.modal-backdrop）+ `Dialog.Viewport`（.modal，旧布局类名照搬）
 * → `Dialog.Popup`（.modal-panel.wide）。
 * 开合真源在 host.store（app.js 建 host 并 register；openExport/closeExport 调 handle）；
 * DOM/焦点圈定/滚动无关的关闭行为交 Base UI 原语（Esc / backdrop / Close 按钮）。
 *
 * 与旧 index.html 的等价点（逐条对照，别再发明新文案）：
 *  - 全部旧类名/结构保留：.modal-head / .modal-body.export-body / .modal-foot / .sheet* /
 *    .where / .opts / .opt-row / .ex-tip / details.raw / .sheet-warn；
 *  - 3 个排版开关换 `SwitchRow`（.ui-switch，只开关本体可点；#15 收口），文案用**导出面板
 *    自己那份**（设置面板那 3 行文案更短，是另一套，别互换）；
 *  - 格式切 `.seg` → `ToggleGroup`（aria-pressed 由原语代管，不再手写）；选中态配色
 *    shell.css 用 `#exFmtSeg` 前缀压过 kit 基皮（不重定义 .ui-*）；
 *  - 预览/文件名/元信息/黄条/原文都由 `previewOf(fmt, src, opts)` 纯函数派生（export-store）。
 *  - aria：Popup 的 role=dialog 与 aria-labelledby 由原语给；**aria-modal 原语不给**
 *    （1.10.0 dialog 里没有这个属性，只有 toast 写过 aria-modal:false）→ 这里显式补。
 */

import { createRoot, type Root } from 'react-dom/client';
import { useSyncExternalStore } from 'react';
import { Button, Dialog, HostedDialog, SwitchRow, Toggle, ToggleGroup, type ReactDialogHost } from '../../kit/react';
import { getOptsSnapshot, parseOptsSnapshot, setExportOpt, subscribeOpts, type ExportOptKey } from '../settings/opts-bridge';
import {
  EMPTY_TEXT,
  getFormat,
  getSource,
  mdHeading,
  previewOf,
  setFormat,
  subscribeFormat,
  subscribeSource,
  WARN_MD,
} from './export-store';
import { copyExport, downloadExport } from './export-actions';

/** 导出面板自己那 3 行文案（逐字 = 旧 index.html 导出块；设置面板的是另一套，别混用）。 */
const EXPORT_OPT_ROWS: ReadonlyArray<{ key: ExportOptKey; title: string; desc: string }> = [
  {
    key: 'indent',
    title: '首行缩进 2 字符',
    desc: '每段开头补两个全角空格（　　）；只在导出时加，编辑器里保持顶格',
  },
  { key: 'blank', title: '段与段之间空一行', desc: '导出文本里两段之间多留一个空行，读起来不挤' },
  {
    key: 'skipEmpty',
    title: '忽略空段',
    desc: '连按 Enter 留下的空段（没有字的段）导出时跳过；关掉则这些空段会作为空行写进文件',
  },
];

export function ExportIsland({ host }: { host: ReactDialogHost }) {
  const fmt = useSyncExternalStore(subscribeFormat, getFormat);
  const src = useSyncExternalStore(subscribeSource, getSource);
  const opts = parseOptsSnapshot(useSyncExternalStore(subscribeOpts, getOptsSnapshot));
  const pv = previewOf(fmt, src, opts);
  const previewClass = 'sheet-body' + (opts.indent ? ' indent' : '') + (opts.blank ? ' gap' : '');

  return (
    /* escClosable=false：Esc 唯一权威是 layerStack.closeTop()（app.js 的 document keydown → M4 prio 表）。
     * 原语若自己处理 Esc 会关「export」而不是「栈顶」——实测 trash(90)+export(70) 同开会一次 Esc 关两层。
     * 现由 Dialog.Root 的 escClosable=false 分支 cancel + allowPropagation，让 Esc 冒泡回 document。 */
    <HostedDialog host={host} id="export" escClosable={false}>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Viewport className="modal">
          <Dialog.Popup id="exportPanel" className="modal-panel wide" aria-modal="true">
            <header className="modal-head">
              <Dialog.Title>导出</Dialog.Title>
              <ToggleGroup
                id="exFmtSeg"
                className="seg"
                role="group"
                aria-label="导出格式"
                value={[fmt]}
                onValueChange={(next) => {
                  const pick = next[0];
                  if (pick === 'txt' || pick === 'md') setFormat(pick);
                }}
              >
                <Toggle value="txt" data-fmt="txt">
                  TXT
                </Toggle>
                <Toggle value="md" data-fmt="md">
                  Markdown
                </Toggle>
              </ToggleGroup>
              <span className="grow" />
              <Dialog.Close type="button" className="icon-btn" aria-label="关闭导出">
                ×
              </Dialog.Close>
            </header>
            <div className="modal-body export-body">
              <div>
                <div className="where">
                  <span className="path">⚙ 设置</span>
                  <span>›</span>
                  <b>导出排版</b>
                  <span style={{ marginLeft: 'auto' }}>三个开关独立生效</span>
                </div>
                <div className="opts">
                  {EXPORT_OPT_ROWS.map((row) => (
                    <SwitchRow
                      key={row.key}
                      title={row.title}
                      desc={row.desc}
                      ariaLabel={row.title}
                      checked={opts[row.key]}
                      onCheckedChange={(v) => setExportOpt(row.key, v)}
                    />
                  ))}
                </div>
                <p className="ex-tip">
                  写稿时输入到行尾只是软折行，仍在同一段；只有主动按 <kbd>Enter</kbd> 才开新段，导出时才会得到一个新的首行缩进。
                </p>
                <details className="raw">
                  <summary>{'看导出的原始文本（\\n 与全角空格都在）'}</summary>
                  <pre id="exRaw">{pv.raw}</pre>
                </details>
              </div>
              <div>
                <div className="sheet">
                  <div className="sheet-bar">
                    <span className="file" id="exFileName">
                      {pv.base}
                    </span>
                    <span id="exSheetMeta">{pv.sheetMeta}</span>
                  </div>
                  <div id="exPreview" className={previewClass}>
                    {fmt === 'md' ? <div className="md-h">{mdHeading(src.title)}</div> : null}
                    {pv.empty ? (
                      <p className="p empty">{EMPTY_TEXT}</p>
                    ) : (
                      pv.ps.map((t, i) =>
                        t === '' ? <p key={i} className="p blank" /> : <p key={i} className="p">{t}</p>,
                      )
                    )}
                  </div>
                  <p className="sheet-warn" id="exWarn" hidden={!pv.warnMd}>
                    {pv.warnMd ? WARN_MD : ''}
                  </p>
                </div>
              </div>
            </div>
            <footer className="modal-foot">
              <span className="meta" id="exMeta">
                {pv.meta}
              </span>
              <Button id="exCopy" variant="ghost" onClick={() => copyExport()}>
                复制文本
              </Button>
              <Button id="exDownload" onClick={() => downloadExport()}>
                {pv.downloadLabel}
              </Button>
            </footer>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </HostedDialog>
  );
}

/** app.js 启动时调一次；容器缺失退化 no-op。host 由 app.js 建（与 exportDlg 同一个）。 */
export function mountExport(container: HTMLElement | null, deps: { host: ReactDialogHost }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<ExportIsland host={deps.host} />);
  return root;
}