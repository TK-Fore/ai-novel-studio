/**
 * shell/session.ts（Phase 5）：会话装配 —— 首次载档、持久化（persistNow）、全局键盘（Esc 唯一权威）、
 * 手机壳层绑定、视口事件、设置接线与启动序列（原 app.js 162–239 / 445–464 / 624–798 段）。
 *
 * 形态：createSessionCommands(ctx, deps) → 工厂闭包；全局键盘为独立的 installSessionKeydown（2 空格缩进
 * 与旧 app.js 一致，e2-layer-stack 的 Esc 三行切片断言不动）。
 */
import { STORAGE_KEYS } from '../ui/services/persist';
import { layerStack } from '../ui/services/layer-stack';
import { getTheme, initTheme, themeInfo, toggleTheme } from '../ui/features/settings/theme-store';
import { applyFs, currentFs, formatFs, initFs, setFsProse, cycleFsPreset } from '../ui/features/settings/font-size';
import { bindExportOpts } from '../ui/features/settings/opts-bridge';
import { subscribeFormat } from '../ui/features/export/export-store';
import { saveWorkspaceToDesktop } from '../data/desktop-bootstrap';
import { healDocumentIds } from './id-seq';
import { sanitizeTrashEntries } from './trash';
import { recordError } from './error-log';
import { initModelSettings } from './model-settings';
import { getWorldtree } from '../ui/features/worldtree/worldtree-store';

export interface SessionDeps {
  state: any;
  undoStack: any;
  idSeq: any;
  activeDoc(): any;
  host: any;
  dom: any;
  toast: any;
  getDrawer(): any;
}

export function createSessionCommands(ctx: any, deps: SessionDeps) {
  const { state, undoStack, idSeq, activeDoc, host, dom, toast, getDrawer } = deps;
  const { prose, docTitle, docListEl, editorPane, sidebar, sideScrim, mTitle, dreamLayer, isMobile, scrim, vv, syncViewport } = dom;
  const $ = (s: string, r?: any): any => (r || document).querySelector(s);
  const commands = () => ctx.commands as any;

  // 键名唯一注册处：ui/services/persist.ts 的 STORAGE_KEYS（值就是现网那 7 个键，一个都没改）
  var LS_WS = STORAGE_KEYS.workspace;
  var lastSavedSnap = '';

  /* ================= 首次载档 =================
   * 桌面（Tauri）下 main.js 在启动本脚本前已取回 SQLite 工作区快照并挂到 window；
   * 有就优先用它（SQLite 为权威来源）；浏览器下仍走 localStorage。 */
  function loadWorkspace() {
    var desktopBootReady = typeof window !== 'undefined' && (window as any).__WORKSPACE_BOOTSTRAP_READY__ === true;
    var desktopBootWs = desktopBootReady && (window as any).__WORKSPACE_BOOTSTRAP__ ? (window as any).__WORKSPACE_BOOTSTRAP__ : null;
    try {
      var savedWs = desktopBootReady ? desktopBootWs : JSON.parse(localStorage.getItem(LS_WS) || 'null');
      if (savedWs && Object.prototype.toString.call(savedWs.docs) === '[object Array]' && savedWs.docs.length) {
        var savedBranch = typeof savedWs.activeBranchId === 'string' && savedWs.activeBranchId ? savedWs.activeBranchId : 'main';
        var okDocs = savedWs.docs.filter(function (d: any) {
          return d && typeof d.id === 'string' && typeof d.title === 'string' &&
            Object.prototype.toString.call(d.paras) === '[object Array]';
        });
        if (okDocs.length) {
          var loadedDocs = okDocs.map(function (d: any) {
            var doc: any = { id: d.id, title: d.title, paras: d.paras.filter(function (p: any) {
              return p && typeof p.text === 'string';
            }).map(function (p: any) { return { id: String(p.id || idSeq.next('p')), text: p.text, ai: !!p.ai }; }) };
            // schema v3：章归属 / 节点绑定 / 待分 / 分岔来源逐字段透传（缺省不外露，老存档形状不变）
            if (typeof d.branchId === 'string' && d.branchId) doc.branchId = d.branchId;
            if (typeof d.nodeId === 'string' && d.nodeId) doc.nodeId = d.nodeId;
            if (d.pendingSplit === true) doc.pendingSplit = true;
            if (typeof d.originChapterId === 'string' && d.originChapterId) doc.originChapterId = d.originChapterId;
            return doc;
          });
          var hasActive = loadedDocs.some(function (d: any) { return d.id === savedWs.activeId; });
          ctx.doc.replaceDocs(loadedDocs, hasActive ? savedWs.activeId : loadedDocs[0].id);
          state.activeBranchId = savedBranch;
          if (savedWs.exportOpts) {
            ['indent', 'blank', 'skipEmpty'].forEach(function (k) {
              if (typeof savedWs.exportOpts[k] === 'boolean') state.exportOpts[k] = savedWs.exportOpts[k];
            });
          }
          // 回收站：旧存档没有 trash 字段 → []；逐条容错
          state.trash = sanitizeTrashEntries(savedWs.trash);
        }
      } else if (
        savedWs && Object.prototype.toString.call(savedWs.docs) === '[object Array]' && savedWs.docs.length === 0 &&
        typeof savedWs.activeBranchId === 'string' && savedWs.activeBranchId
      ) {
        // v3 空枝快照（切到一条还没有章节的分枝后保存 / 重启）：不回落默认种子文档，空着等用户写或切回
        ctx.doc.replaceDocs([], '');
        state.activeBranchId = savedWs.activeBranchId;
        state.trash = sanitizeTrashEntries(savedWs.trash);
        if (savedWs.exportOpts) {
          ['indent', 'blank', 'skipEmpty'].forEach(function (k) {
            if (typeof savedWs.exportOpts[k] === 'boolean') state.exportOpts[k] = savedWs.exportOpts[k];
          });
        }
      }
    } catch (e) {}
    // 加载存档或首次启动的默认文档都先吸收既有 id 序号并去重（对已 heal 的存档幂等）
    healDocumentIds(state.docs.concat(state.trash), idSeq);
    // 兜底：若存档章节 id 曾被 heal 重分配，先前算出的 activeId 可能悬空 → 回到第一章
    if (state.docs.length && !state.docs.some(function (d: any) { return d.id === state.activeId; })) {
      ctx.doc.setActiveDoc(state.docs[0].id);
    }
  }

  /* ================= 本地持久化（v0.1） ================= */
  function persistNow() {
    try {
      if (activeDoc()) commands().editor.syncActiveFromDom();
      // v3：当前工作集所在分枝随快照保存（缺省主线不外露，老格式不变）
      var snapObj: any = { docs: state.docs, activeId: state.activeId, exportOpts: state.exportOpts, trash: state.trash };
      if (state.activeBranchId && state.activeBranchId !== 'main') snapObj.activeBranchId = state.activeBranchId;
      var snap = JSON.stringify(snapObj);
      if (snap !== lastSavedSnap) {
        lastSavedSnap = snap;
        localStorage.setItem(LS_WS, snap);
      }
      // 主题键由 theme-store 在 setTheme 时立即落盘（F2），这里不用再写。
      // 桌面下额外异步写 SQLite（fire-and-forget）；浏览器下为 no-op。
      saveWorkspaceToDesktop(snapObj);
      // 多书：把当前编辑器内容回写进内存里的当前书，并异步落盘到 store。
      if (ctx.commands.shelf && ctx.commands.shelf.isBootstrapped()) {
        var cb = ctx.commands.shelf.curBook();
        if (cb) {
          cb.docs = state.docs;
          cb.trash = state.trash;
          cb.activeDocId = state.activeId;
          cb.activeBranchId = state.activeBranchId || 'main';
          cb.updatedAt = Date.now();
          ctx.commands.shelf.queueShelfSave();
        }
      }
      // FR-03：字先存，再异步判定是否弹绑定条 / 亮黄点（不阻断保存）
      if (commands().bindNode && typeof commands().bindNode.onChapterSaved === 'function') {
        void Promise.resolve(commands().bindNode.onChapterSaved()).catch(function () { /* 判定失败不打断写稿 */ });
      }
    } catch (e) {
      // 落盘失败（配额满 / 隐私模式）不打断写稿，但要有据可查
      recordError('persist.local', e, 'localStorage');
    }
  }

  /* ================= 新建章节 / 标题输入 ================= */
  function installTitleInputs() {
    $('#btnNewDoc').addEventListener('click', function () {
      commands().editor.syncActiveFromDom();
      var n = state.docs.length + 1;
      var d: any = { id: idSeq.next('d'), title: '第 ' + n + ' 章 无题', paras: [{ id: idSeq.next('p'), text: '', ai: false }] };
      // FR-03 规则 1：新建章默认绑当前枝当前节点（无节点则 NULL，保存后由绑定条接管）
      var wt = getWorldtree();
      var branch = state.activeBranchId || 'main';
      if (wt.selectedId && (!wt.activeBranchId || wt.activeBranchId === branch)) {
        d.nodeId = wt.selectedId;
        d.branchId = branch;
      }
      ctx.doc.addDoc(d, true);
      undoStack.clear();
      commands().chapters.renderDocList();
      commands().editor.renderEditor();
      commands().chapters.closeSide();
      docTitle.focus();
      try { docTitle.select(); } catch (e) {}
      // FR-03：无节点的新章同步状态栏「未绑定节点」/黄点（真正弹条在保存后）
      if (commands().bindNode && typeof commands().bindNode.onChapterSaved === 'function') {
        void Promise.resolve(commands().bindNode.onChapterSaved()).catch(function () { /* noop */ });
      }
    });
    docTitle.addEventListener('input', function () {
      var doc = activeDoc(); if (!doc) return;
      ctx.doc.setTitle(doc.id, docTitle.value);
      commands().editor.autoGrowTitle();
      var label = docListEl.querySelector('[data-doc-id="' + doc.id + '"] .doc-label');
      if (label) label.textContent = doc.title || '无题';
      commands().editor.updateStatusBar();
    });
  }

  /* ================= 设置 / 主题 / 字号 / 导出排版接线 ================= */
  function updateStatusBar() { return commands().editor.updateStatusBar(); }
  function installSettings() {
    setFsProse(prose); // 字号没手动设过时从 #prose 的 computed font-size 读当前值
    initTheme();       // 读回同名 localStorage 键 → 落 data-theme / colorScheme
    initFs();          // 读回字号键 → 写 --editor-fs
    bindExportOpts(state.exportOpts, function () {
      // 拨开关（设置/导出两侧的 SwitchRow 都写同一份 exportOpts）→ 刷新状态条文案
      updateStatusBar();
    });
    // 切 TXT/Markdown 走岛里的 setFormat → 补第二订阅刷新状态条 sbExport 文案
    subscribeFormat(function () { updateStatusBar(); });
  }

  /* ================= 手机壳层绑定 ================= */
  /** 手机端「换个写法…」入口（⋯ 更多 sheet，B 案；桌面唯一入口仍是段尾 pill 的 ▾）。
   *  anchor = 光标所在段 → 当前文档末段（caretPara 口径：只在有选区时取 startContainer，不要求焦点在正文）。 */
  function openMobileStylePanel() {
    var sel = window.getSelection();
    var caretNode = sel && sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
    var anchorEl = caretNode ? commands().editor.paraOf(caretNode) : null;
    var doc = activeDoc();
    if (!anchorEl && doc && doc.paras && doc.paras.length) {
      anchorEl = prose.querySelector('.para[data-id="' + doc.paras[doc.paras.length - 1].id + '"]');
    }
    if (!anchorEl || !anchorEl.isConnected) return;
    commands().drawer.openStylePanel(anchorEl, commands().editor.paraText(anchorEl).length);
  }
  function installShellBindings() {
    var mMenuBtn = $('#mMenuBtn'), mDreamBtn = $('#mDreamBtn'), mMoreBtn = $('#mMoreBtn');
    if (mMenuBtn) mMenuBtn.addEventListener('click', function () {
      if (sidebar.classList.contains('open')) commands().chapters.closeSide(); else commands().chapters.openSide();
    });
    if (mDreamBtn) mDreamBtn.addEventListener('click', function () { commands().dream.openDream(); });
    if (mMoreBtn) mMoreBtn.addEventListener('click', function () {
      var moreItems: any[] = [
        { label: '导出', sub: 'TXT / Markdown · 排版设置', onPick: function () { commands().system.openExport(); } },
        { label: '设置', sub: '主题与导出默认值', onPick: function () { commands().system.openSettings(); } },
      ];
      // 手机端的「换个写法…」入口（B 案：桌面走段尾 ▾，手机无 pill/▾，挂到 ⋯ 更多 sheet）
      if (!ctx.commands.plugins || ctx.commands.plugins.isEnabled('plugin-style-card')) {
        moreItems.push({ label: '我的文风卡', sub: '换个写法 · 开关规则', onPick: function () { openMobileStylePanel(); } });
      }
      moreItems.push(
        { label: '切换明暗', sub: '现在是' + themeInfo(getTheme()).name + '，点一下换到' + (themeInfo(getTheme()).mode === 'dark' ? '明色' : '暗色'), onPick: function () { toggleTheme(); } },
        { label: '字号 · ' + formatFs(currentFs()), sub: '点按切换正文字号（也可用底部 A− / A+）', onPick: function () { cycleFsPreset(); } },
        { label: '手势提示', onPick: function () { toast('点段落 → ✦ 续写；选中文字 → 底部改写；梦境里切 tab 看暂存稿'); } },
      );
      if (ctx.commands.plugins && !ctx.commands.plugins.isEnabled('plugin-export')) moreItems.shift();
      commands().chapters.showSheet({ title: '更多', items: moreItems });
    });
    if (mTitle) mTitle.addEventListener('click', function () {
      try { editorPane.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) {}
      docTitle.focus();
      try { docTitle.select(); } catch (e) {}
    });
    sideScrim.addEventListener('click', function () { commands().chapters.closeSide(); });
    scrim.addEventListener('click', function () { if (commands().drawer.isDrawerOpen()) commands().drawer.closeDrawer(); });
  }

  /* ================= 视口 / 软键盘事件 ================= */
  function installViewportEvents() {
    if (vv) {
      vv.addEventListener('resize', syncViewport);
      vv.addEventListener('scroll', function () { if (isMobile()) commands().ghost.scheduleFloatingUpdate(); });
    }
    window.addEventListener('orientationchange', function () { setTimeout(syncViewport, 120); });
    window.addEventListener('focusin', function (e: any) {
      if (!isMobile()) return;
      if (e.target === prose) {
        var p = commands().ghost.caretPara();
        if (p) {
          requestAnimationFrame(function () { try { p.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (err) {} });
          setTimeout(function () {
            var p2 = commands().ghost.caretPara() || p;
            if (p2 && p2.isConnected) { try { p2.scrollIntoView({ block: 'center' }); } catch (err) {} }
            syncViewport();
          }, 320);
        }
      }
      setTimeout(syncViewport, 300);
    });
    window.addEventListener('focusout', function () { if (isMobile()) setTimeout(syncViewport, 120); });
  }

  /* ================= 启动事件 ================= */
  function installStartupListeners() {
    document.addEventListener('mousedown', function (e: any) {
      if (!commands().editor.selDlg.isOpen()) return;
      if (e.target.closest('#selToolbar')) return;
      if (e.target.closest('#prose')) return;
      commands().editor.hideToolbar();
    });
    editorPane.addEventListener('scroll', function () {
      if (commands().editor.selDlg.isOpen()) commands().editor.updateToolbar();
      commands().ghost.scheduleFloatingUpdate();
    });
    window.addEventListener('resize', function () {
      commands().editor.hideToolbar();
      if (isMobile()) commands().editor.clearSelTimer();
      syncViewport();
      commands().ghost.scheduleFloatingUpdate();
      applyFs();
    });
  }

  /** 合并安装：全局键盘 → 标题回车 → 手机壳层 → 视口事件 → 启动事件（原 app.js 顺序）。 */
  function install() {
    installSessionKeydown(ctx, { host: host, dreamLayer: dreamLayer, getDrawer: getDrawer, prose: prose, toast: toast });
    docTitle.addEventListener('keydown', function (e: any) {
      if (e.key === 'Enter') { e.preventDefault(); prose.focus(); }
    });
    installShellBindings();
    installViewportEvents();
    installStartupListeners();
  }

  /* ================= 启动尾部 ================= */
  function boot() {
    initModelSettings({ onChange: function () { commands().editor.updateModelIndicator(); } });
    // 版本号来自运行中的应用（浏览器回落构建期版本）；不阻塞首屏，失败也只是状态条显示 v0.0.0。
    void commands().system.updater.init();
    applyFs();
    commands().editor.updateModelIndicator();
    syncViewport();
    commands().chapters.renderDocList();
    commands().editor.renderEditor();
    commands().system.syncTrashStore();
    commands().system.syncLogStore();
    commands().shelf.bootShelf();
    persistNow();
    setInterval(persistNow, 800);
    window.addEventListener('beforeunload', persistNow);
  }

  return { loadWorkspace, persistNow, installTitleInputs, installSettings, install, boot };
}

/** 全局键盘：Esc 唯一权威 = layerStack.closeTop()（按 prio 关最高层，不是 LIFO）。 */
export function installSessionKeydown(ctx: any, deps: any) {
  const { host, dreamLayer, getDrawer, prose, toast } = deps;
  function openDrawer(action: string) { return ctx.commands.drawer.openDrawer(action); }
  document.addEventListener('keydown', function (e) {
    var mod = e.metaKey || e.ctrlKey;
    var drawerShown = ctx.commands.drawer.isDrawerOpen();
    var savedSel = host.getSavedSel();
    var selDlg = ctx.commands.editor.selDlg;
    var ghost = ctx.commands.ghost.getGhost();
    var exportDlg = ctx.commands.system.exportDlg;
    var settingsDlg = ctx.commands.system.settingsDlg;

    if (e.key === 'Escape') {
      // Esc 唯一权威：layerStack.closeTop()（按 prio 关最高层，不是 LIFO —— 见 services/layer-stack.ts 表）
      // 原来这 11 条 if 链已删；各层在打开时各自 pushHistory / pushGuard 登记回来。
      layerStack.closeTop();
      return;
    }

    // 文风卡面板（data-mode='style'）里方向键/Enter/Tab 交还浏览器原生行为
    if (drawerShown && getDrawer().mode !== 'style') {
      if (e.key === 'ArrowDown') { e.preventDefault(); ctx.commands.drawer.moveCand(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); ctx.commands.drawer.moveCand(-1); return; }
      if (e.key === 'Enter') { e.preventDefault(); ctx.commands.drawer.applyCandidate(); return; }
      if (e.key === 'Tab') { e.preventDefault(); ctx.commands.drawer.moveCand(e.shiftKey ? -1 : 1); return; }
    }

    if (mod && e.key === '\\') {
      e.preventDefault();
      if (drawerShown) { ctx.commands.drawer.closeDrawer(); return; }
      if (savedSel && selDlg.isOpen()) { openDrawer('改写'); return; }
      toast('先选中一句，再按 ⌘\\ 或点工具条');
      return;
    }
    if (mod && e.shiftKey && (e.key === 'd' || e.key === 'D')) { e.preventDefault(); if (!ctx.commands.plugins || !ctx.commands.plugins.isEnabled('plugin-dream')) return; if (ctx.commands.dream.isOpen()) ctx.commands.dream.closeDream(); else ctx.commands.dream.openDream(); return; }
    if (mod && (e.key === 'e' || e.key === 'E')) { e.preventDefault(); ctx.commands.system.toggleExport(); return; }
    if (mod && (e.key === 'p' || e.key === 'P')) { e.preventDefault(); if (!ctx.commands.reference) return; ctx.commands.reference.toggle(); return; }
    if (mod && e.key === 'Enter') {
      if (ctx.commands.dream.isOpen()) { e.preventDefault(); ctx.commands.dream.mergeDream(); return; }
      if (exportDlg.isOpen() || settingsDlg.isOpen()) return;
      if (!e.shiftKey) {
        if (ghost && ghost.state === 'ready') { e.preventDefault(); ctx.commands.ghost.acceptGhost(); return; }
        if (ghost) { e.preventDefault(); return; }
        if (document.activeElement === prose) {
          var cpara = ctx.commands.ghost.caretPara();
          if (cpara) {
            e.preventDefault();
            var cat = ctx.commands.ghost.caretOffsetIn(cpara);
            ctx.commands.ghost.startGhostFlow(cpara, cat == null ? ctx.commands.editor.paraText(cpara).length : cat);
            return;
          }
        }
      }
      return;
    }
    if (mod && e.shiftKey && (e.key === 'z' || e.key === 'Z') && document.body.classList.contains('map-open')) { e.preventDefault(); ctx.commands.map.redo(); return; }
    if (mod && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
      var ae = document.activeElement;
      var inField = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA');
      if (inField) return;
      if (!dreamLayer.hidden) return;
      e.preventDefault();
      // T4：地图编辑层的 undo 栈与正文 ⌘Z 隔离（§12.5.6 #7）
      if (document.body.classList.contains('map-open')) { if (e.shiftKey) ctx.commands.map.redo(); else ctx.commands.map.undo(); return; }
      ctx.commands.editor.undo();
      return;
    }
  });
}
