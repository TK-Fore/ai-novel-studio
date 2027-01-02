/**
 * 壳层 v2 · 无边框窗口控制（FR-09 规则 1）。
 *
 * 桌面端只经 preload 白名单 `window:minimize/maximize/close/isMaximized`；
 * 浏览器端全部安全降级为 no-op，绝不暴露通用 ipcRenderer。
 */
export interface WindowControlBridge {
  minimize?(): Promise<unknown> | unknown;
  maximize?(): Promise<unknown> | unknown;
  close?(): Promise<unknown> | unknown;
  isMaximized?(): Promise<boolean> | boolean;
}

export function createWindowControls(bridge?: WindowControlBridge | null) {
  const run = (fn?: () => Promise<unknown> | unknown): boolean => {
    if (typeof fn !== 'function') return false;
    try {
      const r = fn();
      if (r && typeof (r as Promise<unknown>).catch === 'function') {
        void (r as Promise<unknown>).catch(() => { /* 窗口已销毁 */ });
      }
      return true;
    } catch {
      return false;
    }
  };
  return {
    available: Boolean(bridge),
    minimize: () => run(bridge?.minimize),
    maximize: () => run(bridge?.maximize),
    close: () => run(bridge?.close),
    isMaximized: async (): Promise<boolean> => {
      if (!bridge?.isMaximized) return false;
      try { return Boolean(await bridge.isMaximized()); } catch { return false; }
    },
  };
}

export function readWindowBridge(): WindowControlBridge | null {
  try {
    const w = globalThis as unknown as { novel?: { window?: WindowControlBridge } };
    return w.novel?.window ?? null;
  } catch {
    return null;
  }
}
