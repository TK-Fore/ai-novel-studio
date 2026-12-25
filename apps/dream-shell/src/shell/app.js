/* AI 小说工坊 · 双模式创作工作台（v0.1）
 * 行为来源：设计原型《双模式工作台_全交互》；单文件自包含，不依赖框架与网络。
 * 段落编辑（一段一行 / Enter 才开新段）· 段尾主动续写 ghost · 选中工具条
 * · 梦境（抉择）暂存稿与确定合并 · 导出 TXT/Markdown 排版 · 移动端抽屉/底栏/软键盘。
 * 模型：设置里的「当前模型 / 模型提供商」（model-settings）可接入真实接口；
 * 未配置或调用失败时自动退回本文件内的离线模板脚本。
 */
import { initModelSettings, getActiveAdapter, getModelSummary } from './model-settings.ts';
import {
  initErrorLog,
  recordError,
  getErrorLog,
  getErrorLogText,
  clearErrorLog,
} from './error-log.ts';
import { saveWorkspaceToDesktop } from '../data/desktop-bootstrap.ts';
import { createWorkspaceStore } from '../data/electron-store.ts';
import { createIdSeq, healDocumentIds } from './id-seq.ts';
import { createUpdater, describeState } from './app-updater.ts';
import {
  applyContinuation,
  buildContinuationRequest,
  cleanContinuation,
  resolveAnchor,
  stripRepeatedPrefix,
  ghostBadgeText,
  ghostMultiCandidates,
  prepareContinuation,
  requestContinuation,
  recordChoice,
} from './continuation.ts';
import {
  openStylePanelState,
  stylePanelLoading,
  stylePanelWithCard,
  stylePanelFailed,
  STYLE_COPY,
  splitPlan,
} from '../ui/features/continuation/state.ts';
import { createLocalStyleCardRepo } from '../data/style-card-store.ts';
import {
  moveDocToTrash,
  restoreTrashEntry,
  sanitizeTrashEntries,
  purgeTrashEntry,
  clearTrash,
} from './trash.ts';
import { layerStack } from '../ui/services/layer-stack.ts';
import { blockedFor, blockersFromDom } from '../ui/services/overlays.ts';
import { isInPane, createRafScheduler } from '../ui/services/anchor.ts';
import { createUndoStack, undoOnce } from '../ui/services/undo.ts';
import { createViewport } from '../ui/services/viewport.ts';
import { STORAGE_KEYS } from '../ui/services/persist.ts';
import { toast } from '../ui/features/feedback/toast-bridge.ts';
import { mountFeedback } from '../ui/features/feedback/FeedbackIsland.tsx';
import { getTheme, initTheme, themeInfo, toggleTheme } from '../ui/features/settings/theme-store.ts';
import { applyFs, currentFs, formatFs, initFs, setFsProse, cycleFsPreset } from '../ui/features/settings/font-size.ts';
import { bindExportOpts } from '../ui/features/settings/opts-bridge.ts';
import { mountSettings } from '../ui/features/settings/SettingsIsland.tsx';
import { mountSettingsDialog } from '../ui/features/settings/SettingsModal.tsx';
import { createReactDialogHost } from '../ui/kit/react/DialogHost.tsx';
import { createReactMenuHost } from '../ui/kit/react/MenuHost.tsx';
import { mountXMore } from '../ui/features/xmore/XMoreIsland.tsx';
import { getFormat, setExportSource, subscribeFormat } from '../ui/features/export/export-store.ts';
import { mountExport } from '../ui/features/export/ExportIsland.tsx';
import { setTrash } from '../ui/features/trash/trash-store.ts';
import { mountTrash } from '../ui/features/trash/TrashIsland.tsx';
import { setLog } from '../ui/features/log/log-store.ts';
import { copyLogText } from '../ui/features/log/log-actions.ts';
import { mountLog } from '../ui/features/log/LogIsland.tsx';
import { mountAlerts } from '../ui/features/alerts/AlertsIsland.tsx';
import { setConfirmAlert, setInputAlert, setShelfTrashAlert, setUpdateAlert } from '../ui/features/alerts/alert-store.ts';
import { mountShelf } from '../ui/features/shelf/ShelfIsland.tsx';
import { setShelf } from '../ui/features/shelf/shelf-store.ts';
import { mountSheet } from '../ui/features/sheet/SheetIsland.tsx';
import { setSheet, getSheet } from '../ui/features/sheet/sheet-store.ts';
import { mountMobileDock } from '../ui/features/mobile/MobileDock.tsx';
import { getDock, setDock } from '../ui/features/mobile/dock-store.ts';
import { mountDream } from '../ui/features/dream/DreamIsland.tsx';
import { setDream } from '../ui/features/dream/dream-store.ts';
import { mountChrome } from '../ui/features/chrome/ChromeIsland.tsx';
import { setChrome } from '../ui/features/chrome/chrome-store.ts';
import { mountEditor } from '../ui/features/editor/EditorIsland.tsx';
import { setEditor, getEditor } from '../ui/features/editor/editor-store.ts';
import { mountDrawer } from '../ui/features/drawer/DrawerIsland.tsx';
import { setDrawer, getDrawer } from '../ui/features/drawer/drawer-store.ts';
import { P1, P2, P3, Q1, Q2, candidatesFor, ghostCandidates, DREAM_STEPS_D1, genericSteps } from './seed-data.ts';
import { scriptStepAt, dreamRequest, dreamStreamPreview, parseDreamStep } from './dream-logic.ts';
import { createDocCore } from './core/doc-core.ts';
import { createEditorCommands } from './commands/editor.ts';
import { createDrawerCommands } from './commands/continuation-drawer.ts';
import { createGhostCommands } from './commands/ghost.ts';
import { createDreamCommands } from './commands/dream.ts';
import { createChaptersCommands } from './commands/chapters.ts';
import { createShelfCommands } from './commands/shelf.ts';
import { createSystemCommands } from './commands/system.ts';
import { createCtx } from './core/ctx.ts';

(function () {
  'use strict';

  // 错误日志先就位：后面所有 catch 与设置弹窗里的「错误日志」都依赖它
  initErrorLog();

  /* ================= 工具 ================= */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  // id 序号全局分配器：重载存档时会把已有序号吸收进来（见下方 healDocumentIds），
  // 避免新 id 与既有 d1 / p1… 相撞。
  var idSeq = createIdSeq();
  function uid(p) { return idSeq.next(p); }
  function textLen(s) { return Array.from(String(s).replace(/\s/g, '')).length; }

  // 全局反馈层（F1）：toast 走 React 岛（kit/react；常量仍源 kit/toast.ts），toast 是桥的同名薄壳
  mountFeedback(document.getElementById('reactToast'));

  /* ================= 数据 =================
   * 种子数据 / 离线脚本已抽到 shell/seed-data.ts（阶段 3）；纯逻辑在 shell/dream-logic.ts。 */

  /* ================= 全局状态 ================= */
  var state = {
    docs: [
      { id: 'd1', title: '第 1 章 雨夜', paras: [
        { id: 'p1', text: P1, ai: false },
        { id: 'p2', text: P2, ai: false },
        { id: 'p3', text: P3, ai: false }
      ]},
      { id: 'd2', title: '第 2 章 钥匙', paras: [
        { id: 'p4', text: Q1, ai: false },
        { id: 'p5', text: Q2, ai: false }
      ]}
    ],
    activeId: 'd1',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    // 章节回收站：删除只是移入这里，可恢复；彻底删除 / 清空才真正丢弃
    trash: []
  };
  // 撤销栈：实现（上限 30 / 上限裁剪 / 空栈安全）在 ui/services/undo.ts，这里只留对象引用
  var undoStack = createUndoStack();
  // Phase 0 地基：docs / activeId 的唯一写入口（无头核心，零 DOM；state 仍是同一份真源，多书镜像引用不破）
  var docCore = createDocCore({ state: state, undoStack: undoStack });
  var ctx = createCtx({ doc: docCore, env: { isMobile: isMobile, now: Date.now } });

  // 多书 / 书架状态 Phase 4 已拆到 commands/shelf.ts（books / currentBookId / viewLayer / shelfView / shelfSort / shelfBootstrapped…）。

  /* ---- 文风卡仓（E3）----
   * 本地实现（localStorage + 内存兜底）；键名与读写都在 data/style-card-store.ts，
   * app.js 不写裸串。样本=当前书里「你自己写的段」（带 AI 标的段由 buildStyleCard 自己排除）。 */
  var styleRepo = createLocalStyleCardRepo({
    getBookId: function () { return (ctx.commands.shelf ? ctx.commands.shelf.getCurrentBookId() : '') || 'local'; },
    getSamples: function () {
      var out = [];
      (state.docs || []).forEach(function (d) {
        (d.paras || []).forEach(function (pp, i) {
          if (!pp.ai && pp.text && pp.text.trim()) out.push({ chapter: d.title || '未命名', para: String(i + 1), text: pp.text, ai: false });
        });
      });
      return out;
    },
  });

  /* ================= 本地持久化（v0.1） =================
   * 作品、当前章节、导出排版与主题保存在 localStorage；
   * 首屏主题由 index.html 内联脚本预置，避免先白后黑。
   * 不联网、不上传；清除浏览器站点数据即清空。 */
  // 键名唯一注册处：ui/services/persist.ts 的 STORAGE_KEYS（值就是现网这 7 个键，一个都没改）
  // 主题键（STORAGE_KEYS.theme）与字号键（editorFontSize）的读写都在 settings feature 里（F2）。
  var LS_WS = STORAGE_KEYS.workspace;

  /* 主题目录 / themeInfo / 明暗记忆：F2 已搬进 ui/features/settings/theme-store.ts
   * （app.js 只 import；state.theme 镜像一并撤掉，当前主题由 store 持有）。 */

  // 桌面（Tauri）下 main.js 在启动本脚本前已取回 SQLite 工作区快照并挂到 window：
  // 有就优先用它（SQLite 为权威来源，不再用 localStorage 覆盖）；浏览器下仍走原有读取。
  var desktopBootReady = typeof window !== 'undefined' && window.__WORKSPACE_BOOTSTRAP_READY__ === true;
  var desktopBootWs = desktopBootReady && window.__WORKSPACE_BOOTSTRAP__ ? window.__WORKSPACE_BOOTSTRAP__ : null;
  try {
    // 主题初值由 theme-store 的 initTheme() 从同一个键读回（F2）。
    var savedWs = desktopBootReady ? desktopBootWs : JSON.parse(localStorage.getItem(LS_WS) || 'null');
    if (savedWs && Object.prototype.toString.call(savedWs.docs) === '[object Array]' && savedWs.docs.length) {
      var okDocs = savedWs.docs.filter(function (d) {
        return d && typeof d.id === 'string' && typeof d.title === 'string' &&
          Object.prototype.toString.call(d.paras) === '[object Array]';
      });
      if (okDocs.length) {
        var loadedDocs = okDocs.map(function (d) {
          return { id: d.id, title: d.title, paras: d.paras.filter(function (p) {
            return p && typeof p.text === 'string';
          }).map(function (p) { return { id: String(p.id || uid('p')), text: p.text, ai: !!p.ai }; }) };
        });
        var hasActive = loadedDocs.some(function (d) { return d.id === savedWs.activeId; });
        ctx.doc.replaceDocs(loadedDocs, hasActive ? savedWs.activeId : loadedDocs[0].id);
        if (savedWs.exportOpts) {
          ['indent', 'blank', 'skipEmpty'].forEach(function (k) {
            if (typeof savedWs.exportOpts[k] === 'boolean') state.exportOpts[k] = savedWs.exportOpts[k];
          });
        }
        // 回收站：旧存档没有 trash 字段 → []；逐条容错
        state.trash = sanitizeTrashEntries(savedWs.trash);
      }
    }
  } catch (e) {}
  // 加载存档或首次启动的默认文档都先吸收既有 id 序号并去重（对已 heal 的存档幂等）：
  // 新 id 不再撞 d1 / p1…；docs 在前、回收站在后，重复时保留 docs 的 id、重分配 trash 的 id；
  // 重复 doc 的后出现者换新 id，activeId 仍指向第一个。
  healDocumentIds(state.docs.concat(state.trash), idSeq);
  // 兜底：若存档章节 id 曾被 heal 重分配（如空串 id），先前算出的 activeId 可能悬空 → 回到第一章。
  if (state.docs.length && !state.docs.some(function (d) { return d.id === state.activeId; })) {
    ctx.doc.setActiveDoc(state.docs[0].id);
  }
  var lastSavedSnap = '';
  function persistNow() {
    try {
      if (typeof syncActiveFromDom === 'function' && activeDoc()) syncActiveFromDom();
      var snap = JSON.stringify({ docs: state.docs, activeId: state.activeId, exportOpts: state.exportOpts, trash: state.trash });
      if (snap !== lastSavedSnap) {
        lastSavedSnap = snap;
        localStorage.setItem(LS_WS, snap);
      }
      // 主题键由 theme-store 在 setTheme 时立即落盘（F2），这里不用再写。
      // 桌面（Tauri）下额外异步写 SQLite（fire-and-forget，内部按 JSON 去重 + 失败在下次 tick 重试）；
      // 浏览器下为 no-op，行为完全不变。
      saveWorkspaceToDesktop({ docs: state.docs, activeId: state.activeId, exportOpts: state.exportOpts, trash: state.trash });
      // 多书：把当前编辑器内容回写进内存里的当前书，并异步落盘到 store。
      if (ctx.commands.shelf && ctx.commands.shelf.isBootstrapped()) {
        var cb = ctx.commands.shelf.curBook();
        if (cb) {
          cb.docs = state.docs;
          cb.trash = state.trash;
          cb.activeDocId = state.activeId;
          cb.updatedAt = Date.now();
          ctx.commands.shelf.queueShelfSave();
        }
      }
    } catch (e) {
      // 落盘失败（配额满 / 隐私模式）不打断写稿，但要有据可查；60s 内同文案去重，不会刷屏
      recordError('persist.local', e, 'localStorage');
    }
  }

  function activeDoc() { return state.docs.filter(function (d) { return d.id === state.activeId; })[0] || null; }
  function docById(id) { return state.docs.filter(function (d) { return d.id === id; })[0] || null; }

  /* ================= DOM 引用 ================= */
  var prose = $('#prose'), docTitle = $('#docTitle'), statsEl = $('#stats');
  // F10：sbDoc / sbAi / sbModel 三个状态条节点归 EditorIsland（portal 回 .rd-slot），这里不再捕获。
  // F9：sbExport / sb-saved / sb-proto 三个状态条节点归 ShelfIsland（portal 回 .rd-slot），这里不再捕获。
  // sbTheme / fsDec / fsVal / fsInc 四个节点 F2 归 React 岛（features/settings）—— app.js 不再取它们。
  // F11：#drawer / #candList / #drawerTitle / #drawerContext / #stylePanel 归 DrawerIsland（快照驱动），这里不再捕获。
  var editorPane = $('#editorPane');
  // F10：#selToolbar / #ghostPill / #ghostBar 三个静态节点换 EditorIsland（挂 #reactEditor）—— 不再在这里捕获。
  var docListEl = $('#docList');
  var workbench = $('#workbench'), sidebar = $('.sidebar'), sideScrim = $('#sideScrim');
  var scrim = $('#scrim'), mTitle = $('#mTitle');
  // F7：#mDock 静态节点换 React 岛（features/mobile/MobileDock，挂 #reactDock）；#actionSheet 同理（features/sheet/SheetIsland，挂 #reactSheet）。
  var paraFab = $('#paraFab'), dockHost = $('#reactDock');
  // F8：#dreamTabs / #dreamGrid 已换梦境岛（features/dream/DreamIsland，挂 #reactDream）—— 这些节点由岛渲染，不再在这里捕获。
  // F8：梦境块 Phase 2 已拆到 commands/dream.ts（#dreamBack/#dreamMBar/#dreamMBMeta/#dreamMMerge/#dreamMDiscard 归那里捕获）；这里只留 #dreamLayer 供滚动锁与 ⌘Z 守卫用。
  var dreamLayer = $('#dreamLayer');

  var mqXS = window.matchMedia('(max-width: 767px)');
  function isMobile() { return mqXS.matches; }
  function bindTap(el, fn) {
    if (!el) return;
    var lastTouch = 0;
    el.addEventListener('mousedown', function (e) { e.preventDefault(); });
    el.addEventListener('touchstart', function (e) { e.preventDefault(); }, { passive: false });
    el.addEventListener('touchend', function (e) { e.preventDefault(); lastTouch = Date.now(); fn(e); }, { passive: false });
    el.addEventListener('click', function (e) { if (Date.now() - lastTouch < 700) return; fn(e); });
  }

  /* ---- 视口 / 软键盘：--vvh / --kb / --vvt 唯一真源（实现见 ui/services/viewport.ts） ---- */
  var vv = window.visualViewport;
  var viewportSvc = createViewport({
    // manual：下方仍保留现网那两条 vv 监听（resize → syncViewport，scroll → scheduleFloatingUpdate），
    // 免得同一事件挂两份监听（会双跑一次 sync）
    manual: true,
    onSync: function () { if (isMobile()) updateGhostPill(); }
  });
  var vp = viewportSvc.state;
  function syncViewport() { return viewportSvc.sync(); }

  /* ---- 浮层栈：实现见 ui/services/layer-stack.ts（history 记录 / Esc 排序 / popstate） ----
   * pushLayer = 有历史记录的层（pushHistory）；Esc 由 layerStack.closeTop() 按 prio 关。 */
  function pushLayer(name, closeFn) { layerStack.pushHistory(name, closeFn); }
  function closeLayer(name) { return layerStack.close(name); }
  window.addEventListener('popstate', function () { layerStack.handlePopState(); });

  /* ================= 命令模块装配（Phase 1：editor / drawer / ghost 已拆到 shell/commands/） =================
   * 原 app.js 290–1650 三大块（编辑器 / 抽屉+文风卡 / ghost）原样搬进 commands/<域>.ts；
   * 跨模块调用只经 ctx.commands.<域>.<fn>()。savedSel / lastAccept 是跨域可变状态，经 host 读写口；
   * 晚声明句柄（dreamLayer / exportDlg / settingsDlg / trashDlg / logDlg / sheetDlg）经 late getter 在调用时取值。
   * 下面一组本地委托供 app.js 旧调用点与静态断言的字面保持原样（实现仍在命令模块内）。 */
  var savedSel = null, lastAccept = null;
  var host = {
    getSavedSel: function () { return savedSel; },
    setSavedSel: function (v) { savedSel = v; },
    getLastAccept: function () { return lastAccept; },
    setLastAccept: function (v) { lastAccept = v; },
  };
  var late = {
    get dreamLayer() { return dreamLayer; },
    get exportDlg() { return ctx.commands.system ? ctx.commands.system.exportDlg : undefined; },
    get settingsDlg() { return ctx.commands.system ? ctx.commands.system.settingsDlg : undefined; },
    get trashDlg() { return ctx.commands.system ? ctx.commands.system.trashDlg : undefined; },
    get logDlg() { return ctx.commands.system ? ctx.commands.system.logDlg : undefined; },
    get sheetDlg() { return ctx.commands.chapters ? ctx.commands.chapters.sheetDlg : undefined; },
  };
  var commandsDeps = {
    activeDoc: activeDoc,
    docById: docById,
    isMobile: isMobile,
    now: Date.now,
    textLen: textLen,
    uid: uid,
    currentBookId: function () { return ctx.commands.shelf ? ctx.commands.shelf.getCurrentBookId() : ''; },
    docTitle: docTitle,
    prose: prose,
    exportOpts: function () { return state.exportOpts; },
    statsEl: statsEl,
    docListEl: docListEl,
    mTitle: mTitle,
    editorPane: editorPane,
    paraFab: paraFab,
    dockHost: dockHost,
    sidebar: sidebar,
    workbench: workbench,
    vp: vp,
    undoStack: undoStack,
    styleRepo: styleRepo,
    styleCardStore: function () { return null; },
    bindTap: bindTap,
    state: state,
    sideScrim: sideScrim,
    syncTrashStore: function () { return ctx.commands.system.syncTrashStore(); },
    restoreTrash: function (id) { return ctx.commands.system.restoreTrash(id); },
    syncBodyScrollLock: function () { return ctx.commands.system.syncBodyScrollLock(); },
    pushLayer: pushLayer,
    closeLayer: closeLayer,
    idSeq: idSeq,
    workbench: workbench,
    dreamLayer: dreamLayer,
    showSheet: function (opts) { return ctx.commands.chapters.showSheet(opts); },
    host: host,
    late: late,
  };
  var editorCommands = createEditorCommands(ctx, commandsDeps);
  var drawerCommands = createDrawerCommands(ctx, commandsDeps);
  var ghostCommands = createGhostCommands(ctx, commandsDeps);
  var dreamCommands = createDreamCommands(ctx, commandsDeps);
  ctx.commands.editor = editorCommands;
  ctx.commands.drawer = drawerCommands;
  ctx.commands.ghost = ghostCommands;
  ctx.commands.dream = dreamCommands;
  ctx.commands.chapters = createChaptersCommands(ctx, commandsDeps);
  ctx.commands.shelf = createShelfCommands(ctx, commandsDeps);
  ctx.commands.system = createSystemCommands(ctx, commandsDeps);

  var updateGhostPill = function () { return ctx.commands.ghost.updateGhostPill(); };
  var removeGhost = function () { return ctx.commands.ghost.removeGhost(); };
  var scheduleFloatingUpdate = function () { return ctx.commands.ghost.scheduleFloatingUpdate(); };
  var closeXMore = function (refocus) { return ctx.commands.ghost.closeXMore(refocus); };
  var caretPara = function () { return ctx.commands.ghost.caretPara(); };
  var caretOffsetIn = function (el) { return ctx.commands.ghost.caretOffsetIn(el); };
  var startGhostFlow = function (el, at) { return ctx.commands.ghost.startGhostFlow(el, at); };
  var acceptGhost = function () { return ctx.commands.ghost.acceptGhost(); };
  var onGhostMain = function () { return ctx.commands.ghost.onGhostMain(); };
  var onGhostMoreDown = function () { return ctx.commands.ghost.onGhostMoreDown(); };
  var onGhostMoreClick = function () { return ctx.commands.ghost.onGhostMoreClick(); };
  var onGhostBar = function (act) { return ctx.commands.ghost.onGhostBar(act); };
  var syncActiveFromDom = function () { return ctx.commands.editor.syncActiveFromDom(); };
  var renderEditor = function () { return ctx.commands.editor.renderEditor(); };
  var autoGrowTitle = function () { return ctx.commands.editor.autoGrowTitle(); };
  var updateStatusBar = function () { return ctx.commands.editor.updateStatusBar(); };
  var updateModelIndicator = function () { return ctx.commands.editor.updateModelIndicator(); };
  var hideToolbar = function () { return ctx.commands.editor.hideToolbar(); };
  var updateToolbar = function () { return ctx.commands.editor.updateToolbar(); };
  var clearSelection = function () { return ctx.commands.editor.clearSelection(); };
  var doSelAct = function (act) { return ctx.commands.editor.doSelAct(act); };
  var paraText = function (el) { return ctx.commands.editor.paraText(el); };
  var placeCaretEnd = function (el) { return ctx.commands.editor.placeCaretEnd(el); };
  var undo = function () { return ctx.commands.editor.undo(); };
  var shortErr = function (err) { return ctx.commands.drawer.shortErr(err); };
  var openDrawer = function (action) { return ctx.commands.drawer.openDrawer(action); };
  var closeDrawer = function (fromPop) { return ctx.commands.drawer.closeDrawer(fromPop); };
  var applyCandidate = function () { return ctx.commands.drawer.applyCandidate(); };
  var pickCand = function (i) { return ctx.commands.drawer.pickCand(i); };
  var moveCand = function (d) { return ctx.commands.drawer.moveCand(d); };
  var openStylePanel = function (el, at, opts) { return ctx.commands.drawer.openStylePanel(el, at, opts); };
  var closeStylePanel = function (fromPop) { return ctx.commands.drawer.closeStylePanel(fromPop); };
  var pushStyle = function () { return ctx.commands.drawer.pushStyle(); };
  var loadStyleCard = function () { return ctx.commands.drawer.loadStyleCard(); };
  var startContFlow = function (el, n) { return ctx.commands.drawer.startContFlow(el, n); };

  // Phase 2：梦境状态机在 commands/dream.ts；这组委托供 app.js 旧调用点与 mountDream actions 使用。
  var openDream = function () { return ctx.commands.dream.openDream(); };
  var closeDream = function (fromPop) { return ctx.commands.dream.closeDream(fromPop); };
  var mergeDream = function () { return ctx.commands.dream.mergeDream(); };
  var discardDream = function () { return ctx.commands.dream.discardDream(); };
  var renderStaged = function () { return ctx.commands.dream.renderStaged(); };

  // Phase 3：章节 + 手机壳层在 commands/chapters.ts；这组委托供 app.js 旧调用点使用。
  var openSide = function () { return ctx.commands.chapters.openSide(); };
  var closeSide = function (fromPop) { return ctx.commands.chapters.closeSide(fromPop); };
  var showSheet = function (opts) { return ctx.commands.chapters.showSheet(opts); };
  var hideSheet = function (fromPop) { return ctx.commands.chapters.hideSheet(fromPop); };
  var pickSheetItem = function (index) { return ctx.commands.chapters.pickSheetItem(index); };
  var openDocActions = function (id) { return ctx.commands.chapters.openDocActions(id); };
  var renderDocList = function () { return ctx.commands.chapters.renderDocList(); };
  var switchDoc = function (id) { return ctx.commands.chapters.switchDoc(id); };
  var deleteDoc = function (id) { return ctx.commands.chapters.deleteDoc(id); };

  // Phase 4：书架 + 系统接线在 commands/shelf.ts、commands/system.ts；这组委托供 app.js 旧调用点与各岛 actions 使用。
  var openExport = function () { return ctx.commands.system.openExport(); };
  var closeExport = function (fromPop) { return ctx.commands.system.closeExport(fromPop); };
  var openTrash = function () { return ctx.commands.system.openTrash(); };
  var closeTrash = function (fromPop) { return ctx.commands.system.closeTrash(fromPop); };
  var syncTrashStore = function () { return ctx.commands.system.syncTrashStore(); };
  var syncLogStore = function () { return ctx.commands.system.syncLogStore(); };
  var openLog = function () { return ctx.commands.system.openLog(); };
  var closeLog = function (fromPop) { return ctx.commands.system.closeLog(fromPop); };
  var clearLogByUser = function () { return ctx.commands.system.clearLogByUser(); };
  var copyLogToClipboard = function () { return ctx.commands.system.copyLogToClipboard(); };
  var confirmPurgeTrash = function (entry) { return ctx.commands.system.confirmPurgeTrash(entry); };
  var purgeTrash = function (id) { return ctx.commands.system.purgeTrash(id); };
  var emptyTrash = function () { return ctx.commands.system.emptyTrash(); };
  var askEmptyTrash = function () { return ctx.commands.system.askEmptyTrash(); };
  var restoreTrash = function (id) { return ctx.commands.system.restoreTrash(id); };
  var commitInputAlert = function (value) { return ctx.commands.system.commitInputAlert(value); };
  var commitConfirmAlert = function () { return ctx.commands.system.commitConfirmAlert(); };
  var openShelfTrashDlg = function () { return ctx.commands.system.openShelfTrashDlg(); };
  var openSettings = function () { return ctx.commands.system.openSettings(); };
  var applyUpdate = function () { return ctx.commands.system.applyUpdate(); };
  var restoreBook = function (id) { return ctx.commands.shelf.restoreBook(id); };
  var purgeShelfTrash = function (id) { return ctx.commands.shelf.purgeShelfTrash(id); };
  var emptyShelfTrash = function () { return ctx.commands.shelf.emptyShelfTrash(); };
  var askNewBook = function () { return ctx.commands.shelf.askNewBook(); };
  var openBook = function (id) { return ctx.commands.shelf.openBook(id); };
  var openCardMenu = function (id) { return ctx.commands.shelf.openCardMenu(id); };
  var closeCardMenu = function () { return ctx.commands.shelf.closeCardMenu(); };
  var doBookOp = function (op, id) { return ctx.commands.shelf.doBookOp(op, id); };

  /* 章节文件树 + 手机壳层（openSide/closeSide/showSheet/hideSheet/pickSheetItem/openDocActions/renderDocList/switchDoc/deleteDoc）Phase 3 已拆到 commands/chapters.ts。 */

  $('#btnNewDoc').addEventListener('click', function () {
    syncActiveFromDom();
    var n = state.docs.length + 1;
    var d = { id: uid('d'), title: '第 ' + n + ' 章 无题', paras: [{ id: uid('p'), text: '', ai: false }] };
    ctx.doc.addDoc(d, true);
    undoStack.clear();
    renderDocList();
    renderEditor();
    closeSide();
    docTitle.focus();
    try { docTitle.select(); } catch (e) {}
  });
  docTitle.addEventListener('input', function () {
    var doc = activeDoc(); if (!doc) return;
    ctx.doc.setTitle(doc.id, docTitle.value);
    autoGrowTitle();
    var label = docListEl.querySelector('[data-doc-id="' + doc.id + '"] .doc-label');
    if (label) label.textContent = doc.title || '无题';
    updateStatusBar();
  });

  /* ================= F8：梦境壳层岛 + 壳层控件岛（挂载必须先于下方 DOM 捕获） =================
   * 梦境壳层（#13 #dreamTabs → kit/Tabs、#stagedDiffSeg → kit/ToggleGroup；#10 originToggle/originReopen → kit/TipButton）
   * 由 features/dream/DreamIsland 渲进 #reactDream；#10 sideToggle + #13 #shelfViewSeg 由 features/chrome/ChromeIsland 渲进
   * #reactChrome（portal 回 #slotSideToggle / #slotShelfViewSeg）。mountDream/mountChrome 用 flushSync → 返回时
   * #dreamBody / #stagedBody / #originBody 等节点已在 DOM，下方捕获拿得到。
   * 真源仍在 app.js（dream 对象 / originCollapsed / sideCollapsed / shelfView）；点击经 actions 回注，改完推快照。 */
  mountDream(document.getElementById('reactDream'), {
    actions: {
      setTab: function (tab) {
        dreamCommands.setTab(tab);
      },
      setView: function (view) {
        dreamCommands.setView(view);
      },
      setOriginCollapsed: function (collapsed) {
        ctx.commands.system.setOriginCollapsed(collapsed);
      },
      merge: function () { mergeDream(); },
      discard: function () { discardDream(); },
    },
  });
  mountChrome(document.getElementById('reactChrome'), {
    actions: {
      toggleSide: function () {
        ctx.commands.system.toggleSide();
      },
      setShelfView: function (view) {
        ctx.commands.shelf.setShelfView(view);
      },
    },
  });

  /* 梦境（= 抉择模式）状态机 Phase 2 已拆到 commands/dream.ts（生成/装卸/渲染/合并/暂存稿）。 */

  /* 导出 / 回收站 / 错误日志 / 对话框（F3–F5）Phase 4 已拆到 commands/system.ts。 */

  mountExport(document.getElementById('reactExport'), { host: ctx.commands.system.exportHost });

  mountTrash(document.getElementById('reactTrash'), {
    host: ctx.commands.system.trashHost,
    actions: {
      restore: function (id) { restoreTrash(id); },
      purge: function (entry) { confirmPurgeTrash(entry); },
      empty: function () { askEmptyTrash(); },
    },
  });

  mountLog(document.getElementById('reactLog'), {
    host: ctx.commands.system.logHost,
    actions: { copy: copyLogToClipboard, clear: clearLogByUser },
  });

  mountXMore(document.getElementById('reactXMore'), {
    host: ctx.commands.ghost.xmoreHost,
    actions: {
      pick: function (act) {
        var anchorEl = ctx.commands.ghost.getPillAnchor() || caretPara();
        if (!anchorEl || !anchorEl.isConnected) { closeXMore(true); return; }
        var at = paraText(anchorEl).length;
        closeXMore(false);
        if (act === 'cont2' || act === 'cont3') {
          var n = act === 'cont3' ? 3 : 2;
          removeGhost();
          startContFlow(anchorEl, n);
          return;
        }
        if (act === 'style') { openStylePanel(anchorEl, at); }
      },
    },
  });

  mountAlerts(document.getElementById('reactAlerts'), {
    host: ctx.commands.system.alertsHost,
    actions: {
      inputOk: function (value) { commitInputAlert(value); },
      confirmOk: function () { commitConfirmAlert(); },
      updatePrimary: function () { applyUpdate(); },
      trashRestore: function (id) { restoreBook(id); },
      trashPurge: function (id) { purgeShelfTrash(id); },
      trashEmpty: function () { emptyShelfTrash(); },
    },
  });

  /* ================= F7：底部操作 sheet（#3 满迁 kit/Sheet） + 手机 dock（#7 自建 MobileDock） =================
   * sheet：开合真源 sheetHost/sheetDlg（layer:'sheet'，prio 100）；业务（showSheet 的 items / onPick）仍留 app.js，
   *   岛只负责渲染快照 + 点条目交回 index（actions.pick → hideSheet + 70ms 后 onPick）。
   * dock：MobileDock 无 actions（交互由上方 bindTap(dockHost) 委托），快照来自 dock-store（updateMobileBar 推）。
   *   挂载点缺失时 mountSheet/mountMobileDock 返回 null（no-op）。 */
  mountSheet(document.getElementById('reactSheet'), {
    host: ctx.commands.chapters.sheetHost,
    actions: { pick: function (index) { pickSheetItem(index); } },
  });
  mountMobileDock(document.getElementById('reactDock'));
  // F10：编辑器核心岛（#4 选区工具条 Popover / #5 ghost pill+bar / #10 状态条 tooltip）
  mountEditor(document.getElementById('reactEditor'), {
    host: ctx.commands.editor.selHost,
    actions: {
      act: function (act) { doSelAct(act); },
      dismiss: function () { clearSelection(); hideToolbar(); },
      openSettings: function () { openSettings(); },
      ghostMain: function () { onGhostMain(); },
      ghostMoreDown: function () { onGhostMoreDown(); },
      ghostMoreClick: function () { onGhostMoreClick(); },
      ghostBar: function (act) { onGhostBar(act); },
    },
  });
  // F11：候选抽屉 / 文风卡面板岛（#2 双态 —— ≥1240 纯 aside 栅格列 / <1240 HostedDialog(layer:'cand')；#18 Meter 在 StylePanel）
  mountDrawer(document.getElementById('reactDrawer'), {
    host: ctx.commands.drawer.candHost,
    actions: {
      close: function () { closeDrawer(); },
      apply: function () { applyCandidate(); },
      candPick: function (index) { pickCand(index); },
      styleClose: function () { closeStylePanel(); },
      styleWriteFirst: function () {
        var el = ctx.commands.drawer.getStylePanelAnchorEl();
        closeStylePanel();
        hideToolbar();
        try { prose.focus(); } catch (e) {}
        if (el && el.isConnected) placeCaretEnd(el);
      },
      styleRetry: function () {
        ctx.commands.drawer.styleRetry();
      },
      styleSwitchLayer: function (layer) {
        ctx.commands.drawer.styleSwitchLayer(layer);
      },
    },
  });

  /* ================= 设置 / 主题（F2 已搬进 ui/features/settings/） =================
   * theme-store.ts：THEME_LIST / themeInfo / setTheme / toggleTheme / 明暗各自最近一套；
   *   app.js 只留两件接线 —— 启动时 initTheme()（读回同名 localStorage 键 + 落 data-theme），
   *   打开设置时不再需要「刷新主题 DOM」（React 订阅 store，自己就跟上了）。
   * font-size.ts：FS 常量 / currentFs / applyFs / setFs / resetFs / cycleFsPreset；
   *   三个按钮、设置里的主题卡与 3 个开关、5 个 tooltip 触发器都由 SettingsIsland 渲染。
   * 节点挂载：index.html 的 #reactSettings（隐藏）+ 各 slot 占位（.rd-slot，display:contents）。 */
  setFsProse(prose); // 字号没手动设过时从 #prose 的 computed font-size 读当前值
  initTheme();       // 读回同名 localStorage 键 → 落 data-theme / colorScheme（再通知 React）
  initFs();          // 读回字号键 → 写 --editor-fs（没有显式值就什么都不写，跟随 computed）
  bindExportOpts(state.exportOpts, function () {
    // 拨开关（设置/导出两侧的 SwitchRow 都写同一份 exportOpts）→ 只要刷新状态条文案；
    // 导出预览由 ExportIsland 自己订阅 opts-bridge 快照重渲染（旧的 renderExport 已删）。
    updateStatusBar();
  });
  // P0 修（F3 遗留）：切 TXT/Markdown 走岛里的 setFormat → 原来没人刷新状态条 sbExport 文案；补上第二订阅。
  subscribeFormat(function () { updateStatusBar(); });
  mountSettings(document.getElementById('reactSettings'));
  /* F12：设置弹层（#settingsModal 壳 + 面板）迁 SettingsModal.tsx（HostedDialog id:'settings' layer:'settings'）；
   * 开合真源 = settingsDlg；Esc 经 layerStack.closeTop()（M4：settings 60）；mountSettings 只管主题按钮/字号/状态条。 */
  mountSettingsDialog(document.getElementById('reactSettingsModal'), {
    host: ctx.commands.system.settingsHost,
    actions: { openLog: function () { openLog(); } },
  });

  // openSettings / #settingsBtn 监听 Phase 4 已搬进 commands/system.ts（委托见上方 var 组）。

  /* ================= 全局键盘 ================= */
  document.addEventListener('keydown', function (e) {
    var mod = e.metaKey || e.ctrlKey;
    var drawerShown = ctx.commands.drawer.isDrawerOpen();
    var savedSel = host.getSavedSel();
    var selDlg = editorCommands.selDlg;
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
      if (e.key === 'ArrowDown') { e.preventDefault(); moveCand(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); moveCand(-1); return; }
      if (e.key === 'Enter') { e.preventDefault(); applyCandidate(); return; }
      if (e.key === 'Tab') { e.preventDefault(); moveCand(e.shiftKey ? -1 : 1); return; }
    }

    if (mod && e.key === '\\') {
      e.preventDefault();
      if (drawerShown) { closeDrawer(); return; }
      if (savedSel && selDlg.isOpen()) { openDrawer('改写'); return; }
      toast('先选中一句，再按 ⌘\\ 或点工具条');
      return;
    }
    if (mod && e.shiftKey && (e.key === 'd' || e.key === 'D')) { e.preventDefault(); if (ctx.commands.dream.isOpen()) closeDream(); else openDream(); return; }
    if (mod && (e.key === 'e' || e.key === 'E')) { e.preventDefault(); ctx.commands.system.toggleExport(); return; }
    if (mod && e.key === 'Enter') {
      if (ctx.commands.dream.isOpen()) { e.preventDefault(); mergeDream(); return; }
      if (exportDlg.isOpen() || settingsDlg.isOpen()) return;
      if (!e.shiftKey) {
        if (ghost && ghost.state === 'ready') { e.preventDefault(); acceptGhost(); return; }
        if (ghost) { e.preventDefault(); return; }
        if (document.activeElement === prose) {
          var cpara = caretPara();
          if (cpara) {
            e.preventDefault();
            var cat = caretOffsetIn(cpara);
            startGhostFlow(cpara, cat == null ? paraText(cpara).length : cat);
            return;
          }
        }
      }
      return;
    }
    if (mod && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
      var ae = document.activeElement;
      var inField = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA');
      if (inField) return;
      if (!dreamLayer.hidden) return;
      e.preventDefault();
      undo();
      return;
    }
  });

  $('#docTitle').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); prose.focus(); }
  });

  /* ================= 手机壳层绑定 ================= */
  var mMenuBtn = $('#mMenuBtn'), mDreamBtn = $('#mDreamBtn'), mMoreBtn = $('#mMoreBtn');
  if (mMenuBtn) mMenuBtn.addEventListener('click', function () { if (sidebar.classList.contains('open')) closeSide(); else openSide(); });
  if (mDreamBtn) mDreamBtn.addEventListener('click', openDream);
  if (mMoreBtn) mMoreBtn.addEventListener('click', function () {
    showSheet({
      title: '更多',
      items: [
        { label: '导出', sub: 'TXT / Markdown · 排版设置', onPick: function () { openExport(); } },
        { label: '设置', sub: '主题与导出默认值', onPick: function () { openSettings(); } },
        { label: '切换明暗', sub: '现在是' + themeInfo(getTheme()).name + '，点一下换到' + (themeInfo(getTheme()).mode === 'dark' ? '明色' : '暗色'), onPick: function () { toggleTheme(); } },
        { label: '字号 · ' + formatFs(currentFs()), sub: '点按切换正文字号（也可用底部 A− / A+）', onPick: function () { cycleFsPreset(); } },
        { label: '手势提示', onPick: function () { toast('点段落 → ✦ 续写；选中文字 → 底部改写；梦境里切 tab 看暂存稿'); } }
      ]
    });
  });
  if (mTitle) mTitle.addEventListener('click', function () {
    try { editorPane.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) {}
    docTitle.focus();
    try { docTitle.select(); } catch (e) {}
  });
  sideScrim.addEventListener('click', function () { closeSide(); });
  // F11：抽屉的三个点击（#drawerScrim / #drawerApplyBtn / #drawerClose）与抓杆拖拽都归 DrawerIsland（actions 回注）；
  // 文风卡面板渲染/事件归 <StylePanel>（actions.style*）；旧的 bindStylePanel 委托与 dragS 整段已删。
  // scrim 点击由原按钮保留（无遮挡作用）。
  scrim.addEventListener('click', function () { if (ctx.commands.drawer.isDrawerOpen()) closeDrawer(); });

  /* 视口 / 软键盘事件 */
  if (vv) {
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', function () { if (isMobile()) scheduleFloatingUpdate(); });
  }
  window.addEventListener('orientationchange', function () { setTimeout(syncViewport, 120); });
  window.addEventListener('focusin', function (e) {
    if (!isMobile()) return;
    if (e.target === prose) {
      var p = caretPara();
      if (p) {
        requestAnimationFrame(function () { try { p.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (err) {} });
        setTimeout(function () {
          var p2 = caretPara() || p;
          if (p2 && p2.isConnected) { try { p2.scrollIntoView({ block: 'center' }); } catch (err) {} }
          syncViewport();
        }, 320);
      }
    }
    setTimeout(syncViewport, 300);
  });
  window.addEventListener('focusout', function () { if (isMobile()) setTimeout(syncViewport, 120); });

  /* ================= 启动 ================= */
  document.addEventListener('mousedown', function (e) {
    if (!editorCommands.selDlg.isOpen()) return;
    if (e.target.closest('#selToolbar')) return;
    if (e.target.closest('#prose')) return;
    hideToolbar();
  });
  editorPane.addEventListener('scroll', function () { if (editorCommands.selDlg.isOpen()) updateToolbar(); scheduleFloatingUpdate(); });
  window.addEventListener('resize', function () {
    hideToolbar();
    if (isMobile()) ctx.commands.editor.clearSelTimer();
    syncViewport();
    scheduleFloatingUpdate();
    applyFs();
  });

  /* 原文栏 / 侧栏收起（LS_ORIGIN / LS_SIDE）Phase 4 已搬进 commands/system.ts；启动时应用两份折叠态。 */
  ctx.commands.system.initCollapsed();



  /* ================= 书架岛接线（F9；业务在 commands/shelf.ts） =================
   * 菜单层（#cardMenu / #pickerMenu → Base UI Menu + MenuHost 守卫层，不占历史）与 mountShelf 挂载在这里；
   * books / currentBookId / shelfTrash / doBookOp / openBook … 已搬进 commands/shelf.ts（经 ctx.commands.shelf 调）。 */
  mountShelf(document.getElementById('reactShelf'), {
    host: ctx.commands.shelf.shelfHost,
    actions: {
      toggleShelf: function () { ctx.commands.shelf.toggleShelf(); },
      openBook: function (id) { openBook(id); },
      newBook: function () { askNewBook(); },
      openShelfTrash: function () { openShelfTrashDlg(); },
      checkUpdate: function () { ctx.commands.system.checkUpdate(); },
      openExport: function () { openExport(); },
      cardMenuOpen: function (id) { openCardMenu(id); },
      cardMenuClose: function () { closeCardMenu(); },
      cardMenuPick: function (op, id) { closeCardMenu(); doBookOp(op, id); },
      bookOp: function (op, id) { doBookOp(op, id); },
      pickBook: function (id) { ctx.commands.shelf.pickBook(id); },
      pickerMore: function () { ctx.commands.shelf.pickerMore(); },
    },
    // F11：#btnBookPick 搬进 ShelfIsland（TipButton）—— 点击开合仍走旧逻辑（pickerDown 去重）
    pickerMark: function () { ctx.commands.shelf.pickerMark(); },
    pickerToggle: function () { ctx.commands.shelf.pickerToggle(); },
  });

  initModelSettings({ onChange: updateModelIndicator });
  // 版本号来自运行中的应用（浏览器回落构建期版本）；不阻塞首屏，失败也只是状态条显示 v0.0.0。
  void ctx.commands.system.updater.init();
  applyFs();
  updateModelIndicator();
  syncViewport();
  renderDocList();
  renderEditor();
  syncTrashStore();
  syncLogStore();
  ctx.commands.shelf.bootShelf();
  persistNow();
  setInterval(persistNow, 800);
  window.addEventListener('beforeunload', persistNow);
})();
