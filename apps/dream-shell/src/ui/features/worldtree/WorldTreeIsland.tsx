/**
 * T3 · 世界树岛（§12.2 只读左→右树 + 点节点出时刻面板 + 分岔/回滚最小切片）。
 *
 * 只吃 `worldtree-store` 快照（TreeView / TreeLayout / TreeEdge / MomentView）、发 actions（回注 commands/worldtree.ts）：
 *  - 画布：@xyflow/react 只读（nodesDraggable/Connectable/elementsSelectable 全 false，fitView=false），
 *    坐标来自 usecase layoutTree（dagre 纯函数）；岛只负责画（坐标与渲染分离）；
 *  - 节点卡：进度点 glyph + 编号 N<深度> + beat（≤24 字截断，悬停看全文）+ 分岔数 + 分枝名小标（仅行首）；
 *  - 边：枝内父子实线 + 分岔枝头从母枝分岔点连虚线（fork）；
 *  - 点节点 = 选中（不跳页）；再点/「进入这一刻」= 打开右侧时刻面板（手机底部 sheet）；
 *  - 时刻面板：故事时间 / 世界变化 / 人物 / 物品 / 事件（p_refs 正文段，点「跳到正文」）/ 在这里分岔 / 回到这里；
 *  - 空世界：空态「＋ 起点」；手机：横向滚动只读（外壳 .worldtree-canvas 可横向滑动）。
 *  - spy 三坑照 spike：自写 ResizeObserver（jsdom 无）、节点显式 width/height、数据驱动 handles、nodeTypes 常量放组件外。
 */
import { useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Handle, Position, ReactFlow, Background, Controls, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Button, EmptyState } from '../../kit/react';
import type { BranchListRow } from '@novel/usecase';
import { useWorldtree, type PendingSplitCard, type WorldTreeSnapshot } from './worldtree-store';

export interface WorldTreeActions {
  pickNode(id: string): void;
  enterNode(id: string): void;
  closeMoment(): void;
  switchBranch(branchId: string): void;
  forkAt(nodeId: string): void;
  /** FR-02：分岔三段弹窗（新枝名 / 复制章节 / 节点快照）与复制进度态。 */
  askFork?(nodeId: string): void;
  confirmFork?(nodeId: string, name: string): void;
  cancelFork?(): void;
  /** D9：点折叠提示条展开超 3 枝 / 超 50 节点。 */
  toggleCollapse?(kind: 'branches' | 'nodes'): void;
  askRollback(nodeId: string): void;
  /** T4：看这一刻的地图（打开地图层并叠该节点时刻的 mapDiffs）。 */
  openMap?(nodeId: string): void;
  /** §13.2：节点卡进度点手改四态（planned / writing / landed / skipped）。 */
  setProgress?(nodeId: string, p: string): void;
  /** §12.4 / §13.3：进入这一刻（有段跳主段高亮，没段 → 关树落光标开始写）。 */
  enterMoment?(nodeId: string): void;
  /** S6 分枝管理：世界树 / 分枝列表页内互切。 */
  setPage?(page: 'tree' | 'list'): void;
  /** S6「切到这里」：切当前枝 + 回世界树视图。 */
  switchToBranch?(branchId: string): void;
  /** S6 行操作：重命名 / 改备注（走系统输入弹窗）。 */
  askRenameBranch?(branchId: string): void;
  askNoteBranch?(branchId: string): void;
  /** S6 行操作：归档（保留，可恢复）。 */
  archiveBranch?(branchId: string): void;
  /** S6 行操作：废弃（需确认；当前枝/主线拒绝）。 */
  askDiscard?(branchId: string): void;
  /** S6 行操作：删除空枝（需确认；仅空枝）。 */
  askDeleteBranch?(branchId: string): void;
  /** S6 管理器「+ 新建分枝」。 */
  newBranch?(): void;
  /** FR-04：删节点二选一 + 待分节点占位卡四选一。 */
  askDeleteNode?(nodeId: string): void;
  confirmDeleteNode?(nodeId: string, mode: 'A' | 'B'): void;
  closeDeleteNodeDialog?(): void;
  openPendingPanel?(cardId: string): void;
  closePendingPanel?(): void;
  resolvePending?(cardId: string, action: 'manual' | 'all-prev' | 'ai-one' | 'ai-two', beat?: string): void;
  /** FR-05：点节点卡章 chip 打开该章 / 在此节点下新建章。 */
  openChapterDoc?(docId: string): void;
  addChapterToNode?(nodeId: string): void;
  createRoot(): void;
  /** FR-03 / D11：从已有章节建节点并绑定（启用世界树）。 */
  enableFromChapters?(): void;
  jumpToPara(paraId: string): void;
  close(): void;
  refresh(): void;
}

/* ================= 节点卡（nodeTypes 常量放组件外：避免每次渲染重建） ================= */

interface WTNodeData {
  id: string;
  branchId: string;
  label: string;
  beat: string;
  glyph: string;
  progressLabel: string;
  progress: string;
  tier: string;
  children: number;
  isCurrent: boolean;
  isSelected: boolean;
  isPointer: boolean;
  rowHead: boolean;
  branchName: string;
  isFork: boolean;
  dimmed: boolean;
  refCount: number;
  /** §12.3 快照摘要：人数 / 物品 / 地点 + hover 的 stateDelta 前 2 条。 */
  people: number;
  items: number;
  places: number;
  deltas: string[];
  /** FR-05：绑定章节 chip（只读投影）。 */
  chapters: Array<{ id: string; title: string }>;
  onSetProgress?: (id: string, p: string) => void;
  onOpenChapter?: (docId: string) => void;
  onAddChapter?: (nodeId: string) => void;
  [key: string]: unknown;
}

const PROGRESS_OPTIONS: Array<{ p: string; glyph: string; label: string }> = [
  { p: 'planned', glyph: '○', label: '计划中' },
  { p: 'writing', glyph: '◐', label: '写作中' },
  { p: 'landed', glyph: '●', label: '已落地' },
  { p: 'skipped', glyph: '◇', label: '已忽略' },
];

function WorldTreeNode({ data }: NodeProps) {
  const d = data as unknown as WTNodeData;
  const [progOpen, setProgOpen] = useState(false);
  const canSet = typeof d.onSetProgress === 'function';
  const cls = [
    'wt-node',
    'prog-' + d.progress,
    d.isSelected ? 'is-selected' : '',
    d.isCurrent ? 'is-current' : '',
    d.tier === 'minor' ? 'is-minor' : 'is-major',
    d.dimmed ? 'is-dimmed' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={cls} data-testid="wtNode" data-node-id={d.id} data-branch={d.branchId} data-progress={d.progress}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      {d.rowHead ? (
        <span className="wt-branch-tag" data-testid="wtBranchTag">
          {d.branchName}
          {d.isFork ? <i className="wt-fork-badge">分岔</i> : null}
        </span>
      ) : null}
      <div className="wt-node-line">
        {canSet ? (
          <button
            type="button"
            className="wt-glyph-btn"
            data-testid="wtProgBtn"
            aria-label={`进度：${d.progressLabel}（点击改）`}
            aria-haspopup="menu"
            title="点一下改进度（计划中 / 写作中 / 已落地 / 已忽略）"
            onClick={(e) => {
              e.stopPropagation();
              setProgOpen((v) => !v);
            }}
          >
            {d.glyph}
          </button>
        ) : (
          <span className="wt-glyph" aria-label={d.progressLabel}>
            {d.glyph}
          </span>
        )}
        <span className="wt-label">{d.label}</span>
        <span className="wt-meta" data-testid="wtMeta" title={`快照：${d.people} 人 · ${d.items} 物 · ${d.places} 地点`}>
          {d.people}人
        </span>
        {d.isPointer ? (
          <span className="wt-ptr" aria-label="当前指针">
            ⌖
          </span>
        ) : null}
        {d.children > 1 ? (
          <span className="wt-kids" aria-label={`分岔 ${d.children}`}>
            ⑂{d.children}
          </span>
        ) : null}
      </div>
      <div className="wt-beat" title={d.beat}>
        {d.beat}
      </div>
      {d.chapters && d.chapters.length > 0 ? (
        <div className="wt-chips" data-testid="wtNodeChips">
          {d.chapters.slice(0, 2).map((c) => (
            <button
              key={c.id}
              type="button"
              className="wt-chip"
              data-chip-doc={c.id}
              title={c.title}
              onClick={(e) => { e.stopPropagation(); d.onOpenChapter && d.onOpenChapter(c.id); }}
            >
              {c.title}
            </button>
          ))}
          {d.chapters.length > 2 ? <span className="wt-chip-more">+{d.chapters.length - 2}</span> : null}
          {d.onAddChapter ? (
            <button
              type="button"
              className="wt-chip-add"
              data-testid="wtChipAdd"
              title="在此节点下新建章"
              onClick={(e) => { e.stopPropagation(); d.onAddChapter!(d.id); }}
            >
              ＋ 章
            </button>
          ) : null}
        </div>
      ) : null}
      {progOpen && canSet ? (
        <div
          className="wt-prog-pop"
          data-testid="wtProgPop"
          role="menu"
          aria-label="改进度"
          onClick={(e) => e.stopPropagation()}
        >
          {PROGRESS_OPTIONS.map((o) => (
            <button
              key={o.p}
              type="button"
              className={'wt-prog-opt' + (o.p === d.progress ? ' on' : '')}
              data-testid="wtProgOpt"
              data-progress-value={o.p}
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                setProgOpen(false);
                d.onSetProgress!(d.id, o.p);
              }}
            >
              {o.glyph} {o.label}
            </button>
          ))}
        </div>
      ) : null}
      {d.deltas.length > 0 ? (
        <div className="wt-hover" data-testid="wtDelta" aria-label="这一刻的世界变化">
          {d.deltas.map((t, i) => (
            <span key={i} className="wt-hover-line">
              {t}
            </span>
          ))}
        </div>
      ) : null}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

/** FR-04：待分节点虚拟占位卡（不落库，由 pendingSplit 章节反查）。 */
function PendingCardNode({ data }: NodeProps) {
  const card = (data as unknown as { card: PendingSplitCard; onOpen?: (id: string) => void }).card;
  const onOpen = (data as unknown as { onOpen?: (id: string) => void }).onOpen;
  return (
    <div className="wt-pending-card" data-testid="wtPendingCard" data-card-id={card.id}>
      <span className="wt-pending-title">◇ 待分节点</span>
      <span className="wt-pending-meta">{card.count} 章 · 约 {card.words} 字 · 待归属</span>
      <button type="button" className="wt-pending-open" onClick={(e) => { e.stopPropagation(); onOpen && onOpen(card.id); }}>
        重新分节点 →
      </button>
    </div>
  );
}

const NODE_TYPES = { wt: WorldTreeNode };
const FLOW_NODE_TYPES = { ...NODE_TYPES, wtPending: PendingCardNode };

/* ================= 快照 → xyflow 元素（纯投影） ================= */

export function buildFlowElements(
  snap: WorldTreeSnapshot,
  onSetProgress?: (id: string, p: string) => void,
  onOpenPending?: (id: string) => void,
  onOpenChapter?: (docId: string) => void,
  onAddChapter?: (nodeId: string) => void,
): { nodes: Node[]; edges: Edge[] } {
  const layout = snap.layout;
  const view = snap.view;
  if (!layout || !view) return { nodes: [], edges: [] };
  const rowByBranch = new Map(view.rows.map((r) => [r.branchId, r]));
  const cellByNode = new Map<string, { glyph: string; progressLabel: string; progress: string; tier: string; children: number; isCurrent: boolean; beat: string; refCount: number; label: string }>();
  for (const r of view.rows) {
    for (const c of r.nodes) {
      cellByNode.set(c.id, {
        glyph: c.glyph,
        progressLabel: c.progressLabel,
        progress: c.progress,
        tier: c.tier,
        children: c.children,
        isCurrent: c.isCurrent,
        beat: c.beat,
        refCount: c.refCount,
        label: c.label,
      });
    }
  }
  // 枝头 = 该行第一个 nodes 里的第一个 node（无父节点的枝内根）
  const headByBranch = new Map<string, string>();
  for (const r of view.rows) {
    const rootCell = r.nodes.find((n) => !n.parentId || !r.nodes.some((x) => x.id === n.parentId)) ?? r.nodes[0];
    if (rootCell) headByBranch.set(r.branchId, rootCell.id);
  }
  const nodes: Node[] = layout.nodes.map((p) => {
    const c = cellByNode.get(p.id);
    const row = rowByBranch.get(p.branchId);
    const d: WTNodeData = {
      id: p.id,
      branchId: p.branchId,
      label: c?.label ?? p.label,
      beat: c?.beat ?? '',
      glyph: c?.glyph ?? '○',
      progressLabel: c?.progressLabel ?? '计划中',
      progress: c?.progress ?? 'planned',
      tier: c?.tier ?? 'major',
      children: c?.children ?? 0,
      isCurrent: !!c?.isCurrent,
      isSelected: snap.selectedId === p.id,
      isPointer: snap.pointerId === p.id,
      rowHead: headByBranch.get(p.branchId) === p.id,
      branchName: row?.name ?? '',
      isFork: !!row?.isFork,
      dimmed: !!row?.dimmed,
      refCount: c?.refCount ?? 0,
      people: snap.digests?.[p.id]?.people ?? 0,
      items: snap.digests?.[p.id]?.items ?? 0,
      places: snap.digests?.[p.id]?.places ?? 0,
      deltas: snap.digests?.[p.id]?.deltas ?? [],
      chapters: snap.nodeChapters?.[p.id] || [],
    };
    if (onSetProgress) d.onSetProgress = onSetProgress;
    if (onOpenChapter) d.onOpenChapter = onOpenChapter;
    if (onAddChapter) d.onAddChapter = onAddChapter;
    return {
      id: p.id,
      type: 'wt',
      position: { x: p.x, y: p.y },
      width: p.w,
      height: p.h,
      data: d,
      selectable: false,
      draggable: false,
      connectable: false,
      // 数据驱动句柄：jsdom 量不到 offsetWidth → 不给 handles 边会静默不画（spike 坑 2）
      handles: [
        { id: 'in', type: 'target', position: Position.Left, x: 0, y: p.h / 2 - 6, width: 12, height: 12 },
        { id: 'out', type: 'source', position: Position.Right, x: p.w - 12, y: p.h / 2 - 6, width: 12, height: 12 },
      ],
    };
  });
  // FR-04：虚拟待分节点占位卡挂在父节点下方（枝顶则挂在该枝第一个节点上方）
  for (const card of snap.pendingCards || []) {
    const parent = card.parentId ? layout.nodes.find((p) => p.id === card.parentId) : null;
    const branchHead = layout.nodes.find((p) => p.branchId === card.branchId);
    const x = parent ? parent.x : (branchHead ? branchHead.x : 16);
    const y = parent ? parent.y + parent.h + 14 : (branchHead ? Math.max(0, branchHead.y - 76) : 16);
    nodes.push({
      id: card.id,
      type: 'wtPending',
      position: { x, y },
      width: 168,
      height: 58,
      data: { card, onOpen: onOpenPending },
      selectable: false,
      draggable: false,
      connectable: false,
    });
  }
  const edges: Edge[] = snap.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    className: e.fork ? 'wt-edge wt-edge-fork' : 'wt-edge',
    animated: false,
    focusable: false,
    selectable: false,
  }));
  return { nodes, edges };
}

/* ================= 时刻面板（§12.4） ================= */

function MomentPanel({ snap, actions }: { snap: WorldTreeSnapshot; actions: WorldTreeActions }) {
  const view = snap.view;
  const moment = snap.moment;
  if (!snap.detailOpen || !moment) return null;
  let branchName = '';
  if (view) {
    const row = view.rows.find((r) => r.branchId === moment.branchId);
    branchName = row?.name ?? '';
  }
  return (
    <aside className="wt-moment" data-testid="wtMoment" aria-label="时刻地图">
      <header className="wt-moment-head">
        <div className="wt-moment-title">
          <b>{moment.label}</b>
          <span className="wt-moment-beat">{moment.beat || '—'}</span>
        </div>
        <span className="wt-moment-time" data-testid="wtMomentTime">
          故事时间 N{moment.storyTime}
          {branchName ? ` · ${branchName}` : ''}
        </span>
        <button type="button" className="wt-moment-close" aria-label="关闭时刻面板" onClick={() => actions.closeMoment()}>
          ✕
        </button>
      </header>
      <div className="wt-moment-body">
        <section className="wt-sec">
          <h4>世界变化</h4>
          {moment.changes.length === 0 ? (
            <p className="wt-none">这一刻没有世界变化。</p>
          ) : (
            <ul className="wt-changes" data-testid="wtChanges">
              {moment.changes.map((c, i) => (
                <li key={c.entityId + ':' + c.attribute + ':' + i} data-change={c.entityId + ':' + c.attribute}>
                  {c.summary}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="wt-sec">
          <h4>人物</h4>
          {moment.people.length === 0 ? (
            <p className="wt-none">此刻没有人物记录。</p>
          ) : (
            <ul className="wt-people" data-testid="wtPeople">
              {moment.people.map((p) => (
                <li key={p.id} data-person={p.id}>
                  <b>{p.name}</b>
                  <span>{p.where || '位置未记录'}</span>
                  {p.role ? <i>{p.role}</i> : null}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="wt-sec">
          <h4>物品</h4>
          {moment.items.length === 0 ? (
            <p className="wt-none">此刻没有物品记录。</p>
          ) : (
            <ul className="wt-items" data-testid="wtItems">
              {moment.items.map((it) => (
                <li key={it.id} data-item={it.id}>
                  <b>{it.name}</b>
                  <span>{it.note || '—'}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="wt-sec">
          <h4>事件</h4>
          {moment.paras.length === 0 ? (
            <p className="wt-none">这几段还没写。点「进入这一刻」或「从这一刻开始写」。</p>
          ) : (
            <ul className="wt-paras" data-testid="wtParas">
              {moment.paras.map((p) => (
                <li key={p.id} data-para={p.id} data-main={p.main ? '1' : '0'}>
                  <button
                    type="button"
                    className="wt-para-btn"
                    disabled={p.missing}
                    title={p.excerpt}
                    onClick={() => actions.jumpToPara(p.id)}
                  >
                    <span className="wt-para-idx">{p.main ? '主段' : `第 ${p.index + 1} 段`}</span>
                    <span className="wt-para-txt">{p.excerpt}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <footer className="wt-moment-foot">
        {actions.openMap ? (
          <Button variant="ghost" data-testid="wtMapBtn" onClick={() => actions.openMap!(moment.nodeId)}>
            看地图
          </Button>
        ) : null}
        {actions.enterMoment ? (
          <Button variant="ghost" data-testid="wtEnterBtn" onClick={() => actions.enterMoment!(moment.nodeId)}>
            {moment.paras.some((p) => !!p.id && !p.missing) ? '进入这一刻' : '从这一刻开始写'}
          </Button>
        ) : null}
        <Button variant="ghost" data-testid="wtForkBtn" onClick={() => (actions.askFork || actions.forkAt)(moment.nodeId)}>
          在这里分岔
        </Button>
        <Button variant="ghost" data-testid="wtRollbackBtn" onClick={() => actions.askRollback(moment.nodeId)}>
          回到这里
        </Button>
        {actions.askDeleteNode ? (
          <Button variant="ghost" danger data-testid="wtDeleteNodeBtn" onClick={() => actions.askDeleteNode!(moment.nodeId)}>
            删除节点
          </Button>
        ) : null}
      </footer>
    </aside>
  );
}

/* ================= S6 分枝管理列表（与世界树同源，按分枝排） ================= */

const STATUS_GLYPH: Record<string, string> = { active: '○', archived: '◇', discarded: '×' };

function BranchRowItem({ row, actions, expanded, onToggle }: { row: BranchListRow; actions: WorldTreeActions; expanded: boolean; onToggle: (id: string) => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const statusGlyph = row.isCurrent ? '●' : STATUS_GLYPH[row.status] || '○';
  const statusWord = row.isCurrent ? '当前' : row.status === 'archived' ? '归档' : row.status === 'discarded' ? '废弃' : '在用';
  const closeMenu = () => setMenuOpen(false);
  const run = (fn?: () => void) => {
    setMenuOpen(false);
    if (fn) fn();
  };
  return (
    <div
      className={'wt-brow' + (row.isCurrent ? ' is-current' : '') + (row.status !== 'active' ? ' is-' + row.status : '')}
      data-testid="wtBranchRow"
      data-branch-id={row.branchId}
      data-status={row.status}
      data-current={row.isCurrent ? '1' : '0'}
    >
      <div className="wt-brow-main">
        <span className={'wt-brow-dot st-' + row.status} aria-label={statusWord} title={statusWord}>
          {statusGlyph}
        </span>
        <div className="wt-brow-title">
          <div className="wt-brow-name-line">
            <span className="wt-brow-name" data-testid="wtBranchName">
              {row.displayName}
            </span>
            {row.newWorld ? (
              <i className="wt-newworld-badge" data-testid="wtNewWorldBadge" title="这条分枝带设定差异">
                新世界
              </i>
            ) : null}
            {row.isFork ? <i className="wt-fork-badge">分岔</i> : null}
            {row.isMain ? <i className="wt-main-badge">主线</i> : null}
            {row.status === 'archived' ? <i className="wt-st-badge">归档</i> : null}
            {row.status === 'discarded' ? <i className="wt-st-badge">废弃</i> : null}
          </div>
          <div className="wt-brow-note" data-testid="wtBranchNote">
            {row.note || (row.isEmpty ? '空分枝（还没有节点）' : row.forkLabel ? `从 ${row.forkLabel} 分岔` : '—')}
          </div>
        </div>
        <div className="wt-brow-meta">
          <span className="wt-brow-cnt" data-testid="wtBranchCount">
            {row.nodeCount} 个节点
          </span>
          {row.updatedLabel ? (
            <span className="wt-brow-time" data-testid="wtBranchTime">
              {row.updatedLabel}
            </span>
          ) : null}
          {row.nodeCount > 0 ? (
            <button
              type="button"
              className="wt-brow-exp"
              data-testid="wtBranchExpand"
              aria-expanded={expanded}
              onClick={() => onToggle(row.branchId)}
            >
              {expanded ? '收起' : row.firstLabel ? `${row.firstLabel}–${row.lastLabel}` : '展开'}
            </button>
          ) : null}
        </div>
        <button
          type="button"
          className="wt-brow-more"
          data-testid="wtBranchMore"
          aria-label={`分枝「${row.displayName}」的操作`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
        >
          ⋯
        </button>
      </div>
      {menuOpen ? (
        <div
          className="wt-brow-menu"
          data-testid="wtBranchMenu"
          role="menu"
          aria-label={`分枝「${row.displayName}」的操作`}
          onKeyDown={(e) => {
            if (e.key === 'Escape') closeMenu();
          }}
        >
          <button
            type="button"
            className="wt-brow-menu-item"
            role="menuitem"
            data-testid="wtBranchSwitch"
            onClick={() => run(() => (actions.switchToBranch ? actions.switchToBranch(row.branchId) : actions.switchBranch(row.branchId)))}
          >
            ↪ 切到这里
          </button>
          <button
            type="button"
            className="wt-brow-menu-item"
            role="menuitem"
            data-testid="wtBranchRename"
            onClick={() => run(() => actions.askRenameBranch && actions.askRenameBranch(row.branchId))}
          >
            ✎ 重命名
          </button>
          <button
            type="button"
            className="wt-brow-menu-item"
            role="menuitem"
            data-testid="wtBranchNoteBtn"
            onClick={() => run(() => actions.askNoteBranch && actions.askNoteBranch(row.branchId))}
          >
            ✎ 改备注
          </button>
          {!row.isMain ? (
            <button
              type="button"
              className="wt-brow-menu-item"
              role="menuitem"
              data-testid="wtBranchArchive"
              onClick={() => run(() => actions.archiveBranch && actions.archiveBranch(row.branchId))}
            >
              {row.status === 'archived' ? '↺ 恢复' : '⊘ 归档'}
            </button>
          ) : null}
          {!row.isMain ? (
            <button
              type="button"
              className="wt-brow-menu-item"
              role="menuitem"
              data-testid="wtBranchDiscard"
              onClick={() => run(() => actions.askDiscard && actions.askDiscard(row.branchId))}
            >
              {row.status === 'discarded' ? '↺ 恢复' : '× 废弃'}
            </button>
          ) : null}
          {!row.isMain ? <div className="wt-brow-menu-sep" role="separator" /> : null}
          {!row.isMain ? (
            <button
              type="button"
              className="wt-brow-menu-item is-danger"
              role="menuitem"
              data-testid="wtBranchDelete"
              onClick={() => run(() => actions.askDeleteBranch && actions.askDeleteBranch(row.branchId))}
            >
              ⌫ 删除
            </button>
          ) : null}
        </div>
      ) : null}
      {expanded && row.nodes.length > 0 ? (
        <div className="wt-brow-nodes" data-testid="wtBranchNodes">
          {row.nodes.map((c) => (
            <span key={c.id} className={'wt-brow-node' + (c.label === row.firstLabel ? ' is-head' : '')} data-node-id={c.id}>
              <i>{c.glyph}</i>
              {c.label}
              <em>{c.beat}</em>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function BranchListPanel({ snap, actions }: { snap: WorldTreeSnapshot; actions: WorldTreeActions }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const list = snap.branchList;
  if (!list || list.rows.length === 0) {
    return (
      <div className="wt-list-empty" data-testid="wtListEmpty">
        <EmptyState title="还没有分岔" desc="在任意一段的末尾点「在这里分岔」，就能看看另一条时间线怎么走。" />
        <Button data-testid="wtListNewBtn" onClick={() => actions.newBranch && actions.newBranch()}>
          ＋ 新建分枝
        </Button>
        <Button variant="ghost" data-testid="wtListWriteBtn" onClick={() => actions.close()}>
          去写第一段 →
        </Button>
      </div>
    );
  }
  const toggle = (id: string) => setExpanded((m) => ({ ...m, [id]: !m[id] }));
  return (
    <div className="wt-list" data-testid="wtList">
      <div className="wt-list-bar">
        <span className="wt-list-stats" data-testid="wtListStats">
          共 {list.rows.length} 条 · {list.activeCount} 在用{list.archivedCount ? ` · ${list.archivedCount} 归档` : ''}
          {list.discardedCount ? ` · ${list.discardedCount} 废弃` : ''}
        </span>
        <Button variant="ghost" data-testid="wtNewBranchBtn" onClick={() => actions.newBranch && actions.newBranch()}>
          ＋ 新建分枝
        </Button>
      </div>
      <div className="wt-list-rows" data-testid="wtListRows">
        {list.rows.map((r) => (
          <BranchRowItem key={r.branchId} row={r} actions={actions} expanded={!!expanded[r.branchId]} onToggle={toggle} />
        ))}
      </div>
    </div>
  );
}

/* ================= FR-04 三段删节点弹窗 / 待分节点四选一面板 ================= */

/** FR-02：分岔弹窗固定三段（新枝名 / 复制章节 / 节点），复制 >300ms 显示「正在复制…」并禁确认。 */
export function ForkDialog({ snap, actions }: { snap: WorldTreeSnapshot; actions: WorldTreeActions }) {
  const d = snap.forkDialog;
  const [name, setName] = useState(d ? d.defaultName : '');
  useEffect(() => {
    if (d) setName(d.defaultName);
  }, [d?.nodeId, d?.defaultName]);
  if (!d) return null;
  return (
    <div className="wt-modal-mask" data-testid="wtForkDialog" role="dialog" aria-label="在这里分岔">
      <div className="wt-modal">
        <h3>在这里分岔</h3>
        <div className="wt-del-sec">
          <b>新枝名</b>
          <input
            type="text"
            className="wt-fork-name"
            data-testid="wtForkName"
            value={name}
            disabled={d.copying}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="wt-del-sec">
          <b>复制章节（{d.chapterCount} 章 · 约 {d.chapterWords} 字）</b>
          {d.chapters.length ? (
            <ul>{d.chapters.map((c) => <li key={c.id}>{c.title}（{c.words} 字）</li>)}</ul>
          ) : (
            <p>没有绑定章节，将建一条空枝。</p>
          )}
        </div>
        <div className="wt-del-sec">
          <b>节点</b>
          <p>复制 {d.fromLabel}–{d.nodeLabel} 的快照作为起点</p>
        </div>
        {d.copying ? <p className="wt-fork-copying" data-testid="wtForkCopying">正在复制…</p> : null}
        <div className="wt-del-acts">
          <Button variant="ghost" disabled={d.copying} data-testid="wtForkCancel" onClick={() => actions.cancelFork && actions.cancelFork()}>
            取消
          </Button>
          <Button
            disabled={d.copying}
            data-testid="wtForkConfirm"
            onClick={() => actions.confirmFork && actions.confirmFork(d.nodeId, name.trim() || d.defaultName)}
          >
            {d.copying ? '正在复制…' : '确认分岔'}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function DeleteNodeDialog({ snap, actions }: { snap: WorldTreeSnapshot; actions: WorldTreeActions }) {
  const d = snap.deleteNodeDialog;
  if (!d) return null;
  return (
    <div className="wt-modal-mask" data-testid="wtDeleteNodeDialog" role="dialog" aria-label="删除节点">
      <div className="wt-modal">
        <h3>删除节点「{d.nodeLabel}」？</h3>
        <div className="wt-del-sec">
          <b>将删的节点</b>
          <p>{d.nodeLabel}（{d.branchName}）</p>
        </div>
        <div className="wt-del-sec">
          <b>它挂着的章</b>
          <p>{d.chapterCount} 章 · 约 {d.chapterWords} 字</p>
          <ul>{d.chapters.map((c) => <li key={c.id}>{c.title}（{c.words} 字）</li>)}</ul>
        </div>
        <div className="wt-del-sec">
          <b>不受影响</b>
          <p>同枝其它节点快照、其它枝都不动；子节点（{d.childCount} 个）会自动上挂一级。</p>
        </div>
        <div className="wt-del-acts">
          <Button variant="ghost" onClick={() => actions.closeDeleteNodeDialog && actions.closeDeleteNodeDialog()}>取消</Button>
          <Button variant="ghost" danger data-testid="wtDelWithChapters" onClick={() => actions.confirmDeleteNode && actions.confirmDeleteNode(d.nodeId, 'A')}>
            A 连章节一起删
          </Button>
          <Button data-testid="wtDelReparent" onClick={() => actions.confirmDeleteNode && actions.confirmDeleteNode(d.nodeId, 'B')}>
            B 重新分节点（推荐）
          </Button>
        </div>
        <p className="wt-del-tip">A：章节进回收站，可恢复；节点不可恢复。B：章节改绑父节点并待归属。</p>
      </div>
    </div>
  );
}

export function PendingPanel({ snap, actions }: { snap: WorldTreeSnapshot; actions: WorldTreeActions }) {
  const card = snap.pendingCards.find((c) => c.id === snap.pendingPanel);
  const [beat, setBeat] = useState('');
  const [manual, setManual] = useState(false);
  if (!card) return null;
  return (
    <div className="wt-modal-mask" data-testid="wtPendingPanel" role="dialog" aria-label="重新分节点">
      <div className="wt-modal">
        <h3>重新分节点</h3>
        <p className="wt-del-tip">{card.count} 章 · 约 {card.words} 字 · 待归属</p>
        <ul className="wt-pending-titles">{card.chapterTitles.map((t, i) => <li key={i}>{t}</li>)}</ul>
        <div className="wt-del-acts">
          <Button variant="ghost" data-testid="wtPendingAllPrev" onClick={() => actions.resolvePending && actions.resolvePending(card.id, 'all-prev')}>
            全部归到上一个节点
          </Button>
          <Button variant="ghost" data-testid="wtPendingAiOne" onClick={() => { setManual(true); actions.resolvePending && actions.resolvePending(card.id, 'ai-one'); }}>
            AI 归纳 1 个
          </Button>
          <Button variant="ghost" data-testid="wtPendingAiTwo" onClick={() => { setManual(true); actions.resolvePending && actions.resolvePending(card.id, 'ai-two'); }}>
            AI 拆成 2 个
          </Button>
          <Button data-testid="wtPendingManual" onClick={() => { setManual(true); setBeat(''); }}>
            我自己手写
          </Button>
        </div>
        {manual ? (
          <div className="wt-pending-manual">
            <input
              type="text"
              value={beat}
              data-testid="wtPendingBeat"
              placeholder="写一句「会发生什么」（beat）"
              onChange={(e) => setBeat(e.target.value)}
            />
            <Button data-testid="wtPendingManualOk" onClick={() => actions.resolvePending && actions.resolvePending(card.id, 'manual', beat)}>
              建节点并绑定
            </Button>
          </div>
        ) : null}
        <div className="wt-del-acts">
          <Button variant="ghost" onClick={() => actions.closePendingPanel && actions.closePendingPanel()}>关闭</Button>
        </div>
      </div>
    </div>
  );
}

/* ================= 岛 ================= */

export function WorldTreeIsland({ actions }: { actions: WorldTreeActions }) {
  const snap = useWorldtree((s) => s);
  const { nodes, edges } = buildFlowElements(
    snap, actions.setProgress, actions.openPendingPanel, actions.openChapterDoc, actions.addChapterToNode,
  );
  const page = snap.page === 'list' ? 'list' : 'tree';
  // D9：画板高固定 360、宽 = 列数 × 224（至少 3 列），超宽横向滚动
  const maxCol = snap.layout && snap.layout.nodes.length
    ? Math.max(3, ...snap.layout.nodes.map((n) => n.col + 1))
    : 3;
  const boardWidth = maxCol * 224;

  if (snap.error) {
    return (
      <section className="worldtree-layer" id="worldtreeLayer" aria-label="世界树">
        <div className="wt-state" data-testid="wtError">
          <p>{snap.error}</p>
          <Button variant="ghost" onClick={() => actions.refresh()}>
            重试
          </Button>
        </div>
      </section>
    );
  }

  const view = snap.view;
  // 没有任何节点就算空世界（哪怕已有空分枝）：「＋ 起点」不能被空枝行顶掉
  const empty = !snap.loading && !!view && view.totalNodes === 0;

  return (
    <section className="worldtree-layer" id="worldtreeLayer" aria-label="世界树" data-page={page}>
      <header className="wt-head">
        <div className="wt-title">
          <b>{page === 'list' ? '分枝' : '世界树'}</b>
          <span data-testid="wtStats">
            {page === 'list'
              ? snap.branchList
                ? `共 ${snap.branchList.rows.length} 条分枝`
                : '—'
              : view
                ? `${view.totalNodes} 个节点 · ${view.landed} 已落地 · ${view.forks} 条分岔`
                : '—'}
          </span>
        </div>
        <div className="wt-head-act">
          <div className="wt-pageseg" role="tablist" aria-label="世界树视图">
            <button
              type="button"
              role="tab"
              className={'wt-page-tab' + (page === 'tree' ? ' on' : '')}
              data-testid="wtPageTree"
              aria-selected={page === 'tree'}
              onClick={() => actions.setPage && actions.setPage('tree')}
            >
              世界树
            </button>
            <button
              type="button"
              role="tab"
              className={'wt-page-tab' + (page === 'list' ? ' on' : '')}
              data-testid="wtPageList"
              aria-selected={page === 'list'}
              onClick={() => actions.setPage && actions.setPage('list')}
            >
              分枝列表
            </button>
          </div>
          <Button variant="ghost" data-testid="wtRefreshBtn" onClick={() => actions.refresh()}>
            刷新
          </Button>
          <Button variant="ghost" data-testid="wtCloseBtn" onClick={() => actions.close()}>
            ← 编辑
          </Button>
        </div>
      </header>
      {snap.softHint && snap.softHint.unbound > 0 && actions.enableFromChapters ? (
        <div className="wt-soft-hint" data-testid="wtSoftHint">
          <span>{snap.softHint.unbound} 章未挂节点</span>
          <button type="button" onClick={() => actions.enableFromChapters && actions.enableFromChapters()}>
            从章建节点
          </button>
        </div>
      ) : null}
      {page === 'list' ? (
        snap.loading && !snap.branchList ? (
          <div className="wt-state" data-testid="wtLoading">
            <p>正在读取世界树…</p>
          </div>
        ) : (
          <BranchListPanel snap={snap} actions={actions} />
        )
      ) : snap.loading && !view ? (
        <div className="wt-state" data-testid="wtLoading">
          <p>正在读取世界树…</p>
        </div>
      ) : empty ? (
        <div className="wt-empty" data-testid="wtEmpty">
          <EmptyState
            title="这本书还没有世界树"
            desc={
              view && view.rows.length > 0
                ? '已有分枝但还没有节点。点「＋ 起点」建第一个节点，或去「分枝列表」从空枝开始写。'
                : '世界里只有起点。点一下，从「起点」开始长树。'
            }
          />
          <Button data-testid="wtCreateRootBtn" onClick={() => actions.createRoot()}>
            ＋ 起点
          </Button>
        </div>
      ) : (
        <div className="wt-body">
          <div className="wt-canvas" data-testid="wtCanvas">
            <div className="wt-flow" data-testid="wtFlowBoard" style={{ width: boardWidth, height: 360 }}>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={FLOW_NODE_TYPES}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable={false}
              nodesFocusable={false}
              edgesFocusable={false}
              fitView={false}
              minZoom={0.25}
              maxZoom={2}
              proOptions={{ hideAttribution: true }}
              onNodeClick={(_e, node) => actions.pickNode(node.id)}
              onNodeDoubleClick={(_e, node) => actions.enterNode(node.id)}
              onPaneClick={() => actions.pickNode('')}
            >
              <Background gap={18} />
              <Controls showInteractive={false} />
            </ReactFlow>
            </div>
          </div>
          {snap.view ? (
            <div className="wt-branches" data-testid="wtBranches">
              {snap.view.rows.map((r) => (
                <button
                  key={r.branchId}
                  type="button"
                  className={'wt-branch-row' + (r.branchId === snap.activeBranchId ? ' on' : '') + (r.dimmed ? ' is-dimmed' : '')}
                  data-branch-row={r.branchId}
                  data-status={r.status}
                  aria-pressed={r.branchId === snap.activeBranchId}
                  title={r.dimmed ? `${r.name}（${r.status === 'archived' ? '归档' : '废弃'}）` : r.name}
                  onClick={() => actions.switchBranch(r.branchId)}
                >
                  <span className="wt-branch-row-name">{r.name}</span>
                  {r.status !== 'active' ? <i className="wt-st-badge">{r.status === 'archived' ? '归档' : '废弃'}</i> : null}
                  <span className="wt-branch-cnt">{r.nodes.length}</span>
                </button>
              ))}
            </div>
          ) : null}
          <MomentPanel snap={snap} actions={actions} />
        </div>
      )}
      {snap.collapsed && (snap.collapsed.branches > 0 || snap.collapsed.nodes > 0) ? (
        <div className="wt-collapse-bar" data-testid="wtCollapseBar">
          {snap.collapsed.branches > 0 ? (
            <button type="button" data-testid="wtExpandBranches" onClick={() => actions.toggleCollapse && actions.toggleCollapse('branches')}>
              还有 {snap.collapsed.branches} 条分枝已折叠 · 点开展开
            </button>
          ) : null}
          {snap.collapsed.nodes > 0 ? (
            <button type="button" data-testid="wtExpandNodes" onClick={() => actions.toggleCollapse && actions.toggleCollapse('nodes')}>
              还有 {snap.collapsed.nodes} 个节点已折叠 · 点开展开
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="wt-legend">
        <span>● 已落地</span>
        <span>◐ 写作中</span>
        <span>○ 计划中</span>
        <span>◇ 已忽略</span>
        <span className="wt-legend-tip">只读：拖空白平移 · 滚轮缩放 · 点节点看这一刻</span>
      </div>
      <ForkDialog snap={snap} actions={actions} />
      <DeleteNodeDialog snap={snap} actions={actions} />
      <PendingPanel snap={snap} actions={actions} />
    </section>
  );
}

/** app.js 启动时调一次（flushSync）；容器缺失退化 no-op。 */
export function mountWorldtree(container: HTMLElement | null, deps: { actions: WorldTreeActions }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  flushSync(() => root.render(<WorldTreeIsland actions={deps.actions} />));
  return root;
}
