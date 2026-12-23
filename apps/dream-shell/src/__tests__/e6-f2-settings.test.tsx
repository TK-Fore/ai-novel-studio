// @vitest-environment jsdom
/**
 * F2 设置 / 主题 / 正文字号（#10 首批 5 触发器 + #13 themeGrid + #14/#15 settings 3 开关）行为断言。
 *
 * 覆盖面：
 *  - 5 个 tooltip 触发器（themeBtn / sbTheme / fsDec / fsVal / fsInc）：首个 400ms（fake timers）、
 *    组内相邻 0ms（偏差 6 正面断言）、focus 即出、aria-describedby 落真按钮、hover:none 门控；
 *  - #themeGrid → ToggleGroup：aria-pressed 原语代管、选中态 --brand 系（W11，禁 --ai）；
 *  - settings 3 开关 → SwitchRow：aria-label 照搬、.ui-switch 类、整行不点（#15）、
 *    kit.css pointer:coarse 命中区 ≥44×44（#14，皮仍 38×22）；
 *  - 桥语义：theme-store 写 <html data-theme> + localStorage；字号 --editor-fs / computed 回落；
 *    opts-bridge 与 state.exportOpts 同引用（不是第二份状态）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, installDomStubs, screen, waitFor } from '../ui/test-utils';
import { mountSettings } from '../ui/features/settings/SettingsIsland';
import { getTheme, initTheme, setTheme, subscribeTheme, THEME_LIST, themeInfo, toggleTheme } from '../ui/features/settings/theme-store';
import { applyFs, currentFs, FS_DEFAULT, FS_MAX, FS_MIN, getFsSnapshot, initFs, setFs, setFsProse, subscribeFs } from '../ui/features/settings/font-size';
import { bindExportOpts, getOptsSnapshot, parseOptsSnapshot, setExportOpt, type ExportOpts } from '../ui/features/settings/opts-bridge';
import { TOOLTIP_DELAY_MS } from '../ui/kit/react/Tooltip';

// ⚠ 同 e6-kit-react：jsdom 下 import.meta.url 是 http://localhost → fs 直读用 cwd 相对路径。
const kitCss = readFileSync('apps/dream-shell/src/ui/kit/kit.css', 'utf8');

installDomStubs();

/** 按 index.html 的 .rd-slot 占位（F2 后这 7 个 spot 由岛 portal 填充）。 */
function buildSlots(): void {
  document.body.innerHTML = `
    <span class="rd-slot" id="slotThemeBtn"></span>
    <span class="rd-slot" id="slotSbTheme"></span>
    <span class="rd-slot" id="slotFsDec"></span>
    <span class="rd-slot" id="slotFsVal"></span>
    <span class="rd-slot" id="slotFsInc"></span>
    <span class="rd-slot" id="slotThemeGrid"></span>
    <div class="opts"><span class="rd-slot" id="slotSettingsOpts"></span></div>
    <div id="reactSettings" hidden></div>
  `;
}

/** jsdom 的 matchMedia 默认不存在（installDomStubs 不补）—— 测试自己给一个可控的。 */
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

let root: Root | null = null;

function mount(): void {
  act(() => {
    root = mountSettings(document.getElementById('reactSettings'));
  });
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.style.removeProperty('--editor-fs');
  stubHover(true);
  buildSlots();
  initTheme();
  initFs();
  mount();
});

afterEach(() => {
  cleanup();
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** 在 .rd-slot 里按 id 找 React 渲染出来的真按钮。 */
function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} 未被 portal 渲染`);
  return el;
}

describe('F2 · tooltip 首批 5 触发器（#10）', () => {
  it('5 个触发器都在真按钮上（id/class/aria-label 照搬），且都不带原生 title', () => {
    for (const id of ['themeBtn', 'sbTheme', 'fsDec', 'fsVal', 'fsInc']) {
      const el = byId(id);
      expect(el.tagName, id).toBe('BUTTON');
      expect(el.hasAttribute('title'), `${id} 不许有原生 title`).toBe(false);
    }
    expect(byId('themeBtn').getAttribute('aria-label')).toBe(`切换主题（当前：${themeInfo('graphite').name}）`);
    expect(byId('fsDec').getAttribute('aria-label')).toBe('减小正文字号');
    expect(byId('fsVal').getAttribute('aria-label')).toBe('恢复默认字号');
    expect(byId('fsInc').getAttribute('aria-label')).toBe('增大正文字号');
    // sbTheme 的无障碍名来自按钮文字（旧 markup 也没 aria-label）
    expect(byId('sbTheme').textContent).toBe(themeInfo(getTheme()).name);
  });

  it('首个 400ms（fake timers）；focus 即出；aria-describedby 指向真按钮', () => {
    vi.useFakeTimers();
    try {
      const btn = byId('themeBtn');
      // 原语 hover 走 restMs 路径（TooltipTrigger 传 move:false → mousemove 由 Trigger 的
      // onMouseMove 处理）：mouseenter 开计时，mousemove 触发「静止 400ms 才开」。
      act(() => {
        fireEvent.mouseEnter(btn);
      });
      act(() => {
        fireEvent.mouseMove(btn, { movementX: 5, movementY: 5 });
      });
      // 到 399ms 还没出
      act(() => {
        vi.advanceTimersByTime(TOOLTIP_DELAY_MS - 1);
      });
      expect(document.querySelector('.ui-tooltip-popup')).toBeNull();
      // flush 定时器（含原语 transition 的 rAF tick；全部在 act 内跑，不产生 act 告警）
      act(() => {
        vi.advanceTimersByTime(1 + 64);
      });
      const popup = document.querySelector('.ui-tooltip-popup');
      if (!popup) throw new Error('tooltip popup 未出现');
      expect(popup.textContent).toContain(themeInfo(getTheme()).name);

      // aria-describedby 写在**真按钮**上，指向的 popup 带 role="tooltip" 且 id 对上
      // （原语 1.10.0 不给 tooltip 写 aria-describedby / role，我们在 TipButton 里补，保旧 title 的描述语义）
      const described = btn.getAttribute('aria-describedby');
      expect(described).toBeTruthy();
      const tipNode = document.getElementById(described!);
      expect(tipNode).toBeTruthy();
      expect(tipNode!.getAttribute('role')).toBe('tooltip');
      expect(tipNode).toBe(popup);
    } finally {
      vi.useRealTimers();
    }
  });

  it('focus 即出（不等 400ms）', async () => {
    const btn = byId('fsInc');
    act(() => {
      fireEvent.focus(btn);
    });
    const popup = await vi.waitFor(() => {
      const p = document.querySelector('.ui-tooltip-popup');
      if (!p) throw new Error('focus 后 tooltip popup 未出现');
      return p;
    });
    expect(popup.textContent).toBe('增大字号');
  });

  it('偏差 6 正面断言：组内相邻 tooltip 即时开（0ms）—— 同 Provider 组，第二个不等 400ms', () => {
    vi.useFakeTimers();
    try {
      const first = byId('themeBtn');
      // 首个必须走 restMs 路径（mouseenter + mousemove），400ms 后才开
      act(() => {
        fireEvent.mouseEnter(first);
      });
      act(() => {
        fireEvent.mouseMove(first, { movementX: 5, movementY: 5 });
      });
      act(() => {
        vi.advanceTimersByTime(TOOLTIP_DELAY_MS + 64);
      });
      expect(document.querySelector('.ui-tooltip-popup')).toBeTruthy();
      // 关掉首个（mouseLeave），组内仍活跃（Provider timeout 默认 400ms 窗口内）
      act(() => {
        fireEvent.mouseLeave(first);
      });
      act(() => {
        vi.advanceTimersByTime(10);
      });
      const second = byId('fsDec');
      // 第二个不等 400ms：group.current 为真 → getOpenDelay()=0 → mouseenter 直接开
      act(() => {
        fireEvent.mouseEnter(second);
      });
      // 0ms 就应开：不 advance 到 400ms，只刷掉同步/微任务（用 advanceTimersByTime(0) 冲一下 rAF）
      act(() => {
        vi.advanceTimersByTime(0);
      });
      const popup = document.querySelector('.ui-tooltip-popup');
      if (!popup) throw new Error('组内相邻未即时打开（偏差 6）');
      expect(popup.textContent).toBe('减小字号');
    } finally {
      vi.useRealTimers();
    }
  });

  it('hover:none（matchMedia 不匹配）→ 不渲染 Tooltip，按钮仍可点（手机不出现）', async () => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = '';
    stubHover(false);
    buildSlots();
    mount();

    const btn = byId('themeBtn');
    expect(btn.tagName).toBe('BUTTON');
    // 不挂 aria-describedby（没有 Tooltip 包裹）
    expect(btn.getAttribute('aria-describedby')).toBeNull();
    act(() => {
      fireEvent.mouseEnter(btn);
    });
    act(() => {
      fireEvent.mouseMove(btn, { movementX: 5, movementY: 5 });
    });
    expect(document.querySelector('.ui-tooltip-popup')).toBeNull();
    // 点了仍照常切主题
    const before = getTheme();
    act(() => {
      fireEvent.click(btn);
    });
    expect(getTheme()).not.toBe(before);
  });

  it('字号边界：fsDec@FS_MIN / fsInc@FS_MAX 的 button 真的 disabled（原语 disabled prop 不落 DOM，要走 render）', () => {
    act(() => {
      setFs(FS_MIN);
    });
    const dec = byId('fsDec');
    expect(dec.tagName).toBe('BUTTON');
    expect(dec.hasAttribute('disabled')).toBe(true);
    expect(dec.getAttribute('aria-disabled')).not.toBe('false');
    // 点了不动（disabled 真生效）
    act(() => {
      fireEvent.click(dec);
    });
    expect(currentFs()).toBe(FS_MIN);
    expect(byId('fsInc').hasAttribute('disabled')).toBe(false);

    act(() => {
      setFs(FS_MAX);
    });
    const inc = byId('fsInc');
    expect(inc.hasAttribute('disabled')).toBe(true);
    act(() => {
      fireEvent.click(inc);
    });
    expect(currentFs()).toBe(FS_MAX);
    expect(byId('fsDec').hasAttribute('disabled')).toBe(false);
  });
});

describe('F2 · #themeGrid → ToggleGroup（#13 / W11）', () => {
  it('5 张卡都在，aria-pressed 原语代管：点另一张 → 选中态互换且写 <html data-theme>', () => {
    const grid = byId('themeGrid');
    expect(grid.getAttribute('role')).toBe('group');
    const cards = Array.from(grid.querySelectorAll('.theme-card'));
    expect(cards.length).toBe(THEME_LIST.length);
    expect(cards.map((c) => c.getAttribute('data-theme-opt'))).toEqual(THEME_LIST.map((t) => t.id));

    const graphite = cards[0]!;
    const paper = cards.find((c) => c.getAttribute('data-theme-opt') === 'paper')!;
    expect(graphite.getAttribute('aria-pressed')).toBe('true');
    expect(paper.getAttribute('aria-pressed')).toBe('false');

    act(() => {
      fireEvent.click(paper);
    });
    expect(paper.getAttribute('aria-pressed')).toBe('true');
    expect(graphite.getAttribute('aria-pressed')).toBe('false');
    expect(document.documentElement.getAttribute('data-theme')).toBe('paper');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(localStorage.getItem('ai-novel-studio:theme')).toBe('paper');
  });

  it('W11：选中态配色走 --brand 系（kit.css 的 .ui-toggle[data-pressed]），不许 --ai', () => {
    const rule = kitCss.match(/\.ui-toggle\[data-pressed\]\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('var(--brand');
    expect(rule).not.toMatch(/--ai\b/);
  });

  it('themeInfo 别名：dark→graphite / light→paper；未知回落第一套', () => {
    expect(themeInfo('dark').id).toBe('graphite');
    expect(themeInfo('light').id).toBe('paper');
    expect(themeInfo('不存在').id).toBe('graphite');
  });

  it('toggleTheme：明 ↔ 暗，各回最近用过的那套；subscribe 收到变更', () => {
    const seen: string[] = [];
    const unsub = subscribeTheme(() => seen.push(getTheme()));
    act(() => {
      setTheme('day');
      setTheme('contrast');
      toggleTheme(); // contrast(dark) → last light = day
    });
    expect(getTheme()).toBe('day');
    act(() => {
      toggleTheme(); // day(light) → last dark = contrast
    });
    expect(getTheme()).toBe('contrast');
    unsub();
    expect(seen).toEqual(['day', 'contrast', 'day', 'contrast']);
  });
});

describe('F2 · settings 3 开关 → SwitchRow（#14 / #15）', () => {
  it('3 行 .opt-row + .ui-switch；aria-label 照搬；点开关改同一份 exportOpts', () => {
    const opts: ExportOpts = { indent: true, blank: true, skipEmpty: true };
    const changed = vi.fn();
    act(() => {
      bindExportOpts(opts, changed);
    });
    act(() => {
      root?.unmount();
    });
    root = null;
    mount();

    const row = document.querySelector('#slotSettingsOpts .opt-row')!;
    const sw = row.querySelector('.ui-switch')!;
    expect(sw.getAttribute('role')).toBe('switch');
    expect(sw.getAttribute('aria-label')).toBe('首行缩进 2 字符');
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(document.querySelectorAll('#slotSettingsOpts .opt-row').length).toBe(3);

    act(() => {
      fireEvent.click(sw);
    });
    expect(opts.indent).toBe(false); // 同引用（不是第二份状态）
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(parseOptsSnapshot(getOptsSnapshot()).indent).toBe(false);
  });

  it('#15：整行不可点 —— 点 .t 标题不改状态（只有开关本体可点）', () => {
    const opts: ExportOpts = { indent: true, blank: true, skipEmpty: true };
    act(() => {
      bindExportOpts(opts, null);
    });
    act(() => {
      root?.unmount();
    });
    root = null;
    mount();
    const title = screen.getByText('段与段之间空一行');
    act(() => {
      fireEvent.click(title);
    });
    expect(opts.blank).toBe(true);
    act(() => {
      fireEvent.click(screen.getByText('导出文本里两段之间多留一个空行'));
    });
    expect(opts.blank).toBe(true);
  });

  it('#14：kit.css 的 .ui-switch 皮仍 38×22，pointer:coarse 命中区 ≥44×44（::after 扩展）', () => {
    const base = kitCss.match(/\.ui-switch\s*\{[^}]*\}/)?.[0] ?? '';
    expect(base).toContain('width: 38px');
    expect(base).toContain('height: 22px');
    expect(base).toContain('position: relative');
    const coarse = kitCss.match(/@media \(pointer: coarse\)\s*\{[^}]*\.ui-switch::after\s*\{[^}]*\}/)?.[0] ?? '';
    expect(coarse).not.toBe('');
    // 38 + 3 + 3 = 44 宽；22 + 11 + 11 = 44 高
    expect(coarse).toContain('inset: -11px -3px');
  });

  it('setExportOpt 改值 → 快照变化（原始值，非对象）', () => {
    const opts: ExportOpts = { indent: true, blank: true, skipEmpty: true };
    act(() => {
      bindExportOpts(opts, null);
    });
    const before = getOptsSnapshot();
    act(() => {
      setExportOpt('skipEmpty', false);
    });
    expect(opts.skipEmpty).toBe(false);
    expect(getOptsSnapshot()).not.toBe(before);
    expect(getOptsSnapshot()).toBe('110');
  });
});

describe('F2 · 字号桥（--editor-fs 语义）', () => {
  it('setFs 夹到 [12, 28] 并吸 0.5 步长；写 --editor-fs 与 localStorage；边界 disabled', () => {
    act(() => {
      setFs(100);
    });
    expect(currentFs()).toBe(FS_MAX);
    expect(document.documentElement.style.getPropertyValue('--editor-fs')).toBe('28px');
    expect(localStorage.getItem('ai-novel-studio:editor-font-size')).toBe('28');
    expect(getFsSnapshot().canInc).toBe(false);

    act(() => {
      setFs(0);
    });
    expect(currentFs()).toBe(FS_MIN);
    expect(document.documentElement.style.getPropertyValue('--editor-fs')).toBe('12px');
    expect(getFsSnapshot().canDec).toBe(false);

    act(() => {
      setFs(17.3); // → 17.5
    });
    expect(currentFs()).toBe(17.5);
    expect(getFsSnapshot().value).toBe('17.5');
  });

  it('editorFs 为 null 时 currentFs 回落 getComputedStyle(prose).fontSize（语义保住）', () => {
    const prose = document.createElement('div');
    prose.id = 'prose';
    prose.style.fontSize = '17.5px';
    document.body.appendChild(prose);
    setFsProse(prose);
    // 没有显式值（没 setFs / localStorage 空）→ 读 computed
    localStorage.removeItem('ai-novel-studio:editor-font-size');
    act(() => {
      root?.unmount();
    });
    root = null;
    applyFs();
    // 没写过 --editor-fs
    expect(document.documentElement.style.getPropertyValue('--editor-fs')).toBe('');
    expect(currentFs()).toBe(FS_DEFAULT); // jsdom 不给 computed font-size → 回落默认
    const seen: string[] = [];
    const unsub = subscribeFs(() => seen.push(getFsSnapshot().value));
    setFs(19);
    unsub();
    expect(seen.length).toBeGreaterThan(0);
    prose.remove();
    setFsProse(null);
  });
});

describe('F2 · 顶栏 / 状态条按钮接的是同一份状态', () => {
  it('点 #themeBtn 切明暗，sbTheme 文本和主题卡选中态一起变（同一 store）', () => {
    expect(byId('sbTheme').textContent).toBe('石墨靛');
    act(() => {
      fireEvent.click(byId('themeBtn'));
    });
    const after = getTheme();
    expect(after).toBe('paper'); // 无记忆时 dark → paper
    expect(byId('sbTheme').textContent).toBe(themeInfo('paper').name);
    const paperCard = document.querySelector('#themeGrid .theme-card[data-theme-opt="paper"]')!;
    expect(paperCard.getAttribute('aria-pressed')).toBe('true');
  });

  it('点 #fsInc 变大、点 #fsVal 恢复默认（走 toast 桥，不抛）', async () => {
    const base = currentFs();
    act(() => {
      fireEvent.click(byId('fsInc'));
    });
    expect(currentFs()).toBe(base + 0.5);
    expect(byId('fsVal').textContent).toBe(String(base + 0.5));
    expect(document.documentElement.style.getPropertyValue('--editor-fs')).toBe(`${base + 0.5}px`);

    act(() => {
      fireEvent.click(byId('fsVal'));
    });
    // resetFs → editorFs=null → 没显式值就不再写 --editor-fs，computed 回落默认
    expect(currentFs()).toBe(FS_DEFAULT);
    expect(document.documentElement.style.getPropertyValue('--editor-fs')).toBe('');
    expect(byId('fsVal').textContent).toBe(String(FS_DEFAULT));
    // 边界：FS_DEFAULT 之上能减能加
    expect(byId('fsDec').hasAttribute('disabled')).toBe(false);
    expect(byId('fsInc').hasAttribute('disabled')).toBe(false);
  });
});
