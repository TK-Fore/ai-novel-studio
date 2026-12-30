/**
 * commands/system.ts（Phase 4）：浮层/对话框/回收站/日志/设置/更新/折叠 —— 原 app.js 476–746 + 795–827 + 959–983 + 1404–1470 段。
 *
 * 形态：createSystemCommands(ctx, deps) → 工厂闭包。
 * - 各 DialogHost handle（settingsDlg / exportDlg / trashDlg / logDlg / alertsHost）真源在这里；
 *   ghost.ts 的 currentBlocked 经 deps.late 的 getter 取（app.js 转代理到本模块）。
 * - 跨模块调用只经 ctx.commands.<域>.<fn>()（editor / chapters / ghost / shelf / dream）。
 * 静态断言字面（e2-kit：onOpenChange(open, reason) / syncBodyScrollLock 切片 / openExport→$('#btnExport')；
 * e6-f12：settingsHost/settingsDlg / exportDlg.isOpen() || settingsDlg.isOpen()；e6-f8：LS_ORIGIN/LS_SIDE）保持原样。
 */
import { createReactDialogHost } from '../../ui/kit/react';
import { layerStack } from '../../ui/services/layer-stack';
import { STORAGE_KEYS } from '../../ui/services/persist';
import { setDream } from '../../ui/features/dream/dream-store';
import { setChrome } from '../../ui/features/chrome/chrome-store';
import { setExportSource } from '../../ui/features/export/export-store';
import { setTrash } from '../../ui/features/trash/trash-store';
import { setLog } from '../../ui/features/log/log-store';
import { copyLogText } from '../../ui/features/log/log-actions';
import { setConfirmAlert, setInputAlert, setShelfTrashAlert, setUpdateAlert } from '../../ui/features/alerts/alert-store';
import { setShelf } from '../../ui/features/shelf/shelf-store';
import { restoreTrashEntry, purgeTrashEntry, clearTrash } from '../trash';
import { createUpdater, describeState } from '../app-updater';
import { getErrorLog, getErrorLogText, clearErrorLog } from '../error-log';
import { toast } from '../../ui/features/feedback/toast-bridge';

export interface SystemDeps {
  state: any;
  undoStack: any;
  idSeq: any;
  workbench: any;
  dreamLayer: any;
  activeDoc(): any;
}

export function createSystemCommands(ctx: any, deps: SystemDeps) {
  const { state, undoStack, idSeq, workbench, dreamLayer, activeDoc } = deps;
  const commands = () => ctx.commands as any;
  const $ = (s: string, r?: any): any => (r || document).querySelector(s);

  /* ================= 弹层滚动锁统一收口 =================
   * 弹窗 / 梦境层的滚动锁：任一浮层可见就锁 body 滚动，全部不可见才解锁。 */
  function syncBodyScrollLock() {
    var locked = (dreamLayer && !dreamLayer.hidden) || settingsDlg.isOpen() || exportDlg.isOpen() || trashDlg.isOpen() || logDlg.isOpen();
    document.body.style.overflow = locked ? 'hidden' : '';
  }

  /* ================= 设置弹层（F12） ================= */
  var settingsHost = createReactDialogHost(layerStack);
  var settingsDlg = settingsHost.register({
    id: 'settings',
    layer: 'settings',
    onOpenChange: function (open, reason) {
      void reason;
      syncBodyScrollLock();
      if (!open) {
        commands().ghost.updateGhostPill();
        // 设置弹窗里录完「世界设定」事件后关窗：总览 / 资料抽屉开着就顺带重读，别让人再手动刷新
        if (commands().overview && commands().overview.isOpen && commands().overview.isOpen()) void commands().overview.refresh();
        if (commands().reference && commands().reference.refresh) void commands().reference.refresh();
      }
    },
  });

  /* ================= 导出（F3） ================= */
  var exportHost = createReactDialogHost(layerStack);
  var exportDlg = exportHost.register({
    id: 'export',
    layer: 'export',
    // 开/关通知：reason='layer' = 用户按 Esc / 返回键关的（E3 记账与埋点靠这个区分）
    onOpenChange: function (open, reason) {
      void reason;
      syncBodyScrollLock();
      if (!open) commands().ghost.updateGhostPill();
    },
  });

  function openExport() {
    if (ctx.commands.plugins && !ctx.commands.plugins.isEnabled('plugin-export')) return;
    if (exportDlg.isOpen()) return;
    commands().editor.syncActiveFromDom();
    var doc = activeDoc();
    if (doc) {
      // 源快照：标题 + skipEmpty 过滤**之前**的段落（空段归一为 ''，与旧 allParas 逐字一致）。
      setExportSource({
        title: doc.title || '',
        paras: doc.paras.map(function (p: any) { return p.text.trim() === '' ? '' : p.text; }),
      });
    }
    if (!exportDlg.open()) return;
    commands().ghost.updateGhostPill();
  }
  /** fromPop=true 表示「外部（layerStack.closeTop）已经摘了栈」——只关 DOM，不再回摘。 */
  function closeExport(fromPop?: any) {
    if (fromPop) { exportDlg.closeFromLayer(); return; }
    exportDlg.close();
  }
  $('#btnExport').addEventListener('click', openExport);
  $('#btnExportM').addEventListener('click', openExport);

  /* ================= 回收站（F4） ================= */
  var trashCountEl = $('#trashCount');
  var trashHost = createReactDialogHost(layerStack);
  var trashDlg = trashHost.register({
    id: 'trash',
    layer: 'trash',
    onOpenChange: function (open, reason) {
      void reason;
      syncBodyScrollLock();
      if (!open) commands().ghost.updateGhostPill();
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
    commands().ghost.updateGhostPill();
  }
  /** fromPop=true 表示「外部（layerStack.closeTop）已经摘了栈」——只关，不再回摘。 */
  function closeTrash(fromPop?: any) {
    if (fromPop) { trashDlg.closeFromLayer(); return; }
    trashDlg.close();
  }
  function confirmPurgeTrash(entry: any) {
    commands().chapters.showSheet({
      title: '彻底删除「' + (entry.title || '无题') + '」？',
      items: [
        { label: '取消', onPick: function () {} },
        { label: '彻底删除', sub: '删除后无法恢复', danger: true, onPick: function () { purgeTrash(entry.id); } }
      ]
    });
  }
  function purgeTrash(id: any) {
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
    commands().chapters.showSheet({
      title: '清空回收站？',
      items: [
        { label: '取消', onPick: function () {} },
        { label: '彻底删除 ' + n + ' 章', sub: '删除后无法恢复', danger: true, onPick: function () { emptyTrash(); } }
      ]
    });
  }
  function restoreTrash(id: any) {
    commands().editor.syncActiveFromDom(); // 先把当前章节里未落盘的编辑收回 state，避免切章丢失
    var res: any = restoreTrashEntry(state.docs, state.trash, id, idSeq);
    if (!res.entry) return;
    if (commands().dream.isOpen()) commands().dream.closeDream();
    state.trash = res.trash;
    ctx.doc.replaceDocs(res.docs, res.entry.id);
    undoStack.clear();
    commands().chapters.renderDocList();
    commands().editor.renderEditor();
    syncTrashStore();
    if (trashDlg.isOpen()) closeTrash();
    toast('已恢复「' + (res.entry.title || '无题') + '」');
  }
  if ($('#btnTrash')) $('#btnTrash').addEventListener('click', function () { commands().chapters.closeSide(); openTrash(); });

  /* ================= 错误日志（F4） ================= */
  var logHost = createReactDialogHost(layerStack);
  var logDlg = logHost.register({
    id: 'log',
    layer: 'log',
    onOpenChange: function (open, reason) {
      void reason;
      syncBodyScrollLock();
      if (!open) commands().ghost.updateGhostPill();
    },
  });

  /** 快照推给岛（设置面板的 #logCount 也订阅同一份快照）。旧 renderLogUi 的剩余职责。 */
  function syncLogStore() {
    setLog(getErrorLog() as any);
  }

  function openLog() {
    if (logDlg.isOpen()) return;
    syncLogStore();
    if (!logDlg.open()) return;
    commands().ghost.updateGhostPill();
  }
  /** fromPop=true 表示「外部（layerStack.closeTop）已经摘了栈」——只关，不再回摘。 */
  function closeLog(fromPop?: any) {
    if (fromPop) { logDlg.closeFromLayer(); return; }
    logDlg.close();
  }
  function clearLogByUser() {
    if (getErrorLog().length === 0) return;
    commands().chapters.showSheet({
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

  /* ================= 对话框（F5，#12 AlertDialog ×4） =================
   * 四个对话框（输入 / 确认 / 书架回收站 / 软件更新）共用一个 alertsHost（都不给 layer，不进 layerStack）。 */
  var alertsHost = createReactDialogHost(layerStack);
  var inputAlertCb: any = null, confirmAlertCb: any = null;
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

  /* ---- 输入 / 确认对话框：这里只留回调与开合 ---- */
  function openInputDlg(title: any, desc: any, value: any, cb: any) {
    inputAlertCb = cb;
    setInputAlert({ title: title, desc: desc, value: value || '' });
    inputAlert.open();
  }
  /** 岛里点确定 / Enter（value 已 trim 非空）→ 关对话框再执行回调（旧 commitInputDlg 的顺序）。 */
  function commitInputAlert(value: any) {
    var cb = inputAlertCb;
    inputAlert.close();
    if (cb) cb(value);
  }
  function openConfirmDlg(title: any, desc: any, cb: any) {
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
  function openShelfTrashDlg() { commands().shelf.syncShelfTrashStore(); shelfTrashAlert.open(); }

  /* ================= 设置（F2/F12） ================= */
  function openSettings() {
    if (settingsDlg.isOpen()) return;
    syncLogStore();
    if (commands().world && commands().world.refresh) void commands().world.refresh();
    if (!settingsDlg.open()) return;
    commands().ghost.updateGhostPill();
  }
  $('#settingsBtn').addEventListener('click', openSettings);
  /** 打开设置并定位到「世界设定」段（设定总览/资料抽屉空态里的「去设置 → 世界设定」按钮）。 */
  function openSettingsSection(section: string): void {
    openSettings();
    if (!settingsDlg.isOpen()) return;
    var sel = section === 'world' ? '#worldEventSection' : '';
    if (!sel) return;
    var scroll = function () {
      var el = $(sel);
      if (el && typeof el.scrollIntoView === 'function') {
        try { el.scrollIntoView({ block: 'start' }); } catch (e) {}
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scroll);
    else setTimeout(scroll, 0);
  }


  /* ================= 版本 / 更新（tauri-plugin-updater，见 shell/app-updater.ts） ================= */
  var updater = createUpdater({ onChange: paintUpdate });
  /** 把更新状态映射到状态条 + 更新弹层快照（updater 每次状态变化都会调过来）。 */
  function paintUpdate(st: any) {
    var view = describeState(st);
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
    Promise.resolve(updater.check()).then(function (state: any) {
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
      Promise.resolve(updater.check()).then(function (state: any) {
        if (state.kind === 'error') toast('检查更新失败，点击「重试」再试一次');
      });
      return;
    }
    if (action === 'install') {
      Promise.resolve(updater.install()).then(function (state: any) {
        if (state.kind === 'error') toast('更新失败：' + state.message);
      });
      return;
    }
    closeUpdateDlg();
  }

  /* ================= 梦境原文栏收起（大屏：原文在左，可收起，让暂存稿居中占满） ================= */
  var LS_ORIGIN = STORAGE_KEYS.originCollapsed;
  var originCollapsed = false;
  try { originCollapsed = localStorage.getItem(LS_ORIGIN) === '1'; } catch (e) {}
  function applyOriginCollapsed(v: any) {
    originCollapsed = !!v;
    setDream({ originCollapsed: originCollapsed });
  }
  function setOriginCollapsed(collapsed: any) {
    applyOriginCollapsed(collapsed);
    try { localStorage.setItem(LS_ORIGIN, collapsed ? '1' : '0'); } catch (e) {}
  }

  /* ================= 桌面侧栏收起（≥1024） ================= */
  var LS_SIDE = STORAGE_KEYS.sidebarCollapsed;
  var sideCollapsed = false;
  try { sideCollapsed = localStorage.getItem(LS_SIDE) === '1'; } catch (e) {}
  function applySideCollapsed(v: any) {
    sideCollapsed = !!v;
    workbench.classList.toggle('side-collapsed', sideCollapsed);
    setChrome({ sideCollapsed: sideCollapsed });
  }
  function toggleSide() {
    applySideCollapsed(!sideCollapsed);
    try { localStorage.setItem(LS_SIDE, sideCollapsed ? '1' : '0'); } catch (e) {}
  }
  /** 启动时应用两份折叠态（原 app.js 在装配完成后才调，顺序保持不变）。 */
  function initCollapsed() {
    applyOriginCollapsed(originCollapsed);
    applySideCollapsed(sideCollapsed);
  }

  /* ================= 全局键盘用的两个小判定（原 app.js 内联条件） ================= */
  function exportOrSettingsOpen() {
    if (exportDlg.isOpen() || settingsDlg.isOpen()) return;
    return false;
  }
  function toggleExport() {
    if (!exportDlg.isOpen()) openExport(); else closeExport();
  }

  return {
    syncBodyScrollLock,
    settingsHost, settingsDlg,
    exportHost, exportDlg, openExport, closeExport,
    trashHost, trashDlg, syncTrashStore, openTrash, closeTrash, confirmPurgeTrash, purgeTrash, emptyTrash, askEmptyTrash, restoreTrash,
    logHost, logDlg, syncLogStore, openLog, closeLog, clearLogByUser, copyLogToClipboard,
    alertsHost, inputAlert, confirmAlert, shelfTrashAlert, updateAlert,
    openInputDlg, commitInputAlert, openConfirmDlg, commitConfirmAlert, openShelfTrashDlg,
    openSettings, openSettingsSection,
    updater, paintUpdate, openUpdateDlg, closeUpdateDlg, paintVersion, checkUpdate, applyUpdate,
    applyOriginCollapsed, setOriginCollapsed, applySideCollapsed, toggleSide, initCollapsed,
    exportOrSettingsOpen, toggleExport,
  };
}
