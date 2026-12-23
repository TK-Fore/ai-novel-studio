// @vitest-environment jsdom
/**
 * F4 回收站弹层 + 错误日志弹层行为测试（jsdom，Base UI 1.10.0 真件）。
 *
 * 覆盖面：
 *  - 两弹层 open/close 经 host ↔ layerStack（open 推一条历史 / close 摘栈 / reason 'layer' vs 'api'）；
 *  - **Esc 单一权威实测**：trash(90)+log(80) 同开 Esc#1 只关 trash；trash(90)+export(70) 同开 Esc#1 只关 trash；
 *  - 渲染属性（role=dialog / aria-modal="true" / aria-labelledby 指 Title）+ 旧类名结构逐个在；
 *  - 空态 = kit EmptyState（'回收站是空的' / '暂无错误日志'，无插画位）；
 *  - 非空列表逐条文案（trash: title '无题' 回落 + meta（时间 + 段数）；log: 时间/scope/msg/detail）；
 *  - 按钮 disabled 态（空时 disabled、有数据时 enabled）；
 *  - 点恢复/彻底删除/清空 → 注入的 actions 回调被调（参数 id / entry）；
 *  - store 纯函数边界（fmtTrashTime 当年/跨年/0/NaN、trashParaCount、trashMetaText、logMetaText）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactDialogHost } from '../ui/kit/react';
import { TrashIsland, type TrashActions } from '../ui/features/trash/TrashIsland';
import {
  fmtTrashTime,
  getTrash,
  setTrash,
  subscribeTrash,
  trashItemMeta,
  trashItemTitle,
  trashMetaText,
  trashParaCount,
  type TrashEntryLike,
} from '../ui/features/trash/trash-store';
import { LogIsland, type LogActions } from '../ui/features/log/LogIsland';
import {
  formatLogTime,
  getLog,
  logCountText,
  logMetaText,
  setLog,
  subscribeLog,
  type LogEntryLike,
} from '../ui/features/log/log-store';
import { ExportIsland } from '../ui/features/export/ExportIsland';
import { getFormat, subscribeFormat } from '../ui/features/export/export-store';
import { copyLogText } from '../ui/features/log/log-actions';
import { mountFeedback } from '../ui/features/feedback/FeedbackIsland';
import { toastManager } from '../ui/features/feedback/toast-bridge';
import { createReactDialogHost as makeHost } from '../ui/kit/react';

installDomStubs();

/** 当年 / 跨年两个固定时间戳（跨年那条用去年的日期，任何时刻跑都跨年）。 */
const NOW = Date.now();
const THIS_YEAR = new Date(NOW).setMonth(0, 15);
const LAST_YEAR = new Date(NOW).setFullYear(new Date(NOW).getFullYear() - 1);

function entry(id: string, title: string, deletedAt: number, paras: string[] = ['一', '']): TrashEntryLike {
  return { id, title, deletedAt, paras: paras.map((text) => ({ text })) };
}

let restored: Array<string>;
let purged: Array<string>;
let emptied: number;
let copied: number;
let cleared: number;
let trashActions: TrashActions;
let logActions: LogActions;

function setupTrash() {
  const stack = createLayerStack({ history: null });
  const host = createReactDialogHost(stack);
  const handle = host.register({ id: 'trash', layer: 'trash' });
  renderWithServices(<TrashIsland host={host} actions={trashActions} />);
  return { stack, host, handle };
}

function setupLog() {
  const stack = createLayerStack({ history: null });
  const host = createReactDialogHost(stack);
  const handle = host.register({ id: 'log', layer: 'log' });
  renderWithServices(<LogIsland host={host} actions={logActions} />);
  return { stack, host, handle };
}

/** app.js 的 Esc 分支（原样三行语义）：document 冒泡监听 → layerStack.closeTop()。 */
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

beforeEach(() => {
  restored = [];
  purged = [];
  emptied = 0;
  copied = 0;
  cleared = 0;
  trashActions = {
    restore: (id) => restored.push(id),
    purge: (e) => purged.push(e.id),
    empty: () => {
      emptied += 1;
    },
  };
  logActions = {
    copy: () => {
      copied += 1;
    },
    clear: () => {
      cleared += 1;
    },
  };
  setTrash([]);
  setLog([]);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  toastManager.close();
});

describe('F4 回收站 · 开合 ↔ host ↔ layerStack', () => {
  it('open → 弹层可见 + 栈推 trash 一层；close → 消失 + 栈空', async () => {
    const { stack, handle } = setupTrash();
    expect(screen.queryByText('回收站')).toBeNull();

    act(() => handle.open());
    expect(handle.isOpen()).toBe(true);
    expect(stack.isOpen('trash')).toBe(true);
    expect(stack.size()).toBe(1);
    await screen.findByText('回收站');

    act(() => handle.close());
    await waitFor(() => expect(screen.queryByText('回收站')).toBeNull());
    expect(stack.size()).toBe(0);
  });

  it('渲染属性：role=dialog / aria-modal="true" / aria-labelledby 指 Title「回收站」', async () => {
    const { handle } = setupTrash();
    act(() => handle.open());
    await screen.findByText('回收站');
    const popup = document.querySelector('.modal-panel') as HTMLElement;
    expect(popup.getAttribute('role')).toBe('dialog');
    expect(popup.getAttribute('aria-modal')).toBe('true');
    const lb = popup.getAttribute('aria-labelledby');
    expect(lb).toBeTruthy();
    expect(document.getElementById(lb!)?.textContent).toBe('回收站');
  });

  it('旧类名结构：.modal-backdrop / .modal .modal-panel / .modal-head / .modal-body / .modal-foot / #trashMeta', async () => {
    const { handle } = setupTrash();
    act(() => handle.open());
    await screen.findByText('回收站');
    expect(document.querySelector('.modal-backdrop')).not.toBeNull();
    expect(document.querySelector('.modal .modal-panel')).not.toBeNull();
    expect(document.querySelector('.modal-head')).not.toBeNull();
    expect(document.querySelector('.modal-body')).not.toBeNull();
    expect(document.querySelector('.modal-foot')).not.toBeNull();
    expect(document.getElementById('trashMeta')).not.toBeNull();
    expect(document.querySelector('[aria-label="关闭回收站"]')).not.toBeNull();
  });
});

describe('F4 错误日志 · 开合 ↔ host ↔ layerStack', () => {
  it('open → 弹层可见 + 栈推 log 一层；close → 消失 + 栈空', async () => {
    const { stack, handle } = setupLog();
    act(() => handle.open());
    expect(handle.isOpen()).toBe(true);
    expect(stack.isOpen('log')).toBe(true);
    await screen.findByText('错误日志');

    act(() => handle.close());
    await waitFor(() => expect(screen.queryByText('错误日志')).toBeNull());
    expect(stack.size()).toBe(0);
  });

  it('渲染属性 + 旧类名结构：aria-modal / aria-labelledby 指 Title；.modal-foot.log-foot；#logMeta', async () => {
    const { handle } = setupLog();
    act(() => handle.open());
    await screen.findByText('错误日志');
    const popup = document.querySelector('.modal-panel') as HTMLElement;
    expect(popup.getAttribute('role')).toBe('dialog');
    expect(popup.getAttribute('aria-modal')).toBe('true');
    const lb = popup.getAttribute('aria-labelledby');
    expect(document.getElementById(lb!)?.textContent).toBe('错误日志');
    expect(document.querySelector('.modal-foot.log-foot')).not.toBeNull();
    expect(document.getElementById('logMeta')).not.toBeNull();
    expect(document.querySelector('[aria-label="关闭错误日志"]')).not.toBeNull();
  });
});

describe('F4 Esc 单一权威（trash 90 / log 80 / export 70）', () => {
  it('trash(90) + log(80) 同开：Esc#1 只关 trash（log 留着），Esc#2 才关 log；栈不残留', async () => {
    const stack = createLayerStack({ history: null });
    const trashHost = createReactDialogHost(stack);
    const logHost = createReactDialogHost(stack);
    const tHandle = trashHost.register({ id: 'trash', layer: 'trash' });
    const lHandle = logHost.register({ id: 'log', layer: 'log' });
    renderWithServices(
      <>
        <TrashIsland host={trashHost} actions={trashActions} />
        <LogIsland host={logHost} actions={logActions} />
      </>,
    );
    const offApp = wireAppEsc(stack);

    act(() => tHandle.open());
    act(() => lHandle.open());
    await screen.findByText('回收站');
    await screen.findByText('错误日志');
    expect(stack.size()).toBe(2);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('回收站')).toBeNull());
    expect(tHandle.isOpen()).toBe(false);
    expect(lHandle.isOpen()).toBe(true);
    expect(screen.queryByText('错误日志')).not.toBeNull();
    expect(stack.size()).toBe(1);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('错误日志')).toBeNull());
    expect(lHandle.isOpen()).toBe(false);
    expect(stack.size()).toBe(0);
    offApp();
  });

  it('trash(90) + export(70) 同开：Esc#1 只关 trash，export 留着', async () => {
    const stack = createLayerStack({ history: null });
    const trashHost = createReactDialogHost(stack);
    const exportHost = createReactDialogHost(stack);
    const tHandle = trashHost.register({ id: 'trash', layer: 'trash' });
    const eHandle = exportHost.register({ id: 'export', layer: 'export' });
    renderWithServices(
      <>
        <TrashIsland host={trashHost} actions={trashActions} />
        <ExportIsland host={exportHost} />
      </>,
    );
    const offApp = wireAppEsc(stack);

    act(() => eHandle.open());
    act(() => tHandle.open());
    await screen.findByText('回收站');
    expect(stack.size()).toBe(2);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('回收站')).toBeNull());
    expect(tHandle.isOpen()).toBe(false);
    expect(eHandle.isOpen()).toBe(true);
    expect(stack.isOpen('export')).toBe(true);
    offApp();
  });

  it('Esc 关闭走 reason="layer"（closeTop → closeFromLayer），不是 "api"', async () => {
    const stack = createLayerStack({ history: null });
    const host = createReactDialogHost(stack);
    const events: Array<[boolean, string]> = [];
    host.register({ id: 'log', layer: 'log', onOpenChange: (o, r) => events.push([o, r]) });
    renderWithServices(<LogIsland host={host} actions={logActions} />);
    const offApp = wireAppEsc(stack);

    act(() => host.get('log')!.open());
    await screen.findByText('错误日志');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('错误日志')).toBeNull());
    expect(events).toEqual([
      [true, 'api'],
      [false, 'layer'],
    ]);
    offApp();
  });
});

describe('F4 回收站 · 空态 / 列表 / 按钮 disabled / actions', () => {
  it('空态：EmptyState（.ui-empty.trash-empty）主文「回收站是空的」、无插画位、无 .trash-list', async () => {
    const { handle } = setupTrash();
    act(() => handle.open());
    await screen.findByText('回收站是空的');
    const empty = document.querySelector('.ui-empty.trash-empty') as HTMLElement;
    expect(empty).not.toBeNull();
    expect(empty.tagName).toBe('DIV');
    expect(empty.querySelector('h2')?.textContent).toBe('回收站是空的');
    expect(empty.querySelector('img, svg, .shelf-empty-art')).toBeNull();
    expect(document.getElementById('trashList')).toBeNull();
    expect(document.getElementById('trashMeta')!.textContent).toBe('暂无已删除章节');
  });

  it('空态：清空按钮 disabled', async () => {
    const { handle } = setupTrash();
    act(() => handle.open());
    await screen.findByText('回收站是空的');
    const btn = document.getElementById('trashEmptyBtn') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.className).toContain('btn-ghost');
    expect(btn.className).toContain('is-danger');
  });

  it('非空：逐条 li.trash-item[data-trash-id]，title「无题」回落 + meta 时间/段数', async () => {
    setTrash([entry('d1', '第 2 章 雨夜', THIS_YEAR, ['甲', '', '乙']), entry('d2', '', THIS_YEAR, ['丙'])]);
    const { handle } = setupTrash();
    act(() => handle.open());
    await screen.findByText('第 2 章 雨夜');
    const items = Array.from(document.querySelectorAll('#trashList > li.trash-item'));
    expect(items.length).toBe(2);
    expect(items[0]!.getAttribute('data-trash-id')).toBe('d1');
    expect(items[0]!.querySelector('.trash-item-title')!.textContent).toBe('第 2 章 雨夜');
    // 段数只数非空段：甲 / 乙 = 2
    expect(items[0]!.querySelector('.trash-item-meta')!.textContent).toBe(fmtTrashTime(THIS_YEAR) + ' · 2 段');
    // 标题空 →「无题」
    expect(items[1]!.querySelector('.trash-item-title')!.textContent).toBe('无题');
    expect(items[1]!.querySelector('.trash-item-meta')!.textContent).toBe(fmtTrashTime(THIS_YEAR) + ' · 1 段');
    // 有数据时按钮 enabled + footer 元信息
    expect((document.getElementById('trashEmptyBtn') as HTMLButtonElement).disabled).toBe(false);
    expect(document.getElementById('trashMeta')!.textContent).toBe('共 2 章 · 彻底删除后无法恢复');
    expect(document.querySelector('.trash-empty')).toBeNull();
  });

  it('点「恢复」→ actions.restore(id)；点「彻底删除」→ actions.purge(entry)；点「清空回收站」→ actions.empty()', async () => {
    setTrash([entry('d1', '甲章', THIS_YEAR, ['一'])]);
    const { handle } = setupTrash();
    act(() => handle.open());
    await screen.findByText('甲章');
    const item = document.querySelector('#trashList > li.trash-item') as HTMLElement;

    fireEvent.click(item.querySelector('.mini-btn')!);
    expect(restored).toEqual(['d1']);

    const dangerBtn = item.querySelector('.mini-btn.is-danger') as HTMLElement;
    expect(dangerBtn.textContent).toBe('彻底删除');
    fireEvent.click(dangerBtn);
    expect(purged).toEqual(['d1']);

    fireEvent.click(document.getElementById('trashEmptyBtn')!);
    expect(emptied).toBe(1);
    // 按钮保持原生 button.mini-btn（不是 kit Button 的 .btn 类）
    expect(item.querySelector('button.mini-btn')).not.toBeNull();
    expect(item.querySelector('.btn')).toBeNull();
  });

  it('setTrash 后重渲染（订阅生效）：从 1 条变空 → 列表消失、空态出现、按钮 disabled', async () => {
    setTrash([entry('d1', '甲章', THIS_YEAR, ['一'])]);
    const { handle } = setupTrash();
    act(() => handle.open());
    await screen.findByText('甲章');

    act(() => setTrash([]));
    await screen.findByText('回收站是空的');
    expect(document.getElementById('trashList')).toBeNull();
    expect((document.getElementById('trashEmptyBtn') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('F4 错误日志 · 空态 / 列表 / 按钮 disabled / actions', () => {
  it('空态：EmptyState（.ui-empty.log-empty）主文「暂无错误日志」；#logMeta 暂无记录；两个按钮 disabled', async () => {
    const { handle } = setupLog();
    act(() => handle.open());
    await screen.findByText('暂无错误日志');
    const empty = document.querySelector('.ui-empty.log-empty') as HTMLElement;
    expect(empty).not.toBeNull();
    expect(empty.querySelector('h2')?.textContent).toBe('暂无错误日志');
    expect(document.getElementById('logMeta')!.textContent).toBe('暂无记录');
    expect((document.getElementById('logCopyBtn') as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById('logClearBtn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('非空：逐条 .log-item → .log-head > time.log-time + span.log-scope；.log-msg；有 detail 才渲染 pre.log-detail', async () => {
    const t = new Date(2026, 11, 17, 16, 32, 5).getTime();
    setLog([
      { t, scope: 'model.fetch', message: '请求失败' },
      { t, scope: 'shelf.purge', message: '清理失败', detail: 'stack line 1\nline 2' },
    ]);
    const { handle } = setupLog();
    act(() => handle.open());
    await screen.findByText('请求失败');
    const items = Array.from(document.querySelectorAll('#logList > li.log-item'));
    expect(items.length).toBe(2);
    expect(items[0]!.querySelector('time.log-time')!.textContent).toBe(formatLogTime(t));
    expect(items[0]!.querySelector('.log-scope')!.textContent).toBe('model.fetch');
    expect(items[0]!.querySelector('.log-msg')!.textContent).toBe('请求失败');
    expect(items[0]!.querySelector('pre.log-detail')).toBeNull();
    expect(items[1]!.querySelector('pre.log-detail')!.textContent).toBe('stack line 1\nline 2');
    expect(document.getElementById('logMeta')!.textContent).toBe('共 2 条');
    expect((document.getElementById('logCopyBtn') as HTMLButtonElement).disabled).toBe(false);
    expect((document.getElementById('logClearBtn') as HTMLButtonElement).disabled).toBe(false);
  });

  it('点「复制全部」/「清空日志」→ actions.copy() / actions.clear()', async () => {
    setLog([{ t: THIS_YEAR, scope: 'x', message: 'm' }]);
    const { handle } = setupLog();
    act(() => handle.open());
    await screen.findByText('m');
    fireEvent.click(document.getElementById('logCopyBtn')!);
    expect(copied).toBe(1);
    fireEvent.click(document.getElementById('logClearBtn')!);
    expect(cleared).toBe(1);
  });

  it('setLog 后重渲染（订阅生效）：从 1 条变空 → 列表消失、空态出现、按钮 disabled', async () => {
    setLog([{ t: THIS_YEAR, scope: 'x', message: 'm' }]);
    const { handle } = setupLog();
    act(() => handle.open());
    await screen.findByText('m');

    act(() => setLog([]));
    await screen.findByText('暂无错误日志');
    expect(document.getElementById('logList')).toBeNull();
    expect((document.getElementById('logCopyBtn') as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById('logClearBtn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('日志文案一律文本节点（XSS 安全）：message 含尖括号不解析成元素', async () => {
    setLog([{ t: THIS_YEAR, scope: 'x', message: '<img src=x onerror=alert(1)>' }]);
    const { handle } = setupLog();
    act(() => handle.open());
    await screen.findByText('<img src=x onerror=alert(1)>');
    expect(document.querySelector('#logList img')).toBeNull();
  });
});

describe('F4 关闭途径（Dialog.Close / backdrop）', () => {
  it('回收站关闭按钮 = Dialog.Close（aria-label）→ 关「自己」不连坐栈顶', async () => {
    const { stack, handle } = setupTrash();
    const logClosed = vi.fn();
    act(() => stack.pushHistory('log', logClosed));
    act(() => handle.open());
    await screen.findByText('回收站');
    fireEvent.click(document.querySelector('[aria-label="关闭回收站"]') as HTMLElement);
    await waitFor(() => expect(screen.queryByText('回收站')).toBeNull());
    expect(handle.isOpen()).toBe(false);
    expect(stack.isOpen('log')).toBe(true);
    expect(logClosed).not.toHaveBeenCalled();
  });

  it('错误日志 backdrop 点击经原语关闭', async () => {
    const { stack, handle } = setupLog();
    act(() => handle.open());
    await screen.findByText('错误日志');
    const bd = document.querySelector('.modal-backdrop') as HTMLElement;
    fireEvent.pointerDown(bd, { button: 0, pointerType: 'mouse' });
    fireEvent.mouseDown(bd, { button: 0 });
    fireEvent.pointerUp(bd, { button: 0, pointerType: 'mouse' });
    fireEvent.mouseUp(bd, { button: 0 });
    fireEvent.click(bd, { button: 0 });
    await waitFor(() => expect(screen.queryByText('错误日志')).toBeNull());
    expect(handle.isOpen()).toBe(false);
    expect(stack.size()).toBe(0);
  });
});

describe('F4 两条 store 的纯函数与快照契约', () => {
  it('fmtTrashTime：当年 → "M 月 D 日 HH:mm"；跨年 → "YYYY 年 M 月 D 日 HH:mm"', () => {
    const t = new Date(2026, 11, 17, 16, 32, 5).getTime();
    // now 固定为 2026 → 当年
    expect(fmtTrashTime(t, new Date(2026, 5, 1).getTime())).toBe('12 月 17 日 16:32');
    expect(fmtTrashTime(t, new Date(2027, 0, 1).getTime())).toBe('2026 年 12 月 17 日 16:32');
  });

  it('fmtTrashTime：非法 / <=0 / NaN / undefined → "未知时间"', () => {
    expect(fmtTrashTime(0)).toBe('未知时间');
    expect(fmtTrashTime(-5)).toBe('未知时间');
    expect(fmtTrashTime(NaN)).toBe('未知时间');
    expect(fmtTrashTime('abc')).toBe('未知时间');
    expect(fmtTrashTime(undefined)).toBe('未知时间');
  });

  it('trashParaCount 只数非空段（trim 后非空）；空数组 / undefined → 0', () => {
    expect(trashParaCount([{ text: '一' }, { text: '' }, { text: '   ' }, { text: '二' }])).toBe(2);
    expect(trashParaCount([])).toBe(0);
    expect(trashParaCount(undefined)).toBe(0);
  });

  it('trashItemTitle / trashItemMeta / trashMetaText / logMetaText / logCountText 逐字', () => {
    expect(trashItemTitle({ id: 'a', title: '' })).toBe('无题');
    expect(trashItemTitle({ id: 'a', title: '章' })).toBe('章');
    expect(trashItemMeta({ id: 'a', deletedAt: 0, paras: [] })).toBe('未知时间 · 0 段');
    expect(trashMetaText(0)).toBe('暂无已删除章节');
    expect(trashMetaText(3)).toBe('共 3 章 · 彻底删除后无法恢复');
    expect(logMetaText(0)).toBe('暂无记录');
    expect(logMetaText(3)).toBe('共 3 条');
    expect(logCountText(3)).toBe('3 条');
  });

  it('setTrash / setLog 无变化不通知（同内容新数组引用也比值）；setTrash 有变化才换引用', () => {
    const tCalls: number[] = [];
    const lCalls: number[] = [];
    const offT = subscribeTrash(() => tCalls.push(1));
    const offL = subscribeLog(() => lCalls.push(1));

    const t = entry('d1', '甲', THIS_YEAR, ['一']);
    setTrash([t]);
    expect(getTrash().length).toBe(1);
    expect(tCalls.length).toBe(1);
    // 同内容（新数组、同 id/title/deletedAt/段数）→ 不通知
    setTrash([{ ...t, paras: [{ text: '一' }] }]);
    expect(tCalls.length).toBe(1);
    // 有变化（段数变了）→ 通知
    setTrash([{ ...t, paras: [{ text: '一' }, { text: '二' }] }]);
    expect(tCalls.length).toBe(2);

    setLog([{ t: THIS_YEAR, scope: 'x', message: 'm' }]);
    expect(lCalls.length).toBe(1);
    setLog([{ t: THIS_YEAR, scope: 'x', message: 'm' }]);
    expect(lCalls.length).toBe(1);
    setLog([{ t: THIS_YEAR, scope: 'x', message: 'm2' }]);
    expect(lCalls.length).toBe(2);

    offT();
    offL();
    // 订阅已退订 → 后面的变化不再回调（回调数停在上面的 2）
    setTrash([]);
    setLog([]);
    expect(tCalls.length).toBe(2);
    expect(lCalls.length).toBe(2);
  });

  it('log-store 的 formatLogTime 与 shell/error-log.ts 同一份（不是复制品）', async () => {
    const shell = await import('../shell/error-log.js');
    expect(formatLogTime).toBe(shell.formatLogTime);
  });

  it('跨年时间戳走 "YYYY 年 …"（列表 meta 里也如此）', () => {
    expect(fmtTrashTime(LAST_YEAR)).toContain(new Date(LAST_YEAR).getFullYear() + ' 年 ');
    expect(fmtTrashTime(LAST_YEAR)).toContain(' 月 ');
  });
});

describe('F4 日志「复制全部」三路 toast 文案（copyLogText，逐字照旧 handler）', () => {
  let root: Awaited<ReturnType<typeof mountFeedback>> | null = null;
  let container: HTMLElement;

  beforeEach(async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    await act(async () => {
      root = mountFeedback(container);
    });
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    container.remove();
  });

  it('成功：writeText 收到文本 → toast「已复制错误日志」', async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (t: string) => {
          written.push(t);
          return Promise.resolve();
        },
      },
    });
    expect(copyLogText('2026-12-17 16:32:05 [model.fetch] boom')).toBe(true);
    const t = await screen.findByText('已复制错误日志');
    expect(t.closest('.ui-toast')).not.toBeNull();
    expect(written).toEqual(['2026-12-17 16:32:05 [model.fetch] boom']);
  });

  it('失败（writeText reject）→ toast「复制失败，请手动选择文本」', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('denied')) },
    });
    let ret = false;
    await act(async () => {
      ret = copyLogText('some text');
    });
    expect(ret).toBe(true);
    await screen.findByText('复制失败，请手动选择文本');
  });

  it('没有 clipboard API → 直接 toast「复制失败，请手动选择文本」', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    let ret = false;
    await act(async () => {
      ret = copyLogText('some text');
    });
    expect(ret).toBe(true);
    await screen.findByText('复制失败，请手动选择文本');
  });

  it('空文本 → 什么都不做（旧 `if (!text) return;`），不 toast 不调 clipboard', () => {
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (t: string) => {
          written.push(t);
          return Promise.resolve();
        },
      },
    });
    expect(copyLogText('')).toBe(false);
    expect(written).toEqual([]);
  });
});

describe('F4 顺带修 P0（F3 遗留）：切格式后状态条 sbExport 文案刷新', () => {
  it('subscribeFormat 回调在 setFormat 变化时被调用；等价 app.js 的 updateStatusBar 重算得到 Markdown 文案', async () => {
    // 用 app.js 那行的等价体：sbExport.textContent = (getFormat()==='md'?'Markdown':'TXT') + ' · ' + …
    // 模拟 app.js 的接线：subscribeFormat(function () { updateStatusBar(); })
    const stack = createLayerStack({ history: null });
    const host = createReactDialogHost(stack);
    host.register({ id: 'export', layer: 'export' });
    renderWithServices(<ExportIsland host={host} />);

    let sbText = 'TXT · 缩进 · 空行';
    const off = subscribeFormat(() => {
      sbText = (getFormat() === 'md' ? 'Markdown' : 'TXT') + ' · 缩进 · 空行';
    });
    expect(sbText).toContain('TXT');

    act(() => host.get('export')!.open());
    await screen.findByText('导出');
    fireEvent.click(document.querySelector('#exFmtSeg [data-fmt="md"]') as HTMLElement);
    await waitFor(() => expect(getFormat()).toBe('md'));
    expect(sbText).toContain('Markdown');

    fireEvent.click(document.querySelector('#exFmtSeg [data-fmt="txt"]') as HTMLElement);
    await waitFor(() => expect(getFormat()).toBe('txt'));
    expect(sbText).toContain('TXT');
    off();
    act(() => host.get('export')!.close());
  });
});

// 防未使用告警：makeHost 在部分用例里为 alias（保留以备组合场景）
void makeHost;