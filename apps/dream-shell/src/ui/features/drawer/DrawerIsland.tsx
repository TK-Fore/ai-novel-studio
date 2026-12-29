/**
 * F11 候选抽屉岛（#2 双态 / #18 Meter / 文风卡面板 React 化）。
 *
 * 双态（同一份快照 + 同一个 candHost 开合真源）：
 *  - 桌面 ≥1240：纯 <aside class="drawer" id="drawer">，就是 .workbench 的第三列（#reactDrawer 是 display:contents，
 *    aside 直接参与栅格）；不挂 Base UI Dialog、无 aria-modal、不圈焦点、不加 inert；
 *  - <1240：HostedDialog（layer:'cand'，prio 50，escClosable={false} → Esc 单一权威仍是 layerStack.closeTop()）
 *    + Dialog.Portal/Backdrop/Popup(.drawer.ui-dialog-popup)；≤767 由 shell.css 做成 62dvh bottom sheet
 *    （抓杆可下拉关闭 + 底部「采纳这一版」）。
 *
 * 点击统一经 actions 回注 app.js：candPick(i)（桌面直接采纳 / 手机先选再点同一张采纳）/ apply / close；
 * 文风卡面板（mode='style'）走 StylePanel（Meter 走 kit/Meter），动作 styleClose/styleWriteFirst/styleRetry/styleSwitchLayer。
 */

import { useRef, useState, useEffect, type RefObject, type TouchEvent as ReactTouchEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Dialog, HostedDialog, type ReactDialogHost } from '../../kit/react';
import { useStore } from '../../store';
import { useDrawer } from './drawer-store';
import { StylePanel } from './StylePanel';
import { STYLE_COPY, type StyleLayer } from '../continuation/state';

export interface DrawerActions {
  close(): void;
  apply(): void;
  candPick(index: number): void;
  styleClose(): void;
  styleWriteFirst(): void;
  styleRetry(): void;
  styleSwitchLayer(layer: StyleLayer): void;
  /** S5a：规则开关草稿（只改草稿，不写盘）。 */
  styleToggleRule(ruleId: string, enabled: boolean): void;
  /** S5a：「重新写」= 写盘 + 关面板 + 以同一 (el, at) 重开 ghost。 */
  styleApplyDraft(): void;
  /** S5a：「恢复上次」= 草稿回到 applied。 */
  styleResetDraft(): void;
  /** S5a：「先不用」= 丢弃草稿并关面板。 */
  styleDismissDraft(): void;
}

/** `window.matchMedia(query).matches` 的响应式版本（无需时返回 fallback）。 */
export function useMedia(query: string, fallback: boolean): boolean {
  const read = (): boolean =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : fallback;
  const [matches, setMatches] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mql = window.matchMedia(query);
    const on = (): void => setMatches(mql.matches);
    on();
    mql.addEventListener?.('change', on);
    return () => mql.removeEventListener?.('change', on);
  }, [query]);
  return matches;
}

function isPhoneWidth(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 767px)').matches
    : false;
}

function DrawerBody({ actions, rootRef }: { actions: DrawerActions; rootRef: RefObject<HTMLElement | null> }) {
  const mode = useDrawer((s) => s.mode);
  const title = useDrawer((s) => s.title);
  const ctx = useDrawer((s) => s.ctx);
  const loading = useDrawer((s) => s.loading);
  const loadingText = useDrawer((s) => s.loadingText);
  const isCont = useDrawer((s) => s.isCont);
  const source = useDrawer((s) => s.source);
  const cands = useDrawer((s) => s.cands);
  const style = useDrawer((s) => s.style);

  const dragRef = useRef<{ y: number; t: number; dy: number } | null>(null);

  const onTouchStart = (e: ReactTouchEvent<HTMLDivElement>): void => {
    if (!isPhoneWidth() || mode === 'style') return;
    const t = e.touches[0];
    if (!t) return;
    dragRef.current = { y: t.clientY, t: Date.now(), dy: 0 };
    const el = rootRef.current;
    if (el) {
      el.classList.add('dragging');
      el.style.transform = 'translateY(0px)';
    }
  };
  const onTouchMove = (e: ReactTouchEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d) return;
    const t = e.touches[0];
    if (!t) return;
    d.dy = Math.max(0, t.clientY - d.y);
    const el = rootRef.current;
    if (el) el.style.transform = `translateY(${d.dy}px)`;
    if (e.cancelable) e.preventDefault();
  };
  const endDrag = (): void => {
    const d = dragRef.current;
    if (!d) return;
    const dy = d.dy;
    const dt = Math.max(1, Date.now() - d.t);
    const v = dy / dt;
    dragRef.current = null;
    const el = rootRef.current;
    if (el) {
      el.classList.remove('dragging');
      el.style.transform = '';
    }
    if (dy > 80 || v > 0.6) actions.close();
  };

  return (
    <>
      <div
        className="drawer-grabber"
        id="drawerGrabber"
        aria-hidden="true"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={endDrag}
        onTouchCancel={endDrag}
      >
        <span />
      </div>
      <div className="drawer-head">
        <div className="drawer-title">
          <span className="star">✦</span>
          <span id="drawerTitle">{title}</span>
        </div>
        <button type="button" className="icon-btn" id="drawerClose" aria-label="收起候选" onClick={() => actions.close()}>
          ×
        </button>
      </div>
      <div className="drawer-context" id="drawerContext">
        {ctx.lead}
        {ctx.doc ? <b>{ctx.doc}</b> : null}
        {ctx.tail}
      </div>
      <div className="cand-list" id="candList">
        {loading ? (
          <div className="cand-loading">{loadingText}</div>
        ) : (
          cands.map((c) => (
            <button
              key={c.idx}
              type="button"
              className="cand"
              data-idx={String(c.idx)}
              data-active={c.active ? 'true' : 'false'}
              data-source={isCont ? source : undefined}
              onClick={() => actions.candPick(c.idx)}
            >
              <span className="cand-head">
                <span className="cand-idx">{String(c.idx + 1)}</span>
                {isCont ? (
                  <>
                    <span className="cand-label">{c.label}</span>
                    {source === 'template' ? <span className="cand-src">{STYLE_COPY.localDraft}</span> : null}
                  </>
                ) : (
                  <span className="cand-delta">{c.delta}</span>
                )}
              </span>
              <span className={'cand-text' + (isCont ? ' plan-text' : '')}>{c.text}</span>
            </button>
          ))
        )}
      </div>
      <div className="drawer-foot">
        ↑ ↓ 换高亮 · <kbd>↵</kbd> 采纳 · <kbd>Esc</kbd> 收起 · 点卡片也能采纳
      </div>
      <div className="drawer-apply" id="drawerApply">
        <button type="button" className="btn drawer-apply-btn" id="drawerApplyBtn" onClick={() => actions.apply()}>
          采纳这一版
        </button>
      </div>
      {mode === 'style' && style ? (
        <StylePanel
          state={style}
          actions={{
            close: () => actions.styleClose(),
            writeFirst: () => actions.styleWriteFirst(),
            retry: () => actions.styleRetry(),
            switchLayer: (layer) => actions.styleSwitchLayer(layer),
            toggleRule: (ruleId, enabled) => actions.styleToggleRule(ruleId, enabled),
            applyDraft: () => actions.styleApplyDraft(),
            resetDraft: () => actions.styleResetDraft(),
            dismissDraft: () => actions.styleDismissDraft(),
          }}
        />
      ) : null}
    </>
  );
}

export function DrawerIsland({ host, actions }: { host: ReactDialogHost; actions: DrawerActions }) {
  const open = useStore(host.store, (s) => s.open.cand === true);
  const mode = useDrawer((s) => s.mode);
  const wide = useMedia('(min-width: 1240px)', true);
  const rootRef = useRef<HTMLElement | null>(null);
  const label = mode === 'style' ? '文风卡面板' : '候选抽屉';

  if (wide) {
    return (
      <aside
        ref={rootRef as RefObject<HTMLDivElement>}
        className={'drawer' + (open ? ' open' : '')}
        id="drawer"
        aria-label={label}
        aria-hidden={open ? 'false' : 'true'}
        data-mode={mode === 'style' ? 'style' : undefined}
      >
        {open ? <DrawerBody actions={actions} rootRef={rootRef} /> : null}
      </aside>
    );
  }
  return (
    <HostedDialog host={host} id="cand" escClosable={false}>
      <Dialog.Portal>
        <Dialog.Backdrop className="drawer-backdrop" />
        <Dialog.Popup
          ref={rootRef as RefObject<HTMLDivElement>}
          className={'drawer' + (mode === 'style' ? ' style-mode' : '')}
          id="drawer"
          aria-modal="true"
          aria-label={label}
          data-mode={mode === 'style' ? 'style' : undefined}
        >
          <DrawerBody actions={actions} rootRef={rootRef} />
        </Dialog.Popup>
      </Dialog.Portal>
    </HostedDialog>
  );
}

/** app.js 启动时调一次（flushSync：挂载后 #btnBookPick 等 id 立即可查；容器缺失退化 no-op）。 */
export function mountDrawer(
  container: HTMLElement | null,
  deps: { host: ReactDialogHost; actions: DrawerActions },
): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  flushSync(() => root.render(<DrawerIsland host={deps.host} actions={deps.actions} />));
  return root;
}
