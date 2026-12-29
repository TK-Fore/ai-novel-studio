/**
 * E3「续写用例」：文风卡面板纯状态 + 静态接线 + 本地文风卡仓。
 *
 * 三块：
 *   1) `ui/features/continuation/state.ts` 的纯函数与全部文案（零 DOM，node 直接跑）；
 *   2) 静态接线断言（读 app.js / 源文件，用 e2-source 的 `blankComments` 只剥注释、留字符串）；
 *   3) `data/style-card-store.ts`（本地 StyleCardRepo：幂等、JSON 坏 → ok:false、开关覆盖）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { stripCode } from '../../../../scripts/check-arch.mjs';
import {
  STYLE_COPY,
  STYLE_TOTAL_CHOICES,
  closeStylePanelState,
  createStylePanel,
  isStyleEmpty,
  openStylePanelState,
  splitPlan,
  stylePanelFailed,
  stylePanelLoading,
  stylePanelWithCard,
  styleProgress,
  styleReadoutRows,
  styleRuleRows,
  styleTabs,
} from '../ui/features/continuation/state.js';
import { buildStyleCard, type StyleCard, type StyleSample } from '@novel/usecase';
import { blankComments, shellSources } from './e2-source.js';
import { createLocalStyleCardRepo, STYLE_STORAGE_KEYS } from '../data/style-card-store.js';

const APP_JS = shellSources();
const STATE_TS = readFileSync(new URL('../ui/features/continuation/state.ts', import.meta.url), 'utf8');
// F11：旧的 continuation/view.ts、bind.ts 已删 —— 面板改 React（ui/features/drawer/StylePanel.tsx + DrawerIsland.tsx）
const STYLE_PANEL_TSX = readFileSync(new URL('../ui/features/drawer/StylePanel.tsx', import.meta.url), 'utf8');
const DRAWER_TSX = readFileSync(new URL('../ui/features/drawer/DrawerIsland.tsx', import.meta.url), 'utf8');
const DRAWER_STORE_TS = readFileSync(new URL('../ui/features/drawer/drawer-store.ts', import.meta.url), 'utf8');
const STORE_TS = readFileSync(new URL('../data/style-card-store.ts', import.meta.url), 'utf8');
const USECASE_CONT = readFileSync(new URL('../../../../packages/usecase/src/continuation.ts', import.meta.url), 'utf8');
const SHIM_TS = readFileSync(new URL('../shell/continuation.ts', import.meta.url), 'utf8');

/** 8 次决策的卡（ready=true）：同一锚点重复 accept 会被折叠，所以分散到 8 个锚点。 */
function readyCard(): StyleCard {
  const choices = Array.from({ length: 8 }, (_, i) => ({
    id: `c${i}`,
    workId: 'w1',
    kind: 'accept' as const,
    anchorRef: { docId: 'd1', paraId: `p${i}`, at: 3 },
    createdAt: 1_000 + i * 60_000,
  }));
  const samples: StyleSample[] = [
    { chapter: '第 1 章', para: '1', text: '他推开门。风灌进来。', ai: false },
    { chapter: '第 1 章', para: '2', text: '“你来了。”她说。', ai: false },
  ];
  return buildStyleCard(samples, choices);
}

/* ============================ state.ts · 纯函数 ============================ */

describe('state.ts · 初值 / 打开 / 关闭', () => {
  it('createStylePanel：关着、layer=mine、无锚点无卡、idle（S5a：applied/draft/dirty/status 初值）', () => {
    expect(createStylePanel()).toEqual({
      open: false,
      layer: 'mine',
      anchor: null,
      card: null,
      cardStatus: 'idle',
      applied: null,
      draft: null,
      dirty: false,
      status: 'idle',
    });
  });

  it('openStylePanelState：open:true + layer 缺省 mine + cardStatus loading（马上要读卡）', () => {
    const s = openStylePanelState({ docId: 'd1', paraId: 'p1', at: 4 });
    expect(s.open).toBe(true);
    expect(s.layer).toBe('mine');
    expect(s.cardStatus).toBe('loading');
    expect(s.card).toBeNull();
    expect(s.anchor).toEqual({ docId: 'd1', paraId: 'p1', at: 4 });
  });

  it('openStylePanelState：layer=tune 被尊重；未知 layer 回落 mine', () => {
    expect(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }, { layer: 'tune' }).layer).toBe('tune');
    expect(
      openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }, { layer: 'xx' as unknown as 'mine' }).layer,
    ).toBe('mine');
  });

  it('openStylePanelState：anchor 拷一份（改入参不影响已建状态）', () => {
    const anchor = { docId: 'd1', paraId: 'p1', at: 1 };
    const s = openStylePanelState(anchor);
    anchor.at = 99;
    expect(s.anchor?.at).toBe(1);
  });

  it('stylePanelWithCard → ready；stylePanelFailed → error 且 card 清空；stylePanelLoading 回 loading', () => {
    const card = readyCard();
    const st = openStylePanelState({ docId: 'd1', paraId: 'p1', at: 1 });
    const withCard = stylePanelWithCard(st, card);
    expect(withCard.cardStatus).toBe('ready');
    expect(withCard.card).toBe(card);
    const failed = stylePanelFailed(withCard);
    expect(failed.cardStatus).toBe('error');
    expect(failed.card).toBeNull();
    const loading = stylePanelLoading(withCard);
    expect(loading.cardStatus).toBe('loading');
    expect(loading.card).toBeNull();
    // 都不改 open / anchor / layer
    for (const s of [withCard, failed, loading]) {
      expect(s.open).toBe(true);
      expect(s.layer).toBe('mine');
      expect(s.anchor?.docId).toBe('d1');
    }
  });

  it('closeStylePanelState：open:false / anchor:null / card:null / idle，但 layer 保留', () => {
    const st = stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }, { layer: 'tune' }), readyCard());
    const closed = closeStylePanelState(st);
    expect(closed.open).toBe(false);
    expect(closed.anchor).toBeNull();
    expect(closed.card).toBeNull();
    expect(closed.cardStatus).toBe('idle');
    expect(closed.layer).toBe('tune');
  });
});

describe('state.ts · 空态判据 / 攒卡进度', () => {
  it('isStyleEmpty：无卡 → true；ready:false（choiceCount < 8）→ true；ready:true → false', () => {
    expect(isStyleEmpty(createStylePanel())).toBe(true);
    const zero = buildStyleCard([], []);
    expect(zero.ready).toBe(false);
    const st = stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), zero);
    expect(isStyleEmpty(st)).toBe(true);
    const ok = stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), readyCard());
    expect(isStyleEmpty(ok)).toBe(false);
  });

  it('styleProgress：0 张卡 → 「已攒 0 / 8」；整张卡按 choiceCount 算 pct', () => {
    const zero = styleProgress(createStylePanel());
    expect(zero).toEqual({ n: 0, total: 8, pct: 0, text: '已攒 0 / 8' });
    expect(STYLE_TOTAL_CHOICES).toBe(8);
    const card = readyCard();
    const p = styleProgress(stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), card));
    expect(p.n).toBe(card.choiceCount);
    expect(p.pct).toBe(Math.round((card.choiceCount / 8) * 100));
    expect(p.text).toBe(`已攒 ${card.choiceCount} / 8`);
  });

  it('styleProgress：3 次决策 → 已攒 3 / 8 且 pct 取整（37/38%）', () => {
    const choices = Array.from({ length: 3 }, (_, i) => ({
      id: `k${i}`,
      workId: 'w',
      kind: 'accept' as const,
      anchorRef: { docId: 'd', paraId: `p${i}`, at: 1 },
    }));
    const card = buildStyleCard([], choices);
    const p = styleProgress(stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), card));
    expect(p.n).toBe(3);
    expect(p.text).toBe('已攒 3 / 8');
    expect(p.pct).toBe(38);
  });
});

describe('state.ts · tabs / 读感行 / 规则行', () => {
  it('styleTabs：固定两枚（本次微调 / 我的文风卡），active 与 aria-selected 跟着 layer', () => {
    const mine = styleTabs(createStylePanel());
    expect(mine.map((t) => t.layer)).toEqual(['tune', 'mine']);
    expect(mine.map((t) => t.label)).toEqual(['本次微调', '我的文风卡']);
    expect(mine.map((t) => t.active)).toEqual([false, true]);
    expect(mine.map((t) => t.ariaSelected)).toEqual(['false', 'true']);
    const tune = styleTabs(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }, { layer: 'tune' }));
    expect(tune.map((t) => t.active)).toEqual([true, false]);
    expect(tune.map((t) => t.ariaSelected)).toEqual(['true', 'false']);
  });

  it('styleReadoutRows：metrics === null → []（不造读数）', () => {
    const zero = buildStyleCard([], []);
    expect(zero.metrics).toBeNull();
    expect(styleReadoutRows(zero)).toEqual([]);
    expect(styleReadoutRows(null)).toEqual([]);
  });

  it('styleReadoutRows：有 metrics 时四行（句长 / 对白密度 / 描写浓度 / 视角）', () => {
    const card = readyCard();
    expect(card.metrics).not.toBeNull();
    const rows = styleReadoutRows(card);
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.label)).toEqual(['句长', '对白密度', '描写浓度', '视角']);
    for (const r of rows) expect(r.value.length).toBeGreaterThan(0);
  });

  it('styleRuleRows：符号映射 ban→⊘ / risk→! / boost→＋；enabled 默认 true', () => {
    const card: StyleCard = {
      ...readyCard(),
      rules: [
        { id: 'r1', kind: 'ban', text: '别写「仿佛」。', enabled: true },
        { id: 'r2', kind: 'risk', text: '少用长定语。', enabled: false },
        { id: 'r3', kind: 'boost', text: '多写短句。', enabled: true },
      ],
    };
    const rows = styleRuleRows(card);
    expect(rows.map((r) => r.symbol)).toEqual(['⊘', '!', '＋']);
    expect(rows.map((r) => r.enabled)).toEqual([true, false, true]);
    expect(rows[0]?.text).toBe('别写「仿佛」。');
    expect(styleRuleRows(null)).toEqual([]);
  });
});

describe('state.ts · STYLE_COPY 文案逐字', () => {
  it('标题 / 空态主文案：给的是「攒到 8 次」，不是问卷/上线', () => {
    expect(STYLE_COPY.title).toBe('换个写法');
    expect(STYLE_COPY.emptyTitle).toBe('还没有你的文风卡');
    expect(STYLE_COPY.emptyBody).toContain('攒到 8 次');
    expect(STYLE_COPY.ctaWrite).toBe('先去写');
    expect(STYLE_COPY.ctaGuide).toBe('了解规则卡是什么');
  });

  it('全部文案里不出现占位 / 问卷类词（字面量拆开拼，避免全仓 grep 误命中）', () => {
    const all = JSON.stringify(STYLE_COPY);
    // 三个禁词拆成两段拼：测试文件本身也不留这些字样
    const banned = ['即将' + '上线', '问' + '卷', '提' + '交'];
    for (const bad of banned) {
      expect(all, `STYLE_COPY 不该出现该词`).not.toContain(bad);
    }
  });

  it('guideLines 恰 3 行，分别是 ⊘ / ! / ＋', () => {
    expect(STYLE_COPY.guideLines).toHaveLength(3);
    expect(STYLE_COPY.guideLines[0]!.startsWith('⊘')).toBe(true);
    expect(STYLE_COPY.guideLines[1]!.startsWith('!')).toBe(true);
    expect(STYLE_COPY.guideLines[2]!.startsWith('＋')).toBe(true);
  });

  it('cardLine / 只读说明都在', () => {
    expect(STYLE_COPY.cardLine(12, 3)).toBe('这张卡从你写的 12 段、3 次选择里攒出来。只影响这一版。');
    expect(STYLE_COPY.readOnlyNote.length).toBeGreaterThan(0);
    expect(STYLE_COPY.errorText.length).toBeGreaterThan(0);
    expect(STYLE_COPY.errorRetry.length).toBeGreaterThan(0);
  });

  it('planTitle / planContext / planCardHead（T26 / T27 / T28）', () => {
    expect(STYLE_COPY.planTitle(3)).toBe('续写 · 3 段');
    expect(STYLE_COPY.planContext('雨夜', 2)).toBe('带入：雨夜 · 从第 2 段末尾');
    // 字符数 = 去空白码点数：'ab' + 'c' = 3
    expect(STYLE_COPY.planCardHead(0, ['ab', 'c'])).toBe('方案 1 · 2 段 · 共 3 字');
    expect(STYLE_COPY.planCardHead(1, ['一 二', '三'])).toBe('方案 2 · 2 段 · 共 3 字');
  });

  it('acceptToast：单段不多写「1 段」（T5 / T30）', () => {
    expect(STYLE_COPY.acceptToast(1)).toBe('已接上 · 标为 ✦ AI 写入');
    expect(STYLE_COPY.acceptToast(3)).toBe('已接上 3 段 · 标为 ✦ AI 写入');
  });

  it('localDraft 就是「本地草稿」（模板来源必须这么标）', () => {
    expect(STYLE_COPY.localDraft).toBe('本地草稿');
  });
});

describe('state.ts · splitPlan', () => {
  it('优先用 paras（自带段落数组）→ 并夹到 n 段', () => {
    expect(splitPlan({ text: '忽略我', paras: ['甲', '乙', '丙'] }, 2)).toEqual(['甲', '乙']);
  });

  it('没有 paras 时按空行切（多个换行也算），去空、最多 n 段', () => {
    expect(splitPlan({ text: '第一段。\n\n\n第二段。\n  \n第三段。' }, 2)).toEqual(['第一段。', '第二段。']);
  });

  it('无空行只有单换行 → 不硬切（整坨一段）', () => {
    expect(splitPlan({ text: '一行\n二行' }, 3)).toEqual(['一行\n二行']);
  });

  it('空/空串 → []；paras 里的空串被丢掉', () => {
    expect(splitPlan({ text: '   ' }, 2)).toEqual([]);
    expect(splitPlan(null, 2)).toEqual([]);
    expect(splitPlan({ text: '', paras: ['', '  ', '甲'] }, 2)).toEqual(['甲']);
  });
});

/* ============================ 静态接线断言 ============================ */

describe('E3 静态接线（不靠行号，读源码文本）', () => {
  const code = blankComments(APP_JS);
  const bare = stripCode(APP_JS);

  it('两个空占位已删（不再是 void 占位）', () => {
    expect(code).not.toContain('function startContFlow(anchorEl, n) { void anchorEl; void n; }');
    expect(code).not.toContain('function openStylePanel(anchorEl, at) { void anchorEl; void at; }');
  });

  it('续写走三个用例：prepareContinuation / requestContinuation / recordChoice', () => {
    expect(code).toContain('prepareContinuation(');
    expect(code).toContain('requestContinuation(');
    expect(code).toContain('recordChoice(');
  });

  it('openStylePanel 体内先 removeGhost()（W10：面板开时 .ghost 数 0）', () => {
    const i = code.indexOf('function openStylePanel(');
    expect(i).toBeGreaterThan(0);
    const body = code.slice(i, code.indexOf('\n  function loadStyleCard', i));
    expect(body).toContain('removeGhost();');
    expect(body.indexOf('removeGhost();')).toBeGreaterThan(-1);
  });

  it('文风卡面板复用 #drawer 壳：data-mode="style" + 复用 cand 层', () => {
    // F11：mode 进快照（getDrawer().mode），岛侧落 data-mode="style"；cand 层改走 DialogHost（id/layer:'cand'，不新增 LAYER_PRIORITY 键）
    expect(code).toContain("mode: 'style'");
    expect(code).toContain("id: 'cand'");
    expect(code).toContain("layer: 'cand'");
    expect(code).toContain('var candHost = createReactDialogHost(layerStack);');
    expect(DRAWER_TSX).toContain("data-mode={mode === 'style' ? 'style' : undefined}");
    expect(code).not.toContain("pushLayer('cand'");
    expect(code).not.toContain("closeLayer('cand')");
  });

  it('style 模式下方向键/Enter/Tab 交还浏览器（guard 加在 drawer open 判断上）', () => {
    // F11：drawer 是否开着看 drawerShown，模式看快照 getDrawer().mode
    expect(code).toContain("if (drawerShown && getDrawer().mode !== 'style') {");
  });

  it('closeDrawer 对 style 分流（#drawerClose / scrim / renderEditor 都走得到 style 关闭）', () => {
    const i = code.indexOf('function closeDrawer(fromPop)');
    const body = code.slice(i, code.indexOf('\n  }', i));
    expect(body).toContain("if (getDrawer().mode === 'style') { closeStylePanel(fromPop); return; }");
  });

  it('applyCandidate 有 cont 分支；连写整批只 pushUndo() 一次、不 clear 撤销栈', () => {
    const i = code.indexOf('function applyCandidate()');
    const body = code.slice(i, code.indexOf('\n  }', i));
    expect(body).toContain("if (st.kind === 'cont') { applyContPlan(); return; }");
    const j = code.indexOf('function applyContPlan()');
    expect(j).toBeGreaterThan(0);
    const plan = code.slice(j, code.indexOf('\n  function openStylePanel', j));
    expect(plan).toContain('pushUndo();');
    // 不允许在连写分支里清空撤销栈（E2 断言 undoStack.clear() 恰 8 处）
    expect(plan).not.toContain('undoStack.clear()');
    expect(plan).toContain("np.className = 'para is-ai cycling'");
    expect(plan).toContain('ref.after(np)');
    expect(plan).toContain('STYLE_COPY.acceptToast(paras.length)');
  });

  it('renderCands 有 cont 分支；卡片带 data-source 与「本地草稿」徽标', () => {
    // F11：卡片 VM 归 candVMs()（app.js），排版归 DrawerIsland（React 文本节点）
    const i = code.indexOf('function candVMs()');
    expect(i).toBeGreaterThan(0);
    const vms = code.slice(i, code.indexOf('\n  /** 推快照', i));
    expect(vms).toContain("if (st.kind === 'cont')");
    expect(vms).toContain('STYLE_COPY.planCardHead(i, paras)');
    expect(code).toContain("source: isCont && st.cont ? (st.cont.source === 'model' ? 'model' : 'template') : ''");
    expect(DRAWER_TSX).toContain('data-source={isCont ? source : undefined}');
    expect(DRAWER_TSX).toContain('STYLE_COPY.localDraft');
    expect(DRAWER_TSX).toContain("'cand-text' + (isCont ? ' plan-text' : '')");
  });

  it('抽屉关闭时取消 cont 请求（AbortController.abort）', () => {
    const i = code.indexOf('function closeDrawer(fromPop)');
    const body = code.slice(i, code.indexOf('drawerSeq += 1;', i));
    expect(body).toContain('drawerState.cont.ctrl.abort()');
  });

  it('单段 ghost 三条记账（accept / cycle / dismiss）都接上', () => {
    expect(code).toContain("noteGhostChoice('accept', el, at)");
    expect(code).toContain("noteGhostChoice('cycle', ghost.el, ghost.at)");
    expect(code).toContain("noteGhostChoice('dismiss', el, at)");
  });

  it('文风卡仓是单例、经 createLocalStyleCardRepo 建；app.js 不写裸 LS 键', () => {
    expect(code).toContain('var styleRepo = createLocalStyleCardRepo({');
    expect(bare).not.toContain('ai-novel-studio:style-');
    // E2 的既有约束不退化：app.js 里仍不出现任何 'ai-novel-studio:' 裸串
    expect(bare).not.toContain('ai-novel-studio:');
  });

  it('bindStylePanel 只绑一次（启动时挂，带四个回调）', () => {
    // F11：bindStylePanel 已删 —— 四个回调改由 mountDrawer 的 actions.style* 注入
    expect(code).not.toContain('bindStylePanel(');
    expect(code).toContain("mountDrawer(document.getElementById('reactDrawer'), {");
    expect(code).toMatch(/styleClose:\s*function \(\) \{ closeStylePanel\(\); \}/);
    expect(code).toContain('styleWriteFirst: function ()');
    expect(code).toContain('styleRetry: function ()');
    expect(code).toContain('styleSwitchLayer: function (layer)');
    // 岛侧 StylePanel actions 四个也都在
    for (const k of ['close: () => actions.styleClose()', 'writeFirst: () => actions.styleWriteFirst()', 'retry: () => actions.styleRetry()', 'switchLayer: (layer) => actions.styleSwitchLayer(layer)']) {
      expect(DRAWER_TSX).toContain(k);
    }
  });

  it('state.ts 零 DOM：剥掉注释与字符串后不含 document / window', () => {
    const s = stripCode(STATE_TS);
    expect(s).not.toMatch(/\bdocument\b/);
    expect(s).not.toMatch(/\bwindow\b/);
  });

  it('view.ts / bind.ts 都不用 innerHTML（用户文本一律 textContent）', () => {
    // F11：view.ts / bind.ts → StylePanel.tsx / DrawerIsland.tsx（React 文本节点，无 innerHTML / dangerouslySetInnerHTML）
    for (const src of [STYLE_PANEL_TSX, DRAWER_TSX, DRAWER_STORE_TS]) {
      expect(src).not.toContain('innerHTML');
      expect(src).not.toContain('dangerouslySetInnerHTML');
      expect(src).not.toContain('insertAdjacentHTML');
      expect(src).not.toContain('document.write');
    }
  });

  it('view.ts 只建元素不拼 HTML：只走 createElement + textContent，三种 HTML 注入面都没有', () => {
    // F11：面板改 React —— 不再手建 DOM，文本一律 JSX 文本节点（{title} / {c.text} / STYLE_COPY.*）
    for (const bad of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'dangerouslySetInnerHTML']) {
      expect(STYLE_PANEL_TSX, `StylePanel 不该出现 ${bad}`).not.toContain(bad);
    }
    expect(STYLE_PANEL_TSX).toContain('{STYLE_COPY.emptyTitle}');
    expect(STYLE_PANEL_TSX).toContain('{STYLE_COPY.cardLine(card.paraCount, card.choiceCount)}');
    expect(DRAWER_TSX).toContain('{c.text}');
    expect(DRAWER_TSX).toContain('<span id="drawerTitle">{title}</span>');
  });

  it('usecase 的 continuation.ts 有四个用例；shell/continuation.ts 是 shim', () => {
    for (const fn of ['prepareContinuation', 'requestContinuation', 'commitContinuation', 'recordChoice']) {
      expect(USECASE_CONT).toContain(`export async function ${fn}(`);
    }
    expect(SHIM_TS).toContain("export * from '@novel/usecase'");
    expect(SHIM_TS.split('\n').filter((l) => l.trim()).length).toBeLessThanOrEqual(8);
  });

  it('usecase 不反向 import apps/**（包内源码剥后不含 apps/）', () => {
    expect(stripCode(USECASE_CONT)).not.toContain('apps/');
  });

  it('新样式只在 shell.css 的 E3 段里，且不写裸 hex、不动 5 套主题', () => {
    const css = readFileSync(new URL('../shell/shell.css', import.meta.url), 'utf8');
    const seg = css.slice(css.indexOf('features/continuation（E3）'));
    expect(seg.length).toBeGreaterThan(200);
    expect(seg).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(seg).toContain('#drawer[data-mode=\'style\'] .drawer-head');
    expect(seg).toContain('.style-panel');
    // 5 套主题的 22 个变量仍在 tokens.css（没被顺手改掉）
    const tokens = readFileSync(new URL('../ui/tokens.css', import.meta.url), 'utf8');
    for (const t of ["data-theme='graphite'", "data-theme='charcoal'", "data-theme='contrast'", "data-theme='paper'", "data-theme='day'"]) {
      expect(tokens).toContain(t);
    }
    expect(tokens).toContain('--style-w: 336px');
  });

  it('index.html 新增 #stylePanel（现有节点一个不删）', () => {
    // F11：抽屉/文风卡面板静态块已删，改由 DrawerIsland 渲染到 #reactDrawer（挂载点在 </main> 内、workbench 栅格内）
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    expect(html).toContain('id="reactDrawer"');
    expect(html).not.toContain('id="stylePanel"');
    for (const id of ['drawerTitle', 'drawerContext', 'candList', 'drawerApplyBtn', 'drawerGrabber', 'drawerClose', 'drawerScrim']) {
      expect(html, `#${id} 静态块应已删`).not.toContain(`id="${id}"`);
    }
    // 岛渲染的 DOM 契约 id 都在
    for (const id of ['drawerTitle', 'drawerContext', 'candList', 'drawerApplyBtn', 'drawerGrabber', 'drawerClose']) {
      expect(DRAWER_TSX).toContain(`id="${id}"`);
    }
  });
});

/* ============================ data/style-card-store ============================ */

function memStore(seed: Record<string, string> = {}): { data: Record<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void } {
  const data: Record<string, string> = { ...seed };
  return {
    data,
    getItem: (k) => (k in data ? data[k]! : null),
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

describe('style-card-store · 本地 StyleCardRepo', () => {
  it('两个存储键是新键（与 7 个旧键不重叠）', () => {
    expect(STYLE_STORAGE_KEYS.choices).toBe('ai-novel-studio:style-choices-v1');
    expect(STYLE_STORAGE_KEYS.rules).toBe('ai-novel-studio:style-rules-v1');
  });

  it('空仓 → ok:true + 一张 ready:false 的卡（不是 null、不是 ok:false）', async () => {
    const repo = createLocalStyleCardRepo({ getBookId: () => 'w1', getSamples: () => [], storage: memStore() });
    const r = await repo.getCard();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.card.ready).toBe(false);
      expect(r.card.choiceCount).toBe(0);
      expect(r.card.metrics).toBeNull();
    }
  });

  it('recordChoice 落盘 + 读回；同 id 重复写是 no-op（幂等）', async () => {
    const st = memStore();
    const repo = createLocalStyleCardRepo({ getBookId: () => 'w1', getSamples: () => [], storage: st });
    const ev = { id: 'e1', workId: 'w1', kind: 'accept' as const, anchorRef: { docId: 'd1', paraId: 'p1', at: 2 } };
    await repo.recordChoice(ev);
    await repo.recordChoice(ev);
    const stored = JSON.parse(st.data[STYLE_STORAGE_KEYS.choices] ?? '[]');
    expect(stored).toHaveLength(1);
    const r = await repo.getCard();
    if (r.ok) expect(r.card.choiceCount).toBe(1);
  });

  it('攒够 8 次不同锚点的选择 → card.ready === true', async () => {
    const st = memStore();
    const repo = createLocalStyleCardRepo({
      getBookId: () => 'w1',
      getSamples: () => [{ chapter: '第 1 章', para: '1', text: '他推开门。', ai: false }],
      storage: st,
    });
    for (let i = 0; i < 8; i += 1) {
      await repo.recordChoice({ id: `e${i}`, workId: 'w1', kind: 'accept', anchorRef: { docId: 'd1', paraId: `p${i}`, at: 3 } });
    }
    const r = await repo.getCard();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.card.choiceCount).toBe(8);
      expect(r.card.ready).toBe(true);
    }
  });

  it('JSON 坏 → ok:false（不是空卡；UI 走错误态 + 重试）', async () => {
    const st = memStore({ [STYLE_STORAGE_KEYS.choices]: '{not json' });
    const repo = createLocalStyleCardRepo({ getBookId: () => 'w1', getSamples: () => [], storage: st });
    const r = await repo.getCard();
    expect(r.ok).toBe(false);
  });

  it('存储抛错：读 → ok:false；写 → 静默吞掉（不打断交互）', async () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const repo = createLocalStyleCardRepo({ getBookId: () => 'w1', getSamples: () => [], storage: broken });
    const r = await repo.getCard();
    expect(r.ok).toBe(false);
    await expect(
      repo.recordChoice({ id: 'e1', workId: 'w1', kind: 'accept', anchorRef: { docId: 'd', paraId: 'p', at: 0 } }),
    ).resolves.toBeUndefined();
  });

  it('setRuleEnabled：写规则覆盖并折回卡（rule 在卡里时 enabled 跟着变）', async () => {
    const st = memStore();
    const choices = Array.from({ length: 8 }, (_, i) => ({
      id: `e${i}`,
      workId: 'w1',
      kind: 'accept' as const,
      anchorRef: { docId: 'd1', paraId: `p${i}`, at: 1 },
      meta: { rule: { kind: 'ban' as const, text: '别写「仿佛」。' } },
    }));
    st.data[STYLE_STORAGE_KEYS.choices] = JSON.stringify(choices);
    const repo = createLocalStyleCardRepo({ getBookId: () => 'w1', getSamples: () => [], storage: st });
    const before = await repo.getCard();
    expect(before.ok).toBe(true);
    if (!before.ok) return;
    const ruleId = before.card.rules[0]?.id ?? '';
    expect(ruleId).toBeTruthy();
    const toggled = await repo.setRuleEnabled(ruleId, false);
    expect(toggled.ok).toBe(true);
    if (toggled.ok) expect(toggled.card.rules.find((r) => r.id === ruleId)?.enabled).toBe(false);
    // 覆盖落盘
    expect(JSON.parse(st.data[STYLE_STORAGE_KEYS.rules] ?? '{}')[ruleId]).toBe(false);
  });

  it('setRuleEnabled 写失败 → ok:false（write-failed）', async () => {
    const st = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    const repo = createLocalStyleCardRepo({ getBookId: () => 'w1', getSamples: () => [], storage: st });
    const r = await repo.setRuleEnabled('r1', true);
    expect(r.ok).toBe(false);
  });

  it('style-card-store 不写 window / document（只用 globalThis）', () => {
    const s = stripCode(STORE_TS);
    expect(s).not.toMatch(/\bdocument\b/);
    expect(s).not.toMatch(/\bwindow\b/);
    expect(s).toContain('globalThis');
  });
});
