/**
 * commands/plugins.ts（E7）：插件宿主在壳层的唯一门面。
 *
 * 口径（产品《里程碑与插件规则》§3.2–3.4）：
 *  - 唯一管理入口 = 设置 → 插件；本模块只做：读开关、首次启用弹权限说明、卸载二次确认、
 *    禁用后的入口显隐与在途状态收口（梦境/文风卡/导出）；
 *  - 禁用 = 入口消失（顶栏按钮 / 手机按钮 / 状态条导出 / 快捷键 / 菜单项）、数据保留；
 *  - 首次启用：宿主返回 needsConfirm → 用现成 confirm 对话框展示权限文案 + 底句，确认后 confirmed:true 再来；
 *  - 内置插件只许禁用不许卸载；卸载只给第三方，二次确认讲人话（"会删掉它自己的设置和记录，你的书稿不受影响"）。
 * 静态口径：工厂闭包（2 空格缩进），无顶层 var；跨模块只经 ctx.commands。<域>。
 */
import { pluginHost } from '../../ui/plugins/host';
import { PLUGIN_IDS } from '../../ui/plugins/registry';
import { permissionPromptText } from '../../ui/plugins/manifest';

export function createPluginsCommands(ctx: any, _deps?: any) {
  const commands = () => ctx.commands as any;

  function isEnabled(id: string): boolean {
    return pluginHost.isEnabled(id);
  }
  function isBlocked(): boolean {
    return pluginHost.isBlocked();
  }
  function list(): any[] {
    return pluginHost.list();
  }
  function getSnapshot(): any {
    return pluginHost.getSnapshot();
  }
  function subscribe(listener: () => void): () => void {
    return pluginHost.subscribe(listener);
  }

  function setHiddenById(id: string, hidden: boolean): void {
    if (typeof document === 'undefined') return;
    var el = document.getElementById(id);
    if (el) el.hidden = hidden;
  }

  /** 顶部/手机入口显隐：梦境（顶栏 + 手机 ✦）、导出（顶栏两处 + 状态条导出）。 */
  function applyEntryVisibility(): void {
    if (typeof document === 'undefined') return;
    var dreamOn = pluginHost.isEnabled(PLUGIN_IDS.dream);
    var exportOn = pluginHost.isEnabled(PLUGIN_IDS.export);
    setHiddenById('btnDream', !dreamOn);
    setHiddenById('mDreamBtn', !dreamOn);
    setHiddenById('btnExport', !exportOn);
    setHiddenById('btnExportM', !exportOn);
    setHiddenById('sbExport', !exportOn);
  }

  /** 开关变化后的即时收口：禁用时关掉开着的面板（取消在途），并重算浮标遮挡。 */
  function afterChange(id: string, enabled: boolean, wasEnabled: boolean): void {
    applyEntryVisibility();
    if (!enabled && wasEnabled) {
      var c = commands();
      if (id === PLUGIN_IDS.dream && c.dream && c.dream.isOpen() && c.dream.isOpen()) {
        c.dream.closeDream();
      }
      if (id === PLUGIN_IDS.styleCard && c.drawer && c.drawer.isStyleOpen && c.drawer.isStyleOpen()) {
        c.drawer.closeStylePanel();
      }
      if (id === PLUGIN_IDS.export && c.system && c.system.exportDlg && c.system.exportDlg.isOpen()) {
        c.system.closeExport();
      }
    }
    if (commands().ghost && commands().ghost.updateGhostPill) commands().ghost.updateGhostPill();
  }

  function findItem(id: string): any {
    var items = pluginHost.list();
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it && it.id === id) return it;
    }
    return null;
  }

  /**
   * 禁用前检查「未保存状态」（产品 §3.2 细则）：有就先弹确认，用户点头再关。
   *  - 梦境：开着且已选过步骤（history.length > 0，暂存稿未合并）→ 说清「这次没合并的 N 步会丢掉，正文一个字不动」；
   *  - 其余插件：本轮无独立的未保存态（导出/文风卡/主题都是即时生效、无暂存），直接关。
   * 返回 '' = 无未保存状态；返回非空 = 需要确认的说明文案。
   */
  function unsavedWarning(id: string): string {
    var c = commands();
    if (id === PLUGIN_IDS.dream && c.dream && c.dream.isOpen && c.dream.isOpen()) {
      var d = c.dream.getDream ? c.dream.getDream() : null;
      var n = (d && d.history && d.history.length) || 0;
      if (n > 0) {
        return '这次梦境有 ' + n + ' 步还没合并，关掉后暂存稿会丢掉；正文一个字不动，之后可以重新进梦境再选。';
      }
      return '正在梦境里，关掉后这次没选完的步骤会丢掉；正文一个字不动。';
    }
    return '';
  }

  /** 设置页开关回调：enabled=true 且首次启用 → 弹权限说明；enabled=false 且有未保存状态 → 弹确认；确认后再落地。 */
  function setEnabled(id: string, enabled: boolean, opts?: { confirmed?: boolean }): any {
    var was = pluginHost.isEnabled(id);
    if (enabled && was) return { ok: true };
    if (!enabled && was && !(opts && opts.confirmed)) {
      var warn = unsavedWarning(id);
      if (warn) {
        var wItem = findItem(id);
        var wName = wItem ? wItem.name : id;
        if (commands().system && commands().system.openConfirmDlg) {
          commands().system.openConfirmDlg('关闭「' + wName + '」？', warn, function () {
            var rw = pluginHost.setEnabled(id, false, { confirmed: true });
            if (rw && rw.ok) afterChange(id, false, was);
          });
          return { ok: false, needsConfirm: true, reason: 'needs-confirm', manifest: wItem };
        }
      }
    }
    if (enabled && pluginHost.needsPrompt(id) && !(opts && opts.confirmed)) {
      var item = findItem(id);
      var name = item ? item.name : id;
      var text = item ? permissionPromptText(item) : '';
      if (commands().system && commands().system.openConfirmDlg) {
        commands().system.openConfirmDlg('启用「' + name + '」', text, function () {
          var r = pluginHost.setEnabled(id, true, { confirmed: true });
          if (r && r.ok) afterChange(id, true, was);
        });
        return { ok: false, needsConfirm: true, reason: 'needs-confirm', manifest: item };
      }
    }
    var res = pluginHost.setEnabled(id, enabled, opts);
    if (res && res.ok) afterChange(id, enabled, was);
    return res;
  }

  /** 卸载（仅第三方）：先二次确认，讲人话列出删什么；内置拒绝。 */
  function uninstall(id: string): any {
    var item = findItem(id);
    if (!item) return { ok: false, reason: 'unknown' };
    if (item.builtin) return { ok: false, reason: 'builtin' };
    if (commands().system && commands().system.openConfirmDlg) {
      commands().system.openConfirmDlg(
        '卸载「' + item.name + '」？',
        '会删掉它自己的设置和记录，你的书稿不受影响。',
        function () {
          var r = pluginHost.uninstall(id);
          if (r && r.ok) {
            applyEntryVisibility();
            if (commands().ghost && commands().ghost.updateGhostPill) commands().ghost.updateGhostPill();
          }
        }
      );
      return { ok: true, needsConfirm: true };
    }
    var res = pluginHost.uninstall(id);
    if (res && res.ok) applyEntryVisibility();
    return res;
  }

  // 启动即对齐一次入口显隐；之后宿主每次发布（注册/启停/卸载）都跟着刷。
  applyEntryVisibility();
  pluginHost.subscribe(function () {
    applyEntryVisibility();
    // 宿主被外部直接改开关（不走本门面）时也做同样的即时收口（与 afterChange 幂等）
    if (!pluginHost.isEnabled(PLUGIN_IDS.dream)) {
      var c = commands();
      if (c.dream && c.dream.isOpen && c.dream.isOpen()) c.dream.closeDream();
      if (c.ghost && c.ghost.updateGhostPill) c.ghost.updateGhostPill();
    }
  });

  return {
    isEnabled, isBlocked, list, getSnapshot, subscribe,
    setEnabled, uninstall, applyEntryVisibility,
  };
}
