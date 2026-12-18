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
import { sanitizeTrashEntries, type TrashEntry } from '../shell/trash.js';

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
}

export const DEFAULT_EXPORT_OPTS: ExportOpts = { indent: true, blank: true, skipEmpty: true };

/* ================= 存储抽象 ================= */

export interface KVStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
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
  if (!isArray(obj.docs) || obj.docs.length === 0) return null;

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
    docs.push({ id: doc.id, title: doc.title, paras });
  }
  if (docs.length === 0) return null;

  const activeId =
    typeof obj.activeId === 'string' && docs.some((d) => d.id === obj.activeId)
      ? obj.activeId
      : docs[0]!.id;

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
  return { docs, activeId, exportOpts, trash };
}

/** 序列化快照为 legacy workspace JSON，字段顺序与 app.js 一致（docs/activeId/exportOpts/trash）。 */
export function serializeWorkspaceSnapshot(snapshot: WorkspaceSnapshot): string {
  return JSON.stringify({
    docs: snapshot.docs,
    activeId: snapshot.activeId,
    exportOpts: snapshot.exportOpts,
    trash: snapshot.trash,
  });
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

export interface WorkspacePort {
  loadWorkspace(): Promise<WorkspaceSnapshot | null>;
  saveWorkspace(snapshot: WorkspaceSnapshot): Promise<void>;
  /** 把 legacy localStorage 键的原始值导入（迁移入口）；返回可解析出的快照。 */
  importLegacy(raw: LegacyRawData): Promise<WorkspaceSnapshot | null>;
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
    try {
      s.setItem(LS_KEYS.workspace, serializeWorkspaceSnapshot(snapshot));
    } catch {
      // 隐私模式 / 配额满：静默
    }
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
}
