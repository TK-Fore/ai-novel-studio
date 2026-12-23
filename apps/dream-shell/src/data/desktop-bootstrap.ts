/**
 * 桌面端启动引导与保存桥：
 * - bootstrapDesktopWorkspace()：main.js 在 Electron 下、启动 app.js 之前 await 调用，
 *   从 SQLite 取回工作区快照。
 * - saveWorkspaceToDesktop()：app.js 的 persistNow() 里 fire-and-forget 调用，异步写 SQLite；
 *   浏览器下直接 no-op。内部按 JSON 去重 + 单飞 + 失败自动在下次 tick 重试。
 *
 * 动态 import electron-store：浏览器启动路径不加载桌面存储层（window.novel 也不存在）。
 * 已取消「Tauri → Electron 数据迁移」：SQLite 为空时不再读 localStorage 做 legacy_import，
 * 直接返回 null（app.js 用默认文档起步）。
 */

import { isElectronRuntime } from './runtime-env.js';
import type { WorkspaceSnapshot } from './workspace-store.js';

export interface DesktopBootstrapResult {
  /** SQLite 中的工作区快照；空库时为 null。 */
  snapshot: WorkspaceSnapshot | null;
  /** 是否执行过 legacy 迁移（已取消该路径，恒为 false；字段保留供调用方兼容）。 */
  migratedFromLegacy: boolean;
}

type SaveFn = (snapshot: WorkspaceSnapshot) => Promise<void>;
let storePromise: Promise<{ saveWorkspace: SaveFn }> | null = null;

function getStore(): Promise<{ saveWorkspace: SaveFn }> {
  if (!storePromise) {
    storePromise = import('./electron-store.js').then((m) => new m.ElectronWorkspaceStore());
  }
  return storePromise;
}

/**
 * Electron 启动时调用：读 SQLite；空库返回 { snapshot: null }。
 * 失败向上抛出，由 main.js 兜底（仍然启动 app.js，走 localStorage/默认值，不白屏）。
 */
export async function bootstrapDesktopWorkspace(): Promise<DesktopBootstrapResult> {
  const { ElectronWorkspaceStore } = await import('./electron-store.js');
  const store = new ElectronWorkspaceStore();
  const snapshot = await store.loadWorkspace();
  return { snapshot: snapshot ?? null, migratedFromLegacy: false };
}

/* ---------- 保存桥（app.js persistNow 调用） ---------- */

let lastSyncedJson = '';
let inflight = false;
let pending: WorkspaceSnapshot | null = null;

async function drain(): Promise<void> {
  if (inflight) return;
  inflight = true;
  try {
    while (pending) {
      const snap = pending;
      pending = null;
      try {
        const store = await getStore();
        await store.saveWorkspace(snap);
        lastSyncedJson = JSON.stringify(snap);
      } catch {
        // 写库失败：不打断写作。pending 置回，下次 persistNow tick（800ms）会再次触发重试。
        pending = pending ?? snap;
        break;
      }
    }
  } finally {
    inflight = false;
  }
}

/**
 * 把当前工作区快照异步写进 SQLite（fire-and-forget）。
 * 浏览器环境 / 非 Electron 直接返回。已有相同内容在途或已同步则跳过。
 */
export function saveWorkspaceToDesktop(snapshot: WorkspaceSnapshot): void {
  if (!isElectronRuntime()) return;
  let json: string;
  try {
    json = JSON.stringify(snapshot);
  } catch {
    return;
  }
  if (json === lastSyncedJson) return;
  pending = snapshot;
  if (!inflight) void drain();
}