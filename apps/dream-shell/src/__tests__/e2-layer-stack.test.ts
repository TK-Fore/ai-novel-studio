/**
 * E2 硬验收 2：Esc 唯一权威 = `layerStack.closeTop()`。
 *
 * 打表：
 *  - prio 表精确等于 M4（现网 2706 行那条 if 链的实况 + F9 两个书架侧菜单守卫层），一个都不许漂；
 *  - closeTop 按 prio 关（不是 LIFO）；同 prio 后开的先关；
 *  - pushHistory 会 pushState + 只在「最后一个历史层」被关时 history.back()；
 *  - 自己 back 引起的 popstate 被 skipPop 吃掉；
 *  - 系统返回键（popstate）关「最后一个历史层」；
 *  - close 幂等、closeTop 先摘栈再回调（回调里再 close(name) 是空操作）；
 *  - onOpenChange 的 reason = push / close / esc / pop。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { stripCode } from '../../../../scripts/check-arch.mjs';
import {
  LAYER_PRIORITY,
  createLayerStack,
  type LayerChangeReason,
} from '../ui/services/layer-stack.js';
import { fakeHistory } from './e2-fakes.js';
import { blankComments } from './e2-source.js';

const APP_JS = readFileSync(new URL('../shell/app.js', import.meta.url), 'utf8');

describe('LAYER_PRIORITY · M4 契约表（改这里 = 改 Esc 行为，必须同步测试）', () => {
  it('13 个层的 prio 精确等于规格值（F9：+ cardMenu 105 / picker 104）', () => {
    expect(LAYER_PRIORITY).toEqual({
      xmore: 110,
      cardMenu: 105,
      picker: 104,
      sheet: 100,
      trash: 90,
      log: 80,
      export: 70,
      settings: 60,
      cand: 50,
      side: 40,
      ghost: 30,
      sel: 20,
      dream: 10,
    });
  });

  it('prio 两两不相等（同 prio 只能靠 seq 兜底，不该出现）', () => {
    const vals = Object.values(LAYER_PRIORITY);
    expect(new Set(vals).size).toBe(vals.length);
  });

  it('xmore 最高、dream 最低（Esc 链的两端）', () => {
    const entries = Object.entries(LAYER_PRIORITY).sort((a, b) => b[1] - a[1]);
    expect(entries[0]?.[0]).toBe('xmore');
    expect(entries[entries.length - 1]?.[0]).toBe('dream');
  });
});

describe('closeTop · 按 prio 关（不是 LIFO）', () => {
  it('空栈返回 null，不抛', () => {
    const s = createLayerStack({ history: null });
    expect(s.closeTop()).toBeNull();
  });

  it('一次只关一层，返回层名，并真的调它的 close 回调', () => {
    const s = createLayerStack({ history: fakeHistory() });
    let closed = 0;
    s.pushHistory('settings', () => {
      closed += 1;
    });
    expect(s.closeTop()).toBe('settings');
    expect(closed).toBe(1);
    expect(s.size()).toBe(0);
  });

  it('先开低 prio、后开高 prio：Esc 关高的那层（不是后开的那层）', () => {
    const s = createLayerStack({ history: null });
    const order: string[] = [];
    s.pushHistory('dream', () => order.push('dream')); // 10
    s.pushHistory('settings', () => order.push('settings')); // 60
    s.pushHistory('ghost', () => order.push('ghost')); // 30（守卫层）
    expect(s.top()).toBe('settings');
    s.closeTop();
    s.closeTop();
    s.closeTop();
    expect(order).toEqual(['settings', 'ghost', 'dream']);
  });

  it('全 13 层都在栈里 → closeTop 的顺序 = prio 降序', () => {
    const s = createLayerStack({ history: null });
    const order: string[] = [];
    const names = Object.keys(LAYER_PRIORITY) as Array<keyof typeof LAYER_PRIORITY>;
    for (const n of names) s.pushGuard(n, () => order.push(n));
    while (s.size() > 0) s.closeTop();
    expect(order).toEqual([...names].sort((a, b) => LAYER_PRIORITY[b] - LAYER_PRIORITY[a]));
  });

  it('同 prio 时后开的先关（注入小表验证 seq 生效）', () => {
    const s = createLayerStack({ history: null, priority: { a: 5, b: 5, c: 9 } });
    const order: string[] = [];
    s.pushGuard('a', () => order.push('a'));
    s.pushGuard('b', () => order.push('b'));
    s.pushGuard('c', () => order.push('c'));
    s.closeTop();
    s.closeTop();
    s.closeTop();
    expect(order).toEqual(['c', 'b', 'a']);
  });

  it('names() 按 Esc 顺序返回（先关 → 后关）', () => {
    const s = createLayerStack({ history: null });
    s.pushGuard('dream', () => {});
    s.pushGuard('xmore', () => {});
    s.pushGuard('ghost', () => {});
    expect(s.names()).toEqual(['xmore', 'ghost', 'dream']);
  });

  it('closeTop 先摘栈再回调：回调里再调 close(name) 是空操作', () => {
    const s = createLayerStack({ history: null });
    const hist = fakeHistory();
    const s2 = createLayerStack({ history: hist });
    let reentrant = 'unset';
    s2.pushHistory('export', () => {
      // 回调里再摘自己：应当返回 false（栈里已经没有了），且不再多退一条历史
      reentrant = String(s2.close('export'));
    });
    s2.closeTop();
    expect(reentrant).toBe('false');
    expect(s2.size()).toBe(0);
    expect(hist.backs).toBe(1);
    void s;
  });
});

describe('pushHistory · 历史记录', () => {
  it('pushHistory 会 pushState 一条，state 里带层名', () => {
    const hist = fakeHistory();
    const s = createLayerStack({ history: hist });
    s.pushHistory('export', () => {});
    expect(hist.pushed).toEqual([{ layer: 'export' }]);
    expect(hist.backs).toBe(0);
  });

  it('pushGuard 不碰历史（守卫层：xmore / ghost / sel）', () => {
    const hist = fakeHistory();
    const s = createLayerStack({ history: hist });
    s.pushGuard('xmore', () => {});
    expect(hist.pushed).toEqual([]);
    expect(s.size()).toBe(1);
  });

  it('pushState 抛错（隐私/配额）不拦住浮层本身', () => {
    const hist = fakeHistory();
    hist.failPush = true;
    const s = createLayerStack({ history: hist });
    s.pushHistory('settings', () => {});
    expect(s.isOpen('settings')).toBe(true);
    expect(hist.pushed).toEqual([]);
  });

  it('没有 history（null）也能用：不抛、不 back', () => {
    const s = createLayerStack({ history: null });
    s.pushHistory('trash', () => {});
    expect(s.size()).toBe(1);
    expect(s.close('trash')).toBe(true);
    expect(s.size()).toBe(0);
  });

  it('关「不是最后一个历史层」的层：不调 history.back()（与旧 wasTop 语义一致）', () => {
    const hist = fakeHistory();
    const s = createLayerStack({ history: hist });
    s.pushHistory('side', () => {});
    s.pushHistory('export', () => {});
    // 关 side（不是最后一个历史层）→ 历史不动
    s.close('side');
    expect(hist.backs).toBe(0);
    // 关 export（现在它是最后一个）→ 回退一条
    s.close('export');
    expect(hist.backs).toBe(1);
  });

  it('最后一个历史层的判定看「入栈顺序」而不是数组位置（守卫层夹在中间也算）', () => {
    const hist = fakeHistory();
    const s = createLayerStack({ history: hist });
    s.pushHistory('settings', () => {});
    s.pushGuard('ghost', () => {});
    s.pushHistory('export', () => {});
    s.pushGuard('sel', () => {});
    s.close('export');
    expect(hist.backs).toBe(1);
    // settings 仍不是最后（export 已摘） → 它现在成了唯一历史层，关它才 back
    s.close('settings');
    expect(hist.backs).toBe(2);
  });
});

describe('handlePopState · 系统返回键', () => {
  it('关掉最后一个历史层（并调它的 close 回调）', () => {
    const hist = fakeHistory();
    const s = createLayerStack({ history: hist });
    let closed = 0;
    s.pushHistory('export', () => {
      closed += 1;
    });
    s.handlePopState();
    expect(closed).toBe(1);
    expect(s.size()).toBe(0);
  });

  it('自己 back 引出的 popstate 被 skipPop 吃掉（不重复关层）', () => {
    const hist = fakeHistory();
    const s = createLayerStack({ history: hist });
    let a = 0;
    let b = 0;
    s.pushHistory('settings', () => {
      a += 1;
    });
    s.pushHistory('export', () => {
      b += 1;
    });
    s.close('export'); // 内部 history.back() → skipPop 1
    expect(hist.backs).toBe(1);
    s.handlePopState(); // 这次 popstate 是自己造成的
    expect(a).toBe(0);
    expect(b).toBe(0);
    expect(s.isOpen('settings')).toBe(true);
    // 再按一次系统返回键 → 这次是真的用户操作
    s.handlePopState();
    expect(a).toBe(1);
  });

  it('空栈上的 popstate 是无操作（不抛）', () => {
    const s = createLayerStack({ history: fakeHistory() });
    expect(() => s.handlePopState()).not.toThrow();
  });

  it('只有守卫层（无历史）时 popstate 不关它们', () => {
    const s = createLayerStack({ history: fakeHistory() });
    let closed = 0;
    s.pushGuard('xmore', () => {
      closed += 1;
    });
    s.handlePopState();
    expect(closed).toBe(0);
    expect(s.isOpen('xmore')).toBe(true);
  });

  it('skipPop 在 history.back() 抛错时会回滚（不会吃掉下一次真 popstate）', () => {
    const hist = fakeHistory();
    hist.backThrows = true;
    const s = createLayerStack({ history: hist });
    s.pushHistory('export', () => {});
    expect(() => s.close('export')).not.toThrow();
    hist.backThrows = false;
    // skipPop 已被回滚 → 这一次 popstate 应该真的关掉剩下的层
    let closed = 0;
    s.pushHistory('settings', () => {
      closed += 1;
    });
    s.handlePopState();
    expect(closed).toBe(1);
  });
});

describe('close · 幂等与返回值', () => {
  it('摘到返回 true，摘不到返回 false；重复摘永远 false', () => {
    const s = createLayerStack({ history: null });
    s.pushGuard('sel', () => {});
    expect(s.close('sel')).toBe(true);
    expect(s.close('sel')).toBe(false);
    expect(s.close('not-there')).toBe(false);
  });

  it('close 不调该层的 close 回调（回调只由 Esc / popstate 触发）', () => {
    const s = createLayerStack({ history: null });
    let closed = 0;
    s.pushGuard('ghost', () => {
      closed += 1;
    });
    s.close('ghost');
    expect(closed).toBe(0);
  });

  it('同名层重复 push：close 摘的是最后一个（后进先出），前面那个还在', () => {
    const s = createLayerStack({ history: null });
    s.pushGuard('sel', () => {});
    s.pushGuard('sel', () => {});
    expect(s.size()).toBe(2);
    s.close('sel');
    expect(s.size()).toBe(1);
    expect(s.isOpen('sel')).toBe(true);
  });

  it('isOpen 按名字查', () => {
    const s = createLayerStack({ history: null });
    expect(s.isOpen('sheet')).toBe(false);
    s.pushHistory('sheet', () => {});
    expect(s.isOpen('sheet')).toBe(true);
    expect(s.isOpen('export')).toBe(false);
  });
});

describe('onOpenChange · 订阅与 reason', () => {
  it('push / close / esc / pop 四种 reason 都发出', () => {
    const hist = fakeHistory();
    const s = createLayerStack({ history: hist });
    const events: Array<{ reason: LayerChangeReason; name: string }> = [];
    s.onOpenChange((ev) => events.push({ reason: ev.reason, name: ev.name }));
    s.pushHistory('settings', () => {}); // push
    s.close('settings'); // close（它是最后一个历史层 → 内部 back()，skipPop +1）
    s.handlePopState(); // 这一次是上面 back() 的回声：被 skipPop 吃掉，不发事件
    s.pushHistory('export', () => {}); // push
    s.handlePopState(); // 真的系统返回键 → pop
    s.pushHistory('log', () => {}); // push
    s.closeTop(); // esc
    expect(events).toEqual([
      { reason: 'push', name: 'settings' },
      { reason: 'close', name: 'settings' },
      { reason: 'push', name: 'export' },
      { reason: 'pop', name: 'export' },
      { reason: 'push', name: 'log' },
      { reason: 'esc', name: 'log' },
    ]);
  });

  it('事件里的 open 是「变化之后」还开着的层，按 Esc 顺序', () => {
    const s = createLayerStack({ history: null });
    const opens: string[][] = [];
    s.onOpenChange((ev) => opens.push(ev.open));
    s.pushGuard('dream', () => {});
    s.pushGuard('xmore', () => {});
    s.pushGuard('ghost', () => {});
    s.closeTop();
    expect(opens).toEqual([['dream'], ['xmore', 'dream'], ['xmore', 'ghost', 'dream'], ['ghost', 'dream']]);
  });

  it('取消订阅后不再收到事件', () => {
    const s = createLayerStack({ history: null });
    let n = 0;
    const off = s.onOpenChange(() => {
      n += 1;
    });
    s.pushGuard('sel', () => {});
    expect(n).toBe(1);
    off();
    s.pushGuard('ghost', () => {});
    expect(n).toBe(1);
  });

  it('订阅者抛错不影响其他订阅者，也不影响 closeTop 收尾', () => {
    const s = createLayerStack({ history: null });
    let closed = 0;
    const seen: string[] = [];
    s.onOpenChange((ev) => seen.push(`a:${ev.reason}`));
    s.onOpenChange(() => {
      throw new Error('订阅者的锅');
    });
    s.onOpenChange((ev) => seen.push(`c:${ev.reason}`));
    s.pushGuard('sel', () => {
      closed += 1;
    });
    seen.length = 0;
    expect(() => s.closeTop()).not.toThrow();
    expect(closed).toBe(1);
    // 抛错的那个排中间：它后面的订阅者仍然收到事件
    expect(seen).toEqual(['a:esc', 'c:esc']);
  });
});

describe('reset', () => {
  it('清空所有层与 skipPop，seq 归零', () => {
    const hist = fakeHistory();
    const s = createLayerStack({ history: hist });
    s.pushHistory('export', () => {});
    s.reset();
    expect(s.size()).toBe(0);
    expect(s.names()).toEqual([]);
    expect(s.top()).toBeNull();
    // reset 后再 push：仍能从 0 起算（seq 归零）
    s.pushHistory('log', () => {});
    expect(s.size()).toBe(1);
  });
});

describe('app.js 接线（静态断言）', () => {
  // 只剥注释、保留字符串：断言里要带 `'cand'` / `'export'` 这类字面量
  const code = blankComments(APP_JS);
  // 注释 + 字符串都剥：用来断言「标识符字样不存在」（注释里写过 closeTop 的说明，不能误命中）
  const bare = stripCode(APP_JS);

  it('Esc 的 11 条 if 链已删：全局 keydown 里 Esc 只调一次 closeTop()', () => {
    expect((bare.match(/layerStack\.closeTop\(\)/g) ?? []).length).toBe(1);
  });

  it('全局 keydown 的 Esc 分支只剩 closeTop() 一句（11 个旧条件都不在了）', () => {
    const i = code.indexOf("if (e.key === 'Escape') {");
    expect(i).toBeGreaterThan(0);
    // 取全局那处（含 closeTop 的那一段）
    let at = i;
    let seg = '';
    for (let guard = 0; guard < 8 && at >= 0; guard++) {
      const end = code.indexOf('\n    }', at);
      seg = code.slice(at, end);
      if (seg.includes('layerStack.closeTop();')) break;
      at = code.indexOf("if (e.key === 'Escape') {", at + 1);
    }
    expect(seg).toContain('layerStack.closeTop();');
    // 剥掉注释后的**有效行**只有三行：if / closeTop / return
    const lines = seg
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    expect(lines).toEqual(["if (e.key === 'Escape') {", 'layerStack.closeTop();', 'return;']);
    for (const cond of ['xMoreOpen', 'actionSheet', 'trashModal', 'exportModal', 'settingsModal', 'sidebar', 'selToolbar', 'dream', 'drawer']) {
      expect(seg, `Esc 分支里不该再有 ${cond}`).not.toContain(cond);
    }
  });

  it('pushLayer 改成委托 layerStack.pushHistory（不再自己动 history）', () => {
    expect(code).toContain('function pushLayer(name, closeFn) { layerStack.pushHistory(name, closeFn); }');
    expect(code).not.toContain('history.pushState({ layer: name }');
    expect(code).not.toContain('var layerStack = []');
  });

  it('popstate 只交给 layerStack.handlePopState（旧的 skipPop 闭包已删）', () => {
    expect(code).toContain('layerStack.handlePopState()');
    expect(bare).not.toMatch(/\bskipPop\b/);
    expect(bare).not.toMatch(/\bfloatRaf\b/);
  });

  it('各层登记/注销成对出现（手写历史层 + 守卫层；sheet/settings 与 trash/log/export/cand 一样走 DialogHost）', () => {
    for (const name of ['side', 'dream']) {
      expect(code, `pushLayer(${name})`).toContain(`pushLayer('${name}'`);
      expect(code, `closeLayer(${name})`).toContain(`closeLayer('${name}')`);
    }
    // F12：settings 不再手写 pushLayer/closeLayer —— 走 DialogHost（createReactDialogHost(layerStack) + layer:'settings'）
    expect(code).toContain("id: 'settings'");
    expect(code).toContain("layer: 'settings'");
    expect(code).toContain('var settingsHost = createReactDialogHost(layerStack);');
    expect(code).not.toContain("pushLayer('settings'");
    expect(code).not.toContain("closeLayer('settings')");
    // F11：cand 不再手写 pushLayer/closeLayer —— 走 DialogHost（createReactDialogHost(layerStack) + layer:'cand'）
    expect(code).toContain("id: 'cand'");
    expect(code).toContain("layer: 'cand'");
    expect(code).toContain('var candHost = createReactDialogHost(layerStack);');
    expect(code).not.toContain("pushLayer('cand'");
    expect(code).not.toContain("closeLayer('cand')");
    // F10：sel 走 MenuHost 守卫层（createReactMenuHost(layerStack) + layer:'sel'）；ghost 仍手写 pushGuard/close
    expect(code).toContain('pushGuard(\'ghost\'');
    expect(code).toContain("layerStack.close('ghost')");
    expect(code).toContain("layer: 'sel'");
    // F6：xmore 不再手写 pushGuard/close —— 走 MenuHost 守卫层（createReactMenuHost(layerStack) + layer:'xmore'）
    expect(code).toContain('createReactMenuHost(layerStack)');
    expect(code).toContain("layer: 'xmore'");
    // F7：sheet 不再手写 pushLayer/close —— 走 DialogHost（createReactDialogHost(layerStack) + layer:'sheet'）
    expect(code).toContain("layer: 'sheet'");
    expect(code).not.toContain("pushLayer('sheet'");
    // 每个 pushGuard 的层名都在 LAYER_PRIORITY 表里（不然 prio 会查成 0）
    for (const name of ['sel', 'xmore', 'ghost']) {
      expect(Object.keys(LAYER_PRIORITY)).toContain(name);
    }
  });

  it('export 走 DialogHost（layer: export），不再自己 pushLayer/closeLayer', () => {
    expect(code).toContain("layer: 'export'");
    expect(code).toContain('exportDlg.open()');
    expect(code).toContain('exportDlg.closeFromLayer()');
    expect(code).not.toContain("pushLayer('export'");
    expect(code).not.toContain("closeLayer('export')");
    // F3：导出弹层迁 React DialogHost（同一个 layerStack 单例，register 带 layer: 'export'；
    // 行为面「open 推一条历史 / Esc 单层关闭」见 e6-f3-export.test.tsx）
    expect(code).toContain('createReactDialogHost(layerStack)');
    expect(code).not.toContain('createDialogHost(layerStack);\n  var exportDlg');
  });

  it('F4：trash / log 走 DialogHost（layer: trash 90 / log 80），也不再自己 pushLayer/closeLayer', () => {
    for (const name of ['trash', 'log']) {
      expect(code, `layer: '${name}'`).toContain(`layer: '${name}'`);
      expect(code, `${name}Dlg.open()`).toContain(`${name}Dlg.open()`);
      expect(code, `${name}Dlg.closeFromLayer()`).toContain(`${name}Dlg.closeFromLayer()`);
      expect(code, `pushLayer('${name}'`).not.toContain(`pushLayer('${name}'`);
      expect(code, `closeLayer('${name}')`).not.toContain(`closeLayer('${name}')`);
    }
    // host 注册用的是 React 版 DialogHost（与 export 同一个写法），且拿的是同一个单例 layerStack
    expect(code).toContain('trashHost.register({');
    expect(code).toContain('logHost.register({');
    expect(code).toContain('createReactDialogHost(layerStack)');
  });

  it('DialogHost 拿到的就是那个全局单例 layerStack（不是另建一个栈）', () => {
    // F5 起手写版 createDialogHost 已删；React 版（F3 导出 / F4 回收站 + 日志 / F5 alerts 四个）都拿同一个单例
    expect(code).not.toContain('createDialogHost(layerStack)');
    expect(code).toContain('createReactDialogHost(layerStack)');
    expect(code).toContain('var alertsHost = createReactDialogHost(layerStack);');
  });
});