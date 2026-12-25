/**
 * commands/editor.ts（Phase 1）：编辑器渲染 / 状态条 / 选区工具条（原 app.js 291–528 段）。
 *
 * 形态：createEditorCommands(ctx, deps) → 工厂闭包。跨模块调用只走 ctx.commands.<域>.<fn>()，
 * 晚声明（drawer/ghost 命令）由注册顺序保证在调用时已就位（app.js 里 assign 之后再 mount）。
 * 顶层的 savedSel / lastAccept 是跨域可变状态（ghost.ts / drawer 读写），经 deps.host 暴露读写口。
 */

import { setEditor } from '../../ui/features/editor/editor-store';
import { setShelf } from '../../ui/features/shelf/shelf-store';
import { getFormat } from '../../ui/features/export/export-store';
import { getModelSummary } from '../model-settings';
import { toast } from '../../ui/features/feedback/toast-bridge';
import { createReactMenuHost } from '../../ui/kit/react/MenuHost';
import { layerStack } from '../../ui/services/layer-stack';
import { undoOnce } from '../../ui/services/undo';
import type { UndoStack, UndoSnapshot } from '../../ui/services/undo';

/* undo.ts 的 UndoStack 是泛型（默认 unknown）；pushUndo 写的快照形状是 { docId, title, paras }。 */
export interface Para { id: string; text: string; ai: boolean }
export interface UndoSnap { docId: string; title: string; paras: Para[] }

export interface EditorDeps {
  /** app.js 顶层可变引用：doc / prose / docTitle / statsEl / docListEl / mTitle / undoStack / savedSel / lastAccept */
  activeDoc(): { id: string; title: string; paras: Para[] } | null;
  docById(id: string): { id: string; title: string; paras: Para[] } | null;
  isMobile(): boolean;
  now(): number;
  textLen(s: string): number;
  uid(p?: string): string;
  docTitle: any;
  prose: any;
  exportOpts(): { indent: boolean; blank: boolean; skipEmpty: boolean };
  statsEl: any;
  docListEl: any;
  mTitle: any;
  undoStack: UndoStack<Para[]>;
  /** 跨域可变状态（savedSel / lastAccept）宿主：ghost / drawer 共用，避免命令模块互 import。 */
  host: {
    getSavedSel(): any;
    setSavedSel(v: any): void;
    getLastAccept(): any;
    setLastAccept(v: any): void;
  };
}

export function createEditorCommands(ctx: any, deps: EditorDeps) {
  const { activeDoc, docById, isMobile, textLen, uid, docTitle, prose, statsEl, docListEl, mTitle, undoStack, host } = deps;
  const $$ = (s: string, r?: any) => Array.prototype.slice.call((r || document).querySelectorAll(s));

  function paraText(node: any): string {
    const c = node.cloneNode(true);
    $$('.ghost', c).forEach(function (n: any) { n.remove(); });
    return (c.textContent || '').replace(/\u00a0/g, '').replace(/\s+$/, '');
  }

  function buildPara(p: any): any {
    const node = document.createElement('p');
    node.className = 'para' + (p.ai ? ' is-ai' : '');
    node.dataset.id = p.id;
    node.textContent = p.text || '';
    return node;
  }

  function renderEditor(): void {
    const doc = activeDoc();
    if (!doc) return;
    if (!doc.paras.length) doc.paras.push({ id: uid('p'), text: '', ai: false });
    docTitle.value = doc.title;
    autoGrowTitle();
    prose.innerHTML = '';
    doc.paras.forEach(function (p: any) { prose.appendChild(buildPara(p)); });
    syncStats();
    hideToolbar();
    (ctx.commands as any).drawer.closeDrawer();
    (ctx.commands as any).ghost.removeGhost();
    host.setLastAccept(null);
  }

  function autoGrowTitle(): void {
    if (!docTitle || docTitle.tagName !== 'TEXTAREA') return;
    docTitle.style.height = 'auto';
    docTitle.style.height = Math.max(34, docTitle.scrollHeight) + 'px';
  }

  function syncActiveFromDom(): void {
    const doc = activeDoc();
    if (!doc) return;
    // 把散落的裸文本节点收进段落
    Array.prototype.slice.call(prose.childNodes).forEach(function (n: any) {
      if (n.nodeType === 3 && n.textContent.trim()) {
        const p = document.createElement('p'); p.className = 'para';
        prose.insertBefore(p, n); p.appendChild(n);
      }
    });
    let els = Array.prototype.slice.call(prose.children);
    if (!els.length) {
      els = [buildPara({ id: uid('p'), text: '', ai: false })];
      prose.appendChild(els[0]);
    }
    const paras = els.map(function (node: any) {
      node.classList.add('para');
      if (!node.dataset.id) node.dataset.id = uid('p');
      return { id: node.dataset.id, text: paraText(node), ai: node.classList.contains('is-ai') };
    });
    ctx.doc.setParas(doc.id, paras); // 写入口唯一：同内容 noop，不涨 revision
  }

  function syncStats(): void {
    const doc = activeDoc();
    if (!doc) return;
    const ps = doc.paras.filter(function (p: any) { return p.text.trim() !== ''; });
    let chars = 0;
    ps.forEach(function (p: any) { chars += textLen(p.text); });
    statsEl.textContent = ps.length + ' 段 · ' + chars + ' 字';
    const item = docListEl.querySelector('[data-doc-id="' + doc.id + '"] .doc-count');
    if (item) item.textContent = ps.length + ' 段';
    updateStatusBar();
  }
  function updateStatusBar(): void {
    const doc = activeDoc(); if (!doc) return;
    const ps = doc.paras.filter(function (p: any) { return p.text.trim() !== ''; });
    let chars = 0, aiN = 0, aiChars = 0;
    ps.forEach(function (p: any) { const n = textLen(p.text); chars += n; if (p.ai) { aiN++; aiChars += n; } });
    // F10：sbDoc / sbAi 归 EditorIsland（TipSpan，tooltip 走 kit/Tooltip，原生 title 已删）
    setEditor({ docTitle: doc.title || '未命名' });
    if (mTitle) mTitle.textContent = doc.title || '未命名';
    const pct = chars ? Math.round(aiChars / chars * 100) : 0;
    setEditor({
      aiText: aiN ? ('✦ AI ' + aiN + ' 段 · ' + pct + '%') : '✦ 暂无 AI 写入',
      aiOn: aiN > 0,
      aiTip: aiN ? ('AI 写入 ' + aiN + ' 段 / 共 ' + ps.length + ' 段，占 ' + pct + '% 字数') : '正文里还没有 AI 写入的内容',
    });
    const o = deps.exportOpts();
    // F9：sbExport 文案推快照（岛渲染，portal 回 #slotSbExport）；公式逐字保留。
    setShelf({ exportText: (getFormat() === 'md' ? 'Markdown' : 'TXT') + ' · ' + (o.indent ? '缩进' : '无缩进') + ' · ' + (o.blank ? '空行' : '无空行') + (o.skipEmpty ? '' : ' · 留空段') });
  }
  function updateModelIndicator(): void {
    // F10：sbModel 归 EditorIsland（TipButton，点击 → actions.openSettings）
    const s = getModelSummary();
    setEditor({
      modelText: s.text,
      modelTone: s.tone === 'live' ? 'live' : s.tone === 'warn' ? 'warn' : '',
      modelTip: s.detail + '（点击打开设置）',
    });
  }

  function pushUndo(): void {
    const doc = activeDoc();
    if (!doc) return;
    // 深拷贝仍在调用方（undo 快照的形状必须与存档一致）；上限 30 与裁剪在 services/undo
    undoStack.push({ docId: doc.id, title: doc.title, paras: JSON.parse(JSON.stringify(doc.paras)) } as UndoSnapshot<Para[]>);
  }
  function undo(): void {
    // 「找不到 doc 就丢弃这条、不再继续弹」的规则在 undoOnce 里（只有一份）
    const ok = undoOnce(undoStack, docById as any, function (snap: any, doc: any) {
      ctx.doc.restoreDoc(doc.id, snap.title, snap.paras);
      // 快照可能属于别的章：把 activeId 拨回它（与旧行为一致）
      if (ctx.doc.getActiveId() !== snap.docId) ctx.doc.setActiveDoc(snap.docId);
    });
    if (!ok) return;
    (ctx.commands as any).chapters.renderDocList();
    renderEditor();
    toast('已撤销');
  }

  function placeCaretEnd(node: any): void {
    const sel = window.getSelection(); if (!sel) return;
    const r = document.createRange();
    const last = node.lastChild;
    if (last && last.nodeType === 3) r.setStart(last, last.textContent.length);
    else r.selectNodeContents(node);
    r.collapse(false);
    sel.removeAllRanges(); sel.addRange(r);
  }

  function paraOf(node: any): any {
    const n = node && node.nodeType === 3 ? node.parentElement : node;
    return n && n.closest ? n.closest('.para') : null;
  }

  /* ---- 选区工具条 ---- */
  function boundaryPara(node: any, offset: number, isEnd: boolean): any {
    if (!node) return null;
    if (node.nodeType === 1 && node.classList && node.classList.contains('para')) {
      // 三击/整段选中时，Chrome 会把结束点落在下一段元素的 (para, 0)：归回上一段
      if (isEnd && offset === 0) {
        const prev = node.previousElementSibling;
        if (prev && prev.classList && prev.classList.contains('para')) return prev;
      }
      // 起点落在某段元素末尾：归到下一段
      if (!isEnd && offset >= node.childNodes.length) {
        const next = node.nextElementSibling;
        if (next && next.classList && next.classList.contains('para')) return next;
      }
      return node;
    }
    const p = paraOf(node);
    if (p) return p;
    // 选区边界在 #prose 这类容器上（如选中最后一段到末尾）
    if (node.childNodes && node.childNodes.length) {
      let idx = isEnd ? offset - 1 : offset;
      idx = Math.max(0, Math.min(node.childNodes.length - 1, idx));
      const child = node.childNodes[idx];
      if (child) { const cp = paraOf(child); if (cp) return cp; }
    }
    return null;
  }
  function offsetsInPara(para: any, range: any): { from: number; to: number } {
    const full = paraText(para);
    const base = document.createRange();
    base.selectNodeContents(para);
    const cs = base.cloneRange();
    try { cs.setEnd(range.startContainer, range.startOffset); } catch (e) {}
    const ce = base.cloneRange();
    try { ce.setEnd(range.endContainer, range.endOffset); } catch (e) {}
    let from = Math.max(0, Math.min(full.length, cs.toString().length));
    let to = Math.max(0, Math.min(full.length, ce.toString().length));
    if (to < from) to = from;
    return { from: from, to: to };
  }
  function selectionInsideProse(): any {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    const sp = boundaryPara(r.startContainer, r.startOffset, false);
    const ep = boundaryPara(r.endContainer, r.endOffset, true);
    if (!sp || !ep || sp !== ep || !sp.isConnected) return null;
    const off = offsetsInPara(sp, r);
    if (off.to <= off.from) return null;
    return { range: r, para: sp, from: off.from, to: off.to };
  }
  /* F10：选区工具条迁 kit/Popover（EditorIsland，挂 #reactEditor）。
   * 开合真源 = selHost/selDlg（layer:'sel' 守卫层 prio 20，不占历史）；Esc 唯一权威仍是 layerStack.closeTop()；
   * 从层级关闭（Esc/返回）→ onOpenChange(false,'layer') → 清选区（旧 pushGuard 回调的等价物）。
   * 定位交 Popover.Positioner（锚点 = 选区 range 的视口矩形）；这里只推快照。 */
  var selHost = createReactMenuHost(layerStack);
  const selDlg = selHost.register({
    id: 'sel',
    layer: 'sel',
    onOpenChange: function (open: boolean, from: string) {
      if (!open && from === 'layer') clearSelection();
    },
  });
  const candDlg = { isOpen: function () { return (ctx.commands as any).drawer.isDrawerOpen(); } };
  function updateToolbar(): void {
    const s = selectionInsideProse();
    if (!s) { host.setSavedSel(null); hideToolbar(); return; }
    const text = paraText(s.para).slice(s.from, s.to);
    if (!text.trim()) { host.setSavedSel(null); hideToolbar(); return; }
    host.setSavedSel({ para: s.para, from: s.from, to: s.to, text: text, range: s.range.cloneRange() });
    const rect = s.range.getBoundingClientRect();
    setEditor({ selL: rect.left, selT: rect.top, selR: rect.right, selB: rect.bottom });
    if (!selDlg.isOpen()) selDlg.open();
  }
  function hideToolbar() { selDlg.close(); }

  let selTimer: any = null;
  document.addEventListener('selectionchange', function () {
    if (isMobile()) {
      if (selTimer) clearTimeout(selTimer);
      selTimer = setTimeout(function () {
        selTimer = null;
        if (!candDlg.isOpen()) updateToolbar();
        (ctx.commands as any).ghost.updateGhostPill();
      }, 220);
      return;
    }
    if (!candDlg.isOpen()) updateToolbar();
    (ctx.commands as any).ghost.updateGhostPill();
  });
  prose.addEventListener('mouseup', function () { setTimeout(updateToolbar, 0); });
  prose.addEventListener('keyup', function (e: any) {
    if (e.shiftKey || (e.key && e.key.indexOf('Arrow') === 0)) setTimeout(updateToolbar, 0);
  });
  function doSelAct(act: string): void {
    if (act === 'close') { clearSelection(); hideToolbar(); return; }
    if (!host.getSavedSel()) return;
    if (isMobile()) { try { if (document.activeElement && (document.activeElement as any).blur) (document.activeElement as any).blur(); } catch (e) {} }
    (ctx.commands as any).drawer.openDrawer(act);
  }
  function clearSelection(): void {
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    host.setSavedSel(null);
  }

  return {
    selHost,
    selDlg,
    paraText,
    buildPara,
    renderEditor,
    autoGrowTitle,
    syncActiveFromDom,
    syncStats,
    updateStatusBar,
    updateModelIndicator,
    pushUndo,
    undo,
    placeCaretEnd,
    paraOf,
    boundaryPara,
    offsetsInPara,
    selectionInsideProse,
    updateToolbar,
    hideToolbar,
    doSelAct,
    clearSelection,
    /** 窗口 resize 时清手机选区定时器（原 app.js 2729 行）。 */
    clearSelTimer(): void { if (selTimer) { clearTimeout(selTimer); selTimer = null; } },
  };
}
