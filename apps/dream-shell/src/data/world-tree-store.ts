/**
 * 世界树仓的本地实现（WorldTreeRepo → localStorage / 内存兜底）。
 *
 * 分层位置：`ui → usecase → ports ← adapters`，本文件是 **adapter**（浏览器端）。
 * 桌面端（SQLite `tree_branches` / `tree_nodes` 表）与云端（Prisma）以后各写一份同形状实现。
 *
 * 语义（对齐 `packages/usecase/src/ports.ts` 的 `WorldTreeRepo`）：
 *  - `appendNode` 只增不改：同 id 同内容 = 幂等（返回 ok:true 同 id）；同 id 不同内容 → `conflict`；
 *    父节点缺失 / 父节点不在同一分枝 → `stale`；
 *  - 写入按 `created_at` 不早于父节点的顺序保留（父必须先存在）；
 *  - `updateNodeProgress` 只改四态；`deleteNode` 仅允许 minor 且未落地（§13.1）；
 *  - 读/写失败不抛：读 → []，写 → `{ok:false}`；
 *  - 脏数据逐条跳过，坏 JSON 从空仓重来（同 world-event-store.ts 口径）。
 *
 * 键名只在本文件出现。
 */
import type { NodeMapDiff, NodeProgress, TreeBranch, TreeNode } from '@novel/contracts';
import type { WorldTreeRepo } from '@novel/usecase';
import type { StorageLike } from './style-card-store.js';
import { getNovelBridge, isElectronRuntime } from './runtime-env.js';
import { createElectronWorldTreeRepo } from './electron-world-tree-store.js';

export const WORLD_TREE_STORAGE_KEY = 'ai-novel-studio:world-tree-v1';

export interface WorldTreeRepoOptions {
  storage?: StorageLike | null;
}

function defaultStorage(): StorageLike | null {
  try {
    const g = globalThis as { localStorage?: StorageLike };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

interface TreeState {
  branches: TreeBranch[];
  nodes: TreeNode[];
}

const PROGRESS_SET = new Set(['planned', 'writing', 'landed', 'skipped']);
const BRANCH_STATUS_SET = new Set(['active', 'archived', 'discarded']);

function isBranchLike(item: unknown): item is TreeBranch {
  if (!item || typeof item !== 'object') return false;
  const b = item as Partial<TreeBranch>;
  if (!(typeof b.id === 'string' && !!b.id && typeof b.workId === 'string' && typeof b.name === 'string' && typeof b.isMain === 'boolean')) return false;
  if (b.status !== undefined && !BRANCH_STATUS_SET.has(b.status)) return false;
  if (b.note !== undefined && typeof b.note !== 'string') return false;
  return true;
}

function isNodeLike(item: unknown): item is TreeNode {
  if (!item || typeof item !== 'object') return false;
  const n = item as Partial<TreeNode>;
  if (typeof n.id !== 'string' || !n.id) return false;
  if (typeof n.branchId !== 'string' || !n.branchId) return false;
  if (!(n.parentId === null || typeof n.parentId === 'string')) return false;
  if (n.tier !== 'major' && n.tier !== 'minor') return false;
  if (typeof n.beat !== 'string') return false;
  if (!Array.isArray(n.p_refs)) return false;
  if (typeof n.progress !== 'string' || !PROGRESS_SET.has(n.progress)) return false;
  if (!n.snapshot || typeof n.snapshot !== 'object') return false;
  if (!Array.isArray(n.factRefs)) return false;
  if (n.createdBy !== 'human' && n.createdBy !== 'ai') return false;
  if (typeof n.createdAt !== 'string') return false;
  return true;
}

function parseState(raw: string | null | undefined): TreeState {
  if (raw === null || raw === undefined || raw === '') return { branches: [], nodes: [] };
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') return { branches: [], nodes: [] };
  const obj = parsed as { branches?: unknown; nodes?: unknown };
  const branches = Array.isArray(obj.branches) ? obj.branches.filter(isBranchLike) : [];
  const nodes = Array.isArray(obj.nodes) ? obj.nodes.filter(isNodeLike) : [];
  return { branches, nodes };
}

/** 节点内容相等（用于 appendNode 幂等 / conflict 判定；忽略 JSON 字段顺序）。 */
function sameNode(a: TreeNode, b: TreeNode): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = canonical((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}

export function createLocalWorldTreeRepo(opts: WorldTreeRepoOptions = {}): WorldTreeRepo {
  const store: StorageLike = opts?.storage ?? defaultStorage() ?? memoryStorage();

  const read = (): TreeState | null => {
    try {
      return parseState(store.getItem(WORLD_TREE_STORAGE_KEY));
    } catch {
      return null;
    }
  };
  const write = (st: TreeState): boolean => {
    try {
      store.setItem(WORLD_TREE_STORAGE_KEY, JSON.stringify(st));
      return true;
    } catch {
      return false;
    }
  };

  const listBranches = async (workId: string): Promise<TreeBranch[]> => {
    const st = read();
    if (!st) return [];
    return st.branches.filter((b) => b.workId === workId);
  };

  const listNodes = async (branchId: string): Promise<TreeNode[]> => {
    const st = read();
    if (!st) return [];
    return st.nodes.filter((n) => n.branchId === branchId);
  };

  const appendNode = async (
    n: TreeNode,
  ): Promise<{ ok: true; id: string } | { ok: false; code: 'stale' | 'conflict' }> => {
    if (!isNodeLike(n)) return { ok: false, code: 'conflict' };
    const st = read();
    if (!st) return { ok: false, code: 'stale' };
    const existing = st.nodes.find((x) => x.id === n.id);
    if (existing) {
      return sameNode(existing, n) ? { ok: true, id: n.id } : { ok: false, code: 'conflict' };
    }
    if (n.parentId !== null) {
      const parent = st.nodes.find((x) => x.id === n.parentId);
      if (!parent || parent.branchId !== n.branchId) return { ok: false, code: 'stale' };
    }
    st.nodes.push(n);
    if (!write(st)) return { ok: false, code: 'stale' };
    return { ok: true, id: n.id };
  };

  /** 新建/更新分枝元数据（同 id 覆盖；非法形状 → ok:false，不写入）。 */
  const saveBranch = async (b: TreeBranch): Promise<{ ok: boolean }> => {
    if (!isBranchLike(b)) return { ok: false };
    const st = read();
    if (!st) return { ok: false };
    const idx = st.branches.findIndex((x) => x.id === b.id);
    if (idx >= 0) st.branches[idx] = b;
    else st.branches.push(b);
    return { ok: write(st) };
  };

  const updateNodeProgress = async (nodeId: string, p: NodeProgress): Promise<{ ok: boolean }> => {
    if (!PROGRESS_SET.has(p)) return { ok: false };
    const st = read();
    if (!st) return { ok: false };
    const node = st.nodes.find((x) => x.id === nodeId);
    if (!node) return { ok: false };
    node.progress = p;
    return { ok: write(st) };
  };

  const deleteNode = async (nodeId: string): Promise<{ ok: boolean }> => {
    const st = read();
    if (!st) return { ok: false };
    const idx = st.nodes.findIndex((x) => x.id === nodeId);
    if (idx < 0) return { ok: false };
    const node = st.nodes[idx]!;
    if (node.tier !== 'minor' || node.progress === 'landed') return { ok: false };
    st.nodes.splice(idx, 1);
    return { ok: write(st) };
  };

  /** FR-04：删节点（任意 tier/progress）+ 子节点上挂一级。 */
  const deleteNodeCascade = async (nodeId: string): Promise<{ ok: boolean }> => {
    const st = read();
    if (!st) return { ok: false };
    const idx = st.nodes.findIndex((x) => x.id === nodeId);
    if (idx < 0) return { ok: false };
    const parentId = st.nodes[idx]!.parentId ?? null;
    for (const x of st.nodes) {
      if (x.parentId === nodeId) x.parentId = parentId;
    }
    st.nodes.splice(idx, 1);
    return { ok: write(st) };
  };

  /**
   * T5 章纲：改节点走向（beat / plan 合并）。
   * 已落地节点冻结成事实 → 改 beat / when / where 一律 ok:false；**唯一例外**：
   * 只补/改 `plan.hook`（章末钩子软提示正是对已落地的一章问的，§13.8）。
   */
  const updateNodePlan = async (
    nodeId: string,
    patch: { beat?: string; plan?: { when?: string; where?: string; hook?: string } },
  ): Promise<{ ok: boolean }> => {
    if (!patch || typeof patch !== 'object') return { ok: false };
    const st = read();
    if (!st) return { ok: false };
    const node = st.nodes.find((x) => x.id === nodeId);
    if (!node) return { ok: false };
    const hasBeat = 'beat' in patch && typeof patch.beat === 'string';
    const hasPlanObj = !!patch.plan && typeof patch.plan === 'object';
    const planKeys = hasPlanObj ? Object.keys(patch.plan as object) : [];
    const hookOnly = !hasBeat && hasPlanObj && planKeys.length === 1 && planKeys[0] === 'hook';
    if (node.progress === 'landed' && !hookOnly) return { ok: false };
    if (typeof patch.beat === 'string') {
      const b = patch.beat.trim();
      if (!b) return { ok: false };
      node.beat = b;
    }
    if (patch.plan && typeof patch.plan === 'object') {
      const next: { when?: string; where?: string; hook?: string } = { ...(node.plan || {}) };
      const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
      if ('when' in patch.plan) {
        const v = clean(patch.plan.when);
        if (v) next.when = v;
        else delete next.when;
      }
      if ('where' in patch.plan) {
        const v = clean(patch.plan.where);
        if (v) next.where = v;
        else delete next.where;
      }
      if ('hook' in patch.plan) {
        const v = clean(patch.plan.hook);
        if (v) next.hook = v;
        else delete next.hook;
      }
      if (Object.keys(next).length) node.plan = next;
      else delete node.plan;
    }
    return { ok: write(st) };
  };

  /** T5 续写到下一节点：把新写入的段落 id 追加进 p_refs（去重、保序；不动 progress）。 */
  const appendNodeRefs = async (nodeId: string, paraIds: readonly string[]): Promise<{ ok: boolean }> => {
    const st = read();
    if (!st) return { ok: false };
    const node = st.nodes.find((x) => x.id === nodeId);
    if (!node) return { ok: false };
    const add: string[] = [];
    for (const raw of Array.isArray(paraIds) ? paraIds : []) {
      const x = String(raw || '').trim();
      if (!!x && node.p_refs.indexOf(x) < 0 && add.indexOf(x) < 0) add.push(x);
    }
    if (!add.length) return { ok: true };
    node.p_refs = node.p_refs.concat(add);
    return { ok: write(st) };
  };

  /** v1.2 FR-12 未接环 2：节点时刻地图编辑追加进 snapshot.delta.mapDiffs（保持追加顺序）。 */
  const appendNodeMapDiffs = async (nodeId: string, diffs: readonly NodeMapDiff[]): Promise<{ ok: boolean }> => {
    const list = (Array.isArray(diffs) ? diffs : []).filter(
      (d): d is NodeMapDiff => !!d && typeof d === 'object' && (d.op === 'add' || d.op === 'move' || d.op === 'rename'),
    );
    if (!list.length) return { ok: false };
    const st = read();
    if (!st) return { ok: false };
    const node = st.nodes.find((x) => x.id === nodeId);
    if (!node) return { ok: false };
    const delta = (node.snapshot && node.snapshot.delta) || { entityDiffs: [] };
    const prev = Array.isArray(delta.mapDiffs) ? delta.mapDiffs : [];
    node.snapshot = { ...(node.snapshot || { baseSnapshotId: null, delta }), delta: { ...delta, mapDiffs: [...prev, ...list] } };
    return { ok: write(st) };
  };

  /** S6：删除分枝（枝 + 该枝全部节点一并删除；主枝不能删 → ok:false；名字释放）。 */  const deleteBranch = async (branchId: string): Promise<{ ok: boolean }> => {
    const st = read();
    if (!st) return { ok: false };
    const idx = st.branches.findIndex((x) => x.id === branchId);
    if (idx < 0) return { ok: false };
    if (st.branches[idx]!.isMain) return { ok: false };
    st.branches.splice(idx, 1);
    st.nodes = st.nodes.filter((n) => n.branchId !== branchId);
    return { ok: write(st) };
  };

  return { listBranches, listNodes, saveBranch, appendNode, updateNodeProgress, deleteNode, deleteNodeCascade, updateNodePlan, appendNodeRefs, appendNodeMapDiffs, deleteBranch };
}

/**
 * 选数据层实现：Electron 桌面端 → SQLite（经 `window.novel.worldtree.*`，见 electron-world-tree-store.ts）；
 * 浏览器 / 静态网页 / 未注入世界树桥的测试桩 → localStorage（与 v0.1 行为一致）。
 */
export function createWorldTreeRepo(opts: WorldTreeRepoOptions = {}): WorldTreeRepo {
  if (isElectronRuntime()) {
    try {
      const api = getNovelBridge();
      if (api && api.worldtree) return createElectronWorldTreeRepo();
    } catch {
      /* 桌面桥异常：回落本地实现 */
    }
  }
  return createLocalWorldTreeRepo(opts);
}

/**
 * 本地（localStorage）分岔落树：把新枝与复制出的节点追加进树键（`WORLD_TREE_STORAGE_KEY`）。
 * 由 `LocalStorageStore.forkBranch` 调用（浏览器态没有主进程事务，章节与树键分两步写，尽力一致）。
 * 键名只在本文件出现；非法形状直接忽略；写失败返回 false。
 */
export function applyForkToStorage(storage: StorageLike, branch: TreeBranch, nodes: readonly TreeNode[]): boolean {
  if (!isBranchLike(branch)) return false;
  try {
    const st = parseState(storage.getItem(WORLD_TREE_STORAGE_KEY));
    const idx = st.branches.findIndex((x) => x.id === branch.id);
    if (idx >= 0) st.branches[idx] = branch;
    else st.branches.push(branch);
    for (const n of nodes) {
      if (!isNodeLike(n)) continue;
      const i = st.nodes.findIndex((x) => x.id === n.id);
      if (i >= 0) st.nodes[i] = n;
      else st.nodes.push(n);
    }
    storage.setItem(WORLD_TREE_STORAGE_KEY, JSON.stringify(st));
    return true;
  } catch {
    return false;
  }
}
