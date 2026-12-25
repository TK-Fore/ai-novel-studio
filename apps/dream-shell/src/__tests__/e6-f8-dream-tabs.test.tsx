// @vitest-environment jsdom
/**
 * F8 行为测试（jsdom，Base UI 1.10.0 真件）：
 *  - #dreamTabs → kit/Tabs：role=tablist/tab/tabpanel、aria-controls/aria-labelledby、roving tabindex、受控切换、手机 data-tab 同步
 *  - #stagedDiffSeg / #shelfViewSeg → kit/ToggleGroup：aria-pressed 原语代管、data-view 保留、受控 value
 *  - #originToggle / #originReopen / #sideToggle → kit/TipButton：无原生 title、hover:hover 门控、400ms/aria-describedby、origin 折叠联动
 *  - app.js / index.html 接线静态断言（旧节点/旧监听/手写 aria-pressed 都删）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, installDomStubs } from '../ui/test-utils';
import { act as reactAct } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TOOLTIP_DELAY_MS } from '../ui/kit/react';
import type { DreamActions } from '../ui/features/dream/DreamIsland';
import type { ChromeActions } from '../ui/features/chrome/ChromeIsland';
import { DreamIsland, mountDream } from '../ui/features/dream/DreamIsland';
import { dreamMetaText, getDream, resetDream, setDream, stagedCountText, subscribeDream, useDream } from '../ui/features/dream/dream-store';
import { ChromeIsland, mountChrome } from '../ui/features/chrome/ChromeIsland';
import { getChrome, resetChrome, setChrome, subscribeChrome, useChrome } from '../ui/features/chrome/chrome-store';
import { blankComments } from './e2-source';

const APP_JS = readFileSync('apps/dream-shell/src/shell/app.js', 'utf8');
const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');
const SHELL_CSS = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');

installDomStubs();

function stubHover(matches: boolean): void {
  const mql = {
    matches,
    media: '(hover: hover)',
    addEventListener(): void {},
    removeEventListener(): void {},
    addListener(): void {},
    removeListener(): void {},
    onchange: null,
    dispatchEvent(): boolean {
      return true;
    },
  };
  (window as unknown as { matchMedia: unknown }).matchMedia = () => mql;
}

let root: Root | null = null;
const calls: string[] = [];

function dreamActions(): DreamActions {
  return {
    setTab: (t) => calls.push('tab:' + t),
    setView: (v) => calls.push('view:' + v),
    setOriginCollapsed: (c) => calls.push('origin:' + String(c)),
    merge: () => calls.push('merge'),
    discard: () => calls.push('discard'),
  };
}

function chromeActions(): ChromeActions {
  return {
    toggleSide: () => calls.push('side'),
    setShelfView: (v) => calls.push('shelfView:' + v),
  };
}

/** 按 index.html 的 F8 挂载点搭最小 DOM（#reactDream 内先放 #dreamLayer 的静态头/尾 + 挂载点）。 */
function buildDreamDom(): void {
  document.body.innerHTML = `
    <section id="dreamLayer" data-tab="steps" hidden>
      <header class="dream-top"><div class="title"><span class="doc" id="dreamDocTitle"></span></div></header>
      <div id="reactDream" class="rd-slot"></div>
      <div class="dream-mbar" id="dreamMBar"><span id="dreamMBMeta"></span><button id="dreamMDiscard"></button><button id="dreamMMerge" disabled></button></div>
    </section>
    <div id="reactChrome" hidden></div>
    <header class="topbar"><span class="rd-slot" id="slotSideToggle"></span></header>
    <div class="shelf-toolbar"><span class="rd-slot" id="slotShelfViewSeg"></span></div>
  `;
}

function mountDreamIsland(): void {
  act(() => {
    root = mountDream(document.getElementById('reactDream'), { actions: dreamActions() });
  });
}

function mountChromeIsland(): void {
  const host = document.getElementById('reactChrome')!;
  const r = createRoot(host);
  reactAct(() => r.render(<ChromeIsland actions={chromeActions()} />));
  roots.push(r);
}

const roots: Root[] = [];

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  resetDream();
  resetChrome();
  stubHover(true);
  buildDreamDom();
});

afterEach(() => {
  cleanup();
  act(() => root?.unmount());
  root = null;
  for (const r of roots.splice(0)) reactAct(() => r.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/* ============================ F8 · 梦境 tabs（#13） ============================ */

describe('F8 · #dreamTabs → kit/Tabs', () => {
  it('tablist + 3 tab + 3 tabpanel；aria-controls / aria-labelledby 成对；无手写 aria-selected', () => {
    mountDreamIsland();
    const list = document.getElementById('dreamTabs')!;
    expect(list.getAttribute('role')).toBe('tablist');
    expect(list.getAttribute('aria-label')).toBe('梦境视图');
    expect(list.className).toContain('dream-tabs');
    const tabs = [...list.querySelectorAll('[role="tab"]')] as HTMLElement[];
    expect(tabs.map((t) => t.getAttribute('data-dtab'))).toEqual(['steps', 'staged', 'origin']);
    for (const t of tabs) {
      const id = t.getAttribute('aria-controls');
      expect(id, `${t.dataset.dtab} 缺 aria-controls`).toBeTruthy();
      const panel = document.getElementById(id!)!;
      expect(panel.getAttribute('role')).toBe('tabpanel');
      expect(panel.getAttribute('aria-labelledby')).toBe(t.id);
    }
    // 三栏都 keepMounted（hidden/inert 被覆写为 false）：桌面并排三栏、手机 CSS 切
    const panels = [...document.querySelectorAll('[role="tabpanel"]')] as HTMLElement[];
    expect(panels.length).toBe(3);
    for (const p of panels) {
      expect(p.hasAttribute('hidden')).toBe(false);
      expect(p.hasAttribute('inert')).toBe(false);
    }
    // 面板保留原布局类名 + aria-label
    const cls = panels.map((p) => p.className).join(' ');
    expect(cls).toContain('origin-pane');
    expect(cls).toContain('staged-pane');
    expect(cls).toContain('dream-pane');
    expect(document.querySelector('#dreamGrid > section.origin-pane')).not.toBeNull();
    expect(document.querySelector('#dreamGrid > aside.staged-pane')).not.toBeNull();
    expect(document.querySelector('#dreamGrid > aside.dream-pane')).not.toBeNull();
    // roving tabindex：选中的 0，其余 -1
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
  });

  it('受控：click tab → actions.setTab；快照 tab 变化 → aria-selected + #dreamLayer[data-tab] 同步', () => {
    mountDreamIsland();
    const staged = document.querySelector('#dreamTabs [data-dtab="staged"]') as HTMLElement;
    act(() => {
      fireEvent.click(staged);
    });
    expect(calls).toContain('tab:staged');

    // app.js 侧：改 dream.tab + setDream → 岛重渲染 + effect 写 #dreamLayer.dataset.tab
    act(() => {
      setDream({ tab: 'staged' });
    });
    expect(staged.getAttribute('aria-selected')).toBe('true');
    expect((document.getElementById('dreamTabSteps') as HTMLElement).getAttribute('aria-selected')).toBe('false');
    expect(document.getElementById('dreamLayer')!.dataset.tab).toBe('staged');
    // roving：staged 0、其余 -1
    expect(staged.getAttribute('tabindex')).toBe('0');
  });

  it('暂存稿 tab 计数 / staged-count / delta / 两条 meta / 合并禁用态 都随快照渲染', () => {
    setDream({
      stagedCount: 4,
      stagedDelta: 12,
      steps: 2,
      stepMeta: '第 3 步 / 共 6 步',
      mergeDisabled: false,
    });
    mountDreamIsland();
    expect(document.getElementById('dreamTabStaged')!.textContent).toBe(' · 4 段');
    expect(document.getElementById('stagedCount')!.textContent).toBe('全文 · 4 段');
    expect(document.getElementById('stagedDelta')!.textContent).toBe('+12 字');
    expect(document.getElementById('dreamBarMeta')!.textContent).toBe('2 步 · 暂存稿 +12 字');
    expect(document.getElementById('dreamStepMeta')!.textContent).toBe('第 3 步 / 共 6 步');
    expect((document.getElementById('dreamMerge') as HTMLButtonElement).disabled).toBe(false);

    act(() => {
      setDream({ view: 'diff', stagedCount: 2, steps: 0, mergeDisabled: true });
    });
    expect(document.getElementById('stagedCount')!.textContent).toBe('diff · 2 段');
    expect(document.getElementById('stagedBody')!.className).toContain('diff');
    expect((document.getElementById('dreamMerge') as HTMLButtonElement).disabled).toBe(true);
  });

  it('合并/丢弃按钮 → actions.merge / actions.discard（#dreamDiscard 无 listener，走 React onClick）', () => {
    setDream({ mergeDisabled: false });
    mountDreamIsland();
    act(() => {
      fireEvent.click(document.getElementById('dreamMerge')!);
      fireEvent.click(document.getElementById('dreamDiscard')!);
    });
    expect(calls).toEqual(['merge', 'discard']);
  });

  it('正文三块容器在位（#dreamBody / #stagedBody / #originBody），React 侧不渲染子节点（内容仍归 app.js）', () => {
    mountDreamIsland();
    for (const id of ['dreamBody', 'stagedBody', 'originBody']) {
      const el = document.getElementById(id);
      expect(el, id).not.toBeNull();
      expect(el!.childNodes.length).toBe(0);
    }
    // app.js 命令式填进去的节点 React 不管（不会被重渲染清掉）
    const b = document.getElementById('dreamBody')!;
    b.appendChild(document.createElement('p'));
    act(() => {
      setDream({ stepMeta: '已完成' });
    });
    expect(b.childNodes.length).toBe(1);
  });
});

/* ============================ F8 · 分段 ToggleGroup（#13） ============================ */

describe('F8 · #stagedDiffSeg → kit/ToggleGroup', () => {
  it('role=group + aria-label 照旧；两个 Toggle 的 aria-pressed 原语代管；data-view 保留', () => {
    mountDreamIsland();
    const seg = document.getElementById('stagedDiffSeg')!;
    expect(seg.getAttribute('role')).toBe('group');
    expect(seg.getAttribute('aria-label')).toBe('全文或 diff');
    expect(seg.className).toContain('seg');
    const full = seg.querySelector('[data-view="full"]') as HTMLElement;
    const diff = seg.querySelector('[data-view="diff"]') as HTMLElement;
    expect(full.getAttribute('aria-pressed')).toBe('true');
    expect(diff.getAttribute('aria-pressed')).toBe('false');
    expect(full.textContent).toBe('全文');
    expect(diff.textContent).toBe('diff');
  });

  it('点 diff → actions.setView；值变 → aria-pressed + staged-body.diff 同步翻转', () => {
    mountDreamIsland();
    const diff = document.querySelector('#stagedDiffSeg [data-view="diff"]') as HTMLElement;
    act(() => {
      fireEvent.click(diff);
    });
    expect(calls).toContain('view:diff');
    act(() => {
      setDream({ view: 'diff' });
    });
    expect((document.querySelector('#stagedDiffSeg [data-view="diff"]') as HTMLElement).getAttribute('aria-pressed')).toBe('true');
    expect((document.querySelector('#stagedDiffSeg [data-view="full"]') as HTMLElement).getAttribute('aria-pressed')).toBe('false');
    expect(document.getElementById('stagedBody')!.className).toBe('staged-body diff');
  });
});

describe('F8 · #shelfViewSeg → kit/ToggleGroup（ChromeIsland）', () => {
  it('role=group + aria-label；卡片/列表 data-view；点列表 → actions.setShelfView；快照翻转 aria-pressed', () => {
    mountChromeIsland();
    const seg = document.getElementById('shelfViewSeg')!;
    expect(seg.getAttribute('role')).toBe('group');
    expect(seg.getAttribute('aria-label')).toBe('书架视图');
    expect(seg.className).toContain('seg');
    const grid = seg.querySelector('[data-view="grid"]') as HTMLElement;
    const list = seg.querySelector('[data-view="list"]') as HTMLElement;
    expect(grid.textContent).toBe('卡片');
    expect(list.textContent).toBe('列表');
    expect(grid.getAttribute('aria-pressed')).toBe('true');

    act(() => {
      fireEvent.click(list);
    });
    expect(calls).toContain('shelfView:list');
    act(() => {
      setChrome({ shelfView: 'list' });
    });
    expect((document.querySelector('#shelfViewSeg [data-view="list"]') as HTMLElement).getAttribute('aria-pressed')).toBe('true');
    expect((document.querySelector('#shelfViewSeg [data-view="grid"]') as HTMLElement).getAttribute('aria-pressed')).toBe('false');
  });
});

/* ============================ F8 · tooltip 3 个触发器（#10） ============================ */

describe('F8 · #10 originToggle / originReopen / sideToggle → kit/TipButton', () => {
  function mountBoth(): void {
    mountDreamIsland();
    mountChromeIsland();
  }

  it('三个触发器都是真按钮、id/class 照旧，且都不带原生 title', () => {
    mountBoth();
    const ot = document.getElementById('originToggle')!;
    expect(ot.tagName).toBe('BUTTON');
    expect(ot.className).toContain('origin-toggle');
    expect(ot.hasAttribute('title')).toBe(false);
    expect(ot.getAttribute('aria-controls')).toBe('dreamGrid');
    expect(ot.getAttribute('aria-expanded')).toBe('true');
    expect(ot.textContent).toBe('收起');

    const orr = document.getElementById('originReopen')!;
    expect(orr.tagName).toBe('BUTTON');
    expect(orr.className).toContain('origin-reopen');
    expect(orr.hasAttribute('title')).toBe(false);
    expect(orr.hasAttribute('hidden')).toBe(true); // 初始未收起 → 展开按钮隐藏

    const st = document.getElementById('sideToggle')!;
    expect(st.tagName).toBe('BUTTON');
    expect(st.className).toContain('side-toggle');
    expect(st.hasAttribute('title')).toBe(false);
    expect(st.getAttribute('aria-label')).toBe('收起章节列表');
    expect(st.getAttribute('aria-expanded')).toBe('true');
    expect(st.textContent).toBe('☰');
  });

  it('origin 折叠快照联动：#dreamGrid.origin-collapsed / 按钮文案 / aria-expanded / originReopen.hidden', () => {
    mountBoth();
    act(() => {
      setDream({ originCollapsed: true });
    });
    expect(document.getElementById('dreamGrid')!.className).toContain('origin-collapsed');
    const ot = document.getElementById('originToggle')!;
    expect(ot.textContent).toBe('展开');
    expect(ot.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById('originReopen')!.hasAttribute('hidden')).toBe(false);

    act(() => {
      fireEvent.click(ot);
    });
    expect(calls).toContain('origin:true');
    act(() => {
      fireEvent.click(document.getElementById('originReopen')!);
    });
    expect(calls).toContain('origin:false');

    act(() => {
      setDream({ originCollapsed: false });
    });
    expect(document.getElementById('dreamGrid')!.className).not.toContain('origin-collapsed');
    expect(document.getElementById('originReopen')!.hasAttribute('hidden')).toBe(true);
    expect(document.getElementById('originToggle')!.textContent).toBe('收起');
  });

  it('sideToggle 点击 → actions.toggleSide；sideCollapsed 快照翻转 aria-label/aria-expanded', () => {
    mountBoth();
    act(() => {
      fireEvent.click(document.getElementById('sideToggle')!);
    });
    expect(calls).toContain('side');
    act(() => {
      setChrome({ sideCollapsed: true });
    });
    const st = document.getElementById('sideToggle')!;
    expect(st.getAttribute('aria-label')).toBe('展开章节列表');
    expect(st.getAttribute('aria-expanded')).toBe('false');
  });

  it('tooltip：首个 400ms（fake timers）；aria-describedby 指向 role=tooltip 的 popup', () => {
    vi.useFakeTimers();
    try {
      mountBoth();
      const btn = document.getElementById('originToggle')!;
      act(() => {
        fireEvent.mouseEnter(btn);
      });
      act(() => {
        fireEvent.mouseMove(btn, { movementX: 5, movementY: 5 });
      });
      act(() => {
        vi.advanceTimersByTime(TOOLTIP_DELAY_MS - 1);
      });
      expect(document.querySelector('.ui-tooltip-popup')).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1 + 64);
      });
      const popup = document.querySelector('.ui-tooltip-popup');
      expect(popup).not.toBeNull();
      expect(popup!.textContent).toBe('收起原文');
      const described = btn.getAttribute('aria-describedby');
      expect(described).toBeTruthy();
      expect(document.getElementById(described!)).toBe(popup);
      expect(popup!.getAttribute('role')).toBe('tooltip');
    } finally {
      vi.useRealTimers();
    }
  });

  it('hover:none（手机）→ 退化成裸按钮：不挂 tooltip，hover 不出 popup', () => {
    vi.useFakeTimers();
    try {
      stubHover(false);
      mountBoth();
      const btn = document.getElementById('originToggle')!;
      act(() => {
        fireEvent.mouseEnter(btn);
        fireEvent.mouseMove(btn, { movementX: 5, movementY: 5 });
      });
      act(() => {
        vi.advanceTimersByTime(TOOLTIP_DELAY_MS + 100);
      });
      expect(document.querySelector('.ui-tooltip-popup')).toBeNull();
      expect(btn.hasAttribute('title')).toBe(false);
      expect(btn.hasAttribute('data-base-ui-tooltip-trigger')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

/* ============================ 纯函数 / store ============================ */

describe('F8 · 快照工具', () => {
  it('dreamMetaText / stagedCountText 逐字旧文案', () => {
    expect(dreamMetaText(0, 0)).toBe('0 步 · 暂存稿 +0 字');
    expect(dreamMetaText(3, 17)).toBe('3 步 · 暂存稿 +17 字');
    expect(stagedCountText('full', 3)).toBe('全文 · 3 段');
    expect(stagedCountText('diff', 5)).toBe('diff · 5 段');
  });

  it('同值补丁不通知；resetDream/resetChrome 回初值；mount(null) no-op', () => {
    let n = 0;
    const off = subscribeDream(() => (n += 1));
    setDream({ tab: 'steps' });
    expect(n).toBe(0);
    setDream({ tab: 'staged' });
    expect(n).toBe(1);
    off();
    expect(getDream().tab).toBe('staged');
    resetDream();
    expect(getDream().tab).toBe('steps');

    let m = 0;
    const offC = subscribeChrome(() => (m += 1));
    setChrome({ shelfView: 'grid' });
    expect(m).toBe(0);
    setChrome({ shelfView: 'list' });
    expect(m).toBe(1);
    offC();
    expect(getChrome().shelfView).toBe('list');
    resetChrome();
    expect(getChrome().shelfView).toBe('grid');

    expect(mountDream(null, { actions: dreamActions() })).toBeNull();
    expect(mountChrome(null, { actions: chromeActions() })).toBeNull();
    expect(typeof useDream).toBe('function');
    expect(typeof useChrome).toBe('function');
  });

  it('DreamIsland / ChromeIsland 可直接渲染（受控壳），未 mount 时不崩', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    reactAct(() => r.render(<DreamIsland actions={dreamActions()} />));
    reactAct(() => r.render(<ChromeIsland actions={chromeActions()} />));
    reactAct(() => r.unmount());
  });
});

/* ============================ app.js / index.html / CSS 接线（静态断言） ============================ */

describe('F8 · 接线静态断言（迁哪删哪）', () => {
  const code = blankComments(APP_JS);

  it('index.html：旧 #dreamTabs / #stagedDiffSeg / #shelfViewSeg / #originToggle / #sideToggle 静态节点全删，换挂载点', () => {
    expect(INDEX_HTML).not.toContain('id="dreamTabs"');
    expect(INDEX_HTML).not.toContain('id="stagedDiffSeg"');
    expect(INDEX_HTML).not.toContain('id="shelfViewSeg"');
    expect(INDEX_HTML).not.toContain('id="originToggle"');
    expect(INDEX_HTML).not.toContain('id="originReopen"');
    expect(INDEX_HTML).not.toContain('id="sideToggle"');
    expect(INDEX_HTML).toContain('id="reactDream"');
    expect(INDEX_HTML).toContain('id="reactChrome"');
    expect(INDEX_HTML).toContain('id="slotSideToggle"');
    expect(INDEX_HTML).toContain('id="slotShelfViewSeg"');
    // 旧静态 aria-pressed 的 seg 两处已删
    expect(INDEX_HTML).not.toContain('id="shelfViewSeg" role="group"');
  });

  it('app.js：旧 DOM 捕获 / 旧监听 / 手写 aria-pressed 循环全删', () => {
    for (const sel of [
      "$('#dreamTabs')",
      "$('#stagedDiffSeg')",
      "$('#shelfViewSeg')",
      "$('#originToggle')",
      "$('#originReopen')",
      "$('#sideToggle')",
      "$('#stagedCount')",
      "$('#stagedDelta')",
      "$('#originCount')",
      "$('#dreamStepMeta')",
      "$('#dreamBarMeta')",
      "$('#dreamMerge')",
      "$('#dreamTabStaged')",
      "$('#dreamDiscard')",
    ]) {
      expect(code, `旧捕获 ${sel} 应已删`).not.toContain(sel);
    }
    expect(code).not.toContain("stagedDiffSeg.addEventListener");
    expect(code).not.toContain("dreamTabs.addEventListener");
    expect(code).not.toContain("shelfViewSeg.addEventListener");
    expect(code).not.toContain("originToggle.addEventListener");
    expect(code).not.toContain("originReopen.addEventListener");
    expect(code).not.toContain("sideToggle.addEventListener");
    expect(code).not.toContain("$$('#dreamTabs button')");
    expect(code).not.toContain("$$('#shelfViewSeg button')");
    // 原生 title 的动态写入已删（F8 三个 tooltip 触发器换 kit/TipButton）
    expect(code).not.toContain("originToggle.title");
    expect(code).not.toContain("sideToggle.title");
    // F8 三个触发器的 title 文案只留在岛里（旧写法已删）；F9/F10 的 sbDoc/sbAi/ghostPillMain 不归 F8 管
  });

  it('app.js：挂载 + 快照桥接线（mountDream/mountChrome；真源仍在 app.js，STORAGE_KEYS 键不动）', () => {
    expect(code).toContain("mountDream(document.getElementById('reactDream')");
    expect(code).toContain("mountChrome(document.getElementById('reactChrome')");
    expect(code).toContain('setDream({');
    expect(code).toContain('setChrome({');
    expect(code).toContain('STORAGE_KEYS.originCollapsed');
    expect(code).toContain('STORAGE_KEYS.sidebarCollapsed');
    // 展开/收起文案与持久化键值不变
    expect(code).toContain("localStorage.getItem(LS_ORIGIN) === '1'");
    expect(code).toContain("localStorage.getItem(LS_SIDE) === '1'");
    expect(code).toContain("localStorage.setItem(LS_ORIGIN, collapsed ? '1' : '0')");
    expect(code).toContain("localStorage.setItem(LS_SIDE, sideCollapsed ? '1' : '0')");
    // 岛回调回注（tab / view / origin 折叠 / 侧栏 / 书架视图）
    expect(code).toContain('setTab: function (tab)');
    expect(code).toContain('setView: function (view)');
    expect(code).toContain('setOriginCollapsed: function (collapsed)');
    expect(code).toContain('toggleSide: function ()');
    expect(code).toContain('setShelfView: function (view)');
  });

  it('app.js：renderStaged / renderOrigin / renderDream / openDream 不再直接写旧节点文案（改推快照）', () => {
    const i = code.indexOf('function renderStaged()');
    const seg = code.slice(i, code.indexOf('function renderOrigin()', i));
    expect(seg).not.toContain('stagedCountEl');
    expect(seg).not.toContain('stagedDeltaEl');
    expect(seg).not.toContain('dreamBarMeta');
    expect(seg).not.toContain('dreamMergeBtn');
    expect(seg).not.toContain('dreamTabStaged');
    expect(seg).toContain('setDream({');
    const j = code.indexOf('function renderOrigin()');
    const seg2 = code.slice(j, code.indexOf('function renderDream()', j));
    expect(seg2).not.toContain('originCountEl');
    expect(seg2).toContain('setDream({ originCount:');
  });

  it('shell.css：三处 .seg 容器前缀已在（#shelfViewSeg/#stagedDiffSeg），#dreamTabs 显隐前缀已在', () => {
    expect(SHELL_CSS).toContain('#exFmtSeg.seg, #shelfViewSeg.seg, #stagedDiffSeg.seg');
    expect(SHELL_CSS).toContain('#dreamTabs.dream-tabs { display: none; }');
    expect(SHELL_CSS).toContain('#dreamTabs.dream-tabs { display: grid;');
    expect(SHELL_CSS).toContain('.dream-grid .origin-reopen[hidden] { display: none; }');
  });
});