/**
 * 三栏工作台 · 左栏文件树。
 * 纯展示组件：文档增删改的信号全部上抛给 App，自己不碰持久化 / 内核。
 */

import type { JSX } from 'react';
import type { DocumentKind, NovelDocument } from '../document/DocModel.js';

const KIND_LABEL: Record<DocumentKind, string> = {
  chapter: '章',
  scene: '场景',
  outline: '大纲',
  lore: '设定',
};

interface Props {
  docs: NovelDocument[];
  activeId: string | null;
  onOpen(id: string): void;
  onCreate(kind: DocumentKind): void;
  onDelete(id: string): void;
  collapsed: boolean;
}

export function FileTree({ docs, activeId, onOpen, onCreate, onDelete, collapsed }: Props): JSX.Element {
  /** 折叠态：只留图标轨（📄 / ＋），点击仍可新建、打开。 */
  if (collapsed) {
    return (
      <div className="file-tree file-tree-rail">
        <button
          type="button" className="file-tree-rail-btn" title="新建章" aria-label="新建章"
          onClick={() => onCreate('chapter')}
        >＋</button>
        {docs.map((d) => (
          <button
            key={d.id} type="button" className={`file-tree-rail-item${d.id === activeId ? ' active' : ''}`}
            title={d.title} aria-label={d.title} aria-current={d.id === activeId}
            onClick={() => onOpen(d.id)}
          ><span className="doc-glyph" aria-hidden="true" /></button>
        ))}
      </div>
    );
  }

  return (
    <div className="file-tree">
      <div className="file-tree-head">
        <h2 className="file-tree-title">作品</h2>
        <button type="button" className="btn btn-quiet" onClick={() => onCreate('chapter')}>＋新建章</button>
      </div>
      {docs.length === 0 ? (
        <p className="file-tree-empty">还没有文档，点「＋新建章」开始写作。</p>
      ) : (
        <ul className="file-tree-list">
          {docs.map((d) => (
            <li key={d.id} className="file-tree-item" aria-current={d.id === activeId}>
              <button type="button" className="file-tree-open" onClick={() => onOpen(d.id)}>
                <span className="doc-glyph" aria-hidden="true" />
                <span className="file-tree-label">{d.title}</span>
                <span className="kind-badge">{KIND_LABEL[d.kind]}</span>
                <span className="para-count">{d.paragraphs.length} 段</span>
              </button>
              <button
                type="button" className="file-tree-del" aria-label={`删除 ${d.title}`}
                onClick={() => { if (window.confirm(`删除「${d.title}」？`)) onDelete(d.id); }}
              >×</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
