/**
 * 桌面端（Tauri 2）WorkspacePort 实现：把前端数据读写经语义化 invoke 落到本地 SQLite。
 *
 * 与浏览器版 LocalStorageStore 实现同一 WorkspacePort 接口，UI/app.js 无需区分。
 * 命令定义见 apps/dream-shell/src-tauri/src/lib.rs（workspace_load / workspace_save /
 * providers_list / providers_save / selection_get / selection_set / legacy_import）。
 *
 * 密钥不经过本层：SQLite 不存密钥；桌面端密钥由系统钥匙串保存（SecretVaultPort → KeyringVault），
 * 浏览器端由 MemoryVault 保持会话内存。
 */

import { invoke } from '@tauri-apps/api/core';
import type { ProviderConfig } from '@novel/dream-core';
import type { ModelSelection } from '../provider-store.js';
import { isTauriRuntime } from './tauri-env.js';
import {
  LocalStorageStore,
  type LegacyRawData,
  type WorkspacePort,
  type WorkspaceSnapshot,
} from './workspace-store.js';

export { isTauriRuntime };

export class TauriWorkspaceStore implements WorkspacePort {
  async loadWorkspace(): Promise<WorkspaceSnapshot | null> {
    return invoke<WorkspaceSnapshot | null>('workspace_load');
  }

  async saveWorkspace(snapshot: WorkspaceSnapshot): Promise<void> {
    await invoke('workspace_save', { snapshot });
  }

  async importLegacy(raw: LegacyRawData): Promise<WorkspaceSnapshot | null> {
    return invoke<WorkspaceSnapshot | null>('legacy_import', { raw });
  }

  async listProviders(): Promise<ProviderConfig[]> {
    return invoke<ProviderConfig[]>('providers_list');
  }

  async saveProviders(list: ProviderConfig[]): Promise<void> {
    await invoke('providers_save', { list });
  }

  async getSelection(): Promise<ModelSelection> {
    return invoke<ModelSelection>('selection_get');
  }

  async setSelection(selection: ModelSelection): Promise<void> {
    await invoke('selection_set', { selection });
  }
}

/**
 * 按运行时选择数据层实现：Tauri 桌面端 → SQLite（TauriWorkspaceStore）；
 * 浏览器 / 静态网页 → localStorage（LocalStorageStore，与 v0.1 行为一致）。
 */
export function createWorkspaceStore(): WorkspacePort {
  return isTauriRuntime() ? new TauriWorkspaceStore() : new LocalStorageStore();
}
