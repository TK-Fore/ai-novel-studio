/**
 * 桌面运行时探测（零依赖，可在 node/vitest 下安全求值）。
 *
 * Electron 预加载脚本在主世界装配 `window.novel`（见 electron/preload.ts）；
 * 浏览器 / 静态网页里不存在。数据层（electron-store / keyring-vault / desktop-fetch /
 * app-updater / dev-preview）统一问这里，不各自散写探测。
 */

/** `window.novel` 的最小类型（与 electron/preload.ts 装配的形状一致；渲染层只声明用到的部分）。 */
export interface NovelBridgeApi {
  app: {
    version(): Promise<string>;
    platform(): Promise<string>;
  };
  workspace: {
    load(): Promise<unknown>;
    save(snapshot: unknown): Promise<unknown>;
    switchBranch(workId: string, branchId: string): Promise<unknown>;
    loadBranch(workId: string, branchId: string): Promise<unknown>;
    worksList(): Promise<unknown>;
    currentWorkId(): Promise<unknown>;
    workOpen(workId: string): Promise<unknown>;
    workCreate(id: string, name: string): Promise<unknown>;
    workRename(workId: string, name: string): Promise<unknown>;
    workPin(workId: string, pinned: boolean): Promise<unknown>;
    workDelete(workId: string): Promise<unknown>;
    workTrashList(): Promise<unknown>;
    workRestore(trashId: string, newId: string): Promise<unknown>;
    workTrashPurge(trashId: string): Promise<unknown>;
    workTrashEmpty(): Promise<unknown>;
    providersList(): Promise<unknown>;
    providersSave(list: unknown): Promise<unknown>;
    selectionGet(): Promise<unknown>;
    selectionSet(selection: unknown): Promise<unknown>;
  };
  /** 世界树（v1.0 分枝章节模型；options 里兼容旧桩可不给该字段）。 */
  worldtree?: {
    listBranches(workId: string): Promise<unknown>;
    listNodes(branchId: string): Promise<unknown>;
    saveBranch(branch: unknown): Promise<unknown>;
    appendNode(node: unknown): Promise<unknown>;
    updateNodeProgress(nodeId: string, progress: string): Promise<unknown>;
    deleteNode(nodeId: string): Promise<unknown>;
    deleteNodeCascade?(nodeId: string): Promise<unknown>;
    updateNodePlan(nodeId: string, patch: unknown): Promise<unknown>;
    appendNodeRefs(nodeId: string, paraIds: readonly string[]): Promise<unknown>;
    appendNodeMapDiffs?(nodeId: string, diffs: readonly unknown[]): Promise<unknown>;
    deleteBranch(branchId: string): Promise<unknown>;
    fork(plan: unknown): Promise<unknown>;
  };
  secret: {
    set(providerId: string, secret: string): Promise<unknown>;
    get(providerId: string): Promise<unknown>;
    has(providerId: string): Promise<unknown>;
    delete(providerId: string): Promise<unknown>;
  };
  http: {
    fetch(input: unknown, init?: unknown): Promise<Response>;
  };
  updater: {
    check(): Promise<{ version: string; notes: string; url: string; sha256: string } | null>;
    openDownload(): Promise<unknown>;
  };
}

export function isElectronRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as { novel?: unknown; __TAURI_INTERNALS__?: unknown };
  // `__TAURI_INTERNALS__` 兼容判断：旧断言兼容，后续清理（keyring-vault.test.ts 以它模拟桌面）。
  return w.novel != null || w.__TAURI_INTERNALS__ != null;
}

/** 取 `window.novel`（非桌面运行时返回 null；调用方据此决定回落路径）。 */
export function getNovelBridge(): NovelBridgeApi | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { novel?: unknown }).novel;
  return api && typeof api === 'object' ? (api as NovelBridgeApi) : null;
}