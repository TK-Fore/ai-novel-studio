import { describe, it, expect } from 'vitest';
import { createIdSeq, healDocumentIds } from '../shell/id-seq.js';

type Doc = { id: string; paras: Array<{ id: string }> };
const paraIds = (docs: Doc[]): string[] => docs.flatMap((d) => d.paras.map((p) => p.id));

describe('createIdSeq', () => {
  it('空序号从 1 开始自增并按前缀拼接', () => {
    const seq = createIdSeq();
    expect(seq.next('d')).toBe('d1');
    expect(seq.next('p')).toBe('p2');
    expect(seq.next()).toBe('id3');
  });

  it('absorb 取尾部数字且只升不降，忽略无效输入', () => {
    const seq = createIdSeq();
    for (const bad of [null, undefined, 12, {}, [], '', 'abc', 'd1a', 'p-', 'd']) seq.absorb(bad);
    expect(seq.next('p')).toBe('p1'); // 全部被忽略，序号仍从 1 开始

    seq.absorb('d7');
    expect(seq.next('d')).toBe('d8');

    seq.absorb('d2'); // 小于当前值，不得回退
    expect(seq.next('d')).toBe('d9');
  });

  it('absorbAll 吸收一组 id（忽略非法项）', () => {
    const seq = createIdSeq();
    seq.absorbAll(['d1', 'p4', null, 'x9', '']);
    expect(seq.next('d')).toBe('d10');
  });
});

describe('healDocumentIds', () => {
  it('回归：加载已保存的 d1/d2/p1..p3 后，新建 id 不与其相撞', () => {
    const docs: Doc[] = [
      { id: 'd1', paras: [{ id: 'p1' }, { id: 'p2' }] },
      { id: 'd2', paras: [{ id: 'p3' }] },
    ];
    const seq = createIdSeq();

    expect(healDocumentIds(docs, seq)).toBe(0); // 无重复无需改 id

    const newDocId = seq.next('d');
    expect(newDocId).not.toBe('d1');
    expect(newDocId).not.toBe('d2');
    expect(newDocId).toBe('d4'); // 已吸收 p3，序号顶到 3，再自增得 4

    const newParaId = seq.next('p');
    expect(['p1', 'p2', 'p3']).not.toContain(newParaId);
    expect(newParaId).toBe('p5');
  });

  it('回归：首次启动的硬编码默认文档（d1/d2 + p1..p5）同样不撞号', () => {
    const docs: Doc[] = [
      { id: 'd1', paras: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }] },
      { id: 'd2', paras: [{ id: 'p4' }, { id: 'p5' }] },
    ];
    const seq = createIdSeq();

    expect(healDocumentIds(docs, seq)).toBe(0);
    expect(seq.next('d')).toBe('d6'); // 已吸收 p5，序号顶到 5，再自增得 6
    expect(seq.next('p')).toBe('p7');
  });

  it('对已 heal 的文档再调用一次是幂等的：返回 0 且 id 不变', () => {
    const docs: Doc[] = [
      { id: 'd1', paras: [{ id: 'p1' }, { id: 'p2' }] },
      { id: 'd1', paras: [{ id: 'p1' }] },
    ];
    const seq = createIdSeq();

    expect(healDocumentIds(docs, seq)).toBe(2); // 重复的 d1 与 p1 各重分配一次
    const snapshot = JSON.stringify(docs);

    expect(healDocumentIds(docs, seq)).toBe(0);
    expect(JSON.stringify(docs)).toBe(snapshot);
  });

  it('重复的章节 id 去重：保留第一个，后出现者换新 id，顺序不变', () => {
    const docs: Doc[] = [
      { id: 'd1', paras: [{ id: 'p1' }] },
      { id: 'd2', paras: [{ id: 'p2' }] },
      { id: 'd1', paras: [{ id: 'p3' }] },
    ];
    const seq = createIdSeq();

    expect(healDocumentIds(docs, seq)).toBe(1);
    expect(docs.map((d) => d.id)).toEqual(['d1', 'd2', 'd4']); // 已吸收 p3，下一号是 d4
    expect(new Set(docs.map((d) => d.id)).size).toBe(3);
  });

  it('重复 / 空的段落 id 会被重新分配（全局去重），计数正确', () => {
    const docs: Doc[] = [
      { id: 'd1', paras: [{ id: 'p1' }, { id: 'p1' }, { id: '' }] },
      { id: 'd2', paras: [{ id: 'p2' }, { id: 'p1' }] },
    ];
    const seq = createIdSeq();

    expect(healDocumentIds(docs, seq)).toBe(3); // 3 个段落 id 被重分配
    expect(paraIds(docs)).toEqual(['p1', 'p3', 'p4', 'p2', 'p5']);
    expect(new Set(paraIds(docs)).size).toBe(5);
  });

  it('空的章节 id 会被重新分配', () => {
    const docs: Doc[] = [
      { id: '', paras: [{ id: 'p1' }] },
      { id: 'd1', paras: [] },
    ];
    const seq = createIdSeq();

    expect(healDocumentIds(docs, seq)).toBe(1);
    expect(docs.map((d) => d.id)).toEqual(['d2', 'd1']);
  });

  it('段落 id 与章节 id 相撞时也会换新 id（全局唯一）', () => {
    const docs: Doc[] = [{ id: 'd1', paras: [{ id: 'p1' }, { id: 'd1' }] }];
    const seq = createIdSeq();

    expect(healDocumentIds(docs, seq)).toBe(1);
    expect(paraIds(docs)).toEqual(['p1', 'p2']);
  });
});
