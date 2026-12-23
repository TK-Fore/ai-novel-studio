/**
 * 自动更新（Electron 主进程 updater）——把「检查更新」从占位提示变成真实流程。
 *
 * 数据流：前端 `check()` → `window.novel.updater.check()` → 主进程拉 `latest.json`
 * （见 electron/updater.ts）→ 比较版本 → 返回可用更新（version / notes / 下载页 url / sha256）
 * → 用户点「立即更新」→ `downloadAndInstall(cb)` 触发 `window.novel.updater.openDownload()`
 * （主进程 `shell.openExternal` 打开 Releases 下载页，手动安装）。
 *
 * 设计要点：
 * - 本模块不直接 import `window.novel`：全部经 `UpdaterDeps` 注入，浏览器（无 Electron 运行时）
 *   下状态直接进 `unsupported`，调用方据此提示「网页版不支持自动更新」。
 * - 状态机是纯数据（`UpdateState`）+ 纯渲染视图（`describeState`），可在 node/vitest 下完整单测；
 *   网络 / 主进程调用通过 `UpdaterDeps` 注入。
 * - 死代理自保：`check()` 带超时（默认 15s），任何失败都落进 `error` 状态，
 *   由 UI 显示「检查失败，点此重试」——绝不卡在「检查中…」。
 */

import { getNovelBridge, isElectronRuntime } from '../data/runtime-env.js';

/** 构建期注入的版本号（vite define `__APP_VERSION__`，来自 apps/dream-shell/package.json）。 */
declare const __APP_VERSION__: string;

/** 检查更新的超时（毫秒）：网络不通 / 死代理时尽快失败，让用户能重试。 */
export const CHECK_TIMEOUT_MS = 15_000;
/** 下载更新的超时（毫秒）：包体较大，给足时间。 */
export const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

/** 单次下载事件的形状（与旧 updater 插件的 DownloadEvent 对齐，保留供状态机消费）。 */
export interface DownloadEventLike {
  event: 'Started' | 'Progress' | 'Finished';
  data?: { contentLength?: number; chunkLength?: number };
}

/** `check()` 返回的更新句柄（只声明我们用到的方法，便于单测替身）。 */
export interface UpdateHandleLike {
  version: string;
  currentVersion?: string;
  body?: string;
  date?: string;
  downloadAndInstall(
    onEvent?: (event: DownloadEventLike) => void,
    options?: { timeout?: number },
  ): Promise<void>;
  close?(): Promise<void>;
}

export type UpdateState =
  | { kind: 'idle'; currentVersion: string }
  | { kind: 'unsupported'; currentVersion: string }
  | { kind: 'checking'; currentVersion: string }
  | { kind: 'up-to-date'; currentVersion: string }
  | { kind: 'available'; currentVersion: string; version: string; body: string }
  | {
      kind: 'downloading';
      currentVersion: string;
      version: string;
      received: number;
      total: number | null;
    }
  | { kind: 'installing'; currentVersion: string; version: string }
  | { kind: 'installed'; currentVersion: string; version: string }
  | { kind: 'error'; currentVersion: string; stage: 'check' | 'install'; message: string };

/** 构建期版本号兜底（无 vite define 的测试环境 / 极端情况下用 0.0.0）。 */
export function buildVersion(): string {
  try {
    return typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/* ================= 纯格式化 ================= */

/** 下载进度百分比（0–100 整数）；总长度未知返回 null（UI 显示「下载中…」）。 */
export function progressPercent(received: number, total: number | null): number | null {
  if (!Number.isFinite(received) || received < 0) return null;
  if (total === null || !Number.isFinite(total) || total <= 0) return null;
  const pct = Math.round((received / total) * 100);
  return Math.min(100, Math.max(0, pct));
}

/** 字节数的可读写法（仅用于进度提示，不参与任何安全判断）。 */
export function bytesLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round((bytes / 1024) * 10) / 10} KB`;
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
}

/* ================= 状态 → 视图（纯函数，UI 只照着填） ================= */

export interface UpdateView {
  /** 状态条上的版本号文案 */
  versionText: string;
  /** 版本号前的小圆点是否标记「有新版本」 */
  dotNew: boolean;
  /** 状态条「检查更新 / 有新版本 / 检查中… / 下载 42%」文案 */
  statusText: string;
  /** 状态条 tooltip */
  statusTitle: string;
  /** 状态条按钮忙碌态（禁用点击） */
  statusBusy: boolean;
  /** 弹层主文案 */
  desc: string;
  /** 弹层 release notes（空串则不渲染） */
  notes: string;
  /** 弹层键值行 */
  meta: Array<[string, string]>;
  /** 主按钮文案 */
  primaryLabel: string;
  primaryEnabled: boolean;
  /** 主按钮点击后该做什么 */
  primaryAction: 'none' | 'check' | 'install' | 'close';
  /** 副按钮文案（多数状态是「稍后 / 好」） */
  secondaryLabel: string;
}

const SOURCE_ROW: [string, string] = ['更新来源', 'GitHub Releases（TK-Fore/ai-novel-studio）'];

export function describeState(state: UpdateState): UpdateView {
  const current = state.currentVersion ? 'v' + state.currentVersion : 'v—';
  const base = {
    versionText: current,
    dotNew: false,
    statusBusy: state.kind === 'checking' || state.kind === 'downloading' || state.kind === 'installing',
    notes: '',
    primaryLabel: '好',
    primaryEnabled: true,
    primaryAction: 'close' as const,
    secondaryLabel: '关闭',
  };

  switch (state.kind) {
    case 'idle':
      return {
        ...base,
        statusText: '检查更新',
        statusTitle: `当前 ${current}，点击检查更新`,
        desc: `当前版本 ${current}。点击「立即检查」从 GitHub Releases 获取最新版本。`,
        meta: [['当前版本', current], SOURCE_ROW],
        primaryLabel: '立即检查',
        primaryAction: 'check',
        secondaryLabel: '稍后',
      };
    case 'unsupported':
      return {
        ...base,
        statusText: '检查更新',
        statusTitle: '网页版不支持自动更新',
        desc: '网页版不支持自动更新。桌面 App 会自动从 GitHub Releases 检查并安装新版本。',
        meta: [['当前版本', current], ['运行环境', '浏览器（无桌面更新通道）']],
        primaryLabel: '好',
        primaryAction: 'close',
        secondaryLabel: '关闭',
      };
    case 'checking':
      return {
        ...base,
        statusText: '检查中…',
        statusTitle: '正在检查更新…',
        desc: '正在从 GitHub Releases 检查更新…',
        meta: [['当前版本', current], ['最新版本', '检查中…'], SOURCE_ROW],
        primaryLabel: '检查中…',
        primaryEnabled: false,
        primaryAction: 'none',
        secondaryLabel: '关闭',
      };
    case 'up-to-date':
      return {
        ...base,
        statusText: '检查更新',
        statusTitle: `当前 v${state.currentVersion}，已是最新版本`,
        desc: `已是最新版本（v${state.currentVersion}）。`,
        meta: [['当前版本', current], ['最新版本', current], SOURCE_ROW],
        primaryLabel: '好',
        primaryAction: 'close',
        secondaryLabel: '关闭',
      };
    case 'available':
      return {
        ...base,
        dotNew: true,
        statusText: '有新版本',
        statusTitle: `有新版本 v${state.version}，点击更新`,
        desc: `发现新版本 v${state.version}（当前 v${state.currentVersion}），建议更新以获得最新修复与功能。`,
        notes: state.body,
        meta: [
          ['当前版本', current],
          ['最新版本', 'v' + state.version],
          SOURCE_ROW,
          ['安装方式', '打开下载页，手动安装新版本'],
        ],
        primaryLabel: '立即更新',
        primaryAction: 'install',
        secondaryLabel: '稍后',
      };
    case 'downloading': {
      const pct = progressPercent(state.received, state.total);
      const progress = pct === null ? bytesLabel(state.received) : `${pct}%（${bytesLabel(state.received)}）`;
      return {
        ...base,
        dotNew: true,
        statusText: pct === null ? '下载中…' : `下载 ${pct}%`,
        statusTitle: `正在下载 v${state.version}（${progress}）`,
        desc: `正在下载 v${state.version}… ${progress}`,
        meta: [
          ['当前版本', current],
          ['最新版本', 'v' + state.version],
          ['下载进度', progress],
        ],
        primaryLabel: pct === null ? '下载中…' : `下载中 ${pct}%`,
        primaryEnabled: false,
        primaryAction: 'none',
        secondaryLabel: '关闭',
      };
    }
    case 'installing':
      return {
        ...base,
        dotNew: true,
        statusText: '安装中…',
        statusTitle: '正在安装更新…',
        desc: `下载完成，正在安装 v${state.version}…`,
        meta: [
          ['当前版本', current],
          ['最新版本', 'v' + state.version],
          ['状态', '安装中（完成后自动重启）'],
        ],
        primaryLabel: '安装中…',
        primaryEnabled: false,
        primaryAction: 'none',
        secondaryLabel: '关闭',
      };
    case 'installed':
      return {
        ...base,
        statusText: '已更新',
        statusTitle: `已更新到 v${state.version}，请重启应用完成更新`,
        desc: `已更新到 v${state.version}，请重启应用完成安装…若窗口没有自动重开，请手动启动一次。`,
        meta: [
          ['当前版本', current],
          ['最新版本', 'v' + state.version],
          ['状态', '已安装，重启后生效'],
        ],
        primaryLabel: '好',
        primaryAction: 'close',
        secondaryLabel: '关闭',
      };
    case 'error':
      return {
        ...base,
        statusText: '检查失败',
        statusTitle:
          state.stage === 'check' ? '检查更新失败，点击重试' : '更新失败，点击重试下载 / 安装',
        desc:
          state.stage === 'check'
            ? '检查更新失败（网络不通、更新源不可用或签名校验未通过）。可点「重试」再试一次。'
            : '下载或安装更新失败。可点「重试」重新下载；若反复失败，请检查网络或改用手动下载。',
        meta: [
          ['当前版本', current],
          ['失败环节', state.stage === 'check' ? '检查更新' : '下载 / 安装'],
          ['错误信息', state.message],
          SOURCE_ROW,
        ],
        primaryLabel: '重试',
        primaryAction: state.stage === 'check' ? 'check' : 'install',
        secondaryLabel: '稍后',
      };
  }
}

/* ================= 依赖（默认走 Electron 主进程 updater，测试可注入） ================= */

export interface UpdaterDeps {
  isDesktop(): boolean;
  /** 取应用版本（桌面端来自主进程，浏览器回落构建期版本）。 */
  getVersion(): Promise<string>;
  /** 检查更新；无更新返回 null。 */
  check(options: { timeout: number }): Promise<UpdateHandleLike | null>;
  /** 重启应用（安装完成后；Electron 版改走下载页，此钩子为空操作）。 */
  relaunch(): Promise<void>;
}

function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const text = raw.trim() || '未知错误';
  return text.length > 300 ? text.slice(0, 300) + '…' : text;
}

/** 主进程 `updater.check()` 的返回（见 electron/updater.ts 的 UpdateInfo）。 */
interface MainUpdateInfo {
  version: string;
  notes: string;
  url: string;
  sha256: string;
}

export const defaultDeps: UpdaterDeps = {
  isDesktop: () => isElectronRuntime(),
  async getVersion() {
    if (!isElectronRuntime()) return buildVersion();
    const bridge = getNovelBridge();
    if (!bridge) return buildVersion();
    try {
      const v = await bridge.app.version();
      return typeof v === 'string' && v.trim() ? v.trim() : buildVersion();
    } catch {
      return buildVersion();
    }
  },
  async check() {
    const bridge = getNovelBridge();
    if (!bridge) return null;
    const info = (await bridge.updater.check()) as MainUpdateInfo | null;
    if (!info || typeof info.version !== 'string' || !info.version) return null;
    // 把主进程返回的更新信息包成渲染层状态机认识的句柄：
    // 「下载安装」= 主进程 shell.openExternal 打开 Releases 下载页（手动安装）。
    const handle: UpdateHandleLike = {
      version: info.version,
      body: info.notes ?? '',
      async downloadAndInstall(onEvent) {
        onEvent?.({ event: 'Finished' });
        await bridge.updater.openDownload();
      },
      async close() {
        /* 主进程侧无句柄需要释放 */
      },
    };
    return handle;
  },
  async relaunch() {
    // 新版本由用户在下载页手动安装：无需也不做进程重启。
  },
};

export interface UpdaterOptions {
  deps?: Partial<UpdaterDeps>;
  onChange?: (state: UpdateState) => void;
  checkTimeoutMs?: number;
  downloadTimeoutMs?: number;
}

export interface Updater {
  readonly state: UpdateState;
  /** 取版本号并落到 idle / unsupported（启动时调用一次）。 */
  init(): Promise<UpdateState>;
  /** 检查更新；返回检查后的状态。忙碌中重复调用直接返回当前状态。 */
  check(): Promise<UpdateState>;
  /** 下载并安装当前发现的更新，随后重启；失败落 error 状态。 */
  install(): Promise<UpdateState>;
}

export function createUpdater(options: UpdaterOptions = {}): Updater {
  const deps: UpdaterDeps = { ...defaultDeps, ...options.deps };
  const checkTimeoutMs = options.checkTimeoutMs ?? CHECK_TIMEOUT_MS;
  const downloadTimeoutMs = options.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const notify = options.onChange ?? (() => undefined);

  let version = '';
  let state: UpdateState = { kind: 'idle', currentVersion: '' };
  let pending: UpdateHandleLike | null = null;
  let busy = false;

  const set = (next: UpdateState): UpdateState => {
    state = next;
    notify(state);
    return state;
  };
  const current = (): string => version || state.currentVersion;

  const closePending = async (): Promise<void> => {
    const handle = pending;
    pending = null;
    if (handle && typeof handle.close === 'function') {
      try {
        await handle.close();
      } catch {
        // 释放资源失败不影响后续流程
      }
    }
  };

  return {
    get state() {
      return state;
    },

    async init() {
      if (version) {
        // 版本号已知：只补状态里可能缺失的 currentVersion（例如首次 init 与 check 并发）。
        if (state.currentVersion !== version) return set({ ...state, currentVersion: version });
        return state;
      }
      try {
        version = (await deps.getVersion()) || buildVersion();
      } catch {
        version = buildVersion();
      }
      if (!deps.isDesktop()) return set({ kind: 'unsupported', currentVersion: version });
      // 其它状态（检查中 / 已有更新…）只回填版本号，不覆盖状态机。
      if (state.kind === 'idle') return set({ kind: 'idle', currentVersion: version });
      return set({ ...state, currentVersion: version });
    },

    async check() {
      if (busy) return state;
      // 浏览器（无 Electron 运行时）：不进入「检查中」，直接停在 unsupported。
      if (!deps.isDesktop()) {
        await this.init();
        return state;
      }
      busy = true;
      // 先同步把状态切成「检查中…」：点击后立刻有反馈，不会出现点了没反应的空窗。
      set({ kind: 'checking', currentVersion: current() });
      try {
        await this.init();
        await closePending();
        set({ kind: 'checking', currentVersion: current() });
        let update: UpdateHandleLike | null = null;
        try {
          update = await deps.check({ timeout: checkTimeoutMs });
        } catch (err) {
          return set({ kind: 'error', currentVersion: current(), stage: 'check', message: errorMessage(err) });
        }
        if (!update) return set({ kind: 'up-to-date', currentVersion: current() });
        pending = update;
        return set({
          kind: 'available',
          currentVersion: current(),
          version: update.version,
          body: (update.body ?? '').trim(),
        });
      } finally {
        busy = false;
      }
    },

    async install() {
      if (busy) return state;
      const handle = pending;
      if (!handle) {
        // 没有待安装的更新（例如弹层在「检查失败」后点了重试）：退回一次检查
        return this.check();
      }
      busy = true;
      try {
        const target = handle.version;
        let received = 0;
        let total: number | null = null;
        set({ kind: 'downloading', currentVersion: current(), version: target, received: 0, total: null });
        try {
          await handle.downloadAndInstall(
            (event) => {
              if (event.event === 'Started') {
                const len = event.data?.contentLength;
                total = typeof len === 'number' && len > 0 ? len : null;
                set({ kind: 'downloading', currentVersion: current(), version: target, received, total });
              } else if (event.event === 'Progress') {
                const chunk = event.data?.chunkLength;
                if (typeof chunk === 'number' && chunk > 0) received += chunk;
                set({ kind: 'downloading', currentVersion: current(), version: target, received, total });
              } else {
                set({ kind: 'installing', currentVersion: current(), version: target });
              }
            },
            { timeout: downloadTimeoutMs },
          );
        } catch (err) {
          return set({ kind: 'error', currentVersion: current(), stage: 'install', message: errorMessage(err) });
        }
        pending = null;
        set({ kind: 'installed', currentVersion: current(), version: target });
        try {
          await deps.relaunch();
        } catch (err) {
          return set({
            kind: 'error',
            currentVersion: current(),
            stage: 'install',
            message: '更新已安装，但重启失败：' + errorMessage(err) + '。请手动退出后重新打开应用。',
          });
        }
        return state;
      } finally {
        busy = false;
      }
    },
  };
}
