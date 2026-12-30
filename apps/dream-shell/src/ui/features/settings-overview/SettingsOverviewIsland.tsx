/**
 * T1-UI ① · 设定总览岛（§14.3）：三栏 + 顶部时间切片。
 *
 * 只吃 `overview-store` 的整页视图（`OverviewPageView`）+ 发 actions（回注 commands/overview.ts）：
 *   左栏：六类计数 + 当前类条目 + 未连上关系 N 人 + 待复核 0 条；
 *   中栏：人物关系网（SVG 边 + 绝对定位节点；坐标/1 跳口径由 usecase layoutRelations 算好，岛只画）；
 *   右栏：人物卡（名字/身份/别名/此刻+四态/关系一览/最近改变）；
 *   顶部：时间切片滑块（只读回放：拖到 → actions.setAt）。
 *
 * 互斥视图：根 `.overview-layer` 由 body.overview-open 显隐（同书架层，不新增 layerStack 层、不新增 Esc 层）。
 */
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { OVERVIEW_GROUPS, presenceMark, type OverviewPageView } from '@novel/usecase';
import { Button, EmptyState } from '../../kit/react';
import { useOverview } from './overview-store';

export interface OverviewActions {
  setAt(at: number): void;
  setGroup(group: string): void;
  pickPerson(id: string): void;
  clearFocus(): void;
  refresh(): void;
  /** 可选：定位到当前章提到该名字的段落（§13.3；回注 ctx.commands.reference.jumpToPara）。 */
  jumpToPara?(name: string): boolean;
  /** 可选：空态「+ 人物」→ 弹输入框录一条 character.name 世界事件（回注 ctx.commands.overview.askAddPerson）。 */
  addPerson?(): void;
  /** 可选：空态「去设置 → 世界设定」→ 打开设置弹窗并定位到「世界设定」段（回注 ctx.commands.system.openSettingsSection）。 */
  openSettings?(): void;
}

const REL_LABEL: Record<string, string> = {
  ally: '同盟',
  foe: '敌对',
  mentor: '师承',
  kin: '亲属',
  other: '其他',
};

const LEGEND_TYPES: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'ally', label: '同盟' },
  { key: 'foe', label: '敌对' },
  { key: 'mentor', label: '师承' },
  { key: 'kin', label: '亲属' },
  { key: 'other', label: '其他' },
];

function groupCount(view: OverviewPageView, key: string): number {
  return (view.counts as unknown as Record<string, number>)[key] ?? 0;
}

function entriesOf(view: OverviewPageView, key: string) {
  return view.entries[key] ?? [];
}

function TimeSlice({ view, actions }: { view: OverviewPageView; actions: OverviewActions }) {
  const tl = view.timeline;
  const label = tl.at === tl.max ? `此刻 N${tl.at}` : `N${tl.at}（回放）`;
  return (
    <label className="sg-time">
      <span>时间切片</span>
      <input
        id="ovTimeSlice"
        type="range"
        min={tl.min}
        max={tl.max}
        step={1}
        value={tl.at}
        aria-label="时间切片"
        onChange={(e) => actions.setAt(Number((e.target as HTMLInputElement).value))}
      />
      <b data-testid="ovTimeLabel">{label}</b>
    </label>
  );
}

function LeftColumn({ view, group, actions }: { view: OverviewPageView; group: string; actions: OverviewActions }) {
  const entries = entriesOf(view, group);
  const names = view.nameOf;
  return (
    <div className="sgcol ov-col-left">
      <div className="sg-h">
        设定分类<span className="cnt">共 {view.total} 条</span>
      </div>
      {OVERVIEW_GROUPS.map((g) => (
        <button
          key={g.key}
          type="button"
          className={'sg-item' + (group === g.key ? ' on' : '')}
          data-group={g.key}
          aria-pressed={group === g.key}
          onClick={() => actions.setGroup(g.key)}
        >
          <span className="d" />
          {g.label}
          <span className="c">{groupCount(view, g.key)}</span>
        </button>
      ))}
      <div className="sg-sep" />
      <div className="sg-entries" data-testid="ovEntries">
        {entries.length === 0 ? (
          <div className="sg-note">这一类还没有条目。</div>
        ) : (
          entries.map((ent) => (
            <button
              key={ent.id}
              type="button"
              className="sg-entry"
              data-entry={ent.id}
              onClick={() => {
                if (group === 'characters') actions.pickPerson(ent.id);
              }}
            >
              <b>{names[ent.id] || ent.name}</b>
              <span>{ent.attrs.length} 条</span>
            </button>
          ))
        )}
      </div>
      <div className="sg-sep" />
      <div className="sg-note">
        点一个人 → 只看他的 1 跳关系
        <br />
        点空白 → 回全景
        <br />
        未连上关系 <b style={{ color: 'var(--ink-soft)' }}>{view.unconnected.length} 人</b>
      </div>
      <div className="sg-sep" />
      <div className="sg-item ov-review">
        <span className="d" />
        待复核<span className="c">{view.pendingReview} 条</span>
      </div>
    </div>
  );
}

function RelationGraphView({ view, actions }: { view: OverviewPageView; actions: OverviewActions }) {
  const g = view.graph;
  const focusId = view.focusId;
  return (
    <div className="sgcol ov-col-graph">
      <div className="sg-h">
        人物关系网
        <span className="cnt">{focusId ? `只看 ${view.nameOf[focusId] || focusId} 的 1 跳` : '此刻'}</span>
      </div>
      <div className="ov-graph" style={{ width: g.width, height: g.height }}>
        <svg
          className="rel"
          width={g.width}
          height={g.height}
          viewBox={`0 0 ${g.width} ${g.height}`}
          role="img"
          aria-label="人物关系网"
          data-testid="ovGraphSvg"
          onClick={(e) => {
            if (e.target === e.currentTarget) actions.clearFocus();
          }}
        >
          <defs>
            <marker id="ovArrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M0 0 L8 4 L0 8 z" fill="currentColor" />
            </marker>
          </defs>
          {g.edges.map((ed, i) => (
            <g key={ed.from + '>' + ed.to + ':' + ed.type + ':' + i} data-edge={ed.from + '>' + ed.to} data-type={ed.type}>
              <line
                className={'e ' + ed.type}
                x1={ed.x1}
                y1={ed.y1}
                x2={ed.x2}
                y2={ed.y2}
                strokeDasharray={ed.type === 'foe' ? '5 4' : undefined}
                markerEnd={ed.type === 'mentor' ? 'url(#ovArrow)' : undefined}
              />
              <text className={'lbl ' + ed.type} x={ed.lx} y={ed.ly} textAnchor="middle">
                {REL_LABEL[ed.type] || '其他'}
              </text>
            </g>
          ))}
        </svg>
        {g.nodes.map((n) => {
          const mark = presenceMark(view.presence[n.id] ?? 'unknown');
          const cls = 'sgnode' + (n.id === focusId ? ' cur' : '') + (n.ring === 2 ? ' ghosted' : '');
          return (
            <button
              key={n.id}
              type="button"
              className={cls}
              data-node={n.id}
              data-ring={n.ring}
              aria-pressed={n.id === focusId}
              style={{ left: n.x, top: n.y }}
              onClick={(e) => {
                e.stopPropagation();
                actions.pickPerson(n.id);
              }}
            >
              {n.name}
              <span className="gw" aria-label={mark.label}>
                {mark.glyph}
              </span>
            </button>
          );
        })}
      </div>
      <div className="sg-legend">
        {LEGEND_TYPES.map((t) => (
          <span key={t.key}>
            <i className={t.key} />
            {t.label}
          </span>
        ))}
        <span className="ov-pres">
          ● 在场 ◐ 在途 ？ 未知 ○ 离场
        </span>
      </div>
    </div>
  );
}

function CardColumn({ view, actions }: { view: OverviewPageView; actions: OverviewActions }) {
  const card = view.card;
  if (!card) {
    return (
      <div className="sg-card ov-card ov-card-empty">
        <div className="nm">关系是这一刻的事实</div>
        <div className="ov-card-hint">
          点关系网里的一个人，这里显示人物卡；把时间切片拖回 N0，这张网就回到一开始的样子。
        </div>
      </div>
    );
  }
  const mark = presenceMark(card.presence);
  const role = view.roleOf[card.id] || '';
  const where = card.locationName || '未知';
  const relText = card.relations.length
    ? card.relations
        .map((r) => {
          const other = r.from === card.id ? r.to : r.from;
          const nm = card.relationNames[other] || view.nameOf[other] || other;
          return `${REL_LABEL[r.type] || r.type} ${nm}`;
        })
        .join(' · ')
    : '未连上关系';
  const recent = view.recent;
  return (
    <div className="sg-card ov-card" data-testid="ovPersonCard">
      <div className="nm">
        {card.name}
        <span className="st">人物</span>
      </div>
      <div className="ln">
        <span className="k">身份</span>
        <span className="v">{role || '—'}</span>
      </div>
      <div className="ln">
        <span className="k">别名</span>
        <span className="v">{view.cardAliases || '—'}</span>
      </div>
      <div className="ln">
        <span className="k">此刻</span>
        <span className="v">
          {where} · {mark.label} {mark.glyph}
        </span>
      </div>
      <div className="ln">
        <span className="k">关系</span>
        <span className="v">{relText}</span>
      </div>
      <div className="ln">
        <span className="k">最近改变</span>
        <span className="v">
          {recent ? (
            <>
              <b style={{ color: 'var(--brand)' }}>
                N{recent.storyTime} · {recent.attribute} = {recent.valueText}
              </b>
              {actions.jumpToPara ? (
                <button
                  type="button"
                  className="ov-jump"
                  onClick={() => actions.jumpToPara && actions.jumpToPara(card.name)}
                >
                  跳到该段
                </button>
              ) : null}
            </>
          ) : (
            '暂无'
          )}
        </span>
      </div>
    </div>
  );
}

export function SettingsOverviewIsland({ actions }: { actions: OverviewActions }) {
  const view = useOverview((s) => s.view);
  const group = useOverview((s) => s.group);
  const loading = useOverview((s) => s.loading);
  const error = useOverview((s) => s.error);

  return (
    <section className="overview-layer" id="overviewLayer" aria-label="设定总览">
      {error ? (
        <div className="ov-state" data-testid="ovError">
          <p>{error}</p>
          <Button variant="ghost" onClick={() => actions.refresh()}>
            重试
          </Button>
        </div>
      ) : !view ? (
        <div className="ov-state" data-testid="ovLoading">
          <p>{loading ? '正在读取设定…' : '还没有读取设定。'}</p>
          {!loading ? (
            <Button variant="ghost" onClick={() => actions.refresh()}>
              读取
            </Button>
          ) : null}
        </div>
      ) : view.total === 0 && view.timeline.ticks.length <= 1 ? (
        <div className="ov-empty">
          <EmptyState
            title="这本书还没有设定"
            desc="这本书还没写设定。点『+ 人物』或去『设置 → 世界设定』录入第一条。"
          >
            <Button variant="primary" data-testid="ovAddPerson" onClick={() => actions.addPerson && actions.addPerson()}>
              + 人物
            </Button>
            <Button variant="ghost" data-testid="ovOpenWorld" onClick={() => actions.openSettings && actions.openSettings()}>
              去设置 → 世界设定
            </Button>
          </EmptyState>
        </div>
      ) : (
        <>
          <header className="ov-head">
            <div className="ov-title">
              <b>设定总览</b>
              <span>
                人物 {groupCount(view, 'characters')} / {view.total}
              </span>
            </div>
            <TimeSlice view={view} actions={actions} />
          </header>
          <div className="ov-body">
            <LeftColumn view={view} group={group} actions={actions} />
            <RelationGraphView view={view} actions={actions} />
            <CardColumn view={view} actions={actions} />
          </div>
        </>
      )}
    </section>
  );
}

/** app.js 启动时调一次（flushSync）；容器缺失退化 no-op。 */
export function mountSettingsOverview(container: HTMLElement | null, deps: { actions: OverviewActions }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  flushSync(() => root.render(<SettingsOverviewIsland actions={deps.actions} />));
  return root;
}
