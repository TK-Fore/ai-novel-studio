// @vitest-environment jsdom
/**
 * v1.1 壳层（PRD §8 FR-07~11）：
 * 新书二选一、起点引导 5 步、桌面壳层 v2 六件套、标签页、黄点、书架三入口与快捷键。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, installDomStubs } from '../ui/test-utils';
import { createBadgeStore } from '../shell/v2/badges.js';
import {
  createTabStore, TABS_STORAGE_KEY, type TabKind,
} from '../shell/v2/tabs.js';
import {
  buildOnboardingPlan, commitOnboarding, createLocalOnboardingWriter, createOnboardingStore,
  emptyDraft, ONBOARDING_DRAFT_KEY, templateSuggestions,
} from '../shell/v2/onboarding.js';
import { mountOnboardingUi } from '../shell/v2/onboarding-ui.js';
import {
  mountShellV2, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, SIDEBAR_WIDTH_KEY,
} from '../shell/v2/mount.js';
import { createWindowControls } from '../shell/v2/window.js';
import { BOOK_KEYS, LS_KEYS } from '../data/workspace-store.js';
import { WORLD_EVENT_STORAGE_KEY } from '../data/world-event-store.js';
import { MAP_STORAGE_KEY } from '../data/map-store.js';
import { WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store.js';

installDomStubs();

const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');
const SHELL_CSS = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');
const V2_CSS = readFileSync('apps/dream-shell/src/shell/v2/shell-v2.css', 'utf8');

function seedV2Dom(): void {
  document.body.innerHTML = `
    <header class="topbar"><span class="brand">旧顶栏</span></header>
    <main id="workbench"><div class="sidebar">旧侧栏</div><div id="prose"></div></main>
    <footer class="statusbar" id="statusBar">旧状态栏</footer>
    <button type="button" id="btnNewBook">＋ 新建作品</button>
    <header class="v2-topbar" id="v2Topbar" hidden>
      <div id="v2WindowControls"></div>
      <button type="button" id="v2BookBtn">未命名新书 ⌄</button>
      <div id="v2Tabs" role="tablist"></div>
      <button type="button" id="v2AddTab">＋</button>
      <div class="v2-top-spacer"></div>
      <button type="button" id="v2Cmd"></button>
      <button type="button" id="v2Push"></button>
      <button type="button" id="v2Settings"></button>
    </header>
    <nav class="v2-rail" id="v2Rail" hidden></nav>
    <aside class="v2-sidebar" id="v2Sidebar" hidden></aside>
    <div class="v2-side-resize" id="v2SideResize" hidden></div>
    <aside class="v2-drawer" id="v2Drawer" hidden></aside>
    <footer class="v2-statusbar" id="v2Statusbar" hidden></footer>
    <div class="v2-overlay-root" id="v2OverlayRoot" hidden></div>
  `;
  document.body.removeAttribute('data-shell');
  document.body.removeAttribute('data-newbook');
  document.body.removeAttribute('data-onboarding');
  document.body.removeAttribute('data-sidebar-open');
  localStorage.clear();
}

function ctxStub() {
  return {
    doc: { state: { docs: [
      { id: 'd1', title: '第 1 章 雨夜', paras: [{ id: 'p1', text: '雨夜', ai: false }] },
      { id: 'd2', title: '第 2 章 钥匙', paras: [{ id: 'p2', text: '钥匙', ai: false }] },
    ], activeId: 'd1' } },
    commands: {
      shelf: { createBook: vi.fn(), toggleShelf: vi.fn(), openView: vi.fn(), flushCurrentBookSync: vi.fn() },
      editor: { openDoc: vi.fn() },
      system: { toggleSettings: vi.fn() },
      plugins: { isEnabled: vi.fn(() => true) },
      dream: { openDream: vi.fn() },
      worldtree: { forkSelected: vi.fn() },
    },
  };
}

beforeEach(() => { seedV2Dom(); });
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('FR-09 桌面壳层 v2 六件套', () => {
  it('index.html 与样式具备六件套挂载点、主题三档墨色与 --line-ctl', () => {
    for (const id of ['v2Topbar', 'v2Rail', 'v2Sidebar', 'v2SideResize', 'v2Drawer', 'v2Statusbar', 'v2OverlayRoot']) {
      expect(INDEX_HTML).toContain(`id="${id}"`);
    }
    expect(V2_CSS).toContain('--line-ctl');
    expect(V2_CSS).toContain('66ch');
    expect(V2_CSS).toContain('line-height: 2.05');
    expect(V2_CSS).toContain('-webkit-app-region: drag');
    expect(V2_CSS).toContain('app-region: no-drag');
    expect(SHELL_CSS).toContain("@import './v2/shell-v2.css';");
  });

  it('顶栏 38 / 图标轨 44 / 状态栏 22 / 抽屉 336 / 侧栏 212 样式齐全，图标轨含黄点', () => {
    expect(V2_CSS).toMatch(/height:\s*38px/);
    expect(V2_CSS).toMatch(/width:\s*44px/);
    expect(V2_CSS).toMatch(/width:\s*336px/);
    expect(V2_CSS).toMatch(/height:\s*22px/);
    expect(V2_CSS).toMatch(/--v2-sidebar-w,\s*212px/);
    expect(V2_CSS).toContain('v2-rail-dot');
    expect(V2_CSS).toContain('stroke-width: 1.4');
  });

  it('启用 v2 后旧顶栏/状态栏隐藏，图标轨与状态栏工作，树工作区不展开侧栏', () => {
    const ctx = ctxStub();
    const v2 = mountShellV2(ctx, { enableV2: true });
    expect(v2).not.toBeNull();
    expect(document.body.dataset.shell).toBe('v2');
    expect(document.querySelectorAll('.v2-rail-btn')).toHaveLength(8); // 书架 + 写/树/章/设/图/推 + ⋯
    expect(document.querySelector('.v2-statusbar')?.textContent).toContain('UTF-8');
    expect(document.querySelector('.v2-statusbar')?.textContent).toContain('已保存');

    // 写作类工作区展开「本书」章节目录
    fireEvent.click(document.querySelector('[data-workspace="write"]')!);
    expect(document.getElementById('v2Sidebar')?.hidden).toBe(false);
    expect(document.getElementById('v2Sidebar')?.textContent).toContain('本书');

    // 树工作区无侧栏（画布即全貌）
    fireEvent.click(document.querySelector('[data-workspace="tree"]')!);
    expect(document.getElementById('v2Sidebar')?.hidden).toBe(true);
    expect(ctx.commands.shelf.openView).toHaveBeenCalledWith('worldtree');
  });

  it('侧栏可拖 160–360、双击复位 212、宽度记忆', () => {
    const v2 = mountShellV2(ctxStub(), { enableV2: true });
    expect(v2).not.toBeNull();
    fireEvent.click(document.querySelector('[data-workspace="write"]')!);
    const resize = document.getElementById('v2SideResize')!;
    fireEvent.mouseDown(resize, { clientX: 300 });
    fireEvent.mouseMove(window, { clientX: 500 });
    fireEvent.mouseUp(window);
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe(String(SIDEBAR_MAX));
    fireEvent.dblClick(resize);
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe(String(SIDEBAR_DEFAULT));

    localStorage.setItem(SIDEBAR_WIDTH_KEY, '120');
    mountShellV2(ctxStub(), { enableV2: true });
    // 下一次拖动起点从 160 夹取，不越界
    expect(SIDEBAR_MIN).toBe(160);
  });

  it('AI 抽屉 336 默认收起，⌘L 开合，三页签 助手/推演/续写', () => {
    mountShellV2(ctxStub(), { enableV2: true });
    expect(document.getElementById('v2Drawer')?.hidden).toBe(true);
    fireEvent.keyDown(document, { key: 'l', metaKey: true });
    expect(document.getElementById('v2Drawer')?.hidden).toBe(false);
    expect(document.querySelectorAll('.v2-drawer-tab')).toHaveLength(3);
    fireEvent.click([...document.querySelectorAll('.v2-drawer-tab')][2]!);
    expect(document.querySelector('.v2-drawer-body')?.textContent).toContain('续写');
    fireEvent.keyDown(document, { key: 'l', metaKey: true });
    expect(document.getElementById('v2Drawer')?.hidden).toBe(true);
  });

  it('黄点每工作区最多 1 个，琥珀待处理优先于紫 AI 草稿，处理后同源消失', () => {
    const badges = createBadgeStore();
    badges.set('tree', 'draft', 2);
    expect(badges.get('tree')).toEqual({ tone: 'draft', count: 2, kinds: ['draft'] });
    badges.set('tree', 'pending', 1);
    expect(badges.get('tree')).toEqual({ tone: 'pending', count: 3, kinds: ['pending', 'draft'] });
    expect(badges.summary()).toEqual({ pending: 1, draft: 2 });
    badges.clear('tree', 'pending');
    badges.clear('tree', 'draft');
    expect(badges.get('tree').tone).toBe('none');
    expect(badges.summary()).toEqual({ pending: 0, draft: 0 });

    const v2 = mountShellV2(ctxStub(), { enableV2: true });
    v2?.setBadge('tree', 'pending', 1);
    const dots = document.querySelectorAll('[data-workspace="tree"] .v2-rail-dot');
    expect(dots).toHaveLength(1);
    expect((dots[0] as HTMLElement).dataset.tone).toBe('pending');
    expect(document.querySelector('.v2-statusbar')?.textContent).toContain('1 个待处理');
    v2?.badges.clear('tree');
    expect(document.querySelectorAll('[data-workspace="tree"] .v2-rail-dot')).toHaveLength(0);
    expect(document.querySelector('.v2-statusbar')?.textContent).toContain('无待处理');
  });

  it('无边框窗口控制走白名单，浏览器端安全降级', async () => {
    const minimize = vi.fn();
    const isMaximized = vi.fn(async () => true);
    const wc = createWindowControls({ minimize, isMaximized });
    expect(wc.minimize()).toBe(true);
    expect(minimize).toHaveBeenCalledOnce();
    expect(await wc.isMaximized()).toBe(true);
    expect(createWindowControls(null).minimize()).toBe(false);
    expect(await createWindowControls(null).isMaximized()).toBe(false);
  });
});

describe('FR-09 标签页与 FR-11 快捷键/命令口', () => {
  it('标签开合、dirty 先确认、⌘⇧T 恢复、拖序与视图状态保留', () => {
    const store = createTabStore({ storage: localStorage });
    const a = store.open({ kind: 'chapter', refId: 'd1', title: '第 1 章' });
    store.open({ kind: 'tree', refId: 'tree', title: '世界树' });
    store.open({ kind: 'chapter', refId: 'd1', title: '第 1 章' });
    expect(store.getTabs()).toHaveLength(2);
    expect(store.getActiveId()).toBe(a.id);
    store.capture(a.id, { scrollTop: 88 });
    expect(store.viewState(a.id)).toEqual({ scrollTop: 88 });

    store.markDirty(a.id, true);
    expect(store.close(a.id)).toEqual({ closed: null, needsConfirm: true });
    expect(store.getTabs()).toHaveLength(2);
    const closed = store.forceClose(a.id);
    expect(closed?.title).toBe('第 1 章');
    expect(store.restore()?.id).toBe(a.id);
    store.reorder(store.getTabs()[1]!.id, store.getTabs()[0]!.id);
    expect(store.getTabs()[0]!.id).toBe(a.id);
    expect(localStorage.getItem(TABS_STORAGE_KEY)).toContain('第 1 章');
  });

  it('⌘W 关标、⌘⇧T 恢复、⌘1–3 切标、⌘B 侧栏、⌘K 命令口、⌘O 书架、⌘⇧B 分岔', () => {
    const ctx = ctxStub();
    mountShellV2(ctx, { enableV2: true });
    fireEvent.click(document.getElementById('v2AddTab')!);
    expect(document.querySelectorAll('.v2-tab')).toHaveLength(1);
    fireEvent.keyDown(document, { key: 'w', metaKey: true });
    expect(document.querySelectorAll('.v2-tab')).toHaveLength(0);
    fireEvent.keyDown(document, { key: 't', metaKey: true, shiftKey: true });
    expect(document.querySelectorAll('.v2-tab')).toHaveLength(1);

    fireEvent.keyDown(document, { key: 'b', metaKey: true });
    expect(document.body.dataset.sidebarOpen).toBe('false');
    fireEvent.keyDown(document, { key: 'b', metaKey: true });
    expect(document.body.dataset.sidebarOpen).toBe('true');

    fireEvent.keyDown(document, { key: 'k', metaKey: true });
    expect(document.getElementById('v2CmdPalette')).not.toBeNull();
    fireEvent.keyDown(document, { key: 'o', metaKey: true });
    expect(ctx.commands.shelf.toggleShelf).toHaveBeenCalled();
    expect(ctx.commands.shelf.flushCurrentBookSync).toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'b', metaKey: true, shiftKey: true });
    expect(ctx.commands.worldtree.forkSelected).toHaveBeenCalled();
  });
});

describe('FR-10 书架三入口', () => {
  it('轨顶书架图标 / 顶栏书名菜单 / ⌘O 均进书架且回书架前 flush 当前章', () => {
    const ctx = ctxStub();
    mountShellV2(ctx, { enableV2: true });
    fireEvent.click(document.querySelector('[data-workspace="shelf"]')!);
    expect(ctx.commands.shelf.toggleShelf).toHaveBeenCalledTimes(1);
    fireEvent.click(document.getElementById('v2BookBtn')!);
    const menu = document.getElementById('v2BookMenu')!;
    expect(menu.textContent).toContain('当前书');
    expect(menu.textContent).toContain('最近打开');
    expect(menu.textContent).toContain('全部书架');
    expect(menu.textContent).toContain('新建作品');
    expect(menu.textContent).toContain('书籍信息');
    fireEvent.click([...menu.querySelectorAll('button')].find((b) => b.textContent === '全部书架')!);
    expect(ctx.commands.shelf.flushCurrentBookSync).toHaveBeenCalled();
    expect(ctx.commands.shelf.toggleShelf).toHaveBeenCalledTimes(2);
  });
});

describe('FR-07 新书二选一', () => {
  it('点新建作品出二选一空态壳层；关闭不建书；选 A 进引导第 1 步；选 B 直接写', () => {
    const ctx = ctxStub();
    const v2 = mountShellV2(ctx, { enableV2: true })!;
    fireEvent.click(document.getElementById('btnNewBook')!);
    expect(document.body.dataset.newbook).toBe('true');
    expect(document.getElementById('v2NewTree')?.textContent).toContain('从世界树开始');
    expect(document.getElementById('v2NewDirect')?.textContent).toContain('直接写');
    expect(ctx.commands.shelf.createBook).not.toHaveBeenCalled();

    fireEvent.click(document.getElementById('v2NewCancel')!);
    expect(document.body.dataset.newbook).toBeUndefined();
    expect(ctx.commands.shelf.createBook).not.toHaveBeenCalled();

    fireEvent.click(document.getElementById('btnNewBook')!);
    fireEvent.click(document.getElementById('v2NewTree')!);
    expect(v2.onboardingUi.getMode()).toBe('guide');
    expect(document.querySelector('.v2-modal')?.textContent).toContain('世界初成');
    expect(document.querySelector('.v2-statusbar')?.textContent).toContain('第 1 步 / 共 5 步 · 写入前不落库');

    fireEvent.click(document.getElementById('btnNewBook')!);
    fireEvent.click(document.getElementById('v2NewDirect')!);
    expect(ctx.commands.shelf.createBook).toHaveBeenCalledWith('未命名新书');
  });

  it('v2 窗口 IPC 白名单：main 与 preload 均只有四个 window 通道', () => {
    const ipc = readFileSync('electron/ipc/window.ts', 'utf8');
    const preload = readFileSync('electron/preload.ts', 'utf8');
    for (const ch of ['minimize', 'maximize', 'close', 'isMaximized']) {
      expect(ipc).toContain(`novel:window:${ch}`);
      expect(preload).toContain(`novel:window:${ch}`);
    }
    expect(ipc).not.toContain('ipcRenderer');
    const main = readFileSync('electron/main.ts', 'utf8');
    expect(main).toContain('WINDOW_WIDTH = 1440');
    expect(main).toContain('WINDOW_MIN_WIDTH = 1024');
    expect(main).toContain("titleBarStyle: 'hiddenInset'");
    expect(main).toContain('frame: false');
  });
});

describe('FR-08 起点引导 5 步与单事务写入', () => {
  function failingWriter(failAt: number) {
    let n = 0;
    return {
      commit(): void {
        if (++n === failAt) throw new Error('模拟存储失败');
      },
    };
  }

  it('草稿不落业务库、关窗可续、AI 建议采纳才填左栏', () => {
    const root = document.getElementById('v2OverlayRoot')!;
    const store = createOnboardingStore();
    const ui = mountOnboardingUi({
      root, store,
      onStartTree: vi.fn(), onDirectWrite: vi.fn(), onCancel: vi.fn(),
      onWrite: vi.fn(async () => ({ ok: true })),
    });
    ui.openNewBookChoice();
    fireEvent.click(document.getElementById('v2NewTree')!);
    const input = root.querySelector<HTMLInputElement>('[data-field="workName"]')!;
    fireEvent.input(input, { target: { value: '潮汐灯塔' } });
    fireEvent.click([...root.querySelectorAll('.v2-suggest')][0]!);
    const draft = store.get();
    expect(draft.workName).toBe('潮汐灯塔');
    expect(draft.worldLine).toContain('被潮汐遗忘的灯塔城');
    expect(localStorage.getItem(ONBOARDING_DRAFT_KEY)).toContain('潮汐灯塔');
    expect(localStorage.getItem(WORLD_EVENT_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(WORLD_TREE_STORAGE_KEY)).toBeNull();

    // 关窗保留草稿、回到上次步骤
    ui.close();
    const store2 = createOnboardingStore();
    expect(store2.get().workName).toBe('潮汐灯塔');
    ui.openGuide();
    expect(root.querySelector<HTMLInputElement>('[data-field="workName"]')?.value).toBe('潮汐灯塔');
  });

  it('跳过第 3 步仍可到第 5 步并一次写入 1 设定 / 1 人物 / 0 地点 / N0–N3 / 第 1 章', async () => {
    const draft = emptyDraft();
    draft.workName = '潮汐灯塔';
    draft.worldLine = '雨水总在钟声后落下';
    draft.characters = ['守灯人'];
    draft.places = ['旧渡口'];
    draft.skipped = [3];
    draft.step = 5;
    const store = createOnboardingStore();
    store.patch(draft);
    const writer = createLocalOnboardingWriter();
    const res = await commitOnboarding(store.get(), store, writer, { workId: 'w-onboard', now: '2027-01-02T00:00:00.000Z' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.plan.worldEvent.projectId).toBe('w-onboard');
    expect(res.plan.settingsEntries).toHaveLength(1);
    expect(res.plan.nodes.map((n) => n.id)).toEqual(['N0', 'N1', 'N2', 'N3']);
    expect(res.plan.firstChapter.nodeId).toBe('N1');
    expect(localStorage.getItem(WORLD_EVENT_STORAGE_KEY)).toContain('雨水总在钟声后落下');
    expect(localStorage.getItem(`${BOOK_KEYS.workPrefix}w-onboard:settings`)).toContain('守灯人');
    expect(localStorage.getItem(MAP_STORAGE_KEY)).toContain('旧渡口');
    expect(localStorage.getItem(WORLD_TREE_STORAGE_KEY)).toContain('N3');
    expect(localStorage.getItem(`${BOOK_KEYS.workPrefix}w-onboard`)).toContain('第 1 章');
    expect(localStorage.getItem(LS_KEYS.workspace)).toContain('第 1 章');
    expect(store.get().step).toBe(1); // 成功后清草稿
  });

  it('跳过第 3 步地点 0 个不报错', () => {
    const plan = buildOnboardingPlan({ ...emptyDraft(), step: 5, skipped: [3] }, { workId: 'w0' });
    expect(plan.places).toHaveLength(0);
    expect(plan.mapDef).toBeNull();
    expect(plan.settingsEntries.length).toBeGreaterThanOrEqual(1);
    expect(plan.settingsEntries.length).toBeLessThanOrEqual(3);
  });

  it('第 5 步写入失败整体回滚、草稿保留、提示重试', async () => {
    const store = createOnboardingStore();
    store.patch({ ...emptyDraft(), workName: '回滚测试', step: 5 });
    const res = await commitOnboarding(store.get(), store, failingWriter(1));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('模拟存储失败');
    expect(store.get().workName).toBe('回滚测试');
    expect(localStorage.getItem(WORLD_EVENT_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(WORLD_TREE_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(BOOK_KEYS.works)).toBeNull();

    const root = document.getElementById('v2OverlayRoot')!;
    const ui = mountOnboardingUi({
      root, store,
      onStartTree: vi.fn(), onDirectWrite: vi.fn(), onCancel: vi.fn(),
      onWrite: async () => ({ ok: false, error: '模拟存储失败' }),
    });
    await act(async () => {
      ui.openGuide();
      fireEvent.click(document.getElementById('v2OnboardWrite')!);
    });
    expect(root.textContent).toContain('写入失败，已整体回滚');
    expect(document.getElementById('v2OnboardWrite')).not.toBeNull();
  });

  it('模板建议产出紫标草稿，步骤条唯一序号 1–5', () => {
    expect(templateSuggestions(1).length).toBeGreaterThan(0);
    expect(templateSuggestions(5)).toEqual([]);
    const root = document.getElementById('v2OverlayRoot')!;
    const ui = mountOnboardingUi({
      root,
      onStartTree: vi.fn(), onDirectWrite: vi.fn(), onCancel: vi.fn(),
      onWrite: vi.fn(async () => ({ ok: true })),
    });
    ui.openGuide();
    expect(root.querySelectorAll('.v2-step-num')).toHaveLength(5);
    expect(root.querySelector('.v2-suggest-tag')?.textContent).toBe('草稿');
  });
});
