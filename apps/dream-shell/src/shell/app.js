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

  /* ================= 多书 / 书架状态 =================
   * state.docs / state.activeId / state.trash 仍是「当前书」的镜像，
   * 编辑器既有 2600 行逻辑零改动；books[] 为内存缓存，异步镜像到 store（桌面 SQLite / 浏览器 localStorage）。 */
  var worksStore = createWorkspaceStore();
  var books = [];                 // 每项：{id,name,pinned,updatedAt,chapterCount,charCount,docs,activeDocId,trash}
  var currentBookId = '';
  var viewLayer = 'editor';       // 'editor' | 'shelf'
  var shelfView = 'grid', shelfSort = 'updated';
  var shelfBootstrapped = false;  // 启动引导是否完成（未完成前 persistNow 只写编辑器，不回写书）
  var shelfSaveTimer = null;

  /* ---- 文风卡仓（E3）----
   * 本地实现（localStorage + 内存兜底）；键名与读写都在 data/style-card-store.ts，
   * app.js 不写裸串。样本=当前书里「你自己写的段」（带 AI 标的段由 buildStyleCard 自己排除）。 */
  var styleRepo = createLocalStyleCardRepo({
    getBookId: function () { return currentBookId || 'local'; },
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
      if (shelfBootstrapped) {
        var cb = curBook();
        if (cb) {
          cb.docs = state.docs;
          cb.trash = state.trash;
          cb.activeDocId = state.activeId;
          cb.updatedAt = Date.now();
          queueShelfSave();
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
    get exportDlg() { return exportDlg; },
    get settingsDlg() { return settingsDlg; },
    get trashDlg() { return trashDlg; },
    get logDlg() { return logDlg; },
    get sheetDlg() { return ctx.commands.chapters ? ctx.commands.chapters.sheetDlg : undefined; },
  };
  var commandsDeps = {
    activeDoc: activeDoc,
    docById: docById,
    isMobile: isMobile,
    now: Date.now,
    textLen: textLen,
    uid: uid,
    currentBookId: function () { return currentBookId; },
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
    syncTrashStore: syncTrashStore,
    restoreTrash: restoreTrash,
    syncBodyScrollLock: syncBodyScrollLock,
    pushLayer: pushLayer,
    closeLayer: closeLayer,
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
        applyOriginCollapsed(collapsed);
        try { localStorage.setItem(LS_ORIGIN, collapsed ? '1' : '0'); } catch (e) {}
      },
      merge: function () { mergeDream(); },
      discard: function () { discardDream(); },
    },
  });
  mountChrome(document.getElementById('reactChrome'), {
    actions: {
      toggleSide: function () {
        applySideCollapsed(!sideCollapsed);
        try { localStorage.setItem(LS_SIDE, sideCollapsed ? '1' : '0'); } catch (e) {}
      },
      setShelfView: function (view) {
        shelfView = view;
        setChrome({ shelfView: shelfView });
        renderShelf();
      },
    },
  });

  /* 梦境（= 抉择模式）状态机 Phase 2 已拆到 commands/dream.ts（生成/装卸/渲染/合并/暂存稿）。 */

  /* ================= 导出（F3 已搬进 ui/features/export/，这里只留接线） =================
   * 弹层壳交 kit/HostedDialog（React，单 root 挂 #reactExport）：
   *  - exportHost = createReactDialogHost(layerStack) 管开合状态（host.store）；
   *    exportDlg 是 handle —— openExport/closeExport 调它，Esc/返回键经 layerStack.closeTop()
   *    落到 handle.closeFromLayer()；滚动锁与 updateGhostPill 走 onOpenChange 通知。
   *  - 对话框（#12）由 F5 的 alertsHost 管（见下方「对话框」段）；三个 host 各管各的 handle，共用同一个 layerStack。
   *  - 预览/文案/复制/下载都在 export-store.ts / export-actions.ts / ExportIsland.tsx；
   *    app.js 只留「开之前把编辑器 DOM 收进 doc.paras，再把源快照推给岛」这一段。 */
  /**
   * 弹窗 / 梦境层的滚动锁统一收口：任一浮层可见就锁 body 滚动，全部不可见才解锁。
   * 以前每个 open/close 各写一份「其他弹窗都隐藏了吗」的条件，新增 logModal 时就漏了两处；
   * 以后再加浮层，只改这里的列表 + 它自己的 hidden 切换即可。
   * 导出（F3）/ 回收站+错误日志（F4）：DOM 节点没了，真源换成各自 DialogHost 的 isOpen()。
   * 对话框（F5，#12）：不进 layerStack，也不在此列表 —— Base UI AlertDialog（modal）打开时
   * 由原语自己的 useScrollLock 锁滚动（行为与旧 .dlg 不同，已在 component-inventory #12 注明）。
   */
  function syncBodyScrollLock() {
    var locked = (dreamLayer && !dreamLayer.hidden) || settingsDlg.isOpen() || exportDlg.isOpen() || trashDlg.isOpen() || logDlg.isOpen();
    document.body.style.overflow = locked ? 'hidden' : '';
  }

  /* F12：设置弹层也走 DialogHost（layer:'settings'，prio 60）——旧 #settingsModal 节点与 hand-written pushLayer/closeLayer 已删 */
  var settingsHost = createReactDialogHost(layerStack);
  var settingsDlg = settingsHost.register({
    id: 'settings',
    layer: 'settings',
    onOpenChange: function (open, reason) {
      void reason;
      syncBodyScrollLock();
      if (!open) updateGhostPill();
    },
  });

  var exportHost = createReactDialogHost(layerStack);
  var exportDlg = exportHost.register({
    id: 'export',
    layer: 'export',
    // 开/关通知：reason='layer' = 用户按 Esc / 返回键关的（E3 记账与埋点靠这个区分）
    onOpenChange: function (open, reason) {
      void reason;
      syncBodyScrollLock();
      if (!open) updateGhostPill();
    },
  });

  function openExport() {
    if (exportDlg.isOpen()) return;
    syncActiveFromDom();
    var doc = activeDoc();
    if (doc) {
      // 源快照：标题 + skipEmpty 过滤**之前**的段落（空段归一为 ''，与旧 allParas 逐字一致）。
      setExportSource({
        title: doc.title || '',
        paras: doc.paras.map(function (p) { return p.text.trim() === '' ? '' : p.text; }),
      });
    }
    if (!exportDlg.open()) return;
    updateGhostPill();
  }
  /** fromPop=true 表示「外部（layerStack.closeTop）已经摘了栈」——只关 DOM，不再回摘。 */
  function closeExport(fromPop) {
    if (fromPop) { exportDlg.closeFromLayer(); return; }
    exportDlg.close();
  }
  $('#btnExport').addEventListener('click', openExport);
  $('#btnExportM').addEventListener('click', openExport);
  // F9：#sbExport 归 ShelfIsland（TipButton onClick → actions.openExport），旧的 DOM 捕获/监听已删。

  mountExport(document.getElementById('reactExport'), { host: exportHost });

  /* ================= 回收站（F4 已搬进 ui/features/trash/，这里只留接线） =================
   * 弹层壳交 kit/HostedDialog（React 岛挂 #reactTrash）：
   *  - trashHost = createReactDialogHost(layerStack) 管开合（host.store）；trashDlg 是 handle（layer:'trash'）。
   *    旧 openTrash/closeTrash 的 pushLayer/closeLayer 全删 —— 推栈/摘栈由 host 做，Esc 经 layerStack.closeTop()。
   *  - 列表 / 空态 / 按钮全由 TrashIsland 渲染；app.js 只推快照 syncTrashStore() + 注入 3 个 actions。
   *  - 业务仍在 app.js（state.docs / state.trash / undoStack / showSheet 都在这边）：
   *    restoreTrash / confirmPurgeTrash / purgeTrash / emptyTrash / askEmptyTrash。 */
  var trashCountEl = $('#trashCount');
  var trashHost = createReactDialogHost(layerStack);
  var trashDlg = trashHost.register({
    id: 'trash',
    layer: 'trash',
    onOpenChange: function (open, reason) {
      void reason;
      syncBodyScrollLock();
      if (!open) updateGhostPill();
    },
  });

  /** 快照推给岛 + 侧栏计数（#trashCount 在侧栏，不在弹层里）。旧 renderTrashUi 的剩余职责。 */
  function syncTrashStore() {
    var list = state.trash || [];
    var n = list.length;
    if (trashCountEl) {
      trashCountEl.textContent = String(n);
      trashCountEl.classList.toggle('is-zero', n === 0);
    }
    setTrash(list);
  }

  function openTrash() {
    if (trashDlg.isOpen()) return;
    syncTrashStore();
    if (!trashDlg.open()) return;
    updateGhostPill();
  }
  /** fromPop=true 表示「外部（layerStack.closeTop）已经摘了栈」——只关，不再回摘。 */
  function closeTrash(fromPop) {
    if (fromPop) { trashDlg.closeFromLayer(); return; }
    trashDlg.close();
  }
  function confirmPurgeTrash(entry) {
    showSheet({
      title: '彻底删除「' + (entry.title || '无题') + '」？',
      items: [
        { label: '取消', onPick: function () {} },
        { label: '彻底删除', sub: '删除后无法恢复', danger: true, onPick: function () { purgeTrash(entry.id); } }
      ]
    });
  }
  function purgeTrash(id) {
    state.trash = purgeTrashEntry(state.trash, id);
    syncTrashStore();
    toast('已彻底删除');
  }
  function emptyTrash() {
    state.trash = clearTrash();
    syncTrashStore();
    toast('回收站已清空');
  }
  /** 底部「清空回收站」：带确认 sheet（reducer 里 chapter 侧，别与书架侧的 emptyShelfTrash 混）。 */
  function askEmptyTrash() {
    var n = (state.trash || []).length;
    if (!n) return;
    showSheet({
      title: '清空回收站？',
      items: [
        { label: '取消', onPick: function () {} },
        { label: '彻底删除 ' + n + ' 章', sub: '删除后无法恢复', danger: true, onPick: function () { emptyTrash(); } }
      ]
    });
  }
  function restoreTrash(id) {
    syncActiveFromDom(); // 先把当前章节里未落盘的编辑收回 state，避免切章丢失
    var res = restoreTrashEntry(state.docs, state.trash, id, idSeq);
    if (!res.entry) return;
    if (ctx.commands.dream.isOpen()) closeDream();
    state.trash = res.trash;
    ctx.doc.replaceDocs(res.docs, res.entry.id);
    undoStack.clear();
    renderDocList();
    renderEditor();
    syncTrashStore();
    if (trashDlg.isOpen()) closeTrash();
    toast('已恢复「' + (res.entry.title || '无题') + '」');
  }
  if ($('#btnTrash')) $('#btnTrash').addEventListener('click', function () { closeSide(); openTrash(); });
  mountTrash(document.getElementById('reactTrash'), {
    host: trashHost,
    actions: {
      restore: function (id) { restoreTrash(id); },
      purge: function (entry) { confirmPurgeTrash(entry); },
      empty: function () { askEmptyTrash(); },
    },
  });

  /* ================= 错误日志（F4 已搬进 ui/features/log/，这里只留接线） =================
   * 捕获点（model.fetch / model.generate / persist.local / desktop.bootstrap / window）把错误写进
   * error-log.ts 的内存 + localStorage；这里只负责推快照 + 注入「复制全部 / 清空」两个 actions。
   * 渲染一律 React 文本节点（旧实现 createElement + textContent）—— 错误文案来自外部接口，不能当 HTML 解析。 */
  var logHost = createReactDialogHost(layerStack);
  var logDlg = logHost.register({
    id: 'log',
    layer: 'log',
    onOpenChange: function (open, reason) {
      void reason;
      syncBodyScrollLock();
      if (!open) updateGhostPill();
    },
  });

  /** 快照推给岛（设置面板的 #logCount 也订阅同一份快照）。旧 renderLogUi 的剩余职责。 */
  function syncLogStore() {
    setLog(getErrorLog());
  }

  function openLog() {
    if (logDlg.isOpen()) return;
    syncLogStore();
    if (!logDlg.open()) return;
    updateGhostPill();
  }
  /** fromPop=true 表示「外部（layerStack.closeTop）已经摘了栈」——只关，不再回摘。 */
  function closeLog(fromPop) {
    if (fromPop) { logDlg.closeFromLayer(); return; }
    logDlg.close();
  }
  function clearLogByUser() {
    if (getErrorLog().length === 0) return;
    showSheet({
      title: '清空错误日志？',
      items: [
        { label: '取消', onPick: function () {} },
        { label: '清空日志', sub: '清空后无法恢复', danger: true, onPick: function () {
            clearErrorLog();
            syncLogStore();
            toast('错误日志已清空');
          } }
      ]
    });
  }
  function copyLogToClipboard() {
    // 三路 toast 文案在 features/log/log-actions.ts（逐字照旧）；这里只取文本。
    copyLogText(getErrorLogText());
  }
  mountLog(document.getElementById('reactLog'), {
    host: logHost,
    actions: { copy: copyLogToClipboard, clear: clearLogByUser },
  });

  /* ================= 对话框（F5 已搬进 ui/features/alerts/，#12 AlertDialog ×4） =================
   * 四个对话框（输入 / 确认 / 书架回收站 / 软件更新）共用一个 alertsHost = createReactDialogHost(layerStack)：
   *  - **都不给 layer**（裁定 D：Esc 语义照旧 —— input 可 Esc 取消；confirm / 书架回收站 / 软件更新 Esc 不关），
   *    不进 layerStack（层里没有它们，document 的 Esc → closeTop() 落不到它们）；
   *  - 无 backdrop 关（AlertDialog 原语语义；旧书架回收站 / 软件更新点 backdrop 关的能力随迁移取消）；
   *  - 业务回调（inputAlertCb / confirmAlertCb）、updater、worksStore、toast 全留在 app.js —— 经 actions 注入；
   *  - 岛（AlertsIsland）只负责渲染快照 + 把「点了什么」交回 actions。 */
  var alertsHost = createReactDialogHost(layerStack);
  var inputAlert = alertsHost.register({
    id: 'input',
    onOpenChange: function (open) { if (!open) inputAlertCb = null; },
  });
  var confirmAlert = alertsHost.register({
    id: 'confirm',
    onOpenChange: function (open) { if (!open) confirmAlertCb = null; },
  });
  var shelfTrashAlert = alertsHost.register({ id: 'shelfTrash' });
  var updateAlert = alertsHost.register({ id: 'update' });
  /* ================= ▾ 更多续写选项（F6：XMoreIsland，Base UI Menu + MenuHost） =================
   * xmoreHost/xmoreMenu 在上方续写区建（与 ghostPill 同域）；这里只挂岛并注入业务：
   * 旧 xMore click 的 data-xmore 分发原样搬进 actions.pick（锚点校验 → cont2/3 / style）。 */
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
    host: alertsHost,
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
    host: settingsHost,
    actions: { openLog: function () { openLog(); } },
  });

  function openSettings() {
    if (settingsDlg.isOpen()) return;
    syncLogStore();
    if (!settingsDlg.open()) return;
    updateGhostPill();
  }
  $('#settingsBtn').addEventListener('click', openSettings);

  /* ================= 全局键盘 ================= */
  document.addEventListener('keydown', function (e) {
    var mod = e.metaKey || e.ctrlKey;
    var drawerShown = ctx.commands.drawer.isDrawerOpen();
    var savedSel = host.getSavedSel();
    var selDlg = editorCommands.selDlg;
    var ghost = ctx.commands.ghost.getGhost();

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
    if (mod && (e.key === 'e' || e.key === 'E')) { e.preventDefault(); if (!exportDlg.isOpen()) openExport(); else closeExport(); return; }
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

  /* ================= 梦境原文栏收起（大屏：原文在左，可收起，让暂存稿居中占满） =================
   * F8：#dreamGrid.origin-collapsed / #originToggle / #originReopen 归梦境岛（快照 originCollapsed 驱动，
   * #10 两个按钮的 tooltip 走 kit/TipButton，原生 title 已删）；这里只留真源 + 持久化。 */
  var LS_ORIGIN = STORAGE_KEYS.originCollapsed;
  var originCollapsed = false;
  try { originCollapsed = localStorage.getItem(LS_ORIGIN) === '1'; } catch (e) {}
  function applyOriginCollapsed(v) {
    originCollapsed = !!v;
    setDream({ originCollapsed: originCollapsed });
  }
  applyOriginCollapsed(originCollapsed);

  /* ================= 桌面侧栏收起（≥1024） =================
   * F8：#sideToggle 归 ChromeIsland（portal 回 #slotSideToggle，tooltip 走 kit/TipButton）；
   * 真源仍是 sideCollapsed + workbench.side-collapsed + localStorage。 */
  var LS_SIDE = STORAGE_KEYS.sidebarCollapsed;
  var sideCollapsed = false;
  try { sideCollapsed = localStorage.getItem(LS_SIDE) === '1'; } catch (e) {}
  function applySideCollapsed(v) {
    sideCollapsed = !!v;
    workbench.classList.toggle('side-collapsed', sideCollapsed);
    setChrome({ sideCollapsed: sideCollapsed });
  }
  applySideCollapsed(sideCollapsed);


  /* ================= 书架层（多书管理，接入 worksStore） =================
   * 这一层复用编辑器既有函数（renderDocList/renderEditor/toast 等），
   * state.docs/activeId/trash 始终是「当前书」镜像，committed 到 store 的是同一份内容。 */
  var shelfLayer = $('#shelfLayer'), shelfSortSel = $('#shelfSort');
  // F9：书架卡片/列表/空态、#cardMenu、#pickerMenu 与顶栏/两条状态条上的动态节点全归 ShelfIsland
  // （挂 #reactShelf，portal 回 .rd-slot）；这里只留静态节点 #shelfLayer / #shelfSort / #btnBookPick。
  // F8：#shelfViewSeg 归 ChromeIsland（#slotShelfViewSeg），切换走 actions.setShelfView（改 shelfView + renderShelf）。
  var btnBookPick = $('#btnBookPick');

  /* F9 菜单层（#cardMenu / #pickerMenu → Base UI Menu + MenuHost 守卫层，不占浏览器历史）：
   * 开合真源 = shelfHost.store；Esc 走 layerStack.closeTop()（escClosable=false，prio 105 / 104）；
   * 点外 / 点条目由原语关（reason='api'）。 */
  var shelfHost = createReactMenuHost(layerStack);
  var shelfCardMenu = shelfHost.register({
    id: 'cardMenu',
    layer: 'cardMenu',
    onOpenChange: function (open) {
      if (!open) setShelf({ cardMenuBookId: null, cardMenuPinned: false });
    },
  });
  var shelfPicker = shelfHost.register({
    id: 'picker',
    layer: 'picker',
    onOpenChange: function (open, from) {
      if (btnBookPick) btnBookPick.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (!open && from === 'layer' && btnBookPick) { try { btnBookPick.focus(); } catch (e) {} }
    },
  });
  function closeShelfMenus() {
    if (shelfCardMenu.isOpen()) shelfCardMenu.close();
    if (shelfPicker.isOpen()) shelfPicker.close();
  }
  /* F9：书架岛（挂 #reactShelf，flushSync → 返回时 .book/.list-row/#cardMenu 已可交互）；点击经 actions 回注。
   * 业务（books / currentBookId / shelfTrash / doBookOp / openBook …）仍在下方 app.js，函数声明提升可直呼。 */
  mountShelf(document.getElementById('reactShelf'), {
    host: shelfHost,
    actions: {
      toggleShelf: function () { if (viewLayer === 'shelf') showEditorLayer(); else showShelfLayer(); },
      openBook: function (id) { openBook(id); },
      newBook: function () { askNewBook(); },
      openShelfTrash: function () { openShelfTrashDlg(); },
      checkUpdate: function () { checkUpdate(); },
      openExport: function () { openExport(); },
      cardMenuOpen: function (id) { openCardMenu(id); },
      cardMenuClose: function () { closeCardMenu(); },
      cardMenuPick: function (op, id) { closeCardMenu(); doBookOp(op, id); },
      bookOp: function (op, id) { doBookOp(op, id); },
      pickBook: function (id) { if (shelfPicker.isOpen()) shelfPicker.close(); openBook(id); },
      pickerMore: function () { if (shelfPicker.isOpen()) shelfPicker.close(); showShelfLayer(); },
    },
    // F11：#btnBookPick 搬进 ShelfIsland（TipButton）—— 点击开合仍走 app.js 旧逻辑（pickerDown 去重）
    pickerMark: function () { pickerDown = shelfPicker.isOpen(); },
    pickerToggle: function () {
      if (pickerDown) { pickerDown = false; if (shelfPicker.isOpen()) shelfPicker.close(); return; }
      if (shelfPicker.isOpen()) { shelfPicker.close(); return; }
      renderShelf();
      shelfPicker.open();
    },
  });
  function curBook() {
    for (var i = 0; i < books.length; i++) if (books[i].id === currentBookId) return books[i];
    return null;
  }
  function bookById(id) {
    for (var i = 0; i < books.length; i++) if (books[i].id === id) return books[i];
    return null;
  }
  function bookWords(b) {
    // 元数据里有权威字数（桌面端只预载当前书正文，其余书靠 store 的 charCount）时优先用它；
    // 当前书编辑后 b.docs 是实时镜像，重新计算保证即时反映。
    if (b.id === currentBookId && b.docs && b.docs.length) {
      var n = 0;
      b.docs.forEach(function (d) {
        (d.paras || []).forEach(function (p) { n += Array.from(String(p.text || '').replace(/\s/g, '')).length; });
      });
      return n;
    }
    if (typeof b.charCount === 'number') return b.charCount;
    var m = 0;
    (b.docs || []).forEach(function (d) {
      (d.paras || []).forEach(function (p) { m += Array.from(String(p.text || '').replace(/\s/g, '')).length; });
    });
    return m;
  }
  function activeChapterOf(b) {
    for (var i = 0; i < (b.docs || []).length; i++) if (b.docs[i].id === b.activeDocId) return b.docs[i];
    return b.docs && b.docs[0];
  }
  function sortedBooks() {
    var arr = books.slice();
    if (shelfSort === 'name') arr.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh'); });
    else if (shelfSort === 'words') arr.sort(function (a, b) { return bookWords(b) - bookWords(a); });
    else arr.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    return arr.sort(function (a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0); });
  }
  function relTime(ts) {
    var d = Math.floor((Date.now() - (ts || 0)) / 86400000);
    if (d <= 0) return '今天';
    if (d === 1) return '昨天';
    if (d < 7) return d + ' 天前';
    if (d < 30) return Math.floor(d / 7) + ' 周前';
    var dt = new Date(ts);
    return (dt.getMonth() + 1) + ' 月 ' + dt.getDate() + ' 日';
  }
  // 书封配色（coverStyle / COVERS / hashStr）F5 起搬到 ui/features/shelf/cover.ts（alerts 岛的书架回收站也要用）。
  function initialOf(name) {
    var s = String(name || '').trim();
    return s ? Array.from(s)[0] : '书';
  }
  function newBookId() { return 'b-' + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36); }

  /* ---- store 同步（异步；内存 books 同步操作，失败不打断写作） ---- */
  function snapshotOfBook(b) {
    return { docs: b.docs, activeId: b.activeDocId, exportOpts: state.exportOpts, trash: b.trash || [] };
  }
  function queueShelfSave() {
    if (shelfSaveTimer) { clearTimeout(shelfSaveTimer); shelfSaveTimer = null; }
    shelfSaveTimer = setTimeout(function () {
      shelfSaveTimer = null;
      var b = curBook();
      if (!b || !shelfBootstrapped) return;
      worksStore.saveWorkspace(snapshotOfBook(b)).catch(function (e) {
        recordError('shelf.save', e);
      });
    }, 350);
  }
  function flushCurrentBookSync() {
    if (shelfSaveTimer) { clearTimeout(shelfSaveTimer); shelfSaveTimer = null; }
    var b = curBook();
    if (!b) return Promise.resolve();
    if (activeDoc()) syncActiveFromDom();
    b.docs = state.docs; b.trash = state.trash; b.activeDocId = state.activeId;
    b.chapterCount = b.docs.length;
    b.charCount = bookWords(b);
    b.updatedAt = Date.now();
    if (!shelfBootstrapped) return Promise.resolve();
    return worksStore.saveWorkspace(snapshotOfBook(b)).catch(function (e) { recordError('shelf.flush', e); });
  }

  /* ---- 书架渲染（F9：只算视图模型推快照，DOM 由 ShelfIsland 渲染） ---- */
  function renderShelfStatus() {
    var chapters = 0, chars = 0;
    books.forEach(function (b) {
      chapters += (b.id === currentBookId && b.docs && b.docs.length) ? b.docs.length : (typeof b.chapterCount === 'number' ? b.chapterCount : (b.docs || []).length);
      chars += bookWords(b);
    });
    var n = trashCount();
    setShelf({
      statsText: books.length + ' 本 · ' + chapters + ' 章 · ' + chars.toLocaleString() + ' 字',
      trashCount: n,
      trashMeta: '回收站 ' + n + ' 本',
    });
  }
  function trashCount() { return worksStore ? shelfTrash.length : 0; }
  var shelfTrash = []; // {id,name,deletedAt,chapterCount}

  /** 某本书在书架卡片/列表/picker 里的共用文案（旧 renderShelf / renderPicker 内联公式逐字搬出）。 */
  function cardOf(b) {
    var ch = activeChapterOf(b);
    var words = bookWords(b).toLocaleString();
    var time = relTime(b.updatedAt);
    return {
      id: b.id,
      name: b.name,
      pinned: !!b.pinned,
      initial: initialOf(b.name),
      chLabel: ch ? ch.title : ((b.chapterCount || 0) > 0 ? (b.chapterCount + ' 章') : '还没有章节'),
      wordsText: words + ' 字',
      timeText: time,
      listSub: (ch ? ch.title : '还没有章节') + ' · ' + words + ' 字 · ' + time + (b.pinned ? ' · 已置顶' : ''),
      pickerMeta: (b.pinned ? '★ ' : '') + (ch ? ch.title : '还没有章节') + ' · ' + time,
    };
  }

  function renderShelf() {
    var arr = sortedBooks();
    renderShelfStatus();
    if (shelfSortSel) shelfSortSel.value = shelfSort;
    var cards = [], picker = [];
    arr.forEach(function (b) {
      var c = cardOf(b);
      cards.push({
        id: c.id, name: c.name, pinned: c.pinned, initial: c.initial,
        chLabel: c.chLabel, wordsText: c.wordsText, timeText: c.timeText, listSub: c.listSub,
      });
      picker.push({ id: b.id, name: b.name, isCur: b.id === currentBookId, meta: c.pickerMeta });
    });
    setShelf({
      cards: cards,
      picker: picker,
      empty: arr.length === 0,
      curName: curBook() ? curBook().name : '还没有作品',
      curBookId: currentBookId,
      countText: '共 ' + arr.length + ' 本',
      shelfView: shelfView === 'list' ? 'list' : 'grid',
    });
  }

  function renderBookLabel() {
    setShelf({ curName: curBook() ? curBook().name : '还没有作品' });
  }

  /* ---- 层切换（token 防定时器竞态） ---- */
  var layerToken = 0;
  function showShelfLayer() {
    if (viewLayer === 'shelf') return;
    flushCurrentBookSync();
    viewLayer = 'shelf';
    var t = ++layerToken;
    closeShelfMenus(); closeSide();
    document.body.classList.add('shelf-open');
    if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'false');
    renderShelf();
    setTimeout(function () { if (t === layerToken && viewLayer === 'shelf') renderShelf(); }, 180);
  }
  function showEditorLayer() {
    if (viewLayer === 'editor') { renderEditor(); renderBookLabel(); return; }
    viewLayer = 'editor';
    var t = ++layerToken;
    closeShelfMenus();
    document.body.classList.remove('shelf-open');
    if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'true');
    setTimeout(function () {
      if (t !== layerToken || viewLayer !== 'editor') return;
      renderDocList(); renderEditor(); renderBookLabel(); updateStatusBar();
    }, 180);
  }

  /* ---- 切书（异步加载目标书正文，镜像进 state） ---- */
  function openBook(id) {
    var b = bookById(id);
    if (!b) return;
    if (id === currentBookId) {
      ctx.doc.replaceDocs(b.docs, b.activeDocId || (b.docs[0] ? b.docs[0].id : ''));
      state.trash = b.trash || [];
      renderDocList(); renderEditor(); renderBookLabel(); updateStatusBar();
      showEditorLayer();
      return;
    }
    flushCurrentBookSync().then(function () {
      if (ctx.commands.dream.isOpen()) closeDream();
      return worksStore.openWork(id);
    }).then(function (snap) {
      currentBookId = id;
      // 用 store 返回的真实正文填充内存书对象（桌面端只预载了当前书，其余书必须在这里读取）。
      if (snap && snap.docs && snap.docs.length) {
        b.docs = snap.docs;
        b.trash = snap.trash || [];
        b.activeDocId = snap.activeId;
      }
      var bookActive = b.activeDocId || (b.docs[0] ? b.docs[0].id : '');
      if (!b.docs.length) {
        var fresh = { id: uid('d'), title: '第 1 章 无题', paras: [{ id: uid('p'), text: '', ai: false }] };
        b.docs.push(fresh); bookActive = fresh.id; b.activeDocId = fresh.id;
      }
      ctx.doc.replaceDocs(b.docs, bookActive); // 引用镜像：后续编辑直接落到这本书
      state.trash = b.trash || [];
      undoStack.clear();
      hideToolbar(); closeDrawer(); removeGhost();
      b.updatedAt = Date.now();
      renderDocList(); renderEditor(); renderBookLabel(); updateStatusBar();
      showEditorLayer();
      toast('已切到《' + b.name + '》');
    }).catch(function (e) { recordError('shelf.open', e); toast('切换作品失败，请重试'); });
  }

  /* ---- 卡片菜单 / 操作（F9：菜单本体与锚定在 ShelfIsland；这里只推快照 + 开合句柄） ---- */
  function openCardMenu(id) {
    var b = bookById(id); if (!b) return;
    setShelf({ cardMenuBookId: id, cardMenuPinned: !!b.pinned });
    shelfCardMenu.open();
  }
  function closeCardMenu() { if (shelfCardMenu.isOpen()) shelfCardMenu.close(); }
  function doBookOp(op, id) {
    var b = bookById(id); if (!b) return;
    if (op === 'pin') {
      b.pinned = !b.pinned; b.updatedAt = Date.now();
      worksStore.pinWork(id, b.pinned).catch(function (e) { recordError('shelf.pin', e); });
      renderShelf(); toast(b.pinned ? '已固定《' + b.name + '》' : '已取消固定');
      return;
    }
    if (op === 'rename') {
      openInputDlg('重命名作品', '给《' + b.name + '》换个名字。', b.name, function (val) {
        b.name = val; b.updatedAt = Date.now();
        worksStore.renameWork(id, val).catch(function (e) { recordError('shelf.rename', e); });
        renderShelf(); if (id === currentBookId) { renderBookLabel(); updateStatusBar(); }
        toast('已重命名为《' + val + '》');
      });
      return;
    }
    if (op === 'delete') confirmDeleteBook(b);
  }

  function confirmDeleteBook(b) {
    var isCur = b.id === currentBookId;
    var desc = isCur
      ? '《' + b.name + '》正在编辑中。删除后它会移入回收站（连同 ' + b.docs.length + ' 章），随时可以恢复。'
      : '《' + b.name + '》有 ' + b.docs.length + ' 章，删除后移入回收站，随时可以恢复。';
    openConfirmDlg('把《' + b.name + '》移入回收站？', desc, function () {
      var idx = books.indexOf(b);
      if (idx < 0) return;
      books.splice(idx, 1);
      var snap = snapshotOfBook(b);
      shelfTrash.push({ id: b.id, name: b.name, deletedAt: Date.now(), chapterCount: b.docs.length, snapshot: snap });
      worksStore.deleteWork(b.id).catch(function (e) { recordError('shelf.delete', e); });
      if (isCur) {
        var rest = sortedBooks();
        if (rest.length) {
          var nx = rest[0];
          currentBookId = nx.id;
          state.trash = nx.trash || [];
          ctx.doc.replaceDocs(nx.docs, nx.activeDocId || (nx.docs[0] ? nx.docs[0].id : ''));
          undoStack.clear();
          // 留在书架：只把「当前书」切到下一本，不跳出书架
          if (viewLayer === 'editor') {
            document.body.classList.remove('shelf-open');
            if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'true');
            renderDocList(); renderEditor();
          }
        } else {
          currentBookId = ''; ctx.doc.replaceDocs([], ''); state.trash = [];
          viewLayer = 'shelf';
          document.body.classList.add('shelf-open');
          if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'false');
        }
      }
      renderShelf(); renderBookLabel(); renderShelfStatus();
      toast('已把《' + b.name + '》移入回收站', '撤销', function () { restoreBook(b.id); });
    });
  }

  /* ---- 作品回收站 ---- */
  /** 快照推给 alerts 岛（按 deletedAt 降序）。旧 renderTrashList 手写 DOM 的剩余职责。 */
  function syncShelfTrashStore() {
    setShelfTrashAlert(shelfTrash.slice().sort(function (a, b) { return b.deletedAt - a.deletedAt; }));
  }
  function restoreBook(bookId) {
    var i = -1;
    for (var k = 0; k < shelfTrash.length; k++) if (shelfTrash[k].id === bookId) i = k;
    if (i < 0) return;
    var entry = shelfTrash.splice(i, 1)[0];
    var nid = newBookId();
    worksStore.restoreWork(bookId, nid).then(function (rid) {
      var b = {
        id: rid, name: entry.name, pinned: false, updatedAt: Date.now(),
        docs: entry.snapshot.docs, activeDocId: entry.snapshot.activeId, trash: entry.snapshot.trash,
        chapterCount: entry.snapshot.docs.length, charCount: bookWords({ docs: entry.snapshot.docs })
      };
      books.push(b);
      renderShelf(); renderShelfStatus(); syncShelfTrashStore(); renderBookLabel();
      toast('已恢复《' + b.name + '》');
    }).catch(function (e) { recordError('shelf.restore', e); });
  }
  function purgeShelfTrash(bookId) {
    var entry = null;
    for (var k = 0; k < shelfTrash.length; k++) if (shelfTrash[k].id === bookId) entry = shelfTrash[k];
    if (!entry) return;
    openConfirmDlg('彻底删除《' + entry.name + '》？', '这本书和它的 ' + entry.chapterCount + ' 章会被永久丢弃，无法恢复。', function () {
      shelfTrash = shelfTrash.filter(function (t) { return t.id !== bookId; });
      worksStore.purgeWork(bookId).catch(function (e) { recordError('shelf.purge', e); });
      renderShelf(); renderShelfStatus(); syncShelfTrashStore();
      toast('已彻底删除《' + entry.name + '》');
    });
  }
  function emptyShelfTrash() {
    if (!shelfTrash.length) { toast('回收站已经是空的'); return; }
    var n = shelfTrash.length;
    openConfirmDlg('清空回收站？', '回收站里的 ' + n + ' 本书会被永久丢弃，无法恢复。', function () {
      shelfTrash = [];
      worksStore.emptyWorkTrash().catch(function (e) { recordError('shelf.empty', e); });
      renderShelf(); renderShelfStatus(); syncShelfTrashStore();
      toast('回收站已清空');
    });
  }
  function openShelfTrashDlg() { syncShelfTrashStore(); shelfTrashAlert.open(); }

  /* ---- 新建作品 ---- */
  function createBook(name) {
    var id = newBookId();
    var seed = { docs: [{ id: id + '-d1', title: '第 1 章', paras: [{ id: id + '-p1', text: '', ai: false }] }], activeId: id + '-d1', exportOpts: state.exportOpts, trash: [] };
    worksStore.createWork(id, String(name || '未命名作品').trim() || '未命名作品').then(function () {
      var b = {
        id: id, name: String(name || '未命名作品').trim() || '未命名作品', pinned: false, updatedAt: Date.now(),
        docs: seed.docs, activeDocId: seed.activeId, trash: [], chapterCount: 1, charCount: 0
      };
      books.push(b);
      renderShelf();
      flushCurrentBookSync().then(function () { openBook(id); });
    }).catch(function (e) { recordError('shelf.create', e); toast('新建作品失败，请重试'); });
  }
  function askNewBook() {
    openInputDlg('新建作品', '起个名字，创建后直接进入创作台。', '未命名作品', function (val) { createBook(val); });
  }

  /* ---- 输入 / 确认对话框（F5：渲染在 alerts 岛，这里只留回调与开合） ---- */
  var inputAlertCb = null, confirmAlertCb = null;
  function openInputDlg(title, desc, value, cb) {
    inputAlertCb = cb;
    setInputAlert({ title: title, desc: desc, value: value || '' });
    inputAlert.open();
  }
  /** 岛里点确定 / Enter（value 已 trim 非空）→ 关对话框再执行回调（旧 commitInputDlg 的顺序）。 */
  function commitInputAlert(value) {
    var cb = inputAlertCb;
    inputAlert.close();
    if (cb) cb(value);
  }
  function openConfirmDlg(title, desc, cb) {
    confirmAlertCb = cb;
    setConfirmAlert({ title: title, desc: desc });
    confirmAlert.open();
  }
  /** 岛里点确定 → 关对话框再执行回调（旧 confirmDlgOk 的顺序）。 */
  function commitConfirmAlert() {
    var cb = confirmAlertCb;
    confirmAlert.close();
    if (cb) cb();
  }

  /* ---- 版本 / 更新（真实自动更新：tauri-plugin-updater，见 shell/app-updater.ts） ---- */
  var updater = createUpdater({ onChange: paintUpdate });
  /** 把更新状态映射到状态条 + 更新弹层快照（updater 每次状态变化都会调过来）。 */
  function paintUpdate(state) {
    var view = describeState(state);
    // F9：版本号 / 更新按钮 / tooltip 文案推快照（岛渲染 #sbVersion / #sbUpdate，原生 title 已删）。
    setShelf({
      versionText: view.versionText,
      dotNew: view.dotNew,
      statusText: view.statusText,
      statusTitle: view.statusTitle,
      statusBusy: view.statusBusy,
    });
    // 快照推给更新弹层（岛订阅后自渲染：meta 键值行 / notes 纯文本逐行 / 按钮文案与可用态）
    setUpdateAlert({
      desc: view.desc,
      notes: view.notes,
      meta: view.meta,
      primaryLabel: view.primaryLabel,
      primaryEnabled: view.primaryEnabled,
      secondaryLabel: view.secondaryLabel,
    });
  }
  function openUpdateDlg() {
    setUpdateAlert((function () {
      var v = describeState(updater.state);
      return { desc: v.desc, notes: v.notes, meta: v.meta, primaryLabel: v.primaryLabel, primaryEnabled: v.primaryEnabled, secondaryLabel: v.secondaryLabel };
    })());
    updateAlert.open();
  }
  function closeUpdateDlg() { updateAlert.close(); }
  function paintVersion() { paintUpdate(updater.state); }

  /** 状态条 / 版本号点击：检查更新（失败也会落到 error 状态，界面给出「检查失败，点此重试」）。 */
  function checkUpdate() {
    var view = describeState(updater.state);
    if (view.statusBusy || view.primaryAction === 'none') {
      // 下载 / 安装中：只把弹层翻出来看进度，不重复发起
      openUpdateDlg();
      return;
    }
    openUpdateDlg();
    Promise.resolve(updater.check()).then(function (state) {
      if (state.kind === 'up-to-date') toast('已是最新版本');
      else if (state.kind === 'available') toast('发现新版本 v' + state.version);
      else if (state.kind === 'error') toast('检查更新失败，点击「重试」再试一次');
      else if (state.kind === 'unsupported') toast('网页版不支持自动更新');
    });
  }

  /** 弹层主按钮：按状态决定 检查 / 安装 / 关闭（安装含下载进度与自动重启）。 */
  function applyUpdate() {
    var action = describeState(updater.state).primaryAction;
    if (action === 'check') {
      Promise.resolve(updater.check()).then(function (state) {
        if (state.kind === 'error') toast('检查更新失败，点击「重试」再试一次');
      });
      return;
    }
    if (action === 'install') {
      Promise.resolve(updater.install()).then(function (state) {
        if (state.kind === 'error') toast('更新失败：' + state.message);
      });
      return;
    }
    closeUpdateDlg();
  }

  /* ---- 启动：从 store 加载书单与当前书，灌进 state 镜像 ---- */
  function bootShelf() {
    return worksStore.listWorks().then(function (list) {
      return worksStore.currentWorkId().then(function (cid) {
        if (!list.length) {
          // 首次启动：把当前种子文档包装成第一本书
          var id = cid || 'default';
          b0 = {
            id: id, name: '我的第一本书', pinned: false, updatedAt: Date.now(),
            docs: state.docs, activeDocId: state.activeId, trash: state.trash,
            chapterCount: state.docs.length, charCount: bookWords({ docs: state.docs })
          };
          return worksStore.createWork(id, b0.name).then(function () {
            return worksStore.saveWorkspace({ docs: state.docs, activeId: state.activeId, exportOpts: state.exportOpts, trash: state.trash });
          }).then(function () {
            books = [b0]; currentBookId = id;
          });
        }
        // 有多本书：从内存 WorkMeta 重建 books 缓存，再加载当前书正文
        var want = null;
        for (var i = 0; i < list.length; i++) if (list[i].id === cid) want = list[i];
        if (!want) want = list.slice().sort(function (a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0); })[0];
        books = list.map(function (w) {
          return { id: w.id, name: w.name, pinned: w.pinned, updatedAt: w.updatedAt,
            chapterCount: w.chapterCount, charCount: w.charCount, docs: [], activeDocId: '', trash: [] };
        });
        currentBookId = want.id;
        // 先保存编辑器里可能存在的默认种子（避免覆盖），再加载目标书
        return worksStore.openWork(want.id).then(function (snap) {
          var b = bookById(want.id);
          if (snap && snap.docs && snap.docs.length) {
            b.docs = snap.docs; b.activeDocId = snap.activeId; b.trash = snap.trash || [];
            ctx.doc.replaceDocs(snap.docs, snap.activeId); state.trash = snap.trash || [];
          } else {
            b.docs = state.docs; b.activeDocId = state.activeId; b.trash = state.trash;
            worksStore.saveWorkspace(snapshotOfBook(b)).catch(function () {});
          }
          // 其余书正文按需加载（打开时经 openWork 再取），这里保留 store 的字数/章数元数据即可。
        });
      });
    }).then(function () {
      return worksStore.listWorkTrash().then(function (tr) {
        shelfTrash = tr.map(function (t) { return { id: t.id, name: t.name, deletedAt: t.deletedAt, chapterCount: t.chapterCount }; });
      }).catch(function () { shelfTrash = []; });
    }).then(function () {
      shelfBootstrapped = true;
      if (!currentBookId) {
        viewLayer = 'shelf';
        document.body.classList.add('shelf-open');
        if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'false');
      } else {
        viewLayer = 'editor';
        document.body.classList.remove('shelf-open');
        if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'true');
      }
      renderDocList(); renderEditor(); renderShelf(); updateStatusBar();
      paintVersion();
    }).catch(function (e) {
      recordError('shelf.boot', e);
      shelfBootstrapped = false; // 引导失败：退回单书模式，编辑器照常用种子文档
    });
  }
  var b0 = null;

  /* ---- 书架事件绑定（F9：#btnShelf / #btnShelfTrash / #sbUpdate / #sbVersion / 卡片与菜单条目归 ShelfIsland；
   * 点外关 / 滚动关由 Base UI 原语管，旧的 document click 两行与 window resize 监听已删） ---- */
  var pickerDown = false;
  // F11：#btnBookPick 与 TipButton 已搬进 ShelfIsland（索引变模块级变量：pickerDown 需在挂载前声明）
  if ($('#btnNewBook')) $('#btnNewBook').addEventListener('click', askNewBook);
  if (shelfSortSel) shelfSortSel.addEventListener('change', function () { shelfSort = shelfSortSel.value; renderShelf(); });

  initModelSettings({ onChange: updateModelIndicator });
  // 版本号来自运行中的应用（浏览器回落构建期版本）；不阻塞首屏，失败也只是状态条显示 v0.0.0。
  void updater.init();
  applyFs();
  updateModelIndicator();
  syncViewport();
  renderDocList();
  renderEditor();
  syncTrashStore();
  syncLogStore();
  bootShelf();
  persistNow();
  setInterval(persistNow, 800);
  window.addEventListener('beforeunload', persistNow);
})();
