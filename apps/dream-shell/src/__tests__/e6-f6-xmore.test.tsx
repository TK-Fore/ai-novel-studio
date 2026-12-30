// @vitest-environment jsdom
/**
 * F6 ▾ 更多续写选项（#6）行为测试（jsdom，Base UI 1.10.0 真件）。
 *
 * 覆盖：
 *  - HostedMenu 受控绑定：打开 → layerStack 出现 xmore 守卫层（prio 110，不碰历史）；
 *  - Esc 单一权威：菜单与更低层（ghost）同开，一次 Esc 只关菜单（栈剩 ghost），菜单 DOM 消失；
 *  - 点外（pointerDown）关菜单；item 点击触发 actions.pick 且关菜单；
 *  - 渲染属性：role=menu / aria-label / menuitem ×3 + separator / data-xmore / 文案 / aria-expanded 同步；
 *  - modal=false：不渲染 backdrop、不改 body 滚动；
 *  - 键盘 ↑↓（原语 listNavigation）在菜单内移动焦点；初始焦点在菜单内；
 *  - 切换：再次点击 ghostPillMore（pointerdown 关 + click 不重开）—— 由 app.js 的 xmorePillDown 负责，
 *    这里只锁原语层：pointerdown 在 ghostPillMore 上 → 关闭（outside-press）；
 *  - mountXMore(null) no-op。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactMenuHost, type HostChangeReason } from '../ui/kit/react';
import { XMoreIsland, mountXMore, type XMoreActions, type XMoreAction } from '../ui/features/xmore/XMoreIsland';

installDomStubs();

type MockActions = { [K in keyof XMoreActions]: ReturnType<typeof vi.fn> };
function makeActions(): MockActions {
  return { pick: vi.fn() } as MockActions;
}
const asActions = (m: MockActions): XMoreActions => m as unknown as XMoreActions;

function setup(opts: { withGhost?: boolean } = {}) {
  const stack = createLayerStack({ history: null });
  if (opts.withGhost) stack.pushGuard('ghost', () => {});
  const host = createReactMenuHost(stack);
  const changes: Array<[boolean, HostChangeReason]> = [];
  const handle = host.register({
    id: 'xmore',
    layer: 'xmore',
    onOpenChange: (open, reason) => {
      changes.push([open, reason]);
      const pill = document.getElementById('ghostPillMore');
      if (pill) pill.setAttribute('aria-expanded', open ? 'true' : 'false');
    },
  });
  const actions = makeActions();
  const utils = renderWithServices(<XMoreIsland host={host} actions={asActions(actions)} />);
  return { stack, host, handle, changes, actions, ...utils };
}

function pill(): HTMLButtonElement {
  let el = document.getElementById('ghostPillMore') as HTMLButtonElement | null;
  if (!el) {
    el = document.createElement('button');
    el.type = 'button';
    el.id = 'ghostPillMore';
    el.setAttribute('aria-expanded', 'false');
    document.body.appendChild(el);
  }
  return el;
}

/** 点外目标：必须点「打开前就在 DOM 里」的元素；原语 modal 的 inert 标记会忽略弹层关闭后才注入的节点。 */
function outsideEl() {
  let el = document.getElementById('outsideProbe');
  if (!el) {
    el = document.createElement('div');
    el.id = 'outsideProbe';
    document.body.appendChild(el);
  }
  return el;
}

/** 与 app.js 等价的 document keydown（Esc → layerStack.closeTop()）。 */
function wireAppEsc(stack: ReturnType<typeof createLayerStack>) {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') stack.closeTop();
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

beforeEach(() => {
  pill();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('F6 · 开关与守卫层', () => {
  it('isOpen/打开 → pushGuard(不占历史)；关 → 摘栈；handles 通知 api/layer', async () => {
    const { stack, handle, changes } = setup();
    expect(handle.layer).toBe('xmore');
    act(() => handle.open());
    expect(stack.isOpen('xmore')).toBe(true);
    expect(stack.size()).toBe(1);
    expect(handle.isOpen()).toBe(true);
    await screen.findByRole('menu');
    expect(pill().getAttribute('aria-expanded')).toBe('true');
    act(() => handle.close());
    expect(stack.isOpen('xmore')).toBe(false);
    expect(pill().getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(changes).toEqual([
      [true, 'api'],
      [false, 'api'],
    ]);
  });

  it('Esc 单一权威：menu(110) 与 ghost(30) 同开，一次 Esc 只关 menu', async () => {
    const { stack, handle, changes } = setup({ withGhost: true });
    const off = wireAppEsc(stack);
    act(() => handle.open());
    await screen.findByRole('menu');
    expect(stack.names()).toEqual(['xmore', 'ghost']);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(stack.names()).toEqual(['ghost']);
    expect(changes[changes.length - 1]).toEqual([false, 'layer']);

    // 第二次 Esc 才轮到 ghost
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(stack.size()).toBe(0);
    off();
  });

  it('点外（pointerDown 在别的元素）关菜单', async () => {
    const { stack, handle } = setup();
    const out = outsideEl(); // 打开前就在 DOM 里（inert 标记之外）
    act(() => handle.open());
    await screen.findByRole('menu');
    fireEvent.pointerDown(out, { button: 0, pointerType: 'mouse' });
    await waitFor(() => expect(handle.isOpen()).toBe(false));
    expect(stack.isOpen('xmore')).toBe(false);
  });

  it('pointerDown 落在 #ghostPillMore 上会被原语视为点外（app.js 用 xmorePillDown 收拾 toggle）', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByRole('menu');
    fireEvent.pointerDown(pill(), { button: 0, pointerType: 'mouse' });
    await waitFor(() => expect(handle.isOpen()).toBe(false));
  });
});

describe('F6 · 渲染与交互', () => {
  it('role/aria/文案/分隔线/data-xmore 保留；modal=false 无 backdrop', async () => {
    const { handle } = setup();
    act(() => handle.open());
    const menu = await screen.findByRole('menu');
    expect(menu.getAttribute('aria-label')).toBe('更多续写选项');
    expect(menu.classList.contains('x-more')).toBe(true);
    const items = screen.getAllByRole('menuitem');
    expect(items.map((el) => el.getAttribute('data-xmore'))).toEqual(['cont2', 'cont3', 'toNext', 'style']);
    expect(items.map((el) => el.textContent)).toEqual(['连写 2 段', '连写 3 段', '写到下一节点', '换个写法…']);
    expect(screen.getAllByRole('separator').length).toBe(1);
    expect(document.querySelector('.ui-backdrop, .internal-backdrop')).toBeNull();
  });

  it('点条目 → actions.pick(act) 且菜单关闭', async () => {
    const { handle, actions, stack } = setup();
    act(() => handle.open());
    await screen.findByRole('menu');
    fireEvent.click(screen.getByText('连写 3 段'));
    expect(actions.pick).toHaveBeenCalledWith('cont3');
    await waitFor(() => expect(handle.isOpen()).toBe(false));
    expect(stack.isOpen('xmore')).toBe(false);

    act(() => handle.open());
    await screen.findByRole('menu');
    fireEvent.click(screen.getByText('换个写法…'));
    expect(actions.pick).toHaveBeenCalledWith('style');
    await waitFor(() => expect(handle.isOpen()).toBe(false));
  });

  it('打开后焦点在菜单内；↑↓ 可移动焦点', async () => {
    const { handle } = setup();
    act(() => handle.open());
    const menu = await screen.findByRole('menu');
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    const items = screen.getAllByRole('menuitem');
    await waitFor(() => expect(document.activeElement).toBe(items[0]));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(items[1]));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    await waitFor(() => expect(document.activeElement).toBe(items[0]));
  });

  it('Esc 后不回焦 ghostPillMore（finalFocus=false；回焦由 app.js 的 layer 回调负责）', async () => {
    const { stack, handle } = setup();
    const off = wireAppEsc(stack);
    act(() => handle.open());
    await screen.findByRole('menu');
    await waitFor(() => expect(document.querySelector('[role="menu"]')!.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(handle.isOpen()).toBe(false));
    expect(document.activeElement).not.toBe(pill());
    off();
  });
});

describe('F6 · mountXMore', () => {
  it('mountXMore(null) no-op', () => {
    expect(mountXMore(null, { host: createReactMenuHost(createLayerStack({ history: null })), actions: asActions(makeActions()) })).toBeNull();
  });

  it('XMoreAction 四值（T5 加 toNext 写到下一节点）', () => {
    const acts: XMoreAction[] = ['cont2', 'cont3', 'toNext', 'style'];
    expect(acts.length).toBe(4);
  });
});
