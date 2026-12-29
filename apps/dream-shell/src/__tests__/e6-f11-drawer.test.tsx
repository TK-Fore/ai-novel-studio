// @vitest-environment jsdom
/**
 * F11 候选抽屉（#2 双态 / #18 Meter / 文风卡面板 React 化）行为测试。
 *
 * 覆盖：
 *  - store：同值不通知 / resetDrawer / 订阅；
 *  - ≥1240 宽屏：纯 <aside class="drawer" id="drawer">（无 role=dialog / 无 aria-modal / 无 Portal）；
 *    开合由 host.store 驱动；关闭时 children 不渲染；
 *  - <1240 窄屏：HostedDialog（layer:'cand'，escClosable=false）→ role=dialog + aria-modal + backdrop；
 *    Esc 走 layerStack.closeTop 单层关（onOpenChange(false,'layer')），backdrop 点关走 'api'；
 *  - 候选卡：改写族 delta / 连写族 label + 本地草稿徽标 / loading 文案 / 点击 card → candPick(idx)；
 *    apply / close / 手机抓杆下拉（dy>80）→ close；
 *  - 文风卡面板（mode='style'）：StylePanel 空态（Meter role=progressbar aria-valuenow 0 / max 8 / aria-label，
 *    无 input/textarea）、guide 展开折叠、write/close/retry/tab 切层回注、layer=tune 占位、有卡只读；
 *  - 静态接线：index.html / app.js / shell.css。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactDialogHost } from '../ui/kit/react';
import { DrawerIsland, mountDrawer, type DrawerActions } from '../ui/features/drawer/DrawerIsland';
import { DRAWER_INITIAL, getDrawer, resetDrawer, setDrawer, subscribeDrawer } from '../ui/features/drawer/drawer-store';
import {
  STYLE_COPY,
  openStylePanelState,
  stylePanelFailed,
  stylePanelWithCard,
} from '../ui/features/continuation/state';
import { buildStyleCard, type StyleCard, type StyleSample } from '@novel/usecase';
import { blankComments, shellSources } from './e2-source';

installDomStubs();

const APP_JS = shellSources();
const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');
const SHELL_CSS = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');

function stubMedia(wide: boolean, phone = false): void {
  const mql = (query: string) => ({
    matches: query.includes('min-width: 1240px') ? wide : query.includes('max-width: 767px') ? phone : false,
    media: query,
    addEventListener(): void {},
    removeEventListener(): void {},
    addListener(): void {},
    removeListener(): void {},
    onchange: null,
    dispatchEvent(): boolean {
      return true;
    },
  });
  (window as unknown as { matchMedia: unknown }).matchMedia = mql;
}

type MockActions = { [K in keyof DrawerActions]: ReturnType<typeof vi.fn> };
function makeActions(): MockActions {
  return {
    close: vi.fn(),
    apply: vi.fn(),
    candPick: vi.fn(),
    styleClose: vi.fn(),
    styleWriteFirst: vi.fn(),
    styleRetry: vi.fn(),
    styleSwitchLayer: vi.fn(),
    styleToggleRule: vi.fn(),
    styleApplyDraft: vi.fn(),
    styleResetDraft: vi.fn(),
    styleDismissDraft: vi.fn(),
  };
}
const asActions = (m: MockActions): DrawerActions => m as unknown as DrawerActions;

function setup(opts: { wide?: boolean; phone?: boolean } = {}) {
  stubMedia(opts.wide !== false, opts.phone === true);
  const stack = createLayerStack({ history: null });
  const host = createReactDialogHost(stack);
  const changes: Array<[boolean, string]> = [];
  const handle = host.register({
    id: 'cand',
    layer: 'cand',
    onOpenChange: (open, reason) => changes.push([open, reason]),
  });
  const actions = makeActions();
  const utils = renderWithServices(<DrawerIsland host={host} actions={asActions(actions)} />);
  return { stack, host, handle, changes, actions, ...utils };
}

function seedCand(over: Partial<Parameters<typeof setDrawer>[0]> = {}): void {
  setDrawer({
    mode: 'cand',
    title: '改写 · 2 个写法',
    ctx: { lead: '带入：', doc: '雾港来信', tail: ' · 选区 6 字' },
    loading: false,
    loadingText: '',
    isCont: false,
    source: '',
    cands: [
      { idx: 0, active: true, text: '他推开了门。', delta: '+1 字' },
      { idx: 1, active: false, text: '门开了。', delta: '-1 字' },
    ],
    style: null,
    ...over,
  });
}

function readyCard(): StyleCard {
  const choices = Array.from({ length: 8 }, (_, i) => ({
    id: `c${i}`,
    workId: 'w1',
    kind: 'accept' as const,
    anchorRef: { docId: 'd1', paraId: `p${i}`, at: 3 },
    createdAt: 1_000 + i * 60_000,
  }));
  const samples: StyleSample[] = [
    { chapter: '第 1 章', para: '1', text: '他推开门。风灌进来。', ai: false },
    { chapter: '第 1 章', para: '2', text: '“你来了。”她说。', ai: false },
  ];
  return buildStyleCard(samples, choices);
}

function wireAppEsc(stack: ReturnType<typeof createLayerStack>): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') stack.closeTop();
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

beforeEach(() => {
  resetDrawer();
  stubMedia(true, false);
});

afterEach(() => {
  cleanup();
  resetDrawer();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

/* ============================ store ============================ */

describe('F11 · drawer-store', () => {
  it('初值：mode=cand / 空 cands / style=null；同值 setDrawer 不通知', () => {
    expect(getDrawer()).toEqual(DRAWER_INITIAL);
    let n = 0;
    const off = subscribeDrawer(() => (n += 1));
    setDrawer({ title: '' });
    expect(n).toBe(0);
    setDrawer({ title: '改写 · 1 个写法' });
    expect(n).toBe(1);
    expect(getDrawer().title).toBe('改写 · 1 个写法');
    off();
    setDrawer({ title: 'x' });
    expect(n).toBe(1);
  });

  it('resetDrawer 回到初值（cands 清空、style=null）', () => {
    seedCand();
    resetDrawer();
    expect(getDrawer()).toEqual(DRAWER_INITIAL);
  });
});

/* ============================ 宽屏（≥1240）：纯 aside ============================ */

describe('F11 · ≥1240：纯 <aside> 栅格列（不挂 Dialog）', () => {
  it('未开：aside#drawer 常在但无 open、aria-hidden=true、不渲染任何内容；无 role=dialog / 无 aria-modal', () => {
    setup({ wide: true });
    const aside = document.getElementById('drawer')!;
    expect(aside.tagName).toBe('ASIDE');
    expect(aside.classList.contains('open')).toBe(false);
    expect(aside.getAttribute('aria-hidden')).toBe('true');
    expect(aside.getAttribute('role')).toBeNull();
    expect(aside.getAttribute('aria-modal')).toBeNull();
    expect(aside.querySelector('#candList')).toBeNull();
    expect(document.querySelector('.drawer-backdrop')).toBeNull();
  });

  it('打开：host.handle.open() → aside.classList open + aria-hidden=false；关 → 内容卸载、无弹层语义', async () => {
    const { handle, stack } = setup({ wide: true });
    act(() => handle.open());
    expect(stack.isOpen('cand')).toBe(true);
    const aside = await waitFor(() => {
      const el = document.getElementById('drawer')!;
      if (!el.classList.contains('open')) throw new Error('not open yet');
      return el;
    });
    expect(aside.getAttribute('aria-hidden')).toBe('false');
    expect(aside.getAttribute('data-mode')).toBeNull();
    expect(aside.getAttribute('aria-modal')).toBeNull();
    // 焦点不被弹层圈走：不出现 role=dialog
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    act(() => handle.close());
    await waitFor(() => expect(aside.classList.contains('open')).toBe(false));
  });

  it('改写候选：标题 / 带入行 / 两张卡（data-idx / data-active / delta）/ 点卡 → candPick(idx)', async () => {
    const { handle, actions } = setup({ wide: true });
    seedCand();
    act(() => handle.open());
    await waitFor(() => expect(document.getElementById('candList')).not.toBeNull());
    expect(document.getElementById('drawerTitle')!.textContent).toBe('改写 · 2 个写法');
    const ctx = document.getElementById('drawerContext')!;
    expect(ctx.textContent).toContain('带入：');
    expect(ctx.querySelector('b')!.textContent).toBe('雾港来信');
    expect(ctx.textContent).toContain('选区 6 字');
    const cards = Array.from(document.querySelectorAll<HTMLButtonElement>('#candList .cand'));
    expect(cards).toHaveLength(2);
    expect(cards[0]!.dataset.idx).toBe('0');
    expect(cards[0]!.dataset.active).toBe('true');
    expect(cards[1]!.dataset.active).toBe('false');
    expect(cards[0]!.querySelector('.cand-delta')!.textContent).toBe('+1 字');
    expect(cards[1]!.querySelector('.cand-text')!.className).toBe('cand-text');
    expect(cards[1]!.dataset.source).toBeUndefined();
    fireEvent.click(cards[1]!);
    expect(actions.candPick).toHaveBeenCalledWith(1);
  });

  it('连写候选：source=template → data-source + .cand-label + 「本地草稿」徽标 + .plan-text', async () => {
    const { handle } = setup({ wide: true });
    seedCand({
      title: '续写 · 3 段方案',
      ctx: { lead: '为「雾港来信」第 2 段续写 3 段', doc: '', tail: '' },
      isCont: true,
      source: 'template',
      cands: [
        { idx: 0, active: true, text: '甲段\n\n乙段', label: '方案 1 · 2 段' },
        { idx: 1, active: false, text: '丙段', label: '方案 2 · 1 段' },
      ],
    });
    act(() => handle.open());
    await waitFor(() => expect(document.querySelector('#candList .cand')).not.toBeNull());
    const card = document.querySelector<HTMLButtonElement>('#candList .cand')!;
    expect(card.dataset.source).toBe('template');
    expect(card.querySelector('.cand-label')!.textContent).toBe('方案 1 · 2 段');
    expect(card.querySelector('.cand-src')!.textContent).toBe(STYLE_COPY.localDraft);
    expect(card.querySelector('.cand-text')!.className).toBe('cand-text plan-text');
    expect(card.querySelector('.cand-delta')).toBeNull();
  });

  it('loading：显示 loadingText，不渲染卡片；apply 按钮 → apply()；× / 主按钮 → close()', async () => {
    const { handle, actions } = setup({ wide: true });
    seedCand({ title: '改写 · 正在生成…', loading: true, loadingText: '正在调用 模型，请稍候…', cands: [] });
    act(() => handle.open());
    await waitFor(() => expect(document.querySelector('.cand-loading')).not.toBeNull());
    expect(document.querySelector('.cand-loading')!.textContent).toBe('正在调用 模型，请稍候…');
    expect(document.querySelectorAll('#candList .cand')).toHaveLength(0);
    fireEvent.click(document.getElementById('drawerApplyBtn')!);
    expect(actions.apply).toHaveBeenCalledTimes(1);
    fireEvent.click(document.getElementById('drawerClose')!);
    expect(actions.close).toHaveBeenCalledTimes(1);
  });

  it('mode=style：aside 带 data-mode="style"，内渲染 StylePanel（#stylePanel）', async () => {
    const { handle } = setup({ wide: true });
    setDrawer({ mode: 'style', style: openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }) });
    act(() => handle.open());
    await waitFor(() => expect(document.getElementById('stylePanel')).not.toBeNull());
    const aside = document.getElementById('drawer')!;
    expect(aside.getAttribute('data-mode')).toBe('style');
    expect(aside.getAttribute('aria-label')).toBe('文风卡面板');
  });
});

/* ============================ 窄屏（<1240）：HostedDialog ============================ */

describe('F11 · <1240：HostedDialog（layer:cand，escClosable=false）', () => {
  it('打开：Portal 出 role=dialog + aria-modal=true + .drawer-backdrop；关闭即卸载', async () => {
    const { handle, stack } = setup({ wide: false });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    act(() => handle.open());
    expect(stack.isOpen('cand')).toBe(true);
    expect(stack.names()).toEqual(['cand']);
    const dlg = await screen.findByRole('dialog');
    expect(dlg.id).toBe('drawer');
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(dlg.className).toContain('ui-dialog-popup');
    expect(dlg.className).toContain('drawer');
    expect(document.querySelector('.drawer-backdrop')).not.toBeNull();
    act(() => handle.close());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(stack.isOpen('cand')).toBe(false);
  });

  it('Esc：layerStack.closeTop() 单层关（reason=layer），原语不吞事件、不二次关', async () => {
    const { handle, stack, changes } = setup({ wide: false });
    const off = wireAppEsc(stack);
    act(() => handle.open());
    await screen.findByRole('dialog');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(stack.isOpen('cand')).toBe(false);
    expect(changes).toEqual([
      [true, 'api'],
      [false, 'layer'],
    ]);
    off();
  });

  it('点 backdrop → 原语请求关闭 → host.close()（reason=api，栈同步摘）', async () => {
    const { handle, stack, changes } = setup({ wide: false });
    act(() => handle.open());
    await screen.findByRole('dialog');
    const bd = document.querySelector<HTMLElement>('.drawer-backdrop')!;
    fireEvent.pointerDown(bd);
    fireEvent.pointerUp(bd);
    fireEvent.click(bd);
    await waitFor(() => expect(stack.isOpen('cand')).toBe(false));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(changes[changes.length - 1]).toEqual([false, 'api']);
  });

  it('手机抓杆下拉（dy>80）→ close()；非手机宽度/文风卡模式不触发', async () => {
    const a = setup({ wide: false, phone: true });
    seedCand();
    act(() => a.handle.open());
    await screen.findByRole('dialog');
    const grab = document.getElementById('drawerGrabber')!;
    fireEvent.touchStart(grab, { touches: [{ clientY: 100 }] });
    fireEvent.touchMove(grab, { touches: [{ clientY: 220 }] });
    fireEvent.touchEnd(grab, { touches: [{ clientY: 220 }] });
    expect(a.actions.close).toHaveBeenCalledTimes(1);
    // 非手机宽：同一手势不关
    cleanup();
    resetDrawer();
    document.body.innerHTML = '';
    const b = setup({ wide: false, phone: false });
    seedCand();
    act(() => b.handle.open());
    await screen.findByRole('dialog');
    const grab2 = document.getElementById('drawerGrabber')!;
    fireEvent.touchStart(grab2, { touches: [{ clientY: 100 }] });
    fireEvent.touchMove(grab2, { touches: [{ clientY: 220 }] });
    fireEvent.touchEnd(grab2, { touches: [{ clientY: 220 }] });
    expect(b.actions.close).not.toHaveBeenCalled();
  });
});

/* ============================ 文风卡面板（StylePanel） ============================ */

describe('F11 · StylePanel（React 版；#18 Meter 走 kit/Meter）', () => {
  function mountStyle(state: ReturnType<typeof openStylePanelState>) {
    setDrawer({ mode: 'style', style: state });
    const ctx = setup({ wide: true });
    act(() => ctx.handle.open());
    return ctx;
  }

  it('空态：标题 / 正文 / Meter（role=progressbar aria-valuenow=0 max=8）/ 两个出口；无 input/textarea', async () => {
    const empty = stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), buildStyleCard([], []));
    const { actions } = mountStyle(empty);
    await waitFor(() => expect(document.getElementById('stylePanel')).not.toBeNull());
    const panel = document.getElementById('stylePanel')!;
    expect(panel.querySelector('.style-panel-inner')!.getAttribute('role')).toBe('dialog');
    expect(panel.querySelector('.style-panel-inner')!.getAttribute('data-layer')).toBe('mine');
    expect(panel.textContent).toContain('还没有你的文风卡');
    expect(panel.textContent).toContain('已攒 0 / 8');
    const meter = panel.querySelector('[role="progressbar"]')!;
    expect(meter.className).toContain('ui-meter');
    expect(meter.getAttribute('aria-valuemin')).toBe('0');
    expect(meter.getAttribute('aria-valuemax')).toBe('8');
    expect(meter.getAttribute('aria-valuenow')).toBe('0');
    expect(meter.getAttribute('aria-label')).toBe('已攒文风卡');
    expect(panel.querySelectorAll('input, textarea, select')).toHaveLength(0);
    expect(panel.querySelector('[data-style-act="write"]')).not.toBeNull();
    expect(panel.querySelector('[data-style-act="guide"]')).not.toBeNull();
    fireEvent.click(panel.querySelector('[data-style-act="write"]')!);
    expect(actions.styleWriteFirst).toHaveBeenCalledTimes(1);
    fireEvent.click(panel.querySelector('[data-style-act="close"]')!);
    expect(actions.styleClose).toHaveBeenCalledTimes(1);
  });

  it('空态 guide：aria-expanded=false + .style-guide hidden；点一下展开（3 行）、再点收起', async () => {
    const empty = stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), buildStyleCard([], []));
    const { actions } = mountStyle(empty);
    await waitFor(() => expect(document.getElementById('stylePanel')).not.toBeNull());
    const btn = document.querySelector<HTMLButtonElement>('#stylePanel [data-style-act="guide"]')!;
    const guide = document.querySelector<HTMLElement>('#stylePanel .style-guide')!;
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(guide.hidden).toBe(true);
    fireEvent.click(btn);
    expect(guide.hidden).toBe(false);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(guide.querySelectorAll('.style-guide-line')).toHaveLength(3);
    expect(actions.styleWriteFirst).not.toHaveBeenCalled();
    fireEvent.click(btn);
    expect(guide.hidden).toBe(true);
  });

  it('loading：一行「正在读你的文风卡…」，不摆空态与 Meter', async () => {
    mountStyle(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }));
    await waitFor(() => expect(document.getElementById('stylePanel')).not.toBeNull());
    const panel = document.getElementById('stylePanel')!;
    expect(panel.textContent).toContain('正在读你的文风卡');
    expect(panel.textContent).not.toContain('还没有你的文风卡');
    expect(panel.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('error：错误文案 + retry → styleRetry()；不给空态那套', async () => {
    const { actions } = mountStyle(stylePanelFailed(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 })));
    await waitFor(() => expect(document.getElementById('stylePanel')).not.toBeNull());
    const panel = document.getElementById('stylePanel')!;
    expect(panel.textContent).toContain(STYLE_COPY.errorText);
    expect(panel.textContent).not.toContain('还没有你的文风卡');
    const retry = panel.querySelector('[data-style-act="retry"]')!;
    expect(retry).not.toBeNull();
    fireEvent.click(retry);
    expect(actions.styleRetry).toHaveBeenCalledTimes(1);
  });

  it('有卡：cardLine / 读感 4 行 / 规则行（data-enabled）+ 每条一个开关（S5a：文字仍不可编辑，无 textarea/select）', async () => {
    const withRules: StyleCard = {
      ...readyCard(),
      rules: [{ id: 'r1', kind: 'ban', text: '别写「仿佛」。', enabled: true }],
    };
    mountStyle(stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), withRules));
    await waitFor(() => expect(document.querySelector('#stylePanel .style-card')).not.toBeNull());
    const panel = document.getElementById('stylePanel')!;
    expect(panel.textContent).toContain(STYLE_COPY.cardLine(withRules.paraCount, withRules.choiceCount));
    expect(panel.textContent).toContain(STYLE_COPY.readOnlyNote);
    expect(panel.textContent).toContain('别写「仿佛」。');
    expect(panel.querySelectorAll('.style-readout-row')).toHaveLength(4);
    const rule = panel.querySelector('.style-rule')!;
    expect(rule.getAttribute('data-enabled')).toBe('true');
    expect(panel.querySelector('.style-rule-sym')!.textContent).toBe('⊘');
    // S5a：每条规则一个 role=switch（只改草稿），文字不可编辑（无 textarea / select / contenteditable）
    const sw = rule.querySelector('[role="switch"]')!;
    expect(sw).not.toBeNull();
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(panel.querySelectorAll('textarea, select, [contenteditable]')).toHaveLength(0);
    expect(panel.querySelector('[data-style-act="apply"]')).not.toBeNull();
  });

  it('tabs：两枚 role=tab + data-style-layer + aria-selected/data-active/is-active；点 → styleSwitchLayer', async () => {
    const { actions } = mountStyle(stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), readyCard()));
    await waitFor(() => expect(document.querySelector('#stylePanel .style-tab')).not.toBeNull());
    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('#stylePanel .style-tab'));
    expect(tabs).toHaveLength(2);
    expect(tabs.map((t) => t.dataset.styleLayer)).toEqual(['tune', 'mine']);
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    expect(tabs.map((t) => t.dataset.active)).toEqual(['false', 'true']);
    expect(tabs[1]!.classList.contains('is-active')).toBe(true);
    for (const t of Array.from(document.querySelectorAll<HTMLButtonElement>('#stylePanel button'))) {
      expect(t.type).toBe('button');
    }
    fireEvent.click(tabs[0]!);
    fireEvent.click(tabs[1]!);
    expect(actions.styleSwitchLayer.mock.calls).toEqual([['tune'], ['mine']]);
  });

  it('layer=tune 本期占位：一行说明，不渲染空态', async () => {
    mountStyle(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }, { layer: 'tune' }));
    await waitFor(() => expect(document.getElementById('stylePanel')).not.toBeNull());
    const panel = document.getElementById('stylePanel')!;
    expect(panel.textContent).toContain(STYLE_COPY.tuneNote);
    expect(panel.textContent).not.toContain('还没有你的文风卡');
  });
});

/* ============================ mountDrawer ============================ */

describe('F11 · mountDrawer', () => {
  it('mountDrawer(null) no-op；有容器时 flushSync 同步挂载出 #drawer', () => {
    stubMedia(true, false);
    const host = createReactDialogHost(createLayerStack({ history: null }));
    const actions = asActions(makeActions());
    expect(mountDrawer(null, { host, actions })).toBeNull();
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = mountDrawer(box, { host, actions });
    expect(root).not.toBeNull();
    expect(box.querySelector('aside#drawer')).not.toBeNull();
    act(() => root!.unmount());
  });
});

/* ============================ 静态接线 ============================ */

describe('F11 · 静态接线（index.html / app.js / shell.css）', () => {
  const code = blankComments(APP_JS);
  const bare = APP_JS.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  it('index.html：静态抽屉块/旧 scrim 全删；#reactDrawer 在 </main> 内、无 title=', () => {
    for (const id of ['drawerTitle', 'drawerContext', 'candList', 'drawerApplyBtn', 'drawerGrabber', 'drawerClose', 'stylePanel', 'drawerScrim']) {
      expect(INDEX_HTML, `#${id} 静态块应已删`).not.toContain(`id="${id}"`);
    }
    expect(INDEX_HTML).not.toContain('class="drawer"');
    expect(INDEX_HTML).not.toContain('class="drawer-scrim"');
    expect(INDEX_HTML).toContain('<div id="reactDrawer"></div>');
    const reactAt = INDEX_HTML.indexOf('id="reactDrawer"');
    expect(INDEX_HTML.indexOf('</main>')).toBeGreaterThan(reactAt);
    expect(HTML_NO_TITLE()).toBe(0);
    expect(INDEX_HTML).toContain('id="slotBookPick"');
  });

  it('app.js：旧抽屉 DOM 捕获/旧监听/旧 view 调用全删，F11 新接线在', () => {
    for (const s of ["$('#drawer')", "$('#candList')", "$('#drawerTitle')", "$('#drawerContext')", "$('#drawerScrim')", "$('#drawerApplyBtn')", "$('#drawerGrabber')", "$('#stylePanel')", "$('#drawerClose')"]) {
      expect(code, `${s} 已删`).not.toContain(s);
    }
    expect(code).not.toContain('bindStylePanel(');
    expect(code).not.toContain('renderStylePanel(');
    expect(code).not.toContain("drawer.dataset.mode");
    expect(code).not.toContain('drawer.classList.contains');
    expect(code).not.toContain("pushLayer('cand'");
    expect(code).not.toContain("closeLayer('cand')");
    expect(code).not.toContain('function renderContCands(');
    // 新接线
    expect(code).toContain('var candHost = createReactDialogHost(layerStack);');
    expect(code).toContain('var candDlg = candHost.register({');
    expect(code).toContain("id: 'cand'");
    expect(code).toContain("layer: 'cand'");
    expect(code).toContain("if (!open && from === 'layer') closeDrawer(true);");
    expect(code).toContain("mountDrawer(document.getElementById('reactDrawer'), {");
    expect(code).toContain('function pushDrawer()');
    expect(code).toContain('function pickCand(i)');
    expect(code).toContain('function candVMs()');
    expect(code).toContain('function pushStyle()');
    expect(code).toContain('setDrawer({');
    expect(code).toContain("if (getDrawer().mode === 'style') { closeStylePanel(fromPop); return; }");
    expect(code).toContain("if (drawerShown && getDrawer().mode !== 'style') {");
    expect(code).toContain('drawer: { open: drawerShown },');
    expect(code).toContain('if (!candDlg.isOpen()) updateToolbar();');
    expect(code).toContain('if (candDlg.isOpen()) return;');
    // 抓杆拖拽 / 旧点击监听已删
    expect(code).not.toContain("getElementById('drawerGrabber')");
    expect(code).not.toContain('stylePanel.addEventListener');
    // 旧 import 已删
    expect(code).not.toContain('continuation/view');
    expect(code).not.toContain('continuation/bind');
    expect(code).toContain("import { mountDrawer } from '../ui/features/drawer/DrawerIsland.tsx';");
    expect(code).toContain('../ui/features/drawer/drawer-store.ts');
    // 旧的裸 DOM 开合 class 写入不在（由岛按 host.store 渲染）
    expect(bare).not.toMatch(/\bdrawer\.classList\.(add|remove)\('open'\)/);
  });

  it('shell.css：#reactDrawer display:contents；窄屏 .ui-dialog-popup.drawer + backdrop；旧 .style-meter 已删', () => {
    const css = SHELL_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('#reactDrawer { display: contents; }');
    expect(css).toMatch(/\.drawer-backdrop\s*\{/);
    expect(css).toMatch(/\.ui-dialog-popup\.drawer\s*\{/);
    expect(css).toMatch(/@media \(max-width:\s*1239px\)/);
    expect(css).toMatch(/@media \(max-width:\s*767px\)/);
    expect(css).not.toContain('.style-meter {');
    expect(css).not.toContain('.style-meter-fill');
    expect(css).toContain('.style-meter-wrap');
    // kit.css 有 .ui-meter 本体
    const kitCss = readFileSync('apps/dream-shell/src/ui/kit/kit.css', 'utf8');
    expect(kitCss).toContain('.ui-meter {');
    expect(kitCss).toContain('.ui-meter-fill {');
  });
});

function HTML_NO_TITLE(): number {
  return (INDEX_HTML.match(/\btitle="/g) ?? []).length;
}
