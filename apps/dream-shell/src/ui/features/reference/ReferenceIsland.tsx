/**
 * T1-UI ③ · 编辑器右侧「资料」抽屉岛（§14.4；只读）。
 *
 * 只吃 `reference-store` 的快照、发 actions（回注 commands/reference.ts）：
 *  - 三个 tab：人物 / 地点 / 关系（同一份整页视图，只读）；
 *  - 人物 tab：点一行 → 展开简化人物卡（身份/此刻+四态/关系/最近改变 + 「跳到该段」）；
 *  - 地点 tab：地点条目（名字 + 属性行）；
 *  - 关系 tab：from → to · 类型 · 备注；
 *  - 开合真源 = 快照 open（⌘P / Esc 走 side 层 prio 40）；根节点常驻 `.ref-drawer` 按 open 显隐，不抢工作台栅格列。
 */
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { presenceMark, type OverviewPageView } from '@novel/usecase';
import { Button, EmptyState } from '../../kit/react';
import { useReference, type ReferenceTab } from './reference-store';

export interface ReferenceActions {
  close(): void;
  setTab(tab: ReferenceTab): void;
  pickPerson(id: string): void;
  jumpToPara(name: string): boolean;
  /** 可选：空态「+ 人物」→ 弹输入框录一条 character.name 世界事件（回注 ctx.commands.overview.askAddPerson）。 */
  addPerson?(): void;
  /** 可选：空态「去设置 → 世界设定」→ 打开设置弹窗并定位到「世界设定」段（回注 ctx.commands.system.openSettingsSection）。 */
  openSettings?(): void;
}

const TABS: ReadonlyArray<{ key: ReferenceTab; label: string }> = [
  { key: 'characters', label: '人物' },
  { key: 'locations', label: '地点' },
  { key: 'relations', label: '关系' },
];

const REL_LABEL: Record<string, string> = {
  ally: '同盟',
  foe: '敌对',
  mentor: '师承',
  kin: '亲属',
  other: '其他',
};

function PeopleTab({ view, profileId, actions }: { view: OverviewPageView; profileId: string; actions: ReferenceActions }) {
  const people = view.people;
  const card = view.card;
  if (people.length === 0) {
    return (
      <div className="sd-empty">
        <p>这本书还没写设定。点『+ 人物』或去『设定』页。</p>
        <div className="sd-empty-acts">
          <Button variant="primary" data-testid="refAddPerson" onClick={() => actions.addPerson && actions.addPerson()}>
            + 人物
          </Button>
          <Button variant="ghost" data-testid="refOpenWorld" onClick={() => actions.openSettings && actions.openSettings()}>
            去设置 → 世界设定
          </Button>
        </div>
      </div>
    );
  }
  return (
    <>
      {people.map((p) => {
        const mark = presenceMark(view.presence[p.id] ?? 'unknown');
        const where = view.locationOf[p.id] || mark.label;
        const role = view.roleOf[p.id] || '';
        const cls = 'sd-person' + (p.id === profileId ? ' on' : '');
        return (
          <div key={p.id} className={cls} data-ref-person={p.id}>
            <button
              type="button"
              className="sd-row"
              aria-pressed={p.id === profileId}
              onClick={() => actions.pickPerson(p.id)}
            >
              <span className="g">{p.name.slice(0, 1)}</span>
              <span className="t">
                <b>{p.name}</b>
                <span>{role || '—'}</span>
              </span>
              <span className="where">
                {where} {mark.glyph}
              </span>
            </button>
            {p.id === profileId && card ? (
              <div className="sd-card" data-testid="refPersonCard">
                <div className="ln">
                  <span className="k">原名</span>
                  <span className="v">{card.name}</span>
                </div>
                <div className="ln">
                  <span className="k">别名</span>
                  <span className="v">{view.cardAliases || '—'}</span>
                </div>
                <div className="ln">
                  <span className="k">此刻</span>
                  <span className="v">
                    {card.locationName || '未知'} · {presenceMark(card.presence).label} {presenceMark(card.presence).glyph}
                  </span>
                </div>
                <div className="ln">
                  <span className="k">关系</span>
                  <span className="v">
                    {card.relations.length
                      ? card.relations
                          .map((r) => {
                            const other = r.from === card.id ? r.to : r.from;
                            const nm = card.relationNames[other] || view.nameOf[other] || other;
                            return `${REL_LABEL[r.type] || r.type} ${nm}`;
                          })
                          .join(' · ')
                      : '未连上关系'}
                  </span>
                </div>
                {view.recent ? (
                  <div className="ln">
                    <span className="k">最近改变</span>
                    <span className="v">
                      N{view.recent.storyTime} · {view.recent.attribute} = {view.recent.valueText}
                    </span>
                  </div>
                ) : null}
                <div className="sd-card-act">
                  <button type="button" className="sd-jump" onClick={() => actions.jumpToPara(card.name)}>
                    跳到该段
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

function LocationsTab({ view, actions }: { view: OverviewPageView; actions: ReferenceActions }) {
  const list = view.entries.locations ?? [];
  if (list.length === 0) {
    return (
      <div className="sd-empty">
        <p>还没有地点设定。去『设定』页录第一条。</p>
        <div className="sd-empty-acts">
          <Button variant="ghost" data-testid="refLocOpenWorld" onClick={() => actions.openSettings && actions.openSettings()}>
            去设置 → 世界设定
          </Button>
        </div>
      </div>
    );
  }
  return (
    <>
      {list.map((loc) => (
        <div key={loc.id} className="sd-item" data-ref-location={loc.id}>
          <b>{loc.name}</b>
          {loc.attrs.map((a) => (
            <span key={a.attribute}>
              {a.attribute}：{a.value}
            </span>
          ))}
        </div>
      ))}
    </>
  );
}

function RelationsTab({ view, actions }: { view: OverviewPageView; actions: ReferenceActions }) {
  if (view.relations.length === 0) {
    return (
      <div className="sd-empty">
        <p>还没有人物关系。去『设定』页录第一条。</p>
        <div className="sd-empty-acts">
          <Button variant="ghost" data-testid="refRelOpenWorld" onClick={() => actions.openSettings && actions.openSettings()}>
            去设置 → 世界设定
          </Button>
        </div>
      </div>
    );
  }
  return (
    <>
      {view.relations.map((r, i) => {
        const a = view.nameOf[r.from] || r.from;
        const b = view.nameOf[r.to] || r.to;
        return (
          <div key={(r.sid || r.from + '>' + r.to) + ':' + i} className="sd-item" data-ref-relation={r.from + '>' + r.to}>
            <b>
              {a} → {b}
            </b>
            <span>{REL_LABEL[r.type] || r.type}</span>
            {r.note ? <span>{r.note}</span> : null}
          </div>
        );
      })}
    </>
  );
}

export function ReferenceIsland({ actions }: { actions: ReferenceActions }) {
  const open = useReference((s) => s.open);
  const tab = useReference((s) => s.tab);
  const profileId = useReference((s) => s.profileId);
  const view = useReference((s) => s.view);
  const error = useReference((s) => s.error);

  return (
    <aside className={'ref-drawer' + (open ? ' open' : '')} id="refDrawer" aria-label="资料" aria-hidden={open ? 'false' : 'true'}>
      {open ? (
        <>
          <div className="sd-tabs" role="tablist" aria-label="资料分类">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                className={'sd-tab' + (tab === t.key ? ' on' : '')}
                aria-selected={tab === t.key}
                data-ref-tab={t.key}
                onClick={() => actions.setTab(t.key)}
              >
                {t.label}
              </button>
            ))}
            <span className="grow" />
            <span className="sd-ro">只读 · 去设定页改</span>
            <button type="button" className="sd-close" aria-label="关闭资料抽屉" onClick={() => actions.close()}>
              ✕
            </button>
          </div>
          <div className="sd-body">
            {error ? (
              <div className="sd-empty">{error}</div>
            ) : !view ? (
              <div className="sd-empty">正在读取设定…</div>
            ) : (
              <>
                {tab === 'characters' ? <PeopleTab view={view} profileId={profileId} actions={actions} /> : null}
                {tab === 'locations' ? <LocationsTab view={view} actions={actions} /> : null}
                {tab === 'relations' ? <RelationsTab view={view} actions={actions} /> : null}
              </>
            )}
          </div>
          <div className="sd-foot">
            只读：要改条目去「设定」页（顶栏「设定」）。
          </div>
        </>
      ) : null}
    </aside>
  );
}

/** app.js 启动时调一次（flushSync）；容器缺失退化 no-op。 */
export function mountReference(container: HTMLElement | null, deps: { actions: ReferenceActions }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  flushSync(() => root.render(<ReferenceIsland actions={deps.actions} />));
  return root;
}
