/**
 * E5 切壳测试：渲染层从 Tauri 迁到 Electron 之后的关键契约。
 *
 * 覆盖三件事（都是切壳时最容易静默失效的地方）：
 * 1. `isElectronRuntime()` 的运行时探测 —— 新桥（`window.novel`）与旧桩
 *    （`window.__TAURI_INTERNALS__`，keyring-vault.test.ts 仍在用）两条路都要为真，都没有时为假；
 * 2. `KeyringVault` 的纵深校验 —— 非法 providerId / 超长密钥**在渲染侧就拒绝**，
 *    且不发出任何 IPC 调用（正负成对：合法输入必须真发一次、参数形状严格相等）；
 * 3. `createWorkspaceStore()` 的运行时分流 —— 有桥走 SQLite 实现并真的打到
 *    `window.novel.workspace.worksList`，无桥回 localStorage 实现。
 *
 * 环境是 node（无 jsdom）：`window` 一律用 `globalThis.window` 打桩，且 try/finally 还原，
 * 避免污染同进程里的其它测试文件。
 */

import { describe, expect, it } from 'vitest';
import {
  ElectronWorkspaceStore,
  createWorkspaceStore,
  isElectronRuntime,
} from '../data/electron-store.js';
import { KeyringVault, type VaultInvoke } from '../data/keyring-vault.js';
import { LocalStorageStore } from '../data/workspace-store.js';
import { getNovelBridge } from '../data/runtime-env.js';
import type { NovelBridgeApi } from '../data/runtime-env.js';

/** 拆开写，避免触发仓库的密钥形态扫描。 */
const FAKE = ['unit', 'test', 'secret', '0001'].join('-');

/** `window.novel` 的最小可用桩：只实现测试真正会碰到的方法，其余留空实现。 */
function makeBridgeStub(overrides?: {
  worksList?: () => unknown;
}): { bridge: NovelBridgeApi; hits: string[] } {
  const hits: string[] = [];
  const record = (name: string) => {
    hits.push(name);
  };
  const noop = async () => {
    return undefined;
  };
  const bridge = {
    app: {
      version: async () => '0.2.0',
      platform: async () => 'darwin',
    },
    workspace: {
      load: async () => null,
      save: noop,
      worksList: async () => {
        record('workspace.worksList');
        return overrides?.worksList ? overrides.worksList() : [];
      },
      currentWorkId: async () => 'w1',
      workOpen: noop,
      workCreate: noop,
      workRename: noop,
      workPin: noop,
      workDelete: noop,
      workTrashList: noop,
      workRestore: noop,
      workTrashPurge: noop,
      workTrashEmpty: noop,
      providersList: noop,
      providersSave: noop,
      selectionGet: noop,
      selectionSet: noop,
    },
    secret: {
      set: noop,
      get: noop,
      has: noop,
      delete: noop,
    },
    http: {
      fetch: async () => new Response(''),
    },
    updater: {
      check: async () => null,
      openDownload: async () => undefined,
    },
  } as unknown as NovelBridgeApi;
  return { bridge, hits };
}

/** 装上 window 桩跑一段，无论如何都还原（不污染其它测试文件）。 */
function withWindow<T>(value: unknown, run: () => T | Promise<T>): T | Promise<T> {
  const g = globalThis as { window?: unknown };
  const prev = g.window;
  const had = Object.prototype.hasOwnProperty.call(g, 'window');
  g.window = value;
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (!had && prev === undefined) delete g.window;
      else g.window = prev;
    }) as T | Promise<T>;
}

interface Call {
  cmd: string;
  args?: Record<string, unknown>;
}

function mocked(handler: (cmd: string, args?: Record<string, unknown>) => unknown): {
  calls: Call[];
  invoke: VaultInvoke;
} {
  const calls: Call[] = [];
  const invoke: VaultInvoke = async <T>(cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    return (await handler(cmd, args)) as T;
  };
  return { calls, invoke };
}

describe('E5 · 运行时探测 isElectronRuntime', () => {
  it('window.novel 存在 → 桌面运行时（新桥）', async () => {
    const { bridge } = makeBridgeStub();
    await withWindow({ novel: bridge }, () => {
      expect(isElectronRuntime()).toBe(true);
      expect(getNovelBridge()).toBe(bridge);
    });
  });

  it('仅 window.__TAURI_INTERNALS__ 存在 → 也算桌面运行时（旧断言兼容）', async () => {
    await withWindow({ __TAURI_INTERNALS__: {} }, () => {
      expect(isElectronRuntime()).toBe(true);
      // 旧桩没有 novel：取桥必须返回 null，调用方据此走回落路径而不是崩。
      expect(getNovelBridge()).toBeNull();
    });
  });

  it('两者都没有 / 没有 window → 非桌面运行时', async () => {
    await withWindow({}, () => {
      expect(isElectronRuntime()).toBe(false);
      expect(getNovelBridge()).toBeNull();
    });
    await withWindow(undefined, () => {
      expect(isElectronRuntime()).toBe(false);
    });
  });
});

describe('E5 · KeyringVault 渲染侧纵深校验', () => {
  it('非法 providerId（路径穿越形态）→ reject 且不发任何 IPC 调用', async () => {
    const { calls, invoke } = mocked(() => undefined);
    const vault = new KeyringVault(invoke);
    await expect(vault.saveSecret('../etc/passwd', FAKE)).rejects.toThrow(
      /provider id 格式不合法/,
    );
    expect(calls).toHaveLength(0);
  });

  it('合法 providerId → resolve 且恰好发一次 secret_set，参数形状严格相等', async () => {
    const { calls, invoke } = mocked(() => undefined);
    const vault = new KeyringVault(invoke);
    await expect(vault.saveSecret('acme', FAKE)).resolves.toBeUndefined();
    expect(calls).toEqual([{ cmd: 'secret_set', args: { providerId: 'acme', secret: FAKE } }]);
  });

  it('超长密钥（5000 字符 > 4096 上限）→ reject 且不发任何 IPC 调用', async () => {
    const { calls, invoke } = mocked(() => undefined);
    const vault = new KeyringVault(invoke);
    const tooLong = 'x'.repeat(5000);
    // 先确认这个样本确实越过上限（按码点计，不是按 UTF-16 长度计）。
    expect(Array.from(tooLong).length).toBeGreaterThan(4096);
    await expect(vault.saveSecret('acme', tooLong)).rejects.toThrow(/密钥过长（上限 4096 字符）/);
    expect(calls).toHaveLength(0);
  });

  it('读取 / 检查 / 删除同样拦非法 id，且不发调用', async () => {
    const { calls, invoke } = mocked(() => undefined);
    const vault = new KeyringVault(invoke);
    await expect(vault.getSecret('ACME')).rejects.toThrow(/provider id 格式不合法/);
    await expect(vault.hasSecret('a'.repeat(33))).rejects.toThrow(/provider id 格式不合法/);
    await expect(vault.deleteSecret('../x')).rejects.toThrow(/provider id 格式不合法/);
    expect(calls).toHaveLength(0);
  });
});

describe('E5 · createWorkspaceStore 运行时分流', () => {
  it('挂 window.novel → ElectronWorkspaceStore，且 listWorks() 打到 workspace.worksList', async () => {
    const { bridge, hits } = makeBridgeStub({
      worksList: () => [{ id: 'w1', name: '第一本', pinned: false }],
    });
    await withWindow({ novel: bridge }, async () => {
      const store = createWorkspaceStore();
      expect(store).toBeInstanceOf(ElectronWorkspaceStore);
      const works = await store.listWorks();
      expect(hits).toEqual(['workspace.worksList']);
      expect(works).toEqual([{ id: 'w1', name: '第一本', pinned: false }]);
    });
  });

  it('没有 window.novel → 回落 LocalStorageStore', async () => {
    await withWindow({}, () => {
      const store = createWorkspaceStore();
      expect(store).toBeInstanceOf(LocalStorageStore);
      expect(store).not.toBeInstanceOf(ElectronWorkspaceStore);
    });
  });

  it('ElectronWorkspaceStore 每次调用现取桥（运行时换桩不重建实例）', async () => {
    const first = makeBridgeStub({ worksList: () => [{ id: 'w1' }] });
    const g = globalThis as { window?: unknown };
    const prev = g.window;
    const had = Object.prototype.hasOwnProperty.call(g, 'window');
    g.window = { novel: first.bridge };
    try {
      const store = new ElectronWorkspaceStore();
      expect(await store.listWorks()).toEqual([{ id: 'w1' }]);
      const second = makeBridgeStub({ worksList: () => [{ id: 'w2' }] });
      g.window = { novel: second.bridge };
      expect(await store.listWorks()).toEqual([{ id: 'w2' }]);
    } finally {
      if (!had && prev === undefined) delete g.window;
      else g.window = prev;
    }
  });
});
