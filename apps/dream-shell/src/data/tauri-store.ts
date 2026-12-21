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
  type TrashedWorkMeta,
  type WorkMeta,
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

  /* ---- 多书（书架）：桌面 SQLite 语义命令 ---- */

  async listWorks(): Promise<WorkMeta[]> {
    return invoke<WorkMeta[]>('works_list');
  }

  async currentWorkId(): Promise<string> {
    return invoke<string>('current_work_id');
  }

  async openWork(id: string): Promise<WorkspaceSnapshot | null> {
    // Rust work_open 会写 current_work_id 并返回该书快照。
    return invoke<WorkspaceSnapshot | null>('work_open', { workId: id });
  }

  async createWork(id: string, name: string): Promise<string> {
    return invoke<string>('work_create', { id, name });
  }

  async renameWork(id: string, name: string): Promise<void> {
    await invoke('work_rename', { workId: id, name });
  }

  async pinWork(id: string, pinned: boolean): Promise<void> {
    await invoke('work_pin', { workId: id, pinned });
  }

  async deleteWork(id: string): Promise<void> {
    await invoke('work_delete', { workId: id });
  }

  async listWorkTrash(): Promise<TrashedWorkMeta[]> {
    return invoke<TrashedWorkMeta[]>('work_trash_list');
  }

  async restoreWork(trashId: string, newId: string): Promise<string> {
    return invoke<string>('work_restore', { trashId, newId });
  }

  async purgeWork(trashId: string): Promise<void> {
    await invoke('work_trash_purge', { trashId });
  }

  async emptyWorkTrash(): Promise<void> {
    await invoke('work_trash_empty');
  }
}

/**
 * 按运行时选择数据层实现：Tauri 桌面端 → SQLite（TauriWorkspaceStore）；
 * 浏览器 / 静态网页 → localStorage（LocalStorageStore，与 v0.1 行为一致）。
 */
export function createWorkspaceStore(): WorkspacePort {
  return isTauriRuntime() ? new TauriWorkspaceStore() : new LocalStorageStore();
}
