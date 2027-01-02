/**
 * 预加载脚本 —— 渲染层唯一的桌面能力入口：`window.novel`。
 *
 * 为什么不是「contextBridge.exposeInMainWorld('novel', …)」就完事：
 * 实测（Electron 45.8.2，sandbox + contextIsolation）contextBridge 的**返回值**不能是
 * `Response` / `ReadableStream` / `MessagePort`（跨世界后变成普通对象，`getReader` / `start` 都没了），
 * 而规格要求 `window.novel.http.fetch(url, init): Promise<Response>` 且 `res.body.getReader()`
 * 要能逐块读（NDJSON / SSE 流式生成）。
 *
 * 因此分两步：
 *  1) preload 里组一个**私有白名单桥** `bridge`（只有白名单函数，绝不暴露 ipcRenderer / 通用 invoke）；
 *  2) 用 `contextBridge.executeInMainWorld({ func, args: [bridge] })` 在**主世界**装配 `window.novel`：
 *     - `bridge` 只作为 `args` 进主世界闭包，**不挂到 window**（探测确认 `Object.keys(window)` 只有 `novel`）；
 *     - `http.fetch` 在主世界内 `new Response(new ReadableStream({...}))`，chunk 由 bridge 回调
 *       `controller.enqueue(...)` 喂进来 —— 得到的是主世界真 `Response`，`instanceof Response` 为 true；
 *     - 主世界传给 bridge 的回调函数可跨桥（探测实测）。
 *
 * 消息协议（主进程 → 渲染层，经 preload 转发给主世界回调）：
 *   `{type:'head', status, statusText, headers:[[k,v],…]}` →
 *   `{type:'chunk', data:<base64>}`* → `{type:'end'}`
 *   `{type:'error', name:'AbortError'|'Error', message}`（abort 一律 DOMException('Aborted','AbortError')）
 *
 * 错误文案：Electron 的 invoke 拒绝消息形如
 * 「Error invoking remote method 'novel:secret:set': Error: 系统钥匙串访问失败（写入）：…」，
 * 这里统一去掉外壳再抛，渲染层 `describeVaultError` 的「已带系统钥匙串前缀则原样透传」才生效。
 */

import { contextBridge, ipcRenderer } from 'electron';
import type { ElectronIpcBridge } from './env.js';

/** 去掉 Electron IPC 包装，只留主进程抛出的原文案。 */
function cleanIpcMessage(err: unknown): string {
  const raw =
    err && typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message
      : String(err ?? '');
  const matched = /^Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?([\s\S]*)$/.exec(raw);
  const text = (matched ? matched[1]! : raw).trim();
  return text || '未知错误';
}

/** 调 IPC 并把错误洗干净再抛。 */
async function invokeClean<T>(channel: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, args)) as T;
  } catch (err) {
    throw new Error(cleanIpcMessage(err));
  }
}

/** 把主世界回调形状的消息转成「结构化可跨桥」的普通对象（全是字符串 / 数字 / 数组）。 */
function toBridgeMessage(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  return raw;
}

/* ---------- 私有白名单桥（唯一会跨到主世界的东西；随 args 传入，不进 window） ---------- */

const bridge: ElectronIpcBridge = {
  app: {
    version: () => invokeClean<string>('novel:app:version'),
    platform: () => invokeClean<string>('novel:app:platform'),
  },
  window: {
    minimize: () => invokeClean('novel:window:minimize'),
    maximize: () => invokeClean('novel:window:maximize'),
    close: () => invokeClean('novel:window:close'),
    isMaximized: () => invokeClean<boolean>('novel:window:isMaximized'),
  },
  workspace: {
    load: () => invokeClean('novel:workspace:load'),
    save: (snapshot) => invokeClean('novel:workspace:save', { snapshot }),
    switchBranch: (workId, branchId) => invokeClean('novel:workspace:switchBranch', { workId, branchId }),
    loadBranch: (workId, branchId) => invokeClean('novel:workspace:loadBranch', { workId, branchId }),
    worksList: () => invokeClean('novel:workspace:worksList'),
    currentWorkId: () => invokeClean('novel:workspace:currentWorkId'),
    workOpen: (workId) => invokeClean('novel:workspace:workOpen', { workId }),
    workCreate: (id, name) => invokeClean('novel:workspace:workCreate', { id, name }),
    workRename: (workId, name) => invokeClean('novel:workspace:workRename', { workId, name }),
    workPin: (workId, pinned) => invokeClean('novel:workspace:workPin', { workId, pinned }),
    workDelete: (workId) => invokeClean('novel:workspace:workDelete', { workId }),
    workTrashList: () => invokeClean('novel:workspace:workTrashList'),
    workRestore: (trashId, newId) => invokeClean('novel:workspace:workRestore', { trashId, newId }),
    workTrashPurge: (trashId) => invokeClean('novel:workspace:workTrashPurge', { trashId }),
    workTrashEmpty: () => invokeClean('novel:workspace:workTrashEmpty'),
    providersList: () => invokeClean('novel:workspace:providersList'),
    providersSave: (list) => invokeClean('novel:workspace:providersSave', { list }),
    selectionGet: () => invokeClean('novel:workspace:selectionGet'),
    selectionSet: (selection) => invokeClean('novel:workspace:selectionSet', { selection }),
  },
  worldtree: {
    listBranches: (workId) => invokeClean('novel:worldtree:listBranches', { workId }),
    listNodes: (branchId) => invokeClean('novel:worldtree:listNodes', { branchId }),
    saveBranch: (branch) => invokeClean('novel:worldtree:saveBranch', { branch }),
    appendNode: (node) => invokeClean('novel:worldtree:appendNode', { node }),
    updateNodeProgress: (nodeId, progress) => invokeClean('novel:worldtree:updateNodeProgress', { nodeId, progress }),
    deleteNode: (nodeId) => invokeClean('novel:worldtree:deleteNode', { nodeId }),
    deleteNodeCascade: (nodeId) => invokeClean('novel:worldtree:deleteNodeCascade', { nodeId }),
    updateNodePlan: (nodeId, patch) => invokeClean('novel:worldtree:updateNodePlan', { nodeId, patch }),
    appendNodeRefs: (nodeId, paraIds) => invokeClean('novel:worldtree:appendNodeRefs', { nodeId, paraIds }),
    appendNodeMapDiffs: (nodeId, diffs) => invokeClean('novel:worldtree:appendNodeMapDiffs', { nodeId, diffs }),
    deleteBranch: (branchId) => invokeClean('novel:worldtree:deleteBranch', { branchId }),
    fork: (plan) => invokeClean('novel:worldtree:fork', { plan }),
  },
  secret: {
    set: (providerId, secret) => invokeClean('novel:secret:set', { providerId, secret }),
    get: (providerId) => invokeClean('novel:secret:get', { providerId }),
    has: (providerId) => invokeClean('novel:secret:has', { providerId }),
    delete: (providerId) => invokeClean('novel:secret:delete', { providerId }),
  },
  updater: {
    check: () => invokeClean('novel:updater:check'),
    openDownload: () => invokeClean('novel:updater:openDownload'),
  },
  http: {
    /**
     * 发起一条流式请求。主进程把 MessageChannelMain 的 port2 经
     * `webContents.postMessage('novel:http:port:<id>', null, [port2])` 送来，这里接住后
     * 把每条消息转给主世界的 onMessage 回调。返回 Promise（invoke 失败时把错误也转成
     * `{type:'error'}`，让主世界走同一套错误路径）。
     */
    start(id, url, method, headers, body, onMessage) {
      const channel = `novel:http:port:${id}`;
      let port: Electron.IpcRendererEvent['ports'][number] | null = null;
      const forward = (msg: unknown): void => {
        onMessage(toBridgeMessage(msg));
      };
      const onPort = (event: Electron.IpcRendererEvent): void => {
        const p = event.ports && event.ports[0];
        if (!p) {
          forward({ type: 'error', name: 'Error', message: '网络通道建立失败' });
          return;
        }
        port = p as unknown as typeof port;
        (p as unknown as { onmessage: ((ev: { data: unknown }) => void) | null }).onmessage = (ev) => {
          forward(ev.data);
        };
        (p as unknown as { start: () => void }).start();
      };
      ipcRenderer.once(channel, onPort);
      void ipcRenderer.invoke('novel:http:fetch', { id, url, method, headers, body }).catch((err) => {
        ipcRenderer.removeListener(channel, onPort);
        forward({ type: 'error', name: 'Error', message: cleanIpcMessage(err) });
      });
      return port;
    },
    abort(id) {
      ipcRenderer.send('novel:http:abort', { id });
    },
  },
};

/* ---------- 主世界装配（executeInMainWorld：func 会被序列化，不能引用外部运行时变量） ---------- */

const MAIN_WORLD_BOOTSTRAP = (rawBridge: unknown): void => {
  const b = rawBridge as ElectronIpcBridge;
  const w = window as unknown as { novel?: unknown };

  /** base64 → Uint8Array（chunk 走 base64 跨桥，二进制安全）。 */
  const decodeBase64 = (b64: string): Uint8Array => {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  };

  const makeError = (name: string, message: string): Error => {
    const text = message || '网络请求失败';
    if (name === 'AbortError') return new DOMException(text, 'AbortError') as unknown as Error;
    return new Error(text);
  };

  let seq = 0;

  const novel = {
    app: {
      version: (): Promise<string> => b.app.version(),
      platform: (): Promise<string> => b.app.platform(),
    },
    window: {
      minimize: (): Promise<void> => b.window.minimize(),
      maximize: (): Promise<void> => b.window.maximize(),
      close: (): Promise<void> => b.window.close(),
      isMaximized: (): Promise<boolean> => b.window.isMaximized(),
    },
    workspace: {
      load: (): Promise<unknown> => b.workspace.load(),
      save: (snapshot: unknown): Promise<unknown> => b.workspace.save(snapshot),
      switchBranch: (workId: string, branchId: string): Promise<unknown> =>
        b.workspace.switchBranch(workId, branchId),
      loadBranch: (workId: string, branchId: string): Promise<unknown> =>
        b.workspace.loadBranch(workId, branchId),
      worksList: (): Promise<unknown> => b.workspace.worksList(),
      currentWorkId: (): Promise<unknown> => b.workspace.currentWorkId(),
      workOpen: (workId: string): Promise<unknown> => b.workspace.workOpen(workId),
      workCreate: (id: string, name: string): Promise<unknown> => b.workspace.workCreate(id, name),
      workRename: (workId: string, name: string): Promise<unknown> =>
        b.workspace.workRename(workId, name),
      workPin: (workId: string, pinned: boolean): Promise<unknown> => b.workspace.workPin(workId, pinned),
      workDelete: (workId: string): Promise<unknown> => b.workspace.workDelete(workId),
      workTrashList: (): Promise<unknown> => b.workspace.workTrashList(),
      workRestore: (trashId: string, newId: string): Promise<unknown> =>
        b.workspace.workRestore(trashId, newId),
      workTrashPurge: (trashId: string): Promise<unknown> => b.workspace.workTrashPurge(trashId),
      workTrashEmpty: (): Promise<unknown> => b.workspace.workTrashEmpty(),
      providersList: (): Promise<unknown> => b.workspace.providersList(),
      providersSave: (list: unknown): Promise<unknown> => b.workspace.providersSave(list),
      selectionGet: (): Promise<unknown> => b.workspace.selectionGet(),
      selectionSet: (selection: unknown): Promise<unknown> => b.workspace.selectionSet(selection),
    },
    worldtree: {
      listBranches: (workId: string): Promise<unknown> => b.worldtree.listBranches(workId),
      listNodes: (branchId: string): Promise<unknown> => b.worldtree.listNodes(branchId),
      saveBranch: (branch: unknown): Promise<unknown> => b.worldtree.saveBranch(branch),
      appendNode: (node: unknown): Promise<unknown> => b.worldtree.appendNode(node),
      updateNodeProgress: (nodeId: string, progress: string): Promise<unknown> =>
        b.worldtree.updateNodeProgress(nodeId, progress),
      deleteNode: (nodeId: string): Promise<unknown> => b.worldtree.deleteNode(nodeId),
      deleteNodeCascade: (nodeId: string): Promise<unknown> => b.worldtree.deleteNodeCascade(nodeId),
      updateNodePlan: (nodeId: string, patch: unknown): Promise<unknown> =>
        b.worldtree.updateNodePlan(nodeId, patch),
      appendNodeRefs: (nodeId: string, paraIds: readonly string[]): Promise<unknown> =>
        b.worldtree.appendNodeRefs(nodeId, paraIds),
      appendNodeMapDiffs: (nodeId: string, diffs: readonly unknown[]): Promise<unknown> =>
        b.worldtree.appendNodeMapDiffs(nodeId, diffs),
      deleteBranch: (branchId: string): Promise<unknown> => b.worldtree.deleteBranch(branchId),
      fork: (plan: unknown): Promise<unknown> => b.worldtree.fork(plan),
    },
    secret: {
      set: (providerId: string, secret: string): Promise<unknown> => b.secret.set(providerId, secret),
      get: (providerId: string): Promise<unknown> => b.secret.get(providerId),
      has: (providerId: string): Promise<unknown> => b.secret.has(providerId),
      delete: (providerId: string): Promise<unknown> => b.secret.delete(providerId),
    },
    updater: {
      check: (): Promise<unknown> => b.updater.check(),
      // 零参数（冒烟断言 openDownload.length === 0）；目标 URL 由主进程决定。
      openDownload(): Promise<unknown> {
        return b.updater.openDownload();
      },
    },
    http: {
      fetch(input: unknown, init?: unknown): Promise<Response> {
        const url =
          typeof input === 'string'
            ? input
            : input && typeof input === 'object' && typeof (input as { url?: unknown }).url === 'string'
              ? (input as { url: string }).url
              : String(input ?? '');
        const opts = init && typeof init === 'object' ? (init as Record<string, unknown>) : {};
        const method = typeof opts.method === 'string' && opts.method ? opts.method.toUpperCase() : 'GET';
        const headers: Record<string, string> = {};
        if (opts.headers && typeof opts.headers === 'object') {
          const raw = opts.headers as Record<string, unknown>;
          for (const key of Object.keys(raw)) {
            const value = raw[key];
            if (typeof value === 'string') headers[key] = value;
          }
        }
        const body = typeof opts.body === 'string' ? opts.body : null;
        const signal = (opts.signal ?? null) as AbortSignal | null;
        const id = `h${(seq += 1)}-${Date.now().toString(36)}`;

        return new Promise<Response>((resolve, reject) => {
          let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
          let hasHead = false;
          let finished = false;
          let aborted = false;
          let nullBody = false;
          const queued: Array<Record<string, unknown>> = [];

          const abortUpstream = (): void => {
            if (aborted) return;
            aborted = true;
            try {
              b.http.abort(id);
            } catch {
              /* 已中止 */
            }
          };

          const deliver = (msg: Record<string, unknown>): void => {
            if (finished) return;
            const type = msg.type;
            if (type === 'chunk') {
              if (controller) {
                try {
                  controller.enqueue(decodeBase64(String(msg.data ?? '')));
                } catch {
                  /* 流已关闭 */
                }
              }
              return;
            }
            if (type === 'end') {
              finished = true;
              if (controller) {
                try {
                  controller.close();
                } catch {
                  /* 已关闭 */
                }
              }
              return;
            }
            if (type === 'error') {
              finished = true;
              const err = makeError(String(msg.name ?? 'Error'), String(msg.message ?? ''));
              if (controller) {
                try {
                  controller.error(err);
                } catch {
                  /* 已出错 */
                }
              }
            }
          };

          const handle = (msg: unknown): void => {
            if (!msg || typeof msg !== 'object') return;
            const m = msg as Record<string, unknown>;
            if (m.type === 'head') {
              if (hasHead) return;
              hasHead = true;
              const status = Number(m.status) || 200;
              const statusText = typeof m.statusText === 'string' ? m.statusText : '';
              const headerPairs = Array.isArray(m.headers) ? (m.headers as Array<[string, string]>) : [];
              nullBody = status === 204 || status === 205 || status === 304 || method === 'HEAD';
              if (nullBody) {
                // 204/205/304（以及 HEAD）不允许带 body，构造时传 null。
                finished = true;
                resolve(new Response(null, { status, statusText, headers: headerPairs }));
              } else {
                const stream = new ReadableStream<Uint8Array>({
                  start(c) {
                    controller = c;
                  },
                  cancel() {
                    abortUpstream();
                  },
                });
                resolve(new Response(stream, { status, statusText, headers: headerPairs }));
              }
              for (const pending of queued.splice(0)) deliver(pending);
              return;
            }
            if (!hasHead) {
              if (m.type === 'error') {
                // 还没拿到响应头就失败：直接 reject（不会再有 head 到来）。
                hasHead = true;
                finished = true;
                reject(makeError(String(m.name ?? 'Error'), String(m.message ?? '')));
                return;
              }
              queued.push(m);
              return;
            }
            deliver(m);
          };

          try {
            b.http.start(id, url, method, headers, body, handle);
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
            return;
          }
          if (signal) {
            if (signal.aborted) abortUpstream();
            else signal.addEventListener('abort', abortUpstream, { once: true });
          }
        });
      },
    },
  };

  // 只暴露 window.novel；bridge 仅存在于闭包里，不挂 window。
  w.novel = novel;
};

contextBridge.executeInMainWorld({ func: MAIN_WORLD_BOOTSTRAP, args: [bridge] });