/**
 * F8 梦境壳层岛（#13 #dreamTabs → kit/Tabs；#stagedDiffSeg → kit/ToggleGroup；#10 originToggle/originReopen → kit/TipButton）。
 *
 * 挂载：index.html 的 `#reactDream`（`.rd-slot` display:contents，位于 `#dreamLayer` 内原 nav+grid 的位置），
 * app.js 启动时 mountDream 一次（flushSync，挂完即可取 #dreamBody/#stagedBody/#originBody）。
 * 顶层 `Tabs.Root` 也走 `.rd-slot`（display:contents）—— List 与 Panel 直接成为 #dreamLayer 的 flex 子项，
 * 布局层级与旧静态 DOM（header / nav#dreamTabs / div#dreamGrid / div#dreamMBar）逐一对应。
 *
 * 与旧实现的等价点：
 *  - #dreamTabs：Tabs.Root 受控 value=tab（app.js 的 dream.tab 经 setDream 同步）；
 *    Tabs.List 带 id="dreamTabs" + class="dream-tabs" + aria-label="梦境视图"（role=tablist 原语给）；
 *    三个 Tabs.Tab 带 data-dtab + id（tabpanel 的 aria-labelledby 指过来）；roving tabindex / aria-selected /
 *    aria-controls 由原语代管（不再手写）。手机切 tab 仍靠 `#dreamLayer[data-tab]`（effect 写到 #dreamLayer）。
 *  - 三个 Tabs.Panel：keepMounted + 显式 hidden={false} inert={false} 覆写原语（三栏要一直在线，
 *    手机靠 CSS data-tab 切显隐；桌面是并排三栏）—— render 成原来的 section.origin-pane / aside.staged-pane /
 *    aside.dream-pane（role=tabpanel + aria-labelledby 由原语给，class 仍带原布局类名）。
 *  - #stagedDiffSeg：ToggleGroup value={[view]} + 两个 Toggle（data-view=full|diff）；aria-pressed 原语代管；
 *    样式沿用 #exFmtSeg 手法（shell.css 用 #stagedDiffSeg 前缀压过 kit 基皮，W11 选中态走 --brand）。
 *  - #originToggle / #originReopen：TipButton（kit/TipButton，hover:hover 门控 + aria-describedby + role=tooltip，
 *    原生 title 一律不写）。originToggle 的 text/aria-expanded 随 originCollapsed；originReopen 的 hidden 也走它。
 *  - 正文三块（#dreamBody / #stagedBody / #originBody）由本岛渲成空容器，内容仍由 app.js 命令式填
 *    （React 侧 children 恒为空，不与命令式节点打架）；#dreamBody 的滚动、.step-narr.is-streaming 等仍归 app.js。
 */

import { useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Tabs, Toggle, ToggleGroup, TipButton, TOOLTIP_DELAY_MS, Tooltip } from '../../kit/react';
import {
  dreamMetaText,
  stagedCountText,
  useDream,
  type DreamTab,
  type StagedView,
} from './dream-store';

export interface DreamActions {
  setTab(tab: DreamTab): void;
  setView(view: StagedView): void;
  setOriginCollapsed(collapsed: boolean): void;
  /** 确定合并 / 丢弃：业务（mergeDream / discardDream）在 app.js。 */
  merge(): void;
  discard(): void;
}

const TAB_VALUES: readonly DreamTab[] = ['steps', 'staged', 'origin'];
const TAB_IDS: Record<DreamTab, string> = {
  steps: 'dreamTabSteps',
  staged: 'dreamTabStagedBtn',
  origin: 'dreamTabOrigin',
};

function DreamRoot({ actions }: { actions: DreamActions }) {
  const tab = useDream((s) => s.tab);
  const view = useDream((s) => s.view);
  const originCollapsed = useDream((s) => s.originCollapsed);
  const originCount = useDream((s) => s.originCount);
  const stagedCount = useDream((s) => s.stagedCount);
  const stagedDelta = useDream((s) => s.stagedDelta);
  const steps = useDream((s) => s.steps);
  const stepMeta = useDream((s) => s.stepMeta);
  const mergeDisabled = useDream((s) => s.mergeDisabled);

  /* 手机 CSS 靠 `#dreamLayer[data-tab=…]` 切显示哪一栏；旧 app.js 在 openDream / tab 点击里写，现由本 effect 代管。 */
  useEffect(() => {
    const layer = document.getElementById('dreamLayer');
    if (layer) layer.dataset.tab = tab;
  }, [tab]);

  const metaText = dreamMetaText(steps, stagedDelta);

  return (
    <Tabs.Root className="rd-slot" value={tab} onValueChange={(next) => actions.setTab(next as DreamTab)}>
      <Tabs.List id="dreamTabs" className="dream-tabs" aria-label="梦境视图">
        {TAB_VALUES.map((v) => (
          <Tabs.Tab key={v} id={TAB_IDS[v]} value={v} data-dtab={v}>
            {v === 'steps' ? (
              '步骤'
            ) : v === 'staged' ? (
              <>
                {'暂存稿'}
                <span id="dreamTabStaged">{' · ' + stagedCount + ' 段'}</span>
              </>
            ) : (
              '原文'
            )}
          </Tabs.Tab>
        ))}
      </Tabs.List>

      <div className={'dream-grid' + (originCollapsed ? ' origin-collapsed' : '')} id="dreamGrid">
        <Tabs.Panel
          value="origin"
          keepMounted
          hidden={false}
          inert={false}
          className="origin-pane"
          render={<section className="origin-pane" aria-label="原文只读" />}
        >
          <div className="pane-head">
            <h3>原文</h3>
            <span className="grow" />
            <span className="pane-count" id="originCount">
              {originCount + ' 段 · 只读'}
            </span>
            <TipButton
              id="originToggle"
              className="mini-btn origin-toggle"
              tip={originCollapsed ? '展开原文' : '收起原文'}
              aria-controls="dreamGrid"
              aria-expanded={!originCollapsed}
              onClick={() => actions.setOriginCollapsed(true)}
            >
              {originCollapsed ? '展开' : '收起'}
            </TipButton>
          </div>
          <div className="origin-body" id="originBody" />
        </Tabs.Panel>

        <Tabs.Panel
          value="staged"
          keepMounted
          hidden={false}
          inert={false}
          className="staged-pane"
          render={<aside className="staged-pane" aria-label="暂存稿" />}
        >
          <div className="pane-head">
            <TipButton
              id="originReopen"
              className="mini-btn origin-reopen"
              tip="展开原文"
              hidden={!originCollapsed}
              onClick={() => actions.setOriginCollapsed(false)}
            >
              ‹ 原文
            </TipButton>
            <h3>暂存稿</h3>
            <span className="grow" />
            <ToggleGroup
              id="stagedDiffSeg"
              className="seg"
              role="group"
              aria-label="全文或 diff"
              value={[view]}
              onValueChange={(next) => {
                const pick = next[0];
                if (pick === 'full' || pick === 'diff') actions.setView(pick);
              }}
            >
              <Toggle value="full" data-view="full">
                全文
              </Toggle>
              <Toggle value="diff" data-view="diff">
                diff
              </Toggle>
            </ToggleGroup>
          </div>
          <div
            className="pane-head"
            style={{ borderBottom: '1px solid var(--line-soft)', paddingTop: 8, paddingBottom: 8 }}
          >
            <span className="pane-count" id="stagedCount">
              {stagedCountText(view, stagedCount)}
            </span>
            <span className="grow" />
            <span className="pane-count" id="stagedDelta">
              {'+' + stagedDelta + ' 字'}
            </span>
          </div>
          <div className={view === 'diff' ? 'staged-body diff' : 'staged-body'} id="stagedBody" />
        </Tabs.Panel>

        <Tabs.Panel
          value="steps"
          keepMounted
          hidden={false}
          inert={false}
          className="dream-pane"
          render={<aside className="dream-pane" aria-label="梦境步骤" />}
        >
          <div className="pane-head">
            <h3>✦ 梦境</h3>
            <span className="grow" />
            <span className="pane-count" id="dreamStepMeta">
              {stepMeta}
            </span>
          </div>
          <div className="dream-body" id="dreamBody" />
          <div className="dream-bar">
            <span className="meta" id="dreamBarMeta">
              {metaText}
            </span>
            <button type="button" className="btn-ghost" id="dreamDiscard" onClick={() => actions.discard()}>
              丢弃
            </button>
            <button type="button" className="btn" id="dreamMerge" disabled={mergeDisabled} onClick={() => actions.merge()}>
              {'确定合并 '}
              <kbd>⌘↵</kbd>
            </button>
          </div>
        </Tabs.Panel>
      </div>
    </Tabs.Root>
  );
}

export function DreamIsland({ actions }: { actions: DreamActions }) {
  return (
    <Tooltip.Provider delay={TOOLTIP_DELAY_MS}>
      <DreamRoot actions={actions} />
    </Tooltip.Provider>
  );
}

/** app.js 启动时调一次（flushSync：返回后 #dreamBody 等节点已在 DOM）；容器缺失退化 no-op。 */
export function mountDream(container: HTMLElement | null, deps: { actions: DreamActions }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  flushSync(() => root.render(<DreamIsland actions={deps.actions} />));
  return root;
}