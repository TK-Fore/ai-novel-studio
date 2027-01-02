/**
 * 预加载层与主进程之间的类型契约（纯类型，编译后不存在）。
 *
 * - `ElectronIpcBridge`：preload 里那份**私有白名单桥**的形状
 *   （`preload.ts` 组装它，再用 `contextBridge.executeInMainWorld({ args: [bridge] })`
 *   传进主世界去装配 `window.novel`；它绝不挂到 `window` 上）；
 * - `NovelApi`：主世界 `window.novel` 的公开形状（19 workspace + 10 worldtree + 4 secret + 2 updater + 1 http）。
 *
 * 渲染层只在 Commit B 之后用 `window.novel`（`data/electron-store.ts` 等）；
 * 这里给出类型方便写测试与后续排查。
 */

/** preload 私有桥：只有白名单方法，没有 ipcRenderer、没有通用 invoke。 */
export interface ElectronIpcBridge {
  app: {
    version(): Promise<string>;
    platform(): Promise<string>;
  };
  window: {
    minimize(): Promise<void>;
    maximize(): Promise<void>;
    close(): Promise<void>;
    isMaximized(): Promise<boolean>;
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
  worldtree: {
    listBranches(workId: string): Promise<unknown>;
    listNodes(branchId: string): Promise<unknown>;
    saveBranch(branch: unknown): Promise<unknown>;
    appendNode(node: unknown): Promise<unknown>;
    updateNodeProgress(nodeId: string, progress: string): Promise<unknown>;
    deleteNode(nodeId: string): Promise<unknown>;
  deleteNodeCascade(nodeId: string): Promise<unknown>;
    deleteNodeCascade(nodeId: string): Promise<unknown>;
    updateNodePlan(nodeId: string, patch: unknown): Promise<unknown>;
    appendNodeRefs(nodeId: string, paraIds: readonly string[]): Promise<unknown>;
    appendNodeMapDiffs(nodeId: string, diffs: readonly unknown[]): Promise<unknown>;
    deleteBranch(branchId: string): Promise<unknown>;
    fork(plan: unknown): Promise<unknown>;
  };
  secret: {
    set(providerId: string, secret: string): Promise<unknown>;
    get(providerId: string): Promise<unknown>;
    has(providerId: string): Promise<unknown>;
    delete(providerId: string): Promise<unknown>;
  };
  updater: {
    check(): Promise<unknown>;
    openDownload(): Promise<unknown>;
  };
  http: {
    start(
      id: string,
      url: string,
      method: string,
      headers: Record<string, string>,
      body: string | null,
      onMessage: (message: unknown) => void,
    ): unknown;
    abort(id: string): void;
  };
}

export interface NovelAppApi {
  version(): Promise<string>;
  platform(): Promise<NodeJS.Platform | string>;
}

export interface NovelWorkspaceApi {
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
}

export interface NovelHttpApi {
  fetch(input: unknown, init?: unknown): Promise<Response>;
}

export interface NovelWorldtreeApi {
  listBranches(workId: string): Promise<unknown>;
  listNodes(branchId: string): Promise<unknown>;
  saveBranch(branch: unknown): Promise<unknown>;
  appendNode(node: unknown): Promise<unknown>;
  updateNodeProgress(nodeId: string, progress: string): Promise<unknown>;
  deleteNode(nodeId: string): Promise<unknown>;
  updateNodePlan(nodeId: string, patch: unknown): Promise<unknown>;
  appendNodeRefs(nodeId: string, paraIds: readonly string[]): Promise<unknown>;
  appendNodeMapDiffs(nodeId: string, diffs: readonly unknown[]): Promise<unknown>;
  deleteBranch(branchId: string): Promise<unknown>;
  fork(plan: unknown): Promise<unknown>;
}

export interface NovelApi {
  app: NovelAppApi;
  window: ElectronIpcBridge['window'];
  workspace: NovelWorkspaceApi;
  worldtree: NovelWorldtreeApi;
  secret: ElectronIpcBridge['secret'];
  updater: ElectronIpcBridge['updater'];
  http: NovelHttpApi;
}

declare global {
  interface Window {
    novel?: NovelApi;
  }
}