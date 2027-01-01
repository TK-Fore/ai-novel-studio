/**
 * F10 编辑器核心岛（#4 选区工具条 / #5 ghost pill + bar / #10 状态条 tooltip）。
 *
 * 三块共用一棵 root（index.html 的 `#reactEditor` 挂载点——不能加 hidden，pill/bar 是它的直接子节点；
 *  app.js 启动时 mountEditor 一次）：
 *  - #4 选区工具条：kit/Popover 非模态（modal={false}、不抢焦点、无 backdrop）；开合真源
 *    app.js 的 selHost/selDlg（layer:'sel' 守卫层 prio 20）；escClosable={false} → Esc 不吞、
 *    经 document 的 layerStack.closeTop() 唯一权威关层；锚点 = 选区 range 的视口矩形（VirtualElement）；
 *    定位交 Positioner（floating-ui flip/shift，collisionPadding 10），手机由 shell.css 贴键盘 dock；
 *  - #5 ghost pill / ghost bar：自建展示件（不换原语），DOM 契约不变（#ghostPill/.gp-main/.gp-more/
 *    #ghostBar/[data-gb]）；定位在 useLayoutEffect 里用 services/anchor 的 placeAfter 对账；
 *    pill 主按钮走 kit/TipButton（#10 tooltip，原生 title 已删）；
 *  - #10 状态条：sbDoc/sbAi → TipSpan，sbModel → TipButton（点击打开设置）；portal 回 .rd-slot 占位。
 * 真源全在 app.js：快照经 editor-store 推送，点击经 actions 回注 app.js。
 */

import { useLayoutEffect, useRef } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { Popover, TipButton, TipSpan, Tooltip, TOOLTIP_DELAY_MS, type ReactMenuHost } from '../../kit/react';
import { useStore } from '../../store';
import { applyPoint, placeAfter } from '../../services/anchor';
import { useEditor } from './editor-store';
import { BindNodeBar, type BindNodeActions } from '../bind-node/BindNodeBar';

export interface EditorActions {
  /** 选区工具条四键 / 关闭：回注 app.js 的 doSelAct。 */
  act(act: string): void;
  /** 点外 / 原语关闭请求（api）：收起工具条（不选区）。 */
  dismiss(): void;
  /** 状态条模型按钮 → 打开设置。 */
  openSettings(): void;
  ghostMain(): void;
  ghostMoreDown(): void;
  ghostMoreClick(): void;
  ghostBar(act: string): void;
  /** FR-03：保存绑节点底栏（可选：测试桩可不带）。 */
  bindNode?: BindNodeActions;
}

function rectOf(l: number, t: number, r: number, b: number) {
  return { left: l, top: t, right: r, bottom: b, width: r - l, height: b - t };
}

/* ---------------- #4 选区工具条 ---------------- */

const SEL_ACTS = ['改写', '扩写', '精简', '续写'];

function SelToolbar({ host, actions }: { host: ReactMenuHost; actions: EditorActions }) {
  const open = useStore(host.store, (s) => s.open.sel === true);
  const l = useEditor((s) => s.selL);
  const t = useEditor((s) => s.selT);
  const r = useEditor((s) => s.selR);
  const b = useEditor((s) => s.selB);
  const rect = rectOf(l, t, r, b);
  const anchor = () => ({
    getBoundingClientRect: () => rect,
    getClientRects: () => [rect] as unknown as DOMRectList,
  }) as unknown as Element;
  return (
    <Popover.Root
      open={open}
      modal={false}
      escClosable={false}
      onOpenChange={(next) => {
        if (!next) actions.dismiss();
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          className="sel-positioner"
          anchor={anchor}
          side="bottom"
          align="center"
          sideOffset={8}
          collisionPadding={10}
          positionMethod="fixed"
        >
          <Popover.Popup
            id="selToolbar"
            className="sel-toolbar"
            role="toolbar"
            aria-label="选中内容的操作"
            initialFocus={false}
            finalFocus={false}
            onMouseDown={(e) => e.preventDefault()}
          >
            {SEL_ACTS.map((act) => (
              <button key={act} type="button" className="sel-act" data-act={act} onClick={() => actions.act(act)}>
                {act}
              </button>
            ))}
            <span className="sel-sep" aria-hidden="true"></span>
            <button type="button" className="sel-close" id="selClose" aria-label="取消选中" onClick={() => actions.act('close')}>
              ×
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/* ---------------- #5 ghost pill + ghost bar ---------------- */

function GhostLayer({ actions }: { actions: EditorActions }) {
  const hidden = useEditor((s) => s.ghostHidden);
  const barHidden = useEditor((s) => s.ghostBarHidden);
  const pending = useEditor((s) => s.ghostPending);
  const showMore = useEditor((s) => s.ghostShowMore);
  const expanded = useEditor((s) => s.ghostExpanded);
  const text = useEditor((s) => s.ghostText);
  const tip = useEditor((s) => s.ghostTip);
  const pL = useEditor((s) => s.ghostL);
  const pT = useEditor((s) => s.ghostT);
  const pR = useEditor((s) => s.ghostR);
  const pB = useEditor((s) => s.ghostB);
  const bL = useEditor((s) => s.ghostBarL);
  const bT = useEditor((s) => s.ghostBarT);
  const bR = useEditor((s) => s.ghostBarR);
  const bB = useEditor((s) => s.ghostBarB);
  const pillRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  // 定位：每次渲染后按快照锚点矩形 + 自身实测尺寸落到 fixed 坐标（旧 app.js placeAfter 口径）
  useLayoutEffect(() => {
    const pane = typeof document === 'undefined' ? null : document.getElementById('editorPane');
    if (!pane) return;
    const paneR = pane.getBoundingClientRect();
    const pill = pillRef.current;
    if (!hidden && pill) {
      applyPoint(pill, placeAfter(rectOf(pL, pT, pR, pB), { w: pill.offsetWidth || 90, h: pill.offsetHeight || 26 }, paneR, 8));
    }
    const bar = barRef.current;
    if (!barHidden && bar) {
      applyPoint(bar, placeAfter(rectOf(bL, bT, bR, bB), { w: bar.offsetWidth || 90, h: bar.offsetHeight || 26 }, paneR, 6));
    }
  });

  return (
    <>
      <span ref={pillRef} className={'ghost-pill' + (pending ? ' is-pending' : '')} id="ghostPill" hidden={hidden} onMouseDown={(e) => e.preventDefault()}>
        <TipButton id="ghostPillMain" className="gp-main" tip={tip} onClick={() => actions.ghostMain()}>
          <span className="gp-ico" aria-hidden="true">✦</span>
          <span className="gp-txt" id="ghostPillTxt">{text}</span>
        </TipButton>
        <button
          type="button"
          className="gp-more"
          id="ghostPillMore"
          aria-haspopup="menu"
          aria-expanded={expanded ? 'true' : 'false'}
          aria-label="更多续写选项"
          hidden={!showMore}
          onPointerDown={() => actions.ghostMoreDown()}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            actions.ghostMoreClick();
          }}
        >
          ▾
        </button>
      </span>
      <div ref={barRef} className="ghost-bar" id="ghostBar" hidden={barHidden} role="group" aria-label="补全操作" onMouseDown={(e) => e.preventDefault()}>
        <button type="button" className="gb-btn gb-primary" data-gb="accept" onClick={() => actions.ghostBar('accept')}>
          采纳 <kbd>Tab</kbd>
        </button>
        <button type="button" className="gb-btn" data-gb="cycle" onClick={() => actions.ghostBar('cycle')}>
          换一版 <kbd>⇧Tab</kbd>
        </button>
        <button type="button" className="gb-btn" data-gb="dismiss" onClick={() => actions.ghostBar('dismiss')}>
          忽略 <kbd>Esc</kbd>
        </button>
      </div>
    </>
  );
}

/* ---------------- #10 状态条（三枚 tooltip 触发器） ---------------- */

function slot(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

function StatusSlots({ actions }: { actions: EditorActions }) {
  const docTitle = useEditor((s) => s.docTitle);
  const bindWarn = useEditor((s) => s.bindWarn);
  const aiText = useEditor((s) => s.aiText);
  const aiOn = useEditor((s) => s.aiOn);
  const aiTip = useEditor((s) => s.aiTip);
  const modelText = useEditor((s) => s.modelText);
  const modelTone = useEditor((s) => s.modelTone);
  const modelTip = useEditor((s) => s.modelTip);
  const docSlot = slot('slotSbDoc');
  const aiSlot = slot('slotSbAi');
  const modelSlot = slot('slotSbModel');
  return (
    <>
      {docSlot
        ? createPortal(
            <>
              <TipSpan id="sbDoc" className="sb-item sb-doc" tip={docTitle}>
                {docTitle}
              </TipSpan>
              {bindWarn ? <span id="sbBind" className="sb-item sb-bind-warn" data-testid="sbBind">未绑定节点</span> : null}
            </>,
            docSlot,
          )
        : null}
      {aiSlot
        ? createPortal(
            <TipSpan id="sbAi" className={'sb-item sb-ai' + (aiOn ? ' is-on' : '')} tip={aiTip}>
              {aiText}
            </TipSpan>,
            aiSlot,
          )
        : null}
      {modelSlot
        ? createPortal(
            <TipButton
              id="sbModel"
              className={'sb-item sb-model' + (modelTone === 'live' ? ' is-live' : modelTone === 'warn' ? ' is-warn' : '')}
              tip={modelTip}
              onClick={() => actions.openSettings()}
            >
              {modelText}
            </TipButton>,
            modelSlot,
          )
        : null}
    </>
  );
}

/* ---------------- 岛根 + 挂载 ---------------- */

export function EditorIsland({ host, actions }: { host: ReactMenuHost; actions: EditorActions }) {
  return (
    <Tooltip.Provider delay={TOOLTIP_DELAY_MS}>
      <SelToolbar host={host} actions={actions} />
      <GhostLayer actions={actions} />
      <StatusSlots actions={actions} />
      {actions.bindNode ? <BindNodeBar actions={actions.bindNode} /> : null}
    </Tooltip.Provider>
  );
}

/** app.js 启动时调一次（flushSync：首帧前 DOM 就位）；容器缺失退化 no-op。 */
export function mountEditor(
  container: HTMLElement | null,
  deps: { host: ReactMenuHost; actions: EditorActions },
): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  flushSync(() => root.render(<EditorIsland host={deps.host} actions={deps.actions} />));
  return root;
}
