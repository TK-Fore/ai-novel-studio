/**
 * 壳层 v2 装配（FR-09 / FR-10 / FR-11 · PRD v1.1）。
 *
 * 以增量叠加方式接管顶栏 38、图标轨 44、侧栏插槽、AI 抽屉 336、状态栏 22 与标签页；
 * 既有 #workbench / React 岛 / 命令模块全部保留，不重写业务岛。
 * 新书二选一与起点引导以覆盖层挂载，写入走单事务、失败整体回滚。
 */
import { createTabStore, type TabKind } from './tabs.js';
import { createBadgeStore, type WorkspaceKey } from './badges.js';
import { createWindowControls, readWindowBridge } from './window.js';
import { commitOnboarding, createLocalOnboardingWriter, createOnboardingStore } from './onboarding.js';
import { mountOnboardingUi } from './onboarding-ui.js';

export const SIDEBAR_WIDTH_KEY = 'ai-novel-studio:v2-sidebar-w';
export const SIDEBAR_DEFAULT = 212;
export const SIDEBAR_MIN = 160;
export const SIDEBAR_MAX = 360;

const ICONS: Record<string, string> = {
  shelf: '<rect x="3" y="4" width="7" height="7" rx="1"/><rect x="14" y="4" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  write: '<path d="M4 20h4l10-10-4-4L4 16v4Z"/><path d="m14 6 4 4"/>',
  tree: '<circle cx="6" cy="6" r="2"/><circle cx="18" cy="12" r="2"/><circle cx="18" cy="20" r="2"/><path d="M8 6h4a4 4 0 0 1 4 4v0M8 6h4a4 4 0 0 0 4 4v8"/>',
  chapters: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Z"/><path d="M9 9h7M9 13h7"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
  map: '<path d="m3 6 6-2 6 2 6-2v14l-6 2-6-2-6 2V6Z"/><path d="M9 4v14M15 6v14"/>',
  push: '<path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z"/><path d="m18 16 .7 2.3L21 19l-2.3.7L18 22l-.7-2.3L15 19l2.3-.7L18 16Z"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
};

const RAIL_ITEMS: Array<{ key: WorkspaceKey; label: string; icon: string }> = [
  { key: 'shelf', label: '书架', icon: 'shelf' },
  { key: 'write', label: '写', icon: 'write' },
  { key: 'tree', label: '树', icon: 'tree' },
  { key: 'chapters', label: '章', icon: 'chapters' },
  { key: 'settings', label: '设', icon: 'settings' },
  { key: 'map', label: '图', icon: 'map' },
  { key: 'push', label: '推', icon: 'push' },
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

/** 全局单击/快捷键只绑定一次，始终指向最新装配的 v2 实例（避免重挂载后旧监听拦截）。 */
let latestV2: { openNewBook(): void; onShortcut(e: KeyboardEvent): void } | null = null;
let globalListenersBound = false;
function bindGlobalListeners(): void {
  if (globalListenersBound || typeof document === 'undefined') return;
  globalListenersBound = true;
  document.addEventListener('click', (e) => {
    if ((e.target as HTMLElement)?.closest('#btnNewBook')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      latestV2?.openNewBook();
    }
  }, true);
  document.addEventListener('keydown', (e) => latestV2?.onShortcut(e));
}

function iconSvg(name: string): HTMLElement {
  const span = document.createElement('span');
  span.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] ?? ''}</svg>`;
  return span.firstElementChild as HTMLElement;
}

function cmd(ctx: any, domain: string, fn: string, ...args: unknown[]): unknown {
  const target = ctx?.commands?.[domain]?.[fn];
  return typeof target === 'function' ? target(...args) : undefined;
}

function readSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    const n = Number.parseInt(raw ?? '', 10);
    if (!Number.isNaN(n)) return Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, n));
  } catch { /* ignore */ }
  return SIDEBAR_DEFAULT;
}

function saveSidebarWidth(w: number): void {
  try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(w)); } catch { /* ignore */ }
}

export function mountShellV2(ctx: any = null, options: {
  enableV2?: boolean;
  writer?: ReturnType<typeof createLocalOnboardingWriter>;
  storage?: Storage | null;
} = {}) {
  const topbar = document.getElementById('v2Topbar');
  const rail = document.getElementById('v2Rail');
  const sidebar = document.getElementById('v2Sidebar');
  const resize = document.getElementById('v2SideResize');
  const drawer = document.getElementById('v2Drawer');
  const statusbar = document.getElementById('v2Statusbar');
  const overlay = document.getElementById('v2OverlayRoot');
  if (!topbar || !rail || !sidebar || !resize || !drawer || !statusbar || !overlay) return null;
  const sidebarEl: HTMLElement = sidebar;
  const resizeEl: HTMLElement = resize;
  const drawerEl: HTMLElement = drawer;
  const railEl: HTMLElement = rail;
  const statusbarEl: HTMLElement = statusbar;

  const tabs = createTabStore({ storage: options.storage });
  const badges = createBadgeStore();
  const windowControls = createWindowControls(readWindowBridge());
  const onboardingStore = createOnboardingStore({ storage: options.storage });
  const writer = options.writer ?? createLocalOnboardingWriter({ storage: options.storage });
  let workspace: WorkspaceKey = 'write';
  let sidebarOpen = false;
  let drawerOpen = false;
  let drawerTab: '助手' | '推演' | '续写' = '助手';
  let sidebarW = readSidebarWidth();
  let savedStatus: string | null = null;
  let menu: HTMLElement | null = null;
  let commandPalette: HTMLElement | null = null;

  const enableV2 = (): void => {
    document.body.dataset.shell = 'v2';
    topbar.hidden = false; rail.hidden = false; statusbar.hidden = false;
    [topbar, rail, sidebar, resize, drawer, statusbar].forEach((node) => node?.removeAttribute('hidden'));
    renderAll();
  };
  const disableV2 = (): void => {
    delete document.body.dataset.shell;
    [topbar, rail, sidebar, resize, drawer, statusbar].forEach((node) => node?.setAttribute('hidden', ''));
  };
  if (options.enableV2 ?? Boolean((globalThis as any).novel?.window)) enableV2();

  function closeMenu(): void { menu?.remove(); menu = null; }
  function closePalette(): void { commandPalette?.remove(); commandPalette = null; }

  function renderStatus(): void {
    const docs: any[] = ctx?.doc?.state?.docs ?? [];
    const active = docs.find((d) => d.id === ctx?.doc?.state?.activeId) ?? docs[0];
    const words = (active?.paras ?? []).reduce((sum: number, p: any) => sum + String(p.text ?? '').length, 0);
    const summary = badges.summary();
    statusbarEl.replaceChildren(
      el('span', { text: '已保存' }),
      el('span', { text: `${words} 字` }),
      el('span', { text: active?.nodeId ? `节点 ${active.nodeId} · ${active.title ?? '第 1 章'}` : (active?.title ?? '第 1 章') }),
      el('span', { text: summary.pending > 0 ? `${summary.pending} 个待处理` : '无待处理' }),
      el('span', { class: 'v2-status-spacer' }),
      el('span', { text: savedStatus ?? '模型 · 离线模板' }),
      el('span', { text: 'UTF-8' }),
    );
  }

  function renderTabs(): void {
    const host = document.getElementById('v2Tabs');
    if (!host) return;
    host.replaceChildren();
    const list = tabs.getTabs();
    const activeId = tabs.getActiveId();
    list.forEach((tab, idx) => {
      const btn = el('button', {
        type: 'button', class: 'v2-tab', role: 'tab',
        'aria-selected': tab.id === activeId ? 'true' : 'false',
        'data-tab-id': tab.id,
      },
        el('span', { text: tab.title }),
        tab.dirty ? el('span', { class: 'v2-tab-dirty', text: '●' }) : document.createTextNode(''),
      );
      btn.addEventListener('click', () => { tabs.activate(tab.id); activateTab(tab); });
      btn.addEventListener('dragstart', (e) => { (e as DragEvent).dataTransfer?.setData('text/plain', tab.id); });
      btn.addEventListener('dragover', (e) => e.preventDefault());
      btn.addEventListener('drop', (e) => {
        e.preventDefault();
        const from = (e as DragEvent).dataTransfer?.getData('text/plain');
        if (from) tabs.reorder(from, tab.id);
      });
      const close = el('button', { type: 'button', class: 'v2-tab-close', 'aria-label': `关闭 ${tab.title}`, text: '×' });
      close.addEventListener('click', (e) => { e.stopPropagation(); closeTab(tab.id); });
      btn.append(close);
      host.append(btn);
      if (idx < 2) void idx;
    });
  }

  function activateTab(tab: { id: string; kind: TabKind; refId: string }): void {
    if (tab.kind === 'chapter') {
      cmd(ctx, 'editor', 'openDoc', tab.refId);
      switchWorkspace('write');
    } else if (tab.kind === 'tree') switchWorkspace('tree');
    else if (tab.kind === 'map') switchWorkspace('map');
    else if (tab.kind === 'push') switchWorkspace('push');
    else switchWorkspace('settings');
    const state = tabs.viewState(tab.id);
    if (state && typeof state === 'object') {
      const scroller = document.getElementById('prose');
      const s = state as { scrollTop?: number };
      if (scroller && typeof s.scrollTop === 'number') scroller.scrollTop = s.scrollTop;
    }
    renderAll();
  }

  function closeTab(id: string, force = false): void {
    const res = force ? { closed: tabs.forceClose(id), needsConfirm: false }
      : tabs.close(id);
    if (res.needsConfirm) {
      if (typeof window !== 'undefined' && !window.confirm('该标签有未保存内容，确定关闭？')) return;
      tabs.forceClose(id);
    }
    renderAll();
  }

  function renderRail(): void {
    railEl.replaceChildren();
    RAIL_ITEMS.forEach((item, i) => {
      if (i === 1) railEl.append(el('div', { class: 'v2-rail-sep' }));
      const btn = el('button', {
        type: 'button', class: 'v2-rail-btn', 'data-workspace': item.key,
        'aria-label': item.label, 'aria-current': workspace === item.key ? 'page' : 'false',
      }, iconSvg(item.icon));
      const badge = badges.get(item.key);
      if (badge.tone !== 'none') {
        btn.append(el('span', { class: 'v2-rail-dot', 'data-tone': badge.tone, 'data-count': String(badge.count) }));
      }
      btn.addEventListener('click', () => item.key === 'shelf' ? openShelf() : switchWorkspace(item.key));
      railEl.append(btn);
    });
    const more = el('button', { type: 'button', class: 'v2-rail-btn v2-rail-bottom', 'aria-label': '更多', 'data-workspace': 'more' }, iconSvg('more'));
    more.addEventListener('click', () => showBookMenu(more));
    railEl.append(more);
  }

  function renderSidebar(): void {
    const show = sidebarOpen && ['write', 'chapters'].includes(workspace);
    document.body.dataset.sidebarOpen = show ? 'true' : 'false';
    sidebarEl.hidden = !show;
    resizeEl.hidden = !show;
    if (!show) return;
    sidebarEl.style.setProperty('--v2-sidebar-w', `${sidebarW}px`);
    document.body.style.setProperty('--v2-sidebar-w', `${sidebarW}px`);
    const docs: any[] = ctx?.doc?.state?.docs ?? [];
    const activeId = ctx?.doc?.state?.activeId;
    sidebarEl.replaceChildren(el('div', { class: 'v2-sidebar-head' }, el('span', { text: '本书' })));
    docs.forEach((d) => {
      const item = el('button', {
        type: 'button', class: 'v2-sidebar-item', 'aria-current': d.id === activeId ? 'true' : 'false',
        text: d.title ?? '无题',
      });
      item.addEventListener('click', () => { tabs.open({ kind: 'chapter', refId: d.id, title: d.title }); activateTab(tabs.getActive()!); });
      sidebarEl.append(item);
    });
  }

  function renderDrawer(): void {
    drawerEl.hidden = !drawerOpen;
    if (!drawerOpen) return;
    const tabbar = el('div', { class: 'v2-drawer-tabs' });
    (['助手', '推演', '续写'] as const).forEach((name) => {
      const btn = el('button', {
        type: 'button', class: 'v2-drawer-tab', 'aria-selected': drawerTab === name ? 'true' : 'false', text: name,
      });
      btn.addEventListener('click', () => { drawerTab = name; renderDrawer(); });
      tabbar.append(btn);
    });
    const body = el('div', { class: 'v2-drawer-body', text: drawerTab === '助手'
      ? '助手：选中正文可交给 AI；离线模板不假装听懂。'
      : drawerTab === '推演' ? '推演：⌘⇧D 打开梦境抉择。' : '续写：光标停在某段后按 ⌘↵ 续写。' });
    drawerEl.replaceChildren(tabbar, body);
  }

  function renderAll(): void { renderRail(); renderTabs(); renderSidebar(); renderDrawer(); renderStatus(); }

  function switchWorkspace(next: WorkspaceKey): void {
    workspace = next;
    // FR-09 规则 4：树 / 节点 / 推演 / 分枝管理工作区不展开侧栏（画布即全貌）
    sidebarOpen = ['write', 'chapters'].includes(next);
    if (next === 'tree') cmd(ctx, 'shelf', 'openView', 'worldtree');
    else if (next === 'map') cmd(ctx, 'shelf', 'openView', 'map');
    else if (next === 'settings') cmd(ctx, 'system', 'toggleSettings');
    else if (next === 'push') cmd(ctx, 'plugins', 'isEnabled', 'plugin-dream') && cmd(ctx, 'dream', 'openDream');
    renderAll();
  }

  function openShelf(): void {
    // FR-10：回书架前 flush 当前章
    if (ctx?.commands?.shelf?.flushCurrentBookSync) void ctx.commands.shelf.flushCurrentBookSync();
    cmd(ctx, 'shelf', 'toggleShelf');
    switchWorkspace('shelf');
  }

  function showBookMenu(anchor: HTMLElement): void {
    closeMenu();
    const menuEl = el('div', { class: 'v2-menu', role: 'menu', id: 'v2BookMenu' });
    const items: Array<[string, () => void]> = [
      ['当前书', () => { closeMenu(); switchWorkspace('write'); }],
      ['最近打开', () => { closeMenu(); openShelf(); }],
      ['全部书架', () => { closeMenu(); openShelf(); }],
      ['新建作品', () => { closeMenu(); openNewBook(); }],
      ['书籍信息', () => { closeMenu(); switchWorkspace('settings'); }],
    ];
    items.forEach(([label, fn]) => {
      const b = el('button', { type: 'button', role: 'menuitem', text: label });
      b.addEventListener('click', fn);
      menuEl.append(b);
    });
    document.body.append(menuEl);
    const rect = anchor.getBoundingClientRect();
    menuEl.style.top = `${rect.bottom + 4}px`;
    menuEl.style.left = `${Math.min(rect.left, window.innerWidth - 180)}px`;
    menu = menuEl;
    const onOutside = (e: MouseEvent): void => {
      if (!menuEl.contains(e.target as Node) && e.target !== anchor) { closeMenu(); document.removeEventListener('mousedown', onOutside); }
    };
    document.addEventListener('mousedown', onOutside);
  }

  function showCommandPalette(): void {
    closePalette();
    const box = el('div', { class: 'v2-menu', role: 'dialog', 'aria-label': '命令口', id: 'v2CmdPalette' });
    const input = el('input', { class: 'v2-input', placeholder: '跳章 / 节点 / 人物 / 命令（⌘K）', 'aria-label': '命令口输入' });
    const list = el('div');
    const commands: Array<[string, () => void]> = [
      ['新建作品', () => openNewBook()],
      ['打开书架（⌘O）', () => openShelf()],
      ['世界树视图', () => { tabs.open({ kind: 'tree', refId: 'tree', title: '世界树' }); activateTab(tabs.getActive()!); }],
      ['AI 抽屉（⌘L）', () => toggleDrawer()],
    ];
    (ctx?.doc?.state?.docs ?? []).forEach((d: any) => commands.push([d.title, () => {
      tabs.open({ kind: 'chapter', refId: d.id, title: d.title });
      activateTab(tabs.getActive()!);
    }]));
    const render = (q: string): void => {
      list.replaceChildren();
      commands.filter(([label]) => label.toLowerCase().includes(q.toLowerCase())).forEach(([label, fn]) => {
        const b = el('button', { type: 'button', text: label });
        b.addEventListener('click', () => { closePalette(); fn(); });
        list.append(b);
      });
    };
    input.addEventListener('input', () => render(input.value));
    render('');
    box.append(input, list);
    document.body.append(box);
    commandPalette = box;
    input.focus();
  }

  function toggleDrawer(): void { drawerOpen = !drawerOpen; renderDrawer(); }
  function toggleSidebar(): void { sidebarOpen = !sidebarOpen; renderSidebar(); }

  // 侧栏拖拽：7px 热区 + 青瓷参考线 + 双击复位 + 宽度记忆
  resizeEl.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarW;
    resizeEl.dataset.dragging = 'true';
    const onMove = (ev: MouseEvent): void => {
      sidebarW = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, startW + ev.clientX - startX));
      document.body.style.setProperty('--v2-sidebar-w', `${sidebarW}px`);
    };
    const onUp = (): void => {
      resizeEl.dataset.dragging = 'false';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      saveSidebarWidth(sidebarW);
      renderSidebar();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
  resizeEl.addEventListener('dblclick', () => { sidebarW = SIDEBAR_DEFAULT; saveSidebarWidth(sidebarW); renderSidebar(); });

  // 顶栏按钮
  document.getElementById('v2BookBtn')?.addEventListener('click', (e) => showBookMenu(e.currentTarget as HTMLElement));
  document.getElementById('v2AddTab')?.addEventListener('click', () => {
    const doc0 = (ctx?.doc?.state?.docs ?? [])[0];
    tabs.open({ kind: 'chapter', refId: doc0?.id ?? 'd1', title: doc0?.title ?? '第 1 章' });
    activateTab(tabs.getActive()!);
  });
  document.getElementById('v2Cmd')?.addEventListener('click', showCommandPalette);
  document.getElementById('v2Push')?.addEventListener('click', () => { tabs.open({ kind: 'push', refId: 'push', title: '推演' }); switchWorkspace('push'); });
  document.getElementById('v2Settings')?.addEventListener('click', () => switchWorkspace('settings'));
  // 无边框窗口按钮
  const wcontrols = document.getElementById('v2WindowControls');
  if (wcontrols) {
    ([['minimize', '−'], ['maximize', '□'], ['close', '×']] as const).forEach(([fn, text]) => {
      const b = el('button', { type: 'button', 'aria-label': fn, text });
      b.addEventListener('click', () => windowControls[fn]());
      wcontrols.append(b);
    });
  }

  // 新书二选一与起点引导
  const onboardingUi = mountOnboardingUi({
    root: overlay,
    store: onboardingStore,
    onStatus: (text) => { savedStatus = text; renderStatus(); },
    onStartTree: () => { /* 进入引导第 1 步；建书与节点在第 5 步一次事务落库 */ },
    onDirectWrite: () => { cmd(ctx, 'shelf', 'createBook', '未命名新书'); },
    onCancel: () => { /* 草稿保留，关窗可续 */ },
    onWrite: async (draft) => commitOnboarding(draft, onboardingStore, writer),
  });

  function openNewBook(): void {
    enableV2();
    onboardingUi.openNewBookChoice();
  }

  // FR-11 快捷键（与 session.ts 既有键不冲突）
  function onShortcut(e: KeyboardEvent): void {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === 'b' && !e.shiftKey) { e.preventDefault(); toggleSidebar(); }
    else if (k === 'l') { e.preventDefault(); toggleDrawer(); }
    else if (k === 'k') { e.preventDefault(); showCommandPalette(); }
    else if (k === 'w') {
      const active = tabs.getActive();
      if (active) { e.preventDefault(); closeTab(active.id); }
    } else if (k === 't' && e.shiftKey) { e.preventDefault(); const t = tabs.restore(); if (t) activateTab(t); }
    else if (k === 'o') { e.preventDefault(); openShelf(); }
    else if (k === 's') { e.preventDefault(); void cmd(ctx, 'shelf', 'flushCurrentBookSync'); }
    else if (k === 'b' && e.shiftKey) { e.preventDefault(); cmd(ctx, 'worldtree', 'forkSelected'); }
    else if (k === 'd' && e.shiftKey) { e.preventDefault(); cmd(ctx, 'dream', 'openDream'); }
    else if (['1', '2', '3'].includes(k)) {
      const tab = tabs.getTabs()[Number(k) - 1];
      if (tab) { e.preventDefault(); tabs.activate(tab.id); activateTab(tab); }
    }
  }

  // 若上次引导草稿仍在，启动时恢复上次步骤（关窗可续）
  if (onboardingStore.get().step > 1 && windowControls.available) {
    // 仅桌面端自动续引导，避免网页端首屏被打断
    onboardingUi.openGuide();
  }

  tabs.subscribe(renderTabs);
  badges.subscribe(() => { renderRail(); renderStatus(); });
  renderAll();

  const api = {
    tabs, badges, windowControls, onboardingStore, onboardingUi,
    enableV2, disableV2, switchWorkspace, toggleDrawer, toggleSidebar,
    openNewBook, openShelf, showCommandPalette, renderAll, onShortcut,
    setBadge: (w: WorkspaceKey, kind: 'pending' | 'draft', count: number) => badges.set(w, kind, count),
  };
  latestV2 = api;
  bindGlobalListeners();
  return api;
}
