/**
 * T4 · 世界地图岛（§12.5 自研 SVG 画布：分块 Block + 地点 Place + 人物落位 + 最小版式编辑）。
 *
 * 只吃 `map-store` 快照（MapDef / MapPeopleView / MapIssue[]）、发 actions（回注 commands/map.ts）：
 *  - 画布：SVG（网格 + Block 矩形 + Place 矩形 + 人物标记），viewBox = 图宽高（默认 64×64）；
 *  - 人物标记：at 落点（Place 中心/多人环形）、traveling ◐、unknown ？、absent ○（后三者进名单不落图）；
 *  - 版式编辑（只改 MapDef，不入世界历史）：＋区域 / ＋地点 / 选中后改名称·别名·坐标·占地 / 删除 / 撤销重做；
 *  - 校验问题内联列在底部（哪里错 + 怎么办），并高亮涉及的图元；
 *  - 手机：横向滚动只读浏览视图（canvas 加 min-width）。
 */
import { useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Button, EmptyState, Field } from '../../kit/react';
import { useMapUi, type MapSnapshot } from './map-store';

export interface MapActions {
  select(kind: 'block' | 'place', id: string): void;
  clearSelect(): void;
  addBlock(x: number, y: number, w?: number, h?: number, name?: string): void;
  addPlace(blockId: string, x: number, y: number, w?: number, h?: number, name?: string): void;
  moveBlock(id: string, patch: { x?: number; y?: number; w?: number; h?: number }): void;
  movePlace(id: string, patch: { x?: number; y?: number; w?: number; h?: number; blockId?: string }): void;
  rename(kind: 'block' | 'place', id: string, name: string, aliases?: string[]): void;
  /** v1.2 FR-12 屏 3：改地名弱感知三选（只改图 / 逐条去改 / 一起替换）；缺省退 rename。 */
  renameSmart?(kind: 'block' | 'place', id: string, name: string, aliases?: string[]): void;
  remove(kind: 'block' | 'place', id: string): void;
  undo(): void;
  redo(): void;
  refresh(): void;
  close(): void;
}

const BLOCK_KINDS = ['region', 'building', 'passage', 'water', 'void'] as const;
const BLOCK_KIND_LABEL: Record<string, string> = {
  region: '区域',
  building: '建筑',
  passage: '通道',
  water: '水域',
  void: '虚空',
};
const PLACE_KIND_LABEL: Record<string, string> = { site: '地点', room: '房间', outdoor: '野外' };
const STATE_MARK: Record<string, string> = { traveling: '◐', unknown: '？', absent: '○', none: '·' };

/** 坐标换算：屏幕像素 → 图坐标（用 svg 的 viewBox 与元素宽度；拿不到时按 1:1）。 */
function toMapCoords(svg: SVGSVGElement | null, clientX: number, clientY: number, w: number, h: number): { x: number; y: number } {
  if (!svg) return { x: 0, y: 0 };
  const r = svg.getBoundingClientRect();
  if (!r || r.width <= 0 || r.height <= 0) return { x: 0, y: 0 };
  return { x: ((clientX - r.left) / r.width) * w, y: ((clientY - r.top) / r.height) * h };
}

interface DragState {
  kind: 'block' | 'place';
  id: string;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  ox: number;
  oy: number;
}

function PropPanel({ snap, actions }: { snap: MapSnapshot; actions: MapActions }) {
  const map = snap.map;
  const [name, setName] = useState('');
  const [aliases, setAliases] = useState('');
  const [editingKey, setEditingKey] = useState('');
  if (!map || !snap.selectedId) return null;
  const block = snap.selectedKind === 'block' ? map.blocks.find((b) => b.id === snap.selectedId) : undefined;
  const place = snap.selectedKind === 'place' ? map.places.find((p) => p.id === snap.selectedId) : undefined;
  const hit = block || place;
  if (!hit) return null;
  const key = snap.selectedKind + ':' + hit.id;
  if (editingKey !== key) {
    setEditingKey(key);
    setName(hit.name);
    setAliases(place ? place.aliases.join('，') : '');
  }
  const apply = (): void => {
    const al = snap.selectedKind === 'place' ? aliases.split(/[，,、\s]+/).map((s) => s.trim()).filter(Boolean) : undefined;
    // 地点改名走弱感知三选（正文有提及才弹）；区域名 / 缺省实现退普通 rename
    if (snap.selectedKind === 'place' && typeof actions.renameSmart === 'function') {
      actions.renameSmart('place', hit.id, name, al);
      return;
    }
    actions.rename(snap.selectedKind as 'block' | 'place', hit.id, name, al);
  };
  return (
    <aside className="map-prop" data-testid="mapProp" aria-label="图元属性">
      <h4>{snap.selectedKind === 'block' ? '区域' : '地点'}</h4>
      <Field
        label="名称"
        data-testid="mapNameInput"
        value={name}
        onChange={(e) => setName((e.target as HTMLInputElement).value)}
        onBlur={apply}
      />
      {place ? (
        <Field
          label="别名（逗号分隔，正文匹配用）"
          data-testid="mapAliasesInput"
          value={aliases}
          onChange={(e) => setAliases((e.target as HTMLInputElement).value)}
          onBlur={apply}
        />
      ) : null}
      <div className="map-prop-row">
        <span>
          x {Math.round(hit.x)} · y {Math.round(hit.y)} · {Math.round(hit.w)}×{Math.round(hit.h)}
        </span>
        <span>
          {place
            ? 'kind ' + (PLACE_KIND_LABEL[place.kind] ?? place.kind)
            : 'kind ' + (BLOCK_KIND_LABEL[block!.kind] ?? block!.kind)}
        </span>
      </div>
      {actions ? (
        <div className="map-prop-acts">
          {block
            ? BLOCK_KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  className={'map-kind-btn' + (block.kind === k ? ' on' : '')}
                  onClick={() => actions.rename('block', block.id, block.name)}
                >
                  {BLOCK_KIND_LABEL[k]}
                </button>
              ))
            : null}
          <Button variant="ghost" data-testid="mapDeleteBtn" onClick={() => actions.remove(snap.selectedKind as 'block' | 'place', hit.id)}>
            删除
          </Button>
        </div>
      ) : null}
    </aside>
  );
}

export function MapIsland({ actions }: { actions: MapActions }) {
  const snap = useMapUi((s) => s);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [hint, setHint] = useState('');

  const map = snap.map;

  if (snap.error) {
    return (
      <section className="map-layer" id="mapLayer" aria-label="世界地图">
        <div className="map-state" data-testid="mapError">
          <p>{snap.error}</p>
          <Button variant="ghost" onClick={() => actions.refresh()}>
            重试
          </Button>
        </div>
      </section>
    );
  }

  const people = snap.people;
  const issueIds = new Set<string>();
  for (const it of snap.issues) for (const id of it.ids) issueIds.add(id);
  const blocks = map ? map.blocks : [];
  const places = map ? map.places : [];
  const empty = !snap.loading && !!map && blocks.length === 0 && places.length === 0;

  const onSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>): void => {
    const t = e.target as Element;
    const g = t.closest ? (t.closest('[data-block-id]') as Element | null) : null;
    const p = t.closest ? (t.closest('[data-place-id]') as Element | null) : null;
    if (p && map) {
      const id = p.getAttribute('data-place-id') || '';
      const hit = map.places.find((x) => x.id === id);
      if (hit) {
        actions.select('place', id);
        dragRef.current = {
          kind: 'place',
          id,
          startX: e.clientX,
          startY: e.clientY,
          origX: hit.x,
          origY: hit.y,
          ox: e.clientX,
          oy: e.clientY,
        };
      }
      return;
    }
    if (g && map) {
      const id = g.getAttribute('data-block-id') || '';
      const hit = map.blocks.find((x) => x.id === id);
      if (hit) {
        actions.select('block', id);
        dragRef.current = {
          kind: 'block',
          id,
          startX: e.clientX,
          startY: e.clientY,
          origX: hit.x,
          origY: hit.y,
          ox: e.clientX,
          oy: e.clientY,
        };
      }
      return;
    }
    actions.clearSelect();
  };

  const onSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>): void => {
    const d = dragRef.current;
    if (!d || !map) return;
    const r = svgRef.current ? svgRef.current.getBoundingClientRect() : null;
    if (!r || r.width <= 0) return;
    const scale = map.width / r.width;
    const dx = (e.clientX - d.ox) * scale;
    const dy = (e.clientY - d.oy) * scale;
    const nx = Math.round(d.origX + dx);
    const ny = Math.round(d.origY + dy);
    if (nx === d.startX && ny === d.startY) return;
    if (d.kind === 'block') actions.moveBlock(d.id, { x: nx, y: ny });
    else actions.movePlace(d.id, { x: nx, y: ny });
    d.startX = nx;
    d.startY = ny;
  };

  const onSvgPointerUp = (): void => {
    dragRef.current = null;
  };

  const addBlock = (): void => {
    if (!map) return;
    // 找一个空位（无块时左上角，之后往下排）
    const y = Math.min(map.height - 12, 2 + blocks.length * 14);
    const x = 2;
    actions.addBlock(x, y, 16, 12);
  };

  const addPlace = (): void => {
    if (!map || blocks.length === 0) {
      setHint('先画一块区域，再往里面放地点。');
      return;
    }
    setHint('');
    const cur = snap.selectedKind === 'block' ? blocks.find((b) => b.id === snap.selectedId) : null;
    const blk = cur || blocks[0]!;
    const n = places.filter((p) => p.blockId === blk.id).length;
    const px = Math.min(blk.x + blk.w - 6, blk.x + 2 + (n % 4) * 8);
    const py = Math.min(blk.y + blk.h - 4, blk.y + 2 + Math.floor(n / 4) * 6);
    actions.addPlace(blk.id, px, py, 6, 4);
  };

  return (
    <section className="map-layer" id="mapLayer" aria-label="世界地图">
      <header className="map-head">
        <div className="map-title">
          <b>世界地图</b>
          <span data-testid="mapStats">
            {map
              ? `${blocks.length} 块 · ${places.length} 个地点 · ${people ? people.markers.length : 0} 人在地图上` +
                (snap.atLabel ? ` · ${snap.atLabel} 时刻` : ' · 底图')
              : '—'}
          </span>
        </div>
        <div className="map-tools" role="toolbar" aria-label="地图工具">
          <Button variant="ghost" data-testid="mapAddBlockBtn" onClick={addBlock}>
            ＋ 区域
          </Button>
          <Button variant="ghost" data-testid="mapAddPlaceBtn" onClick={addPlace}>
            ＋ 地点
          </Button>
          <Button variant="ghost" data-testid="mapUndoBtn" disabled={!snap.canUndo} onClick={() => actions.undo()}>
            撤销
          </Button>
          <Button variant="ghost" data-testid="mapRedoBtn" disabled={!snap.canRedo} onClick={() => actions.redo()}>
            重做
          </Button>
          <Button variant="ghost" data-testid="mapRefreshBtn" onClick={() => actions.refresh()}>
            刷新
          </Button>
          <Button variant="ghost" data-testid="mapCloseBtn" onClick={() => actions.close()}>
            关闭
          </Button>
        </div>
      </header>
      {snap.loading && !map ? (
        <div className="map-state" data-testid="mapLoading">
          <p>正在读取地图…</p>
        </div>
      ) : empty ? (
        <div className="map-empty" data-testid="mapEmpty">
          <EmptyState title="还没有地图" desc="先画第一块地——一块地、三句话就能开始。">
            <Button data-testid="mapAddBlockBtn" onClick={addBlock}>
              ＋ 区域
            </Button>
          </EmptyState>
        </div>
      ) : (
        <div className="map-body">
          <div className="map-canvas" data-testid="mapCanvas">
            <svg
              ref={svgRef}
              className="map-svg"
              viewBox={`0 0 ${map ? map.width : 64} ${map ? map.height : 64}`}
              preserveAspectRatio="xMidYMid meet"
              role="img"
              aria-label="世界地图画布"
              onPointerDown={onSvgPointerDown}
              onPointerMove={onSvgPointerMove}
              onPointerUp={onSvgPointerUp}
              onPointerLeave={onSvgPointerUp}
            >
              <defs>
                <pattern id="mapGrid" width="4" height="4" patternUnits="userSpaceOnUse">
                  <path d="M 4 0 L 0 0 0 4" fill="none" stroke="var(--line-soft)" strokeWidth="0.15" />
                </pattern>
              </defs>
              {map ? <rect x="0" y="0" width={map.width} height={map.height} fill="url(#mapGrid)" /> : null}
              {blocks.map((b) => {
                const cls =
                  'map-block' +
                  (b.kind ? ' kind-' + b.kind : '') +
                  (snap.selectedKind === 'block' && snap.selectedId === b.id ? ' on' : '') +
                  (issueIds.has(b.id) ? ' bad' : '');
                return (
                  <g key={b.id} className={cls} data-block-id={b.id} data-testid="mapBlock">
                    <rect x={b.x} y={b.y} width={b.w} height={b.h} rx="1.2" />
                    <text className="map-block-name" x={b.x + 1} y={b.y + 2.2} fontSize="1.8">
                      {b.name}
                    </text>
                  </g>
                );
              })}
              {places.map((p) => {
                const cls =
                  'map-place' +
                  (snap.selectedKind === 'place' && snap.selectedId === p.id ? ' on' : '') +
                  (issueIds.has(p.id) ? ' bad' : '');
                return (
                  <g key={p.id} className={cls} data-place-id={p.id} data-testid="mapPlace" data-kind={p.kind}>
                    <rect x={p.x} y={p.y} width={p.w} height={p.h} rx="0.8" />
                    <text className="map-place-name" x={p.x + 0.5} y={p.y + 1.7} fontSize="1.5">
                      {p.name}
                    </text>
                  </g>
                );
              })}
              {people
                ? people.markers.map((m) => (
                    <g
                      key={m.id}
                      className="map-marker"
                      data-testid="mapMarker"
                      data-marker-id={m.id}
                      data-place={m.placeId}
                    >
                      <circle cx={m.x} cy={m.y} r="1.2" />
                      <text x={m.x + 1.4} y={m.y + 0.6} fontSize="1.5">
                        {m.name}
                      </text>
                    </g>
                  ))
                : null}
            </svg>
            {hint ? (
              <p className="map-hint" data-testid="mapHint">
                {hint}
              </p>
            ) : null}
          </div>
          <div className="map-side">
            <PropPanel snap={snap} actions={actions} />
            {people ? (
              <section className="map-people" data-testid="mapPeople">
                <h4>此刻人物</h4>
                <ul>
                  <li className="map-people-on">
                    在地图上 · {people.markers.length} 人
                  </li>
                  {people.traveling.length > 0 ? <li>◐ 在途 · {people.traveling.map((m) => m.name).join('、')}</li> : null}
                  {people.unknown.length > 0 ? <li>？ 未知 · {people.unknown.map((m) => m.name).join('、')}</li> : null}
                  {people.absent.length > 0 ? <li>○ 不在场 · {people.absent.map((m) => m.name).join('、')}</li> : null}
                </ul>
              </section>
            ) : null}
          </div>
        </div>
      )}
      {snap.issues.length > 0 ? (
        <ul className="map-issues" data-testid="mapIssues">
          {snap.issues.map((it, i) => (
            <li key={it.code + ':' + i} data-issue={it.code}>
              {it.message}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="map-legend">
        <span>● 在场</span>
        {Object.entries(STATE_MARK).slice(0, 3).map(([k, g]) => (
          <span key={k}>
            {g} {k === 'traveling' ? '在途' : k === 'unknown' ? '未知' : '不在场'}
          </span>
        ))}
        <span className="map-legend-tip">
          {snap.atNodeId
            ? `节点时刻 ${snap.atLabel}：地点编辑写入该节点增量，底图不动 · 人物位置只读（改位置去设定/事件）`
            : '版式编辑不改世界历史 · 人物位置只读（改位置去设定/事件）'}
        </span>
      </div>
    </section>
  );
}

/** 启动时调一次（flushSync）；容器缺失退化 no-op。 */
export function mountMap(container: HTMLElement | null, deps: { actions: MapActions }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  flushSync(() => root.render(<MapIsland actions={deps.actions} />));
  return root;
}
