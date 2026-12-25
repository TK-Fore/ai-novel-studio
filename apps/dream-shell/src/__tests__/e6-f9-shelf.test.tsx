// @vitest-environment jsdom
/**
 * F9 书架层（#1 书架卡片 / #11 卡片菜单 + 作品切换菜单 / #17 空态 / #10 tooltip 触发器）行为测试。
 *
 * 覆盖：
 *  - ShelfIsland 渲染：网格卡 / 列表行类名与 coverVars 自定义属性、空态 EmptyState（无 .shelf-empty-art）、
 *    顶栏与两条状态条的 portal 节点（id / class / 文案）；
 *  - 纯展示 actions 回注：openBook / bookOp / newBook / openShelfTrash / checkUpdate / openExport / toggleShelf；
 *  - 卡片菜单（HostedMenu + MenuHost 守卫层 layer:'cardMenu' prio 105）：点 ⋯ 开、菜单项文案随 pinned、
 *    点位 → cardMenuPick、再点同一 ⋯ 关（不重开）、Esc 单一权威只关一层、点外关；
 *  - picker（layer:'picker' prio 104）：RadioItem aria-checked / is-cur / 「当前」、选中另一本 → pickBook、
 *    空态 + #pickerMore、Esc 关且 reason='layer' 回调、aria-expanded 由 app.js 回调同步；
 *  - #10 tooltip：hover:hover 400ms 出 role=tooltip popup + aria-describedby；hover:none 退化为裸元素、无 title；
 *  - shelf-store：同值不通知 / resetShelf / 订阅；
 *  - 静态断言：index.html 旧节点全删、新 slot 与 #reactShelf 在；app.js 旧捕获/旧监听已删、
 *    mountShelf + shelfHost 注册 + setShelf 推快照 + 点外/resize 监听已移走；shell.css 适配。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactMenuHost, TOOLTIP_DELAY_MS, type HostChangeReason } from '../ui/kit/react';
import {
  SHELF_INITIAL,
  getShelf,
  resetShelf,
  setShelf,
  subscribeShelf,
  type ShelfCardVM,
} from '../ui/features/shelf/shelf-store';
import { ShelfIsland, mountShelf, type ShelfActions } from '../ui/features/shelf/ShelfIsland';
import { coverVars } from '../ui/features/shelf/cover';
import { blankComments } from './e2-source';

installDomStubs();

const APP_JS = readFileSync('apps/dream-shell/src/shell/app.js', 'utf8');
const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');
const SHELL_CSS = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');

/* ============================ 工具 ============================ */

const SLOT_IDS = [
  'slotProtoChip', 'slotBtnShelf', 'slotBookPick', 'slotShelfCount', 'slotBtnShelfTrash',
  'slotShelfStats', 'slotShelfSaved', 'slotShelfTrashMeta', 'slotSbVersion', 'slotSbUpdate',
  'slotStatSaved', 'slotSbExport', 'slotSbProto',
];

function buildDom(): void {
  const app = document.createElement('div');
  app.id = 'appProbe';
  app.innerHTML = SLOT_IDS.map((id) => `<span class="rd-slot" id="${id}"></span>`).join('');
  const shelf = document.createElement('div');
  shelf.id = 'reactShelf';
  document.body.appendChild(app);
  document.body.appendChild(shelf);
  // F11：#btnBookPick 改由 ShelfIsland 渲染（TipButton portal 到 #slotBookPick），不再手建静态节点
}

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

function cardsFixture(): ShelfCardVM[] {
  return [
    {
      id: 'b1', name: '雾港来信', pinned: true, initial: '雾', chLabel: '第 2 章 潮声',
      wordsText: '1,234 字', timeText: '今天', listSub: '第 2 章 潮声 · 1,234 字 · 今天 · 已置顶',
    },
    {
      id: 'b2', name: '长夜行舟', pinned: false, initial: '长', chLabel: '还没有章节',
      wordsText: '0 字', timeText: '昨天', listSub: '还没有章节 · 0 字 · 昨天',
    },
  ];
}

function seedSnapshot(over: Partial<typeof SHELF_INITIAL> = {}): void {
  setShelf({
    cards: cardsFixture(),
    picker: [
      { id: 'b1', name: '雾港来信', isCur: true, meta: '★ 第 2 章 潮声 · 今天' },
      { id: 'b2', name: '长夜行舟', isCur: false, meta: '还没有章节 · 昨天' },
    ],
    empty: false,
    curName: '雾港来信',
    curBookId: 'b1',
    countText: '共 2 本',
    shelfView: 'grid',
    trashCount: 1,
    statsText: '2 本 · 3 章 · 1,234 字',
    trashMeta: '回收站 1 本',
    ...over,
  });
}

type MockActions = { [K in keyof ShelfActions]: ReturnType<typeof vi.fn> };
function makeActions(): MockActions {
  return {
    toggleShelf: vi.fn(), openBook: vi.fn(), newBook: vi.fn(), openShelfTrash: vi.fn(),
    checkUpdate: vi.fn(), openExport: vi.fn(), cardMenuOpen: vi.fn(), cardMenuClose: vi.fn(),
    cardMenuPick: vi.fn(), bookOp: vi.fn(), pickBook: vi.fn(), pickerMore: vi.fn(),
  };
}
const asActions = (m: MockActions): ShelfActions => m as unknown as ShelfActions;

function setup(opts: { withGhost?: boolean } = {}) {
  const stack = createLayerStack({ history: null });
  if (opts.withGhost) stack.pushGuard('ghost', () => {});
  const host = createReactMenuHost(stack);
  const cardChanges: Array<[boolean, HostChangeReason]> = [];
  const pickerChanges: Array<[boolean, HostChangeReason]> = [];
  const cardMenu = host.register({
    id: 'cardMenu',
    layer: 'cardMenu',
    onOpenChange: (open, reason) => {
      cardChanges.push([open, reason]);
      if (!open) setShelf({ cardMenuBookId: null, cardMenuPinned: false });
    },
  });
  const picker = host.register({
    id: 'picker',
    layer: 'picker',
    onOpenChange: (open, reason) => {
      pickerChanges.push([open, reason]);
      // F11：aria-expanded 由 ShelfIsland 订 host.store 自己给；这里只管 Esc 关闭后回焦
      const btn = document.getElementById('btnBookPick');
      if (!open && reason === 'layer') btn?.focus();
    },
  });
  const actions = makeActions();
  const utils = renderWithServices(<ShelfIsland host={host} actions={asActions(actions)} />);
  return { stack, host, cardMenu, picker, cardChanges, pickerChanges, actions, ...utils };
}

function wireAppEsc(stack: ReturnType<typeof createLayerStack>): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') stack.closeTop();
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

function outsideEl(): HTMLElement {
  let el = document.getElementById('outsideProbe');
  if (!el) {
    el = document.createElement('div');
    el.id = 'outsideProbe';
    document.body.appendChild(el);
  }
  return el;
}

beforeEach(() => {
  stubHover(true);
  buildDom();
  resetShelf();
  seedSnapshot();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  resetShelf();
  vi.useRealTimers();
});

/* ============================ 渲染 ============================ */

describe('F9 · ShelfIsland 渲染', () => {
  it('网格卡：.book / data-book-id / coverVars 自定义属性 / 首字水印 / 章节与字数时间 / aria-label', () => {
    setup();
    const grid = document.getElementById('shelfGrid')!;
    expect(grid.hidden).toBe(false);
    const cards = grid.querySelectorAll('article.book');
    expect(cards.length).toBe(2);
    const first = cards[0] as HTMLElement;
    expect(first.dataset.bookId).toBe('b1');
    expect(first.classList.contains('pinned')).toBe(true);
    // coverVars 写入 --cv-*-l / --cv-*-d 六个自定义属性
    const vars = coverVars('b1');
    for (const k of Object.keys(vars)) {
      expect(first.style.getPropertyValue(k)).toBe(vars[k]);
    }
    expect(first.querySelector('.hit')!.getAttribute('aria-label')).toBe('打开《雾港来信》');
    expect(first.querySelector('.wm')!.textContent).toBe('雾');
    expect(first.querySelector('.ct')!.textContent).toBe('雾港来信');
    expect(first.querySelector('.meta .ch')!.textContent).toBe('第 2 章 潮声');
    expect(first.querySelector('.meta .sub')!.textContent).toContain('1,234 字');
    expect(first.querySelector('.meta .sub')!.textContent).toContain('今天');
    expect(first.querySelector('.more')!.getAttribute('aria-haspopup')).toBe('menu');
    expect(first.querySelector('.more')!.getAttribute('aria-label')).toBe('《雾港来信》的更多操作');
  });

  it('列表视图：shelfView=list → #shelfList 可见 / #shelfGrid 隐藏；行可 tab 聚焦、键盘 Enter 打开', () => {
    seedSnapshot({ shelfView: 'list' });
    const { actions } = setup();
    expect(document.getElementById('shelfGrid')!.hidden).toBe(true);
    const list = document.getElementById('shelfList')!;
    expect(list.hidden).toBe(false);
    const rows = list.querySelectorAll('.list-row');
    expect(rows.length).toBe(2);
    const row = rows[0] as HTMLElement;
    expect(row.getAttribute('role')).toBe('button');
    expect(row.tabIndex).toBe(0);
    expect(row.querySelector('.list-sub')!.textContent).toBe('第 2 章 潮声 · 1,234 字 · 今天 · 已置顶');
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(actions.openBook).toHaveBeenCalledWith('b1');
    // 行内操作按钮：stopPropagation，不触发 openBook，直接 bookOp
    const opBtns = row.querySelectorAll('.list-ops .icon-btn');
    expect(opBtns.length).toBe(3);
    fireEvent.click(opBtns[1]!);
    expect(actions.bookOp).toHaveBeenCalledWith('pin', 'b1');
    expect(actions.openBook).toHaveBeenCalledTimes(1);
  });

  it('空态：EmptyState 文案 + #btnNewBookEmpty → newBook；无 .shelf-empty-art', () => {
    seedSnapshot({ cards: [], picker: [], empty: true, countText: '共 0 本', curName: '还没有作品', curBookId: '' });
    const { actions } = setup();
    const empty = document.querySelector('.ui-empty.shelf-empty')!;
    expect(empty).not.toBeNull();
    expect(empty.querySelector('h2')!.textContent).toBe('书架还空着');
    expect(document.querySelector('.shelf-empty-art')).toBeNull();
    const btn = document.getElementById('btnNewBookEmpty')!;
    fireEvent.click(btn);
    expect(actions.newBook).toHaveBeenCalledTimes(1);
    // 空态时网格与列表都隐藏
    expect(document.getElementById('shelfGrid')!.hidden).toBe(true);
    expect(document.getElementById('shelfList')!.hidden).toBe(true);
  });

  it('portal 节点：顶栏 + 书架状态条 + 编辑器状态条（id / class / 文案 / 徽标）', () => {
    setup();
    expect(document.querySelector('#slotBookPick #bookPickName')!.textContent).toBe('雾港来信');
    expect(document.querySelector('#slotShelfCount #shelfCount')!.textContent).toBe('共 2 本');
    expect(document.querySelector('#slotShelfStats #sbShelfStats')!.textContent).toBe('2 本 · 3 章 · 1,234 字');
    expect(document.querySelector('#slotShelfTrashMeta #sbShelfTrashMeta')!.textContent).toBe('回收站 1 本');
    const trashCount = document.getElementById('shelfTrashCount')!;
    expect(trashCount.textContent).toBe('1');
    expect(trashCount.classList.contains('is-on')).toBe(true);
    expect(document.querySelector('#slotSbExport #sbExport')!.textContent).toBe(SHELF_INITIAL.exportText);
    expect(document.getElementById('shelfSaved')!.textContent).toContain('已自动保存');
    expect(document.getElementById('statSaved')!.textContent).toContain('已自动保存');
    expect(document.getElementById('sbProto')!.textContent).toBe('v0.1');
    expect(document.getElementById('protoChip')!.textContent).toBe('v0.1');
    // 更新按钮文案/圆点随快照
    setShelf({ versionText: 'v0.3.0', dotNew: true, statusText: '发现新版本', statusBusy: true });
    return waitFor(() => {
      expect(document.getElementById('verText')!.textContent).toBe('v0.3.0');
      expect(document.getElementById('verDot')!.classList.contains('is-new')).toBe(true);
      expect(document.getElementById('sbUpdateText')!.textContent).toBe('发现新版本');
      expect(document.getElementById('sbUpdate')!.classList.contains('is-busy')).toBe(true);
    });
  });

  it('纯展示按钮 → actions 回注（toggleShelf / openShelfTrash / checkUpdate / openExport / openBook）', () => {
    const { actions } = setup();
    fireEvent.click(document.getElementById('btnShelf')!);
    fireEvent.click(document.getElementById('btnShelfTrash')!);
    fireEvent.click(document.getElementById('sbExport')!);
    fireEvent.click(document.getElementById('sbVersion')!);
    fireEvent.click(document.getElementById('sbUpdate')!);
    const hit = document.querySelector('article.book .hit')!;
    fireEvent.click(hit);
    expect(actions.toggleShelf).toHaveBeenCalledTimes(1);
    expect(actions.openShelfTrash).toHaveBeenCalledTimes(1);
    expect(actions.openExport).toHaveBeenCalledTimes(1);
    expect(actions.checkUpdate).toHaveBeenCalledTimes(2);
    expect(actions.openBook).toHaveBeenCalledWith('b1');
  });
});

/* ============================ 卡片菜单 ============================ */

describe('F9 · #cardMenu（HostedMenu + layer:cardMenu 105）', () => {
  it('点 ⋯ → cardMenuOpen(id)；快照 cardMenuBookId 后菜单开：role=menu、三项、置顶文案 / 危险项', async () => {
    const { actions, stack, cardMenu } = setup();
    const more = document.querySelector('article.book .more')!;
    fireEvent.pointerDown(more);
    fireEvent.click(more);
    expect(actions.cardMenuOpen).toHaveBeenCalledWith('b1');
    // app.js 的 cardMenuOpen(id)：推快照 + handle.open()
    act(() => {
      setShelf({ cardMenuBookId: 'b1', cardMenuPinned: true });
      cardMenu.open();
    });
    const menu = await screen.findByRole('menu');
    expect(menu.getAttribute('aria-label')).toBe('作品操作');
    expect(menu.querySelectorAll('.card-menu-item').length).toBe(3);
    expect(document.getElementById('cardMenuPin')!.textContent).toBe('☆ 取消置顶');
    expect(menu.querySelector('[data-act="rename"]')!.textContent).toBe('✎ 重命名');
    expect(menu.querySelector('[data-act="delete"]')!.textContent).toBe('✕ 删除');
    expect(stack.isOpen('cardMenu')).toBe(true);
    expect(stack.names()).toEqual(['cardMenu']);
  });

  it('点菜单项 → cardMenuPick(op, id)', async () => {
    const { actions, cardMenu } = setup();
    act(() => {
      setShelf({ cardMenuBookId: 'b2', cardMenuPinned: false });
      cardMenu.open();
    });
    await screen.findByRole('menu');
    expect(document.getElementById('cardMenuPin')!.textContent).toBe('☆ 固定置顶');
    fireEvent.click(document.querySelector('[data-act="rename"]')!);
    expect(actions.cardMenuPick).toHaveBeenCalledWith('rename', 'b2');
  });

  it('已开时再点同一 ⋯（pointerdown 记号）→ cardMenuClose 而不是重开', () => {
    const { actions } = setup();
    const more = document.querySelector('article.book .more')!;
    // 快照记录当前卡片菜单指向 b1 且锚点就是它（真实流程里 cardAnchorRef 只在 open 时写入）
    act(() => {
      setShelf({ cardMenuBookId: 'b1', cardMenuPinned: true });
    });
    // 第一次 pointerdown：快照还没指向它 → 'open'
    fireEvent.pointerDown(more);
    fireEvent.click(more);
    expect(actions.cardMenuOpen).toHaveBeenCalledWith('b1');
    // 第二次（锚点已记录，同一按钮）→ toggle
    fireEvent.pointerDown(more);
    fireEvent.click(more);
    expect(actions.cardMenuClose).toHaveBeenCalledTimes(1);
  });

  it('Esc 单一权威：菜单与 ghost 同开，一次 Esc 只关 cardMenu（栈剩 ghost），reason=layer', async () => {
    const { stack, cardMenu, cardChanges } = setup({ withGhost: true });
    const off = wireAppEsc(stack);
    act(() => {
      setShelf({ cardMenuBookId: 'b1', cardMenuPinned: false });
      cardMenu.open();
    });
    await screen.findByRole('menu');
    expect(stack.names().sort()).toEqual(['cardMenu', 'ghost']);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(stack.names()).toEqual(['ghost']);
    expect(cardChanges[cardChanges.length - 1]).toEqual([false, 'layer']);
    expect(getShelf().cardMenuBookId).toBeNull();
    off();
  });

  it('点外（pointerDown）→ 原语关菜单（reason=api），快照清理', async () => {
    const { stack, cardMenu, cardChanges } = setup();
    const out = outsideEl();
    act(() => {
      setShelf({ cardMenuBookId: 'b1', cardMenuPinned: false });
      cardMenu.open();
    });
    await screen.findByRole('menu');
    fireEvent.pointerDown(out);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(stack.isOpen('cardMenu')).toBe(false);
    expect(cardChanges[cardChanges.length - 1]).toEqual([false, 'api']);
    expect(getShelf().cardMenuBookId).toBeNull();
  });

  it('modal=false：不渲染 backdrop，不改 body 滚动锁', async () => {
    const { cardMenu } = setup();
    act(() => cardMenu.open());
    await screen.findByRole('menu');
    expect(document.querySelector('.ui-menu-backdrop, [data-base-ui-menu-backdrop]')).toBeNull();
  });
});

/* ============================ picker ============================ */

describe('F9 · #picker（HostedMenu + Menu.RadioGroup + layer:picker 104）', () => {
  it('RadioItem：aria-checked 随当前书、is-cur / 「当前」徽标、点另一本 → pickBook(id)', async () => {
    const { actions, picker } = setup();
    act(() => picker.open());
    await screen.findByRole('menu');
    const items = document.querySelectorAll('.picker-item');
    expect(items.length).toBe(2);
    const cur = items[0] as HTMLElement;
    const other = items[1] as HTMLElement;
    expect(cur.getAttribute('aria-checked')).toBe('true');
    expect(other.getAttribute('aria-checked')).toBe('false');
    expect(cur.classList.contains('is-cur')).toBe(true);
    expect(cur.querySelector('.pi-cur')!.textContent).toBe('当前');
    expect(other.querySelector('.pi-cur')).toBeNull();
    expect(cur.querySelector('.pi-meta')!.textContent).toBe('★ 第 2 章 潮声 · 今天');
    expect(other.querySelector('.pi-name')!.textContent).toBe('长夜行舟');
    fireEvent.click(other);
    expect(actions.pickBook).toHaveBeenCalledWith('b2');
  });

  it('空态：.picker-empty 文案 + #pickerMore 仍可用；点它 → pickerMore()', async () => {
    seedSnapshot({ cards: [], picker: [], empty: true, curBookId: '', countText: '共 0 本' });
    const { actions, picker } = setup();
    act(() => picker.open());
    await screen.findByRole('menu');
    expect(document.querySelector('.picker-empty')!.textContent).toBe('书架还是空的');
    expect(document.querySelectorAll('.picker-item').length).toBe(0);
    const more = document.getElementById('pickerMore')!;
    expect(more.textContent).toBe('书架…（看全部作品）');
    fireEvent.click(more);
    expect(actions.pickerMore).toHaveBeenCalledTimes(1);
  });

  it('Esc：layerStack.closeTop() 关 picker，回调 reason=layer，aria-expanded 回 false 且回焦 #btnBookPick', async () => {
    const { stack, picker, pickerChanges } = setup();
    const off = wireAppEsc(stack);
    const btn = document.getElementById('btnBookPick')!;
    act(() => picker.open());
    await screen.findByRole('menu');
    expect(stack.names()).toEqual(['picker']);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(stack.isOpen('picker')).toBe(false);
    expect(pickerChanges[pickerChanges.length - 1]).toEqual([false, 'layer']);
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(btn);
    off();
  });

  it('Esc 只关最高层：picker(104) 与 sheet(100) 同开 → 先关 picker 再关 sheet', async () => {
    const stack = createLayerStack({ history: null });
    stack.pushGuard('sheet', () => {});
    const host = createReactMenuHost(stack);
    const picker = host.register({ id: 'picker', layer: 'picker' });
    const actions = makeActions();
    renderWithServices(<ShelfIsland host={host} actions={asActions(actions)} />);
    const off = wireAppEsc(stack);
    act(() => picker.open());
    await screen.findByRole('menu');
    expect(stack.names().sort()).toEqual(['picker', 'sheet']);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(stack.names()).toEqual(['sheet']);
    off();
  });
});

/* ============================ tooltip ============================ */

describe('F9 · #10 tooltip（TipButton / TipSpan，7 触发器 + 编辑器状态条 2 个）', () => {
  const TRIGGERS = ['btnShelf', 'btnShelfTrash', 'sbExport', 'sbVersion', 'sbUpdate', 'shelfSaved', 'statSaved', 'protoChip', 'sbProto'];

  it('hover:hover：悬停 400ms 出 popup（role=tooltip + aria-describedby 指向它），撤离后消失', () => {
    vi.useFakeTimers();
    setup();
    const btn = document.getElementById('btnShelf')!;
    act(() => {
      fireEvent.mouseEnter(btn);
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
    expect(popup!.textContent).toBe('返回书架（看全部作品）');
    const described = btn.getAttribute('aria-describedby');
    expect(described).toBeTruthy();
    expect(document.getElementById(described!)).toBe(popup);
    expect(popup!.getAttribute('role')).toBe('tooltip');
  });

  it('全部触发器都挂上了 tooltip（非交互 span 用 TipSpan，不写原生 title），且不含旧 title= 属性', () => {
    setup();
    for (const id of TRIGGERS) {
      const el = document.getElementById(id)!;
      expect(el, id).not.toBeNull();
      expect(el.hasAttribute('title'), `${id} 不应再用原生 title`).toBe(false);
    }
    // 交互按钮是 <button>，TipSpan 是 <span>
    expect(document.getElementById('btnShelf')!.tagName).toBe('BUTTON');
    expect(document.getElementById('sbExport')!.tagName).toBe('BUTTON');
    expect(document.getElementById('sbVersion')!.tagName).toBe('BUTTON');
    expect(document.getElementById('sbUpdate')!.tagName).toBe('BUTTON');
    expect(document.getElementById('btnShelfTrash')!.tagName).toBe('BUTTON');
    expect(document.getElementById('protoChip')!.tagName).toBe('SPAN');
    expect(document.getElementById('shelfSaved')!.tagName).toBe('SPAN');
    expect(document.getElementById('statSaved')!.tagName).toBe('SPAN');
    expect(document.getElementById('sbProto')!.tagName).toBe('SPAN');
  });

  it('TipSpan 的 hover 提示：sb-saved 悬停 → 「所有作品自动保存在本机」；statusTitle 随快照变', () => {
    vi.useFakeTimers();
    setup();
    const saved = document.getElementById('shelfSaved')!;
    act(() => {
      fireEvent.mouseEnter(saved);
      fireEvent.mouseMove(saved, { movementX: 5, movementY: 5 });
      vi.advanceTimersByTime(TOOLTIP_DELAY_MS + 64);
    });
    expect(document.querySelector('.ui-tooltip-popup')!.textContent).toBe('所有作品自动保存在本机');
    act(() => {
      fireEvent.mouseLeave(saved);
      vi.advanceTimersByTime(200);
    });
    const ver = document.getElementById('sbVersion')!;
    act(() => {
      setShelf({ statusTitle: '发现新版本 v0.3.0（点击查看）' });
    });
    act(() => {
      fireEvent.mouseEnter(ver);
      fireEvent.mouseMove(ver, { movementX: 5, movementY: 5 });
      vi.advanceTimersByTime(TOOLTIP_DELAY_MS + 64);
    });
    expect(document.querySelector('.ui-tooltip-popup')!.textContent).toBe('发现新版本 v0.3.0（点击查看）');
  });

  it('hover:none（手机）→ 退化成裸元素：不挂 tooltip、hover 不出 popup、无 data-base-ui-tooltip-trigger', () => {
    vi.useFakeTimers();
    stubHover(false);
    setup();
    const btn = document.getElementById('btnShelf')!;
    act(() => {
      fireEvent.mouseEnter(btn);
      fireEvent.mouseMove(btn, { movementX: 5, movementY: 5 });
      vi.advanceTimersByTime(TOOLTIP_DELAY_MS + 100);
    });
    expect(document.querySelector('.ui-tooltip-popup')).toBeNull();
    expect(btn.hasAttribute('data-base-ui-tooltip-trigger')).toBe(false);
    const span = document.getElementById('protoChip')!;
    expect(span.hasAttribute('data-base-ui-tooltip-trigger')).toBe(false);
    expect(span.hasAttribute('title')).toBe(false);
  });
});

/* ============================ store / mount ============================ */

describe('F9 · shelf-store + mountShelf', () => {
  it('同值补丁不通知；订阅能收到变化；resetShelf 回初值', () => {
    let n = 0;
    const off = subscribeShelf(() => {
      n += 1;
    });
    setShelf({ curName: '新名字' });
    expect(n).toBe(1);
    setShelf({ curName: '新名字' });
    expect(n).toBe(1);
    off();
    setShelf({ curName: '再来一次' });
    expect(n).toBe(1);
    resetShelf();
    expect(getShelf()).toEqual(SHELF_INITIAL);
  });

  it('mountShelf(null) no-op；mountShelf(容器) 渲染并 flushSync 可见（返回 root）', () => {
    expect(mountShelf(null, { host: createReactMenuHost(createLayerStack({ history: null })), actions: asActions(makeActions()) })).toBeNull();
    const host = createReactMenuHost(createLayerStack({ history: null }));
    const container = document.getElementById('reactShelf')!;
    let root: ReturnType<typeof mountShelf> = null;
    act(() => {
      root = mountShelf(container, { host, actions: asActions(makeActions()) });
    });
    expect(root).not.toBeNull();
    // 同步（flushSync）已渲染：挂载后立刻能查到
    expect(container.querySelectorAll('article.book').length).toBe(2);
    act(() => root!.unmount());
  });
});

/* ============================ 静态断言 ============================ */

describe('F9 · 静态接线（index.html / app.js / shell.css）', () => {
  const code = blankComments(APP_JS);

  it('index.html：旧节点全删，新 slot 与 #reactShelf 在', () => {
    for (const id of ['shelfEmpty', 'shelfGrid', 'shelfList', 'shelfCount', 'pickerMenu', 'pickerList', 'pickerMore', 'cardMenu', 'cardMenuPin', 'sbShelfStats', 'sbShelfTrashMeta', 'sbVersion', 'sbUpdate', 'verDot', 'verText', 'sbUpdateText', 'btnShelf', 'btnShelfTrash', 'bookPickName', 'protoChip', 'sbExport', 'sbProto']) {
      expect(INDEX_HTML, `#${id} 应已删`).not.toContain(`id="${id}"`);
    }
    for (const id of SLOT_IDS) {
      expect(INDEX_HTML, `#${id} 占位在`).toContain(`id="${id}"`);
      expect(INDEX_HTML, `#${id} 是 rd-slot`).toContain(`class="rd-slot" id="${id}"`);
    }
    expect(INDEX_HTML).toContain('id="reactShelf"');
    expect(INDEX_HTML).toContain('id="shelfSort"');
    expect(INDEX_HTML).toContain('id="btnNewBook"');
    // F11：#btnBookPick 搬进 ShelfIsland（TipButton portal 到 #slotBookPick），index.html 不再有静态按钮
    expect(INDEX_HTML).not.toContain('id="btnBookPick"');
    expect(INDEX_HTML).not.toContain('class="book-pick"');
    expect(INDEX_HTML).toContain('id="slotBookPick"');
  });

  it('app.js：旧 DOM 捕获 / 旧监听 / 旧手写渲染全删', () => {
    for (const s of [
      "$('#shelfGrid')", "$('#shelfList')", "$('#shelfEmpty')", "$('#shelfCount')", "$('#cardMenu')",
      "$('#pickerMenu')", "$('#pickerList')", "$('#pickerMore')", "$('#sbShelfStats')", "$('#sbUpdate')",
      "$('#sbVersion')", "$('#btnShelfTrash')", "$('#bookPickName')", "$('#sbExport')", "$('#btnShelf')",
    ]) {
      expect(code, `${s} 已删`).not.toContain(s);
    }
    expect(code).not.toContain('function renderPicker(');
    expect(code).not.toContain('function showPicker(');
    expect(code).not.toContain('function hidePicker(');
    expect(code).not.toContain('function shelfEl(');
    expect(code).not.toContain('sbExport.textContent');
    expect(code).not.toContain('sbExport.addEventListener');
    expect(code).not.toContain('window.addEventListener(\'resize\', closeCardMenu)');
    expect(code).not.toContain('pickerMenu.hidden');
    expect(code).not.toContain('cardMenu.hidden');
    // 点外关两行（document click）已删
    expect(code).not.toContain('!pickerMenu.contains(e.target)');
    expect(code).not.toContain('!cardMenu.contains(e.target)');
    // 旧手写定位 / 手写 pin 文案
    expect(code).not.toContain('cardMenu.style.left');
    expect(code).not.toContain("cardMenuPin.textContent");
    // 旧 renderShelf / renderPicker 内联文本写入
    expect(code).not.toContain("'共 ' + arr.length + ' 本';");
    expect(code).not.toContain('shelfGrid.appendChild');
  });

  it('app.js：F9 接线在（mountShelf / shelfHost 注册 / setShelf 推快照 / btnBookPick 开合）', () => {
    expect(code).toContain("mountShelf(document.getElementById('reactShelf')");
    expect(code).toContain('createReactMenuHost(layerStack)');
    expect(code).toContain("id: 'cardMenu'");
    expect(code).toContain("layer: 'cardMenu'");
    expect(code).toContain("id: 'picker'");
    expect(code).toContain("layer: 'picker'");
    expect(code).toContain('var shelfHost = createReactMenuHost(layerStack);');
    expect(code).toContain('var shelfCardMenu = shelfHost.register({');
    expect(code).toContain('var shelfPicker = shelfHost.register({');
    expect(code).toContain('function closeShelfMenus()');
    expect(code).toContain('setShelf({');
    expect(code).toContain('cardMenuBookId: id, cardMenuPinned: !!b.pinned');
    expect(code).toContain('shelfCardMenu.isOpen()');
    expect(code).toContain('shelfPicker.open()');
    // F11：#btnBookPick 点击开合改 actions 回注（pickerMark 记 pointerdown / pickerToggle 开合），老监听已删
    expect(code).toContain('pickerMark: function ()');
    expect(code).toContain('pickerToggle: function ()');
    expect(code).not.toContain("btnBookPick.addEventListener('pointerdown'");
    expect(code).not.toContain("btnBookPick.addEventListener('click'");
    expect(code).toContain('aria-expanded');
    // 升级/导出文案推快照
    expect(code).toContain('exportText: (getFormat()');
    expect(code).toContain('versionText: view.versionText');
    // app.js 不直接 import 书架组件的内部实现
    expect(code).toContain("import { mountShelf } from '../ui/features/shelf/ShelfIsland.tsx';");
    expect(code).toContain("import { setShelf } from '../ui/features/shelf/shelf-store.ts';");
    expect(code).not.toContain('coverStyle');
  });

  it('shell.css：空态按 .ui-empty 适配（无 .shelf-empty-art）；菜单皮带 .ui-menu-popup / positioner', () => {
    // 只断言 CSS 规则（注释里「旧 .shelf-empty-art 已删」会命中字符串，剥注释后再查）
    const css = SHELL_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toContain('.shelf-empty-art');
    expect(SHELL_CSS).toContain('.ui-empty.shelf-empty');
    expect(SHELL_CSS).toContain('.card-menu-positioner');
    expect(SHELL_CSS).toContain('.ui-menu-popup.card-menu');
    expect(SHELL_CSS).toContain('.ui-menu-item.card-menu-item');
    expect(SHELL_CSS).toContain('.picker-positioner');
    expect(SHELL_CSS).toContain('.ui-menu-popup.picker');
    expect(SHELL_CSS).toContain('.ui-menu-item.picker-item');
    expect(SHELL_CSS).toContain('.ui-menu-item.picker-more');
    expect(SHELL_CSS).toContain('.picker-empty');
    // 旧 fixed/absolute 定位规则已去掉
    expect(SHELL_CSS).not.toContain('.card-menu {\n    position: fixed');
    expect(SHELL_CSS).not.toContain('.picker {\n    position: absolute');
    expect(SHELL_CSS).not.toContain('.card-menu[hidden]');
    expect(SHELL_CSS).not.toContain('.picker[hidden]');
  });
});