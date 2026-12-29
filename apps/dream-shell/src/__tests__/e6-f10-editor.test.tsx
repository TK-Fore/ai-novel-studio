// @vitest-environment jsdom
/**
 * F10 编辑器核心（#4 选区工具条 Popover / #5 ghost pill + bar / #10 状态条 tooltip）行为测试。
 *
 * 覆盖：
 *  - #4 SelToolbar：Hosted Popover 受控（selHost/selDlg layer:'sel' prio 20 守卫层）、非模态（无 backdrop、
 *    不抢焦点）、四键 + × 回注 actions.act、Esc 经 layerStack.closeTop 单层关（escClosable=false 不吞）、
 *    点外关（actions.dismiss）、role=toolbar / aria-label / .ui-popover-popup.sel-toolbar；
 *  - #5 GhostLayer：pill（TipButton 主按钮 + gp-txt + ▾ aria-haspopup/expanded/hidden）、is-pending、
 *    bar 三键 [data-gb]、placeAfter 对账落 fixed 坐标（editorPane 实测矩形）、tooltip 400ms；
 *  - #10 StatusSlots：sbDoc/sbAi → TipSpan、sbModel → TipButton（点击 → openSettings）、类名 is-on/is-live/is-warn；
 *  - store：同值不通知 / resetEditor；mountEditor(null) no-op；
 *  - 静态接线：index.html 旧节点全删 + #reactEditor + 三个 slot；app.js 旧捕获/旧监听已删、新接线在；
 *    shell.css 的 .sel-positioner / .ui-popover-popup.sel-toolbar。
 */
import { readFileSync } from 'node:fs';
import { shellSources } from './e2-source';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack, LAYER_PRIORITY } from '../ui/services/layer-stack';
import { createReactMenuHost } from '../ui/kit/react';
import { TOOLTIP_DELAY_MS } from '../ui/kit/react';
import { EditorIsland, mountEditor, type EditorActions } from '../ui/features/editor/EditorIsland';
import { EDITOR_INITIAL, getEditor, resetEditor, setEditor, subscribeEditor } from '../ui/features/editor/editor-store';

installDomStubs();

const APP_JS = shellSources();
const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');
const SHELL_CSS = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');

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

type MockActions = { [K in keyof EditorActions]: ReturnType<typeof vi.fn> };
function makeActions(): MockActions {
  return {
    act: vi.fn(),
    dismiss: vi.fn(),
    openSettings: vi.fn(),
    ghostMain: vi.fn(),
    ghostMoreDown: vi.fn(),
    ghostMoreClick: vi.fn(),
    ghostBar: vi.fn(),
  } as MockActions;
}
const asActions = (m: MockActions): EditorActions => m as unknown as EditorActions;

function rect(l: number, t: number, r: number, b: number) {
  return { left: l, top: t, right: r, bottom: b, width: r - l, height: b - t, x: l, y: t, toJSON() {} };
}

/** 状态条三个 .rd-slot 占位（index.html 同形）。 */
function slots(): void {
  for (const id of ['slotSbDoc', 'slotSbAi', 'slotSbModel']) {
    const el = document.createElement('span');
    el.id = id;
    el.className = 'rd-slot';
    document.body.appendChild(el);
  }
}

function setup(opts: { withGhost?: boolean; slots?: boolean } = {}) {
  const stack = createLayerStack({ history: null });
  if (opts.withGhost) stack.pushGuard('ghost', () => {});
  const host = createReactMenuHost(stack);
  let closes = 0;
  const handle = host.register({
    id: 'sel',
    layer: 'sel',
    onOpenChange: (open, reason) => {
      if (!open && reason === 'layer') closes += 1;
    },
  });
  const actions = makeActions();
  const utils = renderWithServices(<EditorIsland host={host} actions={asActions(actions)} />);
  return { stack, host, handle, actions, closes: () => closes, ...utils };
}

function wireAppEsc(stack: ReturnType<typeof createLayerStack>) {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') stack.closeTop();
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

beforeEach(() => {
  stubHover(true);
  resetEditor();
  setEditor({ selL: 100, selT: 100, selR: 160, selB: 118 });
});

afterEach(() => {
  cleanup();
  resetEditor();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

/* ============================ #4 选区工具条 ============================ */

describe('F10 · #4 选区工具条（kit/Popover 非模态）', () => {
  it('打开 sel 守卫层（prio 20，不占历史）→ 渲染 role=toolbar + 四键 + sep + ×；关闭即卸载', async () => {
    const { stack, handle } = setup();
    expect(LAYER_PRIORITY.sel).toBe(20);
    act(() => handle.open());
    expect(stack.isOpen('sel')).toBe(true);
    const bar = await screen.findByRole('toolbar', { name: '选中内容的操作' });
    expect(bar.classList.contains('sel-toolbar')).toBe(true);
    expect(bar.classList.contains('ui-popover-popup')).toBe(true);
    expect(bar.id).toBe('selToolbar');
    const acts = Array.from(bar.querySelectorAll('.sel-act')).map((b) => b.getAttribute('data-act'));
    expect(acts).toEqual(['改写', '扩写', '精简', '续写']);
    expect(bar.querySelector('.sel-sep')).not.toBeNull();
    expect(bar.querySelector('#selClose')!.getAttribute('aria-label')).toBe('取消选中');
    // modal=false：无 backdrop
    expect(document.querySelector('.ui-backdrop, .internal-backdrop')).toBeNull();
    act(() => handle.close());
    await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
    expect(stack.isOpen('sel')).toBe(false);
  });

  it('点击四键 / × → actions.act 回注（不改开合，由 app.js 决定）', async () => {
    const { handle, actions } = setup();
    act(() => handle.open());
    await screen.findByRole('toolbar');
    const bar = screen.getByRole('toolbar');
    fireEvent.click(bar.querySelector('[data-act="改写"]')!);
    fireEvent.click(bar.querySelector('[data-act="续写"]')!);
    fireEvent.click(document.getElementById('selClose')!);
    expect(actions.act.mock.calls.map((c) => c[0])).toEqual(['改写', '续写', 'close']);
  });

  it('不抢焦点：打开后 activeElement 仍不在工具条里（initialFocus/finalFocus=false）', async () => {
    const { handle } = setup();
    act(() => handle.open());
    const bar = await screen.findByRole('toolbar');
    await waitFor(() => expect(bar).toBeTruthy());
    expect(bar.contains(document.activeElement)).toBe(false);
  });

  it('Esc 单一权威：escClosable=false 不吞 → document 的 layerStack.closeTop() 关 sel 层；ghost(30) 同开时按 prio 先 ghost 后 sel', async () => {
    const { stack, handle, closes } = setup();
    const off = wireAppEsc(stack);
    try {
      act(() => handle.open());
      await screen.findByRole('toolbar');
      let observed = 0;
      const probe = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') observed += 1;
      };
      document.addEventListener('keydown', probe);
      fireEvent.keyDown(screen.getByRole('toolbar'), { key: 'Escape' });
      document.removeEventListener('keydown', probe);
      await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
      // 原语没吞事件（document 监听仍收到）+ sel 层被 closeTop 摘掉 + onOpenChange 'layer' 收到 1 次
      expect(observed).toBe(1);
      expect(stack.isOpen('sel')).toBe(false);
      expect(closes()).toBe(1);
    } finally {
      off();
    }
  });

  it('点外（pointerDown 在别的元素）→ 原语请求关闭 → actions.dismiss（app.js 的 dismiss 再 hideToolbar 收层）', async () => {
    const { handle, actions } = setup();
    // 与 app.js 接线等价：actions.dismiss → clearSelection + hideToolbar()（selDlg.close()）
    actions.dismiss.mockImplementation(() => {
      handle.close();
    });
    const out = document.createElement('div');
    out.id = 'outsideProbe';
    document.body.appendChild(out); // 必须在打开前就在 DOM（inert 标记之外）
    act(() => handle.open());
    await screen.findByRole('toolbar');
    // modal=false：outsidePressEvent mouse='intentional'（pointerdown + mouseup 同一元素才算点外）
    fireEvent.pointerDown(out, { button: 0, pointerType: 'mouse' });
    fireEvent.pointerUp(out, { button: 0, pointerType: 'mouse' });
    fireEvent.mouseDown(out, { button: 0 });
    fireEvent.mouseUp(out, { button: 0 });
    fireEvent.click(out);
    await waitFor(() => expect(actions.dismiss).toHaveBeenCalled());
    expect(handle.isOpen()).toBe(false);
    await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
  });

  it('锚点随选区 snapshot 变化（selL/T/R/B）——positioner 存在且包着 popup', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByRole('toolbar');
    const popup = document.getElementById('selToolbar')!;
    const pos = popup.parentElement!;
    expect(pos.classList.contains('sel-positioner')).toBe(true);
    act(() => setEditor({ selL: 300, selT: 320, selR: 360, selB: 338 }));
    expect(document.getElementById('selToolbar')!.parentElement!.classList.contains('sel-positioner')).toBe(true);
  });
});

/* ============================ #5 ghost pill / bar ============================ */

describe('F10 · #5 ghost pill + ghost bar', () => {
  it('默认隐藏；快照驱动显隐/文案/▾/is-pending/aria-expanded', () => {
    const actions = makeActions();
    renderWithServices(<EditorIsland host={createReactMenuHost(createLayerStack({ history: null }))} actions={asActions(actions)} />);
    const pill = document.getElementById('ghostPill')!;
    const bar = document.getElementById('ghostBar')!;
    const main = document.getElementById('ghostPillMain')!;
    const more = document.getElementById('ghostPillMore')!;
    expect(pill.hidden).toBe(true);
    expect(bar.hidden).toBe(true);
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.hidden).toBe(true);
    expect(pill.querySelector('.gp-ico')!.textContent).toBe('✦');

    act(() =>
      setEditor({ ghostHidden: false, ghostShowMore: true, ghostExpanded: true, ghostPending: true, ghostText: '正在续写…', ghostTip: '点击取消这次续写' }),
    );
    expect(pill.hidden).toBe(false);
    expect(pill.classList.contains('is-pending')).toBe(true);
    expect(more.hidden).toBe(false);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('ghostPillTxt')!.textContent).toBe('正在续写…');
    expect(main.getAttribute('title')).toBeNull(); // 原生 title 已删（TipButton）

    act(() => setEditor({ ghostPending: false, ghostText: '续写', ghostBarHidden: false }));
    expect(pill.classList.contains('is-pending')).toBe(false);
    expect(document.getElementById('ghostPillTxt')!.textContent).toBe('续写');
    expect(bar.hidden).toBe(false);
    const gbs = Array.from(bar.querySelectorAll('[data-gb]')).map((b) => b.getAttribute('data-gb'));
    expect(gbs).toEqual(['accept', 'cycle', 'dismiss']);
    expect(bar.querySelector('[data-gb="accept"]')!.classList.contains('gb-primary')).toBe(true);
    expect(bar.querySelectorAll('kbd').length).toBe(3);
  });

  it('点击回注：主按钮 / ▾ pointerdown+click / bar 三键', () => {
    const actions = makeActions();
    renderWithServices(<EditorIsland host={createReactMenuHost(createLayerStack({ history: null }))} actions={asActions(actions)} />);
    act(() => setEditor({ ghostHidden: false, ghostBarHidden: false, ghostShowMore: true }));
    fireEvent.click(document.getElementById('ghostPillMain')!);
    fireEvent.pointerDown(document.getElementById('ghostPillMore')!);
    fireEvent.click(document.getElementById('ghostPillMore')!);
    fireEvent.click(document.querySelector('[data-gb="accept"]')!);
    fireEvent.click(document.querySelector('[data-gb="cycle"]')!);
    fireEvent.click(document.querySelector('[data-gb="dismiss"]')!);
    expect(actions.ghostMain).toHaveBeenCalledTimes(1);
    expect(actions.ghostMoreDown).toHaveBeenCalledTimes(1);
    expect(actions.ghostMoreClick).toHaveBeenCalledTimes(1);
    expect(actions.ghostBar.mock.calls.map((c) => c[0])).toEqual(['accept', 'cycle', 'dismiss']);
  });

  it('mousedown 不抢焦点：pill / bar preventDefault（main 按钮不例外）', () => {
    const actions = makeActions();
    renderWithServices(<EditorIsland host={createReactMenuHost(createLayerStack({ history: null }))} actions={asActions(actions)} />);
    const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    document.getElementById('ghostPill')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    const ev2 = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    document.getElementById('ghostBar')!.dispatchEvent(ev2);
    expect(ev2.defaultPrevented).toBe(true);
  });

  it('定位对账：ghost 快照矩形经 placeAfter 落 left/top（editorPane 实测矩形）', () => {
    const pane = document.createElement('div');
    pane.id = 'editorPane';
    pane.getBoundingClientRect = () => rect(0, 0, 800, 600) as unknown as DOMRect;
    document.body.appendChild(pane);
    const actions = makeActions();
    renderWithServices(<EditorIsland host={createReactMenuHost(createLayerStack({ history: null }))} actions={asActions(actions)} />);
    // 锚点 100,100,150,120 → placeAfter(..., {w:90,h:26}, pane, 8)：贴右侧
    act(() => setEditor({ ghostHidden: false, ghostL: 100, ghostT: 100, ghostR: 150, ghostB: 120 }));
    const pill = document.getElementById('ghostPill')!;
    expect(pill.style.left).toBe('158px');
    expect(pill.style.top).toBe('97px');
    // ready 态 bar 用 gap 6
    act(() => setEditor({ ghostHidden: true, ghostBarHidden: false, ghostBarL: 100, ghostBarT: 100, ghostBarR: 150, ghostBarB: 120 }));
    const bar = document.getElementById('ghostBar')!;
    expect(bar.style.left).toBe('156px');
  });

  it('主按钮 tooltip：hover 400ms 才出，aria-describedby + role=tooltip；hover:none 退化裸按钮', () => {
    vi.useFakeTimers();
    try {
      stubHover(true);
      const actions = makeActions();
      renderWithServices(<EditorIsland host={createReactMenuHost(createLayerStack({ history: null }))} actions={asActions(actions)} />);
      act(() => setEditor({ ghostHidden: false }));
      const main = document.getElementById('ghostPillMain')!;
      act(() => {
        fireEvent.mouseEnter(main);
        fireEvent.mouseMove(main, { movementX: 5, movementY: 5 });
      });
      act(() => {
        vi.advanceTimersByTime(TOOLTIP_DELAY_MS - 1);
      });
      expect(document.querySelector('.ui-tooltip-popup')).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1 + 64);
      });
      const tip = document.querySelector('.ui-tooltip-popup');
      expect(tip).not.toBeNull();
      expect(tip!.getAttribute('role')).toBe('tooltip');
      expect(tip!.textContent).toBe('让 AI 接着这一段写下去（⌘↵）');
      expect(main.getAttribute('aria-describedby')).toBe('ghostPillMain-tip');

      cleanup();
      stubHover(false);
      renderWithServices(<EditorIsland host={createReactMenuHost(createLayerStack({ history: null }))} actions={asActions(actions)} />);
      act(() => setEditor({ ghostHidden: false }));
      const bare = document.getElementById('ghostPillMain')!;
      act(() => {
        fireEvent.mouseEnter(bare);
        fireEvent.mouseMove(bare, { movementX: 5, movementY: 5 });
      });
      act(() => {
        vi.advanceTimersByTime(TOOLTIP_DELAY_MS + 100);
      });
      expect(document.querySelector('.ui-tooltip-popup')).toBeNull();
      expect(bare.hasAttribute('title')).toBe(false);
      expect(bare.hasAttribute('data-base-ui-tooltip-trigger')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

/* ============================ #10 状态条 tooltip ============================ */

describe('F10 · #10 状态条（sbDoc/sbAi → TipSpan，sbModel → TipButton）', () => {
  it('portal 回 .rd-slot 占位：文案 / 类名 / 点击打开设置', () => {
    slots();
    const actions = makeActions();
    renderWithServices(<EditorIsland host={createReactMenuHost(createLayerStack({ history: null }))} actions={asActions(actions)} />);
    act(() =>
      setEditor({
        docTitle: '第 3 章 验收',
        aiText: '✦ AI 2 段 · 40%',
        aiOn: true,
        aiTip: 'AI 写入 2 段 / 共 5 段，占 40% 字数',
        modelText: 'GPT-X',
        modelTone: 'live',
        modelTip: '本地 · （点击打开设置）',
      }),
    );
    expect(document.getElementById('slotSbDoc')!.querySelector('#sbDoc')!.textContent).toBe('第 3 章 验收');
    const ai = document.getElementById('slotSbAi')!.querySelector('#sbAi')!;
    expect(ai.textContent).toBe('✦ AI 2 段 · 40%');
    expect(ai.classList.contains('is-on')).toBe(true);
    expect(ai.classList.contains('sb-ai')).toBe(true);
    const model = document.getElementById('slotSbModel')!.querySelector('#sbModel')!;
    expect(model.textContent).toBe('GPT-X');
    expect(model.className).toBe('sb-item sb-model is-live');
    expect(model.tagName).toBe('BUTTON');
    fireEvent.click(model);
    expect(actions.openSettings).toHaveBeenCalledTimes(1);
    // 原生 title 一律不写
    for (const id of ['sbDoc', 'sbAi', 'sbModel']) {
      expect(document.getElementById(id)!.hasAttribute('title')).toBe(false);
    }
    act(() => setEditor({ modelTone: 'warn', aiOn: false }));
    expect(document.getElementById('sbModel')!.className).toBe('sb-item sb-model is-warn');
    expect(document.getElementById('sbAi')!.classList.contains('is-on')).toBe(false);
  });

  it('sbDoc tooltip：hover 400ms 出 role=tooltip + aria-describedby', () => {
    vi.useFakeTimers();
    try {
      slots();
      const actions = makeActions();
      renderWithServices(<EditorIsland host={createReactMenuHost(createLayerStack({ history: null }))} actions={asActions(actions)} />);
      act(() => setEditor({ docTitle: '第 9 章 标题' }));
      const doc = document.getElementById('sbDoc')!;
      act(() => {
        fireEvent.mouseEnter(doc);
        fireEvent.mouseMove(doc, { movementX: 5, movementY: 5 });
      });
      act(() => {
        vi.advanceTimersByTime(TOOLTIP_DELAY_MS - 1);
      });
      expect(document.querySelector('.ui-tooltip-popup')).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1 + 64);
      });
      const tip = document.querySelector('.ui-tooltip-popup');
      expect(tip!.textContent).toBe('第 9 章 标题');
      expect(tip!.id).toBe('sbDoc-tip');
      expect(doc.getAttribute('aria-describedby')).toBe('sbDoc-tip');
    } finally {
      vi.useRealTimers();
    }
  });
});

/* ============================ store / mount ============================ */

describe('F10 · editor-store 与 mountEditor', () => {
  it('同值补丁不通知；resetEditor 回初值；初值字段齐全', () => {
    let n = 0;
    const off = subscribeEditor(() => (n += 1));
    setEditor({ ghostHidden: true });
    expect(n).toBe(0);
    expect(getEditor()).toBe(getEditor());
    setEditor({ ghostHidden: false });
    expect(n).toBe(1);
    setEditor({ docTitle: 'x' });
    expect(n).toBe(2);
    resetEditor();
    expect(getEditor()).toEqual(EDITOR_INITIAL);
    off();
  });

  it('mountEditor(null) no-op；缺 slot 时不崩', () => {
    const host = createReactMenuHost(createLayerStack({ history: null }));
    expect(mountEditor(null, { host, actions: asActions(makeActions()) })).toBeNull();
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = mountEditor(box, { host, actions: asActions(makeActions()) });
    expect(root).not.toBeNull();
    expect(box.querySelector('#ghostPill')).not.toBeNull();
    act(() => root!.unmount());
  });
});

/* ============================ 静态接线 ============================ */

describe('F10 · 静态接线（index.html / app.js / shell.css）', () => {
  it('index.html：三个旧静态块与 3 个 title 已删；#reactEditor + 三个 slot 在；F11 后 title 为 0', () => {
    expect(INDEX_HTML).not.toContain('id="selToolbar"');
    expect(INDEX_HTML).not.toContain('id="ghostPill"');
    expect(INDEX_HTML).not.toContain('id="ghostPillMain"');
    expect(INDEX_HTML).not.toContain('id="ghostBar"');
    expect(INDEX_HTML).not.toContain('id="sbDoc"');
    expect(INDEX_HTML).not.toContain('id="sbAi"');
    expect(INDEX_HTML).not.toContain('id="sbModel"');
    expect(INDEX_HTML).toContain('id="reactEditor"');
    // #reactEditor 不能带 hidden：ghost pill / bar 是它的直接子节点（fixed 也不是 escape），祖先 display:none 会整棵不渲染（S5a 实机定位）
    expect(INDEX_HTML).not.toContain('id="reactEditor" hidden');
    expect(INDEX_HTML).toContain('id="slotSbDoc"');
    expect(INDEX_HTML).toContain('id="slotSbAi"');
    expect(INDEX_HTML).toContain('id="slotSbModel"');
    expect((INDEX_HTML.match(/\btitle="/g) ?? []).length).toBe(0); // F11：btnBookPick 也迁 TipButton，静态 title 清零
  });

  it('app.js：旧节点捕获/旧监听/title 写入全删，新接线在（selHost/selDlg + mountEditor + setEditor）', () => {
    expect(APP_JS).not.toContain("$('#selToolbar')");
    expect(APP_JS).not.toContain("$('#ghostPill')");
    expect(APP_JS).not.toContain("$('#ghostBar')");
    expect(APP_JS).not.toContain("$('#sbDoc')");
    expect(APP_JS).not.toContain("$('#sbAi')");
    expect(APP_JS).not.toContain("$('#sbModel')");
    expect(APP_JS).not.toContain('selToolbar.addEventListener');
    expect(APP_JS).not.toContain('ghostPill.addEventListener');
    expect(APP_JS).not.toContain('ghostPillMain.addEventListener');
    expect(APP_JS).not.toContain('ghostPillMore.addEventListener');
    expect(APP_JS).not.toContain('ghostBar.addEventListener');
    expect(APP_JS).not.toContain('sbModel.addEventListener');
    expect(APP_JS).not.toContain('sbDoc.setAttribute');
    expect(APP_JS).not.toContain('sbAi.setAttribute');
    // 新接线
    expect(APP_JS).toContain('mountEditor(document.getElementById(\'reactEditor\')');
    expect(APP_JS).toContain('createReactMenuHost(layerStack)');
    expect(APP_JS).toContain("id: 'sel'");
    expect(APP_JS).toContain("layer: 'sel'");
    expect(APP_JS).toContain('if (!selDlg.isOpen()) selDlg.open();');
    expect(APP_JS).toContain('function hideToolbar() { selDlg.close(); }');
    expect(APP_JS).toContain('setEditor({ docTitle:');
    expect(APP_JS).toContain('setEditor({');
    expect(APP_JS).toContain('if (!blocked && !selDlg.isOpen()) {');
    expect(APP_JS).toContain('if (savedSel && selDlg.isOpen()) { openDrawer(');
    expect(APP_JS).toContain('function hidePill() { setEditor({ ghostHidden: true }); }');
    // xmore 回焦改读快照 + 按 id 取节点
    expect(APP_JS).toContain('setEditor({ ghostExpanded: !!open });');
    expect(APP_JS).toContain("function pillMoreEl() { return document.getElementById('ghostPillMore'); }");
  });

  it('shell.css：.sel-positioner 与 .ui-popover-popup.sel-toolbar 在；旧 .sel-toolbar 独立规则已删；手机 dock 仍生效', () => {
    const css = SHELL_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('.sel-positioner');
    expect(css).toContain('.ui-popover-popup.sel-toolbar');
    expect(css).not.toMatch(/(^|\n)\s*\.sel-toolbar\s*\{/);
    expect(css).toContain('height: 56px');
    expect(css).toContain('bottom: max(var(--kb, 0px), calc(var(--sbh) + env(safe-area-inset-bottom, 0px)))');
    expect(css).toContain('.ghost-pill, .ghost-bar { display: none !important; }');
  });
});
