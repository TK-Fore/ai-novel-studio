/**
 * 插件上下文与定义（E7）。
 *
 * `definePlugin(manifest, setup)` → `setup(ctx)` 返回 `dispose()`；
 * 宿主在 enable 时跑 setup、disable/uninstall 时跑 dispose（全 Disposable）。
 * 内置与第三方同机制：注册表里只有 manifest，setup 由装配层 attachSetup 挂上。
 */

import type { PluginManifest } from './manifest';

/** 额外遮挡判定：返回 true = 这一帧浮标应让位（并进 blockedFor 结果）。 */
export type PluginBlocker = () => boolean;

export interface PluginCtx {
  readonly pluginId: string;
  readonly manifest: PluginManifest;
  /** 注册一个 blocker，返回撤销函数（disable 时宿主也会统一撤销）。 */
  registerBlocker(fn: PluginBlocker): () => void;
}

/** setup 返回 dispose；返回 void 视为无需清理。 */
export type PluginSetup = (ctx: PluginCtx) => (() => void) | void;

export interface PluginDefinition {
  manifest: PluginManifest;
  setup?: PluginSetup;
}

export function definePlugin(manifest: PluginManifest, setup?: PluginSetup): PluginDefinition {
  return { manifest, setup };
}
