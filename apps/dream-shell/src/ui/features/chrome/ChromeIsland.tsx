/**
 * F8 壳层控件岛（#10 sideToggle → kit/TipButton；#13 #shelfViewSeg → kit/ToggleGroup）。
 *
 * 挂载：index.html 的 `#reactChrome`（隐藏挂载点），app.js 启动时 mountChrome 一次；
 * 三个节点用 createPortal 落回原 `.rd-slot` 占位（顶栏 #slotSideToggle / 顶栏 #slotViewSeg / 书架工具栏 #slotShelfViewSeg），
 * DOM 位置、id、class 照旧，布局与媒体查询不变。
 *  truth：sideCollapsed / shelfView / activeView 在 chrome-store（workbench.side-collapsed + localStorage / renderShelf 分流 /
 *  T1 顶栏四档 seg：列表=编辑台、章纲=章纲视图（T5）、世界树=世界树视图、设定=总览页——四者皆为互斥视图）—— 点击经 actions 回注命令层后再推 chrome-store 快照。
 */

import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Toggle, ToggleGroup, TipButton, TOOLTIP_DELAY_MS, Tooltip } from '../../kit/react';
import { useChrome, type ActiveView, type ShelfView } from './chrome-store';

export interface ChromeActions {
  toggleSide(): void;
  setShelfView(view: ShelfView): void;
  /** T1 顶栏四档视图（可缺省：旧测试只传 toggleSide/setShelfView 也安全）。 */
  setView?(view: ActiveView): void;
}

function slot(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

const VIEW_SEG: ReadonlyArray<{ key: ActiveView; label: string; disabled?: boolean }> = [
  { key: 'editor', label: '列表' },
  { key: 'outline', label: '章纲' },
  { key: 'worldtree', label: '世界树' },
  { key: 'overview', label: '设定' },
];

export function ChromeIsland({ actions }: { actions: ChromeActions }) {
  const sideCollapsed = useChrome((s) => s.sideCollapsed);
  const shelfView = useChrome((s) => s.shelfView);
  const activeView = useChrome((s) => s.activeView);
  const worldtreeDot = useChrome((s) => s.worldtreeDot);
  const sideSlot = slot('slotSideToggle');
  const viewSlot = slot('slotShelfViewSeg');
  const topSlot = slot('slotViewSeg');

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
      {topSlot
        ? createPortal(
            <ToggleGroup
              id="viewSeg"
              className="seg"
              role="group"
              aria-label="视图"
              value={[activeView]}
              onValueChange={(next) => {
                const pick = next[0];
                if ((pick === 'editor' || pick === 'outline' || pick === 'overview' || pick === 'worldtree') && actions.setView) actions.setView(pick);
              }}
            >
              {VIEW_SEG.map((v) => (
                <Toggle key={v.key} value={v.key} data-view={v.key} disabled={v.disabled}>
                  {v.label}
                  {v.key === 'worldtree' && worldtreeDot ? <i className="wt-dot" aria-label="有章节未绑定节点" /> : null}
                </Toggle>
              ))}
            </ToggleGroup>,
            topSlot,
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
