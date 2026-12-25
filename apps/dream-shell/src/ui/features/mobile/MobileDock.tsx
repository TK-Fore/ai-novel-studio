/**
 * F7 手机 dock（#7：旧 `#mDock` 静态 DOM → 自建 React 件 `<MobileDock>`）。
 *
 * 不用库原语（即便有 Toolbar 也不采用 —— dock 要算 --kb 与 3 态，自建更短）：
 *  - role="group" + aria-label="续写"；data-state 3 态（idle / pending / ready）原样保留；
 *  - #dockGhost / #dockKb / #dockReady[data-dgb=accept|cycle|dismiss] 的 id / data 属性不变；
 *  - 交互仍由 app.js 的 bindTap 委托在容器上（旧手势壳：mousedown/touchstart preventDefault
 *    防抢焦点、touchend 手动分发 + 700ms 去重）—— 因此这里不放 onClick，避免双触发；
 *  - 不抢焦点：无 autoFocus / tabIndex 管理，挂载与状态切换不调 focus；
 *  - 命中区 ≥44 由 shell.css（.m-dock-idle min-height 44 / .m-dock-act 44 / .m-dock-kb 44×44）给；
 *  - 显隐 / 哪一态 / 慢写文案由 app.js 的 updateMobileBar 推 dock-store 快照（--dockh 也在 app.js）。
 */

import { createRoot, type Root } from 'react-dom/client';
import { dockIdleText, useDock, type DockState } from './dock-store';

export function MobileDock() {
  const hidden = useDock((s) => s.hidden);
  const state: DockState = useDock((s) => s.state);
  const slow = useDock((s) => s.slow);
  const pending = state === 'pending';

  return (
    <div className="m-dock" id="mDock" hidden={hidden} data-state={state} role="group" aria-label="续写">
      <button type="button" className={'m-dock-idle' + (pending ? ' is-pending' : '')} id="dockGhost">
        {dockIdleText(state, slow)}
      </button>
      <div className="m-dock-ready" id="dockReady">
        <button type="button" className="m-dock-act m-primary" data-dgb="accept">
          ✓ 采纳
        </button>
        <button type="button" className="m-dock-act" data-dgb="cycle">
          ↻ 换一版
        </button>
        <button type="button" className="m-dock-act" data-dgb="dismiss">
          ✕ 忽略
        </button>
      </div>
      <button type="button" className="m-dock-kb" id="dockKb" aria-label="收起键盘">
        ⌨
      </button>
    </div>
  );
}

/** app.js 启动时调一次；容器缺失退化 no-op。交互由 app.js bindTap 委托在这个容器上。 */
export function mountMobileDock(container: HTMLElement | null): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<MobileDock />);
  return root;
}