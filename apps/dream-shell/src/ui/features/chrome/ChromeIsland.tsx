/**
 * F8 壳层控件岛（#10 sideToggle → kit/TipButton；#13 #shelfViewSeg → kit/ToggleGroup）。
 *
 * 挂载：index.html 的 `#reactChrome`（隐藏挂载点），app.js 启动时 mountChrome 一次；
 * 两个节点用 createPortal 落回原 `.rd-slot` 占位（顶栏 #slotSideToggle / 书架工具栏 #slotShelfViewSeg），
 * DOM 位置、id、class 照旧，布局与媒体查询不变。
 *  truth：sideCollapsed / shelfView 仍在 app.js（workbench.side-collapsed + localStorage / renderShelf 分流），
 * 点击经 actions 回注 app.js，app.js 改真源后再推 chrome-store 快照。
 */

import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Toggle, ToggleGroup, TipButton, TOOLTIP_DELAY_MS, Tooltip } from '../../kit/react';
import { useChrome, type ShelfView } from './chrome-store';

export interface ChromeActions {
  toggleSide(): void;
  setShelfView(view: ShelfView): void;
}

function slot(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

export function ChromeIsland({ actions }: { actions: ChromeActions }) {
  const sideCollapsed = useChrome((s) => s.sideCollapsed);
  const shelfView = useChrome((s) => s.shelfView);
  const sideSlot = slot('slotSideToggle');
  const viewSlot = slot('slotShelfViewSeg');

  return (
    <Tooltip.Provider delay={TOOLTIP_DELAY_MS}>
      {sideSlot
        ? createPortal(
            <TipButton
              id="sideToggle"
              className="icon-btn side-toggle"
              ariaLabel={sideCollapsed ? '展开章节列表' : '收起章节列表'}
              aria-expanded={!sideCollapsed}
              tip={sideCollapsed ? '展开章节列表' : '收起章节列表（让正文区更大）'}
              onClick={() => actions.toggleSide()}
            >
              ☰
            </TipButton>,
            sideSlot,
          )
        : null}
      {viewSlot
        ? createPortal(
            <ToggleGroup
              id="shelfViewSeg"
              className="seg"
              role="group"
              aria-label="书架视图"
              value={[shelfView]}
              onValueChange={(next) => {
                const pick = next[0];
                if (pick === 'grid' || pick === 'list') actions.setShelfView(pick);
              }}
            >
              <Toggle value="grid" data-view="grid">
                卡片
              </Toggle>
              <Toggle value="list" data-view="list">
                列表
              </Toggle>
            </ToggleGroup>,
            viewSlot,
          )
        : null}
    </Tooltip.Provider>
  );
}

/** app.js 启动时调一次（flushSync）；容器缺失退化 no-op。 */
export function mountChrome(container: HTMLElement | null, deps: { actions: ChromeActions }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  flushSync(() => root.render(<ChromeIsland actions={deps.actions} />));
  return root;
}