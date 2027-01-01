/**
 * 桌面端（Electron）WorkspacePort 实现：把前端读写经 `window.novel.workspace.*` 落到主进程 SQLite。
 *
 * 与浏览器版 LocalStorageStore 实现同一 WorkspacePort 接口，UI / app.js 无需区分。
 * 主进程侧实现在 electron/ipc/workspace.ts + electron/db/（better-sqlite3），语义与旧 Tauri 命令一致。
 *
 * 密钥不经过本层：SQLite 不存密钥；桌面端密钥由主进程 safeStorage 保存
 * （SecretVaultPort → KeyringVault → window.novel.secret.*），浏览器端由 MemoryVault 保持会话内存。
 *
 * 兼容说明：`importLegacy` 只返回当前快照 —— 已取消「Tauri → Electron 数据迁移」，
 * 不再有 legacy_import 命令（Electron 侧 schema 从 1 起，不做旧库升级）。
 */

import type { ProviderConfig } from '@novel/dream-core';
import type { ModelSelection } from '../provider-store.js';
import { getNovelBridge, isElectronRuntime, type NovelBridgeApi } from './runtime-env.js';
import {
  LocalStorageStore,
  type ForkCommitPlan,
  type LegacyRawData,
  type TrashedWorkMeta,
  type WorkMeta,
  type WorkspacePort,
  type WorkspaceSnapshot,
} from './workspace-store.js';

export { isElectronRuntime };

export class ElectronWorkspaceStore implements WorkspacePort {
  /** 每次调用现取 `window.novel`：测试可在运行时替换桩，而不必重建实例。 */
  private api(): NovelBridgeApi {
    const bridge = getNovelBridge();
    if (!bridge) throw new Error('桌面运行时不可用（window.novel 未注入）');
    return bridge;
  }

  async loadWorkspace(): Promise<WorkspaceSnapshot | null> {
    return (await this.api().workspace.load()) as WorkspaceSnapshot | null;
  }

  async saveWorkspace(snapshot: WorkspaceSnapshot): Promise<void> {
    await this.api().workspace.save(snapshot);
  }

  /* ---- v3 分枝（FR-01 切枝 / FR-02 分岔）：桌面端落到主进程 SQLite ---- */

  async switchBranch(workId: string, branchId: string): Promise<WorkspaceSnapshot | null> {
    return (await this.api().workspace.switchBranch(workId, branchId)) as WorkspaceSnapshot | null;
  }

  async loadBranch(workId: string, branchId: string): Promise<WorkspaceSnapshot | null> {
    return (await this.api().workspace.loadBranch(workId, branchId)) as WorkspaceSnapshot | null;
  }

  async forkBranch(plan: ForkCommitPlan): Promise<{ ok: boolean; code?: string }> {
    const wt = this.api().worldtree;
    if (!wt) return { ok: false, code: 'unsupported' };
    return (await wt.fork(plan)) as { ok: boolean; code?: string };
  }

  /** 已取消 legacy 迁移：桌面端以 SQLite 为唯一权威来源，直接返回当前快照。 */
  async importLegacy(_raw: LegacyRawData): Promise<WorkspaceSnapshot | null> {
    return this.loadWorkspace();
  }

  async listProviders(): Promise<ProviderConfig[]> {
    return (await this.api().workspace.providersList()) as ProviderConfig[];
  }

  async saveProviders(list: ProviderConfig[]): Promise<void> {
    await this.api().workspace.providersSave(list);
  }

  async getSelection(): Promise<ModelSelection> {
    return (await this.api().workspace.selectionGet()) as ModelSelection;
  }

  async setSelection(selection: ModelSelection): Promise<void> {
    await this.api().workspace.selectionSet(selection);
  }

  /* ---- 多书（书架）：桌面 SQLite 语义命令 ---- */

  async listWorks(): Promise<WorkMeta[]> {
    return (await this.api().workspace.worksList()) as WorkMeta[];
  }

  async currentWorkId(): Promise<string> {
    return String(await this.api().workspace.currentWorkId());
  }

  async openWork(id: string): Promise<WorkspaceSnapshot | null> {
    // 主进程 workOpen 会写 current_work_id 并返回该书快照。
    return (await this.api().workspace.workOpen(id)) as WorkspaceSnapshot | null;
  }

  async createWork(id: string, name: string): Promise<string> {
    return String(await this.api().workspace.workCreate(id, name));
  }

  async renameWork(id: string, name: string): Promise<void> {
    await this.api().workspace.workRename(id, name);
  }

  async pinWork(id: string, pinned: boolean): Promise<void> {
    await this.api().workspace.workPin(id, pinned);
  }

  async deleteWork(id: string): Promise<void> {
    await this.api().workspace.workDelete(id);
  }

  async listWorkTrash(): Promise<TrashedWorkMeta[]> {
    return (await this.api().workspace.workTrashList()) as TrashedWorkMeta[];
  }

  async restoreWork(trashId: string, newId: string): Promise<string> {
    return String(await this.api().workspace.workRestore(trashId, newId));
  }

  async purgeWork(trashId: string): Promise<void> {
    await this.api().workspace.workTrashPurge(trashId);
  }

  async emptyWorkTrash(): Promise<void> {
    await this.api().workspace.workTrashEmpty();
  }
}

/**
 * 按运行时选择数据层实现：Electron 桌面端 → SQLite（ElectronWorkspaceStore）；
 * 浏览器 / 静态网页 → localStorage（LocalStorageStore，与 v0.1 行为一致）。
 */
export function createWorkspaceStore(): WorkspacePort {
  return isElectronRuntime() ? new ElectronWorkspaceStore() : new LocalStorageStore();
}