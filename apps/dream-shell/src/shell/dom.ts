/**
 * shell/dom.ts（Phase 5）：DOM 引用表 + 环境探针（isMobile / bindTap）+ 视口服务 + popstate 桥。
 * 只在组合根创建一次，经 ctx.dom / commandsDeps / session deps 注入各命令模块与岛。
 * 静态断言字面（e2-services：var vp = viewportSvc.state / syncViewport / manual: true；
 * e2-layer-stack：layerStack.handlePopState）保持原样。
 */
import { layerStack } from '../ui/services/layer-stack';
import { createViewport } from '../ui/services/viewport';

export function createShellDom(opts: { onMobileSync?: () => void } = {}) {
  var $ = function (s: string, r?: any): any { return (r || document).querySelector(s); };
  var prose = $('#prose'), docTitle = $('#docTitle'), statsEl = $('#stats');
  var editorPane = $('#editorPane'), docListEl = $('#docList');
  var workbench = $('#workbench'), sidebar = $('.sidebar'), sideScrim = $('#sideScrim');
  var scrim = $('#scrim'), mTitle = $('#mTitle'), paraFab = $('#paraFab'), dockHost = $('#reactDock');
  var dreamLayer = $('#dreamLayer');

  var mqXS = window.matchMedia('(max-width: 767px)');
  function isMobile() { return mqXS.matches; }
  function bindTap(el: any, fn: (e: any) => void) {
    if (!el) return;
    var lastTouch = 0;
    el.addEventListener('mousedown', function (e: any) { e.preventDefault(); });
    el.addEventListener('touchstart', function (e: any) { e.preventDefault(); }, { passive: false });
    el.addEventListener('touchend', function (e: any) { e.preventDefault(); lastTouch = Date.now(); fn(e); }, { passive: false });
    el.addEventListener('click', function (e: any) { if (Date.now() - lastTouch < 700) return; fn(e); });
  }

  /* ---- 视口 / 软键盘：--vvh / --kb / --vvt 唯一真源（实现见 ui/services/viewport.ts） ---- */
  var vv = window.visualViewport;
  var viewportSvc = createViewport({
    // manual：会话安装时保留现网那两条 vv 监听（resize → syncViewport，scroll → scheduleFloatingUpdate），
    // 免得同一事件挂两份监听（会双跑一次 sync）
    manual: true,
    onSync: function () { if (isMobile() && opts.onMobileSync) opts.onMobileSync(); },
  });
  var vp = viewportSvc.state;
  function syncViewport() { return viewportSvc.sync(); }

  /* ---- 浮层栈 popstate 桥（实现见 ui/services/layer-stack.ts） ---- */
  window.addEventListener('popstate', function () { layerStack.handlePopState(); });

  return {
    prose, docTitle, statsEl, editorPane, docListEl, workbench, sidebar, sideScrim, scrim, mTitle,
    paraFab, dockHost, dreamLayer, mqXS, isMobile, bindTap, vv, viewportSvc, vp, syncViewport,
  };
}
