// @vitest-environment jsdom
/**
 * E6 阶段 1 · Host 桥接 + 自建展示件行为测试。
 * Host：open/close ↔ layerStack（pushHistory vs pushGuard）、closeFromLayer 的
 *       'layer' reason、无层名不进栈 —— 语义照手写 createDialogHost 打表。
 * 展示件：Sheet 抓杆 / SwitchRow 只开关本体可点 / EmptyState 无插画位 /
 *         Meter aria 数值 / Button 双跑类名。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactDialogHost, HostedDialog } from '../ui/kit/react/DialogHost';
import { createReactMenuHost } from '../ui/kit/react/MenuHost';
import { Dialog } from '../ui/kit/react/Dialog';
import { Sheet } from '../ui/kit/react/Sheet';
import { SwitchRow } from '../ui/kit/react/SwitchRow';
import { EmptyState } from '../ui/kit/react/EmptyState';
import { Meter } from '../ui/kit/react/Meter';
import { Button } from '../ui/kit/react/Button';
import { IconButton } from '../ui/kit/react/IconButton';

installDomStubs();

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('DialogHost ↔ layerStack', () => {
  it('open → pushHistory（占一条历史）；close → 摘栈；reason=api', () => {
    const pushState = vi.fn();
    const stack = createLayerStack({ history: { pushState, back: vi.fn() } });
    const host = createReactDialogHost(stack);
    const events: Array<[boolean, string]> = [];
    const handle = host.register({ id: 'exportModal', layer: 'export', onOpenChange: (o, r) => events.push([o, r]) });

    act(() => handle.open());
    expect(stack.isOpen('export')).toBe(true);
    expect(pushState).toHaveBeenCalledTimes(1);
    expect(handle.isOpen()).toBe(true);
    expect(host.openDialogs()).toEqual(['exportModal']);

    act(() => handle.close());
    expect(stack.isOpen('export')).toBe(false);
    expect(handle.isOpen()).toBe(false);
    expect(events).toEqual([
      [true, 'api'],
      [false, 'api'],
    ]);
  });

  it('Esc 经 stack.closeTop → closeFromLayer，reason=layer，栈不残留', () => {
    const stack = createLayerStack({ history: null });
    const host = createReactDialogHost(stack);
    const events: Array<[boolean, string]> = [];
    const handle = host.register({ id: 'settingsModal', layer: 'settings', onOpenChange: (o, r) => events.push([o, r]) });

    act(() => handle.open());
    act(() => stack.closeTop());
    expect(handle.isOpen()).toBe(false);
    expect(stack.size()).toBe(0);
    expect(events[events.length - 1]).toEqual([false, 'layer']);
  });

  it('无层名（confirm/input 类）不进 layerStack；重复 open/close 幂等', () => {
    const stack = createLayerStack({ history: null });
    const host = createReactDialogHost(stack);
    const handle = host.register({ id: 'confirmDlg' });
    act(() => handle.open());
    expect(stack.size()).toBe(0);
    expect(handle.open()).toBe(false); // 已开
    act(() => handle.close());
    expect(handle.close()).toBe(false); // 已关
  });

  it('HostedDialog 受控绑定：host.open → 弹层可见；Base UI 侧 Esc 关闭交回 host', async () => {
    const stack = createLayerStack({ history: null });
    const host = createReactDialogHost(stack);
    host.register({ id: 'exportModal', layer: 'export' });
    renderWithServices(
      <HostedDialog host={host} id="exportModal">
        <Dialog.Portal>
          <Dialog.Popup>
            <Dialog.Title>导出面板</Dialog.Title>
          </Dialog.Popup>
        </Dialog.Portal>
      </HostedDialog>,
    );
    expect(screen.queryByText('导出面板')).toBeNull();

    act(() => host.get('exportModal')!.open());
    await screen.findByText('导出面板');
    expect(stack.isOpen('export')).toBe(true);

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('导出面板')).toBeNull());
    expect(stack.isOpen('export')).toBe(false);
  });
});

describe('MenuHost ↔ layerStack（守卫层）', () => {
  it('open → pushGuard：参与 Esc 排序但**不占历史**；close 摘栈', () => {
    const pushState = vi.fn();
    const stack = createLayerStack({ history: { pushState, back: vi.fn() } });
    const host = createReactMenuHost(stack);
    const handle = host.register({ id: 'xMore', layer: 'xmore' });

    act(() => handle.open());
    expect(stack.isOpen('xmore')).toBe(true);
    expect(pushState).not.toHaveBeenCalled(); // 守卫层不 pushState

    act(() => stack.closeTop());
    expect(handle.isOpen()).toBe(false);
    expect(stack.size()).toBe(0);
  });
});

describe('自建展示件', () => {
  it('Sheet = Dialog 预设：抓杆在、62dvh/overscroll 由 kit.css 给', () => {
    renderWithServices(
      <Sheet.Root open>
        <Sheet.Portal>
          <Sheet.Popup>
            <p>操作列表</p>
          </Sheet.Popup>
        </Sheet.Portal>
      </Sheet.Root>,
    );
    const popup = screen.getByText('操作列表').closest('.ui-sheet-popup');
    expect(popup).not.toBeNull();
    expect(popup!.querySelector('.ui-sheet-grabber')).not.toBeNull();
    expect(popup!.querySelector('.ui-sheet-grabber')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('SwitchRow：整行不可点 —— 点标题不改状态；点开关本体才改（aria-labelledby 指 .t）', () => {
    const onCheckedChange = vi.fn();
    renderWithServices(<SwitchRow title="首行缩进 2 字符" desc="每段开头补两个全角空格" onCheckedChange={onCheckedChange} />);
    const title = screen.getByText('首行缩进 2 字符');
    const sw = screen.getByRole('switch');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.getAttribute('aria-labelledby')).toBe(title.id);

    fireEvent.click(title);
    fireEvent.click(screen.getByText('每段开头补两个全角空格'));
    expect(onCheckedChange).not.toHaveBeenCalled();
    expect(sw.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(sw);
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(sw.getAttribute('aria-checked')).toBe('true');
  });

  it('EmptyState：主文 + 说明 + 动作；无插画位（.shelf-empty-art 不存在）', () => {
    renderWithServices(
      <EmptyState title="书架还空着" desc="写下第一本作品的第一章。">
        <Button>新建第一本作品</Button>
      </EmptyState>,
    );
    expect(screen.getByText('书架还空着')).toBeTruthy();
    expect(screen.getByText('写下第一本作品的第一章。')).toBeTruthy();
    expect(screen.getByText('新建第一本作品')).toBeTruthy();
    expect(document.querySelector('.shelf-empty-art')).toBeNull();
  });

  it('Meter：role=progressbar + aria-valuenow/max；越界夹回', () => {
    renderWithServices(<Meter value={3} max={8} label="已攒文风卡" />);
    const meter = screen.getByRole('progressbar');
    expect(meter.getAttribute('aria-valuenow')).toBe('3');
    expect(meter.getAttribute('aria-valuemax')).toBe('8');
    expect(meter.getAttribute('aria-label')).toBe('已攒文风卡');
    cleanup();
    renderWithServices(<Meter value={99} max={8} label="已攒文风卡" />);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('8');
  });

  it('Button 双跑类名：ghost+danger → btn-ghost is-danger；IconButton 无障碍名必填', () => {
    renderWithServices(
      <div>
        <Button variant="ghost" danger>
          清空回收站
        </Button>
        <IconButton ariaLabel="关闭导出">×</IconButton>
      </div>,
    );
    expect(screen.getByText('清空回收站').className).toContain('btn-ghost');
    expect(screen.getByText('清空回收站').className).toContain('is-danger');
    const icon = screen.getByLabelText('关闭导出');
    expect(icon.className).toContain('icon-btn');
    expect(icon.getAttribute('type')).toBe('button');
  });
});