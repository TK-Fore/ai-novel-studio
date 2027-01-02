/**
 * IPC 通道：世界树（WorldTreeRepo 的桌面端落库入口，v1.0 分枝章节模型）。
 *
 * 对应渲染层 `data/electron-world-tree-store.ts` 与 `data/electron-store.ts` 的 `window.novel.worldtree.*`：
 *   listBranches(workId) / listNodes(branchId) / saveBranch(branch) / appendNode(node) /
 *   updateNodeProgress(nodeId, progress) / deleteNode(nodeId) / updateNodePlan(nodeId, patch) /
 *   appendNodeRefs(nodeId, paraIds) / deleteBranch(branchId) / fork(plan)
 *
 * 口径：
 * - 与本地 localStorage 实现（data/world-tree-store.ts）同语义：读失败 → []，写失败不抛 → `{ok:false}`；
 * - `fork(plan)` 是跨表写（新枝 + 节点 + 章节 + 段落 + 切当前枝），由 `Database.forkBranch` 单事务完成；
 * - 参数校验在 IPC 边界：缺字符串参数直接 throw（不静默传 undefined 进 SQL）。
 */

import { ipcMain } from 'electron';
import type { Database } from '../db/index.js';

/** 从 invoke 参数里取字符串字段（缺失 → 抛错）。 */
function reqString(args: unknown, key: string): string {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>)[key] : undefined;
  if (typeof value !== 'string') throw new Error(`参数 ${key} 必须是字符串`);
  return value;
}

/** 取 invoke 参数里的对象字段（缺失 → 抛错）。 */
function reqObject(args: unknown, key: string): Record<string, unknown> {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>)[key] : undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`参数 ${key} 必须是对象`);
  return value as Record<string, unknown>;
}

export function registerWorldtreeIpc(getDb: () => Database): void {
  ipcMain.handle('novel:worldtree:listBranches', (_event, args: unknown) =>
    getDb().treeListBranches(reqString(args, 'workId')),
  );

  ipcMain.handle('novel:worldtree:listNodes', (_event, args: unknown) =>
    getDb().treeListNodes(reqString(args, 'branchId')),
  );

  ipcMain.handle('novel:worldtree:saveBranch', (_event, args: unknown) =>
    getDb().treeSaveBranch(reqObject(args, 'branch') as never),
  );

  ipcMain.handle('novel:worldtree:appendNode', (_event, args: unknown) =>
    getDb().treeAppendNode(reqObject(args, 'node') as never),
  );

  ipcMain.handle('novel:worldtree:updateNodeProgress', (_event, args: unknown) =>
    getDb().treeUpdateNodeProgress(reqString(args, 'nodeId'), reqString(args, 'progress') as never),
  );

  ipcMain.handle('novel:worldtree:deleteNode', (_event, args: unknown) =>
    getDb().treeDeleteNode(reqString(args, 'nodeId')),
  );

  ipcMain.handle('novel:worldtree:deleteNodeCascade', (_event, args: unknown) =>
    getDb().treeDeleteNodeCascade(reqString(args, 'nodeId')),
  );

  ipcMain.handle('novel:worldtree:updateNodePlan', (_event, args: unknown) =>
    getDb().treeUpdateNodePlan(reqString(args, 'nodeId'), reqObject(args, 'patch') as never),
  );

  ipcMain.handle('novel:worldtree:appendNodeRefs', (_event, args: unknown) => {
    const paraIds = args && typeof args === 'object' ? (args as Record<string, unknown>).paraIds : undefined;
    if (!Array.isArray(paraIds)) throw new Error('参数 paraIds 必须是数组');
    return getDb().treeAppendNodeRefs(
      reqString(args, 'nodeId'),
      paraIds.filter((x): x is string => typeof x === 'string'),
    );
  });

  ipcMain.handle('novel:worldtree:appendNodeMapDiffs', (_event, args: unknown) => {
    const diffs = args && typeof args === 'object' ? (args as Record<string, unknown>).diffs : undefined;
    if (!Array.isArray(diffs)) throw new Error('参数 diffs 必须是数组');
    return getDb().treeAppendNodeMapDiffs(reqString(args, 'nodeId'), diffs as never);
  });

  ipcMain.handle('novel:worldtree:deleteBranch', (_event, args: unknown) =>
    getDb().treeDeleteBranch(reqString(args, 'branchId')),
  );

  ipcMain.handle('novel:worldtree:fork', (_event, args: unknown) => {
    const plan = args && typeof args === 'object' ? (args as Record<string, unknown>).plan : undefined;
    return getDb().forkBranch(plan);
  });
}
