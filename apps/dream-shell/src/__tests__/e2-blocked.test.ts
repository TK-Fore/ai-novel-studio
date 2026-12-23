/**
 * E2 硬验收 1：`blockedFor(s)` 单一真源。
 *
 * 三条要点（team-lead 的开工令，逐条打表）：
 *   1) 入参是 8 个布尔，**没有 kind 参数**；两处调用点（updateMobileBar / updateGhostPill）传同一形状 s；
 *   2) `missing === true` ⇒ blocked（保旧 fail-safe）；`blockedFor(undefined)` 也要挡住；
 *   3) 判定顺序（C10）blocked → 锚点 isConnected → 视口：由 app.js 的早退保持，这里静态断言。
 *
 * 另有一条「白名单」断言：合并后的结果必须**逐位等于**旧的手机版公式（8 项），
 * 桌面版等于旧公式 ∪ { sidebar.open, actionSheet }——这正是唯一那条用户可见变化。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { stripCode } from '../../../../scripts/check-arch.mjs';
import {
  BLOCKER_KEYS,
  blockedFor,
  blockersFromDom,
  type BlockedSources,
  type DomBlockerSet,
} from '../ui/services/overlays.js';
import { fakeEl } from './e2-fakes.js';
import { blankComments } from './e2-source.js';

const APP_JS = readFileSync(new URL('../shell/app.js', import.meta.url), 'utf8');

/** 全 false 的基线（每一张表都从它派生）。 */
const CLEAN: BlockedSources = {
  dreamLayer: false,
  exportModal: false,
  settingsModal: false,
  trashModal: false,
  logModal: false,
  drawer: false,
  actionSheet: false,
  sidebar: false,
};

describe('blockedFor · 形状（8 项、无 kind 参数）', () => {
  it('BLOCKER_KEYS 就是这 8 项，顺序即文档顺序', () => {
    expect([...BLOCKER_KEYS]).toEqual([
      'dreamLayer',
      'exportModal',
      'settingsModal',
      'trashModal',
      'logModal',
      'drawer',
      'actionSheet',
      'sidebar',
    ]);
  });

  it('签名只有一个参数 —— 没有 kind / isMobile 之类的分叉开关', () => {
    expect(blockedFor.length).toBe(1);
  });

  it('8 项全关 → 不挡', () => {
    expect(blockedFor(CLEAN)).toBe(false);
  });

  it('全 true 的「缺省」也挡住（missing 不给字段时不算缺）', () => {
    expect(blockedFor({ ...CLEAN, missing: false })).toBe(false);
  });
});

describe('blockedFor · 逐项打表（一次只开一项 → 必须挡住）', () => {
  for (const key of BLOCKER_KEYS) {
    it(`${key} 开着 ⇒ blocked`, () => {
      expect(blockedFor({ ...CLEAN, [key]: true })).toBe(true);
      // 只开这一项时，把别的都关掉仍要挡住（防「几项合起来才算挡」的回归）
      expect(blockedFor({ ...CLEAN, [key]: true, missing: false })).toBe(true);
    });
  }

  it('只有非 true 的假值（false / undefined）不算挡', () => {
    const loose = { ...CLEAN, dreamLayer: undefined } as unknown as BlockedSources;
    expect(blockedFor(loose)).toBe(false);
  });
});

describe('blockedFor · fail-safe（取不到元素）', () => {
  it('missing === true ⇒ blocked，即使 8 项全关', () => {
    expect(blockedFor({ ...CLEAN, missing: true })).toBe(true);
  });

  it('入参整个缺失（undefined / null）⇒ blocked', () => {
    expect(blockedFor(undefined as unknown as BlockedSources)).toBe(true);
    expect(blockedFor(null as unknown as BlockedSources)).toBe(true);
  });
});

/** 造一组 8 个元素；`open` 里列出的用「开着」的形态（含 .open 类 / hidden=false）。 */
function domSet(open: {
  dreamLayer?: boolean;
  exportModal?: boolean;
  settingsModal?: boolean;
  trashModal?: boolean;
  logModal?: boolean;
  drawer?: boolean;
  actionSheet?: boolean;
  sidebar?: boolean;
}): DomBlockerSet {
  const mk = (isOpen: boolean, kind: 'hidden' | 'open') => {
    const e = fakeEl('div');
    if (kind === 'hidden') e.hidden = !isOpen;
    else e.className = isOpen ? 'open' : '';
    return e;
  };
  return {
    dreamLayer: mk(!!open.dreamLayer, 'hidden'),
    exportModal: mk(!!open.exportModal, 'hidden'),
    settingsModal: mk(!!open.settingsModal, 'hidden'),
    trashModal: mk(!!open.trashModal, 'hidden'),
    logModal: mk(!!open.logModal, 'hidden'),
    drawer: mk(!!open.drawer, 'open'),
    actionSheet: mk(!!open.actionSheet, 'hidden'),
    sidebar: mk(!!open.sidebar, 'open'),
  };
}

describe('blockersFromDom · 从 DOM 摊成 8 个布尔', () => {
  it('全关（元素都在）→ 8 项 false，missing false → blockedFor false', () => {
    const s = blockersFromDom(domSet({}));
    expect(s.missing).toBe(false);
    for (const k of BLOCKER_KEYS) expect(s[k]).toBe(false);
    expect(blockedFor(s)).toBe(false);
  });

  it('hidden 判「开着」：hidden === false 才算开（hidden 缺省的假元素不算）', () => {
    const s = blockersFromDom(domSet({ exportModal: true }));
    expect(s.exportModal).toBe(true);
    expect(blockedFor(s)).toBe(true);
  });

  it('.open 判「开着」：drawer / sidebar 用 classList.contains("open")', () => {
    expect(blockersFromDom(domSet({ drawer: true })).drawer).toBe(true);
    expect(blockersFromDom(domSet({ sidebar: true })).sidebar).toBe(true);
    expect(blockersFromDom(domSet({})).drawer).toBe(false);
    expect(blockersFromDom(domSet({})).sidebar).toBe(false);
  });

  it('八项任一缺元素 ⇒ missing === true ⇒ blocked（含 logModal —— 保旧 `!logModal ||` 行为）', () => {
    const keys: Array<keyof DomBlockerSet> = [
      'dreamLayer',
      'exportModal',
      'settingsModal',
      'trashModal',
      'logModal',
      'drawer',
      'actionSheet',
      'sidebar',
    ];
    for (const k of keys) {
      const set = domSet({});
      const broken = { ...set, [k]: null };
      const s = blockersFromDom(broken);
      expect(s.missing, `${k} 缺元素必须留痕`).toBe(true);
      expect(blockedFor(s), `${k} 缺元素必须挡住`).toBe(true);
    }
  });
});

/**
 * 旧公式（照抄改前的两行 app.js，作为 oracle）：
 *   updateMobileBar：8 项（含 logModal，且 `!logModal ||` 意味着缺元素也算挡）
 *   updateGhostPill：同一串但**没有** actionSheet / sidebar 两项
 */
function legacyMobile(s: BlockedSources): boolean {
  return s.dreamLayer || s.exportModal || s.settingsModal || s.trashModal || s.logModal || s.drawer || s.actionSheet || s.sidebar;
}
function legacyGhost(s: BlockedSources): boolean {
  return s.dreamLayer || s.exportModal || s.settingsModal || s.trashModal || s.logModal || s.drawer;
}

describe('两处调用点真值恒等（白名单：只许桌面多判 sidebar.open / actionSheet）', () => {
  const keys = BLOCKER_KEYS;

  it('8 项全组合（256 组）：blockedFor === 旧手机公式 === 旧桌面公式 ∪ {sidebar, actionSheet}', () => {
    for (let mask = 0; mask < 1 << keys.length; mask++) {
      const s: BlockedSources = { ...CLEAN };
      keys.forEach((k, i) => {
        if (mask & (1 << i)) (s as unknown as Record<string, boolean>)[k] = true;
      });
      const actual = blockedFor(s);
      expect(actual, `mask=${mask}`).toBe(legacyMobile(s));
      expect(actual, `mask=${mask}（桌面∪两项）`).toBe(legacyGhost(s) || s.sidebar || s.actionSheet);
      // 同一形状 s 传给两个调用点：结果不可能不同（只有一个 blockedFor）
      expect(blockedFor({ ...s })).toBe(actual);
    }
  });

  it('8 项全组合（256 组）：经 blockersFromDom 的路径与直接给布尔的结果一致', () => {
    for (let mask = 0; mask < 1 << keys.length; mask++) {
      const open = {} as Record<string, boolean>;
      keys.forEach((k, i) => {
        if (mask & (1 << i)) open[k] = true;
      });
      const fromDom = blockedFor(blockersFromDom(domSet(open)));
      const direct: BlockedSources = { ...CLEAN };
      keys.forEach((k, i) => {
        if (mask & (1 << i)) (direct as unknown as Record<string, boolean>)[k] = true;
      });
      expect(fromDom, `mask=${mask}`).toBe(blockedFor(direct));
    }
  });

  it('桌面版多出来的两项就是这两条（actionSheet 缺元素是潜伏项，非用户可见）', () => {
    // 768–1023 开侧栏：旧桌面公式说「不挡」，新真源说「挡」——唯一那条用户可见变化
    expect(blockedFor(blockersFromDom(domSet({ sidebar: true })))).toBe(true);
    expect(legacyGhost(blockersFromDom(domSet({ sidebar: true })))).toBe(false);
    // 手机版本来就判 sidebar；两调用点现在逐位相等
    const s = blockersFromDom(domSet({ sidebar: true }));
    expect(blockedFor(s)).toBe(legacyMobile(s));
    // actionSheet 开着：手机版本来就挡、旧桌面版不挡（现网桌面路径的潜伏缺口）
    const t = blockersFromDom(domSet({ actionSheet: true }));
    expect(blockedFor(t)).toBe(true);
    expect(legacyGhost(t)).toBe(false);
  });
});

describe('app.js 接线（静态断言）', () => {
  const stripped = stripCode(APP_JS);

  it('blockedFor 在 app.js 里只出现 1 次（唯一调用点 currentBlocked）', () => {
    expect((stripped.match(/\bblockedFor\s*\(/g) ?? []).length).toBe(1);
  });

  it('blockersFromDom 也只出现 1 次，且就在 currentBlocked 里', () => {
    expect((stripped.match(/\bblockersFromDom\s*\(/g) ?? []).length).toBe(1);
    const i = stripped.indexOf('function currentBlocked');
    expect(i).toBeGreaterThan(0);
    const body = stripped.slice(i, stripped.indexOf('}', i) + 1);
    expect(body).toContain('blockedFor(');
    expect(body).toContain('blockersFromDom(');
  });

  it('currentBlocked 没有参数（两调用点传不出「我是手机/桌面」的分叉）', () => {
    expect(/function currentBlocked\(\s*\)/.test(stripped)).toBe(true);
  });

  it('两处调用点都写 `var blocked = currentBlocked();`，且全文件只有这两处 blocked 赋值', () => {
    expect((stripped.match(/var blocked = currentBlocked\(\);/g) ?? []).length).toBe(2);
    // 没有任何别的 `blocked = ...`（防止有人在第三处又拼一串条件）
    expect((stripped.match(/\bblocked\s*=/g) ?? []).length).toBe(2);
  });

  it('旧的「8 项或链」已删干净（`... || !exportModal || !exportModal.hidden || ...` 那种写法）', () => {
    // 只看 updateMobileBar / updateGhostPill 两个函数体（`!logModal || !logModal.hidden` 在 openLog/closeLog 里是另一回事）
    const barIdx = stripped.indexOf('function updateMobileBar');
    const pillIdx = stripped.indexOf('function updateGhostPill');
    const pillEnd = stripped.indexOf('function placeCaretBeforeGhost', pillIdx);
    const region = stripped.slice(barIdx, pillEnd);
    expect(region).not.toContain('!dreamLayer ||');
    expect(region).not.toContain('!exportModal ||');
    expect(region).not.toContain('!settingsModal ||');
    expect(region).not.toContain('!trashModal ||');
    expect(region).not.toContain('!logModal ||');
    // 旧桌面路径的 `drawer.classList.contains('open')` 直判也已收进 blockersFromDom
    expect(region).not.toContain("classList.contains('open')");
  });

  it('两处调用点都从同一个 currentBlocked() 取值（函数体级断言）', () => {
    const barIdx = stripped.indexOf('function updateMobileBar');
    const pillIdx = stripped.indexOf('function updateGhostPill');
    expect(barIdx).toBeGreaterThan(0);
    expect(pillIdx).toBeGreaterThan(barIdx);
    const bar = stripped.slice(barIdx, pillIdx);
    const pill = stripped.slice(pillIdx, stripped.indexOf('function placeCaretBeforeGhost', pillIdx));
    expect(bar).toContain('var blocked = currentBlocked();');
    expect(pill).toContain('var blocked = currentBlocked();');
  });

  it('C10 顺序：blocked 先算先退（早退里 blocked 在 isConnected / isInPane 之前）', () => {
    const pillIdx = stripped.indexOf('function updateGhostPill');
    const pill = stripped.slice(pillIdx, stripped.indexOf('function placeCaretBeforeGhost', pillIdx));
    const iBlocked = pill.indexOf('var blocked = currentBlocked();');
    const iConn = pill.indexOf('.isConnected');
    const iPane = pill.indexOf('isInPane(');
    expect(iBlocked).toBeGreaterThan(0);
    expect(iConn).toBeGreaterThan(iBlocked);
    expect(iPane).toBeGreaterThan(iConn);
    // 早退语句里 blocked 排第一个条件（|| 左边）
    expect(/if \(blocked \|\| !ghost\.el\.isConnected\)/.test(pill)).toBe(true);
    expect(/if \(blocked\) \{ ghostPill\.hidden = true;/.test(pill)).toBe(true);
  });

  it('updateMobileBar 里 blocked 也在 isInPane 之前', () => {
    const i = stripped.indexOf('function updateMobileBar');
    const body = stripped.slice(i, stripped.indexOf('function updateGhostPill', i));
    expect(body.indexOf('var blocked = currentBlocked();')).toBeLessThan(body.indexOf('isInPane('));
  });

  it('syncBodyScrollLock 仍然存在（blocked 改动不许顺手删滚动锁）', () => {
    expect(stripped).toContain('function syncBodyScrollLock');
  });

  it('showSheet / hideSheet 都补了 updateGhostPill()（actionSheet 是 8 项之一，开合要重算）', () => {
    // 用 blankComments（只剥注释、保留字符串）看字面量；两个函数相邻，按函数名切段即是各自函数体。
    const code = blankComments(APP_JS);
    const showIdx = code.indexOf('function showSheet');
    const hideIdx = code.indexOf('function hideSheet');
    const afterIdx = code.indexOf('function openDocActions');
    expect(showIdx).toBeGreaterThan(0);
    expect(hideIdx).toBeGreaterThan(showIdx);
    expect(afterIdx).toBeGreaterThan(hideIdx);
    const showBody = code.slice(showIdx, hideIdx);
    const hideBody = code.slice(hideIdx, afterIdx);

    expect(showBody.match(/updateGhostPill\(\);/g) ?? []).toHaveLength(1);
    expect(hideBody.match(/updateGhostPill\(\);/g) ?? []).toHaveLength(1);
    // 顺序：先改 hidden、再重算（与 openLog/closeLog 的写法一致）
    expect(showBody.indexOf('actionSheet.hidden = false;')).toBeGreaterThan(0);
    expect(showBody.indexOf('updateGhostPill();')).toBeGreaterThan(
      showBody.indexOf('actionSheet.hidden = false;'),
    );
    expect(hideBody.indexOf('actionSheet.hidden = true;')).toBeGreaterThan(0);
    expect(hideBody.indexOf('updateGhostPill();')).toBeGreaterThan(
      hideBody.indexOf('actionSheet.hidden = true;'),
    );
  });
});