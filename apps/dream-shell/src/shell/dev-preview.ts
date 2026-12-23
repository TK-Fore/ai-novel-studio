/**
 * 开发模式「设备预览」：只在 Vite dev（import.meta.env.DEV）下由 main.js 动态载入，
 * 生产构建里整块被摇掉（rollup 常量折叠 + 死代码消除），不影响打包产物。
 *
 * 解决什么问题：
 * - 桌面浏览器窗口是宽屏，看不到 <768px 的移动端壳层（底部导航、抽屉、触摸工具条……）。
 * - 这里提供一个底部小浮条：一键在 PC / 手机(390×844) / 平板(820×1180) 间切换。
 *   手机/平板模式用同源 iframe 以真实视口尺寸渲染应用 → CSS 媒体查询（767/1023/1239 断点）
 *   真正按该宽度生效，而不是把桌面布局挤窄。
 *
 * 边界说明（刻意不做的事）：
 * - 不伪造 pointer/hover 媒体特性：iframe 里的 `(pointer: coarse)` / `(hover: none)` 仍按桌面算，
 *   仅把 --tap 设成 44px 近似触摸目标尺寸。要验证真正的触摸/悬停行为，用真机（dev:dream:lan）
 *   或 Chrome DevTools 设备模式；本工具只为快速打磨布局与交互流。
 * - 桌面窗口（dev:electron）不挂这个条：窗口有 minWidth 980，手机视口没意义。
 */

import { isElectronRuntime } from '../data/runtime-env.js';

export type DeviceId = 'pc' | 'phone' | 'tablet';

/** 预览外壳形态：host=只渲染 iframe 外框；bar=应用本体 + 底部切换条；plain=什么都不做。 */
export type PreviewRole = 'host' | 'bar' | 'plain';

export interface FrameDevice {
  readonly id: 'phone' | 'tablet';
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

/** 常用视口：iPhone 14/15 逻辑分辨率 390×844；iPad Air 竖屏 820×1180。 */
export const FRAME_DEVICES: readonly FrameDevice[] = [
  { id: 'phone', label: '手机', width: 390, height: 844 },
  { id: 'tablet', label: '平板', width: 820, height: 1180 },
];

const DEVICE_KEY = 'ai-novel-studio:dev-preview:device';
const COLLAPSED_KEY = 'ai-novel-studio:dev-preview:collapsed';
const STYLE_ID = 'dev-preview-style';

export function normalizeDevice(raw: unknown): DeviceId {
  return raw === 'phone' || raw === 'tablet' ? raw : 'pc';
}

export function frameDeviceOf(id: DeviceId): FrameDevice | null {
  for (const d of FRAME_DEVICES) if (d.id === id) return d;
  return null;
}

/**
 * 设备框在弹窗/窗口里等比缩放到能完整放下：返回 [0.25, 1] 的缩放系数（1 = 不缩放）。
 * margin 是框与窗口边缘留白。取整到 3 位小数，避免 transform 抖动。
 */
export function computeFrameScale(
  device: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 24,
): number {
  const availW = viewport.width - margin * 2;
  const availH = viewport.height - margin * 2;
  if (availW <= 0 || availH <= 0 || device.width <= 0 || device.height <= 0) return 1;
  const raw = Math.min(1, availW / device.width, availH / device.height);
  return Math.max(0.25, Math.round(raw * 1000) / 1000);
}

/** 角色判定（纯函数，便于单测）。 */
export function resolvePreviewRole(input: {
  dev: boolean;
  inIframe: boolean;
  tauri: boolean;
  device: DeviceId;
}): PreviewRole {
  if (!input.dev || input.tauri || input.inIframe) return 'plain';
  return input.device === 'pc' ? 'bar' : 'host';
}

/* ───────────────────────────── 运行时（DOM） ───────────────────────────── */

function safeSession(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function readStore(store: Storage | null, key: string): string | null {
  try {
    return store ? store.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStore(store: Storage | null, key: string, value: string): void {
  try {
    store?.setItem(key, value);
  } catch {
    /* 隐私模式等写不进去也不影响预览 */
  }
}

function isInIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true; // 跨域父页访问 top 抛错 → 一定是被嵌入，视作 iframe
  }
}

function switchDevice(device: DeviceId): void {
  writeStore(safeSession(), DEVICE_KEY, device);
  window.location.reload();
}

const STYLE = `
  #dev-preview-bar, #dev-preview-host, #dev-preview-bar * {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    box-sizing: border-box;
  }
  /* PC 模式：底部居中浮条（落在状态条上方），可收起成小圆钮 */
  #dev-preview-bar {
    position: fixed; left: 0; right: 0; bottom: calc(var(--sbh, 26px) + 12px);
    z-index: 2147483000; display: flex; justify-content: center; pointer-events: none;
  }
  #dev-preview-bar[data-collapsed="1"] .dp-pill { display: none; }
  #dev-preview-bar[data-collapsed="0"] .dp-chip { display: none; }
  #dev-preview-bar > * { pointer-events: auto; }
  .dp-pill {
    display: flex; align-items: center; gap: 4px; padding: 4px 5px;
    border-radius: 999px; background: rgba(20, 24, 32, .92); color: #e6e9ef;
    border: 1px solid rgba(255, 255, 255, .14); box-shadow: 0 6px 24px rgba(0, 0, 0, .35);
    font-size: 12px; line-height: 1; backdrop-filter: blur(8px);
  }
  .dp-label { padding: 0 6px 0 5px; font-size: 11px; letter-spacing: .04em; opacity: .6; white-space: nowrap; }
  .dp-dim { opacity: .55; font-variant-numeric: tabular-nums; }
  .dp-btn {
    height: 24px; padding: 0 9px; border: 0; border-radius: 999px; background: transparent;
    color: inherit; font: inherit; font-size: 12px; line-height: 1; cursor: pointer; white-space: nowrap;
  }
  .dp-btn:hover { background: rgba(255, 255, 255, .12); }
  .dp-btn[aria-pressed="true"] { background: rgba(255, 255, 255, .92); color: #10141a; font-weight: 600; }
  .dp-btn.dp-ghost { color: #aab2c0; }
  .dp-chip {
    width: 28px; height: 28px; border-radius: 999px; border: 1px solid rgba(255, 255, 255, .18);
    background: rgba(20, 24, 32, .92); color: #e6e9ef; font-size: 13px; line-height: 1; cursor: pointer;
    box-shadow: 0 4px 16px rgba(0, 0, 0, .35);
  }
  /* 真机（局域网）打开时屏宽很窄：隐去「开发预览」标签与尺寸后缀，避免浮条超出屏幕 */
  @media (max-width: 420px) {
    #dev-preview-bar .dp-label, #dev-preview-bar .dp-dim { display: none; }
  }
  /* 设备模式：外壳页面独占视口，应用本体只在外框 iframe 里启动 */
  body.dp-host-mode { background: #0b0e13 !important; overflow: hidden; }
  body.dp-host-mode > *:not(#dev-preview-host) { display: none !important; }
  #dev-preview-host {
    position: fixed; inset: 0; z-index: 2147483000; display: flex; flex-direction: column;
    background: radial-gradient(1100px 520px at 50% 0%, #1a2130, #0b0e13 72%);
    color: #e6e9ef; font-size: 12px;
  }
  .dp-host-bar { display: flex; align-items: center; gap: 10px; padding: 10px 14px; flex-wrap: wrap; }
  .dp-brand { font-size: 11px; font-weight: 600; letter-spacing: .1em; opacity: .6; white-space: nowrap; }
  .dp-seg { display: inline-flex; gap: 3px; padding: 3px; border-radius: 999px; background: rgba(255, 255, 255, .08); }
  .dp-seg .dp-btn { height: 26px; }
  .dp-seg .dp-btn[aria-pressed="true"] { background: rgba(255, 255, 255, .92); color: #10141a; }
  .dp-hint { font-size: 11px; opacity: .45; }
  .dp-stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; padding: 4px 12px 18px; }
  .dp-frame {
    position: relative; flex: 0 0 auto; overflow: hidden; transform-origin: center center;
    border-radius: 26px; background: #000;
    box-shadow: 0 24px 80px rgba(0, 0, 0, .55), 0 0 0 1px rgba(255, 255, 255, .12);
  }
  .dp-frame iframe { display: block; width: 100%; height: 100%; border: 0; background: #111; }
`;

function injectStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = STYLE;
  document.head.appendChild(style);
}

function segButtons(current: DeviceId, includePc: boolean): string {
  const parts: string[] = [];
  if (includePc) {
    parts.push(
      `<button type="button" class="dp-btn" data-dp-device="pc" aria-pressed="${current === 'pc'}">PC</button>`,
    );
  }
  for (const d of FRAME_DEVICES) {
    parts.push(
      `<button type="button" class="dp-btn" data-dp-device="${d.id}" aria-pressed="${current === d.id}" title="${d.label}视口 ${d.width}×${d.height}">${d.label}<span class="dp-dim"> ${d.width}×${d.height}</span></button>`,
    );
  }
  return parts.join('');
}

function wireDeviceButtons(root: HTMLElement, current: DeviceId): void {
  root.querySelectorAll<HTMLButtonElement>('[data-dp-device]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = normalizeDevice(btn.getAttribute('data-dp-device'));
      if (next === current) return;
      switchDevice(next);
    });
  });
}

/** PC 模式：应用本体照常启动，底部挂一条切换浮条。 */
function mountBar(): void {
  const session = safeSession();
  const collapsed = readStore(session, COLLAPSED_KEY) === '1';

  const bar = document.createElement('div');
  bar.id = 'dev-preview-bar';
  bar.dataset.collapsed = collapsed ? '1' : '0';
  bar.innerHTML = `
    <div class="dp-pill" role="group" aria-label="开发预览 · 设备切换">
      <span class="dp-label">开发预览</span>
      ${segButtons('pc', true)}
      <button type="button" class="dp-btn dp-ghost" data-dp-action="collapse" title="收起开发预览条（刷新后仍保持）">收起</button>
    </div>
    <button type="button" class="dp-chip" data-dp-action="expand" title="展开开发预览条">◐</button>
  `;
  document.body.appendChild(bar);
  wireDeviceButtons(bar, 'pc');

  const setCollapsed = (v: boolean): void => {
    bar.dataset.collapsed = v ? '1' : '0';
    writeStore(session, COLLAPSED_KEY, v ? '1' : '0');
  };
  bar.querySelector('[data-dp-action="collapse"]')?.addEventListener('click', () => setCollapsed(true));
  bar.querySelector('[data-dp-action="expand"]')?.addEventListener('click', () => setCollapsed(false));
}

/** 手机/平板模式：外壳页只渲染设备框 + iframe，应用本体在 iframe 里启动。 */
function mountHost(device: DeviceId): void {
  const spec = frameDeviceOf(device);
  if (!spec) return;

  document.body.classList.add('dp-host-mode');

  const host = document.createElement('div');
  host.id = 'dev-preview-host';
  host.innerHTML = `
    <div class="dp-host-bar">
      <strong class="dp-brand">开发预览</strong>
      <div class="dp-seg" role="group" aria-label="设备切换">${segButtons(device, true)}</div>
      <button type="button" class="dp-btn" data-dp-action="reload" title="只刷新设备框内的应用（不刷新外壳）">刷新框内</button>
      <span class="dp-hint">框内视口 ${spec.width}×${spec.height}，媒体查询真实按此宽度生效；触控/悬停细节用 DevTools 设备模式或真机（npm run dev:dream:lan）</span>
    </div>
    <div class="dp-stage">
      <div class="dp-frame" data-dp-frame>
        <iframe data-dp-iframe title="${spec.label}视口预览（${spec.width}×${spec.height}）"></iframe>
      </div>
    </div>
  `;
  document.body.appendChild(host);

  const stage = host.querySelector<HTMLElement>('.dp-stage');
  const frame = host.querySelector<HTMLElement>('[data-dp-frame]');
  const iframe = host.querySelector<HTMLIFrameElement>('[data-dp-iframe]');
  if (!stage || !frame || !iframe) return;

  // 同源加载：路径与当前页一致（不带查询串，避免把预览状态带进应用）
  iframe.src = window.location.origin + window.location.pathname;

  const fit = (): void => {
    frame.style.width = `${spec.width}px`;
    frame.style.height = `${spec.height}px`;
    const scale = computeFrameScale(spec, { width: stage.clientWidth, height: stage.clientHeight });
    frame.style.transform = `scale(${scale})`;
  };
  fit();
  window.addEventListener('resize', fit);
  // 等布局稳定后再算一次（首帧 stage 尺寸可能还是 0）
  requestAnimationFrame(fit);

  // 近似 @media (pointer: coarse) 的 --tap: 44px（媒体特性本身伪造不了，只补触摸目标尺寸）
  iframe.addEventListener('load', () => {
    try {
      const doc = iframe.contentDocument;
      if (doc) doc.documentElement.style.setProperty('--tap', '44px');
    } catch {
      /* 同源才会成功；失败忽略 */
    }
  });

  wireDeviceButtons(host, device);

  host.querySelector('[data-dp-action="reload"]')?.addEventListener('click', () => {
    try {
      iframe.contentWindow?.location.reload();
    } catch {
      iframe.src = iframe.src;
    }
  });

  // 外壳页本身也不启动应用：不挂 window 级持久化心跳等（main.js 在 host 模式直接 return）
}

/**
 * 入口：在 main.js 的 boot() 最前面调用。返回 'host' 时调用方应直接 return（不启动应用本体）。
 * 非 DEV / 桌面窗口 / iframe 内一律 'plain'（应用照常启动，无任何开发 UI）。
 */
export function initDevPreview(): PreviewRole {
  const session = safeSession();
  const device = normalizeDevice(readStore(session, DEVICE_KEY));
  const role = resolvePreviewRole({
    dev: Boolean(import.meta.env.DEV),
    inIframe: isInIframe(),
    tauri: isElectronRuntime(),
    device,
  });
  if (role === 'plain') return role;
  injectStyle();
  if (role === 'host') mountHost(device);
  else mountBar();
  return role;
}
