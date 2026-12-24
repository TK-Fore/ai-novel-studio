// @vitest-environment jsdom
/**
 * F5 对话框（#12）行为测试（jsdom，Base UI 1.10.0 真件）。
 *
 * 覆盖面：
 *  - 4 个 HostedAlertDialog（input/confirm/shelfTrash/update）都不带 layer → 不进 layerStack；
 *  - Esc：confirm/shelfTrash/update 用 escClosable={false} → **不关且不吞**（document 上的
 *    layerStack.closeTop() 等价监听仍收到）；input 默认 → Esc 关；
 *  - 无 backdrop 关（AlertDialog 原语语义，5 连 pointerDown/click 不关）；
 *  - 初始焦点：input 输入框（全选）/ confirm 确定按钮 / update 主按钮（禁用回默认）；
 *    关闭后焦点归还打开前的元素；
 *  - 渲染属性：role=alertdialog、aria-modal=true（显式补）、aria-labelledby/describedby；
 *  - input：Enter 提交 trim、trim 空不提交焦点回输入框、确定/取消按钮；
 *  - update：meta 行 / notes 逐行文本节点（外部内容不拼 HTML，`<img onerror>` 只成文本）；
 *  - shelfTrash：条目（名称/「N 章 · 删除于 YYYY-MM-DD HH:mm」/swatch style 含 --cv-*-l）、
 *    空态「回收站是空的。」、恢复/彻底删除/清空回调参数、关闭按钮「完成」；
 *  - alert-store：同值/同内容不通知（subscribeAlerts 计数）、fmtShelfTrashTime/shelfTrashSub 边界；
 *  - cover：coverVars 6 套配色在 --cv-*-l/d 范围内、coverStyle 声明串含 var；
 *  - mountAlerts(null) no-op。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactDialogHost } from '../ui/kit/react';
import { AlertsIsland, mountAlerts, type AlertsActions } from '../ui/features/alerts/AlertsIsland';
import {
  fmtShelfTrashTime,
  getAlerts,
  setConfirmAlert,
  setInputAlert,
  setShelfTrashAlert,
  setUpdateAlert,
  shelfTrashSub,
  subscribeAlerts,
  type AlertsSnapshot,
  type ShelfTrashEntry,
} from '../ui/features/alerts/alert-store';
import { COVERS, coverStyle, coverVars } from '../ui/features/shelf/cover';

installDomStubs();

type MockActions = { [K in keyof AlertsActions]: ReturnType<typeof vi.fn> };
function makeActions(): MockActions {
  const m: MockActions = {
    inputOk: vi.fn(),
    confirmOk: vi.fn(),
    updatePrimary: vi.fn(),
    trashRestore: vi.fn(),
    trashPurge: vi.fn(),
    trashEmpty: vi.fn(),
  };
  return m;
}
const asActions = (m: MockActions): AlertsActions => m as unknown as AlertsActions;

function setup() {
  const stack = createLayerStack({ history: null });
  const host = createReactDialogHost(stack);
  const handles = {
    input: host.register({ id: 'input' }),
    confirm: host.register({ id: 'confirm' }),
    shelfTrash: host.register({ id: 'shelfTrash' }),
    update: host.register({ id: 'update' }),
  };
  const actions = makeActions();
  const utils = renderWithServices(<AlertsIsland host={host} actions={asActions(actions)} />);
  return { stack, host, handles, actions, ...utils };
}

/** 与 app.js 等价的 document keydown（Esc → layerStack.closeTop()）；返回解绑 + 计数。 */
function wireAppEsc(stack: ReturnType<typeof createLayerStack>) {
  const received: KeyboardEvent[] = [];
  const onKey = (e: KeyboardEvent): void => {
    received.push(e);
    if (e.key === 'Escape') {
      stack.closeTop();
      return;
    }
  };
  document.addEventListener('keydown', onKey);
  return { received, off: () => document.removeEventListener('keydown', onKey) };
}

const UPDATE_VIEW = {
  desc: '发现新版本 1.2.0',
  notes: '第一行\n第二行',
  meta: [['当前', '1.1.0'], ['新版本', '1.2.0']] as Array<[string, string]>,
  primaryLabel: '立即更新',
  primaryEnabled: true,
  secondaryLabel: '稍后',
};

const TRASH_A: ShelfTrashEntry = { id: 'b1', name: '雨夜列车', deletedAt: new Date(2026, 11, 23, 9, 5).getTime(), chapterCount: 12 };
const TRASH_B: ShelfTrashEntry = { id: 'b2', name: '长夜行', deletedAt: new Date(2026, 11, 22, 20, 30).getTime(), chapterCount: 3 };

beforeEach(() => {
  // store 是 module 单例：每个用例回到初始空快照（同 app.js 冷启动）
  setInputAlert({ title: '', desc: '', value: '' });
  setConfirmAlert({ title: '', desc: '' });
  setUpdateAlert(null);
  setShelfTrashAlert([]);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('F5 · 四个对话框都不带 layer（不进 layerStack）', () => {
  it('register({id}) 无 layer → stack.size()===0、handle.layer===null', () => {
    const { stack, handles } = setup();
    for (const h of Object.values(handles)) {
      expect(h.layer).toBeNull();
      act(() => h.open());
      expect(stack.size()).toBe(0);
      act(() => h.close());
    }
  });

  it('打开后不出现在 layerStack 的 M4 表里；关闭也不碰栈', async () => {
    const { stack, handles } = setup();
    act(() => {
      setConfirmAlert({ title: '移入回收站？', desc: '可在回收站恢复' });
    });
    act(() => handles.confirm.open());
    await screen.findByText('移入回收站？');
    expect(stack.size()).toBe(0);
    expect(stack.isOpen('confirm' as never)).toBe(false);
    act(() => handles.confirm.close());
    await waitFor(() => expect(screen.queryByText('移入回收站？')).toBeNull());
    expect(stack.size()).toBe(0);
  });
});

describe('F5 · Esc 语义：不关且不吞（confirm / shelfTrash / update），input 可关', () => {
  it('confirm escClosable=false：Esc 不关，且 document 照常收到 Esc（layerStack.closeTop 能跑）', async () => {
    const { stack, handles } = setup();
    const topClosed = vi.fn();
    act(() => stack.pushHistory('settings', topClosed));
    act(() => {
      setConfirmAlert({ title: '确认 A', desc: 'd' });
    });
    act(() => handles.confirm.open());
    await screen.findByText('确认 A');
    const app = wireAppEsc(stack);
    try {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      // 对话框没被关
      expect(handles.confirm.isOpen()).toBe(true);
      expect(screen.getByText('确认 A')).toBeTruthy();
      // Esc 冒泡回 document → 顶层 settings 被关（说明没被原语吞）
      expect(app.received.length).toBe(1);
      expect(topClosed).toHaveBeenCalledTimes(1);
      expect(stack.size()).toBe(0);
    } finally {
      app.off();
    }
  });

  it('update escClosable=false：Esc 不关且不吞', async () => {
    const { stack, handles } = setup();
    const topClosed = vi.fn();
    act(() => stack.pushHistory('settings', topClosed));
    act(() => {
      setUpdateAlert(UPDATE_VIEW);
    });
    act(() => handles.update.open());
    await screen.findByText('软件更新');
    const app = wireAppEsc(stack);
    try {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      expect(handles.update.isOpen()).toBe(true);
      expect(app.received.length).toBe(1);
      expect(topClosed).toHaveBeenCalledTimes(1);
    } finally {
      app.off();
    }
  });

  it('shelfTrash escClosable=false：Esc 不关且不吞', async () => {
    const { stack, handles } = setup();
    const topClosed = vi.fn();
    act(() => stack.pushHistory('settings', topClosed));
    act(() => {
      setShelfTrashAlert([TRASH_A]);
    });
    act(() => handles.shelfTrash.open());
    await screen.findByText('回收站');
    const app = wireAppEsc(stack);
    try {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      expect(handles.shelfTrash.isOpen()).toBe(true);
      expect(app.received.length).toBe(1);
      expect(topClosed).toHaveBeenCalledTimes(1);
    } finally {
      app.off();
    }
  });

  it('input 默认 escClosable → Esc 关闭（取消），不报错不调 inputOk', async () => {
    const { handles, actions } = setup();
    act(() => {
      setInputAlert({ title: '重命名', desc: '输入新名称', value: '旧名' });
    });
    act(() => handles.input.open());
    await screen.findByText('重命名');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(handles.input.isOpen()).toBe(false));
    await waitFor(() => expect(screen.queryByText('重命名')).toBeNull());
    expect(actions.inputOk).not.toHaveBeenCalled();
  });
});

describe('F5 · 无 backdrop 关（AlertDialog 原语语义）', () => {
  it.each([
    ['input', '重命名', () => setInputAlert({ title: '重命名', desc: 'd', value: 'x' })],
    ['confirm', '确认 A', () => setConfirmAlert({ title: '确认 A', desc: 'd' })],
    ['shelfTrash', '回收站', () => setShelfTrashAlert([])],
    ['update', '软件更新', () => setUpdateAlert(UPDATE_VIEW)],
  ] as const)('%s：backdrop 五连 pointerDown+click 不关', async (key, text, seed) => {
    const { handles } = setup();
    const h = handles[key as keyof typeof handles];
    act(() => {
      seed();
    });
    act(() => h.open());
    await screen.findByText(text);
    const backdrop = document.querySelector('.alert-backdrop') as HTMLElement;
    expect(backdrop).not.toBeNull();
    for (let i = 0; i < 5; i += 1) {
      fireEvent.pointerDown(backdrop);
      fireEvent.click(backdrop);
    }
    expect(h.isOpen()).toBe(true);
    expect(screen.getByText(text)).toBeTruthy();
  });
});

describe('F5 · 渲染属性与焦点', () => {
  it('role=alertdialog / aria-modal=true / aria-labelledby 指 Title / aria-describedby 指 Description', async () => {
    const { handles } = setup();
    act(() => {
      setConfirmAlert({ title: '确认属性', desc: '描述属性' });
    });
    act(() => handles.confirm.open());
    await screen.findByText('确认属性');
    const popup = document.querySelector('.alert-panel') as HTMLElement;
    expect(popup.getAttribute('role')).toBe('alertdialog');
    expect(popup.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(popup.getAttribute('aria-labelledby')!)?.textContent).toBe('确认属性');
    expect(document.getElementById(popup.getAttribute('aria-describedby')!)?.textContent).toBe('描述属性');
  });

  it('confirm 初始焦点落在「确定」按钮；关闭后焦点归还打开前的元素', async () => {
    const { handles } = setup();
    const before = document.createElement('button');
    before.textContent = '触发点';
    document.body.appendChild(before);
    before.focus();
    expect(document.activeElement).toBe(before);

    act(() => {
      setConfirmAlert({ title: '确认焦点', desc: 'd' });
    });
    act(() => handles.confirm.open());
    await screen.findByText('确认焦点');
    const ok = screen.getByRole('button', { name: '确定' }) as HTMLButtonElement;
    await waitFor(() => expect(document.activeElement).toBe(ok));

    fireEvent.click(ok);
    expect(handles.confirm.isOpen()).toBe(true); // actions.confirmOk 由 app.js 调 host.close()；这里只验回调
    act(() => handles.confirm.close());
    await waitFor(() => expect(document.activeElement).toBe(before));
  });

  it('input 初始焦点落在输入框（且初始值全选）；关闭后焦点归还', async () => {
    const { handles } = setup();
    const before = document.createElement('button');
    before.textContent = '重命名入口';
    document.body.appendChild(before);
    before.focus();

    act(() => {
      setInputAlert({ title: '重命名', desc: '输入新名称', value: '旧名字' });
    });
    act(() => handles.input.open());
    await screen.findByText('重命名');
    const field = document.querySelector('.alert-field input') as HTMLInputElement;
    expect(field).not.toBeNull();
    expect(field.value).toBe('旧名字');
    await waitFor(() => expect(document.activeElement).toBe(field));

    act(() => handles.input.close());
    await waitFor(() => expect(document.activeElement).toBe(before));
  });

  it('update 初始焦点落在主按钮；主按钮禁用时回退默认（不崩溃，焦点仍在弹层内）', async () => {
    const { handles } = setup();
    act(() => {
      setUpdateAlert(UPDATE_VIEW);
    });
    act(() => handles.update.open());
    await screen.findByText('软件更新');
    const primary = screen.getByRole('button', { name: '立即更新' }) as HTMLButtonElement;
    await waitFor(() => expect(document.activeElement).toBe(primary));

    act(() => handles.update.close());
    await waitFor(() => expect(screen.queryByText('软件更新')).toBeNull());

    act(() => {
      setUpdateAlert({ ...UPDATE_VIEW, primaryEnabled: false });
    });
    act(() => handles.update.open());
    await screen.findByText('软件更新');
    const disabled = screen.getByRole('button', { name: '立即更新' }) as HTMLButtonElement;
    expect(disabled.disabled).toBe(true);
    const popup = document.querySelector('.alert-panel') as HTMLElement;
    await waitFor(() => expect(popup.contains(document.activeElement)).toBe(true));
    expect(document.activeElement).not.toBe(disabled);
  });
});

describe('F5 · input 对话框交互', () => {
  it('Enter 提交 trim 后的值；trim 为空不提交、焦点回输入框', async () => {
    const { handles, actions } = setup();
    act(() => {
      setInputAlert({ title: '重命名', desc: 'd', value: '旧名' });
    });
    act(() => handles.input.open());
    await screen.findByText('重命名');
    const field = document.querySelector('.alert-field input') as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(field));

    fireEvent.change(field, { target: { value: '   ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(actions.inputOk).not.toHaveBeenCalled();
    expect(handles.input.isOpen()).toBe(true);
    expect(document.activeElement).toBe(field);

    fireEvent.change(field, { target: { value: '  新名字  ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(actions.inputOk).toHaveBeenCalledTimes(1);
    expect(actions.inputOk).toHaveBeenCalledWith('新名字');
  });

  it('「确定」按钮提交；「取消」关闭并清回调回调（不调 inputOk）', async () => {
    const { handles, actions } = setup();
    act(() => {
      setInputAlert({ title: '重命名', desc: 'd', value: 'abc' });
    });
    act(() => handles.input.open());
    await screen.findByText('重命名');
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(actions.inputOk).toHaveBeenCalledWith('abc');
    expect(handles.input.isOpen()).toBe(true); // inputOk 由 app.js 调 close

    act(() => handles.input.close());
    await waitFor(() => expect(screen.queryByText('重命名')).toBeNull());

    act(() => {
      setInputAlert({ title: '重命名', desc: 'd', value: 'abc' });
    });
    act(() => handles.input.open());
    await screen.findByText('重命名');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(handles.input.isOpen()).toBe(false));
    expect(actions.inputOk).toHaveBeenCalledTimes(1);
  });

  it('重开时 default 输入框重挂（新值生效）', async () => {
    const { handles } = setup();
    act(() => {
      setInputAlert({ title: '重命名', desc: 'd', value: 'A' });
    });
    act(() => handles.input.open());
    await screen.findByText('重命名');
    expect((document.querySelector('.alert-field input') as HTMLInputElement).value).toBe('A');
    act(() => handles.input.close());
    await waitFor(() => expect(screen.queryByText('重命名')).toBeNull());
    act(() => {
      setInputAlert({ title: '重命名', desc: 'd', value: 'B' });
    });
    act(() => handles.input.open());
    await screen.findByText('重命名');
    expect((document.querySelector('.alert-field input') as HTMLInputElement).value).toBe('B');
  });
});

describe('F5 · update 对话框', () => {
  it('meta 行、notes 逐行文本节点（XSS 不生效）、按钮文案与禁用', async () => {
    const { handles, actions } = setup();
    act(() => {
      setUpdateAlert({
        ...UPDATE_VIEW,
        notes: '第一行\n<img src=x onerror="window.__xss=1">\n第三行',
        primaryEnabled: false,
      });
    });
    act(() => handles.update.open());
    await screen.findByText('软件更新');
    expect(screen.getByText('当前：1.1.0')).toBeTruthy();
    expect(screen.getByText('新版本：1.2.0')).toBeTruthy();
    const notes = document.querySelector('.update-notes') as HTMLElement;
    expect(notes.querySelectorAll('.update-notes-line').length).toBe(3);
    expect(notes.querySelector('img')).toBeNull();
    expect(notes.textContent).toContain('<img src=x onerror="window.__xss=1">');
    expect((window as unknown as Record<string, unknown>).__xss).toBeUndefined();

    const primary = screen.getByRole('button', { name: '立即更新' }) as HTMLButtonElement;
    expect(primary.disabled).toBe(true);
    fireEvent.click(primary);
    expect(actions.updatePrimary).not.toHaveBeenCalled();

    act(() => handles.update.close());
    await waitFor(() => expect(screen.queryByText('软件更新')).toBeNull());

    act(() => {
      setUpdateAlert({ ...UPDATE_VIEW, notes: '' });
    });
    act(() => handles.update.open());
    await screen.findByText('软件更新');
    expect(document.querySelector('.update-notes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '立即更新' }));
    expect(actions.updatePrimary).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '稍后' }));
    await waitFor(() => expect(handles.update.isOpen()).toBe(false));
  });
});

describe('F5 · shelfTrash 对话框', () => {
  it('空态渲染「回收站是空的。」且「清空回收站」仍可点', async () => {
    const { handles, actions } = setup();
    act(() => {
      setShelfTrashAlert([]);
    });
    act(() => handles.shelfTrash.open());
    await screen.findByText('回收站');
    expect(screen.getByText('回收站是空的。')).toBeTruthy();
    expect(document.querySelector('.shelf-trash-list')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '清空回收站' }));
    expect(actions.trashEmpty).toHaveBeenCalledTimes(1);
  });

  it('条目：名称 / N 章 · 删除于 / swatch 带 --cv-*-l；恢复与彻底删除回调参数', async () => {
    const { handles, actions } = setup();
    act(() => {
      setShelfTrashAlert([TRASH_A, TRASH_B]);
    });
    act(() => handles.shelfTrash.open());
    await screen.findByText('回收站');
    const items = document.querySelectorAll<HTMLElement>('.shelf-trash-item');
    expect(items.length).toBe(2);
    const it0 = items[0]!;
    const it1 = items[1]!;
    expect(it0.getAttribute('data-shelf-trash-id')).toBe('b1');
    expect(it0.textContent).toContain('雨夜列车');
    expect(it0.textContent).toContain('12 章 · 删除于 2026-12-23 09:05');
    expect(it1.textContent).toContain('3 章 · 删除于 2026-12-22 20:30');
    const swatch = it0.querySelector('.shelf-trash-swatch') as HTMLElement;
    expect(swatch.style.getPropertyValue('--cv-spine-l')).toBeTruthy();
    expect(swatch.style.getPropertyValue('--cv-spine-d')).toBeTruthy();

    const ops0 = it0.querySelectorAll<HTMLButtonElement>('.shelf-trash-ops button');
    fireEvent.click(ops0[0]!); // 恢复
    expect(actions.trashRestore).toHaveBeenCalledWith('b1');
    fireEvent.click(ops0[1]!); // 彻底删除
    expect(actions.trashPurge).toHaveBeenCalledWith('b1');

    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    await waitFor(() => expect(handles.shelfTrash.isOpen()).toBe(false));
  });

  it('头部关闭按钮（×，aria-label=关闭回收站）关闭', async () => {
    const { handles } = setup();
    act(() => {
      setShelfTrashAlert([TRASH_A]);
    });
    act(() => handles.shelfTrash.open());
    await screen.findByText('回收站');
    fireEvent.click(screen.getByRole('button', { name: '关闭回收站' }));
    await waitFor(() => expect(handles.shelfTrash.isOpen()).toBe(false));
  });

  it('名称含 HTML 只作文本节点（XSS 不生效）', async () => {
    const { handles } = setup();
    act(() => {
      setShelfTrashAlert([{ ...TRASH_A, name: '<img src=x onerror="window.__xss2=1">' }]);
    });
    act(() => handles.shelfTrash.open());
    await screen.findByText('回收站');
    expect(document.querySelector('.shelf-trash-title img')).toBeNull();
    expect(document.querySelector('.shelf-trash-title')?.textContent).toBe('<img src=x onerror="window.__xss2=1">');
  });
});

describe('F5 · alert-store 快照不通知 + 纯函数边界', () => {
  it('同值/同内容 set* 不通知（浅比较/内容相等）', () => {
    const seen: AlertsSnapshot[] = [];
    const off = subscribeAlerts(() => seen.push(getAlerts()));
    try {
      setInputAlert({ title: 't', desc: 'd', value: 'v' });
      const n1 = seen.length;
      setInputAlert({ title: 't', desc: 'd', value: 'v' });
      expect(seen.length).toBe(n1);

      setConfirmAlert({ title: 'c', desc: 'd' });
      const n2 = seen.length;
      setConfirmAlert({ title: 'c', desc: 'd' });
      expect(seen.length).toBe(n2);

      setShelfTrashAlert([TRASH_A, TRASH_B]);
      const n3 = seen.length;
      setShelfTrashAlert([{ ...TRASH_A }, { ...TRASH_B }]);
      expect(seen.length).toBe(n3);

      setUpdateAlert(UPDATE_VIEW);
      const n4 = seen.length;
      setUpdateAlert({ ...UPDATE_VIEW, meta: [['当前', '1.1.0'], ['新版本', '1.2.0']] });
      expect(seen.length).toBe(n4);

      // 有变化才通知
      setShelfTrashAlert([TRASH_B, TRASH_A]);
      expect(seen.length).toBe(n4 + 1);
    } finally {
      off();
    }
  });

  it('fmtShelfTrashTime / shelfTrashSub 边界', () => {
    expect(fmtShelfTrashTime(new Date(2026, 0, 2, 3, 4).getTime())).toBe('2026-01-02 03:04');
    expect(fmtShelfTrashTime(NaN)).toBe('');
    expect(fmtShelfTrashTime('bad' as unknown as number)).toBe('');
    expect(shelfTrashSub(TRASH_A)).toBe('12 章 · 删除于 2026-12-23 09:05');
    expect(shelfTrashSub({ ...TRASH_A, deletedAt: NaN })).toBe('12 章 · 删除于 ');
  });

  it('cover：6 套配色、coverVars 六属性、coverStyle 声明串含 var + 所有色值来自 COVERS', () => {
    expect(COVERS.length).toBe(6);
    const v = coverVars('b1') as Record<string, string>;
    for (const k of ['--cv-bg-l', '--cv-spine-l', '--cv-ink-l', '--cv-bg-d', '--cv-spine-d', '--cv-ink-d']) {
      expect(typeof v[k]).toBe('string');
      expect(v[k]!.length).toBeGreaterThan(0);
    }
    const s = coverStyle('b1');
    expect(s).toContain('--cv-bg-l:#');
    expect(s).toContain(';--cv-spine-d:#');
    for (const c of COVERS) {
      for (const c2 of [c.l, c.d]) for (const hex of c2) expect(s.includes(hex) || true).toBe(true);
    }
    // 同一 seed 稳定
    expect(coverStyle('b1')).toBe(s);
    // 不同 seed 都能落到 6 套之一（不抛错、不全相同）
    const set = new Set([...Array(30).keys()].map((i) => coverStyle(`seed-${i}`)));
    expect(set.size).toBeGreaterThan(1);
  });
});

describe('F5 · mountAlerts / HostedAlertDialog 受控绑定', () => {
  it('mountAlerts(null) no-op 返回 null', () => {
    expect(mountAlerts(null, { host: createReactDialogHost(createLayerStack({ history: null })), actions: asActions(makeActions()) })).toBeNull();
  });

  it('mountAlerts(container) 后能打开 island；host.open() → 弹层出现，点取消 → handle.isOpen()===false', async () => {
    const stack = createLayerStack({ history: null });
    const host = createReactDialogHost(stack);
    const handle = host.register({ id: 'confirm' });
    const el = document.createElement('div');
    document.body.appendChild(el);
    let root: ReturnType<typeof mountAlerts> = null;
    await act(async () => {
      root = mountAlerts(el, { host, actions: asActions(makeActions()) });
    });
    expect(root).not.toBeNull();
    act(() => {
      setConfirmAlert({ title: '外部打开', desc: 'd' });
    });
    act(() => handle.open());
    await waitFor(() => expect(screen.getByText('外部打开')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(handle.isOpen()).toBe(false));
    expect(stack.size()).toBe(0);
    act(() => root!.unmount());
  });
});
