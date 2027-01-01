/**
 * FR-03 · 保存绑节点底栏（S5）：三选一卡片 +「保存并绑定」。
 * 默认 B（按章标题建空节点并绑）；A 绑到当前枝最近节点；C 先不绑（本次有效，状态栏保留提示）。
 * 渲染在 EditorIsland 内，portal 到 body（不新增 HTML 挂载点）。
 */
import { createPortal } from 'react-dom';
import { Button } from '../../kit/react';
import { setBindNode, useBindNode, type BindChoice } from './bind-node-store';

export interface BindNodeActions {
  bindCurrent(): void;
  bindNew(): void;
  skipOnce(): void;
}

export function BindNodeBar({ actions }: { actions: BindNodeActions }) {
  const snap = useBindNode((s) => s);
  if (!snap.open || typeof document === 'undefined') return null;

  const pick = (c: BindChoice) => setBindNode({ choice: c });
  const submit = () => {
    if (snap.choice === 'A' && snap.currentNodeId) actions.bindCurrent();
    else if (snap.choice === 'C') actions.skipOnce();
    else actions.bindNew();
  };

  return createPortal(
    <div
      className="bn-bar"
      id="bindNodeBar"
      role="dialog"
      aria-label="章节绑定节点"
      data-testid="bindNodeBar"
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
        else if (e.key === 'Escape') { e.preventDefault(); actions.skipOnce(); }
      }}
    >
      <div className="bn-head">
        <b>这一章还没绑到世界树的节点</b>
        <span>绑上之后，它能参与走向规划、续写提示与整本书的目录。</span>
      </div>
      <div className="bn-opts" role="radiogroup" aria-label="绑定方式">
        <button
          type="button"
          role="radio"
          aria-checked={snap.choice === 'A'}
          className={'bn-opt' + (snap.choice === 'A' ? ' on' : '')}
          data-choice="A"
          disabled={!snap.currentNodeId}
          onClick={() => snap.currentNodeId && pick('A')}
        >
          <b>A 绑到当前节点</b>
          <span>{snap.currentNodeLabel ? `挂到「${snap.currentNodeLabel}」` : '当前枝还没有节点'}</span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={snap.choice === 'B'}
          className={'bn-opt' + (snap.choice === 'B' ? ' on' : '')}
          data-choice="B"
          onClick={() => pick('B')}
        >
          <b>B 按标题建节点并绑定（默认）</b>
          <span>用章名「{snap.docTitle || '无题'}」生成一个空状态节点</span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={snap.choice === 'C'}
          className={'bn-opt' + (snap.choice === 'C' ? ' on' : '')}
          data-choice="C"
          onClick={() => pick('C')}
        >
          <b>C 先不绑</b>
          <span>本次不再提醒，状态栏保留提示</span>
        </button>
      </div>
      <div className="bn-act">
        <Button data-testid="bnSubmit" onClick={submit}>{snap.choice === 'C' ? '先不绑' : '保存并绑定'}</Button>
      </div>
    </div>,
    document.body,
  );
}
