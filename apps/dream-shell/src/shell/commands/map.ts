/**
 * commands/map.ts：T4 世界地图在壳层的唯一门面（§12.5）。
 *
 * 数据流：
 *   MapRepo.getMap(workId)（版式底图；没有则用 emptyMap 临海）→ 世界树节点链的 `delta.mapDiffs`
 *   用 `applyMapDelta` 依次叠加 = 该节点时刻的地图；人物位置由 `snapshotAt(characters)` 的
 *   `locationId` → `buildMapPeople` 落位（单向轴：人物 → locationId → Place 中心，地图上不能拖人）。
 *
 * 口径（§12.5.1–12.5.6）：
 *  - **一份图 / 一个世界**：版式编辑只改 `MapDef`（`saveMap`），不产生节点、不写世界事件、不走冲突检查；
 *  - 校验 `validateMap` 只报告（重叠/越界/不在所属 block）→ 岛内联高亮，不弹窗；
 *  - 地图编辑器有自己的 undo/redo 栈（≥50 步），**与正文 ⌘Z 隔离**（session.ts 在 body.map-open 时把 ⌘Z 交给 map.undo）；
 *  - 删有人的地点 → `system.openConfirmDlg` 提示「N 人在此」，确认才删；
 *  - 互斥层：`body.map-open` + `.map-layer`（z-index 在 worldtree 之上，不新增 layerStack 层）；
 *  - 状态全部在本工厂闭包内（无顶层 var，不 import 兄弟命令，跨域只经 ctx.commands / ctx.doc）。
 */
import type { EntityState, MapDef, NodeMapDiff, TreeNode } from '@novel/contracts';
import {
  ancestorChain,
  applyMapDelta,
  buildMapPeople,
  emptyMap,
  nodeDepth,
  snapToGrid,
  snapshotAt,
  validateMap,
  type MapIssue,
  type MapPeopleView,
  type MapRepo,
  type WorldTreeRepo,
} from '@novel/usecase';
import { getMapUi, resetMapUi, setMapUi } from '../../ui/features/map/map-store';
import { resetWorldtree } from '../../ui/features/worldtree/worldtree-store';
import { setChrome } from '../../ui/features/chrome/chrome-store';
import { toast } from '../../ui/features/feedback/toast-bridge';

export interface MapDeps {
  repo: MapRepo;
  /** 世界树仓（算节点时刻的地图增量与人物落位）；缺省 = 只编辑底图。 */
  treeRepo?: WorldTreeRepo;
  currentBookId?: () => string;
  now?: () => string;
}

/** 编辑器 undo 栈上限（§12.5.6 #7：≥50 步）。 */
export const MAP_UNDO_MAX = 50;

function emptyPeople(): MapPeopleView {
  return { markers: [], traveling: [], unknown: [], absent: [], byPlace: {} };
}

function cloneMap(m: MapDef): MapDef {
  return {
    ...m,
    blocks: m.blocks.map((b) => ({ ...b })),
    places: m.places.map((p) => ({ ...p, aliases: [...p.aliases] })),
  };
}

export function createMapCommands(ctx: any, deps: MapDeps) {
  const repo = deps.repo;
  const treeRepo = deps.treeRepo;
  var seq = 0;

  var undoPast: MapDef[] = [];
  var redoFuture: MapDef[] = [];
  /** 当前节点时刻的增量（mapDiffs，按祖先链顺序）与人物快照（characters）。 */
  var diffs: NodeMapDiff[] = [];
  var chars: EntityState[] = [];

  function currentBookId(): string {
    if (typeof deps.currentBookId === 'function') return deps.currentBookId();
    return (ctx.commands && ctx.commands.shelf && ctx.commands.shelf.getCurrentBookId && ctx.commands.shelf.getCurrentBookId()) || '';
  }

  function workId(): string {
    return currentBookId() || 'local';
  }

  function newId(prefix: string): string {
    seq += 1;
    return `${prefix}-${Date.now().toString(36)}-${seq}`;
  }

  function project(base: MapDef): { map: MapDef; people: MapPeopleView } {
    const map = applyMapDelta(base, diffs);
    return { map, people: buildMapPeople(map, chars) };
  }

  function pushSnap(patch: Partial<ReturnType<typeof getMapUi>>): void {
    setMapUi(patch);
  }

  /** 当前工作底图（base）。 */
  function curBase(): MapDef | null {
    return getMapUi().base;
  }

  /** 改底图（一步 undo）：校验 → 落库 → 投影 → 推快照。 */
  async function commit(next: MapDef, select?: { kind: '' | 'block' | 'place'; id: string }): Promise<boolean> {
    const cur = curBase();
    if (!cur) return false;
    const prev = cloneMap(cur);
    if (undoPast.length >= MAP_UNDO_MAX) undoPast.shift();
    undoPast.push(prev);
    redoFuture = [];
    const { map, people } = project(next);
    const issues: MapIssue[] = validateMap(next);
    setMapUi({
      base: next,
      map,
      people,
      issues,
      canUndo: undoPast.length > 0,
      canRedo: false,
      selectedKind: select ? select.kind : getMapUi().selectedKind,
      selectedId: select ? select.id : getMapUi().selectedId,
      error: '',
    });
    const saved = await repo.saveMap(next);
    if (!saved || !saved.ok) {
      setMapUi({ error: '保存地图失败（存储不可用）' });
      return false;
    }
    return true;
  }

  /** 读底图 + 节点时刻的 mapDiffs/人物快照 → 投影。nodeId 缺省 = 用快照里已有的 atNodeId。 */
  async function reload(nodeId?: string): Promise<boolean> {
    const wid = workId();
    const cur = getMapUi();
    const atNode = nodeId !== undefined ? nodeId : cur.atNodeId;
    try {
      const stored = await repo.getMap(wid);
      const base = stored ? cloneMap(stored) : emptyMap(wid);
      diffs = [];
      chars = [];
      let label = '';
      if (atNode && treeRepo) {
        try {
          const branches = await treeRepo.listBranches(wid);
          let nodes: TreeNode[] = [];
          for (const b of branches) {
            const list = await treeRepo.listNodes(b.id);
            if (Array.isArray(list)) nodes = nodes.concat(list);
          }
          if (nodes.some((n) => n.id === atNode)) {
            const chain = ancestorChain(nodes, atNode) || [];
            for (const n of chain) {
              const md = n.snapshot && n.snapshot.delta && n.snapshot.delta.mapDiffs;
              if (Array.isArray(md)) diffs = diffs.concat(md);
            }
            const snap = snapshotAt(nodes, atNode);
            chars = snap ? snap.characters : [];
            label = `N${nodeDepth(nodes, atNode)}`;
          }
        } catch {
          /* 增量读不到：退回只看底图（不阻断地图） */
        }
      }
      const { map, people } = project(base);
      const issues = validateMap(base);
      setMapUi({
        open: cur.open,
        base,
        map,
        people,
        atNodeId: atNode || '',
        atLabel: label,
        issues,
        canUndo: undoPast.length > 0,
        canRedo: redoFuture.length > 0,
        loading: false,
        error: '',
        bookId: wid,
      });
      return true;
    } catch {
      setMapUi({ loading: false, error: '读取地图失败（存储不可用）' });
      return false;
    }
  }

  /** 打开地图（可带节点 id：看该刻地图；缺省 = 底图）。 */
  async function openAt(nodeId?: string): Promise<boolean> {
    if (ctx.commands && ctx.commands.shelf && ctx.commands.shelf.showEditorLayer) ctx.commands.shelf.showEditorLayer();
    if (typeof document !== 'undefined' && document.body.classList.contains('outline-open')) { document.body.classList.remove('outline-open'); if (ctx.commands && ctx.commands.outline && ctx.commands.outline.reset) ctx.commands.outline.reset(); }
    if (typeof document !== 'undefined') document.body.classList.add('map-open');
    undoPast = [];
    redoFuture = [];
    setMapUi({ open: true, loading: true, error: '', selectedKind: '', selectedId: '', atNodeId: nodeId || '' });
    return reload(nodeId || '');
  }

  async function open(): Promise<boolean> {
    return openAt('');
  }

  /** 关闭地图：保留底图；若底层没开世界树，顶栏回「列表」。 */
  function close(): void {
    if (typeof document !== 'undefined') document.body.classList.remove('map-open');
    setMapUi({ open: false, selectedKind: '', selectedId: '' });
    var wtOpen = typeof document !== 'undefined' && document.body.classList.contains('worldtree-open');
    if (!wtOpen) setChrome({ activeView: 'editor' });
  }

  function isOpen(): boolean {
    return typeof document !== 'undefined' && document.body.classList.contains('map-open');
  }

  function select(kind: '' | 'block' | 'place', id: string): void {
    setMapUi({ selectedKind: kind, selectedId: id || '' });
  }

  function clearSelect(): void {
    setMapUi({ selectedKind: '', selectedId: '' });
  }

  /* ---------- 版式编辑（只改 MapDef；不入历史） ---------- */

  function snap(v: number): number {
    return snapToGrid(v, 1);
  }

  /** 画一块区域（拖矩形；越界夹回图内；默认 16×12）。 */
  async function addBlock(x: number, y: number, w = 16, h = 12, name = ''): Promise<string> {
    const base = curBase();
    if (!base) return '';
    const W = base.width;
    const H = base.height;
    const bw = Math.max(1, Math.min(snap(w), W));
    const bh = Math.max(1, Math.min(snap(h), H));
    const bx = Math.max(0, Math.min(snap(x), W - bw));
    const by = Math.max(0, Math.min(snap(y), H - bh));
    const id = newId('blk');
    const next: MapDef = {
      ...base,
      blocks: [
        ...base.blocks,
        { id, name: name.trim() || `区域 ${base.blocks.length + 1}`, x: bx, y: by, w: bw, h: bh, kind: 'region' },
      ],
    };
    await commit(next, { kind: 'block', id });
    return id;
  }

  /** 在某个 block 内放一个地点（默认 6×4；夹回 block 内）。 */
  async function addPlace(blockId: string, x: number, y: number, w = 6, h = 4, name = ''): Promise<string> {
    const base = curBase();
    if (!base) return '';
    const blk = base.blocks.find((b) => b.id === blockId);
    if (!blk) return '';
    const pw = Math.max(1, Math.min(snap(w), blk.w));
    const ph = Math.max(1, Math.min(snap(h), blk.h));
    const px = Math.max(blk.x, Math.min(snap(x), blk.x + blk.w - pw));
    const py = Math.max(blk.y, Math.min(snap(y), blk.y + blk.h - ph));
    const id = newId('plc');
    const next: MapDef = {
      ...base,
      places: [
        ...base.places,
        { id, blockId, name: name.trim() || `地点 ${base.places.length + 1}`, x: px, y: py, w: pw, h: ph, kind: 'site', aliases: [] },
      ],
    };
    await commit(next, { kind: 'place', id });
    return id;
  }

  /** 挪 / 缩一个 block（x/y/w/h 给了哪个改哪个；夹回图内）。 */
  async function moveBlock(id: string, patch: { x?: number; y?: number; w?: number; h?: number }): Promise<boolean> {
    const base = curBase();
    if (!base) return false;
    const b = base.blocks.find((x) => x.id === id);
    if (!b) return false;
    const w = Math.max(1, Math.min(snap(patch.w !== undefined ? patch.w : b.w), base.width));
    const h = Math.max(1, Math.min(snap(patch.h !== undefined ? patch.h : b.h), base.height));
    const x0 = snap(patch.x !== undefined ? patch.x : b.x);
    const y0 = snap(patch.y !== undefined ? patch.y : b.y);
    const x = Math.max(0, Math.min(x0, base.width - w));
    const y = Math.max(0, Math.min(y0, base.height - h));
    const dx = x - b.x;
    const dy = y - b.y;
    // 块移动时，块内地点跟着走（保持相对位置与不越界）
    const next: MapDef = {
      ...base,
      blocks: base.blocks.map((n) => (n.id === id ? { ...n, x, y, w, h } : n)),
      places: base.places.map((p) => {
        if (p.blockId !== id) return p;
        const px = Math.max(x, Math.min(p.x + dx, x + w - p.w));
        const py = Math.max(y, Math.min(p.y + dy, y + h - p.h));
        return { ...p, x: px, y: py };
      }),
    };
    return commit(next);
  }

  /** 挪 / 缩一个 Place（夹回所属 block）。 */
  async function movePlace(id: string, patch: { x?: number; y?: number; w?: number; h?: number; blockId?: string }): Promise<boolean> {
    const base = curBase();
    if (!base) return false;
    const p = base.places.find((x) => x.id === id);
    if (!p) return false;
    const blockId = patch.blockId && base.blocks.some((b) => b.id === patch.blockId) ? patch.blockId : p.blockId;
    const blk = base.blocks.find((b) => b.id === blockId);
    const maxW = blk ? blk.w : base.width;
    const maxH = blk ? blk.h : base.height;
    const w = Math.max(1, Math.min(snap(patch.w !== undefined ? patch.w : p.w), maxW));
    const h = Math.max(1, Math.min(snap(patch.h !== undefined ? patch.h : p.h), maxH));
    const minX = blk ? blk.x : 0;
    const minY = blk ? blk.y : 0;
    const maxX = blk ? blk.x + blk.w - w : base.width - w;
    const maxY = blk ? blk.y + blk.h - h : base.height - h;
    const x = Math.max(minX, Math.min(snap(patch.x !== undefined ? patch.x : p.x), maxX));
    const y = Math.max(minY, Math.min(snap(patch.y !== undefined ? patch.y : p.y), maxY));
    const next: MapDef = {
      ...base,
      places: base.places.map((n) => (n.id === id ? { ...n, blockId, x, y, w, h } : n)),
    };
    return commit(next);
  }

  /** 改名（block 或 place）+ 可选别名（别名只给 place）。 */
  async function rename(kind: 'block' | 'place', id: string, name: string, aliases?: string[]): Promise<boolean> {
    const base = curBase();
    const clean = String(name || '').trim();
    if (!base || !clean) return false;
    if (kind === 'block') {
      if (!base.blocks.some((b) => b.id === id)) return false;
      return commit({ ...base, blocks: base.blocks.map((b) => (b.id === id ? { ...b, name: clean } : b)) });
    }
    if (!base.places.some((p) => p.id === id)) return false;
    const al = Array.isArray(aliases) ? aliases.map((a) => String(a || '').trim()).filter(Boolean) : undefined;
    return commit({
      ...base,
      places: base.places.map((p) => (p.id === id ? { ...p, name: clean, aliases: al ? al : p.aliases } : p)),
    });
  }

  /** 该地点 / 该块内地点上此刻的人数（删前提示「N 人在此」）。 */
  function peopleAt(kind: 'block' | 'place', id: string): number {
    const cur = getMapUi();
    const map = cur.map;
    const people = cur.people;
    if (!map || !people) return 0;
    if (kind === 'place') return (people.byPlace[id] || []).length;
    const ids = new Set(map.places.filter((p) => p.blockId === id).map((p) => p.id));
    let n = 0;
    for (const pid of ids) n += (people.byPlace[pid] || []).length;
    return n;
  }

  async function removeNow(kind: 'block' | 'place', id: string): Promise<boolean> {
    const base = curBase();
    if (!base) return false;
    if (kind === 'block') {
      if (!base.blocks.some((b) => b.id === id)) return false;
      const next: MapDef = {
        ...base,
        blocks: base.blocks.filter((b) => b.id !== id),
        places: base.places.filter((p) => p.blockId !== id),
      };
      return commit(next, { kind: '', id: '' });
    }
    if (!base.places.some((p) => p.id === id)) return false;
    const next: MapDef = { ...base, places: base.places.filter((p) => p.id !== id) };
    return commit(next, { kind: '', id: '' });
  }

  /** 删除（block 连带其内地点 / place）；有人时先确认「N 人在此」。 */
  function remove(kind: 'block' | 'place', id: string): void {
    const n = peopleAt(kind, id);
    if (n > 0 && ctx.commands && ctx.commands.system && typeof ctx.commands.system.openConfirmDlg === 'function') {
      const what = kind === 'block' ? '区域' : '地点';
      ctx.commands.system.openConfirmDlg(
        `${n} 人在此，仍要删除这个${what}？`,
        `这${what}上此刻有 ${n} 个人。删除只改地图版式，不会改人物的位置记录；之后可以在设定里改派。`,
        function () { void removeNow(kind, id); },
      );
      return;
    }
    void removeNow(kind, id);
  }

  /* ---------- 编辑器 undo / redo（与正文 ⌘Z 隔离） ---------- */

  async function undo(): Promise<boolean> {
    const base = curBase();
    if (!base || undoPast.length === 0) return false;
    const prev = undoPast.pop()!;
    if (redoFuture.length >= MAP_UNDO_MAX) redoFuture.shift();
    redoFuture.push(cloneMap(base));
    const { map, people } = project(prev);
    setMapUi({
      base: prev,
      map,
      people,
      issues: validateMap(prev),
      canUndo: undoPast.length > 0,
      canRedo: true,
    });
    await repo.saveMap(prev);
    return true;
  }

  async function redo(): Promise<boolean> {
    const base = curBase();
    if (!base || redoFuture.length === 0) return false;
    const next = redoFuture.pop()!;
    if (undoPast.length >= MAP_UNDO_MAX) undoPast.shift();
    undoPast.push(cloneMap(base));
    const { map, people } = project(next);
    setMapUi({
      base: next,
      map,
      people,
      issues: validateMap(next),
      canUndo: true,
      canRedo: redoFuture.length > 0,
    });
    await repo.saveMap(next);
    return true;
  }

  async function refresh(): Promise<boolean> {
    if (!isOpen()) return false;
    return reload();
  }

  function reset(): void {
    seq = 0;
    undoPast = [];
    redoFuture = [];
    diffs = [];
    chars = [];
    if (typeof document !== 'undefined') document.body.classList.remove('map-open');
    resetMapUi();
  }

  return {
    open, openAt, close, isOpen, refresh, select, clearSelect,
    addBlock, addPlace, moveBlock, movePlace, rename, remove, peopleAt,
    undo, redo, reload, reset,
  };
}
