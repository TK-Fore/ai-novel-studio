/**
 * 数据契约（camelCase JSON）—— 与渲染层 `apps/dream-shell/src/data/workspace-store.ts` 的
 * `WorkspaceSnapshot / WorkMeta / TrashedWorkMeta` 逐字段对齐，字段顺序也与旧 Rust
 * 结构体的 serde 输出一致（docs, activeId, exportOpts, trash）。
 *
 * 取消「Tauri → Electron 数据迁移」后，schema 从 1 起；这些类型是主进程 ↔ 渲染层唯一的
 * 数据形状约定（preload 白名单不校验结构，靠这一层 + 调用方保证）。
 */

export interface SnapshotPara {
  id: string;
  text: string;
  ai: boolean;
}

export interface SnapshotDoc {
  id: string;
  title: string;
  paras: SnapshotPara[];
  /** schema v3：章归属分枝（缺省 = 'main'）。 */
  branchId?: string;
  /** schema v3：章绑定的节点 id（null / 缺省 = 未绑定）。 */
  nodeId?: string | null;
  /** schema v3：删节点选 B 后的「待重新分节点」标记。 */
  pendingSplit?: boolean;
  /** schema v3：分岔复制来源章 id（可追溯）。 */
  originChapterId?: string;
}

export interface ExportOpts {
  indent: boolean;
  blank: boolean;
  skipEmpty: boolean;
}

/** 回收站章节：被删章节的完整内容 + 删除时间（epoch ms）+ 删除前在 docs 中的下标。 */
export interface TrashDoc {
  id: string;
  title: string;
  paras: SnapshotPara[];
  deletedAt: number;
  origIndex: number;
  /** schema v3：恢复时按原值写回（缺省 main / 未绑定）。 */
  branchId?: string;
  nodeId?: string | null;
  pendingSplit?: boolean;
}

export interface WorkspaceSnapshot {
  docs: SnapshotDoc[];
  activeId: string;
  exportOpts: ExportOpts;
  trash: TrashDoc[];
  /** schema v3：当前工作集所在分枝（缺省 = 'main'）；docs 即该枝的章（按 position）。 */
  activeBranchId?: string;
}

export interface WorkMeta {
  id: string;
  name: string;
  pinned: boolean;
  updatedAt: string;
  chapterCount: number;
  charCount: number;
}

export interface TrashedWorkMeta {
  id: string;
  name: string;
  deletedAt: number;
  origSortOrder: number;
  chapterCount: number;
}

export interface ModelEntry {
  id: string;
  label?: string;
}

/** 提供商配置：**无密钥字段**（密钥只走系统钥匙串，绝不进 SQLite）。 */
export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  models: ModelEntry[];
}

/** 与渲染层 ModelSelection 联合类型对齐：{kind:'mock'} | {kind:'provider',providerId,modelId}。 */
export type ModelSelection =
  | { kind: 'mock' }
  | { kind: 'provider'; providerId: string; modelId: string };

export const DEFAULT_EXPORT_OPTS: ExportOpts = { indent: true, blank: true, skipEmpty: true };