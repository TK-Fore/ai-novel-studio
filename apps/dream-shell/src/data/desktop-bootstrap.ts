/**
 * 桌面端启动引导与保存桥：
 * - bootstrapDesktopWorkspace()：main.js 在 Tauri 下、启动 app.js 之前 await 调用，
 *   从 SQLite 取回工作区快照；SQLite 为空且 localStorage 有旧数据时做一次性 legacy_import。
 * - saveWorkspaceToDesktop()：app.js 的 persistNow() 里 fire-and-forget 调用，异步写 SQLite；
 *   浏览器下直接 no-op。内部按 JSON 去重 + 单飞 + 失败自动在下次 tick 重试。
 *
 * 动态 import tauri-store：浏览器启动路径不加载桌面存储层。@tauri-apps/api/core 的 invoke
 * 现已随 secret-vault.ts → keyring-vault.ts 静态进主包，但只在 Tauri 运行时的系统钥匙串调用里
 * 触发（浏览器下 createSecretVault() 返回 MemoryVault，不会调用 invoke），运行时同样安全。
 */

import { isTauriRuntime } from './tauri-env.js';
import {
  LEGACY_KEYS,
  buildLegacySnapshot,
  type WorkspaceSnapshot,
} from './workspace-store.js';

export interface DesktopBootstrapResult {
  /** SQLite 中的工作区快照；空库且无旧数据时为 null。 */
  snapshot: WorkspaceSnapshot | null;
  /** 本次是否执行了 legacy 迁移（供诊断/界面提示用）。 */
  migratedFromLegacy: boolean;
}

type SaveFn = (snapshot: WorkspaceSnapshot) => Promise<void>;
let storePromise: Promise<{ saveWorkspace: SaveFn }> | null = null;

function getStore(): Promise<{ saveWorkspace: SaveFn }> {
  if (!storePromise) {
    storePromise = import('./tauri-store.js').then((m) => new m.TauriWorkspaceStore());
  }
  return storePromise;
}

/**
 * Tauri 启动时调用：读 SQLite；空库 + 有旧 localStorage 数据 → legacy_import（幂等）。
 * 失败向上抛出，由 main.js 兜底（仍然启动 app.js，走 localStorage/默认值，不白屏）。
 */
export async function bootstrapDesktopWorkspace(): Promise<DesktopBootstrapResult> {
  const { TauriWorkspaceStore } = await import('./tauri-store.js');
  const store = new TauriWorkspaceStore();

  let snapshot = await store.loadWorkspace();
  if (snapshot) return { snapshot, migratedFromLegacy: false };

  // SQLite 为空：看这是不是从网页版迁过来的用户（localStorage 里有旧键）。
  const legacy = buildLegacySnapshot();
  const hasLegacy = LEGACY_KEYS.some((key) => {
    const v = legacy.entries[key];
    return v !== null && v !== undefined && v !== '';
  });
  if (!hasLegacy) return { snapshot: null, migratedFromLegacy: false };

  snapshot = await store.importLegacy(legacy);
  return { snapshot, migratedFromLegacy: true };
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
 * 浏览器环境 / 非 Tauri 直接返回。已有相同内容在途或已同步则跳过。
 */
export function saveWorkspaceToDesktop(snapshot: WorkspaceSnapshot): void {
  if (!isTauriRuntime()) return;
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
