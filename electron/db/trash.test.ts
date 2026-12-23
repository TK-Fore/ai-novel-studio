/**
 * electron/db/trash.test.ts —— 对齐旧 `db.rs` 的 4 条回收站/多书回收站测试。
 * 顶层 `it('…')`，名字与 rustMapping.vitestId 逐字一致。
 */

import { expect, it } from 'vitest';
import { Database } from './index.js';
import { DEFAULT_WORK_ID } from './schema.js';
import type { SnapshotPara, TrashDoc, WorkspaceSnapshot } from './types.js';

function sampleSnapshot(): WorkspaceSnapshot {
  return {
    docs: [
      {
        id: 'd1',
        title: '第 1 章 雨夜',
        paras: [
          { id: 'p1', text: '雨下了整夜。', ai: false },
          { id: 'p2', text: '他推开门。', ai: true },
        ],
      },
      {
        id: 'd2',
        title: '第 2 章 钥匙',
        paras: [{ id: 'p3', text: '钥匙在桌上。', ai: false }],
      },
    ],
    activeId: 'd2',
    exportOpts: { indent: true, blank: false, skipEmpty: true },
    trash: [],
  };
}

function trashEntry(
  id: string,
  title: string,
  origIndex: number,
  deletedAt: number,
  paras: SnapshotPara[],
): TrashDoc {
  return { id, title, origIndex, deletedAt, paras };
}

it('回收站往返保留顺序/元数据/origin', () => {
  const db = Database.openInMemory();
  const snap = sampleSnapshot();
  snap.trash = [
    trashEntry('d8', '被删的第八章', 2, 1_700_000_000_000, [
      { id: 'p20', text: '回收第一段', ai: false },
      { id: 'p21', text: '回收第二段', ai: true },
    ]),
    trashEntry('d7', '被删的第七章（无段落）', 0, 1_600_000_000_000, []),
  ];
  db.workspaceSave(snap);
  const loaded = db.workspaceLoad()!;
  expect(loaded).toEqual(snap);
  // 数组顺序按 position 保留（最近删除在前）
  expect(loaded.trash.map((t) => t.id)).toEqual(['d8', 'd7']);
  expect(loaded.trash[0]!.deletedAt).toBe(1_700_000_000_000);
  expect(loaded.trash[0]!.origIndex).toBe(2);
  expect(loaded.trash[0]!.paras.map((p) => p.id)).toEqual(['p20', 'p21']);
  expect(loaded.trash[0]!.paras[1]!.ai).toBe(true);
  expect(loaded.trash[0]!.paras[0]!.ai).toBe(false);
  db.close();
});

it('保存空回收站会清掉旧回收站', () => {
  const db = Database.openInMemory();
  const withTrash = sampleSnapshot();
  withTrash.trash = [
    trashEntry('d8', '被删', 0, 1, [{ id: 'p20', text: 'x', ai: false }]),
  ];
  db.workspaceSave(withTrash);
  expect(db.workspaceLoad()!.trash).toHaveLength(1);

  db.workspaceSave(sampleSnapshot()); // trash 为空 → 旧回收站应被清空
  const loaded = db.workspaceLoad()!;
  expect(loaded.trash).toEqual([]);
  expect(db.countRows('trash_chapters')).toBe(0);
  expect(db.countRows('trash_paragraphs')).toBe(0);
  db.close();
});

it('删书进回收站与恢复往返', () => {
  const db = Database.openInMemory();
  db.workspaceSave(sampleSnapshot());
  db.workCreate('待删书', 'w-del');
  const full = db.workspaceLoadFor('w-del')!;
  // 删除第二本（非当前），应进回收站且不影响当前作品
  db.workDelete('w-del');
  expect(db.currentWorkId()).toBe(DEFAULT_WORK_ID);
  expect(db.workspaceLoadFor('w-del')).toBeNull();
  const trash = db.workTrashList();
  expect(trash).toHaveLength(1);
  expect(trash[0]!.name).toBe('待删书');
  expect(trash[0]!.chapterCount).toBe(1);
  // 恢复
  const rid = db.workRestore('w-del', 'w-del-new');
  expect(rid).toBe('w-del'); // 原 id 未冲突，沿用
  expect(db.workspaceLoadFor('w-del')).toEqual(full);
  expect(db.workTrashList()).toEqual([]);
  db.close();
});

it('彻底删除与清空回收站', () => {
  const db = Database.openInMemory();
  db.workspaceSave(sampleSnapshot());
  db.workCreate('A', 'w-a');
  db.workCreate('B', 'w-b');
  db.workDelete('w-a');
  db.workDelete('w-b');
  expect(db.workTrashList()).toHaveLength(2);
  db.workTrashPurge('w-a');
  expect(db.workTrashList()).toHaveLength(1);
  db.workTrashEmpty();
  expect(db.workTrashList()).toEqual([]);
  db.close();
});