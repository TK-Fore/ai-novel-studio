/**
 * E2 其余四个纯逻辑服务：anchor / undo / viewport / persist。
 *
 * anchor 的期望值都按**旧 app.js 的手写公式**反推（那个公式一字不改搬进了 placeAfter /
 * placeMenu，这里打表把它钉死 —— 改公式 = 用户可见改版，白名单里没有）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ANCHOR_EDGE,
  applyPoint,
  createRafScheduler,
  isInPane,
  placeAfter,
  placeMenu,
  type RectLike,
} from '../ui/services/anchor.js';
import { UNDO_MAX, createUndoStack, undoOnce, type UndoSnapshot } from '../ui/services/undo.js';
import {
  KB_MIN_PX,
  KB_OPEN_PX,
  VIEWPORT_VARS,
  applyViewport,
  computeViewport,
  createViewport,
} from '../ui/services/viewport.js';
import { STORAGE_KEYS, createPersist, defaultStorage, lastThemeKey } from '../ui/services/persist.js';
import { fakeEl, fakeStorage } from './e2-fakes.js';
import { blankComments } from './e2-source.js';

const APP_JS = readFileSync(new URL('../shell/app.js', import.meta.url), 'utf8');

function rect(left: number, top: number, width: number, height: number): RectLike {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

/* ============================ anchor ============================ */

describe('anchor · 常量（现网四个夹边值，原样保留）', () => {
  it('side 10 / vertical 4 / menu 8 / menuGap 6', () => {
    expect(ANCHOR_EDGE).toEqual({ side: 10, vertical: 4, menu: 8, menuGap: 6 });
  });
});

describe('anchor · placeAfter（贴锚点右侧 / 放不下折下方）', () => {
  const pane = rect(0, 0, 800, 600);

  it('放得下：锚点右侧 gap 处、垂直居中，并四舍五入', () => {
    const anchorRect = rect(100, 200, 200, 26);
    // 旧的 placeAfter 就是这个表达式：top = rect.top + (rect.height - h) / 2
    expect(placeAfter(anchorRect, { w: 90, h: 26 }, pane, 8)).toEqual({
      left: Math.round(100 + 200 + 8),
      top: Math.round(200 + (26 - 26) / 2),
    });
  });

  it('垂直居中：锚点高 40、浮标高 26 → top 要抬 7px', () => {
    const r = rect(100, 200, 200, 40);
    const p = placeAfter(r, { w: 90, h: 26 }, pane, 8);
    expect(p.top).toBe(Math.round(200 + (40 - 26) / 2));
  });

  it('右边放不下 → 折到锚点下方（rect.bottom + 4）并右对齐夹回容器', () => {
    const r = rect(700, 200, 90, 26); // right=790，+8+90 超出 pane.right-10
    const p = placeAfter(r, { w: 90, h: 26 }, pane, 8);
    expect(p.left).toBe(Math.round(Math.max(10, 800 - 90 - 10)));
    expect(p.top).toBe(Math.round(200 + 26 + 4));
  });

  it('折下方时 top 太靠底 → 夹回 pane.bottom - h - 4', () => {
    const r = rect(700, 580, 90, 26);
    const p = placeAfter(r, { w: 90, h: 26 }, pane, 8);
    expect(p.top).toBe(Math.round(Math.max(4, 600 - 26 - 4)));
  });

  it('top 越过容器顶 → 夹到 pane.top + 4', () => {
    const r = rect(100, -50, 200, 26);
    const p = placeAfter(r, { w: 90, h: 26 }, pane, 8);
    expect(p.top).toBe(4);
  });

  it('box 尺寸为 0 / 缺失 → 默认 { w: 90, h: 26 }（旧 `offsetWidth || 90` 的口径）', () => {
    const r = rect(100, 200, 200, 26);
    expect(placeAfter(r, { w: 0, h: 0 }, pane, 8)).toEqual(placeAfter(r, { w: 90, h: 26 }, pane, 8));
  });

  it('gap 缺省是 8（pill 的间距）；传 6 时与旧 ghostBar 调用一致', () => {
    const r = rect(100, 200, 200, 26);
    expect(placeAfter(r, { w: 90, h: 26 }, pane)).toEqual(placeAfter(r, { w: 90, h: 26 }, pane, 8));
    expect(placeAfter(r, { w: 90, h: 26 }, pane, 6).left).toBe(306);
  });

  it('rect.height 缺失时按 0 算（不会 NaN）', () => {
    const r: RectLike = { left: 100, top: 200, right: 300, bottom: 226 };
    const p = placeAfter(r, { w: 90, h: 26 }, pane, 8);
    expect(Number.isFinite(p.top)).toBe(true);
    expect(p.top).toBe(Math.round(200 + (0 - 26) / 2));
  });
});

describe('anchor · placeMenu（▾ 菜单贴 pill）', () => {
  const pane = rect(0, 0, 800, 600);
  const vp = { innerWidth: 1000, innerHeight: 700 };

  it('默认：pill 正下方 6px，左对齐 pill', () => {
    const pill = rect(100, 100, 120, 30);
    expect(placeMenu(pill, { w: 220, h: 150 }, pane, vp)).toEqual({
      left: 100,
      top: Math.round(100 + 30 + 6),
    });
  });

  it('下方越界 → 翻到 pill 上方（pill.top - h - 6）', () => {
    const pill = rect(100, 520, 120, 30); // bottom 550 → 550+6+150 > min(600,700)-8=592
    const p = placeMenu(pill, { w: 220, h: 150 }, pane, vp);
    expect(p.top).toBe(Math.round(520 - 150 - 6));
  });

  it('水平：先按视口收左界（innerWidth - w - 8），再按容器收（pane.right - w - 8）', () => {
    const pill = rect(950, 100, 40, 30); // 视口右界 1000-220-8=772；容器右界 800-220-8=572
    const p = placeMenu(pill, { w: 220, h: 150 }, pane, vp);
    expect(p.left).toBe(800 - 220 - 8);
    // 视口比容器窄时，视口那一步先把它收到 472（容器那步只在超过右界时才拉，472 没超）
    const narrow = placeMenu(pill, { w: 220, h: 150 }, pane, { innerWidth: 700, innerHeight: 700 });
    expect(narrow.left).toBe(700 - 220 - 8);
  });

  it('水平：夹进容器左右 8px（太靠左 / 太靠右）', () => {
    const pillLeft = rect(0, 100, 40, 30);
    expect(placeMenu(pillLeft, { w: 220, h: 150 }, pane, vp).left).toBe(pane.left + 8);
    const pillRight = rect(790, 100, 40, 30); // 视口内但容器右界 = 800-220-8 = 572
    expect(placeMenu(pillRight, { w: 220, h: 150 }, pane, vp).left).toBe(800 - 220 - 8);
  });

  it('翻到上方后仍越出容器顶 → 夹到 pane.top + 8', () => {
    const pill = rect(100, 100, 120, 30);
    const p = placeMenu(pill, { w: 220, h: 150 }, pane, { innerWidth: 1000, innerHeight: 120 });
    // bottomLimit = min(600, 120) - 8 = 112 → 136+150 > 112 → 翻上 100-150-6 = -56 → 夹到 8
    expect(p.top).toBe(8);
  });

  it('xMore 尺寸缺失 → 默认 { w: 220, h: 150 }', () => {
    const pill = rect(100, 100, 120, 30);
    expect(placeMenu(pill, { w: 0, h: 0 }, pane, vp)).toEqual(placeMenu(pill, { w: 220, h: 150 }, pane, vp));
  });
});

describe('anchor · isInPane（上下各留 4px 余量）', () => {
  const pane = rect(0, 0, 800, 600);

  it('完全在容器里 → true', () => {
    expect(isInPane(rect(100, 100, 100, 30), pane)).toBe(true);
  });

  it('上边界：bottom < pane.top + 4 → false；刚好等于 → true', () => {
    expect(isInPane({ left: 0, top: -30, right: 100, bottom: 3 }, pane)).toBe(false);
    expect(isInPane({ left: 0, top: 0, right: 100, bottom: 4 }, pane)).toBe(true);
  });

  it('下边界：top > pane.bottom - 4 → false；刚好等于 → true', () => {
    expect(isInPane({ left: 0, top: 597, right: 100, bottom: 620 }, pane)).toBe(false);
    expect(isInPane({ left: 0, top: 596, right: 100, bottom: 620 }, pane)).toBe(true);
  });

  it('水平越界不算（只看上下 —— 与旧判定逐字一致）', () => {
    expect(isInPane({ left: -999, top: 100, right: -900, bottom: 130 }, pane)).toBe(true);
    expect(isInPane({ left: 5000, top: 100, right: 5100, bottom: 130 }, pane)).toBe(true);
  });
});

describe('anchor · applyPoint / createRafScheduler', () => {
  it('applyPoint 写 left/top 的 px 串（四舍五入）', () => {
    const el = fakeEl();
    applyPoint(el, { left: 10.4, top: 20.6 });
    expect(el.style.left).toBe('10px');
    expect(el.style.top).toBe('21px');
  });

  it('applyPoint 对 null / undefined 是无操作（不抛）', () => {
    expect(() => applyPoint(null, { left: 1, top: 2 })).not.toThrow();
    expect(() => applyPoint(undefined, { left: 1, top: 2 })).not.toThrow();
  });

  it('rAF 调度器：同一帧多次 schedule 只跑一次', async () => {
    let runs = 0;
    const sched = createRafScheduler(() => {
      runs += 1;
    });
    sched.schedule();
    sched.schedule();
    sched.schedule();
    expect(sched.pending()).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    expect(runs).toBe(1);
    expect(sched.pending()).toBe(false);
  });

  it('rAF 调度器：cancel 之后不再跑；再 schedule 又能跑', async () => {
    let runs = 0;
    const sched = createRafScheduler(() => {
      runs += 1;
    });
    sched.schedule();
    sched.cancel();
    expect(sched.pending()).toBe(false);
    await new Promise((r) => setTimeout(r, 60));
    expect(runs).toBe(0);
    sched.schedule();
    await new Promise((r) => setTimeout(r, 60));
    expect(runs).toBe(1);
  });

  it('跑完后可以再次 schedule（不是一次性）', async () => {
    let runs = 0;
    const sched = createRafScheduler(() => {
      runs += 1;
    });
    sched.schedule();
    await new Promise((r) => setTimeout(r, 60));
    sched.schedule();
    await new Promise((r) => setTimeout(r, 60));
    expect(runs).toBe(2);
  });
});

/* ============================ undo ============================ */

describe('undo · 上限与栈操作', () => {
  const snap = (n: number): UndoSnapshot<unknown> => ({ docId: 'd1', title: `t${n}`, paras: [] });

  it('UNDO_MAX 是 30（与旧 `if (undoStack.length > 30) shift()` 一致）', () => {
    expect(UNDO_MAX).toBe(30);
  });

  it('超过上限丢最旧的，保留最近 30 条', () => {
    const s = createUndoStack<unknown>();
    for (let i = 0; i < 35; i++) s.push(snap(i));
    expect(s.size()).toBe(30);
    // 最旧的是 5 号（0..4 被 shift 掉）
    let last: UndoSnapshot<unknown> | null = null;
    for (let i = 0; i < 30; i++) last = s.pop();
    expect(last?.title).toBe('t5');
  });

  it('正好 30 条时不丢', () => {
    const s = createUndoStack<unknown>();
    for (let i = 0; i < 30; i++) s.push(snap(i));
    expect(s.size()).toBe(30);
    expect(s.peek()?.title).toBe('t29');
  });

  it('LIFO：pop 拿最近压的；空栈 pop → null', () => {
    const s = createUndoStack<unknown>();
    expect(s.pop()).toBeNull();
    s.push(snap(1));
    s.push(snap(2));
    expect(s.pop()?.title).toBe('t2');
    expect(s.pop()?.title).toBe('t1');
    expect(s.pop()).toBeNull();
  });

  it('clear 清空（9 处切章/切书/输入点都走它）', () => {
    const s = createUndoStack<unknown>();
    s.push(snap(1));
    s.clear();
    expect(s.size()).toBe(0);
    expect(s.peek()).toBeNull();
    expect(s.pop()).toBeNull();
  });

  it('peek 不弹；空栈 peek → null', () => {
    const s = createUndoStack<unknown>();
    expect(s.peek()).toBeNull();
    s.push(snap(7));
    expect(s.peek()?.title).toBe('t7');
    expect(s.size()).toBe(1);
  });

  it('max 传 0 / 负数 / NaN → 回落 UNDO_MAX（不静默变成 0 条）', () => {
    for (const bad of [0, -5, Number.NaN]) {
      const s = createUndoStack<unknown>(bad);
      s.push(snap(1));
      expect(s.size(), `max=${bad}`).toBe(1);
    }
  });

  it('max 可注入（测试用小上限），trim 单独可调', () => {
    const s = createUndoStack<unknown>(3);
    for (let i = 0; i < 5; i++) s.push(snap(i));
    expect(s.size()).toBe(3);
    expect(s.peek()?.title).toBe('t4');
    s.trim();
    expect(s.size()).toBe(3);
  });
});

describe('undo · undoOnce（找不到 doc → 丢弃这条，不再继续弹）', () => {
  it('快照目标还在 → apply 被调，返回 true', () => {
    const s = createUndoStack<{ text: string }>();
    s.push({ docId: 'd1', title: 'T', paras: { text: 'x' } });
    const applied: string[] = [];
    const ok = undoOnce(
      s,
      (id) => (id === 'd1' ? { id: 'd1' } : null),
      (_snap, target) => applied.push(target.id),
    );
    expect(ok).toBe(true);
    expect(applied).toEqual(['d1']);
    expect(s.size()).toBe(0);
  });

  it('空栈 → 返回 false，findDoc 都不该被调', () => {
    const s = createUndoStack<unknown>();
    let asked = 0;
    const ok = undoOnce(
      s,
      () => {
        asked += 1;
        return { id: 'd1' };
      },
      () => {},
    );
    expect(ok).toBe(false);
    expect(asked).toBe(0);
  });

  it('快照的 doc 已不存在 → 丢弃这条、返回 false、不调 apply', () => {
    const s = createUndoStack<unknown>();
    s.push({ docId: 'gone', title: 'T', paras: [] });
    let applied = 0;
    const ok = undoOnce(
      s,
      () => null,
      () => {
        applied += 1;
      },
    );
    expect(ok).toBe(false);
    expect(applied).toBe(0);
    // 这条已被 pop 掉（不会永远卡在栈顶）
    expect(s.size()).toBe(0);
  });

  it('连按两次：第一条失效被丢弃后，第二次才作用到有效快照（与旧行为一致）', () => {
    const s = createUndoStack<unknown>();
    s.push({ docId: 'ok', title: 'A', paras: [] });
    s.push({ docId: 'gone', title: 'B', paras: [] });
    const order: string[] = [];
    const find = (id: string) => (id === 'ok' ? { id: 'ok' } : null);
    expect(undoOnce(s, find, (snap) => order.push(snap.title))).toBe(false);
    expect(undoOnce(s, find, (snap) => order.push(snap.title))).toBe(true);
    expect(order).toEqual(['A']);
  });
});

describe('undo · app.js 接线（静态断言）', () => {
  const code = blankComments(APP_JS);

  it('undoStack 由 createUndoStack() 建（不再是裸数组）', () => {
    expect(code).toContain('var undoStack = createUndoStack();');
    expect(code).not.toContain('var undoStack = []');
  });

  it('旧 8 处清栈（9 次 `= []` 里含 1 次声明）全走 undoStack.clear()，一处都不许再赋空数组', () => {
    expect(code).not.toMatch(/undoStack\s*=\s*\[\s*\]/);
    const clears = code.match(/undoStack\.clear\(\)/g) ?? [];
    expect(clears.length).toBe(8);
  });

  it('pushUndo 只 push，不再在本地做 30 上限 shift', () => {
    const i = code.indexOf('function pushUndo()');
    const body = code.slice(i, code.indexOf('\n  }', i));
    expect(body).toContain('undoStack.push(');
    expect(body).not.toContain('shift()');
    expect(body).not.toContain('> 30');
  });

  it('undo() 走 undoOnce（「找不到 doc 就丢弃」的规则只有一份）', () => {
    expect(code).toContain('undoOnce(undoStack, docById');
    // 旧的三段式守卫已删
    expect(code).not.toContain('var snap = undoStack.pop()');
  });
});

/* ============================ viewport ============================ */

describe('viewport · computeViewport（阈值照抄现网）', () => {
  it('阈值常量：< 80 忽略、> 120 才算键盘开（两个值不一样，别合并）', () => {
    expect(KB_MIN_PX).toBe(80);
    expect(KB_OPEN_PX).toBe(120);
  });

  it('没有 visualViewport → vh = innerHeight、kb 0、vvt 0', () => {
    expect(computeViewport({ visualViewport: null, innerHeight: 800 })).toEqual({
      vh: 800,
      kb: 0,
      vvt: 0,
      kbOpen: false,
    });
  });

  it('键盘高度 < 80 → kb 归 0（状态栏/地址栏噪声）', () => {
    const s = computeViewport({ visualViewport: { height: 741, offsetTop: 0 }, innerHeight: 800 });
    expect(s.kb).toBe(0);
    expect(s.kbOpen).toBe(false);
    expect(s.vh).toBe(741);
  });

  it('键盘高度恰好 80 → 仍归 0（< 80 才归零，80 是保留值）', () => {
    const s = computeViewport({ visualViewport: { height: 720, offsetTop: 0 }, innerHeight: 800 });
    expect(s.kb).toBe(80);
    expect(s.kbOpen).toBe(false);
  });

  it('键盘高度 79 → 归 0；81 → 保留 81 但 kbOpen 仍 false（≤120）', () => {
    expect(computeViewport({ visualViewport: { height: 721, offsetTop: 0 }, innerHeight: 800 }).kb).toBe(0);
    const s = computeViewport({ visualViewport: { height: 719, offsetTop: 0 }, innerHeight: 800 });
    expect(s.kb).toBe(81);
    expect(s.kbOpen).toBe(false);
  });

  it('键盘高度 121 → kbOpen true；120 → false（严格大于）', () => {
    const k121 = computeViewport({ visualViewport: { height: 679, offsetTop: 0 }, innerHeight: 800 });
    expect(k121.kb).toBe(121);
    expect(k121.kbOpen).toBe(true);
    const k120 = computeViewport({ visualViewport: { height: 680, offsetTop: 0 }, innerHeight: 800 });
    expect(k120.kb).toBe(120);
    expect(k120.kbOpen).toBe(false);
  });

  it('vv 有 offsetTop：要从 kb 里扣掉，并原样给出 vvt', () => {
    const s = computeViewport({ visualViewport: { height: 600, offsetTop: 40 }, innerHeight: 800 });
    expect(s.kb).toBe(800 - 600 - 40);
    expect(s.vvt).toBe(40);
    expect(s.kbOpen).toBe(true);
  });

  it('kb 不会算成负的（vv 比 innerHeight 还高时夹到 0）', () => {
    const s = computeViewport({ visualViewport: { height: 900, offsetTop: 0 }, innerHeight: 800 });
    expect(s.kb).toBe(0);
  });

  it('offsetTop 缺省按 0', () => {
    const s = computeViewport({ visualViewport: { height: 600 }, innerHeight: 800 });
    expect(s.vvt).toBe(0);
    expect(s.kb).toBe(200);
  });
});

describe('viewport · applyViewport', () => {
  it('写三个 CSS 变量（四舍五入的 px 串）', () => {
    const root = fakeEl('html');
    applyViewport(root, { vh: 700.4, kb: 0, vvt: 12.6, kbOpen: false });
    expect(root.style[VIEWPORT_VARS.vh]).toBe('700px');
    expect(root.style[VIEWPORT_VARS.vvt]).toBe('13px');
    expect(root.style[VIEWPORT_VARS.kb]).toBe('0px');
    expect(VIEWPORT_VARS).toEqual({ vh: '--vvh', vvt: '--vvt', kb: '--kb' });
  });

  it('kbOpen → data-kb="1"；关掉 → removeAttribute', () => {
    const root = fakeEl('html');
    applyViewport(root, { vh: 600, kb: 200, vvt: 0, kbOpen: true });
    expect(root.getAttribute('data-kb')).toBe('1');
    applyViewport(root, { vh: 800, kb: 0, vvt: 0, kbOpen: false });
    expect(root.hasAttribute('data-kb')).toBe(false);
  });

  it('root 缺失（无 document）不抛', () => {
    expect(() => applyViewport(null, { vh: 1, kb: 0, vvt: 0, kbOpen: false })).not.toThrow();
    expect(() => applyViewport(undefined, { vh: 1, kb: 0, vvt: 0, kbOpen: false })).not.toThrow();
  });
});

describe('viewport · createViewport', () => {
  it('创建时就把 state 算好（不等第一次 sync）', () => {
    const svc = createViewport({
      manual: true,
      root: fakeEl('html'),
      env: () => ({ visualViewport: { height: 600, offsetTop: 0 }, innerHeight: 800 }),
    });
    expect(svc.state.kb).toBe(200);
    expect(svc.state.kbOpen).toBe(true);
  });

  it('sync 更新同一个 state 对象（app.js 里 `var vp = svc.state` 是活引用）', () => {
    let vvHeight = 800;
    const svc = createViewport({
      manual: true,
      root: fakeEl('html'),
      env: () => ({ visualViewport: { height: vvHeight, offsetTop: 0 }, innerHeight: 800 }),
    });
    const vp = svc.state;
    expect(vp.kb).toBe(0);
    vvHeight = 500;
    svc.sync();
    expect(vp.kb).toBe(300);
    expect(svc.state).toBe(vp);
  });

  it('sync 后写 CSS 变量并回调 onSync（app.js 用它刷手机浮标）', () => {
    const root = fakeEl('html');
    const seen: number[] = [];
    const svc = createViewport({
      manual: true,
      root,
      env: () => ({ visualViewport: { height: 600, offsetTop: 0 }, innerHeight: 800 }),
      onSync: (s) => seen.push(s.kb),
    });
    svc.sync();
    expect(root.style[VIEWPORT_VARS.kb]).toBe('200px');
    expect(root.getAttribute('data-kb')).toBe('1');
    expect(seen).toEqual([200]);
  });

  it('manual=true 不自动挂监听（app.js 自己那两条监听保留，避免双跑）', () => {
    let added = 0;
    const vv = { height: 800, offsetTop: 0, addEventListener: () => (added += 1) } as never;
    const svc = createViewport({ manual: true, root: fakeEl('html'), env: () => ({ visualViewport: vv, innerHeight: 800 }) });
    expect(added).toBe(0);
    svc.dispose();
  });

  it('默认（manual 缺省）挂 resize + scroll 两个监听，dispose 解绑', () => {
    const added: string[] = [];
    const removed: string[] = [];
    const vv = {
      height: 800,
      offsetTop: 0,
      addEventListener: (t: string) => added.push(t),
      removeEventListener: (t: string) => removed.push(t),
    } as never;
    const svc = createViewport({ root: fakeEl('html'), env: () => ({ visualViewport: vv, innerHeight: 800 }) });
    expect(added).toEqual(['resize', 'scroll']);
    svc.dispose();
    expect(removed).toEqual(['resize', 'scroll']);
  });

  it('没有 visualViewport 时不挂监听（也不抛）', () => {
    const svc = createViewport({ manual: true, root: fakeEl('html'), env: () => ({ visualViewport: null, innerHeight: 700 }) });
    expect(svc.state.vh).toBe(700);
  });
});

describe('viewport · app.js 接线（静态断言）', () => {
  const code = blankComments(APP_JS);

  it('vp 就是 viewportSvc.state（活引用），syncViewport 委托 sync()', () => {
    expect(code).toContain('var vp = viewportSvc.state;');
    expect(code).toContain('function syncViewport() { return viewportSvc.sync(); }');
  });

  it('用 manual:true（避免与文件底部原有的两条 vv 监听双跑）', () => {
    expect(code).toContain('manual: true');
    // 原有两条监听仍在 → 这就是 manual 的理由
    expect(code).toContain("vv.addEventListener('resize', syncViewport)");
  });

  it('不再手写 --vvh / --kb / --vvt 的 setProperty（三行都收进 applyViewport）', () => {
    expect(code).not.toContain("setProperty('--vvh'");
    expect(code).not.toContain("setProperty('--kb'");
    expect(code).not.toContain("setProperty('--vvt'");
  });

  it('--dockh 那两处不归 viewport 服务管（仍在 app.js，别顺手搬走）', () => {
    expect(code).toContain("setProperty('--dockh'");
  });
});

/* ============================ persist ============================ */

describe('persist · 键表（一个键名都不许改）', () => {
  it('7 个键与现网裸字符串逐字相等', () => {
    expect(STORAGE_KEYS).toEqual({
      theme: 'ai-novel-studio:theme',
      workspace: 'ai-novel-studio:workspace',
      editorFontSize: 'ai-novel-studio:editor-font-size',
      originCollapsed: 'ai-novel-studio:origin-collapsed',
      sidebarCollapsed: 'ai-novel-studio:sidebar-collapsed',
      lastDark: 'ai-novel-studio:last-dark',
      lastLight: 'ai-novel-studio:last-light',
    });
  });

  it('lastThemeKey：dark → lastDark、light → lastLight（替代 last- + mode 拼接）', () => {
    expect(lastThemeKey('dark')).toBe(STORAGE_KEYS.lastDark);
    expect(lastThemeKey('light')).toBe(STORAGE_KEYS.lastLight);
  });
});

describe('persist · createPersist（读写都不抛）', () => {
  it('get / set / remove 基本读写', () => {
    const p = createPersist(fakeStorage());
    expect(p.get(STORAGE_KEYS.theme)).toBeNull();
    expect(p.set(STORAGE_KEYS.theme, 'paper')).toBe(true);
    expect(p.get(STORAGE_KEYS.theme)).toBe('paper');
    expect(p.remove(STORAGE_KEYS.theme)).toBe(true);
    expect(p.get(STORAGE_KEYS.theme)).toBeNull();
  });

  it('storage 显式传 null → 当「没有存储」：get null / set false / remove false，都不抛', () => {
    const p = createPersist(null);
    expect(p.get(STORAGE_KEYS.theme)).toBeNull();
    expect(p.set(STORAGE_KEYS.theme, 'x')).toBe(false);
    expect(p.remove(STORAGE_KEYS.theme)).toBe(false);
    expect(p.getJSON(STORAGE_KEYS.workspace)).toBeNull();
    expect(p.setJSON(STORAGE_KEYS.workspace, { a: 1 })).toBe(false);
  });

  it('getItem 抛错（隐私模式）→ null；setItem 抛错（配额）→ false；removeItem 抛错 → false', () => {
    const p = createPersist({
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('nope');
      },
    });
    expect(p.get('k')).toBeNull();
    expect(p.set('k', 'v')).toBe(false);
    expect(p.remove('k')).toBe(false);
  });

  it('JSON 往返；坏 JSON → null；不可序列化（循环引用）→ false', () => {
    const p = createPersist(fakeStorage());
    expect(p.setJSON('ws', { docs: [{ id: 'd1' }], activeId: 'd1' })).toBe(true);
    expect(p.getJSON<{ activeId: string }>('ws')?.activeId).toBe('d1');

    const s = fakeStorage({ ws: '{oops' });
    expect(createPersist(s).getJSON('ws')).toBeNull();

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(createPersist(fakeStorage()).setJSON('ws', cyclic)).toBe(false);
  });

  it('defaultStorage 在没有 localStorage 的环境里返回 null（不抛）', () => {
    expect(() => defaultStorage()).not.toThrow();
    // Node 环境没有 localStorage（除非 runtime 注入）→ 要么 null 要么真 store，都不是抛
    const d = defaultStorage();
    expect(d === null || typeof d.getItem === 'function').toBe(true);
  });
});

describe('persist · app.js 接线（静态断言）', () => {
  const code = blankComments(APP_JS);
  // F2：主题键 / 字号键的读写搬进 ui/features/settings/ 的 .ts 桥（命令式岛，可用 blankComments
  // 读文本）；workspace / originCollapsed / sidebarCollapsed 仍在 app.js。
  const THEME_STORE = blankComments(readFileSync(new URL('../ui/features/settings/theme-store.ts', import.meta.url), 'utf8'));
  const FONT_SIZE = blankComments(readFileSync(new URL('../ui/features/settings/font-size.ts', import.meta.url), 'utf8'));
  const FEATURE_CODE = `${THEME_STORE}\n${FONT_SIZE}`;

  it('5 个 LS_* 常量全部改引 STORAGE_KEYS（不再有裸字符串键）', () => {
    // 三处在 app.js（workspace / originCollapsed / sidebarCollapsed）
    for (const k of ['workspace', 'originCollapsed', 'sidebarCollapsed'] as const) {
      expect(code, `app.js → STORAGE_KEYS.${k}`).toContain(`STORAGE_KEYS.${k}`);
    }
    // 两处随迁移到 settings feature（theme → theme-store.ts、editorFontSize → font-size.ts）
    expect(THEME_STORE, 'theme-store → STORAGE_KEYS.theme').toContain('STORAGE_KEYS.theme');
    expect(FONT_SIZE, 'font-size → STORAGE_KEYS.editorFontSize').toContain('STORAGE_KEYS.editorFontSize');
    // 禁裸字符串键：app.js 与两个 feature 桥都不许出现（比迁移前覆盖更广）
    expect(code).not.toContain("'ai-novel-studio:");
    expect(THEME_STORE).not.toContain("'ai-novel-studio:");
    expect(FONT_SIZE).not.toContain("'ai-novel-studio:");
  });

  it('last-dark / last-light 走 lastThemeKey(mode)（旧的 last- 前缀拼接已删）', () => {
    expect(code).not.toContain("'ai-novel-studio:last-'");
    expect(THEME_STORE).not.toContain("'ai-novel-studio:last-'");
    // 挪到 theme-store.ts 之后：app.js 一处都不该再有（加严），feature 文本恰好 2 处
    // —— 写（rememberThemePair）+ 读（lastOf）。
    expect(code).not.toContain('lastThemeKey(mode)');
    expect(THEME_STORE).toContain('lastThemeKey(mode)');
    expect((THEME_STORE.match(/lastThemeKey\(mode\)/g) ?? []).length).toBe(2);
    expect((FEATURE_CODE.match(/lastThemeKey\(mode\)/g) ?? []).length).toBe(2);
  });

  it('读到 / 写到的键值一个都没变（app.js 侧看到的仍是现网那 7 个）', () => {
    // 这条是「不许悄悄改键名」的护栏：STORAGE_KEYS 的值与旧裸字符串逐字相等
    expect(STORAGE_KEYS.theme).toBe('ai-novel-studio:theme');
    expect(STORAGE_KEYS.workspace).toBe('ai-novel-studio:workspace');
    expect(STORAGE_KEYS.editorFontSize).toBe('ai-novel-studio:editor-font-size');
    expect(STORAGE_KEYS.sidebarCollapsed).toBe('ai-novel-studio:sidebar-collapsed');
    expect(STORAGE_KEYS.originCollapsed).toBe('ai-novel-studio:origin-collapsed');
    expect(lastThemeKey('dark')).toBe('ai-novel-studio:last-dark');
    expect(lastThemeKey('light')).toBe('ai-novel-studio:last-light');
  });
});