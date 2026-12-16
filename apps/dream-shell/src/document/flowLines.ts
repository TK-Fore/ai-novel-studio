/**
 * 中栏编辑器（CodeMirror 6）的「段落 = 一行」映射层 —— 纯函数 + 纯类型，零 DOM。
 *
 * 约定：编辑器里的一行 == 一个段落（段落 text 不含 `\n`；导出仍由 toPlainText 用 `\n` 拼段落）。
 * 历史数据里若某段落 text 带 `\n`，docToFlow 会拆成多行，保证「一行一段」这个不变量成立。
 * 草稿段（draft 挂在 text 为空的段落上）不进编辑器，由编辑器下方的草稿托盘单独呈现。
 */

import type { Transaction } from '@codemirror/state';
import { newParagraphId, type NovelDocument, type Origin, type Paragraph } from './DocModel.js';

/** 编辑器里的一行：对应文档里的一个段落。 */
export interface FlowLine {
  id: string;
  source: Origin;
  text: string;
}

/** 行元数据（不含正文）：与行一一对应，存在 CM 的 StateField 里。 */
export interface LineMeta {
  id: string;
  source: Origin;
}

/** 该段落是否属于「草稿托盘」（草稿未接受、正文为空）。 */
export function isDraftParagraph(p: Paragraph): boolean {
  return Boolean(p.draft) && p.text === '';
}

/**
 * 文档 → 编辑器行。
 * - 草稿段跳过（它们在托盘里，不在正文）；
 * - text 含 `\n` 的旧段落按行拆分：首行沿用原 id，续行用稳定派生 id `${id}~i`；
 * - 过滤后为空时给一条兜底空行（id 也由 doc.id 派生，保证同一 doc 每次映射结果完全一致）。
 *
 * 为什么续行 / 兜底行不用 newParagraphId()：外部同步靠「期望行 vs 编辑器当前行」全等比较来决定
 * 要不要重写 DOM。id 每次调用都变的话，任何一次 doc prop 变化（比如改标题）都会判不等 → 整篇替换
 * 并丢光标。用确定性派生 id 就稳了；newParagraphId() 只用在用户真的新增行的路径上（见 nextMeta）。
 */
export function docToFlow(doc: NovelDocument): FlowLine[] {
  const lines: FlowLine[] = [];
  for (const p of doc.paragraphs) {
    if (isDraftParagraph(p)) continue;
    const parts = p.text.split('\n');
    for (let i = 0; i < parts.length; i++) {
      lines.push({ id: i === 0 ? p.id : `${p.id}~${i}`, source: p.source, text: parts[i] as string });
    }
  }
  if (lines.length === 0) {
    lines.push({ id: `${doc.id}~0`, source: 'user', text: '' });
  }
  return lines;
}

/** 行 → 段落数组（不可变：不修改 lines 与 doc）。
 *
 * - 行按顺序生成 `{ id, text, source }`；
 * - 按 id 命中旧段落时保留它的 anchors（深拷贝）与 draft（「带 text 又有 draft」的旧段落）；
 * - 草稿段原样追加在末尾：本工程草稿段都由 onWriteToDoc 追加在末尾，这样绝不会丢草稿。
 */
export function flowToParagraphs(lines: readonly FlowLine[], doc: NovelDocument): Paragraph[] {
  const byId = new Map<string, Paragraph>();
  for (const p of doc.paragraphs) byId.set(p.id, p);

  const paragraphs: Paragraph[] = lines.map((line) => {
    const old = byId.get(line.id);
    const next: Paragraph = { id: line.id, text: line.text, source: line.source };
    if (old?.anchors) next.anchors = old.anchors.map((a) => ({ ...a }));
    if (old?.draft) next.draft = old.draft;
    return next;
  });

  for (const p of doc.paragraphs) {
    if (isDraftParagraph(p)) paragraphs.push(p);
  }
  return paragraphs;
}

/** 行文本拼成编辑器文档（行之间单个换行）。 */
export function flowText(lines: readonly FlowLine[]): string {
  return lines.map((l) => l.text).join('\n');
}

/** 行 → 行元数据（供 CM StateField 初始化 / 外部同步）。 */
export function flowMeta(lines: readonly FlowLine[]): LineMeta[] {
  return lines.map(({ id, source }) => ({ id, source }));
}

/** 两组行是否完全一致（id / source / text 都比）。外部同步用它判断「要不要重写 DOM」。 */
export function sameFlow(a: readonly FlowLine[], b: readonly FlowLine[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as FlowLine;
    const y = b[i] as FlowLine;
    if (x.id !== y.id || x.source !== y.source || x.text !== y.text) return false;
  }
  return true;
}

/**
 * 事务后维护「行 ↔ {id, source}」的一一对应（保证 meta.length === 行数）。
 *
 * 做法：用 `changes.invert(startDoc)` 把每个新行的行首**反向**映射回旧文档（注意：
 * `tr.changes.mapPos` 是 old→new，方向相反，不能用）。同一旧行拆成多行时，只让其中
 * 「主行」继承旧 meta（id/source 不变），其余新行拿新 id + source 'user'。
 * 主行 = 该组里第一条非空新行；全空时取第一条。这样：
 * - 行内修改（无换行增删）→ 归属旧行，meta 不变；
 * - Enter 在行尾/行中 → 第一行是主行，沿用旧行；后面新增行是新段；
 * - Enter 在行首 → 原文被推到第二行，第二行才是主行（保住原文的 AI/模板来源），第一行是新段；
 * - 多行粘贴 → 首行沿用旧行，其余是新段；
 * - 删除换行合并多行 → 合并行沿用起始行（被删掉的行 meta 随之消失）；
 * - 跨行替换选区 → 首行沿用旧起始行，其余是新段；
 * - 旧 meta 缺项（首次创建 / 行数对不上）→ 该行按新段补齐，绝不越界。
 */
export function nextMeta(meta: readonly LineMeta[], tr: Transaction): LineMeta[] {
  const startDoc = tr.startState.doc;
  const newDoc = tr.newDoc;
  const newCount = newDoc.lines;
  // 新位置 → 旧位置（invert 后方向为 new→old）；每个新行归属哪个旧行
  const inverse = tr.changes.invert(startDoc);
  const groups = new Map<number, number[]>();
  for (let n = 1; n <= newCount; n++) {
    const oldPos = inverse.mapPos(newDoc.line(n).from, -1);
    const oldNo = startDoc.lineAt(oldPos).number;
    const idxs = groups.get(oldNo);
    if (idxs) idxs.push(n - 1);
    else groups.set(oldNo, [n - 1]);
  }

  // 每个旧行只让一个主行继承：组内第一条非空新行，全空时取第一条
  const inheritor = new Map<number, number>();
  for (const [oldNo, idxs] of groups) {
    const primary = idxs.find((i) => newDoc.line(i + 1).text !== '') ?? idxs[0];
    if (primary !== undefined) inheritor.set(primary, oldNo);
  }

  const out: LineMeta[] = [];
  for (let i = 0; i < newCount; i++) {
    const oldNo = inheritor.get(i);
    const prev = oldNo !== undefined ? meta[oldNo - 1] : undefined;
    out.push(prev ? { id: prev.id, source: prev.source } : { id: newParagraphId(), source: 'user' });
  }
  // 不变量兜底：out.length 必然等于 newCount，这里再钳一次防越界
  if (out.length !== newCount) {
    while (out.length < newCount) out.push({ id: newParagraphId(), source: 'user' });
    out.length = newCount;
  }
  return out;
}
