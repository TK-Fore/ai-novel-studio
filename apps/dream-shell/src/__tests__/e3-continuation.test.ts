/**
 * E3「续写用例」：文风卡面板纯状态 + 静态接线 + 本地文风卡仓。
 *
 * 三块：
 *   1) `ui/features/continuation/state.ts` 的纯函数与全部文案（零 DOM，node 直接跑）；
 *   2) 静态接线断言（读 app.js / 源文件，用 e2-source 的 `blankComments` 只剥注释、留字符串）；
 *   3) `data/style-card-store.ts`（本地 StyleCardRepo：幂等、JSON 坏 → ok:false、开关覆盖）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import { renderStylePanel } from '../ui/features/continuation/view.js';
import { bindStylePanel } from '../ui/features/continuation/bind.js';
import { blankComments } from './e2-source.js';
import { createLocalStyleCardRepo, STYLE_STORAGE_KEYS } from '../data/style-card-store.js';

const APP_JS = readFileSync(new URL('../shell/app.js', import.meta.url), 'utf8');
const STATE_TS = readFileSync(new URL('../ui/features/continuation/state.ts', import.meta.url), 'utf8');
const VIEW_TS = readFileSync(new URL('../ui/features/continuation/view.ts', import.meta.url), 'utf8');
const BIND_TS = readFileSync(new URL('../ui/features/continuation/bind.ts', import.meta.url), 'utf8');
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
  it('createStylePanel：关着、layer=mine、无锚点无卡、idle', () => {
    expect(createStylePanel()).toEqual({
      open: false,
      layer: 'mine',
      anchor: null,
      card: null,
      cardStatus: 'idle',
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
    expect(code).toContain("drawer.dataset.mode = 'style'");
    expect(code).toContain("removeAttribute('data-mode')");
    // 复用 cand 层（不新增 LAYER_PRIORITY 键）
    expect(code).toContain("pushLayer('cand', function () { closeStylePanel(true); })");
    expect(code).toContain("closeLayer('cand')");
  });

  it('style 模式下方向键/Enter/Tab 交还浏览器（guard 加在 drawer open 判断上）', () => {
    expect(code).toContain("if (drawer.classList.contains('open') && drawer.dataset.mode !== 'style') {");
  });

  it('closeDrawer 对 style 分流（#drawerClose / scrim / renderEditor 都走得到 style 关闭）', () => {
    const i = code.indexOf('function closeDrawer(fromPop)');
    const body = code.slice(i, code.indexOf('\n  }', i));
    expect(body).toContain("if (drawer.dataset.mode === 'style') { closeStylePanel(fromPop); return; }");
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
    expect(code).toContain("if (drawerState.kind === 'cont') { renderContCands(); return; }");
    expect(code).toContain('function renderContCands()');
    expect(code).toContain('b.dataset.source = src;');
    expect(code).toContain('STYLE_COPY.localDraft');
    expect(code).toContain('STYLE_COPY.planCardHead(i, paras)');
    expect(code).toContain("body.className = 'cand-text plan-text'");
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
    expect(code).toContain('bindStylePanel(stylePanel, {');
    expect(code).toMatch(/onClose:\s*function \(\) \{ closeStylePanel\(\); \}/);
    expect(code).toContain('onWriteFirst: function ()');
    expect(code).toContain('onRetry: function ()');
    expect(code).toContain('onSwitchLayer: function (layer)');
  });

  it('state.ts 零 DOM：剥掉注释与字符串后不含 document / window', () => {
    const s = stripCode(STATE_TS);
    expect(s).not.toMatch(/\bdocument\b/);
    expect(s).not.toMatch(/\bwindow\b/);
  });

  it('view.ts / bind.ts 都不用 innerHTML（用户文本一律 textContent）', () => {
    expect(VIEW_TS).not.toContain('innerHTML');
    expect(BIND_TS).not.toContain('innerHTML');
  });

  it('view.ts 只建元素不拼 HTML：只走 createElement + textContent，三种 HTML 注入面都没有', () => {
    for (const bad of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write']) {
      expect(VIEW_TS, `view.ts 不该出现 ${bad}`).not.toContain(bad);
    }
    expect(VIEW_TS).toContain("document.createElement(tag)");
    expect(VIEW_TS).toContain('node.textContent = text');
    expect(VIEW_TS).toContain("host.textContent = ''");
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
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    expect(html).toContain('id="stylePanel"');
    expect(html).toContain('class="style-panel"');
    // 现网抽屉那几块还在
    for (const id of ['drawerTitle', 'drawerContext', 'candList', 'drawerApplyBtn', 'drawerGrabber', 'drawerClose']) {
      expect(html).toContain(`id="${id}"`);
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


/* ============================ view.ts / bind.ts（stub document 的极简 DOM） ============================ */

/** 极简 Element：view.ts 用到的字段与 API 全在这里（不引 jsdom，node 环境直接跑）。 */
interface MiniEl {
  tagName: string;
  className: string;
  hidden: boolean;
  type: string;
  textContent: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  style: Record<string, string>;
  children: MiniEl[];
  parentElement: MiniEl | null;
  classList: { add(c: string): void; remove(c: string): void; contains(c: string): boolean };
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  appendChild(c: MiniEl): MiniEl;
  addEventListener(t: string, fn: (e: unknown) => void): void;
  removeEventListener(t: string, fn: (e: unknown) => void): void;
  /** 测试用：模拟点击（沿 parentElement 冒泡到监听器）。 */
  click(): void;
  contains(node: MiniEl | null): boolean;
  closest(sel: string): MiniEl | null;
  querySelector(sel: string): MiniEl | null;
  /** 测试用：按条件收集整棵子树。 */
  all(pred: (e: MiniEl) => boolean): MiniEl[];
  /** 本元素的监听表（click 冒泡时按祖先逐个取）。 */
  __listeners: Map<string, Array<(e: unknown) => void>>;
}

function miniEl(tag: string): MiniEl {
  const attrs: Record<string, string> = {};
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  let text = '';
  const el: MiniEl = {
    tagName: tag.toUpperCase(),
    className: '',
    hidden: false,
    type: '',
    get textContent(): string {
      return text;
    },
    set textContent(v: string) {
      // 真 DOM 的语义：写 textContent 会把子节点全丢掉（view.ts 的「整块重建」靠这个）
      text = String(v ?? '');
      el.children.length = 0;
    },
    dataset: {},
    attrs,
    style: {},
    children: [],
    parentElement: null,
    classList: {
      add: (c) => {
        const parts = el.className.split(/\s+/).filter(Boolean);
        if (!parts.includes(c)) parts.push(c);
        el.className = parts.join(' ');
      },
      remove: (c) => {
        el.className = el.className.split(/\s+/).filter((x) => x && x !== c).join(' ');
      },
      contains: (c) => el.className.split(/\s+/).filter(Boolean).includes(c),
    },
    setAttribute: (k, v) => {
      attrs[k] = String(v);
    },
    // 真 DOM 里 dataset.x 就是属性 data-x；这里让 getAttribute 也认 dataset（view.ts 用 dataset 写、bind.ts 用 getAttribute 读）
    getAttribute: (k) => {
      if (k in attrs) return attrs[k] as string;
      if (k.startsWith('data-')) {
        const key = k.slice(5).replace(/-([a-z])/g, (_x, c: string) => c.toUpperCase());
        if (key in el.dataset) return el.dataset[key] as string;
      }
      return null;
    },
    appendChild: (c) => {
      c.parentElement = el;
      el.children.push(c);
      return c;
    },
    addEventListener: (t, fn) => {
      const list = listeners.get(t) ?? [];
      list.push(fn);
      listeners.set(t, list);
    },
    removeEventListener: (t, fn) => {
      const list = listeners.get(t);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    click() {
      let cur: MiniEl | null = el;
      while (cur) {
        for (const fn of cur.__listeners.get('click') ?? []) fn({ target: el, currentTarget: cur });
        cur = cur.parentElement;
      }
    },
    contains: (node) => {
      if (!node) return false;
      let cur: MiniEl | null = node;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    closest(sel) {
      const parts = sel.split(',').map((x) => x.trim()).filter(Boolean);
      let cur: MiniEl | null = el;
      while (cur) {
        for (const part of parts) {
          if (matches(cur, part)) return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(sel) {
      const hit = el.all((e) => matches(e, sel));
      return hit[0] ?? null;
    },
    __listeners: listeners,
    all(pred) {
      const out: MiniEl[] = [];
      const walk = (n: MiniEl): void => {
        for (const c of n.children) {
          if (pred(c)) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
  };
  return el;
}

/** 只支持 `.cls` / `[data-x]` / `[data-x="v"]` 三种选择器（bind.ts 与测试够用）。 */
function matches(e: MiniEl, sel: string): boolean {
  if (sel.startsWith('.')) return e.className.split(/\s+/).includes(sel.slice(1));
  const m = sel.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
  if (!m) return false;
  const name = m[1] as string;
  const want = m[2];
  const val = name.startsWith('data-')
    ? (e.dataset[name.slice(5).replace(/-([a-z])/g, (_x, c: string) => c.toUpperCase())] ?? e.attrs[name] ?? null)
    : (e.attrs[name] ?? null);
  if (val === null) return false;
  return want === undefined ? true : val === want;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubDoc(): void {
  vi.stubGlobal('document', {
    createElement: (tag: string) => miniEl(tag),
    createTextNode: (t: string) => {
      const n = miniEl('#text');
      n.textContent = t;
      return n;
    },
  });
}

const asHost = (e: MiniEl): HTMLElement => e as unknown as HTMLElement;

describe('view.ts · renderStylePanel（只读面板，空态无任何输入控件）', () => {
  it('空态：标题 / 正文 / 进度条（role=progressbar aria-valuenow）/ 两个出口按钮，且**没有** input/textarea', () => {
    stubDoc();
    const host = miniEl('div');
    const zero = buildStyleCard([], []);
    renderStylePanel(asHost(host), stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), zero));
    const texts = host.all(() => true).map((e) => e.textContent).join('|');
    expect(texts).toContain('还没有你的文风卡');
    expect(texts).toContain('攒到 8 次');
    expect(texts).toContain('已攒 0 / 8');
    const meter = host.all((e) => e.getAttribute('role') === 'progressbar')[0];
    expect(meter).toBeTruthy();
    expect(meter?.getAttribute('aria-valuemin')).toBe('0');
    expect(meter?.getAttribute('aria-valuemax')).toBe('8');
    expect(meter?.getAttribute('aria-valuenow')).toBe('0');
    expect(host.all((e) => e.dataset.styleAct === 'write').length).toBe(1);
    expect(host.all((e) => e.dataset.styleAct === 'guide').length).toBe(1);
    // 空态**没有任何输入控件**（这是红线，不是风格问题）
    const inputs = host.all((e) => e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT');
    expect(inputs).toEqual([]);
  });

  it('空态的「了解规则卡是什么」按钮带 aria-expanded=false，3 行说明初始 hidden', () => {
    stubDoc();
    const host = miniEl('div');
    renderStylePanel(asHost(host), stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), buildStyleCard([], [])));
    const guideBtn = host.all((e) => e.dataset.styleAct === 'guide')[0];
    expect(guideBtn?.getAttribute('aria-expanded')).toBe('false');
    const guide = host.all((e) => e.className.includes('style-guide'))[0];
    expect(guide?.hidden).toBe(true);
    expect(guide?.children).toHaveLength(3);
  });

  it('loading 态：一行「正在读你的文风卡…」，不摆空表单也不摆卡', () => {
    stubDoc();
    const host = miniEl('div');
    renderStylePanel(asHost(host), openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }));
    const texts = host.all(() => true).map((e) => e.textContent).join('|');
    expect(texts).toContain('正在读你的文风卡');
    expect(texts).not.toContain('还没有你的文风卡');
    expect(host.all((e) => e.getAttribute('role') === 'progressbar')).toEqual([]);
  });

  it('error 态：给错误文案 + 重试按钮（retry），不给空态那套', () => {
    stubDoc();
    const host = miniEl('div');
    renderStylePanel(asHost(host), stylePanelFailed(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 })));
    const texts = host.all(() => true).map((e) => e.textContent).join('|');
    expect(texts).toContain(STYLE_COPY.errorText);
    expect(host.all((e) => e.dataset.styleAct === 'retry').length).toBe(1);
    expect(texts).not.toContain('还没有你的文风卡');
  });

  it('只读卡：cardLine / 读感 4 行 / 规则行（符号+文案），**没有开关与编辑入口**', () => {
    stubDoc();
    const host = miniEl('div');
    const card = readyCard();
    expect(card.ready).toBe(true);
    const withRules: StyleCard = {
      ...card,
      rules: [{ id: 'r1', kind: 'ban', text: '别写「仿佛」。', enabled: true }],
    };
    renderStylePanel(asHost(host), stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), withRules));
    const texts = host.all(() => true).map((e) => e.textContent).join('|');
    expect(texts).toContain(STYLE_COPY.cardLine(withRules.paraCount, withRules.choiceCount));
    expect(texts).toContain(STYLE_COPY.readOnlyNote);
    expect(texts).toContain('⊘');
    expect(texts).toContain('别写「仿佛」。');
    // 只读：没有 checkbox / input / 开关按钮 / 任何可编辑控件
    expect(host.all((e) => e.tagName === 'INPUT' || e.tagName === 'CHECKBOX')).toEqual([]);
    expect(host.all((e) => e.getAttribute('role') === 'switch')).toEqual([]);
    // 规则的 enabled 只作为 data-enabled 展示，不产生交互控件
    expect(host.all((e) => e.dataset.enabled === 'true').length).toBe(1);
  });

  it('顶部：标题「换个写法」+ 两个 tab（role=tab, aria-selected）+ 关闭按钮', () => {
    stubDoc();
    const host = miniEl('div');
    renderStylePanel(asHost(host), stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), readyCard()));
    const texts = host.all(() => true).map((e) => e.textContent);
    expect(texts).toContain('换个写法');
    const tabs = host.all((e) => e.getAttribute('role') === 'tab');
    expect(tabs).toHaveLength(2);
    expect(tabs.map((t) => t.dataset.styleLayer)).toEqual(['tune', 'mine']);
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    expect(tabs.map((t) => t.dataset.active)).toEqual(['false', 'true']);
    expect(host.all((e) => e.dataset.styleAct === 'close').length).toBe(1);
    // 所有按钮都是 type=button（不许在面板里「提交表单」）
    for (const b of host.all((e) => e.tagName === 'BUTTON')) expect(b.type).toBe('button');
  });

  it('tab 的选中态不用 --ai 紫（W11）：只挂 is-active + data-active，颜色交给 CSS 的 --brand 系', () => {
    stubDoc();
    const host = miniEl('div');
    renderStylePanel(asHost(host), stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), readyCard()));
    const mine = host.all((e) => e.dataset.styleLayer === 'mine')[0];
    expect(mine?.dataset.active).toBe('true');
    expect(mine?.classList.contains('is-active')).toBe(true);
    // view.ts 本身不写任何颜色（颜色只在 shell.css 里，且用 var(--brand*)）
    const styleCss = readFileSync(new URL('../shell/shell.css', import.meta.url), 'utf8');
    const seg = styleCss.slice(styleCss.indexOf('features/continuation（E3）'));
    expect(seg).toContain('.style-tab[data-active=\'true\'] { background: var(--brand-soft); color: var(--brand);');
    expect(seg).not.toContain('var(--ai-soft); font-weight');
    // W11 整条：E3 段（文风卡面板 + 续写方案卡）不许出现 --ai / --ai-soft（唯一例外「生效小 ✦」）。
    // 这里没有 ✦ 用色，所以整段零 --ai 才算对。
    expect(seg).not.toMatch(/var\(--ai(\)|-soft\))/);
  });

  it('layer=tune 本期只占位：一行说明，不渲染空态那套', () => {
    stubDoc();
    const host = miniEl('div');
    renderStylePanel(asHost(host), openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }, { layer: 'tune' }));
    const texts = host.all(() => true).map((e) => e.textContent).join('|');
    expect(texts).toContain(STYLE_COPY.tuneNote);
    expect(texts).not.toContain('还没有你的文风卡');
  });

  it('重渲染是整块重建（旧内容不残留）：空态 → 有卡后旧文案消失', () => {
    stubDoc();
    const host = miniEl('div');
    renderStylePanel(asHost(host), stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), buildStyleCard([], [])));
    expect(host.all(() => true).map((e) => e.textContent).join('|')).toContain('还没有你的文风卡');
    renderStylePanel(asHost(host), stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), readyCard()));
    expect(host.all(() => true).map((e) => e.textContent).join('|')).not.toContain('还没有你的文风卡');
  });
});

describe('bind.ts · bindStylePanel（一个 click 监听 + 返回解绑）', () => {
  function mount(state = stylePanelWithCard(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 }), buildStyleCard([], []))) {
    stubDoc();
    const host = miniEl('div');
    renderStylePanel(asHost(host), state);
    return host;
  }

  it('点 [data-style-act="close"] → onClose 一次；返回的解绑函数能让它不再触发', () => {
    const host = mount();
    let closes = 0;
    const off = bindStylePanel(asHost(host), { onClose: () => (closes += 1) });
    host.all((e) => e.dataset.styleAct === 'close')[0]!.click();
    expect(closes).toBe(1);
    off();
    host.all((e) => e.dataset.styleAct === 'close')[0]!.click();
    expect(closes).toBe(1);
  });

  it('空态主按钮「先去写」→ onWriteFirst；次按钮 guide 只展开/收起 3 行（不动回调）', () => {
    const host = mount();
    let writes = 0;
    bindStylePanel(asHost(host), { onWriteFirst: () => (writes += 1) });
    host.all((e) => e.dataset.styleAct === 'write')[0]!.click();
    expect(writes).toBe(1);
    const guideBtn = host.all((e) => e.dataset.styleAct === 'guide')[0]!;
    const guide = host.all((e) => e.className.includes('style-guide'))[0]!;
    expect(guide.hidden).toBe(true);
    guideBtn.click();
    expect(guide.hidden).toBe(false);
    expect(guideBtn.getAttribute('aria-expanded')).toBe('true');
    guideBtn.click();
    expect(guide.hidden).toBe(true);
    expect(guideBtn.getAttribute('aria-expanded')).toBe('false');
  });

  it('error 态的 retry → onRetry；两个 tab → onSwitchLayer(layer)', () => {
    const host = mount(stylePanelFailed(openStylePanelState({ docId: 'd', paraId: 'p', at: 0 })));
    let retries = 0;
    const layers: string[] = [];
    bindStylePanel(asHost(host), { onRetry: () => (retries += 1), onSwitchLayer: (l) => layers.push(l) });
    host.all((e) => e.dataset.styleAct === 'retry')[0]!.click();
    expect(retries).toBe(1);
    host.all((e) => e.dataset.styleLayer === 'tune')[0]!.click();
    host.all((e) => e.dataset.styleLayer === 'mine')[0]!.click();
    expect(layers).toEqual(['tune', 'mine']);
  });

  it('点面板空白处（没有 data-style-* 的节点）什么都不触发', () => {
    const host = mount();
    let any = 0;
    bindStylePanel(asHost(host), {
      onClose: () => (any += 1),
      onWriteFirst: () => (any += 1),
      onRetry: () => (any += 1),
      onSwitchLayer: () => (any += 1),
    });
    host.click();
    expect(any).toBe(0);
  });

  it('host 为 null 时安全（返回 no-op 解绑）', () => {
    const off = bindStylePanel(null as unknown as HTMLElement, {});
    expect(typeof off).toBe('function');
    expect(() => off()).not.toThrow();
  });
});
