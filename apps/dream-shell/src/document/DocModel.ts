/**
 * 三栏工作台 · 文档模型（纯类型 + 纯函数）。
 *
 * 零 DOM / 零 React / 零运行时依赖；只借 dream-core 的 Origin 类型别名并扩展 neutral。
 * 所有变更函数不可变（返回新对象，绝不改入参），id 由可注入的计数器生成以便测试预测。
 */

import type { Origin as CoreOrigin } from '@novel/dream-core';

/** 段落来源：复用内核四色来源，工作台额外引入 neutral（未标注/中性内容）。 */
export type Origin = CoreOrigin | 'neutral';

/** AI/模板的改写草稿层：挂在段落上，待用户接受或拒绝，绝不直接覆盖正文。 */
export interface DraftLayer {
  id: string;
  text: string;
  origin: 'ai' | 'template';
  createdAt: string;
  status: 'pending' | 'accepted' | 'rejected';
}

/** 段落正文与内核世界事实的锚点（只读引用，不在此层校验冲突）。 */
export interface WorldFactRef {
  entityId: string;
  attribute: string;
  storyTime: number;
  sourceEventId?: string;
}

export interface Paragraph {
  id: string;
  text: string;
  source: Origin;
  draft?: DraftLayer;
  anchors?: WorldFactRef[];
}

export type DocumentKind = 'chapter' | 'scene' | 'outline' | 'lore';

export interface NovelDocument {
  id: string;
  title: string;
  kind: DocumentKind;
  projectId: string;
  branchId: string;
  timelineId: string;
  storyTime?: number;
  parentId: string | null;
  order: number;
  updatedAt: string;
  paragraphs: Paragraph[];
}

// ---- 可预测的 id 生成 ----

let counter = 0;
let uidFn: (kind: string) => string = (kind) => `${kind}-${++counter}`;

/** 注入自定义 id 生成器；传 null 恢复默认计数器。仅供测试/宿主使用。 */
export function setDocUid(fn: ((kind: string) => string) | null): void {
  uidFn = fn ?? ((kind) => `${kind}-${++counter}`);
}

/** 复位计数器并恢复默认生成器，保证单测可预测。 */
export function resetDocUid(): void {
  counter = 0;
  setDocUid(null);
}

const uid = (kind: string): string => uidFn(kind);
const now = (): string => new Date().toISOString();

/**
 * 生成一个新的段落 id。
 * 复用同一个可注入生成器（见 setDocUid），所以编辑器新增行的 id 在单测里也可预测；
 * 不要在外面另造一套随机 id 逻辑。
 */
export function newParagraphId(): string {
  return uid('para');
}

// ---- 变更函数（全部不可变）----

export function createDocument(partial: Partial<NovelDocument> & { title: string }): NovelDocument {
  return {
    id: partial.id ?? uid('doc'),
    title: partial.title,
    kind: partial.kind ?? 'scene',
    projectId: partial.projectId ?? '',
    branchId: partial.branchId ?? 'main',
    timelineId: partial.timelineId ?? 'T1',
    storyTime: partial.storyTime,
    parentId: partial.parentId ?? null,
    order: partial.order ?? 0,
    updatedAt: partial.updatedAt ?? now(),
    // 逐项浅拷贝：调用方传入的数组/对象不与文档共享引用，避免外部改写穿透到文档
    paragraphs: partial.paragraphs
      ? partial.paragraphs.map((p) => ({ ...p }))
      : [{ id: uid('para'), text: '', source: 'user' }],
  };
}

/**
 * 追加段落。source 决定段落来源；若额外传入 ai/template 的 origin，则同时挂一个 pending 草稿层
 * （text 保持原样，草稿层供 UI 走「接受/拒绝」流程），避免 AI 内容未经确认就改写正文。
 */
export function addParagraph(
  doc: NovelDocument,
  text: string,
  source: Origin,
  origin?: Origin,
): NovelDocument {
  const para: Paragraph = { id: uid('para'), text, source };
  if (origin === 'ai' || origin === 'template') {
    para.draft = { id: uid('draft'), text, origin, createdAt: now(), status: 'pending' };
  }
  return { ...doc, paragraphs: [...doc.paragraphs, para], updatedAt: now() };
}

export function updateParagraph(
  doc: NovelDocument,
  id: string,
  patch: Partial<Paragraph>,
): NovelDocument {
  let touched = false;
  const paragraphs = doc.paragraphs.map((p) => {
    if (p.id !== id) return p;
    touched = true;
    // id 不可被 patch 改写，保持锚点稳定
    return { ...p, ...patch, id: p.id };
  });
  return touched ? { ...doc, paragraphs, updatedAt: now() } : doc;
}

export function removeParagraph(doc: NovelDocument, id: string): NovelDocument {
  const paragraphs = doc.paragraphs.filter((p) => p.id !== id);
  return paragraphs.length === doc.paragraphs.length
    ? doc
    : { ...doc, paragraphs, updatedAt: now() };
}

/** 上/下移动段落，delta 为负上移、为正下移；越界时钳制到边界，不改动入参。 */
export function moveParagraph(doc: NovelDocument, id: string, delta: number): NovelDocument {
  const from = doc.paragraphs.findIndex((p) => p.id === id);
  if (from < 0 || delta === 0) return doc;
  const to = Math.max(0, Math.min(doc.paragraphs.length - 1, from + delta));
  if (to === from) return doc;
  const paragraphs = doc.paragraphs.slice();
  const [moved] = paragraphs.splice(from, 1);
  if (!moved) return doc;
  paragraphs.splice(to, 0, moved);
  return { ...doc, paragraphs, updatedAt: now() };
}

/** 接受草稿：draft.text 覆盖正文，段落来源改为草稿来源，清掉草稿层。 */
export function acceptDraft(doc: NovelDocument, paragraphId: string): NovelDocument {
  let touched = false;
  const paragraphs = doc.paragraphs.map((p) => {
    if (p.id !== paragraphId || !p.draft) return p;
    touched = true;
    const { text, origin } = p.draft;
    const next: Paragraph = { ...p, text, source: origin };
    delete next.draft;
    return next;
  });
  return touched ? { ...doc, paragraphs, updatedAt: now() } : doc;
}

/** 拒绝草稿：仅丢弃草稿层，正文与来源保持原样。 */
export function rejectDraft(doc: NovelDocument, paragraphId: string): NovelDocument {
  let touched = false;
  const paragraphs = doc.paragraphs.map((p) => {
    if (p.id !== paragraphId || !p.draft) return p;
    touched = true;
    const next: Paragraph = { ...p };
    delete next.draft;
    return next;
  });
  return touched ? { ...doc, paragraphs, updatedAt: now() } : doc;
}

/**
 * 在 offset 处切分段落：左段保留原 id，右段新建 id；offset 钳制到 [0, text.length]。
 *
 * 草稿层（DraftLayer）是针对「整段」的改写提案：一旦切分，草稿文本与左/右任何一段都不再
 * 一一对应（既可能横跨切口，也可能只剩半截语义），继续挂在某一段上会让「采纳」写入错误正文。
 * 因此两段都不带 draft —— 宁可让用户重新发起改写，也不静默丢失/错配提案。
 */
export function splitParagraph(doc: NovelDocument, id: string, offset: number): NovelDocument {
  const index = doc.paragraphs.findIndex((p) => p.id === id);
  if (index < 0) return doc;
  const p = doc.paragraphs[index] as Paragraph;
  const at = Math.max(0, Math.min(p.text.length, offset));
  const left: Paragraph = { ...p, text: p.text.slice(0, at) };
  delete left.draft;
  const right: Paragraph = {
    id: uid('para'),
    text: p.text.slice(at),
    source: p.source,
    ...(p.anchors ? { anchors: p.anchors.map((a) => ({ ...a })) } : {}),
  };
  const paragraphs = doc.paragraphs.slice();
  paragraphs.splice(index, 1, left, right);
  return { ...doc, paragraphs, updatedAt: now() };
}

/** 导出纯正文，段落之间以单个换行分隔。 */
export function toPlainText(doc: NovelDocument): string {
  return doc.paragraphs.map((p) => p.text).join('\n');
}
