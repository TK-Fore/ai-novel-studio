/**
 * 本地 SQLite 数据层（better-sqlite3）—— 语义与旧 `src-tauri/src/db.rs` 逐条对齐。
 *
 * 设计要点（与 Rust 版一致）：
 * - 单库文件 `workspace.sqlite3`（主进程 userData 下）；schema 幂等建表（CREATE TABLE IF NOT EXISTS）。
 * - 工作区整树替换在**单个事务**内完成：失败自动回滚，不会留下半截数据。
 * - **不存密钥**：provider_configs 只有 id/name/base_url/protocol/models_json；ProviderConfig 无密钥字段。
 * - 多书：works 表 + book_trash（作品回收站）；整树替换只清本作品子表，绝不 DELETE 全表。
 * - char_count 按 Unicode 码点计（Array.from(text).length，对齐 Rust chars().count()）。
 * - 错误统一包装为「数据库错误：…」，调用方（IPC 层）只透传消息，不吞异常。
 */

import { copyFileSync } from 'node:fs';
import SqliteCtor from 'better-sqlite3';
import type { NodeMapDiff, NodeProgress, TreeBranch, TreeNode, WorldEvent } from '@novel/contracts';
import {
  DEFAULT_EXPORT_OPTS,
  type ModelEntry,
  type ModelSelection,
  type ProviderConfig,
  type SnapshotDoc,
  type SnapshotPara,
  type TrashDoc,
  type TrashedWorkMeta,
  type WorkMeta,
  type WorkspaceSnapshot,
} from './types.js';
import {
  DEFAULT_WORK_ID,
  META_CURRENT_WORK,
  META_SCHEMA_VERSION,
  MIGRATION_SQL,
  SCHEMA_VERSION,
  V3_COLUMN_MIGRATIONS,
  V3_INDEX_SQL,
} from './schema.js';

/** 包装为对外错误文案（与 Rust `db_err` 一致）；幂等，避免已在调用链内包装过的消息被重复加前缀。 */
function dbError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  if (message.startsWith('数据库错误：')) return new Error(message);
  return new Error(`数据库错误：${message}`);
}

/** 与 Rust `rusqlite::Error::QueryReturnedNoRows` 的 Display 文案一致。 */
function noRow(): Error {
  return new Error('数据库错误：Query returned no rows');
}

/** 整数化（存储层要求 i64）。 */
function int(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0;
}

/** 解析 models_json：坏 JSON / 非数组 → []（与 Rust `unwrap_or_default` 一致）。 */
function parseModels(raw: unknown): ModelEntry[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: ModelEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as { id?: unknown; label?: unknown };
      if (typeof entry.id !== 'string') continue;
      const model: ModelEntry = { id: entry.id };
      if (typeof entry.label === 'string') model.label = entry.label;
      out.push(model);
    }
    return out;
  } catch {
    return [];
  }
}

/** 规范化传入的快照（调用方可能省略 trash / exportOpts / paras，与 Rust serde default 对齐）。 */
function normalizeSnapshot(snap: WorkspaceSnapshot): WorkspaceSnapshot {
  const opts = snap.exportOpts ?? DEFAULT_EXPORT_OPTS;
  const activeBranchId = typeof snap.activeBranchId === 'string' ? snap.activeBranchId : '';
  const out: WorkspaceSnapshot = {
    docs: (snap.docs ?? []).map((doc) => {
      const d: SnapshotDoc = {
        id: String(doc.id ?? ''),
        title: String(doc.title ?? ''),
        paras: (doc.paras ?? []).map((p) => ({
          id: String(p.id ?? ''),
          text: String(p.text ?? ''),
          ai: Boolean(p.ai),
        })),
      };
      if (typeof doc.branchId === 'string' && doc.branchId) d.branchId = doc.branchId;
      if (typeof doc.nodeId === 'string' && doc.nodeId) d.nodeId = doc.nodeId;
      if (doc.pendingSplit) d.pendingSplit = true;
      if (typeof doc.originChapterId === 'string' && doc.originChapterId) d.originChapterId = doc.originChapterId;
      return d;
    }),
    activeId: String(snap.activeId ?? ''),
    exportOpts: {
      indent: Boolean(opts.indent),
      blank: Boolean(opts.blank),
      skipEmpty: Boolean(opts.skipEmpty),
    },
    trash: (snap.trash ?? []).map((t) => {
      const td: TrashDoc = {
        id: String(t.id ?? ''),
        title: String(t.title ?? ''),
        paras: (t.paras ?? []).map((p) => ({
          id: String(p.id ?? ''),
          text: String(p.text ?? ''),
          ai: Boolean(p.ai),
        })),
        deletedAt: int(t.deletedAt),
        origIndex: int(t.origIndex),
      };
      if (typeof t.branchId === 'string' && t.branchId) td.branchId = t.branchId;
      if (typeof t.nodeId === 'string' && t.nodeId) td.nodeId = t.nodeId;
      if (t.pendingSplit) td.pendingSplit = true;
      return td;
    }),
  };
  if (activeBranchId && activeBranchId !== 'main') out.activeBranchId = activeBranchId;
  return out;
}

/** 事务内的共用写入：工作区整树替换（只清本作品子表）。 */
function writeWorkspaceTx(conn: SqliteCtor.Database, workId: string, input: WorkspaceSnapshot): void {
  const snap = normalizeSnapshot(input);
  const activeBranchId = snap.activeBranchId || 'main';
  conn
    .prepare(
      `INSERT INTO works(id, active_chapter_id, export_indent, export_blank, export_skip_empty, active_branch_id, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
       ON CONFLICT(id) DO UPDATE SET
         active_chapter_id = excluded.active_chapter_id,
         export_indent = excluded.export_indent,
         export_blank = excluded.export_blank,
         export_skip_empty = excluded.export_skip_empty,
         active_branch_id = excluded.active_branch_id,
         updated_at = excluded.updated_at`,
    )
    .run(
      workId,
      snap.activeId,
      snap.exportOpts.indent ? 1 : 0,
      snap.exportOpts.blank ? 1 : 0,
      snap.exportOpts.skipEmpty ? 1 : 0,
      activeBranchId,
    );

  // 整树替换按分枝：只清本作品「当前快照涉及的分枝」（= activeBranchId + docs 里出现的 branchId），
  // 其它分枝的章节/段落原样保留 —— 切枝保存不会误删别的枝。
  const branchIds = Array.from(
    new Set<string>([activeBranchId, ...snap.docs.map((d) => d.branchId || activeBranchId)]),
  );
  const marks = branchIds.map(() => '?').join(',');
  conn
    .prepare(
      `DELETE FROM paragraphs WHERE chapter_id IN (SELECT id FROM chapters WHERE work_id = ? AND branch_id IN (${marks}))`,
    )
    .run(workId, ...branchIds);
  conn.prepare(`DELETE FROM chapters WHERE work_id = ? AND branch_id IN (${marks})`).run(workId, ...branchIds);
  // 回收站按整本作品替换（回收站条目保留各自 branch_id / node_id / pending_split）。
  conn
    .prepare(
      'DELETE FROM trash_paragraphs WHERE trash_chapter_id IN (SELECT id FROM trash_chapters WHERE work_id = ?)',
    )
    .run(workId);
  conn.prepare('DELETE FROM trash_chapters WHERE work_id = ?').run(workId);

  const insChapter = conn.prepare(
    `INSERT INTO chapters(id, work_id, title, position, branch_id, node_id, pending_split, origin_chapter_id)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insPara = conn.prepare(
    'INSERT INTO paragraphs(id, chapter_id, text, origin, position) VALUES(?, ?, ?, ?, ?)',
  );
  // position 按「分枝内」独立计数：全量快照（删书回收站 payload / 恢复）里可能混着多条枝的章，
  // 各枝的 position 都从 0 起（与 reading 的 ORDER BY position ASC 一致）。
  const posByBranch = new Map<string, number>();
  snap.docs.forEach((doc) => {
    const branchId = doc.branchId || activeBranchId;
    const pos = posByBranch.get(branchId) ?? 0;
    posByBranch.set(branchId, pos + 1);
    insChapter.run(
      doc.id,
      workId,
      doc.title,
      pos,
      branchId,
      doc.nodeId || null,
      doc.pendingSplit ? 1 : 0,
      doc.originChapterId || null,
    );
    doc.paras.forEach((p, pi) => {
      insPara.run(p.id, doc.id, p.text, p.ai ? 'ai' : 'user', pi);
    });
  });

  // 回收站：同样整表替换，按数组顺序写 position（最近删除在前）；空 trash 即清空旧回收站。
  const insTrashChapter = conn.prepare(
    `INSERT INTO trash_chapters(id, work_id, title, deleted_at, orig_index, position, branch_id, node_id, pending_split)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insTrashPara = conn.prepare(
    'INSERT INTO trash_paragraphs(id, trash_chapter_id, text, origin, position) VALUES(?, ?, ?, ?, ?)',
  );
  snap.trash.forEach((t, ti) => {
    insTrashChapter.run(
      t.id,
      workId,
      t.title,
      t.deletedAt,
      t.origIndex,
      ti,
      t.branchId || activeBranchId,
      t.nodeId || null,
      t.pendingSplit ? 1 : 0,
    );
    t.paras.forEach((p, pi) => {
      insTrashPara.run(p.id, t.id, p.text, p.ai ? 'ai' : 'user', pi);
    });
  });
}

function writeProvidersTx(conn: SqliteCtor.Database, list: readonly ProviderConfig[]): void {
  conn.prepare('DELETE FROM provider_configs').run();
  const ins = conn.prepare(
    'INSERT INTO provider_configs(id, name, base_url, protocol, models_json, position) VALUES(?, ?, ?, ?, ?, ?)',
  );
  list.forEach((p, i) => {
    ins.run(
      String(p.id ?? ''),
      String(p.name ?? ''),
      String(p.baseUrl ?? ''),
      String(p.protocol ?? ''),
      JSON.stringify(Array.isArray(p.models) ? p.models : []),
      i,
    );
  });
}

function writeSelectionTx(conn: SqliteCtor.Database, selection: ModelSelection): void {
  const provider = selection && selection.kind === 'provider' ? selection : null;
  conn
    .prepare(
      `INSERT INTO model_selection(id, kind, provider_id, model_id) VALUES(1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         kind = excluded.kind,
         provider_id = excluded.provider_id,
         model_id = excluded.model_id`,
    )
    .run(
      provider ? 'provider' : 'mock',
      provider ? String(provider.providerId ?? '') : '',
      provider ? String(provider.modelId ?? '') : '',
    );
}

/* ================= 世界树行映射（WorldTreeRepo 的 SQLite 实现辅助） ================= */

const TREE_STATUS_SET = new Set(['active', 'archived', 'discarded']);
const NODE_PROGRESS_SET = new Set(['planned', 'writing', 'landed', 'skipped']);

interface TreeBranchRow {
  id: string;
  work_id: string;
  name: string;
  is_main: number;
  parent_branch_id: string | null;
  forked_at_node_id: string | null;
  style_ref_json: string | null;
  created_at: number;
  status: string | null;
  note: string | null;
  updated_at: number | null;
}

interface TreeNodeRow {
  id: string;
  work_id: string;
  branch_id: string;
  parent_id: string | null;
  tier: string;
  beat: string;
  p_refs_json: string;
  progress: string;
  plan_json: string | null;
  snapshot_json: string;
  fact_refs_json: string;
  created_by: string;
  created_at: number;
}

/** 分岔提交载荷（FR-02）：新枝 + 复制出的节点 + 复制出的章节（单事务落库，可跨进程序列化）。 */
export interface ForkCommitPlan {
  workId: string;
  branch: TreeBranch;
  nodes: TreeNode[];
  chapters: Array<{
    id: string;
    title: string;
    paras: Array<{ id: string; text: string; ai?: boolean }>;
    nodeId?: string | null;
    pendingSplit?: boolean;
    originChapterId?: string;
  }>;
}

function isoToMs(iso: unknown): number {
  if (typeof iso !== 'string' || !iso) return 0;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

function msToIso(ms: unknown): string {
  const n = typeof ms === 'number' ? ms : Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  try {
    return new Date(n).toISOString();
  } catch {
    return '';
  }
}

function parseTreeJsonArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function parseTreeSnapshot(raw: unknown): TreeNode['snapshot'] {
  const fallback = { baseSnapshotId: null as string | null, delta: { entityDiffs: [] as unknown[] } };
  if (typeof raw !== 'string' || !raw) return fallback as TreeNode['snapshot'];
  try {
    const v = JSON.parse(raw) as Partial<TreeNode['snapshot']> | null;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const delta = v.delta && typeof v.delta === 'object' ? v.delta : { entityDiffs: [] };
      return {
        baseSnapshotId: typeof v.baseSnapshotId === 'string' ? v.baseSnapshotId : null,
        delta,
      } as TreeNode['snapshot'];
    }
  } catch {
    /* 坏 JSON：回落空快照 */
  }
  return fallback as TreeNode['snapshot'];
}

function canonicalTreeJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalTreeJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const parts: string[] = [];
    for (const k of Object.keys(o).sort()) {
      if (o[k] === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${canonicalTreeJson(o[k])}`);
    }
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

function isTreeBranchLike(item: unknown): item is TreeBranch {
  if (!item || typeof item !== 'object') return false;
  const b = item as Partial<TreeBranch>;
  if (!(typeof b.id === 'string' && !!b.id && typeof b.workId === 'string' && typeof b.name === 'string' && typeof b.isMain === 'boolean')) {
    return false;
  }
  if (b.status !== undefined && !TREE_STATUS_SET.has(b.status)) return false;
  if (b.note !== undefined && typeof b.note !== 'string') return false;
  if (b.parentBranchId !== undefined && typeof b.parentBranchId !== 'string') return false;
  if (b.forkedAtNodeId !== undefined && typeof b.forkedAtNodeId !== 'string') return false;
  return true;
}

function isTreeNodeLike(item: unknown): item is TreeNode {
  if (!item || typeof item !== 'object') return false;
  const n = item as Partial<TreeNode>;
  if (typeof n.id !== 'string' || !n.id) return false;
  if (typeof n.branchId !== 'string' || !n.branchId) return false;
  if (!(n.parentId === null || typeof n.parentId === 'string')) return false;
  if (n.tier !== 'major' && n.tier !== 'minor') return false;
  if (typeof n.beat !== 'string') return false;
  if (!Array.isArray(n.p_refs)) return false;
  if (typeof n.progress !== 'string' || !NODE_PROGRESS_SET.has(n.progress)) return false;
  if (!n.snapshot || typeof n.snapshot !== 'object') return false;
  if (!Array.isArray(n.factRefs)) return false;
  if (n.createdBy !== 'human' && n.createdBy !== 'ai') return false;
  if (typeof n.createdAt !== 'string') return false;
  return true;
}

function branchRowToTreeBranch(r: TreeBranchRow): TreeBranch {
  const b: TreeBranch = {
    id: r.id,
    workId: r.work_id,
    name: r.name,
    isMain: r.is_main !== 0,
    createdAt: msToIso(r.created_at),
  };
  if (r.parent_branch_id) b.parentBranchId = r.parent_branch_id;
  if (r.forked_at_node_id) b.forkedAtNodeId = r.forked_at_node_id;
  if (r.style_ref_json) {
    try {
      const s = JSON.parse(r.style_ref_json) as TreeBranch['styleRef'];
      if (s && typeof s === 'object') b.styleRef = s;
    } catch {
      /* 坏 JSON 跳过 */
    }
  }
  if (r.status === 'archived' || r.status === 'discarded') b.status = r.status;
  if (r.note) b.note = r.note;
  if (r.updated_at && r.updated_at > 0) b.updatedAt = msToIso(r.updated_at);
  return b;
}

function nodeRowToTreeNode(r: TreeNodeRow): TreeNode {
  const n: TreeNode = {
    id: r.id,
    branchId: r.branch_id,
    parentId: r.parent_id ?? null,
    tier: r.tier === 'minor' ? 'minor' : 'major',
    beat: r.beat ?? '',
    p_refs: parseTreeJsonArray(r.p_refs_json),
    progress: (NODE_PROGRESS_SET.has(r.progress || '') ? r.progress : 'planned') as TreeNode['progress'],
    snapshot: parseTreeSnapshot(r.snapshot_json),
    factRefs: parseTreeJsonArray(r.fact_refs_json),
    createdBy: r.created_by === 'ai' ? 'ai' : 'human',
    createdAt: msToIso(r.created_at),
  };
  if (r.plan_json) {
    try {
      const p = JSON.parse(r.plan_json) as TreeNode['plan'];
      if (p && typeof p === 'object' && !Array.isArray(p)) n.plan = p;
    } catch {
      /* 坏 JSON 跳过 */
    }
  }
  return n;
}

/** 节点幂等比较用的规范化（createdAt 毫秒化；去掉 undefined 键）。 */
function normalizeTreeNode(n: TreeNode): string {
  return canonicalTreeJson({ ...n, createdAt: msToIso(isoToMs(n.createdAt)) });
}

/** 校验并规范化分岔载荷；非法 → null。 */
function validateForkCommit(input: unknown): ForkCommitPlan | null {
  if (!input || typeof input !== 'object') return null;
  const p = input as Partial<ForkCommitPlan>;
  if (typeof p.workId !== 'string' || !p.workId) return null;
  if (!p.branch || typeof p.branch !== 'object') return null;
  const b = p.branch as Partial<TreeBranch>;
  if (typeof b.id !== 'string' || !b.id || typeof b.name !== 'string') return null;
  const branch: TreeBranch = {
    id: b.id,
    workId: p.workId,
    name: b.name,
    isMain: false,
    createdAt: typeof b.createdAt === 'string' && b.createdAt ? b.createdAt : new Date().toISOString(),
  };
  if (typeof b.parentBranchId === 'string' && b.parentBranchId) branch.parentBranchId = b.parentBranchId;
  if (typeof b.forkedAtNodeId === 'string' && b.forkedAtNodeId) branch.forkedAtNodeId = b.forkedAtNodeId;
  if (b.styleRef && typeof b.styleRef === 'object') branch.styleRef = b.styleRef;
  if (typeof b.note === 'string' && b.note) branch.note = b.note;
  if (b.status === 'active' || b.status === 'archived' || b.status === 'discarded') branch.status = b.status;
  if (typeof b.updatedAt === 'string' && b.updatedAt) branch.updatedAt = b.updatedAt;

  const nodes: TreeNode[] = [];
  const seenNodes = new Set<string>();
  for (const raw of Array.isArray(p.nodes) ? p.nodes : []) {
    if (!isTreeNodeLike(raw)) return null;
    if (raw.branchId !== branch.id) return null;
    if (seenNodes.has(raw.id)) return null;
    seenNodes.add(raw.id);
    nodes.push(raw);
  }

  const chapters: ForkCommitPlan['chapters'] = [];
  for (const raw of Array.isArray(p.chapters) ? p.chapters : []) {
    if (!raw || typeof raw !== 'object') return null;
    const ch = raw as Partial<ForkCommitPlan['chapters'][number]>;
    if (typeof ch.id !== 'string' || !ch.id) return null;
    if (typeof ch.title !== 'string') return null;
    if (!Array.isArray(ch.paras)) return null;
    const paras: Array<{ id: string; text: string; ai: boolean }> = [];
    for (const q of ch.paras) {
      if (!q || typeof q !== 'object') return null;
      const qq = q as { id?: unknown; text?: unknown; ai?: unknown };
      if (typeof qq.id !== 'string' || !qq.id || typeof qq.text !== 'string') return null;
      paras.push({ id: qq.id, text: qq.text, ai: Boolean(qq.ai) });
    }
    chapters.push({
      id: ch.id,
      title: ch.title,
      paras,
      nodeId: typeof ch.nodeId === 'string' && ch.nodeId ? ch.nodeId : null,
      pendingSplit: ch.pendingSplit === true,
      originChapterId: typeof ch.originChapterId === 'string' && ch.originChapterId ? ch.originChapterId : undefined,
    });
  }
  return { workId: p.workId, branch, nodes, chapters };
}

export class Database {
  private readonly conn: SqliteCtor.Database;
  /** 库文件路径（`:memory:` / 空串 = 内存库，不备份）。 */
  private readonly filePath: string;

  private constructor(conn: SqliteCtor.Database, filePath = '') {
    this.conn = conn;
    this.filePath = filePath;
    this.migrate();
  }

  /**
   * 建表 + 升级：
   *  - 老库（schema_version 存在且 ≠ 当前版本）先备份库文件 `workspace.sqlite3.bak-v<prev>-<ts>`，再迁移；
   *  - 迁移本体：`MIGRATION_SQL`（CREATE IF NOT EXISTS）+ 逐列 PRAGMA 检查补列（V3_COLUMN_MIGRATIONS）
   *    + v3 索引，全部在一个事务里；任何一步失败回滚，旧库结构与数据保持原样（备份仍在）。
   *  - 幂等：重复打开不重复备份（版本已是当前版本）、不重复 ALTER（列已存在跳过）。
   */
  private migrate(): void {
    const prev = this.readSchemaVersionSafe();
    const needsUpgrade = prev !== '' && prev !== SCHEMA_VERSION;
    if (needsUpgrade) this.backupBeforeUpgrade(prev);
    try {
      this.conn.exec(MIGRATION_SQL);
      const tx = this.conn.transaction(() => {
        for (const [table, col, ddl] of V3_COLUMN_MIGRATIONS) {
          const cols = this.columnsOf(table);
          if (!cols.includes(col)) this.conn.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
        }
        for (const sql of V3_INDEX_SQL) this.conn.exec(sql);
        this.conn.exec("UPDATE chapters SET branch_id = 'main' WHERE branch_id IS NULL OR branch_id = ''");
        this.conn.exec(
          "UPDATE works SET active_branch_id = 'main' WHERE active_branch_id IS NULL OR active_branch_id = ''",
        );
        this.conn
          .prepare(
            `INSERT INTO migration_meta(key, value) VALUES(?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          )
          .run(META_SCHEMA_VERSION, SCHEMA_VERSION);
      });
      tx();
    } catch (err) {
      if (needsUpgrade) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`升级失败，已保留旧库备份：${message}`);
      }
      throw err;
    }
  }

  /** 读已存在的 schema_version；表/行不存在或读失败 → ''（新库）。 */
  private readSchemaVersionSafe(): string {
    try {
      const row = this.conn
        .prepare('SELECT value FROM migration_meta WHERE key = ?')
        .get(META_SCHEMA_VERSION) as { value?: string } | undefined;
      return row && typeof row.value === 'string' ? row.value : '';
    } catch {
      return '';
    }
  }

  /** 升级前备份旧库文件；无文件（内存库 / 测试库）跳过。备份失败 → 中止升级（不带病迁移）。 */
  private backupBeforeUpgrade(prev: string): void {
    if (!this.filePath || this.filePath === ':memory:') return;
    try {
      const dest = `${this.filePath}.bak-v${prev}-${Date.now()}`;
      copyFileSync(this.filePath, dest);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`升级前备份失败，已中止：${message}`);
    }
  }

  /* ================= 打开 / 关闭 ================= */

  static open(path: string): Database {
    return new Database(new SqliteCtor(path), path);
  }

  static openInMemory(): Database {
    return new Database(new SqliteCtor(':memory:'), '');
  }

  close(): void {
    try {
      this.conn.close();
    } catch {
      /* 已关闭 / 连接损坏：忽略 */
    }
  }

  /* ================= 工作区 ================= */

  /** 当前作品 id：未设置时回退到 default（兼容首次启动）。 */
  currentWorkId(): string {
    const row = this.conn
      .prepare('SELECT value FROM migration_meta WHERE key = ?')
      .get(META_CURRENT_WORK) as { value?: string } | undefined;
    const value = row && typeof row.value === 'string' ? row.value : '';
    return value ? value : DEFAULT_WORK_ID;
  }

  /** 设置当前作品 id（前置校验：作品须存在）。 */
  setCurrentWork(workId: string): void {
    const exists = this.conn.prepare('SELECT id FROM works WHERE id = ?').get(workId) as
      | { id?: string }
      | undefined;
    if (!exists) throw noRow();
    this.conn
      .prepare(
        `INSERT INTO migration_meta(key, value) VALUES(?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(META_CURRENT_WORK, workId);
  }

  /** 读取当前作品快照；空库（无 works 行）→ null；当前枝是空枝 → 空枝快照（docs:[]，仍带 activeBranchId）。 */
  workspaceLoad(): WorkspaceSnapshot | null {
    const workId = this.currentWorkId();
    const snap = this.workspaceLoadFor(workId);
    if (snap) return snap;
    // 空枝：works 行存在但当前分枝一章都没有 —— 必须返回「空 docs 快照」而不是 null，
    // 否则前端会把它当成「无存档」回落到默认种子文档，再保存就会把种子章写进空枝。
    return this.loadEmptyBranchSnapshot(workId);
  }

  /** 读取指定作品「当前分枝」的快照；无该作品 / 当前枝无章 → null。 */
  workspaceLoadFor(workId: string): WorkspaceSnapshot | null {
    const work = this.readWorkRow(workId);
    if (!work) return null;
    return this.loadBranchSnapshot(workId, work.active_branch_id || 'main', work);
  }

  /** 读取指定作品「指定分枝」的快照（FR-02 分岔读母枝章节 / 切枝预览）；无章 → null。 */
  workspaceLoadBranch(workId: string, branchId: string): WorkspaceSnapshot | null {
    try {
      const work = this.readWorkRow(workId);
      if (!work) return null;
      const bid = String(branchId || 'main') || 'main';
      return this.loadBranchSnapshot(workId, bid, work);
    } catch (err) {
      throw dbError(err);
    }
  }

  private readWorkRow(workId: string): {
    active_chapter_id: string;
    active_branch_id: string;
    export_indent: number;
    export_blank: number;
    export_skip_empty: number;
  } | null {
    const work = this.conn
      .prepare(
        'SELECT active_chapter_id, active_branch_id, export_indent, export_blank, export_skip_empty FROM works WHERE id = ?',
      )
      .get(workId) as
      | {
          active_chapter_id: string;
          active_branch_id: string;
          export_indent: number;
          export_blank: number;
          export_skip_empty: number;
        }
      | undefined;
    return work ?? null;
  }

  /** 回收站条目（按 work 读，全书共享，不按枝分）。 */
  private loadTrashRows(workId: string): TrashDoc[] {
    const trashRows = this.conn
      .prepare(
        'SELECT id, title, deleted_at, orig_index, branch_id, node_id, pending_split FROM trash_chapters WHERE work_id = ? ORDER BY position ASC, id ASC',
      )
      .all(workId) as Array<{
      id: string;
      title: string;
      deleted_at: number;
      orig_index: number;
      branch_id: string;
      node_id: string | null;
      pending_split: number;
    }>;
    const trashParaStmt = this.conn.prepare(
      'SELECT id, text, origin FROM trash_paragraphs WHERE trash_chapter_id = ? ORDER BY position ASC, id ASC',
    );
    return trashRows.map((row) => {
      const t: TrashDoc = {
        id: row.id,
        title: row.title,
        paras: (
          trashParaStmt.all(row.id) as Array<{ id: string; text: string; origin: string }>
        ).map((p): SnapshotPara => ({ id: p.id, text: p.text, ai: p.origin === 'ai' })),
        deletedAt: row.deleted_at,
        origIndex: row.orig_index,
      };
      if (row.branch_id && row.branch_id !== 'main') t.branchId = row.branch_id;
      if (row.node_id) t.nodeId = row.node_id;
      if (row.pending_split) t.pendingSplit = true;
      return t;
    });
  }

  /** 读指定分枝的章节段落到快照；该枝无章 → null。 */
  private loadBranchSnapshot(
    workId: string,
    branchId: string,
    work: { active_chapter_id: string; active_branch_id: string; export_indent: number; export_blank: number; export_skip_empty: number },
  ): WorkspaceSnapshot | null {
    const docs = this.loadBranchDocs(workId, branchId);
    if (docs.length === 0) return null;
    const trash = this.loadTrashRows(workId);

    const currentBranch = work.active_branch_id || 'main';
    let activeId = docs[0]!.id;
    if (branchId === currentBranch && docs.some((d) => d.id === work.active_chapter_id)) {
      activeId = work.active_chapter_id;
    }

    const snap: WorkspaceSnapshot = {
      docs,
      activeId,
      exportOpts: {
        indent: work.export_indent !== 0,
        blank: work.export_blank !== 0,
        skipEmpty: work.export_skip_empty !== 0,
      },
      trash,
    };
    if (branchId !== 'main') snap.activeBranchId = branchId;
    return snap;
  }

  /** 读某枝全部章 + 段落为 SnapshotDoc[]（按 position 升序；branchId 为 main 不外露）。 */
  private loadBranchDocs(workId: string, branchId: string): SnapshotDoc[] {
    const chapterRows = this.conn
      .prepare(
        'SELECT id, title, branch_id, node_id, pending_split, origin_chapter_id FROM chapters WHERE work_id = ? AND branch_id = ? ORDER BY position ASC, id ASC',
      )
      .all(workId, branchId) as Array<{
      id: string;
      title: string;
      branch_id: string;
      node_id: string | null;
      pending_split: number;
      origin_chapter_id: string | null;
    }>;
    const paraStmt = this.conn.prepare(
      'SELECT id, text, origin FROM paragraphs WHERE chapter_id = ? ORDER BY position ASC, id ASC',
    );
    return chapterRows.map((row) => {
      const paras = (
        paraStmt.all(row.id) as Array<{ id: string; text: string; origin: string }>
      ).map((p): SnapshotPara => ({ id: p.id, text: p.text, ai: p.origin === 'ai' }));
      const doc: SnapshotDoc = { id: row.id, title: row.title, paras };
      // 默认值不外露，保证老形状快照读回与写入逐字段相等（toEqual）。
      if (row.branch_id && row.branch_id !== 'main') doc.branchId = row.branch_id;
      if (row.node_id) doc.nodeId = row.node_id;
      if (row.pending_split) doc.pendingSplit = true;
      if (row.origin_chapter_id) doc.originChapterId = row.origin_chapter_id;
      return doc;
    });
  }

  /** 当前枝是空枝时的快照（docs 为空数组；activeBranchId 总是显式带上，供前端识别空枝）。 */
  private loadEmptyBranchSnapshot(workId: string): WorkspaceSnapshot | null {
    const work = this.readWorkRow(workId);
    if (!work) return null;
    return {
      docs: [],
      activeId: '',
      exportOpts: {
        indent: work.export_indent !== 0,
        blank: work.export_blank !== 0,
        skipEmpty: work.export_skip_empty !== 0,
      },
      trash: this.loadTrashRows(workId),
      activeBranchId: work.active_branch_id || 'main',
    };
  }

  /**
   * 全书快照（所有分枝的章，每章显式带 branchId）：删书进回收站用。
   * 与 workspaceLoadFor 的区别：不按 active_branch_id 过滤，不分枝都能进 payload、恢复后不丢枝。
   */
  private workspaceLoadAllFor(workId: string): WorkspaceSnapshot | null {
    const work = this.readWorkRow(workId);
    if (!work) return null;
    const chapterRows = this.conn
      .prepare(
        'SELECT id, title, branch_id, node_id, pending_split, origin_chapter_id FROM chapters WHERE work_id = ? ORDER BY branch_id ASC, position ASC, id ASC',
      )
      .all(workId) as Array<{
      id: string;
      title: string;
      branch_id: string;
      node_id: string | null;
      pending_split: number;
      origin_chapter_id: string | null;
    }>;
    if (chapterRows.length === 0) return null;
    const paraStmt = this.conn.prepare(
      'SELECT id, text, origin FROM paragraphs WHERE chapter_id = ? ORDER BY position ASC, id ASC',
    );
    const docs: SnapshotDoc[] = chapterRows.map((row) => {
      const paras = (
        paraStmt.all(row.id) as Array<{ id: string; text: string; origin: string }>
      ).map((p): SnapshotPara => ({ id: p.id, text: p.text, ai: p.origin === 'ai' }));
      const doc: SnapshotDoc = { id: row.id, title: row.title, paras, branchId: row.branch_id || 'main' };
      if (row.node_id) doc.nodeId = row.node_id;
      if (row.pending_split) doc.pendingSplit = true;
      if (row.origin_chapter_id) doc.originChapterId = row.origin_chapter_id;
      return doc;
    });
    const activeBranchId = work.active_branch_id || 'main';
    const activeId = docs.some((d) => d.id === work.active_chapter_id)
      ? work.active_chapter_id
      : docs.find((d) => (d.branchId || activeBranchId) === activeBranchId)?.id ?? docs[0]!.id;
    return {
      docs,
      activeId,
      exportOpts: {
        indent: work.export_indent !== 0,
        blank: work.export_blank !== 0,
        skipEmpty: work.export_skip_empty !== 0,
      },
      trash: this.loadTrashRows(workId),
      activeBranchId,
    };
  }

  /**
   * 切到某条分枝（FR-01）：改 works.active_branch_id 并把它在该枝的首章设为 active_chapter_id；
   * 返回该枝快照（空枝无章 → null，调用方据此显示「空枝」）。
   */
  workspaceSetActiveBranch(workId: string, branchId: string): WorkspaceSnapshot | null {
    try {
      const id = String(branchId || 'main') || 'main';
      const exists = this.conn.prepare('SELECT id FROM works WHERE id = ?').get(workId) as
        | { id: string }
        | undefined;
      if (!exists) throw noRow();
      const first = this.conn
        .prepare('SELECT id FROM chapters WHERE work_id = ? AND branch_id = ? ORDER BY position ASC, id ASC LIMIT 1')
        .get(workId, id) as { id: string } | undefined;
      this.conn
        .prepare('UPDATE works SET active_branch_id = ?, active_chapter_id = ?, updated_at = strftime(\'%Y-%m-%dT%H:%M:%SZ\',\'now\') WHERE id = ?')
        .run(id, first ? first.id : '', workId);
      return this.workspaceLoadFor(workId);
    } catch (err) {
      throw dbError(err);
    }
  }

  /** 保存当前作品：单事务整树替换。 */
  workspaceSave(snapshot: WorkspaceSnapshot): void {
    this.workspaceSaveFor(this.currentWorkId(), snapshot);
  }

  /** 保存指定作品（书架/恢复时用）：单事务；任何一步失败 → 回滚，旧数据不动。 */
  workspaceSaveFor(workId: string, snapshot: WorkspaceSnapshot): void {
    try {
      const tx = this.conn.transaction(() => writeWorkspaceTx(this.conn, workId, snapshot));
      tx();
    } catch (err) {
      throw dbError(err);
    }
  }

  /* ================= 模型提供商 / 选择 ================= */

  providersList(): ProviderConfig[] {
    const rows = this.conn
      .prepare(
        'SELECT id, name, base_url, protocol, models_json FROM provider_configs ORDER BY position ASC, id ASC',
      )
      .all() as Array<{
      id: string;
      name: string;
      base_url: string;
      protocol: string;
      models_json: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      baseUrl: row.base_url,
      protocol: row.protocol,
      models: parseModels(row.models_json),
    }));
  }

  providersSave(list: readonly ProviderConfig[]): void {
    try {
      const tx = this.conn.transaction(() => writeProvidersTx(this.conn, list));
      tx();
    } catch (err) {
      throw dbError(err);
    }
  }

  selectionGet(): ModelSelection {
    const row = this.conn
      .prepare('SELECT kind, provider_id, model_id FROM model_selection WHERE id = 1')
      .get() as { kind: string; provider_id: string; model_id: string } | undefined;
    if (row && row.kind === 'provider') {
      return { kind: 'provider', providerId: row.provider_id, modelId: row.model_id };
    }
    return { kind: 'mock' };
  }

  selectionSet(selection: ModelSelection): void {
    try {
      const tx = this.conn.transaction(() => writeSelectionTx(this.conn, selection));
      tx();
    } catch (err) {
      throw dbError(err);
    }
  }

  /* ================= 作品（书架） ================= */

  /**
   * 列出全部作品（不含正文）：置顶优先 → sort_order → updated_at 倒序。
   * char_count 按 Unicode 码点计数（Array.from(text).length；中文 1 字），不是 SQL length（字节）。
   */
  worksList(): WorkMeta[] {
    try {
      const rows = this.conn
        .prepare(
          'SELECT id, name, pinned, updated_at FROM works ORDER BY pinned DESC, sort_order ASC, updated_at DESC',
        )
        .all() as Array<{ id: string; name: string; pinned: number; updated_at: string }>;
      const countChapters = this.conn.prepare('SELECT COUNT(*) AS n FROM chapters WHERE work_id = ?');
      const textsStmt = this.conn.prepare(
        `SELECT p.text AS text FROM paragraphs p
         JOIN chapters c ON c.id = p.chapter_id WHERE c.work_id = ?`,
      );
      return rows.map((row): WorkMeta => {
        const chapterCount = Number((countChapters.get(row.id) as { n: number } | undefined)?.n ?? 0);
        const texts = textsStmt.all(row.id) as Array<{ text: string }>;
        let charCount = 0;
        for (const t of texts) charCount += Array.from(String(t.text ?? '')).length;
        return {
          id: row.id,
          name: row.name,
          pinned: row.pinned !== 0,
          updatedAt: row.updated_at,
          chapterCount,
          charCount,
        };
      });
    } catch (err) {
      throw dbError(err);
    }
  }

  /** 新建作品：初始快照 = 1 章 1 空段（`{id}-d1` / `{id}-p1`），sort_order = MAX+1；返回新 id。 */
  workCreate(name: string, id: string): string {
    const snap: WorkspaceSnapshot = {
      docs: [
        {
          id: `${id}-d1`,
          title: '第 1 章',
          paras: [{ id: `${id}-p1`, text: '', ai: false }],
        },
      ],
      activeId: `${id}-d1`,
      exportOpts: { ...DEFAULT_EXPORT_OPTS },
      trash: [],
    };
    try {
      const maxRow = this.conn
        .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM works')
        .get() as { m: number };
      const maxOrder = Number(maxRow.m) + 1;
      const tx = this.conn.transaction(() => {
        this.conn
          .prepare(
            `INSERT INTO works(id, name, pinned, sort_order, updated_at)
             VALUES(?, ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`,
          )
          .run(id, name, maxOrder);
        writeWorkspaceTx(this.conn, id, snap);
      });
      tx();
      return id;
    } catch (err) {
      throw dbError(err);
    }
  }

  workRename(workId: string, name: string): void {
    try {
      this.conn
        .prepare(
          "UPDATE works SET name = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?",
        )
        .run(name, workId);
    } catch (err) {
      throw dbError(err);
    }
  }

  workPin(workId: string, pinned: boolean): void {
    try {
      this.conn.prepare('UPDATE works SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, workId);
    } catch (err) {
      throw dbError(err);
    }
  }

  /**
   * 删除作品：把完整快照打包进 book_trash，再删子表与作品行（单事务）。
   * 若删的是当前作品：current_work_id 指向剩下的第一本（ORDER BY pinned DESC, sort_order ASC），无则置空。
   */
  workDelete(workId: string): void {
    try {
      const cur = this.currentWorkId();
      // 删书进回收站用「全书快照」（含所有分枝的章，每章带 branchId）：只存当前枝会在多枝后恢复丢章。
      const snapshot = this.workspaceLoadAllFor(workId);
      const row = this.conn.prepare('SELECT name, sort_order FROM works WHERE id = ?').get(workId) as
        | { name: string; sort_order: number }
        | undefined;
      if (!row) throw noRow();
      const deletedAt = Date.now();
      const payload = JSON.stringify(snapshot ?? null);
      const tx = this.conn.transaction(() => {
        this.conn
          .prepare(
            `INSERT INTO book_trash(id, name, payload, deleted_at, orig_sort_order) VALUES(?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, payload = excluded.payload,
               deleted_at = excluded.deleted_at, orig_sort_order = excluded.orig_sort_order`,
          )
          .run(workId, row.name, payload, deletedAt, row.sort_order);
        this.conn
          .prepare('DELETE FROM paragraphs WHERE chapter_id IN (SELECT id FROM chapters WHERE work_id = ?)')
          .run(workId);
        this.conn.prepare('DELETE FROM chapters WHERE work_id = ?').run(workId);
        this.conn
          .prepare(
            'DELETE FROM trash_paragraphs WHERE trash_chapter_id IN (SELECT id FROM trash_chapters WHERE work_id = ?)',
          )
          .run(workId);
        this.conn.prepare('DELETE FROM trash_chapters WHERE work_id = ?').run(workId);
        this.conn.prepare('DELETE FROM works WHERE id = ?').run(workId);
        if (cur === workId) {
          const next = this.conn
            .prepare('SELECT id FROM works ORDER BY pinned DESC, sort_order ASC LIMIT 1')
            .get() as { id: string } | undefined;
          this.conn
            .prepare(
              `INSERT INTO migration_meta(key, value) VALUES(?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
            )
            .run(META_CURRENT_WORK, next ? next.id : '');
        }
      });
      tx();
    } catch (err) {
      throw dbError(err);
    }
  }

  /** 回收站列表（不含 payload 正文，避免列表读取整库）；按 deleted_at 倒序。 */
  workTrashList(): TrashedWorkMeta[] {
    try {
      const rows = this.conn
        .prepare(
          'SELECT id, name, deleted_at, orig_sort_order, payload FROM book_trash ORDER BY deleted_at DESC',
        )
        .all() as Array<{
        id: string;
        name: string;
        deleted_at: number;
        orig_sort_order: number;
        payload: string;
      }>;
      return rows.map((row): TrashedWorkMeta => {
        let chapterCount = 0;
        try {
          const parsed = JSON.parse(row.payload) as { docs?: unknown } | null;
          if (parsed && Array.isArray(parsed.docs)) chapterCount = parsed.docs.length;
        } catch {
          chapterCount = 0;
        }
        return {
          id: row.id,
          name: row.name,
          deletedAt: row.deleted_at,
          origSortOrder: row.orig_sort_order,
          chapterCount,
        };
      });
    } catch (err) {
      throw dbError(err);
    }
  }

  /** 从回收站恢复作品：payload 还原为 works 行 + 子表；原 id 被占用则改用 newId。返回实际恢复的 id。 */
  workRestore(trashId: string, newId: string): string {
    try {
      const row = this.conn
        .prepare('SELECT name, orig_sort_order, payload FROM book_trash WHERE id = ?')
        .get(trashId) as { name: string; orig_sort_order: number; payload: string } | undefined;
      if (!row) throw noRow();
      let snapshot: WorkspaceSnapshot;
      try {
        const parsed = JSON.parse(row.payload) as WorkspaceSnapshot | null;
        snapshot =
          parsed && typeof parsed === 'object'
            ? parsed
            : { docs: [], activeId: '', exportOpts: { ...DEFAULT_EXPORT_OPTS }, trash: [] };
      } catch {
        snapshot = { docs: [], activeId: '', exportOpts: { ...DEFAULT_EXPORT_OPTS }, trash: [] };
      }
      const occupied = this.conn.prepare('SELECT id FROM works WHERE id = ?').get(trashId) as
        | { id: string }
        | undefined;
      const restoreId = occupied ? newId : trashId;
      const tx = this.conn.transaction(() => {
        this.conn
          .prepare(
            `INSERT INTO works(id, name, pinned, sort_order, updated_at)
             VALUES(?, ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`,
          )
          .run(restoreId, row.name, row.orig_sort_order);
        writeWorkspaceTx(this.conn, restoreId, snapshot);
        this.conn.prepare('DELETE FROM book_trash WHERE id = ?').run(trashId);
      });
      tx();
      return restoreId;
    } catch (err) {
      throw dbError(err);
    }
  }

  /** 彻底删除回收站中的一条（不可恢复）。 */
  workTrashPurge(trashId: string): void {
    try {
      this.conn.prepare('DELETE FROM book_trash WHERE id = ?').run(trashId);
    } catch (err) {
      throw dbError(err);
    }
  }

  /** 清空回收站。 */
  workTrashEmpty(): void {
    try {
      this.conn.prepare('DELETE FROM book_trash').run();
    } catch (err) {
      throw dbError(err);
    }
  }

  /* ================= 世界树（schema v2 表 + v3 列；WorldTreeRepo 的 SQLite 同形实现） ================= */

  /** 某作品全部分枝（主线优先 → 创建时间升序）。 */
  treeListBranches(workId: string): TreeBranch[] {
    try {
      const rows = this.conn
        .prepare(
          `SELECT id, work_id, name, is_main, parent_branch_id, forked_at_node_id, style_ref_json, created_at, status, note, updated_at
           FROM tree_branches WHERE work_id = ? ORDER BY is_main DESC, created_at ASC, rowid ASC`,
        )
        .all(workId) as TreeBranchRow[];
      return rows.map(branchRowToTreeBranch);
    } catch {
      return [];
    }
  }

  /** 某分枝全部节点（创建时间升序）。 */
  treeListNodes(branchId: string): TreeNode[] {
    try {
      const rows = this.conn
        .prepare(
          `SELECT id, work_id, branch_id, parent_id, tier, beat, p_refs_json, progress, plan_json, snapshot_json, fact_refs_json, created_by, created_at
           FROM tree_nodes WHERE branch_id = ? ORDER BY created_at ASC, rowid ASC`,
        )
        .all(branchId) as TreeNodeRow[];
      return rows.map(nodeRowToTreeNode);
    } catch {
      return [];
    }
  }

  /** 新建 / 更新分枝元数据（同 id 覆盖）。非法形状 → ok:false。 */
  treeSaveBranch(b: TreeBranch): { ok: boolean } {
    if (!isTreeBranchLike(b)) return { ok: false };
    try {
      const status = b.status === 'archived' || b.status === 'discarded' ? b.status : 'active';
      this.conn
        .prepare(
          `INSERT INTO tree_branches(id, work_id, name, is_main, parent_branch_id, forked_at_node_id, style_ref_json, created_at, status, note, updated_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             work_id = excluded.work_id, name = excluded.name, is_main = excluded.is_main,
             parent_branch_id = excluded.parent_branch_id, forked_at_node_id = excluded.forked_at_node_id,
             style_ref_json = excluded.style_ref_json, status = excluded.status, note = excluded.note,
             updated_at = excluded.updated_at`,
        )
        .run(
          b.id,
          b.workId,
          b.name,
          b.isMain ? 1 : 0,
          b.parentBranchId || null,
          b.forkedAtNodeId || null,
          b.styleRef ? JSON.stringify(b.styleRef) : null,
          isoToMs(b.createdAt),
          status,
          typeof b.note === 'string' ? b.note : '',
          typeof b.updatedAt === 'string' && b.updatedAt ? isoToMs(b.updatedAt) : null,
        );
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /**
   * append-only 写节点（同 local repo 口径）：同 id 同内容幂等 → ok；同 id 不同内容 → conflict；
   * 父节点缺失 / 父不在同一枝 → stale。work_id 取该枝所属作品（枝缺失时回落当前作品）。
   */
  treeAppendNode(n: TreeNode): { ok: true; id: string } | { ok: false; code: 'stale' | 'conflict' } {
    if (!isTreeNodeLike(n)) return { ok: false, code: 'conflict' };
    try {
      const existingRow = this.conn
        .prepare(
          `SELECT id, work_id, branch_id, parent_id, tier, beat, p_refs_json, progress, plan_json, snapshot_json, fact_refs_json, created_by, created_at
           FROM tree_nodes WHERE id = ?`,
        )
        .get(n.id) as TreeNodeRow | undefined;
      if (existingRow) {
        const same = normalizeTreeNode(nodeRowToTreeNode(existingRow)) === normalizeTreeNode(n);
        return same ? { ok: true, id: n.id } : { ok: false, code: 'conflict' };
      }
      if (n.parentId !== null) {
        const parent = this.conn.prepare('SELECT branch_id FROM tree_nodes WHERE id = ?').get(n.parentId) as
          | { branch_id?: string }
          | undefined;
        if (!parent || parent.branch_id !== n.branchId) return { ok: false, code: 'stale' };
      }
      const br = this.conn.prepare('SELECT work_id FROM tree_branches WHERE id = ?').get(n.branchId) as
        | { work_id?: string }
        | undefined;
      const workId = br && br.work_id ? br.work_id : this.currentWorkId();
      this.conn
        .prepare(
          `INSERT INTO tree_nodes(id, work_id, branch_id, parent_id, tier, beat, p_refs_json, progress, plan_json, snapshot_json, fact_refs_json, created_by, created_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          n.id,
          workId,
          n.branchId,
          n.parentId,
          n.tier,
          n.beat,
          JSON.stringify(Array.isArray(n.p_refs) ? n.p_refs : []),
          n.progress,
          n.plan ? JSON.stringify(n.plan) : null,
          JSON.stringify(n.snapshot),
          JSON.stringify(Array.isArray(n.factRefs) ? n.factRefs : []),
          n.createdBy,
          isoToMs(n.createdAt),
        );
      return { ok: true, id: n.id };
    } catch {
      return { ok: false, code: 'stale' };
    }
  }

  /** 手改进度（四态之一）；非法值 / 节点不存在 → ok:false。 */
  treeUpdateNodeProgress(nodeId: string, p: NodeProgress): { ok: boolean } {
    if (!NODE_PROGRESS_SET.has(p)) return { ok: false };
    try {
      const r = this.conn.prepare('UPDATE tree_nodes SET progress = ? WHERE id = ?').run(p, nodeId);
      return { ok: Number(r.changes) > 0 };
    } catch {
      return { ok: false };
    }
  }

  /** 删节点：仅 minor 且未落地（§13.1）；大节点 / 已落地 / 不存在 → ok:false。 */
  treeDeleteNode(nodeId: string): { ok: boolean } {
    try {
      const row = this.conn.prepare('SELECT tier, progress FROM tree_nodes WHERE id = ?').get(nodeId) as
        | { tier: string; progress: string }
        | undefined;
      if (!row) return { ok: false };
      if (row.tier !== 'minor' || row.progress === 'landed') return { ok: false };
      this.conn.prepare('DELETE FROM tree_nodes WHERE id = ?').run(nodeId);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /** FR-04：删节点（不限 tier/progress），子节点自动上挂一级；单事务。 */
  treeDeleteNodeCascade(nodeId: string): { ok: boolean } {
    try {
      const row = this.conn.prepare('SELECT parent_id FROM tree_nodes WHERE id = ?').get(nodeId) as
        | { parent_id: string | null }
        | undefined;
      if (!row) return { ok: false };
      const parentId = row.parent_id ?? null;
      const tx = this.conn.transaction(() => {
        this.conn.prepare('UPDATE tree_nodes SET parent_id = ? WHERE parent_id = ?').run(parentId, nodeId);
        this.conn.prepare('DELETE FROM tree_nodes WHERE id = ?').run(nodeId);
      });
      tx();
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /** T5 章纲：改 beat / plan（已落地节点只放行「只补 hook」；plan 按字段合并，空串删字段）。 */
  treeUpdateNodePlan(
    nodeId: string,
    patch: { beat?: string; plan?: { when?: string; where?: string; hook?: string } },
  ): { ok: boolean } {
    if (!patch || typeof patch !== 'object') return { ok: false };
    try {
      const row = this.conn.prepare('SELECT progress, plan_json FROM tree_nodes WHERE id = ?').get(nodeId) as
        | { progress: string; plan_json: string | null }
        | undefined;
      if (!row) return { ok: false };
      const hasBeat = 'beat' in patch && typeof patch.beat === 'string';
      const hasPlanObj = !!patch.plan && typeof patch.plan === 'object';
      const planKeys = hasPlanObj ? Object.keys(patch.plan as object) : [];
      const hookOnly = !hasBeat && hasPlanObj && planKeys.length === 1 && planKeys[0] === 'hook';
      if (row.progress === 'landed' && !hookOnly) return { ok: false };
      let beat = '';
      if (hasBeat) {
        beat = String(patch.beat).trim();
        if (!beat) return { ok: false };
      }
      let nextPlan: { when?: string; where?: string; hook?: string } | null = null;
      if (row.plan_json) {
        try {
          const pv = JSON.parse(row.plan_json) as unknown;
          if (pv && typeof pv === 'object' && !Array.isArray(pv)) nextPlan = pv as { when?: string; where?: string; hook?: string };
        } catch {
          nextPlan = null;
        }
      }
      if (hasPlanObj) {
        const plan: { when?: string; where?: string; hook?: string } = nextPlan ? { ...nextPlan } : {};
        const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
        const pobj = patch.plan!;
        if ('when' in pobj) {
          const v = clean(pobj.when);
          if (v) plan.when = v;
          else delete plan.when;
        }
        if ('where' in pobj) {
          const v = clean(pobj.where);
          if (v) plan.where = v;
          else delete plan.where;
        }
        if ('hook' in pobj) {
          const v = clean(pobj.hook);
          if (v) plan.hook = v;
          else delete plan.hook;
        }
        nextPlan = Object.keys(plan).length ? plan : null;
      }
      const planJson = nextPlan ? JSON.stringify(nextPlan) : null;
      if (hasBeat) {
        this.conn.prepare('UPDATE tree_nodes SET beat = ?, plan_json = ? WHERE id = ?').run(beat, planJson, nodeId);
      } else {
        this.conn.prepare('UPDATE tree_nodes SET plan_json = ? WHERE id = ?').run(planJson, nodeId);
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /** T5 续写到下一节点：把段落 id 追加进 p_refs（去重、保序；不动 progress）。 */
  treeAppendNodeRefs(nodeId: string, paraIds: readonly string[]): { ok: boolean } {
    try {
      const row = this.conn.prepare('SELECT p_refs_json FROM tree_nodes WHERE id = ?').get(nodeId) as
        | { p_refs_json: string }
        | undefined;
      if (!row) return { ok: false };
      const cur = parseTreeJsonArray(row.p_refs_json);
      const add: string[] = [];
      for (const raw of Array.isArray(paraIds) ? paraIds : []) {
        const x = String(raw || '').trim();
        if (x && cur.indexOf(x) < 0 && add.indexOf(x) < 0) add.push(x);
      }
      if (!add.length) return { ok: true };
      this.conn
        .prepare('UPDATE tree_nodes SET p_refs_json = ? WHERE id = ?')
        .run(JSON.stringify(cur.concat(add)), nodeId);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /** v1.2 FR-12 未接环 2：节点时刻地图编辑追加进 snapshot_json 的 delta.mapDiffs（保持追加顺序）。 */
  treeAppendNodeMapDiffs(nodeId: string, diffs: readonly NodeMapDiff[]): { ok: boolean } {
    const list = (Array.isArray(diffs) ? diffs : []).filter(
      (d): d is NodeMapDiff => !!d && typeof d === 'object' && (d.op === 'add' || d.op === 'move' || d.op === 'rename'),
    );
    if (!list.length) return { ok: false };
    try {
      const row = this.conn.prepare('SELECT snapshot_json FROM tree_nodes WHERE id = ?').get(nodeId) as
        | { snapshot_json: string }
        | undefined;
      if (!row) return { ok: false };
      let snap: { baseSnapshotId?: string | null; delta?: { entityDiffs?: unknown[]; mapDiffs?: unknown[] } } = {};
      try {
        const parsed = JSON.parse(row.snapshot_json) as typeof snap;
        if (parsed && typeof parsed === 'object') snap = parsed;
      } catch {
        snap = {};
      }
      const delta = (snap.delta && typeof snap.delta === 'object' ? snap.delta : { entityDiffs: [] }) as {
        entityDiffs?: unknown[];
        mapDiffs?: unknown[];
      };
      const prev = Array.isArray(delta.mapDiffs) ? delta.mapDiffs : [];
      const next = {
        ...snap,
        delta: { ...delta, entityDiffs: Array.isArray(delta.entityDiffs) ? delta.entityDiffs : [], mapDiffs: [...prev, ...list] },
      };
      this.conn.prepare('UPDATE tree_nodes SET snapshot_json = ? WHERE id = ?').run(JSON.stringify(next), nodeId);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /**
   * 删分枝（枝 + 该枝全部节点；主枝不可删 → ok:false）。
   * 章关联（删枝时章节进回收站，FR-01 规则 4）在主线 2 接线，这里先只动树。
   */
  treeDeleteBranch(branchId: string): { ok: boolean } {
    try {
      const row = this.conn.prepare('SELECT is_main FROM tree_branches WHERE id = ?').get(branchId) as
        | { is_main: number }
        | undefined;
      if (!row || row.is_main) return { ok: false };
      const tx = this.conn.transaction(() => {
        // FR-01 规则 4 / D2：章节由命令层先转进回收站（可恢复），这里清掉该枝在原表里的段落与章节，
        // 避免留下 branch_id 指向已删枝的孤儿章；节点与分枝本身不可恢复。
        this.conn
          .prepare('DELETE FROM paragraphs WHERE chapter_id IN (SELECT id FROM chapters WHERE branch_id = ?)')
          .run(branchId);
        this.conn.prepare('DELETE FROM chapters WHERE branch_id = ?').run(branchId);
        this.conn.prepare('DELETE FROM tree_nodes WHERE branch_id = ?').run(branchId);
        this.conn.prepare('DELETE FROM tree_branches WHERE id = ?').run(branchId);
      });
      tx();
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /**
   * 分岔提交（FR-02 规则 2）：单事务写 新枝 + 复制节点 + 复制章节/段落 + 切当前枝；
   * 任何一步失败整体回滚（不留半成品枝）。载荷由 usecase `planForkCopy` 产出。
   */
  forkBranch(plan: unknown): { ok: boolean; code?: string } {
    const p = validateForkCommit(plan);
    if (!p) return { ok: false, code: 'bad-args' };
    try {
      const tx = this.conn.transaction(() => {
        const dup = this.conn.prepare('SELECT id FROM tree_branches WHERE id = ?').get(p.branch.id);
        if (dup) throw new Error('branch-exists');
        const work = this.conn.prepare('SELECT id FROM works WHERE id = ?').get(p.workId);
        if (!work) throw new Error('work-not-found');
        const status = p.branch.status === 'archived' || p.branch.status === 'discarded' ? p.branch.status : 'active';
        this.conn
          .prepare(
            `INSERT INTO tree_branches(id, work_id, name, is_main, parent_branch_id, forked_at_node_id, style_ref_json, created_at, status, note, updated_at)
             VALUES(?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            p.branch.id,
            p.workId,
            p.branch.name,
            p.branch.parentBranchId || null,
            p.branch.forkedAtNodeId || null,
            p.branch.styleRef ? JSON.stringify(p.branch.styleRef) : null,
            isoToMs(p.branch.createdAt),
            status,
            typeof p.branch.note === 'string' ? p.branch.note : '',
            typeof p.branch.updatedAt === 'string' && p.branch.updatedAt ? isoToMs(p.branch.updatedAt) : null,
          );
        const insNode = this.conn.prepare(
          `INSERT INTO tree_nodes(id, work_id, branch_id, parent_id, tier, beat, p_refs_json, progress, plan_json, snapshot_json, fact_refs_json, created_by, created_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const n of p.nodes) {
          insNode.run(
            n.id,
            p.workId,
            p.branch.id,
            n.parentId,
            n.tier,
            n.beat,
            JSON.stringify(Array.isArray(n.p_refs) ? n.p_refs : []),
            n.progress,
            n.plan ? JSON.stringify(n.plan) : null,
            JSON.stringify(n.snapshot),
            JSON.stringify(Array.isArray(n.factRefs) ? n.factRefs : []),
            n.createdBy,
            isoToMs(n.createdAt),
          );
        }
        const insCh = this.conn.prepare(
          `INSERT INTO chapters(id, work_id, title, position, branch_id, node_id, pending_split, origin_chapter_id)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const insPara = this.conn.prepare(
          'INSERT INTO paragraphs(id, chapter_id, text, origin, position) VALUES(?, ?, ?, ?, ?)',
        );
        let lastChapterId = '';
        p.chapters.forEach((ch, ci) => {
          insCh.run(
            ch.id,
            p.workId,
            ch.title,
            ci,
            p.branch.id,
            ch.nodeId || null,
            ch.pendingSplit ? 1 : 0,
            ch.originChapterId || null,
          );
          ch.paras.forEach((para, pi) => {
            insPara.run(para.id, ch.id, para.text, para.ai ? 'ai' : 'user', pi);
          });
          lastChapterId = ch.id;
        });
        // 新枝设为当前：当前章 = 复制后的最后一章（无复制章 → ''）
        const upd = this.conn
          .prepare(
            "UPDATE works SET active_branch_id = ?, active_chapter_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?",
          )
          .run(p.branch.id, lastChapterId, p.workId);
        if (Number(upd.changes) === 0) throw new Error('work-not-found');
      });
      tx();
      return { ok: true };
    } catch {
      return { ok: false, code: 'fork-failed' };
    }
  }

  /* ================= 世界事件（schema v2；WorldEventRepo 的 SQLite 同形表） ================= */

  /**
   * append-only 写入世界事件；按 `id` / `content_hash` 幂等（INSERT OR IGNORE，重复 = 不新增）。
   * 返回实际新增条数；写失败不抛，返回 `{ok:false, code:'write-failed'}`（与端口语义一致）。
   */
  appendWorldEvents(events: readonly WorldEvent[]): { ok: true; appended: number } | { ok: false; code: 'write-failed' } {
    try {
      const ins = this.conn.prepare(
        `INSERT OR IGNORE INTO world_events(
           id, project_id, branch_id, timeline_id, story_time, type, entity_id, entity_type,
           attribute, value_json, valid_from, valid_to, cause_event_ids_json, requires_json,
           source, content_hash, recorded_at
         ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const e of events) {
        if (!e || typeof e.id !== 'string' || !e.id || typeof e.contentHash !== 'string' || !e.contentHash) {
          return { ok: false, code: 'write-failed' };
        }
      }
      const tx = this.conn.transaction((list: readonly WorldEvent[]) => {
        let n = 0;
        for (const e of list) {
          if (!e || typeof e.id !== 'string' || !e.id) continue;
          const r = ins.run(
            e.id,
            String(e.projectId ?? ''),
            String(e.branchId ?? ''),
            String(e.timelineId ?? ''),
            int(e.storyTime),
            String(e.type ?? ''),
            String(e.entityId ?? ''),
            String(e.entityType ?? ''),
            String(e.attribute ?? ''),
            JSON.stringify(e.value === undefined ? null : e.value),
            int(e.valid?.from),
            e.valid && e.valid.to !== null && e.valid.to !== undefined ? int(e.valid.to) : null,
            JSON.stringify(Array.isArray(e.causeEventIds) ? e.causeEventIds : []),
            JSON.stringify(Array.isArray(e.requires) ? e.requires : []),
            String(e.source ?? 'user'),
            String(e.contentHash ?? ''),
            String(e.recordedAt ?? ''),
          );
          n += Number(r.changes ?? 0);
        }
        return n;
      });
      return { ok: true, appended: tx(events) };
    } catch {
      return { ok: false, code: 'write-failed' };
    }
  }

  /** 按 scope 过滤读取世界事件（给了的字段才比）；按写入顺序（rowid）返回。 */
  listWorldEvents(scope: Partial<{ projectId: string; branchId: string; timelineId: string }> = {}): WorldEvent[] {
    try {
      const where: string[] = [];
      const args: unknown[] = [];
      if (scope.projectId !== undefined) {
        where.push('project_id = ?');
        args.push(scope.projectId);
      }
      if (scope.branchId !== undefined) {
        where.push('branch_id = ?');
        args.push(scope.branchId);
      }
      if (scope.timelineId !== undefined) {
        where.push('timeline_id = ?');
        args.push(scope.timelineId);
      }
      const sql = `SELECT * FROM world_events${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY rowid`;
      const rows = this.conn.prepare(sql).all(...args) as Array<Record<string, unknown>>;
      const out: WorldEvent[] = [];
      for (const r of rows) {
        try {
          out.push({
            id: String(r.id),
            projectId: String(r.project_id),
            branchId: String(r.branch_id),
            timelineId: String(r.timeline_id),
            storyTime: Number(r.story_time),
            type: String(r.type),
            entityId: String(r.entity_id),
            entityType: String(r.entity_type) as WorldEvent['entityType'],
            attribute: String(r.attribute),
            value: JSON.parse(String(r.value_json)),
            valid: { from: Number(r.valid_from), to: r.valid_to === null ? null : Number(r.valid_to) },
            causeEventIds: JSON.parse(String(r.cause_event_ids_json)) as string[],
            requires: JSON.parse(String(r.requires_json)) as WorldEvent['requires'],
            source: String(r.source),
            contentHash: String(r.content_hash),
            recordedAt: String(r.recorded_at),
          });
        } catch {
          /* 坏行跳过 */
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  /* ================= 诊断 / 测试辅助 ================= */

  /** 读 schema_version（migration_meta）。 */
  schemaVersion(): string {
    const row = this.conn
      .prepare('SELECT value FROM migration_meta WHERE key = ?')
      .get(META_SCHEMA_VERSION) as { value?: string } | undefined;
    return row && typeof row.value === 'string' ? row.value : '';
  }

  /** 统计任意表行数（表名由调用方给，不接外部输入；仅测试/排错用）。 */
  countRows(table: string): number {
    const row = this.conn.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
    return Number(row.n);
  }

  /** 某表列名列表（PRAGMA table_info；测试断言「无密钥列」用）。 */
  columnsOf(table: string): string[] {
    const rows = this.conn.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return rows.map((r) => r.name);
  }

  /** 测试辅助：直接在连接上执行一条 SQL（模拟外部损坏/注入场景）。 */
  execRaw(sql: string): void {
    this.conn.exec(sql);
  }
}