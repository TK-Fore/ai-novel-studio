/* AI 小说工坊 · 双模式创作工作台（v0.1）· 组合根（Phase 5）
 * 装配顺序：创建 dom/ctx → 建命令模块 → 挂载各岛 → 启动（session）。业务在 shell/commands/*，会话装配在 shell/session.ts。
 * 功能注册表（哪个命令挂 ctx.commands.<域>、哪个岛挂到哪个 #reactXxx、actions 回注哪个命令）见 shell/registry.js。
 */
import { initErrorLog } from './error-log.ts';
import { toast } from '../ui/features/feedback/toast-bridge.ts';
import { mountFeedback } from '../ui/features/feedback/FeedbackIsland.tsx';
import { createLocalStyleCardRepo } from '../data/style-card-store.ts';
import { layerStack } from '../ui/services/layer-stack.ts';
import { createUndoStack } from '../ui/services/undo.ts';
import { getDrawer } from '../ui/features/drawer/drawer-store.ts';
import { P1, P2, P3, Q1, Q2 } from './seed-data.ts';
import { createIdSeq } from './id-seq.ts';
import { createDocCore } from './core/doc-core.ts';
import { createCtx } from './core/ctx.ts';
import { createShellDom } from './dom.ts';
import { createShellRegistry } from './registry.js';
import { createSessionCommands } from './session.ts';
import { mountShellV2 } from './v2/mount.ts';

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
    activeBranchId: 'main', // v3：当前工作集所在分枝（切枝后记住；缺省主线）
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

  // 功能注册表（shell/registry.js）：COMMAND_ROWS → ctx.commands.<域>；ISLAND_ROWS → 各岛挂载
  var registry = createShellRegistry({ ctx: ctx, dom: dom, commandsDeps: commandsDeps });
  registry.registerCommands();

  var session = createSessionCommands(ctx, { state: state, undoStack: undoStack, idSeq: idSeq, activeDoc: activeDoc, host: host, dom: dom, toast: toast, getDrawer: getDrawer });
  session.loadWorkspace();
  session.installTitleInputs();

  /* ================= 各岛挂载（时机与旧版一致） ================= */
  registry.mountIslands();          // 载档后：Dream → Chrome → Export → Trash → Log → XMore → Alerts → Sheet → Dock → Editor → Drawer

  // 设置 / 主题 / 字号 / 导出排版接线
  session.installSettings();
  registry.mountSettings();         // reactSettings + reactSettingsModal

  // 会话事件（键盘 / 标题回车 / 手机壳层 / 视口 / 启动监听）
  session.install();
  // 原文栏 / 侧栏折叠态启动应用
  ctx.commands.system.initCollapsed();

  // 书架岛接线（F9；业务在 commands/shelf.ts）
  registry.mountShelf();            // reactShelf

  /* ================= 启动 ================= */
  session.boot();

  // v1.1 壳层 v2（FR-07~11）：增量叠加顶栏/图标轨/侧栏插槽/抽屉/状态栏与新书引导
  var v2Shell = mountShellV2(ctx);
  if (v2Shell) window.__v2Shell = v2Shell;
})();
