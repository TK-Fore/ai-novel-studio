/**
 * commands/continuation-drawer.ts（Phase 1）：候选抽屉、续写候选、文风卡（原 app.js 530–1003 段）。
 *
 * 跨模块调用一律走 ctx.commands.<域>.<fn>()；同域互调保持模块内函数直接引用。
 * app.js 注册顺序保证：editor（选区/撤销）→ drawer → ghost；deps 里的晚声明句柄（sheetDlg 等）由 getter 注入。
 */

import {
  ghostMultiCandidates,
  prepareContinuation,
  requestContinuation,
  recordChoice,
  TO_NEXT_NODE_COPY,
  CONTINUATION_TEMPLATE_SINGLE,
} from '../continuation';
import {
  openStylePanelState,
  stylePanelLoading,
  stylePanelWithCard,
  stylePanelFailed,
  styleToggleRule as toggleRuleState,
  styleResetDraft,
  styleApplyDiff,
  styleEnabledRules,
  stylePanelApplying,
  stylePanelApplied,
  stylePanelApplyFailed,
  STYLE_COPY,
  splitPlan,
} from '../../ui/features/continuation/state';
import { createReactDialogHost } from '../../ui/kit/react';
import { layerStack } from '../../ui/services/layer-stack';
import { getActiveAdapter, getModelSummary } from '../model-settings';
import { recordError } from '../error-log';
import { toast } from '../../ui/features/feedback/toast-bridge';
import { getDrawer, setDrawer } from '../../ui/features/drawer/drawer-store';
import { candidatesFor } from '../seed-data';

export interface DrawerDeps {
  activeDoc(): { id: string; title: string; paras: any[] } | null;
  docById(id: string): { id: string; title: string; paras: any[] } | null;
  isMobile(): boolean;
  now(): number;
  textLen(s: string): number;
  uid(prefix?: string): string;
  currentBookId(): string;
  prose: any;
  workbench: any;
  styleRepo: any;
  styleCardStore(): any;
  undoStack: any;
  exportOpts(): any;
  host: {
    getSavedSel(): any;
    setSavedSel(v: any): void;
    getLastAccept(): any;
    setLastAccept(v: any): void;
    getGhost(): any;
    setGhost(v: any): void;
  };
  /** 晚声明句柄（Phase 1 仍在 app.js 定义）：调用时才取值。 */
  late: {
    sheetDlg: any; settingsDlg: any; exportDlg: any; trashDlg: any; logDlg: any; dreamLayer: any;
    renderDocList(): void;
  };
}

export function createDrawerCommands(ctx: any, deps: DrawerDeps) {
  const { activeDoc, docById, isMobile, textLen, uid, prose, workbench, styleRepo } = deps;
  const commands = () => ctx.commands as any;

  /* ---- 候选抽屉（F11：#2 双态 —— 桌面 ≥1240 纯 <aside> 栅格第三列；<1240 HostedDialog layer:'cand'；岛见 ui/features/drawer/）----
     「续写」不走抽屉：选区工具条的「续写」在 openDrawer 最前面分流到 startGhostFlow（at=选区.to，只增不改）。 */
  // kind: null（改写族）/ 'cont'（连写 2/3 段）；cont 只对连写有效，改写族各字段一字不变
  var drawerState = { action: null, cands: [], idx: 0, sel: null, touched: false, loading: false, live: false, adapter: null, kind: null, cont: null, candParas: [] } as any;
  var drawerSeq = 0;
  var drawerShown = false;                 // 抽屉/文风卡面板 UI 是否展开（Esc 关层回调时栈已摘，不能拿 candDlg.isOpen() 当据）
  var drawerO = { title: '', ctx: { lead: '', doc: '', tail: '' } }; // 标题 / 带入行（推快照）

  /* 开合真源 = candHost/candDlg（createReactDialogHost → layer:'cand'，prio 50，占一条历史）；
   * Esc 唯一权威仍是 layerStack.closeTop()（岛侧 escClosable={false} 不吞）→ onOpenChange(false,'layer') → closeDrawer(true)；
   * closeDrawer 对 style 模式分流 closeStylePanel(true)（与旧 pushLayer('cand', …) 回调等价）。 */
  var candHost = createReactDialogHost(layerStack);
  var candDlg = candHost.register({
    id: 'cand',
    layer: 'cand',
    onOpenChange: function (open: boolean, from: string) {
      if (!open && from === 'layer') closeDrawer(true);
    },
  });

  function shortErr(err: any): string {
    const m = err && err.message ? String(err.message) : String(err);
    return m.length > 72 ? m.slice(0, 72) + '…' : m;
  }
  function candidateRequest(action: any, selText: string, paraFull: string, n: number): any {
    const sys = '你是中文小说写作助手。只输出候选正文，不要解释，不要输出多余内容。';
    // 只用「改」组动作（改写/扩写/精简）——「续写」已分流到 startGhostFlow，不再经过抽屉。
    const ask = '请对下面这段小说做「' + action + '」，给出 ' + n + ' 个不同版本。每个版本单独一行，以「1. 」「2. 」开头，行内不要换行。\n\n原句：\n' + selText + '\n\n所在段落：\n' + paraFull;
    return {
      messages: [{ role: 'system', content: sys }, { role: 'user', content: ask }],
      temperature: 0.9,
      maxTokens: 700
    };
  }
  function parseCandidates(text: string, max: number): string[] {
    const lines = String(text || '').replace(/\r/g, '').split('\n').map(function (l: string) { return l.trim(); }).filter(Boolean);
    const out: string[] = [];
    lines.forEach(function (l: string) {
      const m = l.match(/^(?:[-*•]\s*)?(?:\d+\s*[.、)）]\s*|版本\s*\d+\s*[:：]\s*)?(.*)$/);
      const v0 = String(m && m[1] != null ? m[1] : l).trim();
      const v = v0.replace(/^[「『“"'《]+/, '').replace(/[」』”"'》]+$/, '').trim();
      if (v && out.indexOf(v) < 0) out.push(v);
    });
    return out.slice(0, max);
  }
  function showDrawerShell(): void {
    drawerShown = true;
    workbench.classList.add('drawer-open');
    if (!candDlg.isOpen()) candDlg.open();
    (ctx.commands as any).editor.hideToolbar();
  }
  function ctxSel(sel: any): any {
    const doc = activeDoc();
    return { lead: '带入：', doc: (doc && doc.title) || '未命名', tail: ' · 选区 ' + textLen(sel.text) + ' 字' };
  }
  /** 候选卡 VM（改写族带字数差；连写族带 planner 卡头）。 */
  function candVMs() {
    const st = drawerState;
    if (st.loading || !st.cands.length) return [];
    if (st.kind === 'cont') {
      const toNext = !!st.cont && st.cont.mode === 'to-next-node';
      return st.cands.map(function (text: string, i: number) {
        const paras = st.candParas[i] || [text];
        const head = toNext
          ? TO_NEXT_NODE_COPY.title + (st.cont.nextLabel ? ' · 写到 ' + st.cont.nextLabel : '') + ' · 共 ' + textLen(paras.join('')) + ' 字'
          : STYLE_COPY.planCardHead(i, paras);
        return { idx: i, active: i === st.idx, text: text, label: head };
      });
    }
    const baseLen = st.sel ? textLen(st.sel.text) : 0;
    return st.cands.map(function (c: string, i: number) {
      const d = textLen(c) - baseLen;
      return { idx: i, active: i === st.idx, text: c, delta: (d >= 0 ? '+' : '') + d + ' 字' };
    });
  }
  /** 推快照（title / ctx / loading / cands 全由 app.js 决定；岛只排版）。 */
  function pushDrawer() {
    const st = drawerState;
    const loading = !!st.loading;
    const isCont = st.kind === 'cont';
    setDrawer({
      mode: 'cand',
      title: drawerO.title,
      ctx: drawerO.ctx,
      loading: loading,
      loadingText: loading ? (isCont ? STYLE_COPY.planLoading : ('正在调用 ' + (getModelSummary().text || '模型') + '，请稍候…')) : '',
      isCont: isCont,
      source: isCont && st.cont ? (st.cont.source === 'model' ? 'model' : 'template') : '',
      cands: candVMs(),
      style: null,
    });
  }
  function renderCands(): void { pushDrawer(); }

  function openDrawer(action: string): void {
    const savedSel = deps.host.getSavedSel();
    if (!savedSel) return;
    // 「续写」= 接组（只增不改），不进抽屉：以选区尾为 at 就地起 ghost（先抓 savedSel，再清选区）。
    if (action === '续写') {
      const sel0 = savedSel, at0 = sel0.to;
      (ctx.commands as any).editor.clearSelection();
      (ctx.commands as any).editor.hideToolbar();
      (ctx.commands as any).ghost.startGhostFlow(sel0.para, at0);
      return;
    }
    (ctx.commands as any).ghost.removeGhost();
    const sel = savedSel;
    const paraFull = (ctx.commands as any).editor.paraText(sel.para);
    const adapter = getActiveAdapter();
    const seq = ++drawerSeq;
    drawerO.ctx = ctxSel(sel);
    if (adapter) {
      const want = 4;
      drawerState = { action: action, cands: [], idx: 0, sel: sel, touched: false, loading: true, live: true, adapter: adapter, kind: null, cont: null, candParas: [] };
      drawerO.title = action + ' · 正在生成…';
      renderCands();
      showDrawerShell();
      adapter.generate(candidateRequest(action, sel.text, paraFull, want))
        .then(function (text: string) {
          if (seq !== drawerSeq || !drawerState.live) return;
          const cands = parseCandidates(text, want);
          if (!cands.length) throw new Error('模型返回为空');
          drawerState.loading = false;
          drawerState.cands = cands;
          drawerState.idx = 0;
          if (isMobile() && cands.length === 1) { applyCandidate(); return; }
          drawerO.title = action + ' · ' + cands.length + ' 个写法';
          renderCands();
        })
        .catch(function (err: any) {
          if (seq !== drawerSeq || !drawerState.live) return;
          if (err && err.name === 'AbortError') return;
          recordError('model.generate', err, 'drawer:' + action);
          toast('模型调用失败，已退回离线模板：' + shortErr(err));
          const cands = candidatesFor(action, sel.text, paraFull);
          drawerState.loading = false;
          drawerState.cands = cands;
          drawerState.idx = 0;
          if (isMobile() && cands.length === 1) { applyCandidate(); return; }
          drawerO.title = action + ' · ' + cands.length + ' 个写法';
          renderCands();
        });
      return;
    }
    const cands = candidatesFor(action, sel.text, paraFull);
    drawerState = { action: action, cands: cands, idx: 0, sel: sel, touched: false, loading: false, live: false, adapter: null, kind: null, cont: null, candParas: [] };
    if (isMobile() && cands.length === 1) { applyCandidate(); return; }
    drawerO.title = action + ' · ' + cands.length + ' 个写法';
    renderCands();
    showDrawerShell();
  }
  /** 卡片点击回注：手机「先选（idx/touched），再点同一张采纳」；桌面直接采纳。 */
  // @ts-ignore 静态断言按 `function pickCand(i)` 字面定位（参数注解会破坏 indexOf）
  function pickCand(i) {
    if (isMobile()) {
      if (drawerState.idx === i && drawerState.touched) { applyCandidate(); return; }
      drawerState.idx = i;
      drawerState.touched = true;
      pushDrawer();
      return;
    }
    drawerState.idx = i;
    applyCandidate();
  }
  function moveCand(d: number): void {
    const n = drawerState.cands.length; if (!n) return;
    drawerState.idx = (drawerState.idx + d + n) % n;
    pushDrawer();
    const active = document.querySelector('#candList [data-active="true"]');
    if (active && (active as any).scrollIntoView) (active as any).scrollIntoView({ block: 'nearest' });
  }
  // @ts-ignore 静态断言按 `function closeDrawer(fromPop)` 字面定位
  function closeDrawer(fromPop) {
    // 文风卡面板也住在这个壳里：它有自己的关闭路径（摘 cand 层、清 mode）
    if (getDrawer().mode === 'style') { closeStylePanel(fromPop); return; }
    if (drawerState.adapter) {
      try { drawerState.adapter.cancel(); } catch (e) {}
      drawerState.adapter = null;
    }
    if (drawerState.cont && drawerState.cont.ctrl) {
      try { drawerState.cont.ctrl.abort(); } catch (e) {}
      drawerState.cont.ctrl = null;
    }
    drawerSeq += 1;
    drawerState.live = false;
    drawerState.loading = false;
    // 关一次就把「连写」上下文清干净：抽屉关着时 applyCandidate()（如手机采纳条误触）不得再插一遍
    drawerState.kind = null;
    drawerState.cont = null;
    drawerState.candParas = [];
    if (!drawerShown) return;
    drawerShown = false;
    workbench.classList.remove('drawer-open');
    drawerState.touched = false;
    setDrawer({ mode: 'cand', title: '', ctx: { lead: '', doc: '', tail: '' }, loading: false, loadingText: '', isCont: false, source: '', cands: [], style: null });
    if (!fromPop) candDlg.close();
    setTimeout((ctx.commands as any).editor.updateToolbar, 0);
  }
  function applyCandidate() {
    const st = drawerState;
    if (st.kind === 'cont') { applyContPlan(); return; }
    if (!st.sel || !st.cands.length) return;
    const el = st.sel.para;
    if (!el.isConnected) { closeDrawer(undefined); return; }
    ctx.doc.tx('applyCandidate', function () {
      const base = (ctx.commands as any).editor.paraText(el);
      const next = base.slice(0, st.sel.from) + st.cands[st.idx] + base.slice(st.sel.to);
      el.textContent = next;
      el.classList.add('is-ai');
      el.classList.add('cycling');
      setTimeout(function () { el.classList.remove('cycling'); }, 520);
      deps.host.setLastAccept(null);
      closeDrawer(undefined);
      (ctx.commands as any).editor.clearSelection();
      (ctx.commands as any).editor.hideToolbar();
      (ctx.commands as any).editor.placeCaretEnd(el);
      if (isMobile()) {
        el.classList.add('just-applied');
        setTimeout(function () { el.classList.remove('just-applied'); }, 1200);
        try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
      }
      (ctx.commands as any).editor.syncActiveFromDom();
      (ctx.commands as any).editor.syncStats();
    });
    toast('已写入 · 替换了选区', '撤销', (ctx.commands as any).editor.undo);
  }

  /* ---- ▾「连写 2/3 段」（E3）----
   * 三段式：prepareContinuation（锚点 / 上下文）→ 候选抽屉（kind='cont'）→
   * requestContinuation（有模型走模型，无模型/失败回退本地草稿）→ 点一张方案就整批接上：
   * 原段一字不动、后面插 n 段带 ✦ 的新段、整批只 push 一次 undo。 */
  function startContFlow(anchorEl: any, n: number): void {
    if (!anchorEl || !anchorEl.isConnected) return;
    const doc = activeDoc();
    if (!doc) return;
    const want = n === 3 ? 3 : 2;
    const paraId = anchorEl.dataset.id || '';
    const at = (ctx.commands as any).editor.paraText(anchorEl).length;
    const index1 = Array.prototype.indexOf.call(prose.children, anchorEl) + 1;
    (ctx.commands as any).editor.hideToolbar();
    prepareContinuation(
      { docId: doc.id, paraId: paraId, at: at, n: want },
      {
        getDoc: function (id: string) {
          const d = docById(id);
          // 只交只读快照：state 里的对象是活的，用例层不许改它
          return d ? { id: d.id, title: d.title, paras: d.paras.map(function (pp: any) { return { id: pp.id, text: pp.text, ai: !!pp.ai }; }) } : null;
        },
      }
    ).then(function (prep: any) {
      if (!prep || !prep.ok) {
        if (prep && (prep.code === 'need-first-line' || prep.code === 'no-context')) toast('先写一句开头，续写才接得上');
        else if (prep && prep.code === 'at-start') toast('光标在句首：把光标放进句子里或段尾');
        else toast('这一段变了，续写已取消');
        return;
      }
      openContDrawer(doc, anchorEl, paraId, prep, index1);
    }).catch(function (err: any) {
      recordError('model.generate', err, 'continuation:prepare');
      toast('这一段变了，续写已取消');
    });
  }

  /** T5：「写到下一节点」（§13.5 B）—— 逐节点确认、落地即停；由章纲/续写处调（目标节点已解析好）。 */
  function startToNextNodeFlow(next: any): void {
    if (!next || !next.id) return;
    const doc = activeDoc();
    if (!doc) return;
    let anchorEl = next.anchorEl && next.anchorEl.isConnected ? next.anchorEl : null;
    if (!anchorEl) {
      const list = prose && prose.querySelectorAll ? Array.prototype.slice.call(prose.querySelectorAll('p.para')) as any[] : [];
      anchorEl = list.length ? list[list.length - 1] : null;
    }
    if (!anchorEl || !anchorEl.isConnected) { toast('先写一句开头，续写才接得上'); return; }
    const paraId = anchorEl.dataset.id || '';
    const at = (ctx.commands as any).editor.paraText(anchorEl).length;
    const index1 = Array.prototype.indexOf.call(prose.children, anchorEl) + 1;
    (ctx.commands as any).editor.hideToolbar();
    prepareContinuation(
      { docId: doc.id, paraId: paraId, at: at, n: 1 },
      {
        getDoc: function (id: string) {
          const d = docById(id);
          return d ? { id: d.id, title: d.title, paras: d.paras.map(function (pp: any) { return { id: pp.id, text: pp.text, ai: !!pp.ai }; }) } : null;
        },
      }
    ).then(function (prep: any) {
      if (!prep || !prep.ok) {
        if (prep && (prep.code === 'need-first-line' || prep.code === 'no-context')) toast('先写一句开头，续写才接得上');
        else if (prep && prep.code === 'at-start') toast('光标在句首：把光标放进句子里或段尾');
        else toast('这一段变了，续写已取消');
        return;
      }
      openContDrawer(doc, anchorEl, paraId, prep, index1, next);
    }).catch(function (err: any) {
      recordError('model.generate', err, 'continuation:prepare');
      toast('这一段变了，续写已取消');
    });
  }

  /** 进候选抽屉（kind='cont'）：壳复用现有 .drawer + cand 层，改写族分支一个字不动。 */
  function openContDrawer(doc: any, anchorEl: any, paraId: string, prep: any, index1: number, next?: any): void {
    if (drawerShown) closeDrawer(undefined);
    (ctx.commands as any).ghost.removeGhost();
    deps.host.setLastAccept(null);
    (ctx.commands as any).editor.hideToolbar();
    const ad = getActiveAdapter();
    const modelPort = ad ? {
      kind: ad.kind === 'mock' ? 'mock' : 'byok',
      name: ad.name || '',
      generate: function (req: any, opts: any) { return ad.generate(req, opts); },
      cancel: function () { try { ad.cancel(); } catch (e) {} },
    } : null;
    const toNext = !!(next && next.id && next.nextNode);
    const contN = toNext ? 1 : prep.n;
    const cont = {
      anchorEl: anchorEl, docId: doc.id, paraId: paraId, at: prep.at, n: contN,
      context: prep.context, source: modelPort ? 'model' : 'template',
      hasModel: !!modelPort, ctrl: null,
      mode: toNext ? 'to-next-node' : 'continue',
      nextNodeId: toNext ? String(next.id) : '',
      nextLabel: toNext ? String((next.nextNode && next.nextNode.label) || '') : '',
      nextNode: toNext ? next.nextNode : null,
      landing: false,
    } as any;
    const seq = ++drawerSeq;
    drawerState = {
      action: toNext ? '写到下一节点' : '续写', cands: [], idx: 0, sel: null, touched: false, loading: true, live: true,
      adapter: null, kind: 'cont', cont: cont, candParas: [],
    };
    drawerO.ctx = { lead: STYLE_COPY.planContext(doc.title || '未命名', index1), doc: '', tail: '' };
    drawerO.title = toNext ? (TO_NEXT_NODE_COPY.title + (cont.nextLabel ? ' · ' + cont.nextLabel : '')) : STYLE_COPY.planTitle(contN);
    renderCands();
    showDrawerShell();
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    cont.ctrl = ctrl;
    const same = function () { return seq === drawerSeq && drawerState.kind === 'cont' && drawerState.cont === cont; };
    requestContinuation(
      toNext
        ? { context: prep.context, n: 1, mode: 'to-next-node', nextNode: cont.nextNode }
        : { context: prep.context, n: prep.n },
      { model: modelPort as any, signal: ctrl ? ctrl.signal : undefined }
    ).then(function (res: any) {
      if (!same()) return;
      const first = (res && res.paras && res.paras.length) ? res.paras.slice(0, contN) : [''];
      const all = [first];
      // 本地草稿只回一个方案 → 用模板池补齐到 2 个方案（每方案 n 段，来源仍是 template）；写到下一节点只给 1 份草稿
      if (!toNext && (!res || res.source !== 'model')) {
        const pool = ghostMultiCandidates(prep.context, prep.n);
        for (let i = 0; i < pool.length && all.length < 2; i++) {
          const cand = (pool[i] || []).slice(0, prep.n);
          if (!cand.length) continue;
          if (cand.join('\n') === first.join('\n')) continue;
          all.push(cand);
        }
      }
      cont.source = res && res.source === 'model' ? 'model' : 'template';
      drawerState.loading = false;
      drawerState.candParas = all;
      drawerState.cands = all.map(function (ps: any) { return ps.join('\n\n'); });
      drawerState.idx = 0;
      if (isMobile() && all.length === 1) { applyCandidate(); return; }
      drawerO.title = toNext
        ? (TO_NEXT_NODE_COPY.title + (cont.nextLabel ? ' · ' + cont.nextLabel : '') + ' · ' + all.length + ' 个方案')
        : (STYLE_COPY.planTitle(prep.n) + ' · ' + all.length + ' 个方案');
      renderCands();
    }).catch(function (err: any) {
      if (!same()) return;
      if (err && err.name === 'AbortError') return;
      recordError('model.generate', err, 'continuation');
      toast('模型没回话，先用本地草稿垫着（不是模型写的）');
      if (toNext) {
        cont.source = 'template';
        drawerState.loading = false;
        drawerState.candParas = [[CONTINUATION_TEMPLATE_SINGLE]];
        drawerState.cands = [CONTINUATION_TEMPLATE_SINGLE];
        drawerState.idx = 0;
        if (isMobile()) { applyCandidate(); return; }
        drawerO.title = TO_NEXT_NODE_COPY.title + (cont.nextLabel ? ' · ' + cont.nextLabel : '');
        renderCands();
        return;
      }
      const tpl = ghostMultiCandidates(prep.context, prep.n).map(function (ps: any) { return (ps || []).slice(0, prep.n); })
        .filter(function (ps: any) { return ps.length > 0; });
      cont.source = 'template';
      drawerState.loading = false;
      drawerState.candParas = tpl;
      drawerState.cands = tpl.map(function (ps: any) { return ps.join('\n\n'); });
      drawerState.idx = 0;
      if (isMobile() && tpl.length === 1) { applyCandidate(); return; }
      drawerO.title = STYLE_COPY.planTitle(prep.n);
      renderCands();
    });
  }

  /** 连写方案的采纳：原段一字不动 + 后面插 n 段 ✦ 段 + 一次 undo（与改写族分支完全分开）。 */
  function applyContPlan() {
    const c = drawerState.cont;
    if (!c) return;
    const el = c.anchorEl;
    if (!el || !el.isConnected) { closeDrawer(undefined); return; }
    const toNext = c.mode === 'to-next-node' && !!c.nextNodeId;
    let paras = (drawerState.candParas[drawerState.idx] || []).slice();
    if (toNext) paras = paras.slice(0, 1);
    if (!paras.length) paras = splitPlan({ text: drawerState.cands[drawerState.idx] || '' }, toNext ? 1 : c.n);
    if (!paras.length) { closeDrawer(undefined); return; }
    if (toNext && c.landing) return;
    (ctx.commands as any).editor.pushUndo();   // 整批插入算一步（只 push 一次，绝不 undoStack.clear()）
    let ref = el, lastP: any = null;
    const newIds: string[] = [];
    paras.forEach(function (t: string) {
      const np = document.createElement('p');
      np.className = 'para is-ai cycling';
      const pid = uid('p');
      np.dataset.id = pid;
      newIds.push(pid);
      np.textContent = t;
      ref.after(np);
      ref = np;
      lastP = np;
      setTimeout(function () { np.classList.remove('cycling'); }, 520);
    });
    deps.host.setLastAccept(null);
    if (toNext) c.landing = true;
    closeDrawer(undefined);
    (ctx.commands as any).editor.clearSelection();
    (ctx.commands as any).editor.hideToolbar();
    (ctx.commands as any).editor.placeCaretEnd(lastP || el);
    if (isMobile()) {
      try { (lastP || el).scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
    }
    (ctx.commands as any).editor.syncActiveFromDom();
    (ctx.commands as any).editor.syncStats();
    noteChoice('accept', c.docId, c.paraId, c.at);
    if (toNext) {
      // T5：写到下一节点 → 落地即停（记 p_refs + 标 landed），文案固定；不自动连写下一个
      const label = c.nextLabel || '下一节点';
      const outline = (ctx.commands as any).outline;
      Promise.resolve(outline && typeof outline.landNext === 'function' ? outline.landNext(c.nextNodeId, newIds) : null)
        .catch(function () { return null; })
        .then(function () {
          toast(TO_NEXT_NODE_COPY.done(label), '撤销', (ctx.commands as any).editor.undo);
        });
      return;
    }
    toast(STYLE_COPY.acceptToast(paras.length), '撤销', (ctx.commands as any).editor.undo);
  }

  /* ---- ▾「换个写法…」= 文风卡面板（E3；本期只读）----
   * 复用 #drawer 壳 + cand 层（LAYER_PRIORITY 的 11 键一个不加）；开面板时先把 ghost 清干净。
   * F11：渲染归 DrawerIsland 的 <StylePanel>（#18 进度条走 kit/Meter）；这里只留状态机 + 读卡 + 快照推送。 */
  var stylePanelState: any = null;      // 面板开着 = 非 null；关面板置 null（旧的读卡结果据此丢弃）
  var stylePanelAnchorEl: any = null;   // 「先去写」要把光标放回的段

  function pushStyle() {
    if (!stylePanelState) return;
    setDrawer({ mode: 'style', style: stylePanelState });
  }

  function openStylePanel(anchorEl: any, at?: number, opts?: any): void {
    if (ctx.commands.plugins && !ctx.commands.plugins.isEnabled('plugin-style-card')) {
      toast('文风卡 / 反 AI 味规则 已在 设置 → 插件 里关闭');
      return;
    }
    if (!anchorEl || !anchorEl.isConnected) return;
    const doc = activeDoc();
    if (!doc) return;
    if (drawerShown) closeDrawer(undefined);
    (ctx.commands as any).ghost.removeGhost();
    deps.host.setLastAccept(null);
    (ctx.commands as any).editor.hideToolbar();
    const atNum = at == null ? (ctx.commands as any).editor.paraText(anchorEl).length : at;
    stylePanelState = openStylePanelState(
      { docId: doc.id, paraId: anchorEl.dataset.id || '', at: atNum },
      { layer: (opts && opts.layer) || 'mine' }
    );
    stylePanelAnchorEl = anchorEl;
    drawerShown = true;
    workbench.classList.add('drawer-open');
    if (!candDlg.isOpen()) candDlg.open();
    pushStyle();
    loadStyleCard();
  }

  /** 读卡：结果只写回「发起时那一份 state」（面板已关 / 已重开 → 丢弃，别写新状态）。 */
  function loadStyleCard(): void {
    const st = stylePanelState;
    if (!st) return;
    styleRepo.getCard().then(function (r: any) {
      if (stylePanelState !== st) return;
      stylePanelState = (r && r.ok) ? stylePanelWithCard(st, r.card) : stylePanelFailed(st);
      pushStyle();
    }).catch(function (err: any) {
      if (stylePanelState !== st) return;
      recordError('style.card', err, 'styleRepo.getCard');
      stylePanelState = stylePanelFailed(st);
      pushStyle();
    });
  }

  function closeStylePanel(fromPop?: boolean): void {
    if (stylePanelState === null) return;
    // W4：草稿还没生效就关（✕ / Esc / 点外 / 先不用）→ 丢弃 + toast「改动没有用上」，applied 不变。
    const discarded = stylePanelState.dirty === true;
    stylePanelState = null;
    stylePanelAnchorEl = null;
    drawerShown = false;
    workbench.classList.remove('drawer-open');
    setDrawer({ mode: 'cand', title: '', ctx: { lead: '', doc: '', tail: '' }, loading: false, loadingText: '', isCont: false, source: '', cands: [], style: null });
    if (!fromPop) candDlg.close();
    if (discarded) toast(STYLE_COPY.discardToast);
    setTimeout((ctx.commands as any).editor.updateToolbar, 0);
  }

  /** 记账（E3）：派生 id 的事件写进文风卡仓；fire-and-forget，失败不打扰交互。 */
  function noteChoice(kind: string, docId: string, paraId: string, at: number): void {
    recordChoice(
      { kind: kind as any, workId: deps.currentBookId() || 'local', anchorRef: { docId: docId || '', paraId: paraId || '', at: Math.max(0, Math.floor(Number(at) || 0)) } },
      { styleCard: styleRepo }
    ).catch(function () {});
  }
  function noteGhostChoice(kind: string, el: any, at: number): void {
    const doc = activeDoc();
    if (!doc || !el) return;
    noteChoice(kind, doc.id, el.dataset.id || '', at);
  }

  function isDrawerOpen(): boolean { return drawerShown; }
  function isStyleOpen(): boolean { return stylePanelState !== null; }
  function getStylePanelState(): any { return stylePanelState; }
  function setStylePanelState(v: any): void { stylePanelState = v; }
  function getStylePanelAnchorEl(): any { return stylePanelAnchorEl; }
  function styleSwitchLayer(layer: string): void {
    if (!stylePanelState) return;
    stylePanelState = Object.assign({}, stylePanelState, { layer: layer === 'tune' ? 'tune' : 'mine' });
    pushStyle();
  }
  function styleRetry(): void {
    if (!stylePanelState) return;
    stylePanelState = stylePanelLoading(stylePanelState);
    pushStyle();
    loadStyleCard();
  }

  /* ---- S5a：规则开关草稿（只改 draft，不写盘；点「重新写」才生效）---- */
  function styleToggleRule(ruleId: string, enabled: boolean): void {
    if (!stylePanelState || stylePanelState.status === 'applying') return;
    const next = toggleRuleState(stylePanelState, ruleId, enabled);
    if (next === stylePanelState) return;
    stylePanelState = next;
    pushStyle();
  }
  function styleResetRule(): void {
    if (!stylePanelState || stylePanelState.status === 'applying') return;
    const next = styleResetDraft(stylePanelState);
    if (next === stylePanelState) return;
    stylePanelState = next;
    pushStyle();
  }
  /** 「先不用」= 丢弃草稿并关面板（dirty 的 toast 在 closeStylePanel 里统一发）。 */
  function styleDismissRule(): void {
    if (!stylePanelState) return;
    closeStylePanel();
  }
  /**
   * 「重新写」（S5a，唯一生效口）：
   *  1) 把草稿里变了的开关逐条写 `styleRepo.setRuleEnabled`（成功就地更新 applied，失败 toast + 回滚）；
   *  2) 关面板（此时 dirty 已清，不会再发「改动没有用上」）；
   *  3) 以同一 (el, at) 重开 ghost（at 不变），把当前开着的规则带给续写请求。
   * 没有改动时也走 2/3（=「用这张卡再写一版」）。
   */
  function styleApplyDraft(): void {
    if (!stylePanelState || stylePanelState.status === 'applying') return;
    const st = stylePanelState;
    const diff = styleApplyDiff(st);
    const anchorEl = stylePanelAnchorEl;
    const at = st.anchor && typeof st.anchor.at === 'number' ? st.anchor.at : null;
    const rules = styleEnabledRules(st);
    const goGhost = function () {
      if (!anchorEl || !anchorEl.isConnected) return;
      (ctx.commands as any).ghost.startGhostFlow(anchorEl, at, { cardRules: rules });
    };
    if (!diff.length) {
      stylePanelState = stylePanelApplied(st, st.card);
      closeStylePanel();
      goGhost();
      return;
    }
    const applying = stylePanelApplying(st);
    stylePanelState = applying;
    pushStyle();
    let chain: any = Promise.resolve({ ok: true as boolean, card: null as any });
    diff.forEach(function (d) {
      chain = chain.then(function (prev: any) {
        if (!prev || !prev.ok) return prev;
        return styleRepo.setRuleEnabled(d.id, d.enabled);
      });
    });
    chain.then(function (r: any) {
      // 面板已被别处关掉/重开（不是本次 applying 的这一份）→ 丢弃回写
      if (stylePanelState !== applying) return;
      if (r && r.ok) {
        stylePanelState = stylePanelApplied(applying, r.card || applying.card);
        closeStylePanel();
        goGhost();
        return;
      }
      recordError('style.card', new Error('setRuleEnabled ' + String((r && r.code) || 'failed')), 'styleRepo.setRuleEnabled');
      stylePanelState = stylePanelApplyFailed(applying);
      pushStyle();
      toast(STYLE_COPY.applyFailedToast);
    }).catch(function (err: any) {
      recordError('style.card', err, 'styleRepo.setRuleEnabled');
      if (stylePanelState !== applying) return;
      stylePanelState = stylePanelApplyFailed(applying);
      pushStyle();
      toast(STYLE_COPY.applyFailedToast);
    });
  }

  return {
    drawerState, drawerSeq, drawerShown, drawerO, candHost, candDlg, stylePanelState, stylePanelAnchorEl,
    shortErr, candidateRequest, parseCandidates, showDrawerShell, ctxSel, candVMs, pushDrawer, renderCands,
    openDrawer, pickCand, moveCand, closeDrawer, applyCandidate,
    startContFlow, startToNextNodeFlow, openContDrawer, applyContPlan, pushStyle, openStylePanel, loadStyleCard, closeStylePanel,
    noteChoice, noteGhostChoice,
    isDrawerOpen, isStyleOpen, getStylePanelState, setStylePanelState, getStylePanelAnchorEl,
    styleSwitchLayer, styleRetry,
    styleToggleRule, styleResetRule, styleDismissRule, styleApplyDraft,
    };
}
