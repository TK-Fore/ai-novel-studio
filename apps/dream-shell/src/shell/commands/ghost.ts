/**
 * commands/ghost.ts（Phase 1）：AI 续写 ghost、段尾 pill/bar、▾ 菜单、手机 dock（原 app.js 750–788 + 1005–1649 段）。
 *
 * 形态：createGhostCommands(ctx, deps) → 工厂闭包。跨模块调用只走 ctx.commands.<域>.<fn>()；
 * 晚声明句柄（dreamLayer / exportDlg / settingsDlg / trashDlg / logDlg / sheetDlg）由 deps.late 的 getter 在调用时取值。
 * 测试断言的字面（currentBlocked 的 8 项形状、armGhostGuard、removeGhost、updateMobileBar/updateGhostPill 顺序）保持原样。
 */
import { ghostCandidates } from '../seed-data';
import {
  applyContinuation,
  buildContinuationRequest,
  cleanContinuation,
  resolveAnchor,
  stripRepeatedPrefix,
  ghostBadgeText,
  scenePromptLines,
  styleCardPromptLines,
} from '../continuation';
import { createRafScheduler, isInPane } from '../../ui/services/anchor';
import { blockedFor, blockersFromDom } from '../../ui/services/overlays';
import { layerStack } from '../../ui/services/layer-stack';
import { getActiveAdapter } from '../model-settings';
import { recordError } from '../error-log';
import { toast } from '../../ui/features/feedback/toast-bridge';
import { getEditor, setEditor } from '../../ui/features/editor/editor-store';
import { getDock, setDock } from '../../ui/features/mobile/dock-store';
import { createReactMenuHost } from '../../ui/kit/react';

export interface GhostDeps {
  activeDoc(): { id: string; title: string; paras: any[] } | null;
  isMobile(): boolean;
  uid(prefix?: string): string;
  prose: any;
  editorPane: any;
  paraFab: any;
  dockHost: any;
  sidebar: any;
  vp: any;
  undoStack: any;
  bindTap(el: any, fn: (e: any) => void): void;
  host: {
    getSavedSel(): any;
    setSavedSel(v: any): void;
    getLastAccept(): any;
    setLastAccept(v: any): void;
  };
  /** 晚声明句柄（app.js 后段定义）：调用时才取值。 */
  late: {
    dreamLayer: any; exportDlg: any; settingsDlg: any; trashDlg: any; logDlg: any; sheetDlg: any;
  };
}

export function createGhostCommands(ctx: any, deps: GhostDeps) {
  const { activeDoc, isMobile, uid, prose, editorPane, paraFab, dockHost, sidebar, vp, host } = deps;
  const commands = () => ctx.commands as any;

  /* ---- AI 续写（主动触发：段尾「✦ 续写」/ ⌘↵ / 选区工具条「续写」） ----
   * 模型（D2/D3）：写入点统一为 at（段内字符偏移），只增不改；
   * 单实例；来源分 model / template（模板必须灰 + 「本地草稿」）；超时链 8s 改文案 / 20s 自动停。 */
  var ghost: any = null;
  // F10：#ghostPill / #ghostPillMain / #ghostPillTxt / #ghostPillMore / #ghostBar 归 EditorIsland（快照驱动）
  var ghostLive = document.getElementById('ghostLive');
  var xmorePillDown = false;
  var candDlg = { isOpen: function () { return commands().drawer.isDrawerOpen(); } };
  function pillVisible() { return !getEditor().ghostHidden; }
  function pillMoreEl() { return document.getElementById('ghostPillMore'); }
  function hidePill() { setEditor({ ghostHidden: true }); }
  var GHOST_SLOW_MS = 8000, GHOST_STOP_MS = 20000;
  var pillAnchor: any = null;   // 当前 pill 挂着的段落（供 ▾ 菜单取锚点）

  /* ---- ▾ 更多续写选项（F6：Base UI Menu + MenuHost 守卫层 layer:'xmore'，岛见 ui/features/xmore/XMoreIsland.tsx）----
   * 开合真源 = xmoreHost.store（HostedMenu 受控）。Esc：escClosable={false} 否决原语关闭且不吞事件 →
   * document 的 layerStack.closeTop() 唯一权威 → closeFromLayer → 本回调 reason='layer'（回焦 ▾）；
   * 点外 / 点条目 / 滚动 / 更新：原语或这里关（reason='api'，不回焦）。
   * 锚定/定位/↑↓ 循环/初始焦点/点外关 全交 Base UI（menu 自带，不锁滚动：modal={false}）。 */
  var xmoreHost = createReactMenuHost(layerStack);
  var xmoreMenu = xmoreHost.register({
    id: 'xmore',
    layer: 'xmore',
    onOpenChange: function (open: boolean, from: string) {
      // 形参名避开 'onOpenChange: function (open, reason)' —— e2-kit 静态断言用该串定位 dialogs 段
      setEditor({ ghostExpanded: !!open });
      if (!open && from === 'layer') {
        var m = pillMoreEl();
        if (m && m.isConnected && pillVisible()) { try { m.focus(); } catch (e) {} }
      }
    },
  });
  function closeXMore(refocus: boolean): void {
    if (!xmoreMenu.isOpen()) return;
    xmoreMenu.close();
    if (refocus) {
      var m = pillMoreEl();
      if (m && m.isConnected && pillVisible()) { try { m.focus(); } catch (e) {} }
    }
  }

  function openXMore(): void {
    if (getEditor().ghostHidden) return;
    xmoreMenu.open();   // 进 layerStack 守卫层（layer:'xmore'，prio 110）；定位/初始焦点由 Base UI Menu 原语给
  }

  function removeGhost(): void {
    if (ghost) {
      clearGhostWatch(ghost);
      if (ghost.adapter) { try { ghost.adapter.cancel(); } catch (e) {} }
      if (ghost.timer) clearTimeout(ghost.timer);
      if (ghost.streamTimer) clearInterval(ghost.streamTimer);
      if (ghost.span && ghost.span.parentNode) ghost.span.parentNode.removeChild(ghost.span);
      ghost = null;
    }
    setEditor({ ghostBarHidden: true });
    prose.removeAttribute('aria-busy');
    // Esc 栈里的 ghost 层（prio 30）：ghost 没了就摘掉（幂等：栈已经摘过就是空操作）
    layerStack.close('ghost');
    updateGhostPill();
  }

  /** ghost 出现时登记守卫层（Esc 排序 prio 30，无历史记录）。重复登记先摘旧的，保持单例。 */
  function armGhostGuard() {
    layerStack.close('ghost');
    layerStack.pushGuard('ghost', function () { cancelGhost(); });
  }

  /** 超时链：8s 改文案（慢），20s 自动停 + toast。回调先校验身份（同一 flow + reqId）。 */
  function armGhostWatch(flow: any, reqId: string): void {
    clearGhostWatch(flow);
    flow.slowTimer = setTimeout(function () {
      flow.slowTimer = null;
      if (ghost !== flow || flow.reqId !== reqId) return;
      flow.slow = true;
      updateGhostPill();
    }, GHOST_SLOW_MS);
    flow.stopTimer = setTimeout(function () {
      flow.stopTimer = null;
      if (ghost !== flow || flow.reqId !== reqId) return;
      removeGhost();
      toast('等了 20 秒还没写完，已停下 · 再按 ⌘↵ 重试');
    }, GHOST_STOP_MS);
  }
  function clearGhostWatch(flow: any): void {
    if (!flow) return;
    if (flow.slowTimer) { clearTimeout(flow.slowTimer); flow.slowTimer = null; }
    if (flow.stopTimer) { clearTimeout(flow.stopTimer); flow.stopTimer = null; }
  }

  /** 读屏公告（sr-only 的 aria-live 区域）：只在 ready 时播一句。 */
  function announceGhost(text: string): void {
    if (ghostLive) ghostLive.textContent = text;
  }

  /** 在段落文本的第 at 个字符处插入 span（跳过已有 .ghost 内部节点）；找不到落点就追加到段尾。 */
  function insertGhostSpanAt(el: any, at: number, span: any): void {
    var remaining = Math.max(0, Math.floor(Number(at) || 0));
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    var node: any;
    while ((node = walker.nextNode())) {
      if (node.parentElement && node.parentElement.closest('.ghost')) continue;
      var len = node.textContent.length;
      var parent = node.parentNode;
      if (remaining === 0) { parent.insertBefore(span, node); return; }
      if (remaining < len) { var after = node.splitText(remaining); parent.insertBefore(span, after); return; }
      if (remaining === len) { parent.insertBefore(span, node.nextSibling); return; }
      remaining -= len;
    }
    el.appendChild(span);
  }

  /** 把光标放到段落文本的第 offset 个字符处（跳过 .ghost 内部）；找不到退回段尾。 */
  function placeCaretAtOffset(el: any, offset: number): void {
    if (!el || !el.isConnected) return;
    var sel = window.getSelection(); if (!sel) return;
    var remaining = Math.max(0, Math.floor(Number(offset) || 0));
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    var node: any, r = document.createRange(), placed = false;
    while ((node = walker.nextNode())) {
      if (node.parentElement && node.parentElement.closest('.ghost')) continue;
      var len = node.textContent.length;
      if (remaining <= len) { r.setStart(node, remaining); placed = true; break; }
      remaining -= len;
    }
    if (!placed) { commands().editor.placeCaretEnd(el); return; }
    r.collapse(true);
    sel.removeAllRanges(); sel.addRange(r);
  }

  /** 当前光标在段落文本中的字符偏移（折叠选区才有效）；不在段内返回 null。 */
  function caretOffsetIn(el: any): number | null {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    var r = sel.getRangeAt(0);
    if (r.startContainer !== el && !el.contains(r.startContainer)) return null;
    var scEl: any = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
    if (scEl && scEl.closest && scEl.closest('.ghost')) return null;
    var base = document.createRange();
    base.selectNodeContents(el);
    var pre = base.cloneRange();
    try { pre.setEnd(r.startContainer, r.startOffset); } catch (e) { return null; }
    var frag = pre.cloneContents();
    frag.querySelectorAll('.ghost').forEach(function (n: any) { n.remove(); });
    var n = (frag.textContent || '').length;
    return Math.max(0, Math.min(commands().editor.paraText(el).length, n));
  }

  /** 锚点段之前的段落文本（近 → 远，最多 4 段），用于上下文补足。 */
  function prevParaTexts(el: any): string[] {
    var out: string[] = [];
    var p: any = el ? el.previousElementSibling : null;
    while (p && out.length < 4) {
      if (p.classList && p.classList.contains('para')) {
        var t = commands().editor.paraText(p).trim();
        if (t) out.push(t);
      }
      p = p.previousElementSibling;
    }
    return out;
  }

  /** 滚动/缩放后重算 fixed 浮标（pill / bar / fab）：rAF 合并同一帧内的多次触发。
   *  下拉菜单/面板贴在 fixed 元素上，滚动即失位 → 直接关掉（简单可靠）。
   *  rAF 合并逻辑在 ui/services/anchor.ts（createRafScheduler），这里只留这一处调度器实例。 */
  var floatSched = createRafScheduler(function () { updateGhostPill(); });
  function scheduleFloatingUpdate(): void {
    if (xmoreMenu.isOpen()) closeXMore(false);
    floatSched.schedule();
  }

  function endRectOf(el: any): any {
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    var last: any = null, n: any;
    while ((n = walker.nextNode())) { if (n.textContent.length) last = n; }
    var er = el.getBoundingClientRect();
    if (!last) return { left: er.left + 36, right: er.left + 36, top: er.top, bottom: er.bottom, height: Math.max(er.height, 30) };
    var r = document.createRange();
    r.setStart(last, Math.max(0, last.textContent.length - 1));
    r.setEnd(last, last.textContent.length);
    var rect = r.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return { left: er.left + 36, right: er.left + 36, top: er.top, bottom: er.bottom, height: Math.max(er.height, 30) };
    return rect;
  }

  /* F10：ghost pill / bar 的 fixed 定位已交 EditorIsland 的 useLayoutEffect（placeAfter 对账，纯函数仍在 services/anchor.ts）。 */

  /**
   * 当前是否被浮层挡住（blockedFor 的唯一调用点）。
   * 8 项布尔由 blockersFromDom 从 DOM 摊出来；元素缺失 ⇒ missing ⇒ blocked（保旧 fail-safe）。
   * 两处调用点（updateMobileBar / updateGhostPill）都走这里，**不许**再各写一份条件。
   */
  function currentBlocked() {
    var dreamLayer = deps.late.dreamLayer;
    var exportDlg = deps.late.exportDlg;
    var settingsDlg = deps.late.settingsDlg;
    var trashDlg = deps.late.trashDlg;
    var logDlg = deps.late.logDlg;
    var sheetDlg = deps.late.sheetDlg;
    var drawerShown = commands().drawer.isDrawerOpen();
    return blockedFor(blockersFromDom({
      dreamLayer: dreamLayer,
      exportModal: { hidden: !exportDlg.isOpen() },
      settingsModal: { hidden: !settingsDlg.isOpen() },
      trashModal: { hidden: !trashDlg.isOpen() },
      logModal: { hidden: !logDlg.isOpen() },
      // F11：候选抽屉/文风卡面板开合真源 = candDlg（layer:'cand'），DOM 的 .open 不再参与判定
      drawer: { open: drawerShown },
      // F7：#actionSheet 节点删 → sheet 开合真源是 DialogHost handle（layer:'sheet'），与 export/trash/log 同口径
      actionSheet: { hidden: !sheetDlg.isOpen() },
      sidebar: sidebar,
    })) || (ctx.commands.plugins ? ctx.commands.plugins.isBlocked() : false);
  }

  var fabTarget: any = null, fabMute = { el: null as any, until: 0 };
  function updateMobileBar(): void {
    if (!dockHost) return;
    setEditor({ ghostHidden: true, ghostBarHidden: true });
    if (!isMobile()) {
      paraFab.hidden = true;
      setDock({ hidden: true, state: 'idle', slow: false });
      document.documentElement.style.setProperty('--dockh', '0px');
      return;
    }
    // 遮挡判定唯一真源：ui/services/overlays.ts blockedFor(s)，8 项一份（详见该文件头）
    // 顺序：blocked → 锚点 isConnected → 视口（C10）；此处先取 blocked，字段读取全在 blockersFromDom 里
    var selDlg = commands().editor.selDlg;
    var blocked = currentBlocked();
    var paneR = editorPane.getBoundingClientRect();
    var fabPara: any = null, pendingFab = false;
    if (!blocked) {
      if (ghost && ghost.state !== 'ready' && ghost.el && ghost.el.isConnected) { fabPara = ghost.el; pendingFab = true; }
      else if (!ghost && document.activeElement === prose) {
        var sn = window.getSelection();
        var hasSel = sn && sn.rangeCount && !sn.isCollapsed;
        if (!hasSel) {
          var cp = caretPara();
          if (cp && cp.isConnected && commands().editor.paraText(cp).trim().length >= 2 && !selDlg.isOpen()) {
            if (!(fabMute.el === cp && Date.now() < fabMute.until)) fabPara = cp;
          }
        }
      }
    }
    fabTarget = fabPara;
    if (fabPara) {
      var pr = fabPara.getBoundingClientRect();
      if (!isInPane(pr, paneR)) { paraFab.hidden = true; }
      else {
        var fr = endRectOf(fabPara), size = 44, left: number, top: number;
        if (fr.right + 8 + size <= paneR.right - 4) { left = fr.right + 8; top = fr.top + fr.height / 2 - size / 2; }
        else { left = paneR.right - size - 8; top = fr.bottom + 6; }
        if (top + size > paneR.bottom - 6) top = Math.max(paneR.top + 6, paneR.bottom - size - 6);
        if (top < paneR.top + 6) top = paneR.top + 6;
        if (left + size > paneR.right - 4) left = paneR.right - size - 4;
        if (left < paneR.left + 4) left = paneR.left + 4;
        paraFab.style.left = Math.round(left) + 'px';
        paraFab.style.top = Math.round(top) + 'px';
        paraFab.classList.toggle('is-pending', pendingFab);
        paraFab.setAttribute('aria-label', pendingFab ? '点击取消这次续写' : '续写这一段');
        paraFab.textContent = pendingFab ? '…' : '✦';
        paraFab.hidden = false;
      }
    } else if (paraFab) { paraFab.hidden = true; }

    var showDock = false, state: any = 'idle';
    if (!blocked && !selDlg.isOpen()) {
      if (ghost) { showDock = true; state = ghost.state === 'ready' ? 'ready' : 'pending'; }
      else if (document.activeElement === prose && vp.kb > 120) { showDock = true; state = 'idle'; }
    }
    if (showDock) {
      // F7：#mDock 由 MobileDock 岛渲染，这里只推快照（hidden / state / slow）；--dockh 仍在 app.js
      setDock({ hidden: false, state: state, slow: !!(ghost && ghost.slow) });
    } else {
      setDock({ hidden: true, state: 'idle', slow: false });
    }
    document.documentElement.style.setProperty('--dockh', showDock ? '48px' : '0px');
  }

  function updateGhostPill(): void {
    if (isMobile()) { updateMobileBar(); return; }
    // F7：桌面路径收起 dock = 推快照（原 mDock.hidden 是读回 DOM 判的，现在真源就是 dock-store）
    if (getDock().hidden === false) { setDock({ hidden: true, state: 'idle', slow: false }); document.documentElement.style.setProperty('--dockh', '0px'); }
    if (paraFab && !paraFab.hidden) paraFab.hidden = true;
    // 与 updateMobileBar 同一个真源（blockedFor；8 项一份，桌面/手机逐项相等）——
    // 原来这里少判 sidebar.open 与 actionSheet，是「双真源漂移」的实况，已收。
    var blocked = currentBlocked();
    var paneR = editorPane.getBoundingClientRect();
    if (ghost && ghost.state === 'ready') {
      hidePill();
      closeXMore(false);
      pillAnchor = null;
      // 早退顺序不许调：blocked → 锚点 isConnected → 视口（C10）
      if (blocked || !ghost.el.isConnected) { setEditor({ ghostBarHidden: true }); return; }
      var gr = endRectOf(ghost.el);
      if (!isInPane(gr, paneR)) { setEditor({ ghostBarHidden: true }); return; }
      setEditor({ ghostBarHidden: false, ghostBarL: gr.left, ghostBarT: gr.top, ghostBarR: gr.right, ghostBarB: gr.bottom });
      return;
    }
    setEditor({ ghostBarHidden: true });
    if (blocked) { hidePill(); closeXMore(false); pillAnchor = null; return; }
    var anchor: any = null, pending = !!ghost;
    if (pending) anchor = ghost.el;
    else if (xmoreMenu.isOpen() && pillAnchor && pillAnchor.isConnected) {
      // ▾ 菜单打开时焦点已离开正文（进了菜单），此时沿用打开前的锚点，别把 pill 收掉
      anchor = pillAnchor;
    } else {
      if (document.activeElement !== prose) { hidePill(); closeXMore(false); pillAnchor = null; return; }
      var selNow = window.getSelection();
      if (selNow && selNow.rangeCount && !selNow.isCollapsed) { hidePill(); closeXMore(false); pillAnchor = null; return; }
      anchor = caretPara();
    }
    if (!anchor || !anchor.isConnected) { hidePill(); closeXMore(false); pillAnchor = null; return; }
    if (!pending && commands().editor.paraText(anchor).trim().length < 2) { hidePill(); closeXMore(false); pillAnchor = null; return; }
    var rect = endRectOf(anchor);
    if (!isInPane(rect, paneR)) { hidePill(); closeXMore(false); pillAnchor = null; return; }
    // ▾ 只在「非 pending 且光标在段尾」时出现；段中续写只给主按钮（连写 n 段只在段尾成立）
    var atEnd = pending ? true : (function () {
      var off = caretOffsetIn(anchor);
      return off == null || off >= commands().editor.paraText(anchor).length;
    })();
    var showMore = !pending && atEnd && commands().editor.paraText(anchor).trim().length >= 2;
    if (!showMore) closeXMore(false);
    pillAnchor = anchor;
    setEditor({
      ghostPending: pending,
      ghostSlow: !!(ghost && ghost.slow),
      ghostShowMore: showMore,
      ghostTip: pending ? '点击取消这次续写' : '让 AI 接着这一段写下去（⌘↵）',
      ghostText: pending ? (ghost && ghost.slow ? '还在写…（点一下取消）' : '正在续写…') : '续写',
      ghostHidden: false,
      ghostL: rect.left, ghostT: rect.top, ghostR: rect.right, ghostB: rect.bottom,
    });
  }

  function placeCaretBeforeGhost(el: any): void {
    var sel = window.getSelection(); if (!sel) return;
    var r = document.createRange();
    var g = el.querySelector('.ghost');
    if (g) r.setStartBefore(g); else { r.selectNodeContents(el); r.collapse(false); }
    r.collapse(true);
    sel.removeAllRanges(); sel.addRange(r);
  }
  function maybePlaceCaret(el: any): void {
    if (document.activeElement !== prose) return;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    var r = sel.getRangeAt(0);
    if (r.startContainer !== el && !el.contains(r.startContainer)) return;
    placeCaretBeforeGhost(el);
  }

  /**
   * 续写统一入口：解析 at 锚点（resolveAnchor）→ 有模型走 live，否则走本地草稿（template）。
   * at 为 null/undefined 视作段尾；段首（at=0 非空段）与无上文空段直接给指引文案、不发起。
   * opts.cardRules（S5a）：文风卡「重新写」带进来的开启规则（{kind,text}[]），只进 live 请求尾部。
   */
  function startGhostFlow(el: any, at: number | null | undefined, opts?: any): void {
    if (!el || !el.isConnected) return;
    var cardRules = opts && Array.isArray(opts.cardRules) && opts.cardRules.length ? opts.cardRules : null;
    var base = commands().editor.paraText(el);
    var anc = resolveAnchor({ before: base, at: at, prevTexts: prevParaTexts(el) });
    if (!anc.ok) {
      if (anc.code === 'need-first-line' || anc.code === 'no-context') toast('先写一句开头，续写才接得上');
      else toast('光标在句首：把光标放进句子里或段尾');
      return;
    }
    removeGhost();
    host.setLastAccept(null);
    commands().editor.hideToolbar();
    prose.setAttribute('aria-busy', 'true');
    var adapter = getActiveAdapter();
    if (adapter) { startGhostFlowLive(el, base, anc.at, anc.context, adapter, cardRules); return; }
    startGhostFlowScripted(el, base, anc.at, anc.context, 'template');
  }

  /* 真实模型：流式续写；失败自动退回本地草稿（灰 + 本地草稿标）并在 toast 里给出「重试」。 */
  function startGhostFlowLive(el: any, base: string, at: number, context: any, adapter: any, cardRules?: any): void {
    var reqId = uid('g');
    var flow: any = {
      el: el, at: at, before: base, state: 'pending', candidates: [], idx: 0,
      span: null, textEl: null, badgeEl: null, timer: null, streamTimer: null,
      slowTimer: null, stopTimer: null, adapter: adapter, live: true, reqId: reqId,
      source: 'model', slow: false, cardRules: cardRules || null,
    };
    ghost = flow;
    armGhostGuard();
    var span = document.createElement('span');
    span.className = 'ghost is-streaming'; span.contentEditable = 'false'; span.dataset.source = 'model';
    var t = document.createElement('span'); t.className = 'ghost-text';
    var badge = document.createElement('span'); badge.className = 'ghost-badge'; badge.hidden = true;
    span.appendChild(t); span.appendChild(badge);
    insertGhostSpanAt(el, at, span);
    flow.span = span; flow.textEl = t; flow.badgeEl = badge; flow.state = 'streaming';
    maybePlaceCaret(el);
    updateGhostPill();
    armGhostWatch(flow, reqId);
    var full = '';
    var req = buildContinuationRequest(context);
    // D12（v1.2）：地图【场景】摘要行（有摘要才拼，空串保持默认请求逐字节一致；无坐标）
    try {
      var mapCmd = ctx.commands && ctx.commands.map;
      var scene = mapCmd && typeof mapCmd.sceneSummary === 'function' ? mapCmd.sceneSummary() : '';
      var sceneExtra = scenePromptLines(scene);
      if (sceneExtra) {
        var sceneMsg = req.messages[req.messages.length - 1];
        if (sceneMsg) sceneMsg.content = sceneMsg.content + sceneExtra;
      }
    } catch { /* 场景摘要不可用：不加行 */ }
    if (cardRules && cardRules.length) {
      var extra = styleCardPromptLines(cardRules);
      var lastMsg = req.messages[req.messages.length - 1];
      if (extra && lastMsg) lastMsg.content = lastMsg.content + extra;
    }
    adapter.generate(req, {
      onToken: function (delta: string) {
        if (ghost !== flow || flow.reqId !== reqId) return;
        full += delta;
        t.textContent = full.replace(/\s*\n+\s*/g, ' ').slice(0, 360);
      }
    }).then(function (text: string) {
      if (ghost !== flow || flow.reqId !== reqId) return;
      if (!el.isConnected || commands().editor.paraText(el) !== base) {
        removeGhost();
        toast('这一段变了，续写已取消');
        return;
      }
      var out = stripRepeatedPrefix(cleanContinuation(text || full), base, at);
      if (!out) throw new Error('模型返回为空');
      flow.candidates = [out];
      flow.idx = 0;
      flow.textEl.textContent = out;
      flow.state = 'ready';
      flow.span.classList.remove('is-streaming');
      flow.badgeEl.hidden = true;
      clearGhostWatch(flow);
      prose.removeAttribute('aria-busy');
      maybePlaceCaret(el);
      updateGhostPill();
      announceGhost('AI 续写好了，按 Tab 采纳');
    }).catch(function (err: any) {
      if (ghost !== flow || flow.reqId !== reqId) return;
      removeGhost();
      if (err && err.name === 'AbortError') return;
      recordError('model.generate', err, 'ghost');
      toast('模型没回话，先用本地草稿垫着（不是模型写的）', '重试', function () { startGhostFlow(el, at, cardRules ? { cardRules: cardRules } : undefined); });
      startGhostFlowScripted(el, base, at, context, 'template');
    });
  }

  /**
   * 本地草稿（无模型 / 模型失败兜底）：source 决定灰字 + 「本地草稿」标。
   * 所有异步回调都先校验 `ghost === flow`（旧 flow 的定时器不得写进新状态）。
   */
  function startGhostFlowScripted(el: any, base: string, at: number, context: any, source: string): void {
    var src: any = source || 'template';
    var reqId = uid('g');
    var cands = ghostCandidates(base);
    var flow: any = {
      el: el, at: at, before: base, state: 'pending', candidates: cands, idx: 0,
      span: null, textEl: null, badgeEl: null, timer: null, streamTimer: null,
      slowTimer: null, stopTimer: null, adapter: null, live: false, reqId: reqId,
      source: src, slow: false,
    };
    ghost = flow;
    armGhostGuard();
    // 从模型失败路径回退进来时，removeGhost() 已清掉 aria-busy，这里重新挂上（pending/streaming 期间 true）
    prose.setAttribute('aria-busy', 'true');
    updateGhostPill();
    armGhostWatch(flow, reqId);
    flow.timer = setTimeout(function () {
      if (ghost !== flow) return;
      flow.timer = null;
      if (!el.isConnected || commands().editor.paraText(el) !== base) {
        removeGhost();
        toast('这一段变了，续写已取消');
        return;
      }
      var span = document.createElement('span');
      span.className = 'ghost is-streaming' + (src === 'template' ? ' is-tpl' : '');
      span.contentEditable = 'false';
      span.dataset.source = src;
      var t = document.createElement('span'); t.className = 'ghost-text';
      var badge = document.createElement('span'); badge.className = 'ghost-badge';
      badge.textContent = ghostBadgeText(src, 0, cands.length);
      badge.hidden = true;
      span.appendChild(t); span.appendChild(badge);
      insertGhostSpanAt(el, at, span);
      flow.span = span; flow.textEl = t; flow.badgeEl = badge; flow.state = 'streaming';
      maybePlaceCaret(el);
      updateGhostPill();
      var full = cands[0] || '', i = 0;
      flow.streamTimer = setInterval(function () {
        if (ghost !== flow) { clearInterval(flow.streamTimer); flow.streamTimer = null; return; }
        i = Math.min(full.length, i + 2);
        t.textContent = full.slice(0, i);
        maybePlaceCaret(el);
        if (i >= full.length) {
          clearInterval(flow.streamTimer); flow.streamTimer = null;
          flow.state = 'ready';
          span.classList.remove('is-streaming');
          badge.hidden = false;
          clearGhostWatch(flow);
          prose.removeAttribute('aria-busy');
          maybePlaceCaret(el);
          updateGhostPill();
          announceGhost(src === 'template' ? '本地草稿续写好了，按 Tab 采纳' : 'AI 续写好了，按 Tab 采纳');
        }
      }, 34);
    }, 900 + Math.random() * 700);
  }

  function cancelGhost(): void {
    if (!ghost) return;
    if (ghost.state === 'ready') { dismissGhost(); return; }
    removeGhost();
  }

  function cycleGhost(dir: number): void {
    if (!ghost || ghost.state !== 'ready') return;
    if (ghost.live) {
      // 「换一版」= 同一锚点重开（旧 ghost 先移除，不允许新旧并存）
      var gel = ghost.el, ga = ghost.at;
      removeGhost();
      startGhostFlow(gel, ga);
      return;
    }
    var n = ghost.candidates.length;
    ghost.idx = (ghost.idx + (dir || 1) + n) % n;
    ghost.textEl.textContent = ghost.candidates[ghost.idx];
    ghost.badgeEl.textContent = ghostBadgeText(ghost.source, ghost.idx, n);
    placeCaretBeforeGhost(ghost.el);
    updateGhostPill();
    commands().drawer.noteGhostChoice('cycle', ghost.el, ghost.at);
  }
  function dismissGhost(): void {
    if (!ghost) return;
    var el = ghost.el, at = ghost.at;
    var wasReady = ghost.state === 'ready';
    if (isMobile()) { fabMute.el = el; fabMute.until = Date.now() + 3000; }
    removeGhost();
    if (wasReady && el.isConnected) placeCaretAtOffset(el, at);
    if (wasReady) commands().drawer.noteGhostChoice('dismiss', el, at);
  }
  function acceptGhost(): void {
    if (!ghost || ghost.state !== 'ready') return;
    var g = ghost;
    var el = g.el, cand = g.candidates[g.idx], at = g.at, before = g.before;
    if (!el.isConnected) { removeGhost(); return; }
    commands().editor.syncActiveFromDom();
    ctx.doc.tx('acceptGhost', function () {
      removeGhost();
      // 只增不改：before.slice(0, at) + 候选 + before.slice(at)
      el.textContent = applyContinuation(before, at, cand);
      el.classList.add('is-ai', 'cycling');
      setTimeout(function () { el.classList.remove('cycling'); }, 520);
      placeCaretAtOffset(el, at + cand.length);
      host.setLastAccept(null);
      commands().editor.syncActiveFromDom();
      commands().editor.syncStats();
    });
    commands().editor.hideToolbar();
    toast('已接上 · 标为 ✦ AI 写入 · 再按 ⌘↵ 接着写', '撤销', commands().editor.undo);
    commands().drawer.noteGhostChoice('accept', el, at);
  }

  function caretPara(): any {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    return commands().editor.paraOf(sel.getRangeAt(0).startContainer);
  }

  /* ---- 编辑器事件 ---- */
  prose.addEventListener('keydown', function (e: any) {
    if (candDlg.isOpen()) return;
    if (e.key === 'Tab') {
      // Tab 只在 ghost ready 时有语义：采纳 / 换一版。无 ghost 完全放行（交还浏览器原生）。
      if (!ghost) return;
      e.preventDefault();
      if (ghost.state === 'ready') { if (e.shiftKey) cycleGhost(-1); else acceptGhost(); }
      return;
    }
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      removeGhost();
      host.setLastAccept(null);
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      var r = sel.getRangeAt(0);
      var para = commands().editor.paraOf(r.startContainer);
      if (!para) return;
      r.deleteContents();
      var tail = document.createRange();
      tail.setStart(r.startContainer, r.startOffset);
      tail.setEnd(para, para.childNodes.length);
      var frag = tail.extractContents();
      var np = document.createElement('p');
      np.className = 'para';
      np.dataset.id = uid('p');
      np.appendChild(frag);
      para.after(np);
      commands().editor.placeCaretEnd(np);
      if (!commands().editor.paraText(np)) np.textContent = '';
      commands().editor.syncActiveFromDom();
      commands().editor.syncStats();
      commands().editor.hideToolbar();
      return;
    }
    if (e.key === 'Escape') {
      if (ghost) { e.preventDefault(); e.stopPropagation(); cancelGhost(); return; }
      if (host.getLastAccept()) { host.setLastAccept(null); }
    }
  });

  prose.addEventListener('input', function () {
    // 在锚点段里打字/删字/Enter 拆段 → 静默取消（其它段输入不影响 ghost）
    if (ghost && caretPara() === ghost.el) removeGhost();
    host.setLastAccept(null);
    deps.undoStack.clear();
    commands().editor.syncActiveFromDom();
    commands().editor.syncStats();
    commands().editor.hideToolbar();
    updateGhostPill();
  });

  prose.addEventListener('paste', function (e: any) {
    e.preventDefault();
    var txt = ((e.clipboardData || (window as any).clipboardData).getData('text/plain') || '').replace(/\r/g, '');
    var parts = txt.split(/\n+/).map(function (s: string) { return s.trim(); }).filter(Boolean);
    if (!parts.length) return;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    var range = sel.getRangeAt(0);
    var para = commands().editor.paraOf(range.startContainer);
    if (!para) return;
    removeGhost();
    range.deleteContents();
    range.insertNode(document.createTextNode(parts[0]));
    var cur = para;
    for (var i = 1; i < parts.length; i++) {
      var np = document.createElement('p');
      np.className = 'para'; np.dataset.id = uid('p'); np.textContent = parts[i];
      cur.after(np); cur = np;
    }
    commands().editor.placeCaretEnd(cur);
    deps.undoStack.clear();
    commands().editor.syncActiveFromDom();
    commands().editor.syncStats();
  });

  prose.addEventListener('blur', function () {
    if (ghost && ghost.state !== 'pending') removeGhost();
    updateGhostPill();
  });

  prose.addEventListener('click', function () { setTimeout(updateGhostPill, 0); });
  prose.addEventListener('touchend', function () { setTimeout(updateGhostPill, 60); setTimeout(updateGhostPill, 320); });

  /* 手机：段落 ✦ 浮标 + 键盘 dock */
  deps.bindTap(paraFab, function () {
    if (ghost) { cancelGhost(); return; }
    var el = (fabTarget && fabTarget.isConnected) ? fabTarget : caretPara();
    if (!el || !el.isConnected) { toast('先点一下要续写的那一段'); return; }
    startGhostFlow(el, commands().editor.paraText(el).length);
  });
  // F7：#mDock 换 MobileDock 岛（#reactDock）—— bindTap 挂容器，按 closest 路由到三块动作
  //（手势壳原样保留：mousedown/touchstart preventDefault 防抢焦点，touchend 手动分发 + 700ms 去重）。
  deps.bindTap(dockHost, function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#dockGhost')) {
      if (ghost) { cancelGhost(); return; }
      var el = caretPara();
      if (!el) { toast('先点一下要续写的那一段'); return; }
      var at = caretOffsetIn(el);
      startGhostFlow(el, at == null ? commands().editor.paraText(el).length : at);
      return;
    }
    if (t.closest('#dockKb')) { try { prose.blur(); } catch (err) {} return; }
    var b = t.closest('[data-dgb]');
    if (!b) return;
    var act = b.getAttribute('data-dgb');
    if (act === 'accept') acceptGhost();
    else if (act === 'cycle') cycleGhost(1);
    else dismissGhost();
  });

  /* 主动触发入口（F10：节点归 EditorIsland，事件经 actions 回注这三个处理函数）：
   * 段尾 «✦ 续写»、▾ 菜单（xmorePillDown 记号处理「点 ▾ 关菜单」）、完成后的操作条三键。 */
  function onGhostMain(): void {
    if (xmoreMenu.isOpen()) { closeXMore(false); return; }
    if (ghost) { cancelGhost(); return; }
    var el = caretPara();
    if (!el) { toast('先把光标放进一段正文里'); return; }
    startGhostFlow(el, commands().editor.paraText(el).length);
  }
  function onGhostMoreDown(): void { xmorePillDown = xmoreMenu.isOpen(); }
  function onGhostMoreClick(): void {
    if (xmorePillDown) {
      xmorePillDown = false;
      xmoreMenu.close();
      var m = pillMoreEl();
      if (m && m.isConnected && pillVisible()) { try { m.focus(); } catch (e) {} }
      return;
    }
    if (xmoreMenu.isOpen()) { closeXMore(true); return; }
    openXMore();
  }
  function onGhostBar(act: string): void {
    if (act === 'accept') acceptGhost();
    else if (act === 'cycle') cycleGhost(1);
    else dismissGhost();
  }

  return {
    pillVisible, pillMoreEl, hidePill, closeXMore, openXMore, removeGhost, armGhostGuard,
    armGhostWatch, clearGhostWatch, announceGhost, insertGhostSpanAt, placeCaretAtOffset,
    caretOffsetIn, prevParaTexts, scheduleFloatingUpdate, endRectOf, currentBlocked,
    updateMobileBar, updateGhostPill, placeCaretBeforeGhost, maybePlaceCaret,
    startGhostFlow, startGhostFlowLive, startGhostFlowScripted, cancelGhost, cycleGhost,
    dismissGhost, acceptGhost, caretPara, onGhostMain, onGhostMoreDown, onGhostMoreClick, onGhostBar,
    xmoreHost, xmoreMenu, pillAnchor, floatSched, fabTarget, fabMute,
    getGhost(): any { return ghost; },
    isOpen(): boolean { return !!ghost; },
    getPillAnchor(): any { return pillAnchor; },
    getUndoStack(): any { return deps.undoStack; },
  };
}
