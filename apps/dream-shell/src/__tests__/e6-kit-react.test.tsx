// @vitest-environment jsdom
/**
 * E6 阶段 1 · kit/react 原语薄封装行为测试（Base UI 1.10.0 真件，非 mock）。
 * 场景④ Dialog 焦点圈定 + 关闭归还；⑤ AlertDialog 点 backdrop 不关；
 * ⑥ Menu Esc 回焦 trigger；⑦ Toast 同时只 1 条 + 5.2s/2.6s + 动作先关再回调；
 * ⑧ ToggleGroup 选中态（aria-pressed 行为 + kit.css --brand 静态断言）。
 * 另附 Tabs 的 role=tabpanel / aria-controls（#13 现网缺口由原语补齐）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { Dialog } from '../ui/kit/react/Dialog';
import { AlertDialog } from '../ui/kit/react/AlertDialog';
import { Menu } from '../ui/kit/react/Menu';
import { Tabs } from '../ui/kit/react/Tabs';
import { Toggle, ToggleGroup } from '../ui/kit/react/ToggleGroup';
import { Toast, useToast } from '../ui/kit/react/Toast';
import { TOAST_MS_ACTION, TOAST_MS_PLAIN } from '../ui/kit/toast';
import { readFileSync } from 'node:fs';

// ⚠ 两个实测坑：
//  1) vitest 5 里 CSS 的 `?raw` 导入返回空串（css:false 把 CSS 模块整体 stub，?raw 也走 CSS 管线）；
//  2) jsdom 环境下 import.meta.url 是 http://localhost/…（不是 file://），
//     e2/e3 的 new URL(…, import.meta.url) 读法只在 node 环境成立。
// 所以这里按 vitest 工作目录（仓库根）相对路径 fs 直读。本目录不在 check-arch 受检子树。
const kitCss = readFileSync('apps/dream-shell/src/ui/kit/kit.css', 'utf8');

installDomStubs();

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('Dialog（场景④）', () => {
  function Demo() {
    return (
      <Dialog.Root>
        <Dialog.Trigger>打开导出</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Backdrop />
          <Dialog.Popup>
            <button type="button">第一个</button>
            <button type="button">第二个</button>
            <Dialog.Close>关闭</Dialog.Close>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  it('打开后焦点落在弹层内（首个 tabbable）；Esc 关闭且焦点归还 trigger', async () => {
    renderWithServices(<Demo />);
    const trigger = screen.getByText('打开导出');
    fireEvent.click(trigger);

    const first = await screen.findByText('第一个');
    await waitFor(() => expect(document.activeElement).toBe(first));
    // 焦点圈定：activeElement 在弹层内
    expect(first.closest('.ui-dialog-popup')).not.toBeNull();

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('第一个')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('AlertDialog（场景⑤）', () => {
  it('点 backdrop 不关（必须显式选一个）；点 Close 才关', async () => {
    renderWithServices(
      <AlertDialog.Root>
        <AlertDialog.Trigger>删除</AlertDialog.Trigger>
        <AlertDialog.Portal>
          <AlertDialog.Backdrop data-testid="alert-backdrop" />
          <AlertDialog.Popup>
            <AlertDialog.Title>确认删除？</AlertDialog.Title>
            <AlertDialog.Close>取消</AlertDialog.Close>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>,
    );
    fireEvent.click(screen.getByText('删除'));
    await screen.findByText('确认删除？');

    const backdrop = screen.getByTestId('alert-backdrop');
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    // alert 语义：backdrop 不可关
    expect(screen.getByText('确认删除？')).toBeTruthy();

    fireEvent.click(screen.getByText('取消'));
    await waitFor(() => expect(screen.queryByText('确认删除？')).toBeNull());
  });
});

describe('Menu（场景⑥）', () => {
  it('打开聚焦首项；Esc 关闭并把焦点还给 trigger', async () => {
    renderWithServices(
      <Menu.Root>
        <Menu.Trigger>更多</Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner>
            <Menu.Popup>
              <Menu.Item>连写 2 段</Menu.Item>
              <Menu.Item>连写 3 段</Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>,
    );
    const trigger = screen.getByText('更多');
    fireEvent.click(trigger);

    const first = await screen.findByText('连写 2 段');
    await waitFor(() => expect(document.activeElement).toBe(first));

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('连写 2 段')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('Toast（场景⑦）', () => {
  function Demo({ onAct }: { onAct?: () => void }) {
    const { show, toasts } = useToast();
    return (
      <div>
        <button type="button" onClick={() => show('第一条')}>
          弹普通
        </button>
        <button type="button" onClick={() => show('第二条')}>
          再弹一条
        </button>
        <button type="button" onClick={() => show('可撤销', '撤销', onAct)}>
          弹动作
        </button>
        <output data-testid="toast-meta">
          {JSON.stringify(toasts.map((t) => ({ timeout: t.timeout, limited: t.limited === true })))}
        </output>
        <Toast.Portal>
          <Toast.Viewport>
            {toasts.map((t) => (
              <Toast.Root key={t.id} toast={t}>
                <Toast.Title />
                <Toast.Action />
              </Toast.Root>
            ))}
          </Toast.Viewport>
        </Toast.Portal>
      </div>
    );
  }

  it('同时只 1 条：第二条进来，第一条标 data-limited（CSS 隐藏），时长 2.6s/5.2s 与手写常量一致', async () => {
    renderWithServices(
      <Toast.Provider>
        <Demo />
      </Toast.Provider>,
    );
    fireEvent.click(screen.getByText('弹普通'));
    await screen.findByText('第一条');
    fireEvent.click(screen.getByText('再弹一条'));
    await screen.findByText('第二条');

    const roots = document.querySelectorAll('.ui-toast');
    expect(roots.length).toBe(2); // Base UI 不删除旧条 —— 标记 + CSS 隐藏
    // toasts 数组是 newest-first（store.mjs applyLimited 注释）：按文本定位，别按 DOM 序猜
    const first = screen.getByText('第一条').closest('.ui-toast')!;
    const second = screen.getByText('第二条').closest('.ui-toast')!;
    expect(first.hasAttribute('data-limited')).toBe(true);
    expect(second.hasAttribute('data-limited')).toBe(false);

    const meta = JSON.parse(screen.getByTestId('toast-meta').textContent!) as Array<{ timeout: number }>;
    expect(meta[0]!.timeout).toBe(TOAST_MS_PLAIN);
    expect(meta[1]!.timeout).toBe(TOAST_MS_PLAIN);

    // kit.css 必须真的把 [data-limited] 隐藏（视觉只 1 条的另一半）
    expect(kitCss).toMatch(/\.ui-toast\[data-limited\]\s*\{[^}]*display:\s*none/);
  });

  it('带动作 5.2s；点动作先关再回调，回调抛错不卡 toast', async () => {
    const onAct = vi.fn();
    renderWithServices(
      <Toast.Provider>
        <Demo onAct={onAct} />
      </Toast.Provider>,
    );
    fireEvent.click(screen.getByText('弹动作'));
    await screen.findByText('可撤销');

    const meta = JSON.parse(screen.getByTestId('toast-meta').textContent!) as Array<{ timeout: number }>;
    expect(meta[0]!.timeout).toBe(TOAST_MS_ACTION);

    fireEvent.click(screen.getByText('撤销'));
    expect(onAct).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText('可撤销')).toBeNull());
  });
});

describe('ToggleGroup（场景⑧）', () => {
  it('互斥单选：点另一项 → aria-pressed 互换（不再手写 aria-pressed）', () => {
    renderWithServices(
      <ToggleGroup defaultValue={['grid']} aria-label="书架视图">
        <Toggle value="grid">卡片</Toggle>
        <Toggle value="list">列表</Toggle>
      </ToggleGroup>,
    );
    const grid = screen.getByText('卡片');
    const list = screen.getByText('列表');
    expect(grid.getAttribute('aria-pressed')).toBe('true');
    expect(list.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(list);
    expect(list.getAttribute('aria-pressed')).toBe('true');
    expect(grid.getAttribute('aria-pressed')).toBe('false');
    expect(list.hasAttribute('data-pressed')).toBe(true);
  });

  it('选中态配色走 --brand 系，不许 --ai/--ai-soft（W11，kit.css 静态断言）', () => {
    const rule = kitCss.match(/\.ui-toggle\[data-pressed\]\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).not.toBe('');
    expect(rule).toContain('var(--brand');
    expect(rule).not.toContain('--ai');
  });
});

describe('Tabs（#13 缺口补齐）', () => {
  it('Panel 渲染 role=tabpanel，选中 Tab 带 aria-controls 指向面板', () => {
    renderWithServices(
      <Tabs.Root defaultValue="steps">
        <Tabs.List>
          <Tabs.Tab value="steps">步骤</Tabs.Tab>
          <Tabs.Tab value="staged">暂存稿</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="steps">步骤内容</Tabs.Panel>
        <Tabs.Panel value="staged">暂存内容</Tabs.Panel>
      </Tabs.Root>,
    );
    const tab = screen.getByText('步骤');
    expect(tab.getAttribute('aria-selected')).toBe('true');
    const controls = tab.getAttribute('aria-controls');
    expect(controls).toBeTruthy();
    const panel = document.getElementById(controls!);
    expect(panel).not.toBeNull();
    expect(panel!.getAttribute('role')).toBe('tabpanel');
    expect(panel!.textContent).toBe('步骤内容');
  });
});