/**
 * E2 硬验收 4：kit（Menu / Button / Toast / dom；Dialog/Focus 旧手写件 F5 已删，见下）。
 *
 * Node 环境没有 DOM —— 用 e2-fakes 的最小假元素；需要 `document` 的地方用
 * `vi.stubGlobal('document', …)` 临时注入（测完 restoreAllMocks/stubGlobal 还原），
 * 不引 jsdom（vitest.config.ts 里 environment 固定 node，加了 jsdom 会拖全仓测试时间）。
 *
 * F5 起手写 kit/dialog.ts 与 kit/focus.ts 已删（无生产引用）；原 kit/Dialog 与 kit/Focus 的
 * 行为面由 e6-f5-alert.test.tsx / e6-kit-react.test.tsx 覆盖（React 版 HostedAlertDialog / Dialog）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createMenu, itemsOf, stepIndex } from '../ui/kit/menu.js';
import { BUTTON_CLASS, adoptButton, buttonClass } from '../ui/kit/button.js';
import { TOAST_MS_ACTION, TOAST_MS_PLAIN, createToast } from '../ui/kit/toast.js';
import { $, $$, el, isHidden, on, setHidden, setText } from '../ui/kit/dom.js';
import { LAYER_PRIORITY } from '../ui/services/layer-stack.js';
import { fakeEl, type FakeEl } from './e2-fakes.js';
import { blankComments, shellSources, shellFileSources } from './e2-source.js';

const APP_JS = shellSources();

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 把 fakeEl 当 HTMLElement 用（只用了几个字段，声明层面必须过 tsc）。 */
const asEl = (e: FakeEl): HTMLElement => e as unknown as HTMLElement;

describe('app.js · DialogHost 接线（静态断言）', () => {
  const code = blankComments(APP_JS);

  it('导出弹层走 exportDlg（layer: export；F3 起是 React DialogHost，不再有 root: exportModal）', () => {
    // F3：导出弹层迁进 React 岛（ui/features/export/ExportIsland.tsx 的 HostedDialog），
    // 注册块里没有 root 了 —— 开合真源是 host.store + layerStack 的 'export' 层。
    // 行为面（弹层可见/关闭、Esc 单层关闭）搬到 e6-f3-export.test.tsx。
    expect(code).toContain("id: 'export'");
    expect(code).toContain("layer: 'export'");
    expect(code).toContain('exportHost.register({');
    expect(code).toContain('exportDlg.open()');
    expect(code).toContain('exportDlg.closeFromLayer()');
    // 旧的 DOM 版注册（root: exportModal）已彻底删
    expect(code).not.toContain('root: exportModal');
  });

  it('openExport 仍保持「已开就 return」的幂等语义', () => {
    expect(code).toContain('if (exportDlg.isOpen()) return;');
  });

  it('exportModal.hidden 不再由 openExport/closeExport 直接翻（只剩渲染里的读）', () => {
    const i = code.indexOf('function openExport()');
    const seg = code.slice(i, code.indexOf('$(\'#btnExport\')', i));
    expect(seg).not.toContain('exportModal.hidden');
    // F3 增补：#exportModal 节点已不在 index.html（真源换 exportDlg.isOpen()）→ 全文也不该再有它
    expect(code).not.toContain('exportModal.hidden');
  });

  it('onOpenChange(open, reason) 承接滚动锁与重算遮挡（旧代码那两行没收丢）', () => {
    const i = code.indexOf('onOpenChange: function (open, reason)');
    expect(i).toBeGreaterThan(0);
    const body = code.slice(i, code.indexOf('});', i));
    expect(body).toContain('syncBodyScrollLock()');
    expect(body).toContain('updateGhostPill()');
  });

  it('F3：滚动锁与遮挡判定的 export 真源换成 exportDlg.isOpen()（DOM 节点没了）', () => {
    // syncBodyScrollLock：旧 layers 数组里的 exportModal 去掉，改 || exportDlg.isOpen()
    const at = code.indexOf('function syncBodyScrollLock');
    expect(at).toBeGreaterThan(0);
    const lock = code.slice(at, code.indexOf('function currentBlocked', at));
    expect(lock).toContain('exportDlg.isOpen()');
    expect(lock).not.toContain('exportModal');
    // currentBlocked 仍传同一个 blockersFromDom 形状（e2-blocked 硬断言不动）
    expect(code).toContain('exportModal: { hidden: !exportDlg.isOpen() },');
  });

  it('F4：滚动锁与遮挡判定的 trash/log 真源也换成各自的 DialogHost handle（DOM 节点没了）', () => {
    const at = code.indexOf('function syncBodyScrollLock');
    expect(at).toBeGreaterThan(0);
    const lock = code.slice(at, code.indexOf('function currentBlocked', at));
    expect(lock).toContain('trashDlg.isOpen()');
    expect(lock).toContain('logDlg.isOpen()');
    expect(lock).not.toContain('trashModal');
    expect(lock).not.toContain('logModal');
    // currentBlocked 仍传同一个 blockersFromDom 形状（键名不变，e2-blocked 硬断言不动）
    expect(code).toContain('trashModal: { hidden: !trashDlg.isOpen() },');
    expect(code).toContain('logModal: { hidden: !logDlg.isOpen() },');
    // 旧的两个 DOM 引用（$('#trashModal') / $('#logModal')）已删
    expect(code).not.toContain("$('#trashModal')");
    expect(code).not.toContain("$('#logModal')");
  });

  it('F4：回收站 / 错误日志两弹层走各自的 host.register（layer: trash / log；旧的 data-close 两分支已删）', () => {
    expect(code).toContain("id: 'trash'");
    expect(code).toContain("id: 'log'");
    expect(code).toContain('trashHost.register({');
    expect(code).toContain('logHost.register({');
    expect(code).toContain('mountTrash(document.getElementById(\'reactTrash\')');
    expect(code).toContain('mountLog(document.getElementById(\'reactLog\')');
    // 旧的 renderTrashUi / renderLogUi 已改名为 sync*Store，且 data-close 的 trash/log 两分支已删
    expect(code).not.toContain('renderTrashUi');
    expect(code).not.toContain('renderLogUi');
    expect(code).not.toContain("which === 'trash'");
    expect(code).not.toContain("which === 'log'");
  });

  it('F4-P0 修（F3 遗留）：切格式后状态条 sbExport 文案要刷新 —— app.js 订阅了 format', () => {
    // F3 后切 TXT/Markdown 走岛里的 setFormat，原来没人通知 updateStatusBar；
    // 这里钉死「app.js 订阅 format 且回调里刷新状态条」。
    expect(code).toContain('subscribeFormat(function () { updateStatusBar(); });');
    const i = code.indexOf('bindExportOpts(state.exportOpts');
    expect(i).toBeGreaterThan(0);
    const seg = code.slice(i, i + 600);
    expect(seg).toContain('subscribeFormat(');
  });

  it('F5：4 个 AlertDialog（input/confirm/shelfTrash/update）注册都不给 layer（不进 layerStack）', () => {
    // 行为面（Esc 不关且不吞 / 无 backdrop 关 / 焦点）见 e6-f5-alert.test.tsx。
    for (const id of ['input', 'confirm', 'shelfTrash', 'update']) {
      const i = code.indexOf(`id: '${id}'`);
      expect(i, `id: '${id}'`).toBeGreaterThan(0);
      const end = code.indexOf('});', i);
      const body = code.slice(i, end);
      expect(body, `${id} 不带 layer`).not.toContain('layer:');
    }
    expect(code).toContain('mountAlerts(document.getElementById(\'reactAlerts\')');
    expect(code).toContain('openConfirmDlg');
    expect(code).not.toContain('confirmDlgOk.focus()');
  });
});

/* ============================ kit/Menu ============================ */

describe('kit/Menu · stepIndex / itemsOf', () => {
  it('stepIndex：↑↓ 循环绕回；空列表 → -1', () => {
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(1, 3, -1)).toBe(0);
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });

  it('itemsOf 过滤 disabled（含 aria-disabled="true"）', () => {
    const root = fakeEl();
    const a = fakeEl('button');
    const b = fakeEl('button');
    b.disabled = true;
    const c = fakeEl('button');
    c.setAttribute('aria-disabled', 'true');
    const d = fakeEl('button');
    root.items = [a, b, c, d];
    expect(itemsOf(asEl(root), '.x-more-item')).toEqual([asEl(a), asEl(d)]);
  });
});

describe('kit/Menu · createMenu（开/关/键盘）', () => {
  function makeMenu() {
    const root = fakeEl();
    root.hidden = true;
    const trigger = fakeEl('button');
    trigger.hidden = false;
    const items = [fakeEl('button'), fakeEl('button'), fakeEl('button')];
    root.items = items;
    const menu = createMenu({ root: asEl(root), trigger: asEl(trigger) });
    return { root, trigger, items, menu };
  }

  it('open()：hidden=false、aria-expanded=true、聚焦第一项', () => {
    const { root, trigger, items, menu } = makeMenu();
    menu.open();
    expect(root.hidden).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(items[0]?.focusCount).toBe(1);
    expect(menu.isOpen()).toBe(true);
    expect(menu.activeIndex()).toBe(0);
  });

  it('open() 幂等；空菜单不聚焦也不炸', () => {
    const { menu } = makeMenu();
    menu.open();
    menu.open();
    const empty = fakeEl();
    empty.hidden = true;
    const m2 = createMenu({ root: asEl(empty) });
    expect(() => m2.open()).not.toThrow();
    expect(m2.activeIndex()).toBe(-1);
  });

  it('close()：hidden=true、aria-expanded=false、调 onClose(reason)', () => {
    const { root, trigger, menu } = makeMenu();
    const reasons: string[] = [];
    const m = createMenu({
      root: asEl(root),
      trigger: asEl(trigger),
      onClose: (r) => reasons.push(r),
    });
    m.open();
    m.close();
    expect(root.hidden).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(reasons).toEqual(['program']);
    expect(m.isOpen()).toBe(false);
  });

  it('close() 幂等（关着再关不触发 onClose）', () => {
    const root = fakeEl();
    root.hidden = true;
    let n = 0;
    const m = createMenu({
      root: asEl(root),
      onClose: () => {
        n += 1;
      },
    });
    m.close();
    expect(n).toBe(0);
    m.open();
    m.close();
    m.close();
    expect(n).toBe(1);
  });

  it('handleKey：菜单没开时一律不消费', () => {
    const { menu } = makeMenu();
    expect(menu.handleKey({ key: 'ArrowDown' })).toBe(false);
    expect(menu.handleKey({ key: 'Escape' })).toBe(false);
  });

  it('handleKey：Esc → close 并把焦点还给触发器（M3 的要求）', () => {
    const { trigger, menu } = makeMenu();
    menu.open();
    let prevented = 0;
    expect(menu.handleKey({ key: 'Escape', preventDefault: () => (prevented += 1) })).toBe(true);
    expect(prevented).toBe(1);
    expect(menu.isOpen()).toBe(false);
    expect(trigger.focusCount).toBe(1);
  });

  it('handleKey：Esc 时触发器不可见就不还焦点（pill 收起的情况）', () => {
    const { trigger, menu } = makeMenu();
    trigger.visible = false; // getClientRects() → []
    menu.open();
    menu.handleKey({ key: 'Escape' });
    expect(trigger.focusCount).toBe(0);
    // 触发器自己 hidden 也不还
    const { trigger: t2, menu: m2 } = makeMenu();
    t2.hidden = true;
    m2.open();
    m2.handleKey({ key: 'Escape' });
    expect(t2.focusCount).toBe(0);
  });

  it('handleKey：↑↓ 在菜单项间移动（含循环绕回）', () => {
    const { items, menu } = makeMenu();
    menu.open(); // active=0
    // 让 document.activeElement 跟上（handleKey 读它算「当前是第几项」）
    menu.handleKey({ key: 'ArrowDown' });
    expect(menu.activeIndex()).toBe(1);
    menu.handleKey({ key: 'ArrowDown' });
    expect(menu.activeIndex()).toBe(2);
    menu.handleKey({ key: 'ArrowDown' }); // 绕回第 0 项
    expect(menu.activeIndex()).toBe(0);
    menu.handleKey({ key: 'ArrowUp' }); // 反向绕回末项
    expect(menu.activeIndex()).toBe(2);
    expect(items.length).toBe(3);
    expect(items[2]?.focusCount).toBeGreaterThan(1);
  });

  it('handleKey：别的键（Tab / 字母）不消费 —— 菜单不是模态，Tab 交给浏览器', () => {
    const { menu } = makeMenu();
    menu.open();
    expect(menu.handleKey({ key: 'Tab' })).toBe(false);
    expect(menu.handleKey({ key: 'a' })).toBe(false);
  });

  it('handleKey：空菜单的 ↑↓ 不消费（不 preventDefault）', () => {
    const root = fakeEl();
    root.hidden = true;
    const m = createMenu({ root: asEl(root) });
    m.open();
    let prevented = 0;
    expect(m.handleKey({ key: 'ArrowDown', preventDefault: () => (prevented += 1) })).toBe(false);
    expect(prevented).toBe(0);
  });

  it('onOpen / onClose 回调顺序（onOpen 在 hidden=false 之后，onClose 在 hidden=true 之后）', () => {
    const { root, menu } = makeMenu();
    const seen: boolean[] = [];
    const m = createMenu({
      root: asEl(root),
      onOpen: () => seen.push(root.hidden),
      onClose: () => seen.push(root.hidden),
    });
    m.open();
    void menu;
    m.close();
    expect(seen).toEqual([false, true]);
  });

  it('refocusOnEsc:false → Esc 也不还焦点（默认才是 true）', () => {
    const { trigger, menu } = makeMenu();
    const m = createMenu({ root: fakeEl() as unknown as HTMLElement, trigger: asEl(trigger), refocusOnEsc: false });
    void menu;
    m.open();
    m.handleKey({ key: 'Escape' });
    expect(trigger.focusCount).toBe(0);
  });
});

describe('app.js · ▾ 菜单（F6 已迁 Base UI Menu：ui/features/xmore/XMoreIsland.tsx）', () => {
  const code = blankComments(APP_JS);

  it('手写 keydown / 手写 DOM 引用已删（↑↓、Esc、点外全交 Base UI Menu 原语）', () => {
    expect(code).not.toContain("xMore.addEventListener('keydown'");
    expect(code).not.toContain("var xMore = $('#xMore')");
  });

  it('xmore 已进 layerStack（prio 110 最高）—— 走 MenuHost 守卫层注册', () => {
    expect(code).toContain('createReactMenuHost(layerStack)');
    expect(code).toContain("layer: 'xmore'");
    expect(code).toContain('mountXMore(document.getElementById(\'reactXMore\')');
    expect(LAYER_PRIORITY.xmore).toBe(110);
  });

  it('armGhostGuard 先摘旧的再登记（保持 ghost 层单例）', () => {
    const i = code.indexOf('function armGhostGuard()');
    expect(i).toBeGreaterThan(0);
    const body = code.slice(i, code.indexOf('}', i));
    const closeAt = body.indexOf("layerStack.close('ghost')");
    const pushAt = body.indexOf("layerStack.pushGuard('ghost'");
    expect(closeAt).toBeGreaterThan(0);
    expect(pushAt).toBeGreaterThan(closeAt);
  });

  it('ghost 层在出现（两处 `ghost = flow;`）之后登记，在 removeGhost 里摘除', () => {
    expect((code.match(/^\s*armGhostGuard\(\);/gm) ?? []).length).toBe(2); // 两处调用（定义行不带分号）
    const i = code.indexOf('function removeGhost()');
    expect(code.slice(i, code.indexOf('\n  }', i))).toContain("layerStack.close('ghost')");
  });

  it('选区工具条（prio 20）只在从隐藏变可见时登记，hideToolbar 里摘', () => {
    // F10：选区工具条迁 kit/Popover（EditorIsland）—— sel 不再手写 pushGuard，改 MenuHost 守卫层 layer:'sel'；
    // 行为面（开 → 推 sel 层 / Esc 单层关）见 e6-f10-editor.test.tsx。
    expect(code).toContain("id: 'sel'");
    expect(code).toContain("layer: 'sel'");
    expect(code).toContain('if (!selDlg.isOpen()) selDlg.open();');
    expect(code).toContain('function hideToolbar() { selDlg.close(); }');
    expect(LAYER_PRIORITY.sel).toBe(20);
  });
});

/* ============================ kit/Button ============================ */

describe('kit/Button · 三个变体一套类名', () => {
  it('BUTTON_CLASS 只有 3 个变体，类名是现网那三个', () => {
    expect(BUTTON_CLASS).toEqual({ primary: 'btn', ghost: 'btn-ghost', quiet: 'btn btn-quiet' });
  });

  it('buttonClass 默认 primary；危险态带 is-danger', () => {
    expect(buttonClass()).toBe('btn');
    expect(buttonClass('ghost')).toBe('btn-ghost');
    expect(buttonClass('quiet')).toBe('btn btn-quiet');
    expect(buttonClass('ghost', true)).toBe('btn-ghost is-danger');
    expect(buttonClass('primary', true)).toBe('btn is-danger');
  });

  it('变体名写错 → 回落 primary（不产出空 class）', () => {
    expect(buttonClass('weird' as never)).toBe('btn');
  });

  it('adoptButton 幂等：重复 adopt 结果不变；null 安全', () => {
    const b = fakeEl('button');
    const node = asEl(b) as HTMLButtonElement;
    expect(adoptButton(node, 'ghost')).toBe(node);
    expect(node.className).toBe('btn-ghost');
    adoptButton(node, 'ghost');
    expect(node.className).toBe('btn-ghost');
    expect(adoptButton(null)).toBeNull();
  });
});

/* ============================ kit/Toast ============================ */

describe('kit/Toast · 单条替换 / 两个时长 / 动作回调只一次', () => {
  function makeToast() {
    const root = fakeEl();
    const msg = fakeEl();
    const act = fakeEl();
    root.hidden = true;
    act.hidden = true;
    const timers: Array<{ fn: () => void; ms: number; id: number; cleared: boolean }> = [];
    const svc = createToast(
      { root: asEl(root), msg: asEl(msg), act: asEl(act) },
      {
        setTimer: (fn, ms) => {
          const t = { fn, ms, id: timers.length + 1, cleared: false };
          timers.push(t);
          return t.id;
        },
        clearTimer: (id) => {
          const t = timers.find((x) => x.id === id);
          if (t) t.cleared = true;
        },
      },
    );
    return { root, msg, act, timers, svc };
  }

  it('普通 toast：2600ms、无动作按钮；带动作：5200ms 且显示按钮', () => {
    const { root, msg, act, timers, svc } = makeToast();
    svc.show('已保存');
    expect(root.hidden).toBe(false);
    expect(msg.textContent).toBe('已保存');
    expect(act.hidden).toBe(true);
    expect(timers[timers.length - 1]?.ms).toBe(TOAST_MS_PLAIN);
    expect(TOAST_MS_PLAIN).toBe(2600);

    svc.show('已删除', '撤销', () => {});
    expect(act.hidden).toBe(false);
    expect(act.textContent).toBe('撤销');
    expect(timers[timers.length - 1]?.ms).toBe(TOAST_MS_ACTION);
    expect(TOAST_MS_ACTION).toBe(5200);
  });

  it('同时只 1 条：第二次 show 直接替换内容，且把上一个定时器清掉', () => {
    const { msg, timers, svc } = makeToast();
    svc.show('第一条');
    svc.show('第二条', '撤销', () => {});
    expect(msg.textContent).toBe('第二条');
    expect(timers[0]?.cleared).toBe(true);
    expect(timers[1]?.cleared).toBe(false);
  });

  it('超时到点自动收起（不触发动作回调）', () => {
    const { root, timers, svc } = makeToast();
    let clicked = 0;
    svc.show('提示', '撤销', () => {
      clicked += 1;
    });
    timers[timers.length - 1]?.fn();
    expect(root.hidden).toBe(true);
    expect(clicked).toBe(0);
  });

  it('点动作：先关 toast，再调回调（且只调一次）', () => {
    const { root, act, svc } = makeToast();
    let clicked = 0;
    svc.show('提示', '撤销', () => {
      clicked += 1;
    });
    act.emit('click');
    expect(root.hidden).toBe(true);
    expect(clicked).toBe(1);
    // 再点一次（回调用完即清空）→ 不重复触发
    act.emit('click');
    expect(clicked).toBe(1);
  });

  it('回调抛错不影响「先关 toast」的主路径', () => {
    const { root, act, svc } = makeToast();
    svc.show('提示', '撤销', () => {
      throw new Error('回调炸了');
    });
    expect(() => act.emit('click')).not.toThrow();
    expect(root.hidden).toBe(true);
  });

  it('无动作（没有 actLabel）时给的 cb 不会被调用', () => {
    const { act, svc } = makeToast();
    let clicked = 0;
    svc.show('提示', null, () => {
      clicked += 1;
    });
    act.emit('click');
    expect(clicked).toBe(0);
  });

  it('visible / hide：hide 立即收起并清定时器', () => {
    const { root, timers, svc } = makeToast();
    expect(svc.visible()).toBe(false);
    svc.show('x');
    expect(svc.visible()).toBe(true);
    svc.hide();
    expect(svc.visible()).toBe(false);
    expect(timers[timers.length - 1]?.cleared).toBe(true);
    expect(root.hidden).toBe(true);
  });

  it('上一次 show 留下的回调会被下一次 show 顶掉（不会「点出旧的撤销」）', () => {
    const { act, svc } = makeToast();
    const calls: string[] = [];
    svc.show('A', '撤销', () => calls.push('A'));
    svc.show('B');
    act.emit('click');
    expect(calls).toEqual([]);
  });
});

describe('app.js · toast 接线（静态断言）', () => {
  const code = blankComments(APP_JS);
  // F1 后 toast 桥是命令式岛（.ts 非 JSX）→ blankComments 读文本合法；
  // 行为面（单条替换/先关再回调/不抢焦点）迁 e6-f1-feedback.test.tsx 用 jsdom 证。
  const BRIDGE = blankComments(
    readFileSync(new URL('../ui/features/feedback/toast-bridge.ts', import.meta.url), 'utf8'),
  );

  it('toast 是 feedback/toast-bridge 的同名薄壳，旧的 mountToast/toastSvc/toastTimer/toastCb 实现已删', () => {
    expect(code).toContain("import { toast } from '../ui/features/feedback/toast-bridge.ts';");
    expect(code).not.toContain('mountToast');
    expect(code).not.toContain('toastSvc');
    expect(code).not.toContain('toastTimer');
    expect(code).not.toContain('toastCb');
    // 桥本体：show 语义唯一来源 showToastOn，无本地定时器实现（定时器在原语内）
    expect(BRIDGE).toContain('showToastOn(toastManager');
    expect(BRIDGE).not.toContain('setTimeout');
  });

  it('旧的 5200 / 2600 魔法数字不再散在 app.js 与 toast 桥（唯一来源 kit/toast 常量）', () => {
    expect(code).not.toContain('5200');
    expect(code).not.toContain('2600');
    expect(BRIDGE).not.toContain('5200');
    expect(BRIDGE).not.toContain('2600');
  });
});

/* ==================== 静态断言工具自检（e2-source） ==================== */

describe('e2-source · blankComments（只剥注释、留着字符串与正则）', () => {
  it('行注释与块注释被换成空格，字符串原样留着', () => {
    const out = blankComments("// 注释 xmore\nconst a = 'xmore';\n/* 块注释 xmore */\nconst b = 1;");
    expect(out).not.toContain('// 注释');
    expect(out).not.toContain('块注释');
    expect(out).toContain("'xmore'");
    // 换行保留（行号不变）→ 行数一致
    expect(out.split('\n').length).toBe(4);
  });

  it('正则字面量里的引号不会把后续代码判成字符串（app.js 690 行那处的教训）', () => {
    const src = "v.replace(/^[「『\"'【]+/, '');\n// 注释 xmore\nconst a = 1;";
    const out = blankComments(src);
    expect(out).not.toContain('// 注释');
    expect(out).toContain('const a = 1;');
  });

  it('对真 app.js 做完整剥离后：注释里的字眼不算数（closeTop 只在代码里出现 1 次）', () => {
    const code = blankComments(APP_JS);
    // 原文里 closeTop 出现 5 次（含 3 处注释说明），剥注释后只剩 1 次真实调用
    expect((APP_JS.match(/closeTop/g) ?? []).length).toBeGreaterThan(1);
    expect((code.match(/closeTop/g) ?? []).length).toBe(1);
  });
});

/* ============================ kit/dom ============================ */

describe('kit/dom · $ / $$ / el / on / setHidden / setText', () => {
  it('没有 document 时 $ / $$ 返回 null / []（不抛）', () => {
    expect(() => $(('.x'))).not.toThrow();
    expect($$('.x')).toEqual([]);
  });

  it('带 root 时按选择器取（root 由调用方给，不依赖全局 document）', () => {
    const root = fakeEl();
    const child = fakeEl();
    root.items = [child];
    expect($('.x', root as unknown as ParentNode)).toBe(asEl(child));
    expect($$('.x', root as unknown as ParentNode)).toEqual([asEl(child)]);
    expect($('.missing', null)).toBeNull();
  });

  it('el：textContent 而非 innerHTML（用户输入不解析 HTML）', () => {
    const created: FakeEl[] = [];
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        const e = fakeEl(tag);
        created.push(e);
        return e;
      },
      createTextNode: (t: string) => ({ text: t }),
    });
    const node = el('button', { cls: ['btn', '', 'is-danger'], text: '<img onerror=1>' });
    expect(node.className).toBe('btn is-danger');
    expect(node.textContent).toBe('<img onerror=1>');
    // 没有 innerHTML 这个字段被动过
    expect((node as unknown as { innerHTML?: string }).innerHTML).toBeUndefined();
  });

  it('el：data / attrs / children 都按词法挂上（false/null 属性跳过、true 给空串）', () => {
    const kids: unknown[] = [];
    vi.stubGlobal('document', {
      createElement: (tag: string) => fakeEl(tag),
      createTextNode: (t: string) => ({ text: t }),
    });
    const node = el('div', {
      data: { xmore: 'style' },
      attrs: { 'aria-label': '更多', hidden: false, draggable: true, title: null },
      children: ['文本', null, undefined],
    });
    const f = node as unknown as FakeEl;
    expect(f.dataset.xmore).toBe('style');
    expect(f.getAttribute('aria-label')).toBe('更多');
    expect(f.getAttribute('hidden')).toBeNull();
    expect(f.getAttribute('draggable')).toBe('');
    expect(f.getAttribute('title')).toBeNull();
    expect(f.children.length).toBe(1);
    kids.push(...f.children);
    expect(kids.length).toBe(1);
  });

  it('on 返回解绑函数；目标为空时返回 no-op', () => {
    const target = fakeEl();
    const fn = () => {};
    const off = on(target as unknown as EventTarget, 'click', fn);
    expect((target.listeners.get('click') ?? []).length).toBe(1);
    off();
    expect((target.listeners.get('click') ?? []).length).toBe(0);
    expect(typeof on(null, 'click', fn)).toBe('function');
  });

  it('setHidden / isHidden / setText：null 安全，文本 null 归一成空串', () => {
    const node = fakeEl();
    setHidden(asEl(node), true);
    expect(node.hidden).toBe(true);
    expect(isHidden(asEl(node))).toBe(true);
    expect(isHidden(null)).toBe(true);
    expect(isHidden(undefined)).toBe(true);
    setText(asEl(node), null);
    expect(node.textContent).toBe('');
    setText(asEl(node), 'abc');
    expect(node.textContent).toBe('abc');
    expect(() => setHidden(null, true)).not.toThrow();
    expect(() => setText(null, 'x')).not.toThrow();
  });
});

/* ============================ app.js IIFE 顶层声明唯一性（F4 顺带修的 P0 预存 bug） ============================ */

describe('app.js · IIFE 顶层声明不得重复 / 不得遮蔽 import（P0 预存 bug 已修）', () => {
  const code = blankComments(APP_JS);
  // Phase 1：命令逻辑拆进 shell/commands/*.ts → 按文件各自扫描（不同模块允许同名局部声明）。
  const FILES = shellFileSources().map((f) => ({ path: f.path, text: blankComments(f.text) }));

  /** 顶层（IIFE / 工厂体内，2 空格缩进）的函数声明与 var 声明列表。 */
  function topLevelDecls(src: string) {
    const fns: string[] = [];
    const vars: string[] = [];
    for (const l of src.split('\n')) {
      let m = /^ {2}function ([A-Za-z0-9_$]+)\(/.exec(l);
      if (m) fns.push(m[1]!);
      m = /^ {2}var ([A-Za-z0-9_$]+)\s*=/.exec(l);
      if (m) vars.push(m[1]!);
    }
    return { fns, vars };
  }

  it('顶层 function 声明没有重名（空的 `emptyTrash` 两份 → 后定义遮蔽前者 那个 bug）', () => {
    const dups: string[] = [];
    for (const f of FILES) {
      const { fns } = topLevelDecls(f.text);
      const seen: Record<string, number> = {};
      for (const n of fns) seen[n] = (seen[n] ?? 0) + 1;
      for (const [n, c] of Object.entries(seen)) if (c > 1) dups.push(`${f.path}:${n}x${c}`);
    }
    expect(dups, `重复的顶层函数声明: ${JSON.stringify(dups)}`).toEqual([]);
  });

  it('顶层 var 声明没有重名（trashDlg 被书架 DOM 引用遮蔽过）', () => {
    const dups: string[] = [];
    for (const f of FILES) {
      const { vars } = topLevelDecls(f.text);
      const seen: Record<string, number> = {};
      for (const n of vars) seen[n] = (seen[n] ?? 0) + 1;
      for (const [n, c] of Object.entries(seen)) if (c > 1) dups.push(`${f.path}:${n}x${c}`);
    }
    expect(dups).toEqual([]);
  });

  it('没有顶层声明遮蔽 import 进来的名字（purgeTrashEntry 曾被书架版遮蔽）', () => {
    const shadowed: string[] = [];
    for (const f of FILES) {
      const imported = new Set<string>();
      for (const m of f.text.matchAll(/import\s*\{([^}]*)\}\s*from/g)) {
        for (const part of m[1]!.split(',')) {
          const name = part.replace(/\btype\b/g, '').trim().split(/\s+as\s+/).pop();
          if (name) imported.add(name);
        }
      }
      const { fns, vars } = topLevelDecls(f.text);
      for (const n of [...fns, ...vars]) if (imported.has(n)) shadowed.push(`${f.path}:${n}`);
    }
    expect(shadowed).toEqual([]);
  });

  it('书架侧已改名为 purgeShelfTrash / emptyShelfTrash；章节侧保留 purgeTrash / emptyTrash（用 import 的纯函数）', () => {
    expect((code.match(/function purgeTrashEntry\(/g) ?? []).length).toBe(0);
    expect((code.match(/function emptyTrash\(/g) ?? []).length).toBe(1);
    expect((code.match(/function purgeTrash\(/g) ?? []).length).toBe(1);
    expect((code.match(/function purgeShelfTrash\(/g) ?? []).length).toBe(1);
    expect((code.match(/function emptyShelfTrash\(/g) ?? []).length).toBe(1);
    // 章节侧 purge 用 import 的 purgeTrashEntry（状态不再是 undefined）
    expect(code).toContain('state.trash = purgeTrashEntry(state.trash, id);');
    expect(code).toContain('state.trash = clearTrash();');
    // 书架侧按钮（F5 起在 alerts 岛）经 actions 回 app.js 的改名后函数
    expect(code).toContain('trashRestore: function (id) { restoreBook(id); },');
    expect(code).toContain('trashPurge: function (id) { purgeShelfTrash(id); },');
    expect(code).toContain('trashEmpty: function () { emptyShelfTrash(); },');
    expect(code).not.toContain("$('#btnTrashEmptyAll')");
  });
});
