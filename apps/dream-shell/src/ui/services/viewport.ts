/**
 * 视口 / 软键盘状态：`--vvh` / `--kb` / `--vvt` 的唯一真源。
 *
 * 原来 app.js:397 起 `vp` 这个对象被到处读（`vp.kb > 120` 判「键盘起来了」），
 * 数值由 syncViewport() 往 CSS 变量上写三行。抽成服务后：
 *  - 计算是纯函数 computeViewport()（可单测，不碰 DOM）；
 *  - 写 CSS 变量 + data-kb 是 applyViewport()；
 *  - 创建时把 vv 的 resize / scroll 都接好，同步完回调 onSync（app.js 用它刷新浮标）。
 *
 * 口径照抄现网，不要顺手「优化」：
 *  - kb < 80 视为 0（状态栏高度/浏览器地址栏的噪声，不是键盘）；
 *  - kb > 120 才置 data-kb="1"（两个阈值不一样是现网的实况，别合并）。
 */

export interface VisualViewportLike {
  height: number;
  offsetTop?: number;
}

export interface InnerEnv {
  visualViewport?: VisualViewportLike | null;
  innerHeight: number;
}

export interface ViewportState {
  vh: number;
  kb: number;
  vvt: number;
  /** 键盘是否算「起来了」（kb > 120）—— 对应 root 上的 data-kb。 */
  kbOpen: boolean;
}

/** 现网阈值：< 80 忽略；> 120 才算键盘起来了。 */
export const KB_MIN_PX = 80;
export const KB_OPEN_PX = 120;

/** 纯计算：给定 vv / innerHeight，算出 vh / kb / vvt。 */
export function computeViewport(env: InnerEnv): ViewportState {
  const vv = env.visualViewport ?? null;
  const vh = vv ? vv.height : env.innerHeight;
  const vvt = vv ? (vv.offsetTop || 0) : 0;
  let kb = vv ? Math.max(0, env.innerHeight - vv.height - vvt) : 0;
  if (kb < KB_MIN_PX) kb = 0;
  return { vh, kb, vvt, kbOpen: kb > KB_OPEN_PX };
}

/** CSS 变量名（app.js 与 CSS 共用，改名只改这里）。 */
export const VIEWPORT_VARS = { vh: '--vvh', vvt: '--vvt', kb: '--kb' } as const;

export interface ViewportRootLike {
  style: { setProperty(name: string, value: string): void };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** 把状态写到 documentElement（三行 CSS 变量 + data-kb）。 */
export function applyViewport(root: ViewportRootLike | null | undefined, s: ViewportState): void {
  if (!root) return;
  root.style.setProperty(VIEWPORT_VARS.vh, `${Math.round(s.vh)}px`);
  root.style.setProperty(VIEWPORT_VARS.vvt, `${Math.round(s.vvt)}px`);
  root.style.setProperty(VIEWPORT_VARS.kb, `${Math.round(s.kb)}px`);
  if (s.kbOpen) root.setAttribute('data-kb', '1');
  else root.removeAttribute('data-kb');
}

export interface ViewportService {
  /** 活的共享状态对象（原 `vp`）：`state.vh` / `state.kb` 可直接读。 */
  readonly state: ViewportState;
  /** 读一次 vv + innerHeight → 更新 state → 写 CSS 变量 → 回调 onSync。 */
  sync(): ViewportState;
  /** 解绑（测试用；应用里常年挂着）。 */
  dispose(): void;
}

export interface ViewportOptions {
  env?(): InnerEnv;
  root?: ViewportRootLike | null;
  onSync?(state: ViewportState): void;
  /** 传 true 时不自动挂监听（单测用）；默认自动挂 vv 的 resize/scroll。 */
  manual?: boolean;
}

export function createViewport(opts: ViewportOptions = {}): ViewportService {
  const env = opts.env ?? defaultEnv;
  const root = opts.root === undefined ? defaultRoot() : opts.root;
  const onSync = opts.onSync;
  const state: ViewportState = computeViewport(env());

  function sync(): ViewportState {
    const next = computeViewport(env());
    state.vh = next.vh;
    state.kb = next.kb;
    state.vvt = next.vvt;
    state.kbOpen = next.kbOpen;
    applyViewport(root, state);
    if (onSync) onSync(state);
    return state;
  }

  const vv = env().visualViewport ?? null;
  const detach: Array<() => void> = [];
  if (!opts.manual && vv && typeof (vv as unknown as EventTarget).addEventListener === 'function') {
    const target = vv as unknown as EventTarget;
    const onVv = () => sync();
    target.addEventListener('resize', onVv);
    target.addEventListener('scroll', onVv);
    detach.push(() => {
      target.removeEventListener('resize', onVv);
      target.removeEventListener('scroll', onVv);
    });
  }

  return {
    state,
    sync,
    dispose: () => {
      for (const off of detach.splice(0)) off();
    },
  };
}

function defaultEnv(): InnerEnv {
  const g = globalThis as { visualViewport?: VisualViewportLike | null; innerHeight?: number };
  return { visualViewport: g.visualViewport ?? null, innerHeight: typeof g.innerHeight === 'number' ? g.innerHeight : 0 };
}

function defaultRoot(): ViewportRootLike | null {
  const d = (globalThis as { document?: { documentElement?: ViewportRootLike } }).document;
  return d && d.documentElement ? d.documentElement : null;
}