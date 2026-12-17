import { describe, it, expect } from 'vitest';
import { createIdSeq } from '../shell/id-seq.js';
import {
  sanitizeTrashEntries,
  moveDocToTrash,
  restoreTrashEntry,
  purgeTrashEntry,
  clearTrash,
  type TrashEntry,
  type TrashableDoc,
} from '../shell/trash.js';

const docsFixture = (): TrashableDoc[] => [
  { id: 'd1', title: '第 1 章', paras: [{ id: 'p1', text: '甲', ai: false }] },
  {
    id: 'd2',
    title: '第 2 章',
    paras: [
      { id: 'p2', text: '乙', ai: true },
      { id: 'p3', text: '丙', ai: false },
    ],
  },
  { id: 'd3', title: '第 3 章', paras: [] },
];

describe('sanitizeTrashEntries', () => {
  it('非数组 / 缺省输入返回空数组', () => {
    for (const raw of [undefined, null, 'x', 42, {}, { length: 1 }]) {
      expect(sanitizeTrashEntries(raw)).toEqual([]);
    }
  });

  it('逐条容错：非法条目丢弃，缺省值补齐，段落 ai 强制布尔', () => {
    const raw = [
      {
        id: 'd9',
        title: '第九章',
        paras: [{ id: 'p9', text: '甲', ai: 1 }, { text: '乙' }, { id: 'p10', text: 3 }, null],
        deletedAt: 1234,
        origIndex: 2,
      },
      { id: 'd8', title: '缺省值', paras: [], deletedAt: 'yesterday', origIndex: -3 },
      { id: 42, title: '坏 id', paras: [] }, // 非字符串 id → 丢
      { id: 'd7', title: '坏 paras' }, // 缺 paras 数组 → 丢
      { id: 'd6', title: '负时间', paras: [], deletedAt: NaN, origIndex: 1.9 },
      null,
      'str',
      7,
    ];
    const got = sanitizeTrashEntries(raw);
    expect(got).toHaveLength(3);
    expect(got[0]).toEqual({
      id: 'd9',
      title: '第九章',
      paras: [
        { id: 'p9', text: '甲', ai: true },
        { id: '', text: '乙', ai: false },
      ],
      deletedAt: 1234,
      origIndex: 2,
    });
    expect(got[1]).toEqual({ id: 'd8', title: '缺省值', paras: [], deletedAt: 0, origIndex: 0 });
    expect(got[2]).toEqual({ id: 'd6', title: '负时间', paras: [], deletedAt: 0, origIndex: 1 });
  });
});

describe('moveDocToTrash', () => {
  it('移出章节生成 entry（origIndex 为原下标），unshift 进新数组，不改原数组', () => {
    const docs = docsFixture();
    const trash: TrashEntry[] = [{ id: 'd7', title: '旧垃圾', paras: [], deletedAt: 1, origIndex: 0 }];
    const res = moveDocToTrash(docs, trash, 'd2', 5000);

    expect(res.entry).toEqual({
      id: 'd2',
      title: '第 2 章',
      paras: [
        { id: 'p2', text: '乙', ai: true },
        { id: 'p3', text: '丙', ai: false },
      ],
      deletedAt: 5000,
      origIndex: 1,
    });
    expect(res.docs.map((d) => d.id)).toEqual(['d1', 'd3']);
    expect(res.trash.map((t) => t.id)).toEqual(['d2', 'd7']); // 最近删除在最前

    // 入参数组与其中的章节对象都未被修改
    expect(docs.map((d) => d.id)).toEqual(['d1', 'd2', 'd3']);
    expect(trash.map((t) => t.id)).toEqual(['d7']);

    // entry 的段落是拷贝，不是原段落引用
    res.entry!.paras[0]!.text = '被改';
    expect(docs[1]!.paras[0]!.text).toBe('乙');
  });

  it('找不到 id 返回 entry:null 且原样返回入参', () => {
    const docs = docsFixture();
    const trash: TrashEntry[] = [];
    const res = moveDocToTrash(docs, trash, 'nope', 1);
    expect(res.entry).toBeNull();
    expect(res.docs).toBe(docs);
    expect(res.trash).toBe(trash);
  });
});

describe('restoreTrashEntry', () => {
  it('按 origIndex 插回原位置；origIndex 越界夹到末尾；找不到 entry 返回 null', () => {
    const seq = createIdSeq();
    const docs: TrashableDoc[] = [
      { id: 'd1', title: '第 1 章', paras: [{ id: 'p1', text: '甲', ai: false }] },
      { id: 'd3', title: '第 3 章', paras: [] },
    ];
    const trash: TrashEntry[] = [
      {
        id: 'd2',
        title: '第 2 章',
        paras: [{ id: 'p2', text: '乙', ai: true }],
        deletedAt: 100,
        origIndex: 1,
      },
      { id: 'd8', title: '越界', paras: [], deletedAt: 90, origIndex: 99 },
    ];

    const mid = restoreTrashEntry(docs, trash, 'd2', seq);
    expect(mid.entry).toEqual({ id: 'd2', title: '第 2 章', paras: [{ id: 'p2', text: '乙', ai: true }] });
    expect(mid.index).toBe(1);
    expect(mid.docs.map((d) => d.id)).toEqual(['d1', 'd2', 'd3']);
    expect(mid.trash.map((t) => t.id)).toEqual(['d8']);
    expect(mid.docs).not.toBe(docs); // 不改原数组

    const tail = restoreTrashEntry(docs, trash, 'd8', seq);
    expect(tail.index).toBe(2); // min(99, 2)
    expect(tail.docs.map((d) => d.id)).toEqual(['d1', 'd3', 'd8']);

    const missing = restoreTrashEntry(docs, trash, 'nope', seq);
    expect(missing.entry).toBeNull();
    expect(missing.index).toBe(-1);
    expect(missing.docs).toBe(docs);
    expect(missing.trash).toBe(trash);
  });

  it('id 冲突时重新分配（含段落），且 seq 之后生成的不再撞', () => {
    const seq = createIdSeq();
    const docs: TrashableDoc[] = [
      { id: 'd1', title: '第 1 章', paras: [{ id: 'p1', text: 'a', ai: false }] },
      { id: 'd2', title: '第 2 章', paras: [{ id: 'p2', text: 'b', ai: false }] },
    ];
    const trash: TrashEntry[] = [
      {
        id: 'd1',
        title: '回收站里的旧第 1 章',
        paras: [
          { id: 'p2', text: '冲突段', ai: false },
          { id: 'p9', text: '不冲突段', ai: true },
        ],
        deletedAt: 100,
        origIndex: 0,
      },
    ];

    const res = restoreTrashEntry(docs, trash, 'd1', seq);
    const rid = res.entry!.id;
    expect(['d1', 'd2']).not.toContain(rid);
    expect(rid).toBe('d3'); // 已吸收现状 d1/d2/p1/p2 → 下一个是 d3
    expect(res.entry!.paras.map((p) => p.id)).toEqual(['p4', 'p9']); // p2 冲突 → p4；p9 保留

    // seq 之后生成的 id 不撞现存章节 / 段落
    const nextD = seq.next('d');
    const nextP = seq.next('p');
    expect([rid, ...res.docs.map((d) => d.id)]).not.toContain(nextD);
    expect(res.docs.flatMap((d) => d.paras.map((p) => p.id))).not.toContain(nextP);
    expect(nextD).toBe('d10'); // 保留的 p9 也被吸收，序号顶到 9
    expect(nextP).toBe('p11');
  });

  it('不冲突时保留原 id（含段落）', () => {
    const seq = createIdSeq();
    const docs: TrashableDoc[] = [{ id: 'd1', title: '第 1 章', paras: [{ id: 'p1', text: '甲', ai: false }] }];
    const trash: TrashEntry[] = [
      { id: 'd2', title: '第 2 章', paras: [{ id: 'p2', text: '乙', ai: false }], deletedAt: 1, origIndex: 1 },
    ];
    const res = restoreTrashEntry(docs, trash, 'd2', seq);
    expect(res.entry!.id).toBe('d2');
    expect(res.entry!.paras.map((p) => p.id)).toEqual(['p2']);
  });

  it('删除 → 恢复往返：内容一致、位置还原、回收站清空', () => {
    const seq = createIdSeq();
    const docs = docsFixture();
    const moved = moveDocToTrash(docs, [], 'd2', 1500);

    const back = restoreTrashEntry(moved.docs, moved.trash, moved.entry!.id, seq);
    expect(back.entry).not.toBeNull();
    expect(back.entry).not.toHaveProperty('deletedAt');
    expect(back.index).toBe(1);
    expect(back.docs.map((d) => d.id)).toEqual(['d1', 'd2', 'd3']);
    expect(back.docs[1]).toEqual(docs[1]);
    expect(back.trash).toEqual([]);
  });
});

describe('purgeTrashEntry / clearTrash', () => {
  it('只移除目标条目，且不改原数组', () => {
    const trash: TrashEntry[] = [
      { id: 'd2', title: 'a', paras: [], deletedAt: 1, origIndex: 0 },
      { id: 'd3', title: 'b', paras: [], deletedAt: 2, origIndex: 1 },
    ];
    expect(purgeTrashEntry(trash, 'd2').map((t) => t.id)).toEqual(['d3']);
    expect(trash).toHaveLength(2);
    expect(clearTrash()).toEqual([]);
  });
});
