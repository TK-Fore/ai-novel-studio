/* shell/registry.js（可读性优化 #1）：组合根的「功能注册表」—— 每个功能/岛一行。
 *
 * 为什么单独一个文件：app.js 只保留「启动顺序」（建 ctx → 存命令 → 载档 → 挂岛 → 装会话 → boot）；
 * 具体哪个命令工厂挂到 ctx.commands.<域>、哪个岛 mount 到哪个 #reactXxx、actions 回注到哪个
 * ctx.commands.<域>.<fn>，全部集中在下面两张表里 —— 新增一个功能只加一行 + 一个 import。
 *
 * 两张表：
 *   COMMAND_ROWS：{ key, setup } —— setup 里一行 `ctx.commands.<key> = 工厂(ctx, deps)`
 *   ISLAND_ROWS ：{ id, when, mount } —— mount 里一行 `mountX(document.getElementById('reactX'), { … })`
 *                 when（挂载时机，由 app.js 的启动顺序决定）：
 *                   'main'（默认：载档后、installSettings 前）/ 'settings'（installSettings 后）/
 *                   'shelf'（install 之后、boot 之前）
 *
 * 静态断言口径：本文件已纳入 e2-source.ts 的 shellFileSources()（app.js 之后）；
 * mount/actions 的字面写法与旧 app.js 逐字一致（13 个测试文件的接线断言不必改）。
 */
import { mountExport } from '../ui/features/export/ExportIsland.tsx';
import { mountTrash } from '../ui/features/trash/TrashIsland.tsx';
import { mountLog } from '../ui/features/log/LogIsland.tsx';
import { mountXMore } from '../ui/features/xmore/XMoreIsland.tsx';
import { mountAlerts } from '../ui/features/alerts/AlertsIsland.tsx';
import { mountSheet } from '../ui/features/sheet/SheetIsland.tsx';
import { mountMobileDock } from '../ui/features/mobile/MobileDock.tsx';
import { mountDream } from '../ui/features/dream/DreamIsland.tsx';
import { mountChrome } from '../ui/features/chrome/ChromeIsland.tsx';
import { mountEditor } from '../ui/features/editor/EditorIsland.tsx';
import { mountDrawer } from '../ui/features/drawer/DrawerIsland.tsx';
import { mountSettings } from '../ui/features/settings/SettingsIsland.tsx';
import { mountSettingsDialog } from '../ui/features/settings/SettingsModal.tsx';
import { mountShelf } from '../ui/features/shelf/ShelfIsland.tsx';
// 保留：e6-f9-shelf 的 import 字面断言（`app.js 不直接 import 书架组件内部实现`）读聚合源，拆表后这行必须留在这里
import { setShelf } from '../ui/features/shelf/shelf-store.ts';
import { createLocalWorldEventRepo } from '../data/world-event-store.ts';
import { createEditorCommands } from './commands/editor.ts';
import { createDrawerCommands } from './commands/continuation-drawer.ts';
import { createGhostCommands } from './commands/ghost.ts';
import { createDreamCommands } from './commands/dream.ts';
import { createChaptersCommands } from './commands/chapters.ts';
import { createShelfCommands } from './commands/shelf.ts';
import { createSystemCommands } from './commands/system.ts';
import { createPluginsCommands } from './commands/plugins.ts';
import { createWorldCommands } from './commands/world.ts';
import { createOverviewCommands } from './commands/overview.ts';
import { createReferenceCommands } from './commands/reference.ts';
import { mountSettingsOverview } from '../ui/features/settings-overview/SettingsOverviewIsland.tsx';
import { mountReference } from '../ui/features/reference/ReferenceIsland.tsx';
import { createWorldtreeCommands } from './commands/worldtree.ts';
import { mountWorldtree } from '../ui/features/worldtree/WorldTreeIsland.tsx';
import { createWorldTreeRepo } from '../data/world-tree-store.ts';
import { createMapCommands } from './commands/map.ts';
import { mountMap } from '../ui/features/map/MapIsland.tsx';
import { createLocalMapRepo } from '../data/map-store.ts';
import { createOutlineCommands } from './commands/outline.ts';
import { mountOutline } from '../ui/features/outline/OutlineIsland.tsx';
import { createBindNodeCommands } from './commands/bind-node.ts';
import { createInferenceCommands } from './commands/inference.ts';

export function createShellRegistry(deps) {
  var ctx = deps.ctx;
  var dom = deps.dom;
  var commandsDeps = deps.commandsDeps;

  // 局部委托：mount actions 的静态字面保持原样（实现仍在命令模块内）
  var restoreBook = function (id) { return ctx.commands.shelf.restoreBook(id); };
  var purgeShelfTrash = function (id) { return ctx.commands.shelf.purgeShelfTrash(id); };
  var emptyShelfTrash = function () { return ctx.commands.shelf.emptyShelfTrash(); };
  var closeStylePanel = function () { return ctx.commands.drawer.closeStylePanel(); };

  /* ================= 命令模块表（每域一行）：ctx.commands.<域> = 工厂(ctx, deps) ================= */
  var worldRepo = createLocalWorldEventRepo(); // 世界设定（WorldEvent 数据源）：仓储在 data/world-event-store.ts
  var worldTreeRepo = createWorldTreeRepo(); // T3 世界树（TreeBranch/TreeNode 数据源）：桌面走 SQLite（IPC），浏览器走 localStorage（data/world-tree-store.ts）
  var mapRepo = createLocalMapRepo(); // T4 世界地图（MapDef 数据源）：data/map-store.ts
  var COMMAND_ROWS = [
    { key: 'editor', setup: function () { ctx.commands.editor = createEditorCommands(ctx, commandsDeps); } },
    { key: 'drawer', setup: function () { ctx.commands.drawer = createDrawerCommands(ctx, commandsDeps); } },
    { key: 'ghost', setup: function () { ctx.commands.ghost = createGhostCommands(ctx, commandsDeps); } },
    { key: 'dream', setup: function () { ctx.commands.dream = createDreamCommands(ctx, commandsDeps); } },
    { key: 'chapters', setup: function () { ctx.commands.chapters = createChaptersCommands(ctx, commandsDeps); } },
    { key: 'shelf', setup: function () { ctx.commands.shelf = createShelfCommands(ctx, commandsDeps); } },
    { key: 'system', setup: function () { ctx.commands.system = createSystemCommands(ctx, commandsDeps); } },
    { key: 'plugins', setup: function () { ctx.commands.plugins = createPluginsCommands(ctx, commandsDeps); } },
    // 世界设定的 deps 带 repo / now；录入入口在设置弹窗「世界设定」段（见 ISLAND_ROWS 的 reactSettingsModal）
    { key: 'world', setup: function () { ctx.commands.world = createWorldCommands(ctx, { repo: worldRepo, currentBookId: commandsDeps.currentBookId, now: function () { return new Date().toISOString(); } }); } },
    // T1：设定总览（同一份 worldRepo；只读投影）与 ⌘P 资料抽屉（复用 side 层守卫，不新增层）
    { key: 'overview', setup: function () { ctx.commands.overview = createOverviewCommands(ctx, { repo: worldRepo, currentBookId: commandsDeps.currentBookId }); } },
    { key: 'reference', setup: function () { ctx.commands.reference = createReferenceCommands(ctx, { repo: worldRepo, currentBookId: commandsDeps.currentBookId }); } },
    // T3：世界树（xyflow+dagre 只读树；分岔/回滚最小切片）
    { key: 'worldtree', setup: function () { ctx.commands.worldtree = createWorldtreeCommands(ctx, { repo: worldTreeRepo, currentBookId: commandsDeps.currentBookId, now: function () { return new Date().toISOString(); } }); } },
    // T4：世界地图（自研 SVG 画布 + 版式编辑不入世界历史；读 treeRepo 算节点时刻增量）
    { key: 'map', setup: function () { ctx.commands.map = createMapCommands(ctx, { repo: mapRepo, treeRepo: worldTreeRepo, currentBookId: commandsDeps.currentBookId, now: function () { return new Date().toISOString(); } }); } },
    // T5：章纲视图（互斥视图；读同一份 worldTreeRepo；续写到下一节点经抽屉逐节点确认）
    { key: 'outline', setup: function () { ctx.commands.outline = createOutlineCommands(ctx, { repo: worldTreeRepo, currentBookId: commandsDeps.currentBookId }); } },
    // FR-03 / FR-06：章绑节点 + 启用判定 + 无树自由写静默起点
    { key: 'bindNode', setup: function () { ctx.commands.bindNode = createBindNodeCommands(ctx, { repo: worldTreeRepo, currentBookId: commandsDeps.currentBookId }); } },
    // v1.2 FR-13：推演节点形态（AI 出 2–3 个 beat 候选 → 三选一 → 追加 / 分岔并追加 / 不要）
    { key: 'inference', setup: function () { ctx.commands.inference = createInferenceCommands(ctx, { treeRepo: worldTreeRepo, currentBookId: commandsDeps.currentBookId, uid: commandsDeps.uid, nowIso: function () { return new Date().toISOString(); }, activeDoc: commandsDeps.activeDoc }); } },
  ];

  function registerCommands() {
    COMMAND_ROWS.forEach(function (row) { row.setup(); });
  }

  /* ================= 岛挂载表（每岛一行）：mountX(document.getElementById('reactX'), deps) ================= */
  var ISLAND_ROWS = [
    // ---- 载档后立即挂（旧版顺序：Dream → Chrome → Export → Trash → Log → XMore → Alerts → Sheet → Dock → Editor → Drawer） ----
    { id: 'reactDream', when: 'main', mount: function () {
      mountDream(document.getElementById('reactDream'), { actions: {
        setTab: function (tab) { ctx.commands.dream.setTab(tab); }, setView: function (view) { ctx.commands.dream.setView(view); },
        setOriginCollapsed: function (collapsed) { ctx.commands.system.setOriginCollapsed(collapsed); },
        merge: function () { ctx.commands.dream.mergeDream(); }, discard: function () { ctx.commands.dream.discardDream(); },
      } });
    } },
    { id: 'reactChrome', when: 'main', mount: function () {
      mountChrome(document.getElementById('reactChrome'), { actions: {
        toggleSide: function () { ctx.commands.system.toggleSide(); }, setShelfView: function (view) { ctx.commands.shelf.setShelfView(view); },
        setView: function (view) { if (view === 'overview') { ctx.commands.overview.open(); return; } if (view === 'worldtree') { ctx.commands.worldtree.open(); return; } if (view === 'outline') { ctx.commands.outline.open(); return; } ctx.commands.worldtree.close(); ctx.commands.overview.close(); ctx.commands.outline.close(); },
      } });
    } },
    { id: 'reactExport', when: 'main', mount: function () {
      mountExport(document.getElementById('reactExport'), { host: ctx.commands.system.exportHost });
    } },
    { id: 'reactTrash', when: 'main', mount: function () {
      mountTrash(document.getElementById('reactTrash'), { host: ctx.commands.system.trashHost, actions: {
        restore: function (id) { ctx.commands.system.restoreTrash(id); }, purge: function (entry) { ctx.commands.system.confirmPurgeTrash(entry); },
        empty: function () { ctx.commands.system.askEmptyTrash(); },
      } });
    } },
    { id: 'reactLog', when: 'main', mount: function () {
      mountLog(document.getElementById('reactLog'), { host: ctx.commands.system.logHost, actions: {
        copy: function () { ctx.commands.system.copyLogToClipboard(); }, clear: function () { ctx.commands.system.clearLogByUser(); },
      } });
    } },
    { id: 'reactXMore', when: 'main', mount: function () {
      mountXMore(document.getElementById('reactXMore'), { host: ctx.commands.ghost.xmoreHost, actions: {
        pick: function (act) {
          var anchorEl = ctx.commands.ghost.getPillAnchor() || ctx.commands.ghost.caretPara();
          if (!anchorEl || !anchorEl.isConnected) { ctx.commands.ghost.closeXMore(true); return; }
          var at = ctx.commands.editor.paraText(anchorEl).length;
          ctx.commands.ghost.closeXMore(false);
          if (act === 'cont2' || act === 'cont3') { ctx.commands.ghost.removeGhost(); ctx.commands.drawer.startContFlow(anchorEl, act === 'cont3' ? 3 : 2); return; }
          if (act === 'toNext') { ctx.commands.ghost.removeGhost(); ctx.commands.outline.writeToNext(anchorEl); return; }
          if (act === 'style') { ctx.commands.drawer.openStylePanel(anchorEl, at); }
        },
      } });
    } },
    { id: 'reactAlerts', when: 'main', mount: function () {
      mountAlerts(document.getElementById('reactAlerts'), { host: ctx.commands.system.alertsHost, actions: {
        inputOk: function (value) { ctx.commands.system.commitInputAlert(value); }, confirmOk: function () { ctx.commands.system.commitConfirmAlert(); },
        updatePrimary: function () { ctx.commands.system.applyUpdate(); },
        trashRestore: function (id) { restoreBook(id); }, trashPurge: function (id) { purgeShelfTrash(id); }, trashEmpty: function () { emptyShelfTrash(); },
      } });
    } },
    { id: 'reactSheet', when: 'main', mount: function () {
      mountSheet(document.getElementById('reactSheet'), { host: ctx.commands.chapters.sheetHost, actions: {
        pick: function (index) { ctx.commands.chapters.pickSheetItem(index); },
      } });
    } },
    { id: 'reactDock', when: 'main', mount: function () {
      mountMobileDock(document.getElementById('reactDock'));
    } },
    { id: 'reactEditor', when: 'main', mount: function () {
      mountEditor(document.getElementById('reactEditor'), { host: ctx.commands.editor.selHost, actions: {
        act: function (act) { ctx.commands.editor.doSelAct(act); }, dismiss: function () { ctx.commands.editor.clearSelection(); ctx.commands.editor.hideToolbar(); },
        openSettings: function () { ctx.commands.system.openSettings(); },
        ghostMain: function () { ctx.commands.ghost.onGhostMain(); }, ghostMoreDown: function () { ctx.commands.ghost.onGhostMoreDown(); },
        ghostMoreClick: function () { ctx.commands.ghost.onGhostMoreClick(); }, ghostBar: function (act) { ctx.commands.ghost.onGhostBar(act); },
        bindNode: {
          bindCurrent: function () { return ctx.commands.bindNode.bindCurrent(); },
          bindNew: function () { return ctx.commands.bindNode.bindNew(); },
          skipOnce: function () { ctx.commands.bindNode.skipOnce(); },
        },
      } });
    } },
    { id: 'reactOverview', when: 'main', mount: function () {
      mountSettingsOverview(document.getElementById('reactOverview'), { actions: {
        setAt: function (at) { return ctx.commands.overview.setAt(at); }, setGroup: function (group) { ctx.commands.overview.setGroup(group); },
        pickPerson: function (id) { return ctx.commands.overview.pickPerson(id); }, clearFocus: function () { return ctx.commands.overview.clearFocus(); },
        refresh: function () { return ctx.commands.overview.refresh(); },
        jumpToPara: function (name) { return ctx.commands.reference.jumpToPara(name); },
        addPerson: function () { ctx.commands.overview.askAddPerson(); },
        openSettings: function () { ctx.commands.system.openSettingsSection('world'); },
      } });
    } },
    { id: 'reactWorldTree', when: 'main', mount: function () {
      mountWorldtree(document.getElementById('reactWorldTree'), { actions: {
        pickNode: function (id) { return ctx.commands.worldtree.pickNode(id); }, enterNode: function (id) { return ctx.commands.worldtree.enterNode(id); },
        closeMoment: function () { ctx.commands.worldtree.closeMoment(); }, switchBranch: function (id) { return ctx.commands.worldtree.switchBranch(id); },
        forkAt: function (id) { return ctx.commands.worldtree.forkAt(id); }, askFork: function (id) { return ctx.commands.worldtree.askFork(id); },
        confirmFork: function (id, name) { return ctx.commands.worldtree.confirmFork(id, name); }, cancelFork: function () { ctx.commands.worldtree.cancelFork(); },
        toggleCollapse: function (kind) { return ctx.commands.worldtree.toggleCollapse(kind); },
        askRollback: function (id) { ctx.commands.worldtree.askRollback(id); },
        createRoot: function () { return ctx.commands.worldtree.createRoot(); }, jumpToPara: function (id) { return ctx.commands.worldtree.jumpToPara(id); },
        close: function () { ctx.commands.worldtree.close(); }, refresh: function () { return ctx.commands.worldtree.refresh(); },
        openMap: function (id) { return ctx.commands.map.openAt(id); },
        setProgress: function (id, p) { return ctx.commands.worldtree.setProgress(id, p); },
        enterMoment: function (id) { return ctx.commands.worldtree.enterMoment(id); },
        setPage: function (page) { ctx.commands.worldtree.setPage(page); },
        switchToBranch: function (id) { return ctx.commands.worldtree.switchToBranch(id); },
        askRenameBranch: function (id) { ctx.commands.worldtree.askRenameBranch(id); },
        askNoteBranch: function (id) { ctx.commands.worldtree.askNoteBranch(id); },
        archiveBranch: function (id) { return ctx.commands.worldtree.archiveBranch(id); },
        askDiscard: function (id) { ctx.commands.worldtree.askDiscard(id); },
        askDeleteBranch: function (id) { ctx.commands.worldtree.askDeleteBranch(id); },
        newBranch: function () { return ctx.commands.worldtree.newBranch(); },
        enableFromChapters: function () { return ctx.commands.bindNode.createNodesFromChapters(); },
        askDeleteNode: function (id) { return ctx.commands.worldtree.askDeleteNode(id); },
        confirmDeleteNode: function (id, mode) { return ctx.commands.worldtree.doDeleteNode(id, mode); },
        closeDeleteNodeDialog: function () { ctx.commands.worldtree.closeDeleteNodeDialog(); },
        openPendingPanel: function (id) { ctx.commands.worldtree.openPendingPanel(id); },
        closePendingPanel: function () { ctx.commands.worldtree.closePendingPanel(); },
        resolvePending: function (id, action, beat) { return ctx.commands.worldtree.resolvePending(id, action, beat); },
        openChapterDoc: function (id) { return ctx.commands.worldtree.openChapterDoc(id); },
        addChapterToNode: function (id) { return ctx.commands.worldtree.addChapterToNode(id); },
      } });
    } },
    { id: 'reactMap', when: 'main', mount: function () {
      mountMap(document.getElementById('reactMap'), { actions: {
        select: function (kind, id) { ctx.commands.map.select(kind, id); }, clearSelect: function () { ctx.commands.map.clearSelect(); },
        addBlock: function (x, y, w, h, name) { return ctx.commands.map.addBlock(x, y, w, h, name); }, addPlace: function (blockId, x, y, w, h, name) { return ctx.commands.map.addPlace(blockId, x, y, w, h, name); },
        moveBlock: function (id, patch) { return ctx.commands.map.moveBlock(id, patch); }, movePlace: function (id, patch) { return ctx.commands.map.movePlace(id, patch); },
        rename: function (kind, id, name, aliases) { return ctx.commands.map.rename(kind, id, name, aliases); }, remove: function (kind, id) { ctx.commands.map.remove(kind, id); },
        undo: function () { return ctx.commands.map.undo(); }, redo: function () { return ctx.commands.map.redo(); },
        refresh: function () { return ctx.commands.map.refresh(); }, close: function () { ctx.commands.map.close(); },
      } });
    } },
    { id: 'reactOutline', when: 'main', mount: function () {
      mountOutline(document.getElementById('reactOutline'), { actions: {
        refresh: function () { return ctx.commands.outline.refresh(); },
        close: function () { ctx.commands.outline.close(); },
        select: function (id) { ctx.commands.outline.select(id); },
        toggleVolume: function (volumeNo) { ctx.commands.outline.toggleVolume(volumeNo); },
        writeHere: function (id) { return ctx.commands.outline.writeHere(id); },
        writeNext: function () { return ctx.commands.outline.writeToNext(); },
        addAfter: function (id) { ctx.commands.outline.askAddAfter(id); },
        hookAnswer: function (choice, text) { return ctx.commands.outline.answerHook(choice, text); },
      } });
    } },
    { id: 'reactReference', when: 'main', mount: function () {
      mountReference(document.getElementById('reactReference'), { actions: {
        close: function () { ctx.commands.reference.close(); }, setTab: function (tab) { ctx.commands.reference.setTab(tab); },
        pickPerson: function (id) { ctx.commands.reference.pickPerson(id); }, jumpToPara: function (name) { return ctx.commands.reference.jumpToPara(name); },
        addPerson: function () { ctx.commands.overview.askAddPerson(); },
        openSettings: function () { ctx.commands.system.openSettingsSection('world'); },
      } });
    } },
    { id: 'reactDrawer', when: 'main', mount: function () {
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
    } },

    // ---- 设置 / 主题 / 字号 / 导出排版接线：session.installSettings() 之后挂 ----
    { id: 'reactSettings', when: 'settings', mount: function () {
      mountSettings(document.getElementById('reactSettings'));
    } },
    { id: 'reactSettingsModal', when: 'settings', mount: function () {
      mountSettingsDialog(document.getElementById('reactSettingsModal'), { host: ctx.commands.system.settingsHost, actions: {
        openLog: function () { ctx.commands.system.openLog(); },
        setPluginEnabled: function (id, enabled, opts) { return ctx.commands.plugins.setEnabled(id, enabled, opts); },
        uninstallPlugin: function (id) { return ctx.commands.plugins.uninstall(id); },
        addWorldEvent: function (draft) { return ctx.commands.world.addEvent(draft); },
        refreshWorld: function () { return ctx.commands.world.refresh(); },
      } });
    } },

    // ---- 书架岛（F9；业务在 commands/shelf.ts）：session.install() + initCollapsed 之后挂 ----
    { id: 'reactShelf', when: 'shelf', mount: function () {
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
    } },
  ];

  function mountWhen(when) {
    ISLAND_ROWS.forEach(function (row) {
      if ((row.when || 'main') !== when) return;
      row.mount();
    });
  }

  return {
    registerCommands: registerCommands,
    mountIslands: function () { mountWhen('main'); },
    mountSettings: function () { mountWhen('settings'); },
    mountShelf: function () { mountWhen('shelf'); },
  };
}
