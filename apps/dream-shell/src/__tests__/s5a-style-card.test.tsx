// @vitest-environment jsdom
/**
 * S5a 文风卡面板交互（设计规范 §3/§4/§6 的 W3/W4/W5 行为面）。
 *
 * 三块：
 *   1) state.ts 的开关草稿纯函数（draft / applied / dirty / status、diff、启用规则）；
 *   2) StylePanel：每条规则一个 Switch（role=switch）；dirty → 待生效条 + 恢复上次 + 重新写主色 + 先不用；
 *      点开关 → actions.toggleRule；applying 时开关与按钮禁用；
 *   3) 命令层 createDrawerCommands：开关只改草稿不写盘；「重新写」写 setRuleEnabled、成功关面板并以同一 (el, at)
 *      重开 ghost（带开启规则）；失败 toast + 回滚；dirty 时关面板 → 丢弃 + toast「改动没有用上」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactDialogHost } from '../ui/kit/react';
import { DrawerIsland, type DrawerActions } from '../ui/features/drawer/DrawerIsland';
import { resetDrawer, setDrawer } from '../ui/features/drawer/drawer-store';
import {
  STYLE_COPY,
  STYLE_RULES_MAX,
  openStylePanelState,
  styleApplyDiff,
  styleEnabledRules,
  stylePanelApplyFailed,
  stylePanelApplied,
  stylePanelApplying,
  stylePanelWithCard,
  styleResetDraft,
  styleRuleRows,
  styleToggleRule,
} from '../ui/features/continuation/state';
import { buildStyleCard, type ChoiceEvent, type StyleCard } from '@novel/usecase';
import type { StyleRule } from '@novel/usecase';
import { createLocalStyleCardRepo, STYLE_STORAGE_KEYS } from '../data/style-card-store';
import { createDrawerCommands } from '../shell/commands/continuation-drawer';
import { createSessionCommands } from '../shell/session';

installDomStubs();

const toastMock = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../ui/features/feedback/toast-bridge', () => ({
  toast: (...args: unknown[]) => toastMock.fn(...args),
}));

function stubMedia(wide = true): void {
  (window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
    matches: query.includes('min-width: 1240px') ? wide : false,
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
}

function cardWithRules(): StyleCard {
  const choices: ChoiceEvent[] = Array.from({ length: 8 }, (_, i) => ({
    id: `c${i}`,
    workId: 'w1',
    kind: 'accept' as const,
    anchorRef: { docId: 'd1', paraId: `p${i}`, at: 3 },
    createdAt: 1_000 + i * 60_000,
  }));
  const base = buildStyleCard([{ chapter: '第 1 章', para: '1', text: '他推开门。风灌进来。', ai: false }], choices);
  return {
    ...base,
    rules: [
      { id: 'r-ban', kind: 'ban', text: '别写「仿佛」。', enabled: true },
      { id: 'r-risk', kind: 'risk', text: '少用长定语。', enabled: true },
      { id: 'r-boost', kind: 'boost', text: '多写短句。', enabled: false },
    ],
  };
}

function readyState(dirtyOne = false) {
  const st = stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 7 }), cardWithRules());
  return dirtyOne ? styleToggleRule(st, 'r-ban', false) : st;
}

/* ============================ 1) state.ts 纯函数 ============================ */

describe('S5a · state.ts 开关草稿（纯函数）', () => {
  it('stylePanelWithCard：applied/draft 取自卡上 enabled，dirty=false', () => {
    const st = stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), cardWithRules());
    expect(st.applied).toEqual({ 'r-ban': true, 'r-risk': true, 'r-boost': false });
    expect(st.draft).toEqual(st.applied);
    expect(st.dirty).toBe(false);
    expect(st.status).toBe('idle');
  });

  it('styleToggleRule：改 draft → dirty=true；改回原值 → dirty=false；applied 不动', () => {
    const st0 = readyState();
    const st1 = styleToggleRule(st0, 'r-ban', false);
    expect(st1.draft!['r-ban']).toBe(false);
    expect(st1.applied!['r-ban']).toBe(true);
    expect(st1.dirty).toBe(true);
    const st2 = styleToggleRule(st1, 'r-ban', true);
    expect(st2.dirty).toBe(false);
    // 无 draft（未读到卡）时原样返回
    const empty = openStylePanelState({ docId: 'd', paraId: 'p', at: 0 });
    expect(styleToggleRule(empty, 'r-ban', false)).toBe(empty);
  });

  it('styleResetDraft：draft 回到 applied，dirty=false（applied 不变）', () => {
    const st = readyState(true);
    const back = styleResetDraft(st);
    expect(back.draft).toEqual(st.applied);
    expect(back.dirty).toBe(false);
    expect(back.applied).toEqual(st.applied);
  });

  it('styleApplyDiff：只列真正变了的条目', () => {
    const st = styleToggleRule(readyState(), 'r-risk', false);
    expect(styleApplyDiff(st)).toEqual([{ id: 'r-risk', enabled: false }]);
    expect(styleApplyDiff(readyState())).toEqual([]);
  });

  it('styleEnabledRules：按草稿取开着的规则（含 kind/text），顺序随卡序', () => {
    const st = styleToggleRule(readyState(), 'r-boost', true);
    expect(styleEnabledRules(st)).toEqual([
      { kind: 'ban', text: '别写「仿佛」。' },
      { kind: 'risk', text: '少用长定语。' },
      { kind: 'boost', text: '多写短句。' },
    ]);
    const off = styleToggleRule(styleToggleRule(st, 'r-boost', false), 'r-risk', false);
    expect(styleEnabledRules(off)).toEqual([{ kind: 'ban', text: '别写「仿佛」。' }]);
  });

  it('applying → applied：applied=draft、dirty=false、status=applied；failed 回滚草稿', () => {
    const st = readyState(true);
    const ap = stylePanelApplied(stylePanelApplying(st), st.card);
    expect(ap.applied).toEqual({ 'r-ban': false, 'r-risk': true, 'r-boost': false });
    expect(ap.dirty).toBe(false);
    expect(ap.status).toBe('applied');
    const fail = stylePanelApplyFailed(st);
    expect(fail.draft).toEqual(st.applied);
    expect(fail.applied).toEqual(st.applied);
    expect(fail.status).toBe('failed');
  });

  it('styleRuleRows(card, draft)：enabled 以 draft 为准；不传 draft 用卡上的', () => {
    const card = cardWithRules();
    const st = styleToggleRule(readyState(), 'r-ban', false);
    expect(styleRuleRows(card, st.draft).map((r) => r.enabled)).toEqual([false, true, false]);
    expect(styleRuleRows(card).map((r) => r.enabled)).toEqual([true, true, false]);
  });

  it('文案：待生效 / 重新写 / 先不用 / 恢复上次 / 丢弃 toast / 诚实说明', () => {
    expect(STYLE_COPY.readOnlyNote).toBe('本期只能开关，不能改字。');
    expect(STYLE_COPY.pendingLabel).toBe('待生效');
    expect(STYLE_COPY.applyBtn).toBe('重新写');
    expect(STYLE_COPY.dismissBtn).toBe('先不用');
    expect(STYLE_COPY.resetBtn).toBe('恢复上次');
    expect(STYLE_COPY.discardToast).toBe('改动没有用上');
    expect(STYLE_RULES_MAX).toBe(12);
    expect(STYLE_COPY.ruleCount(9)).toBe('9/12');
    expect(STYLE_COPY.ruleSwitchLabel('别写「仿佛」。')).toContain('别写「仿佛」。');
  });
});

/* ============================ 2) StylePanel 交互 ============================ */

describe('S5a · StylePanel 开关与待生效条', () => {
  function makeActions(): { [K in keyof DrawerActions]: ReturnType<typeof vi.fn> } {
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

  function mount(state: ReturnType<typeof readyState>) {
    stubMedia(true);
    const host = createReactDialogHost(createLayerStack({ history: null }));
    const actions = makeActions();
    const handle = host.register({ id: 'cand', layer: 'cand' });
    setDrawer({ mode: 'style', style: state });
    renderWithServices(<DrawerIsland host={host} actions={actions as unknown as DrawerActions} />);
    act(() => handle.open());
    return { actions, handle };
  }

  beforeEach(() => {
    resetDrawer();
    toastMock.fn.mockReset();
    stubMedia(true);
  });
  afterEach(() => {
    cleanup();
    resetDrawer();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('未 dirty：每条规则有 role=switch（aria-checked 跟卡），无待生效条 / 无恢复上次，底部只有「重新写」（非主色）', async () => {
    const { actions } = mount(readyState());
    await waitFor(() => expect(document.getElementById('stylePanel')).not.toBeNull());
    const panel = document.getElementById('stylePanel')!;
    expect(panel.textContent).toContain(STYLE_COPY.readOnlyNote);
    const items = Array.from(panel.querySelectorAll<HTMLElement>('.style-rule'));
    expect(items).toHaveLength(3);
    const switches = Array.from(panel.querySelectorAll<HTMLElement>('.style-rule [role="switch"]'));
    expect(switches).toHaveLength(3);
    expect(switches.map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'true', 'false']);
    expect(panel.querySelector('[data-style-pending]')).toBeNull();
    expect(panel.querySelector('[data-style-act="reset"]')).toBeNull();
    expect(panel.querySelector('[data-style-act="dismiss"]')).toBeNull();
    const apply = panel.querySelector<HTMLButtonElement>('[data-style-act="apply"]')!;
    expect(apply.textContent).toBe('重新写');
    expect(apply.dataset.pending).toBe('false');
    // 规则计数
    expect(panel.querySelector('.style-rules-count')!.textContent).toBe('3/12');
    // 点开关 → toggleRule(ruleId, 新值)
    act(() => {
      fireEvent.click(switches[2]!);
    });
    expect(actions.styleToggleRule).toHaveBeenCalledWith('r-boost', true);
    // 点重新写 → applyDraft
    fireEvent.click(apply);
    expect(actions.styleApplyDraft).toHaveBeenCalledTimes(1);
    // 文字不可编辑：没有 textarea / select / contenteditable；仅有的 input 是 Switch 原语自带的隐藏 checkbox（aria-hidden）
    expect(panel.querySelectorAll('textarea, select, [contenteditable]')).toHaveLength(0);
    const inputs = Array.from(panel.querySelectorAll('input'));
    expect(inputs.length).toBeGreaterThan(0);
    for (const el of inputs) {
      expect(el.closest('.style-rule')).not.toBeNull();
      expect(el.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('dirty：出待生效条（data-style-pending）+ 右上「恢复上次」+ 重新写变主色 + 「先不用」', async () => {
    const { actions } = mount(readyState(true));
    await waitFor(() => expect(document.getElementById('stylePanel')).not.toBeNull());
    const panel = document.getElementById('stylePanel')!;
    const pending = panel.querySelector('[data-style-pending="true"]')!;
    expect(pending.textContent).toContain(STYLE_COPY.pendingLabel);
    expect(panel.querySelector('[data-style-act="reset"]')!.textContent).toBe(STYLE_COPY.resetBtn);
    const apply = panel.querySelector<HTMLButtonElement>('[data-style-act="apply"]')!;
    expect(apply.dataset.pending).toBe('true');
    const dismiss = panel.querySelector<HTMLButtonElement>('[data-style-act="dismiss"]')!;
    expect(dismiss.textContent).toBe('先不用');
    // 第一条 r-ban 已被拨成 false
    const first = panel.querySelector<HTMLElement>('.style-rule')!;
    expect(first.getAttribute('data-enabled')).toBe('false');
    expect(first.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(panel.querySelector('[data-style-act="reset"]')!);
    expect(actions.styleResetDraft).toHaveBeenCalledTimes(1);
    fireEvent.click(dismiss);
    expect(actions.styleDismissDraft).toHaveBeenCalledTimes(1);
    // ✕ 仍回 styleClose（命令层负责 dirty 丢弃 toast）
    fireEvent.click(panel.querySelector('[data-style-act="close"]')!);
    expect(actions.styleClose).toHaveBeenCalledTimes(1);
  });

  it('applying：开关与底部按钮禁用（不重复提交）', async () => {
    mount(stylePanelApplying(readyState(true)));
    await waitFor(() => expect(document.getElementById('stylePanel')).not.toBeNull());
    const panel = document.getElementById('stylePanel')!;
    expect(panel.querySelectorAll('[role="switch"][aria-disabled="true"]')).toHaveLength(3);
    expect(panel.querySelector<HTMLButtonElement>('[data-style-act="apply"]')!.disabled).toBe(true);
    expect(panel.querySelector<HTMLButtonElement>('[data-style-act="dismiss"]')!.disabled).toBe(true);
    expect(panel.textContent).toContain(STYLE_COPY.applyingText);
  });
});

/* ============================ 3) 命令层：开关只改草稿、重新写才生效 ============================ */

function makeEnv() {
  const card = cardWithRules();
  const storage: Record<string, string> = {};
  const memStorage = {
    getItem: (k: string) => (k in storage ? storage[k]! : null),
    setItem: (k: string, v: string) => {
      storage[k] = v;
    },
  };
  const styleRepo = createLocalStyleCardRepo({ getBookId: () => 'w1', getSamples: () => [], storage: memStorage });
  // 直接用给定的卡（不走 buildStyleCard），并让 setRuleEnabled 走内存仓
  const repo = {
    getCard: vi.fn(async () => ({ ok: true as const, card })),
    recordChoice: vi.fn(async () => {}),
    setRuleEnabled: vi.fn(async (id: string, enabled: boolean) => {
      const r = await styleRepo.setRuleEnabled(id, enabled);
      if (r.ok) return { ok: true as const, card: { ...r.card, rules: card.rules.map((x) => (x.id === id ? { ...x, enabled } : x)) } };
      return r;
    }),
  };
  const startGhostFlow = vi.fn();
  const removeGhost = vi.fn();
  const anchorEl = document.createElement('p');
  anchorEl.dataset.id = 'p1';
  anchorEl.textContent = '他推开门。';
  document.body.appendChild(anchorEl);
  let edits = 0;
  const ctx: any = {
    commands: {
      plugins: { isEnabled: () => true },
      ghost: { removeGhost, startGhostFlow },
      editor: {
        hideToolbar: vi.fn(),
        paraText: () => anchorEl.textContent || '',
        updateToolbar: vi.fn(),
        placeCaretEnd: vi.fn(),
      },
    },
    doc: { tx: (_n: string, fn: () => void) => fn() },
  };
  const deps: any = {
    activeDoc: () => ({ id: 'd1', title: '雾港来信', paras: [{ id: 'p1', text: '他推开门。' }] }),
    docById: () => null,
    isMobile: () => false,
    now: () => 0,
    textLen: (s: string) => String(s || '').length,
    uid: (p?: string) => `${p || 'x'}1`,
    currentBookId: () => 'w1',
    prose: document.createElement('div'),
    workbench: { classList: { add: () => (edits += 1), remove: () => (edits -= 1) } },
    styleRepo: repo,
    styleCardStore: () => null,
    undoStack: { clear: () => {} },
    exportOpts: () => ({}),
    host: {
      getSavedSel: () => null,
      setSavedSel: () => {},
      getLastAccept: () => null,
      setLastAccept: () => {},
      getGhost: () => null,
      setGhost: () => {},
    },
    late: {},
  };
  const drawer = createDrawerCommands(ctx, deps);
  return { drawer, repo, ctx, anchorEl, startGhostFlow, storage, getEdits: () => edits };
}

describe('S5a · 命令层：草稿 → 重新写 → 重开 ghost', () => {
  it('打开面板读卡 → applied/draft 初始化；开关只改草稿，不调 setRuleEnabled；dirty 后关面板 → 丢弃 + toast', async () => {
    const env = makeEnv();
    env.drawer.openStylePanel(env.anchorEl, 4, { layer: 'mine' });
    await waitFor(() => expect(env.drawer.getStylePanelState()?.cardStatus).toBe('ready'));
    expect(env.drawer.getStylePanelState().dirty).toBe(false);
    env.drawer.styleToggleRule('r-ban', false);
    expect(env.drawer.getStylePanelState().dirty).toBe(true);
    expect(env.drawer.getStylePanelState().draft['r-ban']).toBe(false);
    expect(env.repo.setRuleEnabled).not.toHaveBeenCalled();
    // 恢复上次 → draft=applied、dirty=false
    env.drawer.styleResetRule();
    expect(env.drawer.getStylePanelState().dirty).toBe(false);
    expect(env.drawer.getStylePanelState().draft).toEqual(env.drawer.getStylePanelState().applied);
    // 再拨一次然后关面板（✕ / Esc）→ toast「改动没有用上」、applied 不变
    env.drawer.styleToggleRule('r-ban', false);
    const before = env.drawer.getStylePanelState().applied;
    env.drawer.closeStylePanel();
    expect(env.drawer.isStyleOpen()).toBe(false);
    expect(toastMock.fn).toHaveBeenCalledWith(STYLE_COPY.discardToast);
    expect(before!['r-ban']).toBe(true);
    expect(env.repo.setRuleEnabled).not.toHaveBeenCalled();
    expect(env.startGhostFlow).not.toHaveBeenCalled();
  });

  it('未 dirty 关闭不发丢弃 toast', async () => {
    const env = makeEnv();
    env.drawer.openStylePanel(env.anchorEl, 4);
    await waitFor(() => expect(env.drawer.getStylePanelState()?.cardStatus).toBe('ready'));
    env.drawer.closeStylePanel();
    expect(toastMock.fn).not.toHaveBeenCalled();
  });

  it('「重新写」：逐条写 setRuleEnabled → 成功 applied=draft、关面板、以同一 (el, at) 重开 ghost 并带开启规则', async () => {
    const env = makeEnv();
    env.drawer.openStylePanel(env.anchorEl, 4);
    await waitFor(() => expect(env.drawer.getStylePanelState()?.cardStatus).toBe('ready'));
    env.drawer.styleToggleRule('r-ban', false);
    env.drawer.styleToggleRule('r-boost', true);
    env.drawer.styleApplyDraft();
    await waitFor(() => expect(env.startGhostFlow).toHaveBeenCalledTimes(1));
    expect(env.repo.setRuleEnabled.mock.calls).toEqual([
      ['r-ban', false],
      ['r-boost', true],
    ]);
    expect(env.drawer.isStyleOpen()).toBe(false);
    const call = env.startGhostFlow.mock.calls[0]!;
    expect(call[0]).toBe(env.anchorEl);
    expect(call[1]).toBe(4);
    expect(call[2]).toEqual({
      cardRules: [
        { kind: 'risk', text: '少用长定语。' },
        { kind: 'boost', text: '多写短句。' },
      ],
    });
    // 关面板走的是「已生效」路径 → 不发丢弃 toast
    expect(toastMock.fn).not.toHaveBeenCalledWith(STYLE_COPY.discardToast);
  });

  it('写盘失败：toast + 回滚草稿（draft 回到 applied、dirty=false），不关面板、不重开 ghost', async () => {
    const env = makeEnv();
    env.repo.setRuleEnabled.mockImplementationOnce(async () => ({ ok: false as const, code: 'write-failed' }));
    env.drawer.openStylePanel(env.anchorEl, 4);
    await waitFor(() => expect(env.drawer.getStylePanelState()?.cardStatus).toBe('ready'));
    env.drawer.styleToggleRule('r-ban', false);
    env.drawer.styleApplyDraft();
    await waitFor(() => expect(env.drawer.getStylePanelState()?.status).toBe('failed'));
    const st = env.drawer.getStylePanelState();
    expect(st.draft).toEqual(st.applied);
    expect(st.dirty).toBe(false);
    expect(env.drawer.isStyleOpen()).toBe(true);
    expect(env.startGhostFlow).not.toHaveBeenCalled();
    expect(toastMock.fn).toHaveBeenCalledWith(STYLE_COPY.applyFailedToast);
  });

  it('「先不用」：丢弃草稿并关面板（有 dirty → 丢弃 toast）', async () => {
    const env = makeEnv();
    env.drawer.openStylePanel(env.anchorEl, 4);
    await waitFor(() => expect(env.drawer.getStylePanelState()?.cardStatus).toBe('ready'));
    env.drawer.styleToggleRule('r-ban', false);
    env.drawer.styleDismissRule();
    expect(env.drawer.isStyleOpen()).toBe(false);
    expect(toastMock.fn).toHaveBeenCalledWith(STYLE_COPY.discardToast);
    expect(env.repo.setRuleEnabled).not.toHaveBeenCalled();
  });
});

/* ============================ 4) 静态规约：规则入 prompt ============================ */

describe('S5a · 静态规约（规则进续写请求 / 面板只用 var 色）', () => {
  it('usecase：styleCardPromptLines 落在 user 尾部；空规则 → 空串', async () => {
    const mod = await import('@novel/usecase');
    expect(mod.styleCardPromptLines(null)).toBe('');
    expect(mod.styleCardPromptLines([])).toBe('');
    expect(mod.styleCardPromptLines([{ kind: 'ban', text: '别写「仿佛」。' }])).toBe('\n【文风卡】禁止：别写「仿佛」。');
    const req = mod.buildMultiParagraphRequest('上文', 2, null, [{ kind: 'boost', text: '多写短句。' }]);
    expect(req.messages[1]?.content).toBe('上文\n【文风卡】鼓励：多写短句。');
  });

  it('ghost.ts：startGhostFlow 收 opts.cardRules 并拼进 live 请求；无规则时请求逐字节不变', () => {
    const ghostTs = readFileSync('apps/dream-shell/src/shell/commands/ghost.ts', 'utf8');
    expect(ghostTs).toContain('function startGhostFlow(el: any, at: number | null | undefined, opts?: any): void');
    expect(ghostTs).toContain('opts.cardRules');
    expect(ghostTs).toContain('styleCardPromptLines(cardRules)');
    expect(ghostTs).toMatch(/adapter\.generate\(req, \{/);
  });

  it('shell.css E3 段：待生效条走 --warn、主按钮走 --brand，且整段无裸 hex', () => {
    const css = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');
    const seg = css.slice(css.indexOf('features/continuation（E3）'));
    expect(seg).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(seg).toContain('border: 1px solid var(--warn)');
    expect(seg).toContain('.style-apply-btn.is-primary');
    expect(seg).toContain('min-height: 48px');
    // 面板不用 --ai 紫
    const panelCss = seg.slice(0, seg.indexOf('E7 插件宿主'));
    expect(panelCss).not.toContain('var(--ai)');
    expect(panelCss).not.toContain('var(--ai-soft)');
  });
});

/* ============================ 5) 手机端入口（B 案：⋯ 更多 sheet） ============================ */

describe('S5a · 手机端「我的文风卡」入口挂在 ⋯ 更多 sheet', () => {
  function makeSessionEnv(pluginsOn = true) {
    const mMoreBtn = document.createElement('button');
    mMoreBtn.id = 'mMoreBtn';
    document.body.appendChild(mMoreBtn);
    const openStylePanel = vi.fn();
    const showSheet = vi.fn();
    const paras: any[] = [];
    const prose = document.createElement('div');
    prose.id = 'prose';
    const p1 = document.createElement('p');
    p1.className = 'para';
    p1.dataset.id = 'p1';
    p1.textContent = '他推开门。';
    prose.appendChild(p1);
    paras.push({ id: 'p1', text: '他推开门。' });
    document.body.appendChild(prose);
    const ctx: any = {
      commands: {
        plugins: { isEnabled: () => pluginsOn },
        chapters: { showSheet, closeSide: vi.fn(), openSide: vi.fn() },
        drawer: { openStylePanel, isDrawerOpen: () => false, closeDrawer: vi.fn() },
        editor: {
          paraOf: () => p1,
          paraText: () => p1.textContent || '',
          selDlg: { isOpen: () => false },
          hideToolbar: vi.fn(),
          updateModelIndicator: vi.fn(),
          updateStatusBar: vi.fn(),
          renderEditor: vi.fn(),
          updateToolbar: vi.fn(),
          clearSelTimer: vi.fn(),
        },
        dream: { openDream: vi.fn(), isOpen: () => false, closeDream: vi.fn(), mergeDream: vi.fn() },
        system: { openExport: vi.fn(), openSettings: vi.fn(), exportDlg: { isOpen: () => false }, settingsDlg: { isOpen: () => false } },
        ghost: { getGhost: () => null, updateGhostPill: vi.fn(), scheduleFloatingUpdate: vi.fn(), caretPara: () => p1 },
        shelf: { getCurrentBookId: () => 'w1' },
      },
    };
    const noopEl: any = { addEventListener: () => {}, classList: { contains: () => false, add: () => {}, remove: () => {} } };
    const dom: any = {
      prose, docTitle: document.createElement('input'), docListEl: document.createElement('div'),
      editorPane: noopEl, sidebar: noopEl, sideScrim: noopEl, scrim: noopEl, mTitle: noopEl,
      dreamLayer: noopEl, isMobile: () => true, vv: null, syncViewport: vi.fn(), mqXS: { matches: true },
    };
    const session = createSessionCommands(ctx, {
      state: {}, undoStack: {}, idSeq: { next: (p: string) => p + '1' }, activeDoc: () => ({ id: 'd1', paras }),
      host: { getSavedSel: () => null }, dom, toast: vi.fn(), getDrawer: () => ({ mode: 'cand' }),
    } as any);
    session.install();
    return { mMoreBtn, openStylePanel, showSheet, p1 };
  }

  afterEach(() => {
    cleanup();
    document.getElementById('mMoreBtn')?.remove();
    document.getElementById('prose')?.remove();
  });

  it('插件开：更多 sheet 有「我的文风卡」；选中 → openStylePanel(段, 段文本长)', () => {
    const env = makeSessionEnv(true);
    env.mMoreBtn.click();
    expect(env.showSheet).toHaveBeenCalledTimes(1);
    const items = env.showSheet.mock.calls[0]![0].items as any[];
    const item = items.find((it) => it.label === '我的文风卡');
    expect(item).toBeTruthy();
    expect(items[0].label).toBe('导出'); // 导出仍在首位
    expect(items.map((it) => it.label)).toEqual(['导出', '设置', '我的文风卡', expect.stringContaining('切换明暗'), expect.stringContaining('字号 ·'), '手势提示']);
    item.onPick();
    expect(env.openStylePanel).toHaveBeenCalledTimes(1);
    const call = env.openStylePanel.mock.calls[0]!;
    expect(call[0]).toBe(env.p1);
    expect(call[1]).toBe(env.p1.textContent!.length);
  });

  it('插件关：更多 sheet 不出现「我的文风卡」', () => {
    const env = makeSessionEnv(false);
    env.mMoreBtn.click();
    const items = env.showSheet.mock.calls[0]![0].items as any[];
    expect(items.some((it) => it.label === '我的文风卡')).toBe(false);
  });
});
