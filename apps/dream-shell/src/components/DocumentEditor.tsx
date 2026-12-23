/**
 * 三栏工作台 · 中栏正文编辑器（CodeMirror 6，手感和 VSCode 对齐）。
 *
 * 「一行 = 一个段落」：Enter 新建段落、跨段选区、Cmd/Ctrl+Z 撤销、中文输入法、纯文本粘贴都交给 CM6；
 * 行 ↔ 段落的映射是 flowLines.ts 里的纯函数（可单测，零 DOM）。
 * 来源标注走左侧 gutter（图标 + 文字，不只靠颜色）；草稿不进正文，在下方托盘点「采纳 / 放弃」。
 */

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Annotation, EditorState, StateEffect, StateField } from '@codemirror/state';
import { EditorView, GutterMarker, gutter, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import {
  acceptDraft,
  rejectDraft,
  type DraftLayer,
  type NovelDocument,
  type Origin,
} from '../document/DocModel.js';
import {
  docToFlow,
  flowMeta,
  flowText,
  flowToParagraphs,
  nextMeta,
  sameFlow,
  type FlowLine,
  type LineMeta,
} from '../document/flowLines.js';

/** 来源标记：图标 + 文字，不只靠颜色（色值全部走 styles.css 的 token）。 */
const SRC_LABEL: Record<Origin, string> = {
  ai: '✦ AI',
  template: '▤ 模板',
  user: '✓ 你',
  kernel: '◆ 世界',
  neutral: '· 中性',
};

const SRC_TITLE: Record<Origin, string> = {
  ai: 'AI 生成',
  template: '模板生成 · 非 AI',
  user: '你的正文',
  kernel: '世界事实回写',
  neutral: '未标注来源',
};

/** 外部同步事务标记：这类事务不回发 onChange（否则自己触发自己）。 */
const syncAnnotation = Annotation.define<boolean>();

/** 外部同步时强制重置行元数据：整篇替换时 id/source 由外部给定，不能靠 nextMeta 反推。 */
const setMetaEffect = StateEffect.define<readonly LineMeta[]>();

const metaField = StateField.define<readonly LineMeta[]>({
  create: () => [],
  update(meta, tr) {
    for (const e of tr.effects) {
      if (e.is(setMetaEffect)) return e.value;
    }
    return tr.docChanged ? nextMeta(meta, tr) : meta;
  },
});

/** 每个 source 一个共享 marker（marker 按引用比较，复用它可避免每行重建）。 */
const markerCache = new Map<Origin, GutterMarker>();

function markerFor(source: Origin): GutterMarker {
  const cached = markerCache.get(source);
  if (cached) return cached;
  const marker = new (class extends GutterMarker {
    elementClass = 'cm-src-cell';
    toDOM(): Node {
      const el = document.createElement('span');
      el.className = `cm-src-tag cm-src-${source}`;
      el.textContent = SRC_LABEL[source];
      el.title = SRC_TITLE[source];
      return el;
    }
  })();
  markerCache.set(source, marker);
  return marker;
}

const sourceGutter = gutter({
  class: 'cm-source-gutter',
  lineMarker(view, line) {
    const meta = view.state.field(metaField, false);
    if (!meta || meta.length === 0) return null;
    const m = meta[view.state.doc.lineAt(line.from).number - 1];
    return m ? markerFor(m.source) : null;
  },
  // meta 变了但文档没动（整篇 sync 只换来源）时，也要重算标记
  lineMarkerChange: (u) =>
    u.docChanged || u.transactions.some((t) => t.effects.some((e) => e.is(setMetaEffect))),
  initialSpacer: () => markerFor('template'),
});

/** 当前编辑器状态 → 行（id / source 来自 metaField，text 来自文档行）。 */
function linesOf(state: EditorState): FlowLine[] {
  const meta = state.field(metaField, false) ?? [];
  const lines: FlowLine[] = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const m = meta[n - 1] ?? { id: `${n}`, source: 'user' as Origin };
    lines.push({ id: m.id, source: m.source, text: state.doc.line(n).text });
  }
  return lines;
}

/**
 * 外部文档变化 → 对齐编辑器。
 * 内容 / id / source 全一致就什么都不做（不 dispatch，保住光标与撤销栈）；
 * 不一致才整篇替换（带 syncAnnotation，updateListener 不回发 onChange）。
 */
function applyExternal(view: EditorView, doc: NovelDocument): void {
  const expected = docToFlow(doc);
  const current = linesOf(view.state);
  if (sameFlow(current, expected)) return;

  // 只有「单纯 id 变了（文本与来源都没变）」时不必重写文本：补 meta 即可
  const rewriteText =
    current.length !== expected.length ||
    current.some((l, i) => {
      const e = expected[i] as FlowLine;
      return l.text !== e.text || l.source !== e.source;
    });

  view.dispatch({
    ...(rewriteText ? { changes: { from: 0, to: view.state.doc.length, insert: flowText(expected) } } : {}),
    effects: setMetaEffect.of(flowMeta(expected)),
    annotations: syncAnnotation.of(true),
  });
}

interface Props {
  doc: NovelDocument | null;
  onChange(next: NovelDocument): void;
  /** 把中栏选中的正文交给 AI 副驾（只放进输入框，不自动发送）。 */
  onSelectionToAI(text: string): void;
}

export function DocumentEditor({ doc, onChange, onSelectionToAI }: Props): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  /** 最新 props 的镜像：CM 的监听器只建一次，靠 ref 拿最新值，避免闭包过期。 */
  const docRef = useRef<NovelDocument | null>(doc);
  const onChangeRef = useRef(onChange);
  const onSelectionToAIRef = useRef(onSelectionToAI);
  const [selText, setSelText] = useState<string | null>(null);

  docRef.current = doc;
  onChangeRef.current = onChange;
  onSelectionToAIRef.current = onSelectionToAI;

  const docId = doc?.id ?? null;

  // 挂载 / 切章：整份 EditorState 重建（撤销栈不跨章）
  useEffect(() => {
    const host = hostRef.current;
    const current = docRef.current;
    if (!host || !current) return;

    const initial = docToFlow(current);
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: flowText(initial),
        extensions: [
          metaField.init(() => flowMeta(initial)),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          sourceGutter,
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !u.transactions.some((t) => t.annotation(syncAnnotation))) {
              const owner = docRef.current;
              if (owner) {
                onChangeRef.current({
                  ...owner,
                  paragraphs: flowToParagraphs(linesOf(u.state), owner),
                  updatedAt: new Date().toISOString(),
                });
              }
            }
            if (u.docChanged || u.selectionSet) {
              const main = u.state.selection.main;
              const picked = main.empty ? '' : u.state.sliceDoc(main.from, main.to).trim();
              setSelText(picked.length > 0 ? picked : null);
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    setSelText(null);
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [docId]);

  // doc prop 变化（标题、采纳/放弃草稿、AI 写入草稿…）→ 只在外部分支上对齐，用户自己的输入会被 sameFlow 跳过
  useEffect(() => {
    const view = viewRef.current;
    const current = docRef.current;
    if (!view || !current) return;
    applyExternal(view, current);
  }, [doc]);

  const clearSelection = (): void => {
    setSelText(null);
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ selection: { anchor: view.state.selection.main.to } });
  };

  const handOff = (text: string): void => {
    onSelectionToAIRef.current(text);
    clearSelection();
  };

  if (!doc) {
    return (
      <div className="editor-empty">
        从左侧新建一章，或在右侧与 AI 对话后写入正文
      </div>
    );
  }

  // 草稿段：不进编辑面，在下方托盘里等用户裁决
  const drafts: { id: string; draft: DraftLayer }[] = [];
  for (const p of doc.paragraphs) {
    if (p.draft && p.text === '') drafts.push({ id: p.id, draft: p.draft });
  }

  return (
    <div className="doc-editor">
      {selText && (
        <div className="selection-toolbar" role="toolbar" aria-label="选中内容的操作">
          <span className="selection-preview">
            {selText.length > 36 ? `${selText.slice(0, 36)}…` : selText}
          </span>
          <button type="button" className="selection-action" onClick={() => handOff(selText)}>
            交给 AI
          </button>
          <button type="button" className="selection-close" aria-label="取消选中" onClick={clearSelection}>
            ×
          </button>
        </div>
      )}
      <input
        className="doc-title" aria-label="文档标题" value={doc.title}
        onChange={(e) => onChange({ ...doc, title: e.target.value })}
      />
      <div className="doc-flow" ref={hostRef} />
      {drafts.length > 0 && (
        <section className="draft-tray" aria-label="待接受草稿">
          <h2 className="draft-tray-title">待接受草稿（不会自动写进正文）</h2>
          {drafts.map(({ id, draft }) => (
            <div className="draft-item" key={id}>
              <span className={`draft-origin draft-origin-${draft.origin}`}>
                {draft.origin === 'ai' ? '✦ AI 草稿' : '▤ 模板草稿'}
              </span>
              <span className="draft-text">{draft.text}</span>
              <button type="button" className="btn btn-quiet" onClick={() => onChange(acceptDraft(doc, id))}>
                采纳
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => onChange(rejectDraft(doc, id))}>
                放弃
              </button>
            </div>
          ))}
        </section>
      )}
      <p className="doc-hint">Enter 新建段落 · 选中文字可「交给 AI」 · 每行左侧标签是段落来源</p>
    </div>
  );
}

/** 供外部复用的来源标签文本（图标 + 文字）。 */
export function sourceLabel(origin: Origin): string {
  return SRC_LABEL[origin] ?? SRC_LABEL.neutral;
}
