/**
 * 插件宿主（E7）：注册表 + 生命周期（install → enable → disable → uninstall）+ 状态持久化 + blocker 聚合。
 *
 * 口径（产品《里程碑与插件规则》§3.2–3.4）：
 *  - 内置与第三方同机制；内置插件只许禁用、不许卸载（避免把界面删残）；
 *  - 禁用 = 入口消失、数据保留；卡上标「已禁用 · 启用可恢复」；卸载只给第三方：
 *    二次确认后 dispose、从注册表摘掉、撤销 blocker、删掉该插件的持久化状态；
 *  - 首次启用弹一次权限说明（宿主不碰 DOM：返回 needsConfirm，由调用方弹完后 confirmed:true 再来）；
 *  - blocker 聚合：启用插件经 ctx.registerBlocker 注册的判定并进 blockedFor 结果；disable 统一撤销；
 *  - 状态键独立于 STORAGE_KEYS（不能动那 7 个现网键），存 `{ enabled, prompted }`。
 */

import { useSyncExternalStore } from 'react';
import { createStore } from '../store';
import type { PersistService } from '../services/persist';
import { persist as defaultPersist } from '../services/persist';
import { definePlugin, type PluginBlocker, type PluginCtx, type PluginDefinition } from './context';
import type { PluginManifest } from './manifest';
import { BUILTIN_PLUGIN_MANIFESTS } from './registry';

/** 插件状态键（独立于 STORAGE_KEYS 的 7 个现网键；值形态见下）。 */
export const PLUGIN_STATE_KEY = 'ai-novel-studio:plugins-v1';

/** 「已禁用 · 启用可恢复」卡片副标（产品 §3.2 原文）。 */
export const DISABLED_NOTE = '已禁用 · 启用可恢复';

export interface PluginVM extends PluginManifest {
  enabled: boolean;
  /** 第三方 / 可卸插件才为 true；内置插件恒 false（只许禁用）。 */
  canUninstall: boolean;
  /** 卡片状态行：启用时给一句话，禁用时就是那句固定文案。 */
  statusText: string;
}

export interface PluginHostSnapshot {
  items: readonly PluginVM[];
}

export interface SetEnabledResult {
  ok: boolean;
  /** 需要先给用户看权限说明（首次启用）；此时未启用，调用方确认后带 confirmed:true 再来。 */
  needsConfirm?: boolean;
  manifest?: PluginManifest;
  /** 被锁定（theme-layout）等拒绝原因。 */
  reason?: 'unknown' | 'locked' | 'needs-confirm';
}

export interface UninstallResult {
  ok: boolean;
  reason?: 'unknown' | 'builtin';
}

export interface PluginHostOptions {
  persist?: PersistService;
  storageKey?: string;
  builtins?: readonly PluginManifest[];
}

export interface PluginHost {
  /** 注册一份插件定义（同 id 重复 → false）。内置清单在创建时已注册。 */
  register(def: PluginDefinition): boolean;
  isRegistered(id: string): boolean;
  isEnabled(id: string): boolean;
  /** 是否还需要弹首次启用权限说明。 */
  needsPrompt(id: string): boolean;
  setEnabled(id: string, enabled: boolean, opts?: { confirmed?: boolean }): SetEnabledResult;
  /** 仅第三方插件可卸载：dispose → 摘注册表 → 撤 blocker → 删该插件持久化状态。 */
  uninstall(id: string): UninstallResult;
  list(): PluginVM[];
  getSnapshot(): PluginHostSnapshot;
  subscribe(listener: () => void): () => void;
  /** 已启用插件注册的 blocker 任一成立 → true（并入 blockedFor 结果）。 */
  isBlocked(): boolean;
  /** 所有插件 dispose（宿主级清理）。 */
  dispose(): void;
}

interface StoredState {
  enabled?: Record<string, boolean>;
  prompted?: string[];
}

function readStored(p: PersistService, key: string): StoredState {
  const raw = p.getJSON<StoredState>(key);
  if (!raw || typeof raw !== 'object') return {};
  const enabled: Record<string, boolean> = {};
  if (raw.enabled && typeof raw.enabled === 'object') {
    for (const [id, v] of Object.entries(raw.enabled)) if (typeof v === 'boolean') enabled[id] = v;
  }
  const prompted = Array.isArray(raw.prompted) ? raw.prompted.filter((x): x is string => typeof x === 'string') : [];
  return { enabled, prompted };
}

export function createPluginHost(opts: PluginHostOptions = {}): PluginHost {
  const p = opts.persist ?? defaultPersist;
  const key = opts.storageKey ?? PLUGIN_STATE_KEY;
  const stored = readStored(p, key);
  const overrides: Record<string, boolean> = stored.enabled ?? {};
  const prompted = new Set<string>(stored.prompted ?? []);

  const defs = new Map<string, PluginDefinition>();
  const disposers = new Map<string, Array<() => void>>();
  const blockers = new Map<string, Set<PluginBlocker>>();
  const running = new Set<string>();

  const store = createStore<PluginHostSnapshot>({ items: [] });

  const save = (): void => {
    p.setJSON(key, { enabled: { ...overrides }, prompted: [...prompted] });
  };

  const enabledOf = (m: PluginManifest): boolean => {
    if (m.locked) return true;
    if (Object.prototype.hasOwnProperty.call(overrides, m.id)) return overrides[m.id] === true;
    return m.defaultEnabled === true;
  };

  const buildItems = (): PluginVM[] => {
    const out: PluginVM[] = [];
    for (const def of defs.values()) {
      const m = def.manifest;
      const enabled = enabledOf(m);
      out.push({
        ...m,
        enabled,
        canUninstall: m.builtin !== true,
        statusText: enabled ? (m.locked ? '始终开启 · 纯外观' : '已启用') : DISABLED_NOTE,
      });
    }
    return out;
  };

  const publish = (): void => {
    // 快照每次整体重建（items 数组身份变化 → 订阅者重渲染；无变化时可用 size 对比短路）
    store.setState({ items: buildItems() });
  };

  const makeCtx = (manifest: PluginManifest): PluginCtx => ({
    pluginId: manifest.id,
    manifest,
    registerBlocker(fn: PluginBlocker): () => void {
      let set = blockers.get(manifest.id);
      if (!set) {
        set = new Set();
        blockers.set(manifest.id, set);
      }
      set.add(fn);
      return () => {
        set!.delete(fn);
      };
    },
  });

  const runSetup = (def: PluginDefinition): void => {
    if (running.has(def.manifest.id)) return;
    running.add(def.manifest.id);
    const offs: Array<() => void> = [];
    if (def.setup) {
      try {
        const d = def.setup(makeCtx(def.manifest));
        if (typeof d === 'function') offs.push(d);
      } catch {
        /* 插件自己的 setup 炸了：不拦宿主（等同无 setup） */
      }
    }
    disposers.set(def.manifest.id, offs);
  };

  const teardown = (id: string): void => {
    const offs = disposers.get(id) ?? [];
    disposers.delete(id);
    for (const off of offs.reverse()) {
      try {
        off();
      } catch {
        /* dispose 失败不拦卸载 */
      }
    }
    blockers.delete(id);
    running.delete(id);
  };

  // 创建时注册内置清单
  for (const m of opts.builtins ?? BUILTIN_PLUGIN_MANIFESTS) defs.set(m.id, definePlugin(m));
  // 启动时：默认开/已被用户开着的内置插件记一次「已告知」（它们不是用户点开的，重开不再弹）
  for (const def of defs.values()) {
    if (enabledOf(def.manifest)) prompted.add(def.manifest.id);
  }
  store.setState({ items: buildItems() });

  const host: PluginHost = {
    register(def) {
      if (!def || !def.manifest || !def.manifest.id) return false;
      if (defs.has(def.manifest.id)) return false;
      defs.set(def.manifest.id, def);
      if (enabledOf(def.manifest)) runSetup(def);
      publish();
      return true;
    },
    isRegistered(id) {
      return defs.has(id);
    },
    isEnabled(id) {
      const def = defs.get(id);
      return !!def && enabledOf(def.manifest);
    },
    needsPrompt(id) {
      const def = defs.get(id);
      if (!def) return false;
      if (enabledOf(def.manifest)) return false;
      if (prompted.has(id)) return false;
      return def.manifest.permissions.length > 0;
    },
    setEnabled(id, enabled, o) {
      const def = defs.get(id);
      if (!def) return { ok: false, reason: 'unknown' };
      const m = def.manifest;
      if (m.locked && !enabled) return { ok: false, reason: 'locked', manifest: m };
      const cur = enabledOf(m);
      if (enabled) {
        if (!cur && host.needsPrompt(id) && !(o && o.confirmed)) {
          return { ok: false, needsConfirm: true, reason: 'needs-confirm', manifest: m };
        }
        if (!cur) {
          overrides[id] = true;
          prompted.add(id);
          runSetup(def);
          save();
          publish();
        }
        return { ok: true, manifest: m };
      }
      // 禁用：关掉 setup 的一切（含 blocker），数据与开关之外的持久化保留
      if (cur) {
        overrides[id] = false;
        teardown(id);
        save();
        publish();
      }
      return { ok: true, manifest: m };
    },
    uninstall(id) {
      const def = defs.get(id);
      if (!def) return { ok: false, reason: 'unknown' };
      if (def.manifest.builtin) return { ok: false, reason: 'builtin' };
      teardown(id);
      defs.delete(id);
      delete overrides[id];
      prompted.delete(id);
      save();
      publish();
      return { ok: true };
    },
    list() {
      return buildItems();
    },
    getSnapshot() {
      return store.getState();
    },
    subscribe(listener) {
      return store.subscribe(listener);
    },
    isBlocked() {
      for (const set of blockers.values()) {
        for (const fn of set) {
          try {
            if (fn()) return true;
          } catch {
            /* 插件 blocker 自己炸了：当作没挡（不连坐其他浮标） */
          }
        }
      }
      return false;
    },
    dispose() {
      for (const id of [...running]) teardown(id);
      defs.clear();
      publish();
    },
  };
  return host;
}

/** 应用级单例（组合根与 useBlocked 共用；测试用 createPluginHost 建隔离件）。 */
export const pluginHost: PluginHost = createPluginHost();

/** React 订阅整份插件快照（items 引用变才重渲染）。 */
export function usePluginHost(host: PluginHost = pluginHost): PluginHostSnapshot {
  return useSyncExternalStore(host.subscribe, host.getSnapshot, host.getSnapshot);
}
