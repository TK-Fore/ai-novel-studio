/**
 * 世界树仓的桌面端实现（WorldTreeRepo → Electron SQLite `tree_branches` / `tree_nodes`，经 `window.novel.worldtree.*`）。
 *
 * 分层位置：`ui → usecase → ports ← adapters`，本文件与 `world-tree-store.ts`（浏览器 localStorage）
 * 实现同一 `WorldTreeRepo` 端口；由 `createWorldTreeRepo()` 按运行时选择。
 *
 * 口径（对齐 `packages/usecase/src/ports.ts` 的 `WorldTreeRepo` 与本地实现）：
 *  - 读/写失败不抛：读 → []，写 → `{ok:false}`（桌面运行时不就绪 / 通道异常都走这条）；
 *  - `appendNode` 幂等 / conflict / stale 由主进程 `Database.treeAppendNode` 判定；
 *  - `fork` 单事务落在主进程 `Database.forkBranch`（不经本文件）。
 */
import type { TreeNode, TreeBranch, NodeProgress } from '@novel/contracts';
import type { NodePlanPatch, WorldTreeRepo } from '@novel/usecase';
import { getNovelBridge } from './runtime-env.js';

/** 桌面桥上的世界树对象（运行时可能缺失：老测试桩 / 未注入）。 */
type WorldtreeBridge = NonNullable<NonNullable<ReturnType<typeof getNovelBridge>>['worldtree']>;

function bridge(): WorldtreeBridge | null {
  const api = getNovelBridge();
  if (!api || !api.worldtree) return null;
  return api.worldtree;
}

async function readSafe<T>(fn: (wt: WorldtreeBridge) => Promise<unknown>, fallback: T): Promise<T> {
  const wt = bridge();
  if (!wt) return fallback;
  try {
    return (await fn(wt)) as T;
  } catch {
    return fallback;
  }
}

export function createElectronWorldTreeRepo(): WorldTreeRepo {
  return {
    listBranches: (workId) => readSafe<TreeBranch[]>((wt) => wt.listBranches(workId), []),
    listNodes: (branchId) => readSafe<TreeNode[]>((wt) => wt.listNodes(branchId), []),
    saveBranch: (b) => readSafe((wt) => wt.saveBranch(b), { ok: false }),
    appendNode: (n) =>
      readSafe((wt) => wt.appendNode(n), { ok: false as const, code: 'stale' as const }),
    updateNodeProgress: (nodeId, p: NodeProgress) =>
      readSafe((wt) => wt.updateNodeProgress(nodeId, p), { ok: false }),
    deleteNode: (nodeId) => readSafe((wt) => wt.deleteNode(nodeId), { ok: false }),
    deleteNodeCascade: (nodeId) => readSafe((wt) => wt.deleteNodeCascade ? wt.deleteNodeCascade(nodeId) : Promise.resolve({ ok: false }), { ok: false }),
    updateNodePlan: (nodeId, patch: NodePlanPatch) =>
      readSafe((wt) => wt.updateNodePlan(nodeId, patch), { ok: false }),
    appendNodeRefs: (nodeId, paraIds) =>
      readSafe((wt) => wt.appendNodeRefs(nodeId, paraIds), { ok: false }),
    appendNodeMapDiffs: (nodeId, diffs) =>
      readSafe((wt) => (wt.appendNodeMapDiffs ? wt.appendNodeMapDiffs(nodeId, diffs) : Promise.resolve({ ok: false })), { ok: false }),
    deleteBranch: (branchId) => readSafe((wt) => wt.deleteBranch(branchId), { ok: false }),
  };
}
