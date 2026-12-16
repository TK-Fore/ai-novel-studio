/**
 * 三栏工作台 · 中栏正文编辑器（MVP）。
 *
 * 用原生 contentEditable（每段落一个 div，data-para-id 作为锚点），不引入任何编辑器依赖。
 * contentEditable 刻意「非受控」：只在挂载/外部变更时写入 textContent，onBlur 再回读，避免打字时光标跳动。
 * AI 草稿作为独立待接受层呈现，绝不未经确认就改写正文。
 */

import {
  acceptDraft,
  addParagraph,
  rejectDraft,
  updateParagraph,
  type NovelDocument,
  type Origin,
} from '../document/DocModel.js';

/** 来源微标识：图标 + 文字，不只靠颜色（SourceBadge 无 neutral，故此处独立覆盖五类）。 */
const SOURCE_META: Record<Origin, { icon: string; label: string; full: string }> = {
  ai: { icon: '✦', label: 'AI', full: 'AI 生成' },
  template: { icon: '▤', label: '模板', full: '模板生成 · 非 AI' },
  user: { icon: '✓', label: '你', full: '你的正文' },
  kernel: { icon: '◆', label: '世界', full: '世界事实回写' },
  neutral: { icon: '·', label: '中性', full: '未标注来源' },
};

interface Props {
  doc: NovelDocument | null;
  onChange(next: NovelDocument): void;
  onAddParagraph(): void;
}

export function DocumentEditor({ doc, onChange, onAddParagraph }: Props): JSX.Element {
  if (!doc) {
    return (
      <div className="editor-empty">
        从左侧新建一章，或在右侧与 AI 对话后写入正文
      </div>
    );
  }

  const meta = SOURCE_META[doc.paragraphs[0]?.source ?? 'neutral'];

  return (
    <div className="doc-editor">
      <input
        className="doc-title" aria-label="文档标题" value={doc.title}
        onChange={(e) => onChange({ ...doc, title: e.target.value })}
      />
      <div className="doc-body">
        {doc.paragraphs.map((p, index) => {
          const sm = SOURCE_META[p.source] ?? meta;
          return (
            <div key={p.id} className="para-row">
              <div
                ref={(el) => {
                  // 非聚焦时同步外部文本变更（初始化 / acceptDraft）；聚焦打字时不回写，防止光标跳动。
                  if (el && document.activeElement !== el && el.textContent !== p.text) {
                    el.textContent = p.text;
                  }
                }}
                contentEditable
                suppressContentEditableWarning
                data-para-id={p.id}
                className={`para para-source-${p.source}`}
                role="textbox"
                aria-multiline="true"
                aria-label={`正文段落 ${index + 1}`}
                onBlur={(e) => {
                  const text = e.currentTarget.innerText;
                  if (text !== p.text) onChange(updateParagraph(doc, p.id, { text }));
                }}
              />
              <span className="para-source-tag" title={sm.full} aria-label={sm.full}>
                <span aria-hidden="true">{sm.icon}</span> {sm.label}
              </span>
              {p.draft && (
                <div className="draft-pending" aria-live="polite">
                  <span className="draft-text">{p.draft.text}</span>
                  <button type="button" className="btn btn-quiet" onClick={() => onChange(acceptDraft(doc, p.id))}>
                    采纳
                  </button>
                  <button type="button" className="btn btn-quiet" onClick={() => onChange(rejectDraft(doc, p.id))}>
                    放弃
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <button type="button" className="btn btn-quiet add-para" onClick={onAddParagraph}>
        ＋ 新段落
      </button>
    </div>
  );
}

/** 供外部复用的源标签渲染（如工具栏显示当前段落来源）。 */
export function sourceLabel(origin: Origin): string {
  const sm = SOURCE_META[origin] ?? SOURCE_META.neutral;
  return `${sm.icon} ${sm.label}`;
}

/** 追加一个用户来源的空段落（App 复用，避免与编辑器内部逻辑漂移）。 */
export function nextUserParagraph(doc: NovelDocument): NovelDocument {
  return addParagraph(doc, '', 'user');
}
