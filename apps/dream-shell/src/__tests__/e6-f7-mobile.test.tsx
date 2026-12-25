// @vitest-environment jsdom
/**
 * F7 手机壳层行为测试（jsdom，Base UI 1.10.0 真件）：
 *  - #3 底部操作 sheet：SheetIsland（kit/Sheet + HostedDialog layer:'sheet'）
 *  - #7 手机 dock：MobileDock（自建 React 件，dock-store 快照驱动）
 *
 * 覆盖：
 *  - sheet：open → 推 sheet 层（hist 行为经 handle）/ 渲染 .ui-sheet-popup + 抓杆 / 标题 + 条目 + 取消；
 *    点条目 → actions.pick(index)；取消 / backdrop → 关；Esc 单一权威（sheet 100 + trash 90 同开只关 sheet）；
 *    无标题时 aria-label="操作"；mountSheet(null) no-op；app.js 接线静态断言（旧 #actionSheet 节点/监听全删）。
 *  - dock：快照 → hidden/data-state/文案/is-pending；三键 data-dgb；不抢焦点；dockIdleText 真值表；
 *    mountMobileDock(null) no-op；app.js 接管容器 bindTap + 推快照。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactDialogHost, type HostChangeReason } from '../ui/kit/react';
import { SheetIsland, mountSheet, type SheetActions } from '../ui/features/sheet/SheetIsland';
import { getSheet, setSheet, subscribeSheet, useSheet } from '../ui/features/sheet/sheet-store';
import { MobileDock, mountMobileDock } from '../ui/features/mobile/MobileDock';
import { dockIdleText, getDock, setDock, subscribeDock, useDock, type DockSnapshot } from '../ui/features/mobile/dock-store';
import { blankComments } from './e2-source';

const APP_JS = readFileSync('apps/dream-shell/src/shell/app.js', 'utf8');
const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');

installDomStubs();

function wireAppEsc(stack: ReturnType<typeof createLayerStack>): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      stack.closeTop();
      return;
    }
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

/* ============================ #3 底部操作 sheet ============================ */

describe('F7 · 底部 sheet（SheetIsland）', () => {
  let pick: ReturnType<typeof vi.fn<(index: number) => void>>;
  let stack: ReturnType<typeof createLayerStack>;
  let host: ReturnType<typeof createReactDialogHost>;
  let handle: ReturnType<typeof host.register>;
  let changes: Array<[boolean, HostChangeReason]>;

  function openWith(title: string, items: Array<{ label: string; sub?: string; danger?: boolean }>): void {
    setSheet({ title, items });
    act(() => handle.open());
  }

  beforeEach(() => {
    pick = vi.fn<(index: number) => void>();
    stack = createLayerStack({ history: null });
    host = createReactDialogHost(stack);
    changes = [];
    handle = host.register({
      id: 'sheet',
      layer: 'sheet',
      onOpenChange: (open, reason) => changes.push([open, reason]),
    });
    const actions: SheetActions = { pick: (i) => pick(i) };
    renderWithServices(<SheetIsland host={host} actions={actions} />);
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('open → 推 sheet 层 + 渲染 kit/Sheet（.ui-sheet-popup + 抓杆 + 标题 + 条目）；close → 消失摘栈', async () => {
    expect(screen.queryByText('更多')).toBeNull();
    openWith('更多', [
      { label: '导出', sub: 'TXT / Markdown · 排版设置' },
      { label: '删除这一章', sub: '移入回收站', danger: true },
    ]);
    expect(handle.isOpen()).toBe(true);
    expect(stack.isOpen('sheet')).toBe(true);
    expect(stack.size()).toBe(1);
    await screen.findByText('更多');
    const popup = document.querySelector('.ui-sheet-popup') as HTMLElement;
    expect(popup).not.toBeNull();
    expect(popup.classList.contains('sheet-panel')).toBe(true);
    expect(popup.querySelector('.ui-sheet-grabber')).not.toBeNull();
    expect(popup.querySelector('.ui-sheet-grabber')!.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true');
    // 条目：文案 + sub + danger
    const items = document.querySelectorAll('.sheet-item');
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain('导出');
    expect(items[0]!.querySelector('.sheet-sub')!.textContent).toBe('TXT / Markdown · 排版设置');
    expect(items[1]!.classList.contains('is-danger')).toBe(true);
    // 取消按钮（Dialog.Close）
    expect(document.querySelector('.sheet-cancel')!.textContent).toBe('取消');

    act(() => handle.close());
    await waitFor(() => expect(screen.queryByText('更多')).toBeNull());
    expect(stack.size()).toBe(0);
    expect(changes).toEqual([
      [true, 'api'],
      [false, 'api'],
    ]);
  });

  it('点条目 → actions.pick(index)（index 对应快照顺序；岛不自己关，关与 70ms 回调归 app.js）', async () => {
    openWith('更多', [{ label: '第一项' }, { label: '第二项' }]);
    await screen.findByText('更多');
    fireEvent.click(screen.getByText('第二项'));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith(1);
  });

  it('取消按钮 = Sheet.Close → 关 sheet 并摘栈（不连带其他层）', async () => {
    const other = vi.fn();
    act(() => stack.pushHistory('side', other));
    openWith('更多', [{ label: '导出' }]);
    await screen.findByText('更多');
    fireEvent.click(document.querySelector('.sheet-cancel') as HTMLElement);
    await waitFor(() => expect(screen.queryByText('更多')).toBeNull());
    expect(handle.isOpen()).toBe(false);
    expect(stack.isOpen('sheet')).toBe(false);
    expect(stack.isOpen('side')).toBe(true);
    expect(other).not.toHaveBeenCalled();
  });

  it('backdrop 点击经原语关闭（不自己挂 onClick）', async () => {
    openWith('更多', [{ label: '导出' }]);
    await screen.findByText('更多');
    const bd = document.querySelector('.sheet-backdrop') as HTMLElement;
    expect(bd).not.toBeNull();
    fireEvent.pointerDown(bd, { button: 0, pointerType: 'mouse' });
    fireEvent.mouseDown(bd, { button: 0 });
    fireEvent.pointerUp(bd, { button: 0, pointerType: 'mouse' });
    fireEvent.mouseUp(bd, { button: 0 });
    fireEvent.click(bd, { button: 0 });
    await waitFor(() => expect(screen.queryByText('更多')).toBeNull());
    expect(handle.isOpen()).toBe(false);
    expect(stack.size()).toBe(0);
  });

  it('Esc 单一权威：sheet(100) 与 trash(90) 同开，一次 Esc 只关 sheet（escClosable=false 不吞事件）', async () => {
    const off = wireAppEsc(stack);
    const trashClosed = vi.fn();
    act(() => stack.pushHistory('trash', trashClosed));
    openWith('更多', [{ label: '导出' }]);
    await screen.findByText('更多');
    expect(stack.names()).toEqual(['sheet', 'trash']);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('更多')).toBeNull());
    expect(handle.isOpen()).toBe(false);
    expect(stack.names()).toEqual(['trash']);
    expect(changes[changes.length - 1]).toEqual([false, 'layer']);
    expect(trashClosed).not.toHaveBeenCalled();
    off();
  });

  it('无标题：不渲染 Sheet.Title，Popup 退化为 aria-label="操作"；有标题：标题作为 dialog 名', async () => {
    openWith('', [{ label: '重命名' }]);
    await screen.findByText('重命名');
    expect(document.querySelector('.sheet-title')).toBeNull();
    expect(screen.getByRole('dialog', { name: '操作' })).not.toBeNull();

    act(() => handle.close());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    openWith('把「第一章」移入回收站？', [{ label: '移入回收站', danger: true }]);
    await screen.findByText('把「第一章」移入回收站？');
    expect(document.querySelector('.sheet-title')!.textContent).toBe('把「第一章」移入回收站？');
    expect(screen.getByRole('dialog', { name: '把「第一章」移入回收站？' })).not.toBeNull();
  });

  it('sheet-store：getSheet / subscribeSheet / useSheet 快照替换；setSheet 复制 items', () => {
    const arr = [{ label: 'A', onPick: () => {} }];
    setSheet({ title: 'T', items: arr });
    const got = getSheet();
    expect(got.title).toBe('T');
    expect(got.items).toHaveLength(1);
    arr.push({ label: 'B', onPick: () => {} });
    expect(getSheet().items).toHaveLength(1);

    const seen: string[] = [];
    const off = subscribeSheet(() => seen.push(getSheet().title));
    setSheet({ title: 'T2', items: [] });
    expect(seen).toEqual(['T2']);
    off();
    setSheet({ title: 'T3', items: [] });
    expect(seen).toEqual(['T2']);
  });

  it('mountSheet(null) no-op', () => {
    expect(mountSheet(null, { host, actions: { pick: () => {} } })).toBeNull();
  });
});

/* ============================ #7 手机 dock ============================ */

describe('F7 · 手机 dock（MobileDock）', () => {
  const base: DockSnapshot = { hidden: true, state: 'idle', slow: false };

  beforeEach(() => {
    setDock(base);
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    setDock(base);
  });

  function dockEl(): HTMLElement {
    return document.getElementById('mDock') as HTMLElement;
  }

  it('默认隐藏；推 {hidden:false,state:idle} → 可见 + data-state=idle + 主按钮文案旧观感', () => {
    renderWithServices(<MobileDock />);
    expect(dockEl().hidden).toBe(true);
    expect(dockEl().getAttribute('role')).toBe('group');
    expect(dockEl().getAttribute('aria-label')).toBe('续写');
    expect(dockEl().getAttribute('data-state')).toBe('idle');

    act(() => setDock({ hidden: false, state: 'idle', slow: false }));
    expect(dockEl().hidden).toBe(false);
    expect(dockEl().getAttribute('data-state')).toBe('idle');
    const ghost = document.getElementById('dockGhost')!;
    expect(ghost.textContent).toBe('✦ 续写这一段');
    expect(ghost.classList.contains('is-pending')).toBe(false);
  });

  it('3 态：pending（常规 / 慢写 8s 文案不同 + is-pending）→ ready（三键 data-dgb + 键盘键）', () => {
    renderWithServices(<MobileDock />);
    const ghost = document.getElementById('dockGhost')!;

    act(() => setDock({ hidden: false, state: 'pending', slow: false }));
    expect(dockEl().getAttribute('data-state')).toBe('pending');
    expect(ghost.textContent).toBe('✦ 正在写…（点一下取消）');
    expect(ghost.classList.contains('is-pending')).toBe(true);

    act(() => setDock({ hidden: false, state: 'pending', slow: true }));
    expect(ghost.textContent).toBe('✦ 还在写…（点一下取消）');

    act(() => setDock({ hidden: false, state: 'ready', slow: false }));
    expect(dockEl().getAttribute('data-state')).toBe('ready');
    expect(ghost.classList.contains('is-pending')).toBe(false);
    expect(ghost.textContent).toBe('✦ 续写这一段');
    const acts = Array.from(document.querySelectorAll('#dockReady [data-dgb]')).map((b) => b.getAttribute('data-dgb'));
    expect(acts).toEqual(['accept', 'cycle', 'dismiss']);
    expect(document.querySelector('#dockReady [data-dgb="accept"]')!.textContent).toBe('✓ 采纳');
    expect(document.getElementById('dockKb')!.getAttribute('aria-label')).toBe('收起键盘');
    expect(document.getElementById('dockKb')!.textContent).toBe('⌨');
  });

  it('不抢焦点：挂载与状态切换（idle→pending→ready）都不改 document.activeElement', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);

    renderWithServices(<MobileDock />);
    expect(document.activeElement).toBe(input);

    act(() => setDock({ hidden: false, state: 'idle', slow: false }));
    act(() => setDock({ hidden: false, state: 'pending', slow: true }));
    act(() => setDock({ hidden: false, state: 'ready', slow: false }));
    expect(document.activeElement).toBe(input);
  });

  it('同值 setDock 不通知（原语字段，引用相等短路）', () => {
    const seen: number[] = [];
    const off = subscribeDock(() => seen.push(1));
    setDock({ hidden: true, state: 'idle', slow: false });
    expect(seen).toHaveLength(0);
    setDock({ hidden: false, state: 'idle', slow: false });
    expect(seen).toHaveLength(1);
    off();
  });

  it('dockIdleText 真值表（旧 updateMobileBar 逐字）', () => {
    expect(dockIdleText('idle', false)).toBe('✦ 续写这一段');
    expect(dockIdleText('ready', true)).toBe('✦ 续写这一段');
    expect(dockIdleText('pending', false)).toBe('✦ 正在写…（点一下取消）');
    expect(dockIdleText('pending', true)).toBe('✦ 还在写…（点一下取消）');
  });

  it('getDock 初始为 hidden；mountMobileDock(null) no-op', () => {
    expect(getDock()).toEqual({ hidden: true, state: 'idle', slow: false });
    expect(subscribeDock(() => {})).toBeTypeOf('function');
    expect(mountMobileDock(null)).toBeNull();
    expect(typeof useDock).toBe('function');
    expect(typeof useSheet).toBe('function');
  });
});

/* ============================ app.js / index.html 接线（静态断言） ============================ */

describe('F7 · app.js 接线（静态断言）', () => {
  const code = blankComments(APP_JS);

  it('旧 #actionSheet / #mDock 静态节点与 DOM 引用全删（index.html 换 #reactSheet / #reactDock）', () => {
    expect(code).not.toContain("$('#actionSheet')");
    expect(code).not.toContain("$('#actionTitle')");
    expect(code).not.toContain("$('#actionList')");
    expect(code).not.toContain("$('#actionScrim')");
    expect(code).not.toContain("$('#actionCancel')");
    expect(code).not.toContain("$('#mDock')");
    expect(code).not.toContain("$('#dockGhost')");
    expect(code).not.toContain("$('#dockKb')");
    expect(code).not.toContain("$('#dockReady')");
    expect(INDEX_HTML).not.toContain('id="actionSheet"');
    expect(INDEX_HTML).not.toContain('class="action-sheet"');
    expect(INDEX_HTML).not.toContain('id="mDock"');
    expect(INDEX_HTML).toContain('id="reactSheet"');
    expect(INDEX_HTML).toContain('id="reactDock"');
  });

  it('sheet 走 DialogHost（id/layer: sheet）；showSheet 推快照 → sheetDlg.open；pickSheetItem 关后 70ms 回调', () => {
    expect(code).toContain("id: 'sheet'");
    expect(code).toContain("layer: 'sheet'");
    expect(code).toContain('mountSheet(document.getElementById(\'reactSheet\')');
    expect(code).toContain('setSheet({ title: opts.title || \'\', items: opts.items || [] });');
    expect(code).toContain('sheetDlg.open();');
    expect(code).toContain('sheetDlg.closeFromLayer();');
    expect(code).not.toContain("pushLayer('sheet'");
    expect(code).not.toContain("closeLayer('sheet')");
    // 点条目：先 hideSheet 再 70ms 后执行该项 onPick（旧节拍）
    const i = code.indexOf('function pickSheetItem');
    const body = code.slice(i, i + 400);
    expect(body).toContain('hideSheet();');
    expect(body).toContain('setTimeout(function () { it.onPick(); }, 70);');
    // 旧 action-item / action-sub 拼 DOM 已删
    expect(code).not.toContain("className = 'action-item'");
    expect(code).not.toContain("className = 'action-sub'");
  });

  it('dock 走 MobileDock：bindTap 挂容器按 closest 路由；updateMobileBar 只推 setDock 快照；--dockh 仍在 app.js', () => {
    expect(code).toContain('mountMobileDock(document.getElementById(\'reactDock\')');
    expect(code).toContain('bindTap(dockHost, function (e) {');
    expect(code).toContain("t.closest('#dockGhost')");
    expect(code).toContain("t.closest('#dockKb')");
    expect(code).toContain("t.closest('[data-dgb]')");
    expect(code).toContain('setDock({ hidden: false, state: state, slow: !!(ghost && ghost.slow) });');
    expect(code).toContain("setProperty('--dockh', showDock ? '48px' : '0px')");
    // 旧直接改 #mDock DOM 的写法已删
    expect(code).not.toContain('mDock.hidden');
    expect(code).not.toContain('mDock.dataset.state');
    expect(code).not.toContain('dockGhost.textContent');
    expect(code).not.toContain('dockGhost.classList');
    expect(code).not.toContain("$$('#dockReady [data-dgb]')");
  });
});