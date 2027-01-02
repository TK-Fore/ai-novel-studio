/**
 * 工作区数据层接口（WorkspacePort）—— 把散落在 app.js / localStorage 的读写收口到一处。
 *
 * 设计目标：本地实现（LocalStorageStore）行为与 v0.1 完全一致、零回归；未来 Tauri SQLite
 * 只需实现同一个 WorkspacePort 即可无缝替换，app.js 与 UI 无需改动。
 *
 * 安全边界：
 * - 本层只管「配置与内容」，绝不碰密钥。密钥走 secret-vault.ts 的 SecretVaultPort
 *   （桌面端系统钥匙串 / 浏览器端会话内存），本层任何存储键都不含密钥。
 * - ProviderConfig 里没有密钥字段；listProviders/saveProviders 落盘的仍是白名单裁剪后的配置。
 *
 * 零 DOM 依赖：storage 可注入，能在 node/vitest 下完整测试。
 */

import {
  loadProviders as loadProvidersFromStore,
  loadSelection as loadSelectionFromStore,
  saveProviders as saveProvidersToStore,
  saveSelection as saveSelectionToStore,
  type ModelSelection,
} from '../provider-store.js';
import type { ProviderConfig } from '@novel/dream-core';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { sanitizeTrashEntries, type TrashEntry } from '../shell/trash.js';
import { applyForkToStorage } from './world-tree-store.js';

/* ================= 存储键（与 v0.1 app.js 完全一致，不得改名，否则读不到历史数据） ================= */

export const LS_KEYS = {
  workspace: 'ai-novel-studio:workspace',
  theme: 'ai-novel-studio:theme',
  fontSize: 'ai-novel-studio:editor-font-size',
  originCollapsed: 'ai-novel-studio:origin-collapsed',
  sidebarCollapsed: 'ai-novel-studio:sidebar-collapsed',
  lastDark: 'ai-novel-studio:last-dark',
  lastLight: 'ai-novel-studio:last-light',
  providers: 'dream-shell.providers',
  selection: 'dream-shell.model-selection',
} as const;

/** 需要迁移归档的全部 legacy 键（供 SQLite 迁移保留原始数据）。 */
export const LEGACY_KEYS: readonly string[] = Object.values(LS_KEYS);

/**
 * 多书（书架）专用键，**故意不进 LEGACY_KEYS**：它们是 v0.3 新数据，
 * 不是需要从 localStorage 迁往 SQLite 的 v0.1 legacy 键；桌面端书架走 SQLite。
 * works 键存元数据 + 回收站；每本书正文存 `ai-novel-studio:work:<id>`（与 workspace 键兼容的格式）。
 */
export const BOOK_KEYS = {
  works: 'ai-novel-studio:works',
  workPrefix: 'ai-novel-studio:work:',
} as const;

/**
 * v3 分枝章节缓存（浏览器端多枝存储）：`{ [workId]: { [branchId]: { docs, activeId } } }`。
 * 当前枝始终以 workspace 键为权威；切枝时把旧枝放进这里，目标枝从这里换回 workspace 键。
 * 桌面端不用该键（SQLite chapters.branch_id 按枝存）。
 */
export const BRANCH_DOCS_KEY = 'ai-novel-studio:branch-docs-v1';

/* ================= 领域类型（对齐 app.js 的 state.docs / activeId / exportOpts） ================= */

export interface WorkspacePara {
  id: string;
  text: string;
  ai: boolean;
}

export interface WorkspaceDoc {
  id: string;
  title: string;
  paras: WorkspacePara[];
  /** schema v3：章归属分枝（缺省 = 'main'）。 */
  branchId?: string;
  /** schema v3：绑定的节点 id（null / 缺省 = 未绑定）。 */
  nodeId?: string | null;
  /** schema v3：待分节点标记。 */
  pendingSplit?: boolean;
  /** schema v3：分岔复制来源章 id。 */
  originChapterId?: string;
}

export interface ExportOpts {
  indent: boolean;
  blank: boolean;
  skipEmpty: boolean;
}

/** 工作区快照：docs + 当前章节 + 导出排版 + 章节回收站。主题/字号/折叠状态是独立偏好键，见 LS_KEYS。 */
export interface WorkspaceSnapshot {
  docs: WorkspaceDoc[];
  activeId: string;
  exportOpts: ExportOpts;
  /** 回收站（旧数据没有该字段时按 [] 处理）。 */
  trash: TrashEntry[];
  /** schema v3：当前工作集所在分枝（缺省 = 'main'）；docs 即该枝的章。 */
  activeBranchId?: string;
}

/** 作品元数据（书架卡片所需字段，不含正文）。对齐 Rust WorkMeta。 */
export interface WorkMeta {
  id: string;
  name: string;
  pinned: boolean;
  updatedAt: string;
  chapterCount: number;
  charCount: number;
}

/** 作品回收站列表项（不含 payload）。对齐 Rust TrashedWorkMeta。 */
export interface TrashedWorkMeta {
  id: string;
  name: string;
  deletedAt: number;
  origSortOrder: number;
  chapterCount: number;
}

/**
 * 分岔提交载荷（FR-02）：新枝 + 复制出的节点 + 复制出的章节（由 usecase `planForkCopy` 产出，纯数据可 IPC）。
 * 桌面端由主进程 `Database.forkBranch` 单事务落库；浏览器端由 LocalStorageStore 分两键尽力写。
 */
export interface ForkCommitPlan {
  workId: string;
  branch: TreeBranch;
  nodes: TreeNode[];
  chapters: WorkspaceDoc[];
}

/** 多书管理接口：桌面走 SQLite 语义命令，浏览器走 localStorage。 */
export interface WorksPort {
  listWorks(): Promise<WorkMeta[]>;
  currentWorkId(): Promise<string>;
  /** 切换当前作品并加载其快照（桌面会同步写 current_work_id）。 */
  openWork(id: string): Promise<WorkspaceSnapshot | null>;
  /** id 由调用方生成；返回新 id。 */
  createWork(id: string, name: string): Promise<string>;
  renameWork(id: string, name: string): Promise<void>;
  pinWork(id: string, pinned: boolean): Promise<void>;
  deleteWork(id: string): Promise<void>;
  listWorkTrash(): Promise<TrashedWorkMeta[]>;
  /** newId 用于原 id 冲突时改派；返回实际恢复的 id。 */
  restoreWork(trashId: string, newId: string): Promise<string>;
  purgeWork(trashId: string): Promise<void>;
  emptyWorkTrash(): Promise<void>;
}

export const DEFAULT_EXPORT_OPTS: ExportOpts = { indent: true, blank: true, skipEmpty: true };

/* ================= 存储抽象 ================= */

export interface KVStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /** 可选：删除键。多书删除时用于清理 work:<id> 正文；localStorage 原生支持。 */
  removeItem?(key: string): void;
}

function safeLocalStorage(): KVStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function storeOrDefault(storage: KVStorage | null | undefined): KVStorage | null {
  return storage === undefined ? safeLocalStorage() : storage;
}

/* ================= 纯函数：legacy 键 ↔ WorkspaceSnapshot ================= */

function isArray(value: unknown): value is unknown[] {
  return Object.prototype.toString.call(value) === '[object Array]';
}

/**
 * 由 legacy workspace JSON 构造规范化快照，逐字段容错（与 app.js 首屏加载逻辑等价）：
 * - docs 必须是非空数组；逐条过滤 id/title 为字符串、paras 为数组的文档；
 * - 段落过滤 text 为字符串，缺 id 时补生成，ai 强制布尔；
 * - activeId 必须命中现存文档，否则回退第一篇；
 * - exportOpts 仅接受布尔值，缺省沿用默认值；
 * - trash 缺省 / 非数组 → []，逐条容错见 trash.ts 的 sanitizeTrashEntries。
 * 返回 null 表示没有可用的历史工作区（调用方保留自己的默认文档）。
 */
export function buildWorkspaceSnapshot(rawJson: string | null): WorkspaceSnapshot | null {
  if (!rawJson) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (!isArray(obj.docs)) return null;

  const docs: WorkspaceDoc[] = [];
  for (const d of obj.docs) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) continue;
    const doc = d as Record<string, unknown>;
    if (typeof doc.id !== 'string' || typeof doc.title !== 'string' || !isArray(doc.paras)) continue;
    const paras: WorkspacePara[] = [];
    for (const p of doc.paras) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
      const para = p as Record<string, unknown>;
      if (typeof para.text !== 'string') continue;
      paras.push({
        id: typeof para.id === 'string' && para.id ? para.id : `p-migrated-${paras.length + 1}`,
        text: para.text,
        ai: Boolean(para.ai),
      });
    }
    const wd: WorkspaceDoc = { id: doc.id, title: doc.title, paras };
    // schema v3 可选字段：逐字段容错，缺省不外露（老快照序列化形状不变）
    if (typeof doc.branchId === 'string' && doc.branchId) wd.branchId = doc.branchId;
    if (typeof doc.nodeId === 'string' && doc.nodeId) wd.nodeId = doc.nodeId;
    if (doc.pendingSplit === true) wd.pendingSplit = true;
    if (typeof doc.originChapterId === 'string' && doc.originChapterId) wd.originChapterId = doc.originChapterId;
    docs.push(wd);
  }

  const activeId = docs.length > 0
    ? (typeof obj.activeId === 'string' && docs.some((d) => d.id === obj.activeId) ? obj.activeId : docs[0]!.id)
    : '';

  const rawOpts = obj.exportOpts && typeof obj.exportOpts === 'object' && !Array.isArray(obj.exportOpts)
    ? (obj.exportOpts as Record<string, unknown>)
    : {};
  const exportOpts: ExportOpts = {
    indent: typeof rawOpts.indent === 'boolean' ? rawOpts.indent : DEFAULT_EXPORT_OPTS.indent,
    blank: typeof rawOpts.blank === 'boolean' ? rawOpts.blank : DEFAULT_EXPORT_OPTS.blank,
    skipEmpty: typeof rawOpts.skipEmpty === 'boolean' ? rawOpts.skipEmpty : DEFAULT_EXPORT_OPTS.skipEmpty,
  };
  // 回收站：旧数据没有 trash 字段 → []；逐条容错由 sanitizeTrashEntries 负责。
  const trash = sanitizeTrashEntries(obj.trash);
  // 空枝快照（切到空枝后保存 / 重启）：docs 为空但 activeBranchId 明确 → 合法，仍在「这条空枝」上；
  // 旧格式（无 activeBranchId）的空 docs 仍视为无可用存档 → null。
  if (docs.length === 0) {
    if (typeof obj.activeBranchId === 'string' && obj.activeBranchId) {
      const empty: WorkspaceSnapshot = { docs: [], activeId: '', exportOpts, trash, activeBranchId: obj.activeBranchId };
      return empty;
    }
    return null;
  }
  const snap: WorkspaceSnapshot = { docs, activeId, exportOpts, trash };
  if (typeof obj.activeBranchId === 'string' && obj.activeBranchId) snap.activeBranchId = obj.activeBranchId;
  return snap;
}

/** 序列化快照为 legacy workspace JSON，字段顺序与 app.js 一致（docs/activeId/exportOpts/trash）。 */
export function serializeWorkspaceSnapshot(snapshot: WorkspaceSnapshot): string {
  const out: Record<string, unknown> = {
    docs: snapshot.docs,
    activeId: snapshot.activeId,
    exportOpts: snapshot.exportOpts,
    trash: snapshot.trash,
  };
  if (snapshot.activeBranchId) out.activeBranchId = snapshot.activeBranchId;
  return JSON.stringify(out);
}

/** 迁移时保留的原始键值（未清洗），供后续 SQLite 归档。 */
export interface LegacyRawData {
  /** 全部 legacy 键的原始字符串；未设置的键值为 null。 */
  entries: Record<string, string | null>;
  /** 从 workspace 键解析出的规范化快照；无可用历史数据时为 null。 */
  snapshot: WorkspaceSnapshot | null;
}

/**
 * 从给定 storage 采集全部 legacy 键的原始值，并解析出规范化快照。
 * 这是 Tauri 迁移的输入：原始数据（entries）用于归档，snapshot 用于写入新库。
 */
export function buildLegacySnapshot(storage?: KVStorage | null): LegacyRawData {
  const s = storeOrDefault(storage);
  const entries: Record<string, string | null> = {};
  for (const key of LEGACY_KEYS) {
    let value: string | null = null;
    if (s) {
      try {
        value = s.getItem(key);
      } catch {
        value = null;
      }
    }
    entries[key] = value;
  }
  return { entries, snapshot: buildWorkspaceSnapshot(entries[LS_KEYS.workspace] ?? null) };
}

/**
 * 把 LegacyRawData 写回给定 storage（迁移回滚 / 校验往返用）。
 * 只写 entries 里非 null 的键；snapshot 优先于原始 workspace 文本，保证写回的是规范化结果。
 * 返回实际写入的键数量。
 */
export function applyLegacySnapshot(data: LegacyRawData, storage?: KVStorage | null): number {
  const s = storeOrDefault(storage);
  if (!s) return 0;
  let written = 0;
  for (const [key, value] of Object.entries(data.entries)) {
    if (value === null) continue;
    try {
      s.setItem(key, value);
      written += 1;
    } catch {
      // 隐私模式 / 配额满：跳过该键，不中断其余迁移
    }
  }
  if (data.snapshot) {
    try {
      s.setItem(LS_KEYS.workspace, serializeWorkspaceSnapshot(data.snapshot));
    } catch {
      // 同上
    }
  }
  return written;
}

/* ================= WorkspacePort 接口 ================= */

export interface WorkspacePort extends WorksPort {
  loadWorkspace(): Promise<WorkspaceSnapshot | null>;
  saveWorkspace(snapshot: WorkspaceSnapshot): Promise<void>;
  /** 把 legacy localStorage 键的原始值导入（迁移入口）；返回可解析出的快照。 */
  importLegacy(raw: LegacyRawData): Promise<WorkspaceSnapshot | null>;
  /**
   * 切枝（FR-01）：把工作集切到 `branchId`，返回该枝快照（空枝返回 null）。
   * 桌面端写 `works.active_branch_id` + 该枝首章；浏览器端把当前枝存进分枝缓存后换入目标枝。
   */
  switchBranch?(workId: string, branchId: string): Promise<WorkspaceSnapshot | null>;
  /** 读某枝快照（不切当前枝；FR-02 分岔读母枝章节用）；空枝 / 无数据 → null。 */
  loadBranch?(workId: string, branchId: string): Promise<WorkspaceSnapshot | null>;
  /** 分岔提交（FR-02）：新枝 + 复制节点 + 复制章节，并把新枝设为当前；失败整单不生效。 */
  forkBranch?(plan: ForkCommitPlan): Promise<{ ok: boolean; code?: string }>;
  /** 删枝后清掉该枝的章节缓存（FR-01 规则 4；桌面端无独立缓存，可不实现）。 */
  dropBranchCache?(workId: string, branchId: string): Promise<void>;
  listProviders(): Promise<ProviderConfig[]>;
  saveProviders(list: ProviderConfig[]): Promise<void>;
  getSelection(): Promise<ModelSelection>;
  setSelection(selection: ModelSelection): Promise<void>;
}

/* ================= LocalStorageStore：与 v0.1 行为逐字段对齐 ================= */

export class LocalStorageStore implements WorkspacePort {
  private readonly storage: KVStorage | null | undefined;

  constructor(storage?: KVStorage | null) {
    this.storage = storage;
  }

  private get store(): KVStorage | null {
    return storeOrDefault(this.storage);
  }

  async loadWorkspace(): Promise<WorkspaceSnapshot | null> {
    const s = this.store;
    if (!s) return null;
    let raw: string | null = null;
    try {
      raw = s.getItem(LS_KEYS.workspace);
    } catch {
      return null;
    }
    return buildWorkspaceSnapshot(raw);
  }

  async saveWorkspace(snapshot: WorkspaceSnapshot): Promise<void> {
    const s = this.store;
    if (!s) return;
    const raw = serializeWorkspaceSnapshot(snapshot);
    try {
      s.setItem(LS_KEYS.workspace, raw);
      // 多书模式（works 索引存在）下，同步把正文写回当前书的 work:<id> 键；
      // 单书模式（无索引）保持 v0.1 行为——只写 workspace 键，满足零回归测试。
      const idx = this.readWorksIndex();
      if (idx.currentWorkId) s.setItem(BOOK_KEYS.workPrefix + idx.currentWorkId, raw);
    } catch {
      // 隐私模式 / 配额满：静默
    }
  }

  /* ---- v3 分枝：切枝 / 读枝 / 分岔（浏览器端用 BRANCH_DOCS_KEY 存档非当前枝） ---- */

  private readBranchCache(): BranchDocsCache {
    const s = this.store;
    if (!s) return {};
    try {
      const raw = s.getItem(BRANCH_DOCS_KEY);
      if (!raw) return {};
      return sanitizeBranchDocs(JSON.parse(raw));
    } catch {
      return {};
    }
  }

  private writeBranchCache(cache: BranchDocsCache): boolean {
    const s = this.store;
    if (!s) return false;
    try {
      s.setItem(BRANCH_DOCS_KEY, JSON.stringify(cache));
      return true;
    } catch {
      return false;
    }
  }

  /** 删枝（FR-01 规则 4）：清掉该枝在浏览器端缓存里的章节，避免残留被后续同名枝读到。 */
  async dropBranchCache(workId: string, branchId: string): Promise<void> {
    if (!workId || !branchId) return;
    const cache = this.readBranchCache();
    if (!cache[workId]?.[branchId]) return;
    delete cache[workId]![branchId];
    if (!Object.keys(cache[workId]!).length) delete cache[workId];
    this.writeBranchCache(cache);
  }

  /**
   * 切枝（FR-01）：把当前枝存进分枝缓存 → 换入目标枝的 docs（写回 workspace 键 + 当前书的 work:<id>）。
   * 目标枝是空枝（无缓存）→ 返回 null，并把 workspace 键写成「空 docs + activeBranchId」（重启仍停在这条空枝）。
   */
  async switchBranch(workId: string, branchId: string): Promise<WorkspaceSnapshot | null> {
    const s = this.store;
    if (!s || !workId || !branchId) return null;
    let raw: string | null = null;
    try {
      raw = s.getItem(LS_KEYS.workspace);
    } catch {
      return null;
    }
    const cur = buildWorkspaceSnapshot(raw);
    const curBranch = cur?.activeBranchId || 'main';
    const cache = this.readBranchCache();
    const bookCache = cache[workId] ?? (cache[workId] = {});
    if (cur) bookCache[curBranch] = { docs: cur.docs, activeId: cur.activeId };
    if (branchId === curBranch) {
      this.writeBranchCache(cache);
      return cur;
    }
    const target = bookCache[branchId] ?? null;
    this.writeBranchCache(cache);
    const exportOpts = cur?.exportOpts ?? { ...DEFAULT_EXPORT_OPTS };
    const trash = cur?.trash ?? [];
    const idx = this.readWorksIndex();
    const isCurrent = !idx.currentWorkId || idx.currentWorkId === workId;
    if (!target || target.docs.length === 0) {
      const empty: WorkspaceSnapshot = { docs: [], activeId: '', exportOpts, trash, activeBranchId: branchId };
      if (isCurrent) {
        try {
          const ser = serializeWorkspaceSnapshot(empty);
          s.setItem(LS_KEYS.workspace, ser);
          if (idx.currentWorkId) s.setItem(BOOK_KEYS.workPrefix + workId, ser);
        } catch {
          /* 配额满：仍返回空枝 */
        }
      }
      return null;
    }
    const activeId = target.activeId && target.docs.some((d) => d.id === target.activeId)
      ? target.activeId
      : target.docs[0]!.id;
    const next: WorkspaceSnapshot = { docs: target.docs, activeId, exportOpts, trash, activeBranchId: branchId };
    if (isCurrent) {
      try {
        const ser = serializeWorkspaceSnapshot(next);
        s.setItem(LS_KEYS.workspace, ser);
        if (idx.currentWorkId) s.setItem(BOOK_KEYS.workPrefix + workId, ser);
      } catch {
        return null;
      }
    }
    return next;
  }

  /** 读某枝快照（不切当前枝；当前枝直接读 workspace 键，其它枝读分枝缓存）；空枝 → null。 */
  async loadBranch(workId: string, branchId: string): Promise<WorkspaceSnapshot | null> {
    const s = this.store;
    if (!s || !workId || !branchId) return null;
    let raw: string | null = null;
    try {
      raw = s.getItem(LS_KEYS.workspace);
    } catch {
      return null;
    }
    const cur = buildWorkspaceSnapshot(raw);
    const curBranch = cur?.activeBranchId || 'main';
    const idx = this.readWorksIndex();
    const isCurrentBook = !idx.currentWorkId || idx.currentWorkId === workId;
    if (isCurrentBook && branchId === curBranch) return cur;
    const hit = this.readBranchCache()[workId]?.[branchId];
    if (!hit || hit.docs.length === 0) return null;
    return {
      docs: hit.docs,
      activeId: hit.activeId && hit.docs.some((d) => d.id === hit.activeId) ? hit.activeId : hit.docs[0]!.id,
      exportOpts: cur?.exportOpts ?? { ...DEFAULT_EXPORT_OPTS },
      trash: cur?.trash ?? [],
      activeBranchId: branchId,
    };
  }

  /**
   * 分岔（FR-02）：新枝 + 复制节点写树键；复制章写分枝缓存并把工作区切到新枝（最后一章为当前章）。
   * 浏览器端无主进程事务：按「树 → 缓存 → 工作区」顺序写，中途失败尽力回滚（删掉刚写的新枝节点）。
   */
  async forkBranch(plan: ForkCommitPlan): Promise<{ ok: boolean; code?: string }> {
    const s = this.store;
    if (!s || !plan || !plan.workId || !plan.branch || typeof plan.branch.id !== 'string' || !plan.branch.id) {
      return { ok: false, code: 'bad-args' };
    }
    let raw: string | null = null;
    try {
      raw = s.getItem(LS_KEYS.workspace);
    } catch {
      return { ok: false, code: 'fork-failed' };
    }
    const cur = buildWorkspaceSnapshot(raw);
    const curBranch = cur?.activeBranchId || 'main';
    const cache = this.readBranchCache();
    const bookCache = cache[plan.workId] ?? (cache[plan.workId] = {});
    if (cur && cur.docs.length > 0) bookCache[curBranch] = { docs: cur.docs, activeId: cur.activeId };
    const branch: TreeBranch = {
      ...plan.branch,
      workId: plan.workId,
      isMain: false,
      status: plan.branch.status || 'active',
    };
    if (!applyForkToStorage(s, branch, plan.nodes || [])) return { ok: false, code: 'fork-failed' };
    const chapters = Array.isArray(plan.chapters) ? plan.chapters : [];
    const activeId = chapters.length ? chapters[chapters.length - 1]!.id : '';
    if (chapters.length) bookCache[branch.id] = { docs: chapters, activeId };
    if (!this.writeBranchCache(cache)) return { ok: false, code: 'fork-failed' };
    const idx = this.readWorksIndex();
    const isCurrent = !idx.currentWorkId || idx.currentWorkId === plan.workId;
    if (isCurrent) {
      const next: WorkspaceSnapshot = {
        docs: chapters,
        activeId,
        exportOpts: cur?.exportOpts ?? { ...DEFAULT_EXPORT_OPTS },
        trash: cur?.trash ?? [],
        activeBranchId: branch.id,
      };
      try {
        const ser = serializeWorkspaceSnapshot(next);
        s.setItem(LS_KEYS.workspace, ser);
        if (idx.currentWorkId) s.setItem(BOOK_KEYS.workPrefix + plan.workId, ser);
      } catch {
        return { ok: false, code: 'fork-failed' };
      }
    }
    return { ok: true };
  }

  async importLegacy(raw: LegacyRawData): Promise<WorkspaceSnapshot | null> {
    applyLegacySnapshot(raw, this.store);
    return raw.snapshot;
  }

  async listProviders(): Promise<ProviderConfig[]> {
    return loadProvidersFromStore(this.store);
  }

  async saveProviders(list: ProviderConfig[]): Promise<void> {
    saveProvidersToStore(list, this.store);
  }

  async getSelection(): Promise<ModelSelection> {
    return loadSelectionFromStore(this.store);
  }

  async setSelection(selection: ModelSelection): Promise<void> {
    saveSelectionToStore(selection, this.store);
  }

  /* ---- 多书（书架）：浏览器实现，键与桌面 SQLite 语义一一对应 ---- */

  private readWorksIndex(): WorksIndex {
    const s = this.store;
    if (!s) return emptyWorksIndex();
    try {
      const raw = s.getItem(BOOK_KEYS.works);
      if (raw) return sanitizeWorksIndex(JSON.parse(raw));
    } catch { /* 损坏则回退空索引，不丢正文 */ }
    return emptyWorksIndex();
  }

  private writeWorksIndex(idx: WorksIndex): void {
    const s = this.store;
    if (!s) return;
    try { s.setItem(BOOK_KEYS.works, JSON.stringify(idx)); } catch { /* 配额满静默 */ }
  }

  async listWorks(): Promise<WorkMeta[]> {
    return this.readWorksIndex().works.slice().sort(worksSort).map((w) => ({
      id: w.id, name: w.name, pinned: w.pinned, updatedAt: w.updatedAt,
      chapterCount: w.chapterCount, charCount: w.charCount,
    }));
  }

  async currentWorkId(): Promise<string> {
    return this.readWorksIndex().currentWorkId || 'default';
  }

  async openWork(id: string): Promise<WorkspaceSnapshot | null> {
    const s = this.store;
    const idx = this.readWorksIndex();
    if (!idx.works.some((w) => w.id === id)) return null;
    if (!s) return null;
    // 先保存现场：把 workspace 键（当前书最新正文）写回旧书的 work:<id>。
    const oldId = idx.currentWorkId;
    if (oldId && oldId !== id) {
      try {
        const cur = s.getItem(LS_KEYS.workspace);
        if (cur) s.setItem(BOOK_KEYS.workPrefix + oldId, cur);
      } catch { /* ignore */ }
    }
    idx.currentWorkId = id;
    this.writeWorksIndex(idx);
    let raw: string | null = null;
    try { raw = s.getItem(BOOK_KEYS.workPrefix + id); } catch { return null; }
    const snap = buildWorkspaceSnapshot(raw);
    // 让编辑器读到的 workspace 键就是目标书正文。
    if (snap) {
      try { s.setItem(LS_KEYS.workspace, serializeWorkspaceSnapshot(snap)); } catch { /* ignore */ }
    }
    return snap;
  }

  async createWork(id: string, name: string): Promise<string> {
    const idx = this.readWorksIndex();
    const seed: WorkspaceSnapshot = {
      docs: [{ id: `${id}-d1`, title: '第 1 章', paras: [{ id: `${id}-p1`, text: '', ai: false }] }],
      activeId: `${id}-d1`,
      exportOpts: { ...DEFAULT_EXPORT_OPTS },
      trash: [],
    };
    this.store?.setItem(BOOK_KEYS.workPrefix + id, serializeWorkspaceSnapshot(seed));
    const order = idx.works.reduce((m, w) => Math.max(m, w.sortOrder), -1) + 1;
    idx.works.push({
      id, name, pinned: false, updatedAt: new Date().toISOString(),
      chapterCount: seed.docs.length, charCount: 0, sortOrder: order,
    });
    if (!idx.currentWorkId) idx.currentWorkId = id;
    this.writeWorksIndex(idx);
    return id;
  }

  async renameWork(id: string, name: string): Promise<void> {
    const idx = this.readWorksIndex();
    const w = idx.works.find((x) => x.id === id);
    if (w) { w.name = name; w.updatedAt = new Date().toISOString(); }
    this.writeWorksIndex(idx);
  }

  async pinWork(id: string, pinned: boolean): Promise<void> {
    const idx = this.readWorksIndex();
    const w = idx.works.find((x) => x.id === id);
    if (w) w.pinned = pinned;
    this.writeWorksIndex(idx);
  }

  async deleteWork(id: string): Promise<void> {
    const s = this.store;
    const idx = this.readWorksIndex();
    const w = idx.works.find((x) => x.id === id);
    if (!w) return;
    let payload: string | null = null;
    try { payload = s?.getItem(BOOK_KEYS.workPrefix + id) ?? null; } catch { /* ignore */ }
    // v3 多枝：分枝缓存（其它枝的章）一并放进 payload（_branchDocs），恢复时写回缓存；只存当前枝会丢章。
    const cache = this.readBranchCache();
    const branchDocs = cache[id] ?? null;
    if (branchDocs) {
      let base: Record<string, unknown> = {};
      if (payload) {
        try {
          const pv = JSON.parse(payload) as unknown;
          if (pv && typeof pv === 'object' && !Array.isArray(pv)) base = pv as Record<string, unknown>;
        } catch { /* 原文不是 JSON：丢弃，仅保留分枝缓存 */ }
      }
      base._branchDocs = branchDocs;
      payload = JSON.stringify(base);
      delete cache[id];
      this.writeBranchCache(cache);
    }
    idx.trash.push({
      id, name: w.name, deletedAt: Date.now(), origSortOrder: w.sortOrder,
      chapterCount: w.chapterCount, payload,
    });
    idx.works = idx.works.filter((x) => x.id !== id);
    if (idx.currentWorkId === id) {
      const next = idx.works.slice().sort(worksSort)[0];
      idx.currentWorkId = next ? next.id : '';
    }
    this.writeWorksIndex(idx);
    try { s?.removeItem?.(BOOK_KEYS.workPrefix + id); } catch { /* ignore */ }
  }

  async listWorkTrash(): Promise<TrashedWorkMeta[]> {
    return this.readWorksIndex().trash.slice().sort((a, b) => b.deletedAt - a.deletedAt).map((t) => ({
      id: t.id, name: t.name, deletedAt: t.deletedAt,
      origSortOrder: t.origSortOrder, chapterCount: t.chapterCount,
    }));
  }

  async restoreWork(trashId: string, newId: string): Promise<string> {
    const s = this.store;
    const idx = this.readWorksIndex();
    const t = idx.trash.find((x) => x.id === trashId);
    if (!t) return trashId;
    const occupied = idx.works.some((w) => w.id === trashId);
    const restoreId = occupied ? newId : trashId;
    try {
      if (t.payload) {
        // v3 多枝：payload 里的 _branchDocs 是删书时存的分枝缓存（其它枝的章）→ 写回缓存
        try {
          const pv = JSON.parse(t.payload) as unknown;
          if (pv && typeof pv === 'object' && !Array.isArray(pv)) {
            const bd = (pv as Record<string, unknown>)._branchDocs;
            if (bd && typeof bd === 'object' && !Array.isArray(bd)) {
              const cache = this.readBranchCache();
              cache[restoreId] = sanitizeBranchDocs({ [restoreId]: bd })[restoreId] ?? {};
              this.writeBranchCache(cache);
            }
          }
        } catch { /* payload 非 JSON：原样写回 */ }
        s?.setItem(BOOK_KEYS.workPrefix + restoreId, t.payload);
      } else if (s) s.setItem(BOOK_KEYS.workPrefix + restoreId, serializeWorkspaceSnapshot({
        docs: [{ id: `${restoreId}-d1`, title: '第 1 章', paras: [] }],
        activeId: `${restoreId}-d1`, exportOpts: { ...DEFAULT_EXPORT_OPTS }, trash: [],
      }));
    } catch { /* ignore */ }
    idx.works.push({
      id: restoreId, name: t.name, pinned: false, updatedAt: new Date().toISOString(),
      chapterCount: t.chapterCount, charCount: 0, sortOrder: t.origSortOrder,
    });
    idx.trash = idx.trash.filter((x) => x.id !== trashId);
    this.writeWorksIndex(idx);
    return restoreId;
  }

  async purgeWork(trashId: string): Promise<void> {
    const idx = this.readWorksIndex();
    idx.trash = idx.trash.filter((x) => x.id !== trashId);
    this.writeWorksIndex(idx);
  }

  async emptyWorkTrash(): Promise<void> {
    const idx = this.readWorksIndex();
    idx.trash = [];
    this.writeWorksIndex(idx);
  }
}

/* ================= v3 分枝章节缓存（浏览器端多枝存储） ================= */

export interface BranchDocsEntry {
  docs: WorkspaceDoc[];
  activeId: string;
}
export type BranchDocsCache = Record<string, Record<string, BranchDocsEntry>>;

/** 逐字段容错：坏条目跳过（用 buildWorkspaceSnapshot 复用文档/段落校验）。 */
function sanitizeBranchDocs(raw: unknown): BranchDocsCache {
  const out: BranchDocsCache = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [workId, books] of Object.entries(raw as Record<string, unknown>)) {
    if (!books || typeof books !== 'object' || Array.isArray(books)) continue;
    const inner: Record<string, BranchDocsEntry> = {};
    for (const [branchId, entry] of Object.entries(books as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const e = entry as { docs?: unknown; activeId?: unknown };
      const snap = buildWorkspaceSnapshot(
        JSON.stringify({ docs: e.docs ?? [], activeId: e.activeId ?? '', activeBranchId: branchId }),
      );
      if (snap && snap.docs.length) inner[branchId] = { docs: snap.docs, activeId: snap.activeId };
    }
    if (Object.keys(inner).length) out[workId] = inner;
  }
  return out;
}

/* ================= 多书索引（浏览器 localStorage 内部结构） ================= */

/** WorkMeta 的内部存储额外带 sortOrder；对外 WorkMeta 不含该字段。 */
interface WorkIndexEntry extends WorkMeta {
  sortOrder: number;
}
interface TrashedWorkEntry {
  id: string;
  name: string;
  deletedAt: number;
  origSortOrder: number;
  chapterCount: number;
  /** 该书的 workspace JSON（与 workspace 键同格式），恢复时直接写回 work:<id> 键。 */
  payload: string | null;
}
interface WorksIndex {
  works: WorkIndexEntry[];
  currentWorkId: string;
  trash: TrashedWorkEntry[];
}

function emptyWorksIndex(): WorksIndex {
  return { works: [], currentWorkId: '', trash: [] };
}

function worksSort(a: WorkIndexEntry, b: WorkIndexEntry): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return b.updatedAt.localeCompare(a.updatedAt);
}

/** 逐字段容错，坏数据不抛；对外 WorkMeta 由调用方映射时去掉 sortOrder。 */
function sanitizeWorksIndex(raw: unknown): WorksIndex {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyWorksIndex();
  const obj = raw as Record<string, unknown>;
  const works: WorkIndexEntry[] = [];
  if (Array.isArray(obj.works)) {
    obj.works.forEach((v, i) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return;
      const w = v as Record<string, unknown>;
      if (typeof w.id !== 'string' || typeof w.name !== 'string') return;
      works.push({
        id: w.id, name: w.name,
        pinned: Boolean(w.pinned),
        updatedAt: typeof w.updatedAt === 'string' ? w.updatedAt : '',
        chapterCount: typeof w.chapterCount === 'number' ? w.chapterCount : 0,
        charCount: typeof w.charCount === 'number' ? w.charCount : 0,
        sortOrder: typeof w.sortOrder === 'number' ? w.sortOrder : i,
      });
    });
  }
  const trash: TrashedWorkEntry[] = [];
  if (Array.isArray(obj.trash)) {
    obj.trash.forEach((v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return;
      const t = v as Record<string, unknown>;
      if (typeof t.id !== 'string' || typeof t.name !== 'string') return;
      trash.push({
        id: t.id, name: t.name,
        deletedAt: typeof t.deletedAt === 'number' ? t.deletedAt : 0,
        origSortOrder: typeof t.origSortOrder === 'number' ? t.origSortOrder : 0,
        chapterCount: typeof t.chapterCount === 'number' ? t.chapterCount : 0,
        payload: typeof t.payload === 'string' ? t.payload : null,
      });
    });
  }
  return {
    works,
    currentWorkId: typeof obj.currentWorkId === 'string' ? obj.currentWorkId : '',
    trash,
  };
}
