/**
 * W2-3 · 中栏 CodeMirror 6 编辑器映射层单测（flowLines.ts）
 *
 * 覆盖：
 *   A docToFlow：过滤草稿段 / 一行一段 / 段落含 \n 拆分 / 空文档兜底 / 结果确定
 *   B flowToParagraphs：往返一致 / 草稿段保留 / 带 text 又带 draft 的旧段落保留 draft / anchors 深拷贝
 *   C flowText / flowMeta / sameFlow / isDraftParagraph
 *   D nextMeta：行内改、Enter（行尾/行首/行中）、删换行合并、多行粘贴、跨行替换、不变量 meta.length === 行数
 */
import { describe, it, expect, afterEach } from 'vitest';
import { EditorState } from '@codemirror/state';
import {
  createDocument,
  setDocUid,
  resetDocUid,
  type NovelDocument,
  type Origin,
} from '../document/DocModel.js';
import {
  docToFlow,
  flowMeta,
  flowText,
  flowToParagraphs,
  isDraftParagraph,
  nextMeta,
  sameFlow,
  type FlowLine,
  type LineMeta,
} from '../document/flowLines.js';

let idSeq = 0;
afterEach(() => {
  resetDocUid();
  idSeq = 0;
});

/** 让新建段落 id 可预测：para-new1、para-new2… */
function stubNewIds(): (kind: string) => string {
  return (kind) => `${kind}-new${++idSeq}`;
}

/** 把段落源简化成 FlowLine 的辅助构造。 */
function line(id: string, source: Origin, text: string): FlowLine {
  return { id, source, text };
}

/** 构造「带透明 id 计数器」的文档：返回文档与所有原始 id。 */
function makeDoc(paragraphs: Array<{ text: string; source: Origin; draft?: boolean }>): NovelDocument {
  setDocUid((kind) => `${kind}-t${nextSeq()}`);
  const base = createDocument({ title: '测试章', id: 'doc-test', kind: 'chapter' });
  return {
    ...base,
    paragraphs: paragraphs.map((p, i) => ({
      id: `p${i + 1}`,
      text: p.text,
      source: p.source,
      ...(p.draft
        ? {
            draft: {
              id: `d${i + 1}`,
              text: `草稿内容${i + 1}`,
              origin: 'ai' as const,
              createdAt: '2026-01-01T00:00:00.000Z',
              status: 'pending' as const,
            },
          }
        : {}),
    })),
  };
}

let seq = 0;
function nextSeq(): number {
  return ++seq;
}

describe('A docToFlow', () => {
  it('A1 普通段落逐段成行，保留 id/source/text', () => {
    const doc = makeDoc([
      { text: '第一段', source: 'ai' },
      { text: '第二段', source: 'user' },
    ]);
    expect(docToFlow(doc)).toEqual([
      line('p1', 'ai', '第一段'),
      line('p2', 'user', '第二段'),
    ]);
  });

  it('A2 草稿段（text 为空且有 draft）不进入编辑行', () => {
    const doc = makeDoc([
      { text: '正文一', source: 'user' },
      { text: '', source: 'user', draft: true },
    ]);
    const flow = docToFlow(doc);
    expect(flow).toEqual([line('p1', 'user', '正文一')]);
    expect(flow.some((l) => l.id === 'p2')).toBe(false);
  });

  it('A3 段落 text 含 \\n 时按行拆分：首行沿用原 id，续行用确定性派生 id 且 source 不变', () => {
    const doc = makeDoc([{ text: '上\n下\n尾', source: 'template' }]);
    expect(docToFlow(doc)).toEqual([
      line('p1', 'template', '上'),
      line('p1~1', 'template', '下'),
      line('p1~2', 'template', '尾'),
    ]);
  });

  it('A4 全是草稿段 / 空文档时兜底一条空行，且 id 由 doc.id 派生、多次调用结果一致', () => {
    const doc = makeDoc([{ text: '', source: 'user', draft: true }]);
    const a = docToFlow(doc);
    const b = docToFlow(doc);
    expect(a).toEqual([line('doc-test~0', 'user', '')]);
    expect(a).toEqual(b);
  });

  it('A5 多次调用不共享可变数据（不可变）', () => {
    const doc = makeDoc([{ text: '稿', source: 'ai' }]);
    const a = docToFlow(doc);
    a[0]!.text = '被改了';
    expect(docToFlow(doc)[0]!.text).toBe('稿');
  });
});

describe('B flowToParagraphs', () => {
  it('B1 往返：doc → flow → paragraphs 文本/来源/id 不变，草稿段仍在末尾', () => {
    const doc = makeDoc([
      { text: '甲', source: 'ai' },
      { text: '', source: 'user', draft: true },
      { text: '乙', source: 'kernel' },
    ]);
    const out = flowToParagraphs(docToFlow(doc), doc);
    expect(out.map((p) => [p.id, p.text, p.source])).toEqual([
      ['p1', '甲', 'ai'],
      ['p3', '乙', 'kernel'],
      ['p2', '', 'user'],
    ]);
    expect(out[2]!.draft?.text).toBe('草稿内容2');
    expect(out[2]!.draft?.status).toBe('pending');
  });

  it('B2 草稿段绝不丢失：doc 只有草稿段时，往返也保留它（流里另有兜底空行）', () => {
    const doc = makeDoc([{ text: '', source: 'user', draft: true }]);
    const out = flowToParagraphs(docToFlow(doc), doc);
    expect(out).toHaveLength(2);
    expect(out.some((p) => p.id === 'p1' && p.draft?.text === '草稿内容1')).toBe(true);
    expect(out[0]).toMatchObject({ id: 'doc-test~0', text: '', source: 'user' });
  });

  it('B3 带 text 又有 draft 的旧段落按 id 保留 draft；anchors 深拷贝不共享引用', () => {
    const doc = makeDoc([{ text: '旧文', source: 'ai' }]);
    doc.paragraphs[0]!.draft = {
      id: 'd-old',
      text: '改写稿',
      origin: 'template',
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'pending',
    };
    doc.paragraphs[0]!.anchors = [{ entityId: 'e1', attribute: 'state', storyTime: 3 }];
    const out = flowToParagraphs(docToFlow(doc), doc);
    const p = out[0]!;
    expect(p.draft?.text).toBe('改写稿');
    expect(p.anchors).toEqual([{ entityId: 'e1', attribute: 'state', storyTime: 3 }]);
    expect(p.anchors).not.toBe(doc.paragraphs[0]!.anchors);
    expect(p.anchors![0]).not.toBe(doc.paragraphs[0]!.anchors![0]);
  });

  it('B4 用户新增的行（新 id）不带旧 draft，source 按新行传入值', () => {
    const doc = makeDoc([{ text: '旧', source: 'ai' }]);
    const lines = [line('p1', 'ai', '旧'), line('para-new', 'user', '新写的')];
    const out = flowToParagraphs(lines, doc);
    expect(out).toEqual([
      { id: 'p1', text: '旧', source: 'ai' },
      { id: 'para-new', text: '新写的', source: 'user' },
    ]);
  });
});

describe('C flowText / flowMeta / sameFlow / isDraftParagraph', () => {
  it('C1 flowText 用单个换行连接，flowMeta 只取 id/source', () => {
    const lines = [line('a', 'ai', '一行'), line('b', 'user', '二行')];
    expect(flowText(lines)).toBe('一行\n二行');
    expect(flowMeta(lines)).toEqual([
      { id: 'a', source: 'ai' },
      { id: 'b', source: 'user' },
    ]);
  });

  it('C2 sameFlow 对 id / source / text / 长度任一不同都返回 false', () => {
    const base = [line('a', 'ai', 'x')];
    expect(sameFlow(base, [line('a', 'ai', 'x')])).toBe(true);
    expect(sameFlow(base, [line('b', 'ai', 'x')])).toBe(false);
    expect(sameFlow(base, [line('a', 'user', 'x')])).toBe(false);
    expect(sameFlow(base, [line('a', 'ai', 'y')])).toBe(false);
    expect(sameFlow(base, [])).toBe(false);
  });

  it('C3 isDraftParagraph：只有「有 draft 且 text 为空」才算草稿段', () => {
    const doc = makeDoc([{ text: '', source: 'user', draft: true }, { text: '有字', source: 'user' }]);
    expect(isDraftParagraph(doc.paragraphs[0]!)).toBe(true);
    expect(isDraftParagraph(doc.paragraphs[1]!)).toBe(false);
  });
});

describe('D nextMeta', () => {
  /** 用当前行文本建 CM 状态并套 changes，返回新旧状态与旧 meta。 */
  function apply(
    lines: FlowLine[],
    changes: { from: number; to?: number; insert?: string },
  ): { meta: LineMeta[]; tr: ReturnType<EditorState['update']> } {
    const metaBefore = flowMeta(lines);
    const state = EditorState.create({ doc: flowText(lines) });
    const tr = state.update({ changes: { from: changes.from, to: changes.to ?? changes.from, insert: changes.insert ?? '' } });
    const meta = nextMeta(metaBefore, tr);
    return { meta, tr };
  }

  const three = (): FlowLine[] => [
    line('l1', 'ai', 'aa'),
    line('l2', 'template', 'bb'),
    line('l3', 'user', 'cc'),
  ];

  it('D1 行内插入字符：meta 完全不变，不变量成立', () => {
    const { meta, tr } = apply(three(), { from: 1, insert: 'X' });
    expect(meta).toEqual(flowMeta(three()));
    expect(meta).toHaveLength(tr.newDoc.lines);
  });

  it('D2 行尾 Enter：原行保留 id/source，新行是新 id + source user', () => {
    setDocUid(stubNewIds());
    const { meta, tr } = apply(three(), { from: 2, insert: '\n' });
    expect(tr.newDoc.lines).toBe(4);
    expect(meta).toHaveLength(4);
    expect(meta[0]).toEqual({ id: 'l1', source: 'ai' });
    expect(meta[1]).toEqual({ id: 'para-new1', source: 'user' });
    expect(meta[2]).toEqual({ id: 'l2', source: 'template' });
    expect(meta[3]).toEqual({ id: 'l3', source: 'user' });
  });

  it('D3 行首 Enter：原文所在行保住旧 id/source，空的新行是 source user（不能把 AI 段洗成用户段）', () => {
    setDocUid(stubNewIds());
    const { meta, tr } = apply(three(), { from: 0, insert: '\n' });
    expect(tr.newDoc.lines).toBe(4);
    expect(meta[0]).toEqual({ id: 'para-new1', source: 'user' });
    expect(meta[1]).toEqual({ id: 'l1', source: 'ai' });
    expect(meta[2]).toEqual({ id: 'l2', source: 'template' });
    expect(meta[3]).toEqual({ id: 'l3', source: 'user' });
  });

  it('D4 行中 Enter：前半行保留旧 id/source，后半行是新段', () => {
    setDocUid(stubNewIds());
    const lines = [line('l1', 'ai', 'abcd')];
    const { meta, tr } = apply(lines, { from: 2, insert: '\n' });
    expect(tr.newDoc.lines).toBe(2);
    expect(meta).toEqual([
      { id: 'l1', source: 'ai' },
      { id: 'para-new1', source: 'user' },
    ]);
  });

  it('D5 删除换行合并两行：合并行沿用起始行，被删行消失，后续行归属不错位', () => {
    const { meta, tr } = apply(three(), { from: 2, to: 3 });
    expect(tr.newDoc.lines).toBe(2);
    expect(meta).toEqual([
      { id: 'l1', source: 'ai' },
      { id: 'l3', source: 'user' },
    ]);
  });

  it('D6 多行粘贴替换第 2 行中的片段：首行沿用 l2，其余新行是 user，第三行仍是 l3', () => {
    setDocUid(stubNewIds());
    // 文档 "aa\nbb\ncc"：把第 2 行 b 的位置(3..5)替换成 "X\nY\nZ"
    const { meta, tr } = apply(three(), { from: 3, to: 5, insert: 'X\nY\nZ' });
    expect(tr.newDoc.lines).toBe(5);
    expect(meta).toEqual([
      { id: 'l1', source: 'ai' },
      { id: 'l2', source: 'template' },
      { id: 'para-new1', source: 'user' },
      { id: 'para-new2', source: 'user' },
      { id: 'l3', source: 'user' },
    ]);
  });

  it('D7 跨行替换选区（第 1 行尾到第 2 行中）：首行沿用 l1，被覆盖的 l2 不再出现，l3 保留', () => {
    const { meta, tr } = apply(three(), { from: 1, to: 5, insert: 'XY' });
    expect(tr.newDoc.toString()).toBe('aXY\ncc');
    expect(meta).toEqual([
      { id: 'l1', source: 'ai' },
      { id: 'l3', source: 'user' },
    ]);
  });

  it('D8 旧 meta 缺失或比行数短：按新段补齐，不越界、不抛出', () => {
    setDocUid(stubNewIds());
    const state = EditorState.create({ doc: 'aa\nbb' });
    const tr = state.update({ changes: { from: 1, insert: 'X' } });
    const meta = nextMeta([], tr);
    expect(meta).toEqual([
      { id: 'para-new1', source: 'user' },
      { id: 'para-new2', source: 'user' },
    ]);
  });

  it('D9 大量随机变更下不变量恒成立：meta.length 始终等于行数', () => {
    let lines: FlowLine[] = [line('a', 'ai', '一'), line('b', 'template', '二'), line('c', 'user', '三')];
    let state = EditorState.create({ doc: flowText(lines) });
    let meta: LineMeta[] = flowMeta(lines);
    const edits = [
      { from: state.doc.length, insert: '\n新段' },
      { from: 0, insert: '开头:' },
      { from: 1, insert: '\n' },
      { from: 2, to: 4 },
    ];
    for (const changes of edits) {
      const tr = state.update({ changes });
      meta = nextMeta(meta, tr);
      state = tr.state;
      expect(meta).toHaveLength(state.doc.lines);
    }
  });
});
