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
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Handle, Position, ReactFlow, Background, Controls, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Button, EmptyState } from '../../kit/react';
import { useWorldtree, type WorldTreeSnapshot } from './worldtree-store';

export interface WorldTreeActions {
  pickNode(id: string): void;
  enterNode(id: string): void;
  closeMoment(): void;
  switchBranch(branchId: string): void;
  forkAt(nodeId: string): void;
  askRollback(nodeId: string): void;
  /** T4：看这一刻的地图（打开地图层并叠该节点时刻的 mapDiffs）。 */
  openMap?(nodeId: string): void;
  createRoot(): void;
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
  refCount: number;
  [key: string]: unknown;
}

function WorldTreeNode({ data }: NodeProps) {
  const d = data as unknown as WTNodeData;
  const cls = [
    'wt-node',
    'prog-' + d.progress,
    d.isSelected ? 'is-selected' : '',
    d.isCurrent ? 'is-current' : '',
    d.tier === 'minor' ? 'is-minor' : 'is-major',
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
        <span className="wt-glyph" aria-label={d.progressLabel}>
          {d.glyph}
        </span>
        <span className="wt-label">{d.label}</span>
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
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

const NODE_TYPES = { wt: WorldTreeNode };

/* ================= 快照 → xyflow 元素（纯投影） ================= */

export function buildFlowElements(snap: WorldTreeSnapshot): { nodes: Node[]; edges: Edge[] } {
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
      refCount: c?.refCount ?? 0,
    };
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
        <Button variant="ghost" data-testid="wtForkBtn" onClick={() => actions.forkAt(moment.nodeId)}>
          在这里分岔
        </Button>
        <Button variant="ghost" data-testid="wtRollbackBtn" onClick={() => actions.askRollback(moment.nodeId)}>
          回到这里
        </Button>
      </footer>
    </aside>
  );
}

/* ================= 岛 ================= */

export function WorldTreeIsland({ actions }: { actions: WorldTreeActions }) {
  const snap = useWorldtree((s) => s);
  const { nodes, edges } = buildFlowElements(snap);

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
  const empty = !snap.loading && !!view && view.rows.length === 0;

  return (
    <section className="worldtree-layer" id="worldtreeLayer" aria-label="世界树">
      <header className="wt-head">
        <div className="wt-title">
          <b>世界树</b>
          <span data-testid="wtStats">
            {view ? `${view.totalNodes} 个节点 · ${view.landed} 已落地 · ${view.forks} 条分岔` : '—'}
          </span>
        </div>
        <div className="wt-head-act">
          <Button variant="ghost" data-testid="wtRefreshBtn" onClick={() => actions.refresh()}>
            刷新
          </Button>
          <Button variant="ghost" data-testid="wtCloseBtn" onClick={() => actions.close()}>
            列表
          </Button>
        </div>
      </header>
      {snap.loading && !view ? (
        <div className="wt-state" data-testid="wtLoading">
          <p>正在读取世界树…</p>
        </div>
      ) : empty ? (
        <div className="wt-empty" data-testid="wtEmpty">
          <EmptyState title="这本书还没有世界树" desc="世界里只有起点。点一下，从「起点」开始长树。" />
          <Button data-testid="wtCreateRootBtn" onClick={() => actions.createRoot()}>
            ＋ 起点
          </Button>
        </div>
      ) : (
        <div className="wt-body">
          <div className="wt-canvas" data-testid="wtCanvas">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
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
          {snap.view ? (
            <div className="wt-branches" data-testid="wtBranches">
              {snap.view.rows.map((r) => (
                <button
                  key={r.branchId}
                  type="button"
                  className={'wt-branch-row' + (r.branchId === snap.activeBranchId ? ' on' : '')}
                  data-branch-row={r.branchId}
                  aria-pressed={r.branchId === snap.activeBranchId}
                  onClick={() => actions.switchBranch(r.branchId)}
                >
                  <span>{r.name}</span>
                  <span className="wt-branch-cnt">{r.nodes.length}</span>
                </button>
              ))}
            </div>
          ) : null}
          <MomentPanel snap={snap} actions={actions} />
        </div>
      )}
      <div className="wt-legend">
        <span>● 已落地</span>
        <span>◐ 写作中</span>
        <span>○ 计划中</span>
        <span>◇ 已忽略</span>
        <span className="wt-legend-tip">只读：拖空白平移 · 滚轮缩放 · 点节点看这一刻</span>
      </div>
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
