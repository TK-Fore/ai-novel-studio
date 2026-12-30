/**
 * T5 · 章纲视图岛（§13.7 / §13.8：章纲先行 · 进度 4 态 · 卷折叠只做视图 · 章末钩子软提示）。
 *
 * 只吃 `outline-store` 快照（OutlineView：卷分组 / 章卡 / 当前 / 下一个计划中）并发 actions
 * （回注 commands/outline.ts）：
 *  - 顶栏：标题「接下来要写什么（章纲）」+ 枝名 + 统计 + 「写到下一节点」/ 刷新 / 关闭；
 *  - 卷折叠：历史卷收成一行「第 1 卷 · 86 章 ▸」，点开整卷铺开（当前卷恒展开）；
 *  - 章卡：状态点（○ ◐ ● ◇）+ 章序 / 节点号 + 一句话走向 + 钩子 + 段数 + 「写到这里 / 跳到正文」；
 *  - 节点间 `＋`：在该节点后补一个 planned 大节点；
 *  - 章末钩子软提示（L2，只问一次、可忽略、可「以后不再问」；不评分、不拦截）；
 *  - 手机只读（写作动作藏起来，只留浏览）。
 */
import { Fragment, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Button, EmptyState, Field } from '../../kit/react';
import { useOutline, type OutlineHookPrompt } from './outline-store';
import type { OutlineCard } from '@novel/usecase';

export interface OutlineActions {
  refresh(): void;
  close(): void;
  select(id: string): void;
  toggleVolume(volumeNo: number): void;
  writeHere(id: string): void;
  writeNext(): void;
  addAfter(id: string): void;
  hookAnswer(choice: 'keep' | 'skip' | 'never', text?: string): void;
}

function HookBubble({ prompt, actions }: { prompt: OutlineHookPrompt; actions: OutlineActions }) {
  const [text, setText] = useState('');
  return (
    <div className="outline-hook-bubble" data-testid="outlineHookBubble" role="note" aria-label="章末钩子">
      <div className="outline-hook-ask">
        <b>这一章收在了一个结果上。</b>
        <span>要留个悬着的问题吗？（写到 {prompt.label} 的钩子，只问这一次）</span>
      </div>
      <Field
        label="章末钩子（一句话）"
        hideLabel
        data-testid="outlineHookInput"
        placeholder="例：那把小铜钥匙是谁的？"
        value={text}
        onChange={(e) => setText((e.target as HTMLInputElement).value)}
      />
      <div className="outline-hook-acts">
        <Button data-testid="outlineHookKeep" disabled={!text.trim()} onClick={() => actions.hookAnswer('keep', text)}>
          留这句钩子
        </Button>
        <Button variant="ghost" data-testid="outlineHookSkip" onClick={() => actions.hookAnswer('skip')}>
          不用
        </Button>
        <Button variant="ghost" data-testid="outlineHookNever" onClick={() => actions.hookAnswer('never')}>
          以后不再问
        </Button>
      </div>
    </div>
  );
}

function CardRow({
  card,
  selected,
  actions,
  showEdge,
}: {
  card: OutlineCard;
  selected: boolean;
  actions: OutlineActions;
  showEdge: boolean;
}) {
  const cls =
    'outline-card' +
    (card.isCurrent ? ' is-current' : '') +
    (card.isNext ? ' is-next' : '') +
    (selected ? ' is-selected' : '') +
    (card.tier === 'minor' ? ' is-minor' : '') +
    (card.progress === 'skipped' ? ' is-skipped' : '');
  const heading = card.tier === 'minor' ? '小节点 · ' + card.label : '第 ' + card.chapterNo + ' 章 · ' + card.label;
  const writeLabel = card.progress === 'landed' ? '跳到正文' : '写到这里';
  return (
    <Fragment>
      <article
        className={cls}
        data-testid="outlineCard"
        data-node-id={card.id}
        data-progress={card.progress}
        data-tier={card.tier}
        data-current={card.isCurrent ? 'true' : 'false'}
        data-next={card.isNext ? 'true' : 'false'}
        data-selected={selected ? 'true' : 'false'}
      >
        <button type="button" className="outline-card-main" onClick={() => actions.select(card.id)}>
          <span className="outline-glyph" data-glyph={card.progress} aria-hidden="true">
            {card.glyph}
          </span>
          <span className="outline-no">{heading}</span>
          <span className="outline-beat">{card.beat || '（还没写走向）'}</span>
          {card.hook ? <span className="outline-hook">钩子：{card.hook}</span> : null}
          {card.isCurrent ? <span className="outline-tag">当前</span> : null}
          {card.isNext ? <span className="outline-tag">下一个</span> : null}
        </button>
        <span className="outline-meta">
          {card.progressLabel}
          {card.refCount > 0 ? ' · ' + card.refCount + ' 段' : ''}
          {card.plan && card.plan.where ? ' · ' + card.plan.where : ''}
        </span>
        <Button
          variant="ghost"
          className="outline-write"
          data-testid="outlineWriteHereBtn"
          onClick={() => actions.writeHere(card.id)}
        >
          {writeLabel}
        </Button>
      </article>
      {showEdge ? (
        <button
          type="button"
          className="outline-edge"
          data-testid="outlineEdgePlus"
          aria-label={'在 ' + card.label + ' 后面补一个节点'}
          onClick={() => actions.addAfter(card.id)}
        >
          ＋
        </button>
      ) : null}
    </Fragment>
  );
}

export function OutlineIsland({ actions }: { actions: OutlineActions }) {
  const open = useOutline((s) => s.open);
  const view = useOutline((s) => s.view);
  const selectedId = useOutline((s) => s.selectedId);
  const loading = useOutline((s) => s.loading);
  const error = useOutline((s) => s.error);
  const hookPrompt = useOutline((s) => s.hookPrompt);

  const cards = view ? view.cards : [];
  const volumes = view ? view.volumes : [];
  const empty = !loading && !!view && cards.length === 0;
  const nextCard = view && view.nextPlannedId ? cards.find((c) => c.id === view.nextPlannedId) : undefined;
  const stats = view
    ? '共 ' + cards.length + ' 个节点 · ' + otherCount(view) +
      (view.remaining > 0 ? ' · 当前卷还有 ' + view.remaining + ' 个没落地' : '') +
      (view.truncated ? ' · 只画最近 ' + cards.filter((c) => !c.folded).length + ' 个' : '')
    : '—';

  return (
    <section className="outline-layer" id="outlineLayer" aria-label="章纲" data-open={open ? 'true' : 'false'}>
      <header className="outline-head">
        <div className="outline-title">
          <b>接下来要写什么（章纲）</b>
          <span className="outline-branch">{view ? view.branchName : '—'}</span>
          <span className="outline-stats" data-testid="outlineStats">
            {stats}
          </span>
        </div>
        <div className="outline-tools" role="toolbar" aria-label="章纲工具">
          <Button
            variant="ghost"
            className="outline-tool-write"
            data-testid="outlineNextBtn"
            disabled={!nextCard}
            onClick={() => actions.writeNext()}
          >
            写到下一节点
          </Button>
          <Button variant="ghost" data-testid="outlineRefreshBtn" onClick={() => actions.refresh()}>
            刷新
          </Button>
          <Button variant="ghost" data-testid="outlineCloseBtn" onClick={() => actions.close()}>
            关闭
          </Button>
        </div>
      </header>

      {hookPrompt ? <HookBubble prompt={hookPrompt} actions={actions} /> : null}

      {loading && !view ? (
        <div className="outline-state" data-testid="outlineLoading">
          <p>正在读取章纲…</p>
        </div>
      ) : error && !view ? (
        <div className="outline-state" data-testid="outlineError">
          <p>{error}</p>
          <Button variant="ghost" onClick={() => actions.refresh()}>
            重试
          </Button>
        </div>
      ) : empty ? (
        <div className="outline-empty" data-testid="outlineEmpty">
          <EmptyState title="还没有章纲" desc="先去世界树建一个起点，再回来排下一章要写什么。">
            <Button variant="ghost" onClick={() => actions.refresh()}>
              刷新
            </Button>
          </EmptyState>
        </div>
      ) : (
        <div className="outline-body" data-testid="outlineBody">
          <div className="outline-flow">
            {volumes.map((vol) => {
              const visible = vol.cards.filter((c) => !c.folded);
              return (
                <section
                  key={vol.volumeNo}
                  className={'outline-vol' + (vol.current ? ' is-current' : '') + (vol.folded ? ' is-folded' : '')}
                  data-testid="outlineVolume"
                  data-volume={vol.volumeNo}
                  data-folded={vol.folded ? 'true' : 'false'}
                  data-current={vol.current ? 'true' : 'false'}
                >
                  <button
                    type="button"
                    className="outline-vol-head"
                    data-testid="outlineVolToggle"
                    aria-expanded={vol.folded ? 'false' : 'true'}
                    disabled={vol.current}
                    onClick={() => actions.toggleVolume(vol.volumeNo)}
                  >
                    {vol.title} · {vol.count} 章 <span aria-hidden="true">{vol.folded ? '▸' : '▾'}</span>
                    {vol.current ? <span className="outline-vol-cur"> · 当前</span> : null}
                  </button>
                  {vol.folded ? null : (
                    <div className="outline-cards">
                      {visible.map((card, i) => (
                        <CardRow
                          key={card.id}
                          card={card}
                          selected={card.id === selectedId}
                          actions={actions}
                          showEdge={i < visible.length - 1}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}

      <div className="outline-legend">
        <span>○ 计划中</span>
        <span>◐ 写作中</span>
        <span>● 已落地</span>
        <span>◇ 已忽略</span>
        <span className="outline-legend-tip">卷折叠只是视图 · 手机只读</span>
      </div>
    </section>
  );
}

function otherCount(view: { cards: OutlineCard[] }): string {
  const landed = view.cards.filter((c) => c.progress === 'landed').length;
  return landed + ' 个已落地';
}

/** 启动时调一次（flushSync）；容器缺失退化 no-op。 */
export function mountOutline(container: HTMLElement | null, deps: { actions: OutlineActions }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  flushSync(() => root.render(<OutlineIsland actions={deps.actions} />));
  return root;
}
