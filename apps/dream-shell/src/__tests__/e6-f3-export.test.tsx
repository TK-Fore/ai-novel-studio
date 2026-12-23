// @vitest-environment jsdom
/**
 * F3 导出弹层行为测试（jsdom，Base UI 1.10.0 真件）。
 *
 * 覆盖面：
 *  - open/close 经 host ↔ layerStack（open 推一条历史、close 摘栈、reason）；
 *  - **Esc 单一权威实测**（React 原语 keydown × app.js 等价 document keydown closeTop）：
 *    settings+export 只关 export；trash(90)+export(70) 只关 trash（export 留着）；
 *  - 渲染属性（role=dialog / aria-modal / aria-labelledby 指 Title / 焦点进弹层与归还）；
 *  - backdrop 关闭经原语（不是自己挂 onClick）、关闭按钮走 Dialog.Close；
 *  - 格式 ToggleGroup（data-fmt / aria-pressed / md-h / 文件名 .md / 下载文案 / 关空行黄条）；
 *  - 3 个 SwitchRow（aria-label 逐字、只开关本体可点、改同一 exportOpts 对象 + 快照 + onChanged）；
 *  - 缩进/空行/忽略空段对预览 + exRaw 的实际影响（全角空格、空段文案、sheetMeta 空段数）；
 *  - 下载（Blob 内容与 name、toast「已下载 x.md」）与复制（stub navigator.clipboard，toast 文案）；
 *  - 设置侧开关与导出侧同值同步（同一个 opts-bridge 快照）。
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactDialogHost } from '../ui/kit/react';
import { ExportIsland } from '../ui/features/export/ExportIsland';
import { getFormat, previewOf, setExportSource, setFormat, subscribeFormat, buildExportText, exportParas } from '../ui/features/export/export-store';
import { bindExportOpts, getOptsSnapshot, parseOptsSnapshot, setExportOpt, type ExportOpts } from '../ui/features/settings/opts-bridge';
import { mountFeedback } from '../ui/features/feedback/FeedbackIsland';
import { toastManager } from '../ui/features/feedback/toast-bridge';

installDomStubs();

let opts: ExportOpts;
let changed: Mock<() => void>;

function setup() {
  const stack = createLayerStack({ history: null });
  const host = createReactDialogHost(stack);
  const handle = host.register({ id: 'export', layer: 'export' });
  const utils = renderWithServices(<ExportIsland host={host} />);
  return { stack, host, handle, ...utils };
}

beforeEach(() => {
  opts = { indent: true, blank: true, skipEmpty: true };
  changed = vi.fn();
  bindExportOpts(opts, changed);
  setFormat('txt');
  setExportSource({ title: '第 1 章 雨夜', paras: ['第一段。', '第二段。'] });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  toastManager.close();
});

describe('F3 导出弹层 · 开合 ↔ host ↔ layerStack', () => {
  it('open → 弹层可见 + layerStack 推 export 一层 + handle.isOpen()', async () => {
    const { stack, handle } = setup();
    expect(screen.queryByText('导出')).toBeNull();

    act(() => handle.open());
    expect(handle.isOpen()).toBe(true);
    expect(stack.isOpen('export')).toBe(true);
    expect(stack.size()).toBe(1);
    await screen.findByText('导出');
    expect(screen.getByText(/导出的内容就是上面预览/)).toBeTruthy();
  });

  it('close → 弹层消失 + 栈空', async () => {
    const { stack, handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    act(() => handle.close());
    await waitFor(() => expect(screen.queryByText('导出')).toBeNull());
    expect(stack.size()).toBe(0);
    expect(handle.isOpen()).toBe(false);
  });

  it('渲染属性实测：role=dialog / aria-modal / aria-labelledby 指 Title', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    const popup = document.querySelector('.modal-panel') as HTMLElement;
    expect(popup).not.toBeNull();
    expect(popup.getAttribute('role')).toBe('dialog');
    // 原语 1.10.0 不写 aria-modal（整棵 dialog 目录无此属性，仅 toast 写过 false）→ Popup 显式补
    expect(popup.getAttribute('aria-modal')).toBe('true');
    const labelledBy = popup.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)?.textContent).toBe('导出');
  });

  it('旧类名/结构逐个都在：.modal-backdrop / .modal / .modal-panel.wide / .modal-head / .modal-body.export-body / .modal-foot / .sheet*', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    expect(document.querySelector('.modal-backdrop')).not.toBeNull();
    expect(document.querySelector('.modal .modal-panel.wide')).not.toBeNull();
    expect(document.querySelector('.modal-head')).not.toBeNull();
    expect(document.querySelector('.modal-body.export-body')).not.toBeNull();
    expect(document.querySelector('.modal-foot')).not.toBeNull();
    expect(document.querySelector('.sheet .sheet-bar .file')).not.toBeNull();
    expect(document.querySelector('.sheet-body')).not.toBeNull();
    expect(document.querySelector('details.raw pre#exRaw')).not.toBeNull();
    expect(document.querySelector('.where .path')?.textContent).toBe('⚙ 设置');
    expect(document.querySelector('.ex-tip kbd')?.textContent).toBe('Enter');
  });
});

/**
 * Esc 双路径实测（lead 硬验收）：
 * 真实 layerStack + **与 app.js 等价的 document keydown（Esc → layerStack.closeTop()）**。
 * app.js 的 Esc 分支三行（e2-layer-stack 硬断言）不动，这里验证两者共存。
 */
describe('F3 Esc 单一权威（React 原语 keydown × app.js document keydown 双路径）', () => {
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

  it('settings(60) + export(70) 同开，一次 Esc 只关 export（settings 仍在、栈不残留）', async () => {
    const { stack, handle } = setup();
    const settingsClosed = vi.fn();
    const offApp = wireAppEsc(stack);
    act(() => stack.pushHistory('settings', settingsClosed));
    act(() => handle.open());
    await screen.findByText('导出');
    expect(stack.size()).toBe(2);

    // 焦点已被原语圈进弹层
    const popup = document.querySelector('.modal-panel') as HTMLElement;
    expect(popup.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByText('导出')).toBeNull());
    expect(handle.isOpen()).toBe(false);
    expect(stack.isOpen('export')).toBe(false);
    expect(stack.isOpen('settings')).toBe(true); // settings 没被误关
    expect(stack.size()).toBe(1);
    expect(settingsClosed).not.toHaveBeenCalled();

    // 再按一次：settings 这一层被关（closeTop 的 prio 排序）
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(stack.isOpen('settings')).toBe(false);
    expect(stack.size()).toBe(0);
    expect(settingsClosed).toHaveBeenCalledTimes(1);
    offApp();
  });

  it('trash(90) + export(70) 同开：Esc 只关 trash（export 留着），再按一次才关 export', async () => {
    // 实测踩过的坑：原语若自己处理 Esc 会关「自己」（export）而 app.js 的 closeTop 关「prio 最高」
    //（trash 90）→ 一次 Esc 关两层。修法：ExportIsland 传 escClosable={false}，
    // Dialog.Root 该分支 cancel + allowPropagation（不 preventDefault/不 stopPropagation），
    // Esc 唯一权威回到 layerStack.closeTop()。
    const { stack, handle } = setup();
    const trashClosed = vi.fn();
    const offApp = wireAppEsc(stack);
    act(() => stack.pushHistory('trash', trashClosed));
    act(() => handle.open());
    await screen.findByText('导出');

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(trashClosed).toHaveBeenCalledTimes(1));
    expect(handle.isOpen()).toBe(true); // export 还在
    expect(stack.isOpen('export')).toBe(true);
    expect(stack.isOpen('trash')).toBe(false);
    expect(stack.size()).toBe(1);
    expect(screen.queryByText('导出')).not.toBeNull();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('导出')).toBeNull());
    expect(handle.isOpen()).toBe(false);
    expect(stack.size()).toBe(0);
    offApp();
  });

  it('Esc 关闭走 reason="layer"（layerStack.closeTop → closeFromLayer），不是 "api"', async () => {
    const stack = createLayerStack({ history: null });
    const host = createReactDialogHost(stack);
    const events: Array<[boolean, string]> = [];
    host.register({ id: 'export', layer: 'export', onOpenChange: (o, r) => events.push([o, r]) });
    renderWithServices(<ExportIsland host={host} />);
    const offApp = wireAppEsc(stack);

    act(() => host.get('export')!.open());
    await screen.findByText('导出');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('导出')).toBeNull());
    expect(events).toEqual([
      [true, 'api'],
      [false, 'layer'],
    ]);
    offApp();
  });
});

describe('F3 关闭途径（backdrop / 关闭按钮 / 焦点归还）', () => {
  it('backdrop 点击经原语关闭（不自己挂 onClick）', async () => {
    const { stack, handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    const bd = document.querySelector('.modal-backdrop') as HTMLElement;
    expect(bd).not.toBeNull();
    // 原语口径：有 Backdrop 时 outsidePressEvent = 'intentional'（要完整的 press→click 序列）
    fireEvent.pointerDown(bd, { button: 0, pointerType: 'mouse' });
    fireEvent.mouseDown(bd, { button: 0 });
    fireEvent.pointerUp(bd, { button: 0, pointerType: 'mouse' });
    fireEvent.mouseUp(bd, { button: 0 });
    fireEvent.click(bd, { button: 0 });
    await waitFor(() => expect(screen.queryByText('导出')).toBeNull());
    expect(handle.isOpen()).toBe(false);
    expect(stack.size()).toBe(0);
  });

  it('关闭按钮 = Dialog.Close（aria-label="关闭导出"）→ 关闭「自己」而不是「栈顶」', async () => {
    // ⚠ 与原语 Esc 的区别：关闭按钮是原语 Close → host.close()（reason='api'），
    // 不管栈顶是谁都关 export 自己（现网旧 [data-close="export"] 的语义）。
    const { stack, handle } = setup();
    const trashClosed = vi.fn();
    act(() => stack.pushHistory('trash', trashClosed));
    act(() => handle.open());
    await screen.findByText('导出');
    const btn = document.querySelector('[aria-label="关闭导出"]') as HTMLElement;
    expect(btn).not.toBeNull();
    fireEvent.click(btn);
    await waitFor(() => expect(screen.queryByText('导出')).toBeNull());
    expect(handle.isOpen()).toBe(false);
    expect(stack.isOpen('export')).toBe(false);
    expect(stack.isOpen('trash')).toBe(true); // 栈顶那层没被连坐
    expect(trashClosed).not.toHaveBeenCalled();
  });

  it('焦点：开 → 圈进弹层；关 → 归还原触发点', async () => {
    const { handle } = setup();
    const trigger = document.createElement('button');
    trigger.id = 'btnExportF3';
    trigger.textContent = 'open-export';
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    act(() => handle.open());
    await screen.findByText('导出');
    const popup = document.querySelector('.modal-panel') as HTMLElement;
    // 焦点搬进弹层是原语在微任务/下一帧做的，用 waitFor 等它落定（不能同步断言）。
    await waitFor(() => expect(popup.contains(document.activeElement)).toBe(true));

    act(() => handle.close());
    await waitFor(() => expect(screen.queryByText('导出')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('F3 格式 ToggleGroup（#exFmtSeg）', () => {
  it('data-fmt / aria-pressed 由原语代管；MD：md-h、文件名 .md、下载文案；关空行出黄条', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');

    const group = document.getElementById('exFmtSeg') as HTMLElement;
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('导出格式');
    const txt = group.querySelector('[data-fmt="txt"]') as HTMLElement;
    const md = group.querySelector('[data-fmt="md"]') as HTMLElement;
    expect(txt.getAttribute('aria-pressed')).toBe('true');
    expect(md.getAttribute('aria-pressed')).toBe('false');
    expect(document.getElementById('exFileName')!.textContent).toBe('第 1 章 雨夜.txt');
    expect(document.getElementById('exDownload')!.textContent).toBe('下载 TXT');

    fireEvent.click(md);
    await waitFor(() => expect(getFormat()).toBe('md'));
    // 原语代管选中态：aria-pressed 翻转（不手写）
    expect((group.querySelector('[data-fmt="md"]') as HTMLElement).getAttribute('aria-pressed')).toBe('true');
    expect((group.querySelector('[data-fmt="txt"]') as HTMLElement).getAttribute('aria-pressed')).toBe('false');
    // 预览 md-h
    expect(document.querySelector('#exPreview .md-h')?.textContent).toBe('# 第 1 章 雨夜');
    expect(document.getElementById('exFileName')!.textContent).toBe('第 1 章 雨夜.md');
    expect(document.getElementById('exDownload')!.textContent).toBe('下载 MD');
    // blank=true 时黄条隐藏
    expect((document.getElementById('exWarn') as HTMLElement).hidden).toBe(true);

    // 关掉「段间空行」→ 黄条出现 + 文案逐字
    act(() => setExportOpt('blank', false));
    await waitFor(() => expect((document.getElementById('exWarn') as HTMLElement).hidden).toBe(false));
    expect(document.getElementById('exWarn')!.textContent).toBe(
      'Markdown 靠空行分段：关掉「段间空行」后，预览里两段会连成一段，导出到 Markdown 渲染器里也会如此。',
    );
    // 切回 txt：黄条再次隐藏（warnMd 只对 md）
    fireEvent.click(group.querySelector('[data-fmt="txt"]') as HTMLElement);
    await waitFor(() => expect((document.getElementById('exWarn') as HTMLElement).hidden).toBe(true));
    expect(document.getElementById('exDownload')!.textContent).toBe('下载 TXT');
  });

  it('setFormat 同值不通知（快照稳定契约）', () => {
    const calls = vi.fn();
    const off = subscribeFormat(calls);
    setFormat('txt'); // 已经 txt
    expect(calls).not.toHaveBeenCalled();
    setFormat('md');
    expect(calls).toHaveBeenCalledTimes(1);
    setFormat('md');
    expect(calls).toHaveBeenCalledTimes(1);
    off();
  });
});

describe('F3 排版 3 开关（SwitchRow）', () => {
  it('aria-label 逐字照搬旧 index.html 导出面板；3 行文案也是导出那份（不是设置那份）', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    const rows = Array.from(document.querySelectorAll('.opt-row'));
    expect(rows.length).toBe(3);
    const switches = Array.from(document.querySelectorAll('.ui-switch'));
    expect(switches.map((el) => el.getAttribute('aria-label'))).toEqual(['首行缩进 2 字符', '段与段之间空一行', '忽略空段']);
    expect(switches.map((el) => el.getAttribute('role'))).toEqual(['switch', 'switch', 'switch']);
    expect(switches.map((el) => el.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true']);
    const texts = rows.map((r) => r.querySelector('.t')!.textContent);
    expect(texts).toEqual(['首行缩进 2 字符', '段与段之间空一行', '忽略空段']);
    // 导出面板自己的斜体提示（与设置侧那行文案不同）
    expect(rows[0]!.querySelector('.d')!.textContent).toBe(
      '每段开头补两个全角空格（　　）；只在导出时加，编辑器里保持顶格',
    );
    expect(rows[1]!.querySelector('.d')!.textContent).toBe('导出文本里两段之间多留一个空行，读起来不挤');
    expect(rows[2]!.querySelector('.d')!.textContent).toBe(
      '连按 Enter 留下的空段（没有字的段）导出时跳过；关掉则这些空段会作为空行写进文件',
    );
  });

  it('只开关本体可点（#15）：点 .t / .d / .opt-row 不改值；点开关改同一 exportOpts 对象 + 触发 onChanged', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    const before = getOptsSnapshot();
    const row = document.querySelectorAll('.opt-row')[0]!;

    fireEvent.click(row.querySelector('.t')!);
    fireEvent.click(row.querySelector('.d')!);
    fireEvent.click(row);
    expect(getOptsSnapshot()).toBe(before);
    expect(changed).not.toHaveBeenCalled();

    fireEvent.click(row.querySelector('.ui-switch')!);
    await waitFor(() => expect(getOptsSnapshot()).toBe('011'));
    expect(opts.indent).toBe(false); // 同一个对象（不是第二份状态）
    expect(changed).toHaveBeenCalledTimes(1);
    expect(parseOptsSnapshot(getOptsSnapshot()).indent).toBe(false);
  });

  it('设置侧与导出侧同值：setExportOpt 后两处 aria-checked 一起翻（同一 opts-bridge 快照）', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    act(() => setExportOpt('skipEmpty', false));
    await waitFor(() => expect(getOptsSnapshot()).toBe('110'));
    const sws = Array.from(document.querySelectorAll('.ui-switch'));
    expect(sws[2]!.getAttribute('aria-checked')).toBe('false');
  });
});

describe('F3 缩进 / 空行 / 忽略空段 → 预览 + exRaw', () => {
  beforeEach(() => {
    setExportSource({ title: '第 1 章 雨夜', paras: ['第一段。', '第二段。', ''] });
  });

  it('默认（indent/blank/skipEmpty 全开）：全角缩进、段间空行、空段跳过、sheetMeta 带空段数', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    // 预览段落：2 段（空段被跳过）
    const ps = Array.from(document.querySelectorAll('#exPreview .p'));
    expect(ps.length).toBe(2);
    expect(ps[0]!.textContent).toBe('第一段。');
    expect(document.getElementById('exPreview')!.className).toBe('sheet-body indent gap');
    // exRaw：全角缩进 + 段间 '\n\n' + 结尾换行
    expect(document.getElementById('exRaw')!.textContent).toBe('\u3000\u3000第一段。\n\n\u3000\u3000第二段。\n');
    // sheetMeta：2 段 · 缩进开 · 空行开 · 空段忽略（1）
    expect(document.getElementById('exSheetMeta')!.textContent).toBe('2 段 · 缩进开 · 空行开 · 空段忽略（1）');
    expect(document.getElementById('exFileName')!.textContent).toBe('第 1 章 雨夜.txt');
    expect(document.getElementById('exMeta')!.textContent).toBe('导出的内容就是上面预览 · 第 1 章 雨夜.txt');
  });

  it('关缩进：indent 类去掉、全角空格消失；关空行：gap 类去掉、分隔变单 \\n', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    act(() => setExportOpt('indent', false));
    act(() => setExportOpt('blank', false));
    await waitFor(() => expect(document.getElementById('exPreview')!.className).toBe('sheet-body'));
    expect(document.getElementById('exRaw')!.textContent).toBe('第一段。\n第二段。\n');
  });

  it('关「忽略空段」：空段保留 → 预览出 .p.blank、exRaw 多一个空行、sheetMeta 写「空段保留（1）」', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    act(() => setExportOpt('skipEmpty', false));
    await waitFor(() => expect(document.querySelectorAll('#exPreview .p').length).toBe(3));
    expect(document.querySelectorAll('#exPreview .p.blank').length).toBe(1);
    expect(document.getElementById('exRaw')!.textContent).toBe('\u3000\u3000第一段。\n\n\u3000\u3000第二段。\n\n\n');
    expect(document.getElementById('exSheetMeta')!.textContent).toBe('3 段 · 缩进开 · 空行开 · 空段保留（1）');
  });

  it('空稿（全空段且忽略空段）：预览出空态文案 + md 仍有 md-h', async () => {
    setExportSource({ title: '', paras: ['', ''] });
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    expect(document.querySelector('#exPreview .p.empty')?.textContent).toBe('正文还是空的，先在左边写两句。');
    expect(document.getElementById('exFileName')!.textContent).toBe('未命名.txt');
    act(() => setFormat('md'));
    await waitFor(() => expect(document.querySelector('#exPreview .md-h')?.textContent).toBe('# 未命名'));
    expect(document.getElementById('exFileName')!.textContent).toBe('未命名.md');
  });

  it('纯函数 export-store：exportParas / buildExportText / previewOf 的边界（md 标题 + 空段不缩进）', () => {
    const o = { indent: true, blank: true, skipEmpty: false };
    expect(exportParas(['a', '', 'b'], { ...o, skipEmpty: true })).toEqual(['a', 'b']);
    expect(exportParas(['a', '', 'b'], o)).toEqual(['a', '', 'b']);
    // 空段不加缩进（旧 buildExportText 逐字）
    expect(buildExportText('txt', 'T', ['a', '', 'b'], o)).toBe('\u3000\u3000a\n\n\n\n\u3000\u3000b\n');
    expect(buildExportText('md', ' T ', ['a'], { indent: true, blank: true, skipEmpty: true })).toBe('# T\n\n\u3000\u3000a\n');
    // previewOf 与 buildExportText 同源（raw === buildExportText）
    const pv = previewOf('md', { title: 'T', paras: ['a'] }, o);
    expect(pv.raw).toBe(buildExportText('md', 'T', ['a'], o));
    expect(pv.base).toBe('T.md');
    expect(pv.warnMd).toBe(false);
  });
});

describe('F3 下载 / 复制（Blob、toast 文案）', () => {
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

  it('下载：Blob type/content、a.download 用 .md 名、toast「已下载 第 1 章 雨夜.md」', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    fireEvent.click(document.querySelector('#exFmtSeg [data-fmt="md"]') as HTMLElement);
    await waitFor(() => expect(getFormat()).toBe('md'));

    const blobs: Blob[] = [];
    const names: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (b: Blob) => {
      blobs.push(b);
      return 'blob:f3';
    };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      names.push(this.download);
    };

    fireEvent.click(document.getElementById('exDownload') as HTMLElement);
    await waitFor(() => expect(blobs.length).toBe(1));
    expect(blobs[0]!.type).toBe('text/markdown;charset=utf-8');
    expect(await blobs[0]!.text()).toBe('# 第 1 章 雨夜\n\n\u3000\u3000第一段。\n\n\u3000\u3000第二段。\n');
    expect(names).toEqual(['第 1 章 雨夜.md']);
    const t = await screen.findByText('已下载 第 1 章 雨夜.md');
    expect(t.closest('.ui-toast')).not.toBeNull();

    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    HTMLAnchorElement.prototype.click = origClick;
  });

  it('复制成功 → toast「已复制导出文本」；写入的内容 = buildExportText', async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (s: string) => {
          written.push(s);
          return Promise.resolve();
        },
      },
    });
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    fireEvent.click(document.getElementById('exCopy') as HTMLElement);
    await screen.findByText('已复制导出文本');
    expect(written).toEqual(['\u3000\u3000第一段。\n\n\u3000\u3000第二段。\n']);
  });

  it('复制失败（writeText reject）→ toast「复制失败，展开「看导出的原始文本」手动复制」', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('denied')) },
    });
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    fireEvent.click(document.getElementById('exCopy') as HTMLElement);
    await screen.findByText('复制失败，展开「看导出的原始文本」手动复制');
  });

  it('没有 clipboard API → toast「这个环境不支持自动复制，展开「看导出的原始文本」手动复制」', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('导出');
    fireEvent.click(document.getElementById('exCopy') as HTMLElement);
    await screen.findByText('这个环境不支持自动复制，展开「看导出的原始文本」手动复制');
  });
});