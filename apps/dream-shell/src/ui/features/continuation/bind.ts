/**
 * 文风卡面板的事件委托（**一个 click 监听搞定**，不逐按钮绑）。
 *
 * 认两个 data-*（与 view.ts 的渲染约定一一对应）：
 *   [data-style-act]   close / write / guide / retry
 *   [data-style-layer] tune / mine
 *
 * 返回解绑函数；重复 bind 由调用方保证（app.js 只在启动时绑一次）。
 * 注意：本文件在 `apps/dream-shell/src/ui/**` 下，受 check-arch `ui-boundary` 约束。
 */
import type { StyleLayer } from './state.js';

export interface StylePanelHandlers {
  onClose?: () => void;
  onWriteFirst?: () => void;
  onRetry?: () => void;
  onSwitchLayer?: (layer: StyleLayer) => void;
}

function nearest(el: EventTarget | null): Element | null {
  if (!el || typeof (el as Element).closest !== 'function') return null;
  return (el as Element).closest('[data-style-act], [data-style-layer]');
}

export function bindStylePanel(host: HTMLElement, handlers: StylePanelHandlers = {}): () => void {
  if (!host) return () => {};

  const onClick = (e: Event): void => {
    const t = nearest(e.target);
    if (!t || !host.contains(t)) return;

    const layer = t.getAttribute('data-style-layer');
    if (layer === 'tune' || layer === 'mine') {
      if (handlers.onSwitchLayer) handlers.onSwitchLayer(layer);
      return;
    }

    const act = t.getAttribute('data-style-act');
    if (act === 'close') {
      if (handlers.onClose) handlers.onClose();
      return;
    }
    if (act === 'write') {
      if (handlers.onWriteFirst) handlers.onWriteFirst();
      return;
    }
    if (act === 'retry') {
      if (handlers.onRetry) handlers.onRetry();
      return;
    }
    if (act === 'guide') {
      // 「了解规则卡是什么」= 就地展开/收起那 3 行静态说明（不改状态机，纯 DOM 折叠）
      const panel = t.closest('.style-empty');
      const guide = panel ? panel.querySelector<HTMLElement>('.style-guide') : null;
      if (guide) {
        const next = guide.hidden;
        guide.hidden = !next;
        t.setAttribute('aria-expanded', next ? 'true' : 'false');
      }
      return;
    }
  };

  host.addEventListener('click', onClick);
  return () => host.removeEventListener('click', onClick);
}
