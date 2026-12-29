/* AI 小说工坊 · 双模式创作工作台（v0.1）· 组合根（Phase 5）
 * 装配顺序：创建 dom/ctx → 建命令模块 → 挂载各岛 → 启动（session）。业务在 shell/commands/*，会话装配在 shell/session.ts。
 */
import { initErrorLog } from './error-log.ts';
import { toast } from '../ui/features/feedback/toast-bridge.ts';
import { mountFeedback } from '../ui/features/feedback/FeedbackIsland.tsx';
import { createLocalStyleCardRepo } from '../data/style-card-store.ts';
import { createLocalWorldEventRepo } from '../data/world-event-store.ts';
import { layerStack } from '../ui/services/layer-stack.ts';
import { createUndoStack } from '../ui/services/undo.ts';
import { mountSettings } from '../ui/features/settings/SettingsIsland.tsx';
import { mountSettingsDialog } from '../ui/features/settings/SettingsModal.tsx';
import { mountXMore } from '../ui/features/xmore/XMoreIsland.tsx';
import { mountExport } from '../ui/features/export/ExportIsland.tsx';
import { mountTrash } from '../ui/features/trash/TrashIsland.tsx';
import { mountLog } from '../ui/features/log/LogIsland.tsx';
import { mountAlerts } from '../ui/features/alerts/AlertsIsland.tsx';
import { mountShelf } from '../ui/features/shelf/ShelfIsland.tsx';
import { setShelf } from '../ui/features/shelf/shelf-store.ts';
import { mountSheet } from '../ui/features/sheet/SheetIsland.tsx';
import { mountMobileDock } from '../ui/features/mobile/MobileDock.tsx';
import { mountDream } from '../ui/features/dream/DreamIsland.tsx';
import { mountChrome } from '../ui/features/chrome/ChromeIsland.tsx';
import { mountEditor } from '../ui/features/editor/EditorIsland.tsx';
import { mountDrawer } from '../ui/features/drawer/DrawerIsland.tsx';
import { getDrawer } from '../ui/features/drawer/drawer-store.ts';
import { P1, P2, P3, Q1, Q2 } from './seed-data.ts';
import { createIdSeq } from './id-seq.ts';
import { createDocCore } from './core/doc-core.ts';
import { createCtx } from './core/ctx.ts';
import { createEditorCommands } from './commands/editor.ts';
import { createDrawerCommands } from './commands/continuation-drawer.ts';
import { createGhostCommands } from './commands/ghost.ts';
import { createDreamCommands } from './commands/dream.ts';
import { createChaptersCommands } from './commands/chapters.ts';
import { createShelfCommands } from './commands/shelf.ts';
import { createSystemCommands } from './commands/system.ts';
import { createPluginsCommands } from './commands/plugins.ts';
import { createWorldCommands } from './commands/world.ts';
import { createShellDom } from './dom.ts';
import { createSessionCommands } from './session.ts';

(function () {
  'use strict';

  initErrorLog(); // 错误日志先就位：后面所有 catch 与设置弹窗里的「错误日志」都依赖它
  var idSeq = createIdSeq();
  var uid = function (p) { return idSeq.next(p); };
  var textLen = function (s) { return Array.from(String(s).replace(/\s/g, '')).length; };
  // 全局反馈层（F1）：toast 走 React 岛；常量仍源 kit/toast.ts，toast 是桥的同名薄壳
  mountFeedback(document.getElementById('reactToast'));

  /* ================= 全局状态 ================= */
  var state = {
    docs: [
      { id: 'd1', title: '第 1 章 雨夜', paras: [{ id: 'p1', text: P1, ai: false }, { id: 'p2', text: P2, ai: false }, { id: 'p3', text: P3, ai: false }] },
      { id: 'd2', title: '第 2 章 钥匙', paras: [{ id: 'p4', text: Q1, ai: false }, { id: 'p5', text: Q2, ai: false }] },
    ],
    activeId: 'd1',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    trash: [], // 章节回收站：删除只是移入这里，可恢复
  };
  var undoStack = createUndoStack();
  // Phase 0 地基：docs / activeId 的唯一写入口（无头核心，零 DOM；state 仍是同一份真源）
  var docCore = createDocCore({ state: state, undoStack: undoStack });

  // DOM / 环境 / 视口 / popstate 桥（shell/dom.ts）
  var dom = createShellDom({
    onMobileSync: function () { if (ctx.commands.ghost) ctx.commands.ghost.updateGhostPill(); },
  });
  var ctx = createCtx({ doc: docCore, env: { isMobile: dom.isMobile, now: Date.now } });

  var activeDoc = function () { return state.docs.filter(function (d) { return d.id === state.activeId; })[0] || null; };
  var docById = function (id) { return state.docs.filter(function (d) { return d.id === id; })[0] || null; };
  // 文风卡仓（E3）：本地实现；键名与读写都在 data/style-card-store.ts，app.js 不写裸串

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

  // 浮层栈：实现见 ui/services/layer-stack.ts（history 记录 / Esc 排序 / popstate）
  function pushLayer(name, closeFn) { layerStack.pushHistory(name, closeFn); }
  function closeLayer(name) { return layerStack.close(name); }

  /* ================= 命令模块装配 =================
   * 跨模块调用只经 ctx.commands.<域>.<fn>()；晚声明句柄经 late getter 在调用时取值。 */
  var savedSel = null, lastAccept = null;
  var host = {
    getSavedSel: function () { return savedSel; }, setSavedSel: function (v) { savedSel = v; },
    getLastAccept: function () { return lastAccept; }, setLastAccept: function (v) { lastAccept = v; },
  };
  var late = {
    get dreamLayer() { return dom.dreamLayer; },
    get exportDlg() { return ctx.commands.system ? ctx.commands.system.exportDlg : undefined; },
    get settingsDlg() { return ctx.commands.system ? ctx.commands.system.settingsDlg : undefined; },
    get trashDlg() { return ctx.commands.system ? ctx.commands.system.trashDlg : undefined; },
    get logDlg() { return ctx.commands.system ? ctx.commands.system.logDlg : undefined; },
    get sheetDlg() { return ctx.commands.chapters ? ctx.commands.chapters.sheetDlg : undefined; },
  };
  var commandsDeps = {
    activeDoc: activeDoc, docById: docById, isMobile: dom.isMobile, now: Date.now, textLen: textLen, uid: uid,
    currentBookId: function () { return ctx.commands.shelf ? ctx.commands.shelf.getCurrentBookId() : ''; },
    docTitle: dom.docTitle, prose: dom.prose, statsEl: dom.statsEl, docListEl: dom.docListEl, mTitle: dom.mTitle,
    editorPane: dom.editorPane, paraFab: dom.paraFab, dockHost: dom.dockHost, sidebar: dom.sidebar, workbench: dom.workbench,
    vp: dom.vp, undoStack: undoStack, styleRepo: styleRepo, styleCardStore: function () { return null; }, bindTap: dom.bindTap,
    state: state, sideScrim: dom.sideScrim, idSeq: idSeq, dreamLayer: dom.dreamLayer, host: host, late: late,
    exportOpts: function () { return state.exportOpts; },
    syncTrashStore: function () { return ctx.commands.system.syncTrashStore(); },
    restoreTrash: function (id) { return ctx.commands.system.restoreTrash(id); },
    syncBodyScrollLock: function () { return ctx.commands.system.syncBodyScrollLock(); },
    pushLayer: pushLayer, closeLayer: closeLayer,
    showSheet: function (opts) { return ctx.commands.chapters.showSheet(opts); },
  };

  ctx.commands.editor = createEditorCommands(ctx, commandsDeps);
  ctx.commands.drawer = createDrawerCommands(ctx, commandsDeps);
  ctx.commands.ghost = createGhostCommands(ctx, commandsDeps);
  ctx.commands.dream = createDreamCommands(ctx, commandsDeps);
  ctx.commands.chapters = createChaptersCommands(ctx, commandsDeps);
  ctx.commands.shelf = createShelfCommands(ctx, commandsDeps);
  ctx.commands.system = createSystemCommands(ctx, commandsDeps);
  ctx.commands.plugins = createPluginsCommands(ctx, commandsDeps);
  // 世界设定（WorldEvent 数据源）：仓储在 data/world-event-store.ts；录入入口在设置弹窗「世界设定」段
  var worldRepo = createLocalWorldEventRepo();
  ctx.commands.world = createWorldCommands(ctx, {
    repo: worldRepo,
    currentBookId: commandsDeps.currentBookId,
    now: function () { return new Date().toISOString(); },
  });

  var session = createSessionCommands(ctx, { state: state, undoStack: undoStack, idSeq: idSeq, activeDoc: activeDoc, host: host, dom: dom, toast: toast, getDrawer: getDrawer });
  session.loadWorkspace();

  // 局部委托：mount actions 的静态字面保持原样（实现仍在命令模块内）
  var restoreBook = function (id) { return ctx.commands.shelf.restoreBook(id); };
  var purgeShelfTrash = function (id) { return ctx.commands.shelf.purgeShelfTrash(id); };
  var emptyShelfTrash = function () { return ctx.commands.shelf.emptyShelfTrash(); };
  var closeStylePanel = function () { return ctx.commands.drawer.closeStylePanel(); };
  session.installTitleInputs();

  /* ================= 各岛挂载（顺序与旧版一致） ================= */
  mountDream(document.getElementById('reactDream'), { actions: {
    setTab: function (tab) { ctx.commands.dream.setTab(tab); }, setView: function (view) { ctx.commands.dream.setView(view); },
    setOriginCollapsed: function (collapsed) { ctx.commands.system.setOriginCollapsed(collapsed); },
    merge: function () { ctx.commands.dream.mergeDream(); }, discard: function () { ctx.commands.dream.discardDream(); },
  } });
  mountChrome(document.getElementById('reactChrome'), { actions: {
    toggleSide: function () { ctx.commands.system.toggleSide(); }, setShelfView: function (view) { ctx.commands.shelf.setShelfView(view); },
  } });

  mountExport(document.getElementById('reactExport'), { host: ctx.commands.system.exportHost });
  mountTrash(document.getElementById('reactTrash'), { host: ctx.commands.system.trashHost, actions: {
    restore: function (id) { ctx.commands.system.restoreTrash(id); }, purge: function (entry) { ctx.commands.system.confirmPurgeTrash(entry); },
    empty: function () { ctx.commands.system.askEmptyTrash(); },
  } });
  mountLog(document.getElementById('reactLog'), { host: ctx.commands.system.logHost, actions: {
    copy: function () { ctx.commands.system.copyLogToClipboard(); }, clear: function () { ctx.commands.system.clearLogByUser(); },
  } });
  mountXMore(document.getElementById('reactXMore'), { host: ctx.commands.ghost.xmoreHost, actions: {
    pick: function (act) {
      var anchorEl = ctx.commands.ghost.getPillAnchor() || ctx.commands.ghost.caretPara();
      if (!anchorEl || !anchorEl.isConnected) { ctx.commands.ghost.closeXMore(true); return; }
      var at = ctx.commands.editor.paraText(anchorEl).length;
      ctx.commands.ghost.closeXMore(false);
      if (act === 'cont2' || act === 'cont3') { ctx.commands.ghost.removeGhost(); ctx.commands.drawer.startContFlow(anchorEl, act === 'cont3' ? 3 : 2); return; }
      if (act === 'style') { ctx.commands.drawer.openStylePanel(anchorEl, at); }
    },
  } });
  mountAlerts(document.getElementById('reactAlerts'), { host: ctx.commands.system.alertsHost, actions: {
    inputOk: function (value) { ctx.commands.system.commitInputAlert(value); }, confirmOk: function () { ctx.commands.system.commitConfirmAlert(); },
    updatePrimary: function () { ctx.commands.system.applyUpdate(); },
    trashRestore: function (id) { restoreBook(id); }, trashPurge: function (id) { purgeShelfTrash(id); }, trashEmpty: function () { emptyShelfTrash(); },
  } });

  mountSheet(document.getElementById('reactSheet'), { host: ctx.commands.chapters.sheetHost, actions: {
    pick: function (index) { ctx.commands.chapters.pickSheetItem(index); },
  } });
  mountMobileDock(document.getElementById('reactDock'));
  mountEditor(document.getElementById('reactEditor'), { host: ctx.commands.editor.selHost, actions: {
    act: function (act) { ctx.commands.editor.doSelAct(act); }, dismiss: function () { ctx.commands.editor.clearSelection(); ctx.commands.editor.hideToolbar(); },
    openSettings: function () { ctx.commands.system.openSettings(); },
    ghostMain: function () { ctx.commands.ghost.onGhostMain(); }, ghostMoreDown: function () { ctx.commands.ghost.onGhostMoreDown(); },
    ghostMoreClick: function () { ctx.commands.ghost.onGhostMoreClick(); }, ghostBar: function (act) { ctx.commands.ghost.onGhostBar(act); },
  } });
  mountDrawer(document.getElementById('reactDrawer'), { host: ctx.commands.drawer.candHost, actions: {
    close: function () { ctx.commands.drawer.closeDrawer(); },
    apply: function () { ctx.commands.drawer.applyCandidate(); },
    candPick: function (index) { ctx.commands.drawer.pickCand(index); },
    styleClose: function () { closeStylePanel(); },
    styleWriteFirst: function () {
      var el = ctx.commands.drawer.getStylePanelAnchorEl();
      closeStylePanel();
      ctx.commands.editor.hideToolbar();
      try { dom.prose.focus(); } catch (e) {}
      if (el && el.isConnected) ctx.commands.editor.placeCaretEnd(el);
    },
    styleRetry: function () { ctx.commands.drawer.styleRetry(); },
    styleSwitchLayer: function (layer) { ctx.commands.drawer.styleSwitchLayer(layer); },
    styleToggleRule: function (ruleId, enabled) { ctx.commands.drawer.styleToggleRule(ruleId, enabled); },
    styleApplyDraft: function () { ctx.commands.drawer.styleApplyDraft(); },
    styleResetDraft: function () { ctx.commands.drawer.styleResetRule(); },
    styleDismissDraft: function () { ctx.commands.drawer.styleDismissRule(); },
  } });

  // 设置 / 主题 / 字号 / 导出排版接线
  session.installSettings();
  mountSettings(document.getElementById('reactSettings'));
  mountSettingsDialog(document.getElementById('reactSettingsModal'), { host: ctx.commands.system.settingsHost, actions: {
    openLog: function () { ctx.commands.system.openLog(); },
    setPluginEnabled: function (id, enabled, opts) { return ctx.commands.plugins.setEnabled(id, enabled, opts); },
    uninstallPlugin: function (id) { return ctx.commands.plugins.uninstall(id); },
    addWorldEvent: function (draft) { return ctx.commands.world.addEvent(draft); },
    refreshWorld: function () { return ctx.commands.world.refresh(); },
  } });

  // 会话事件（键盘 / 标题回车 / 手机壳层 / 视口 / 启动监听）
  session.install();
  // 原文栏 / 侧栏折叠态启动应用
  ctx.commands.system.initCollapsed();

  // 书架岛接线（F9；业务在 commands/shelf.ts）
  mountShelf(document.getElementById('reactShelf'), {
    host: ctx.commands.shelf.shelfHost,
    actions: {
      toggleShelf: function () { ctx.commands.shelf.toggleShelf(); },
      openBook: function (id) { ctx.commands.shelf.openBook(id); },
      newBook: function () { ctx.commands.shelf.askNewBook(); },
      openShelfTrash: function () { ctx.commands.shelf.openShelfTrashDlg(); },
      checkUpdate: function () { ctx.commands.system.checkUpdate(); },
      openExport: function () { ctx.commands.system.openExport(); },
      cardMenuOpen: function (id) { ctx.commands.shelf.openCardMenu(id); },
      cardMenuClose: function () { ctx.commands.shelf.closeCardMenu(); },
      cardMenuPick: function (op, id) { ctx.commands.shelf.closeCardMenu(); ctx.commands.shelf.doBookOp(op, id); },
      bookOp: function (op, id) { ctx.commands.shelf.doBookOp(op, id); },
      pickBook: function (id) { ctx.commands.shelf.pickBook(id); },
      pickerMore: function () { ctx.commands.shelf.pickerMore(); },
    },
    pickerMark: function () { ctx.commands.shelf.pickerMark(); },
    pickerToggle: function () { ctx.commands.shelf.pickerToggle(); },
  });

  /* ================= 启动 ================= */
  session.boot();
})();
