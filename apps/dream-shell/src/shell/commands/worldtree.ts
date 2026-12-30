/**
 * commands/worldtree.ts：T3 世界树（顶栏第 3 档）在壳层的唯一门面。
 *
 * 数据流：
 *   WorldTreeRepo.listBranches(workId) + listNodes(每枝) → usecase buildTreeView（每枝一行/节点 VM）
 *   → layoutTree（dagre 坐标）+ buildTreeEdges（枝内 + 分岔虚线）
 *   → buildMomentView（点节点 → 时刻面板）→ 推快照 setWorldtree → 岛 ui/features/worldtree/WorldTreeIsland.tsx。
 *
 * 口径（补篇 §12 / 设计 §12.2–12.4 / §13）：
 *  - 世界树只读：可平移缩放，节点不可拖/不可连；编辑动作只有「在这里分岔」「回到这里」最小切片；
 *  - 互斥视图：body.worldtree-open（同书架层，切层不 push layerStack，不新增 Esc 层）；
 *  - 分岔：新枝默认名「分岔 N」（递增，不重名要求），落在母枝分岔节点右侧（枝内新根节点）；
 *    新枝成为当前，toast「已在 N 处开新分枝」；
 *  - 回到这里：确认后移动指针（pointerId），toast「已回到这里；后面 N 个节点还在，可再切回去」；
 *    不删历史、不动正文；
 *  - 点节点 = 选中（不跳页）；再点或 enterNode = 打开时刻面板；「跳到正文」用段落 id 定位并高亮；
 *  - 空世界：根「起点」节点（N0）由「＋ 起点」创建（tier=major，世界初成快照为空）；
 * 状态全部在本工厂闭包内（无顶层 var，不 import 兄弟命令，跨域只经 ctx.commands / ctx.doc）。
 */
import type { TreeNode, TreeBranch } from '@novel/contracts';
import {
  buildMomentView,
  buildTreeEdges,
  buildTreeView,
  layoutTree,
  type MomentView,
  type TreeView,
  type WorldTreeRepo,
} from '@novel/usecase';
import { getWorldtree, resetWorldtree, setWorldtree } from '../../ui/features/worldtree/worldtree-store';
import { setChrome } from '../../ui/features/chrome/chrome-store';
import { toast } from '../../ui/features/feedback/toast-bridge';

export interface WorldtreeDeps {
  repo: WorldTreeRepo;
  currentBookId?: () => string;
  now?: () => string;
}

const MAIN_BRANCH = 'main';

export function createWorldtreeCommands(ctx: any, deps: WorldtreeDeps) {
  const repo = deps.repo;
  var seq = 0;

  function nowIso(): string {
    if (typeof deps.now === 'function') return deps.now();
    return new Date().toISOString();
  }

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

  /** 当前正文段落（ctx.doc 只读；无则 []）。 */
  function currentParas(): Array<{ id: string; text: string }> {
    try {
      if (!ctx.doc || typeof ctx.doc.getActiveDoc !== 'function') return [];
      var doc = ctx.doc.getActiveDoc();
      if (!doc || !Array.isArray(doc.paras)) return [];
      return doc.paras.map(function (p: any) { return { id: String(p.id || ''), text: String(p.text || '') }; });
    } catch {
      return [];
    }
  }

  /** 读全部枝 + 各枝节点 → 视图 + 布局 + 连线 → 推快照（cur 可带选中/当前枝覆盖）。 */
  async function load(patch?: { selectedId?: string; activeBranchId?: string; pointerId?: string; momentOf?: string; detailOpen?: boolean }): Promise<TreeView | null> {
    var cur = getWorldtree();
    var wid = workId();
    try {
      var branches = await repo.listBranches(wid);
      var nodes: TreeNode[] = [];
      for (var i = 0; i < branches.length; i++) {
        var list = await repo.listNodes(branches[i]!.id);
        if (Array.isArray(list)) nodes = nodes.concat(list);
      }
      // 枝表外有节点（旧数据/合成枝）也读出来：按 nodes 里出现过的 branchId 补齐
      var known = new Set(branches.map(function (b) { return b.id; }));
      var orphanIds = Array.from(new Set(nodes.map(function (n) { return n.branchId; }))).filter(function (id) { return !known.has(id); });
      for (var k = 0; k < orphanIds.length; k++) {
        var extra = await repo.listNodes(orphanIds[k]!);
        if (Array.isArray(extra)) nodes = nodes.concat(extra);
      }
      var selectedId = patch && typeof patch.selectedId === 'string' ? patch.selectedId : cur.selectedId;
      var activeBranch = patch && typeof patch.activeBranchId === 'string' ? patch.activeBranchId : (cur.activeBranchId || '');
      var view = buildTreeView(branches, nodes, selectedId, activeBranch);
      var layout = layoutTree(view);
      var edges = buildTreeEdges(view, layout);
      var nextSelected = selectedId;
      if (!nextSelected || !layout.nodes.some(function (n) { return n.id === nextSelected; })) {
        nextSelected = view.rows[0] && view.rows[0].nodes[0] ? view.rows[0].nodes[0].id : '';
      }
      var nextBranch = view.activeBranchId || activeBranch || '';
      var pointerId = patch && typeof patch.pointerId === 'string' ? patch.pointerId : cur.pointerId;
      if (pointerId && !layout.nodes.some(function (n) { return n.id === pointerId; })) pointerId = '';
      var momentNodeId = patch && typeof patch.momentOf === 'string' ? patch.momentOf : nextSelected;
      var nodeHit = nodes.find(function (n) { return n.id === momentNodeId; }) || null;
      var moment: MomentView | null = nodeHit ? buildMomentView(nodeHit, nodes, currentParas()) : null;
      var detailOpen = patch && typeof patch.detailOpen === 'boolean' ? patch.detailOpen : cur.detailOpen;
      setWorldtree({
        view: view,
        layout: layout,
        edges: edges,
        selectedId: nextSelected,
        activeBranchId: nextBranch,
        pointerId: pointerId,
        moment: moment,
        detailOpen: detailOpen,
        loading: false,
        error: '',
        bookId: wid,
      });
      return view;
    } catch {
      setWorldtree({ loading: false, error: '读取世界树失败（存储不可用）' });
      return null;
    }
  }

  /** 打开世界树：工作台互斥视图（同总览/书架层，不 push layerStack）；顶部 seg 同步「世界树」。 */
  async function open(): Promise<TreeView | null> {
    if (ctx.commands && ctx.commands.shelf && ctx.commands.shelf.showEditorLayer) ctx.commands.shelf.showEditorLayer();
    if (ctx.commands && ctx.commands.overview && ctx.commands.overview.isOpen && ctx.commands.overview.isOpen()) ctx.commands.overview.close();
    if (ctx.commands && ctx.commands.map && ctx.commands.map.isOpen && ctx.commands.map.isOpen()) ctx.commands.map.close();
    if (typeof document !== 'undefined' && document.body.classList.contains('outline-open')) { document.body.classList.remove('outline-open'); if (ctx.commands && ctx.commands.outline && ctx.commands.outline.reset) ctx.commands.outline.reset(); }
    if (typeof document !== 'undefined') document.body.classList.add('worldtree-open');
    setChrome({ activeView: 'worldtree' });
    setWorldtree({ open: true, loading: true, error: '' });
    return load({ detailOpen: false });
  }

  /** 关闭世界树（顶栏 seg 切回「列表」）：只改显隐，不改数据。 */
  function close(): void {
    if (typeof document !== 'undefined') document.body.classList.remove('worldtree-open');
    setWorldtree({ open: false, detailOpen: false, moment: null });
    setChrome({ activeView: 'editor' });
  }

  function isOpen(): boolean {
    return typeof document !== 'undefined' && document.body.classList.contains('worldtree-open');
  }

  /** 点节点：单击 = 选中并打开时刻面板（视觉稿流程 C：点 N3 → 抽屉出该刻世界，不跳页）；
   *  面板开着再点同一节点 → 收起；点空白（id 空）→ 取消选中并关面板。 */
  async function pickNode(id: string): Promise<TreeView | null> {
    var cur = getWorldtree();
    if (!id) {
      setWorldtree({ selectedId: '', detailOpen: false, moment: null });
      return cur.view;
    }
    var same = cur.selectedId === id && cur.detailOpen;
    return load({ selectedId: id, momentOf: id, detailOpen: same ? false : true });
  }

  /** 进入这一刻：选中并打开时刻面板（再点/双击的等价入口）。 */
  async function enterNode(id: string): Promise<TreeView | null> {
    return load({ selectedId: id, momentOf: id, detailOpen: true });
  }

  /** 关时刻面板（Esc 由岛内按钮/点空白触发；世界树层不新增 Esc 层）。 */
  function closeMoment(): void {
    setWorldtree({ detailOpen: false });
  }

  /** 切换当前分枝（行名点一下）→ 该枝首节点选中。 */
  async function switchBranch(branchId: string): Promise<TreeView | null> {
    var cur = getWorldtree();
    var view = cur.view;
    if (!view) return null;
    var row = view.rows.find(function (r) { return r.branchId === branchId; });
    var firstId = row && row.nodes[0] ? row.nodes[0].id : '';
    if (!firstId) return cur.view;
    return load({ activeBranchId: branchId, selectedId: firstId, momentOf: firstId });
  }

  /** 找下一条「分岔 N」的空号（从 1 起，不与已有分枝名重复）。 */
  async function nextForkNo(wid: string): Promise<number> {
    var existing = await repo.listBranches(wid);
    var used = new Set(existing.map(function (b) { return String(b.name || '').trim(); }));
    var n = 1;
    while (used.has(`分岔 ${n}`)) n += 1;
    return n;
  }

  /** 从这里分岔（最小切片）：新建一条枝（默认名「分岔 N」），枝头节点挂在分岔点右侧；
   *  新枝成为当前，toast「已在 N 处开新分枝」。 */
  async function forkAt(nodeId: string): Promise<{ ok: boolean; branchId?: string; nodeId?: string }> {
    var cur = getWorldtree();
    var wid = workId();
    var view = cur.view;
    if (!view) return { ok: false };
    var fromNode: any = null;
    for (var i = 0; i < view.rows.length; i++) {
      var hit = view.rows[i]!.nodes.find(function (c) { return c.id === nodeId; });
      if (hit) { fromNode = hit; break; }
    }
    if (!fromNode) return { ok: false };
    var no = await nextForkNo(wid);
    var branchId = `branch-${no}-${Date.now().toString(36)}`;
    var b: TreeBranch = {
      id: branchId,
      workId: wid,
      name: `分岔 ${no}`,
      isMain: false,
      parentBranchId: fromNode.branchId,
      forkedAtNodeId: nodeId,
      createdAt: nowIso(),
    };
    if (typeof repo.saveBranch !== 'function') return { ok: false };
    var saved = await repo.saveBranch(b);
    if (!saved || !saved.ok) {
      setWorldtree({ error: '新建分枝失败（存储不可用）' });
      return { ok: false };
    }
    var head: TreeNode = {
      id: newId('tn'),
      branchId: branchId,
      parentId: null,
      tier: 'major',
      beat: fromNode.beat || '新分枝起点',
      p_refs: [],
      progress: 'planned',
      snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
      factRefs: [],
      createdBy: 'human',
      createdAt: nowIso(),
    };
    var appended = await repo.appendNode(head);
    if (!appended || !appended.ok) {
      setWorldtree({ error: '新建分枝失败（存储不可用）' });
      return { ok: false };
    }
    setChrome({ activeView: 'worldtree' });
    toast(`已在 ${fromNode.label} 处开新分枝`);
    await load({ activeBranchId: branchId, selectedId: head.id, momentOf: head.id, detailOpen: false });
    return { ok: true, branchId: branchId, nodeId: head.id };
  }

  /** 回到这里（回滚最小切片）：确认后移动指针，不删历史；toast 说明后面节点还在。 */
  async function rollback(nodeId: string): Promise<{ ok: boolean; behind?: number }> {
    var cur = getWorldtree();
    var view = cur.view;
    if (!view) return { ok: false };
    var hit: any = null;
    for (var i = 0; i < view.rows.length; i++) {
      var c = view.rows[i]!.nodes.find(function (n) { return n.id === nodeId; });
      if (c) { hit = c; break; }
    }
    if (!hit) return { ok: false };
    var row = view.rows.find(function (r) { return r.branchId === hit.branchId; })!;
    var idx = row.nodes.findIndex(function (n) { return n.id === nodeId; });
    var behind = Math.max(0, row.nodes.length - idx - 1);
    await load({ pointerId: nodeId, selectedId: nodeId, momentOf: nodeId });
    toast(`已回到这里；后面 ${behind} 个节点还在，可再切回去`);
    return { ok: true, behind: behind };
  }

  /** 「回到这里」确认气泡（§4.4）：有确认弹窗走确认，否则直接回滚。 */
  function askRollback(nodeId: string): void {
    var cur = getWorldtree();
    var view = cur.view;
    if (!view) return;
    var hit: any = null;
    for (var i = 0; i < view.rows.length; i++) {
      var c = view.rows[i]!.nodes.find(function (n) { return n.id === nodeId; });
      if (c) { hit = c; break; }
    }
    if (!hit) return;
    var row = view.rows.find(function (r) { return r.branchId === hit.branchId; })!;
    var idx = row.nodes.findIndex(function (n) { return n.id === nodeId; });
    var behind = Math.max(0, row.nodes.length - idx - 1);
    var title = `回到 ${hit.label}？`;
    var desc = `回到 ${hit.label}。N${idx + 1} 之后的 ${behind} 个节点还在，随时可以再切回来。正文与设定都会回到那一刻。`;
    if (ctx.commands && ctx.commands.system && typeof ctx.commands.system.openConfirmDlg === 'function') {
      ctx.commands.system.openConfirmDlg(title, desc, function () { rollback(nodeId); });
      return;
    }
    rollback(nodeId);
  }

  /** 空世界「＋ 起点」：建主线分枝 + 根节点 N0（世界初成，快照为空）。 */
  async function createRoot(): Promise<{ ok: boolean; nodeId?: string }> {
    var wid = workId();
    var branches = await repo.listBranches(wid);
    var main = branches.find(function (b) { return b.isMain; });
    if (!main) {
      main = { id: MAIN_BRANCH, workId: wid, name: '主线', isMain: true, createdAt: nowIso() };
      if (typeof repo.saveBranch === 'function') {
        var rb = await repo.saveBranch(main);
        if (!rb || !rb.ok) { setWorldtree({ error: '新建起点失败（存储不可用）' }); return { ok: false }; }
      }
    }
    var root: TreeNode = {
      id: newId('tn'),
      branchId: main.id,
      parentId: null,
      tier: 'major',
      beat: '起点',
      p_refs: [],
      progress: 'planned',
      snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
      factRefs: [],
      createdBy: 'human',
      createdAt: nowIso(),
    };
    var r = await repo.appendNode(root);
    if (!r || !r.ok) { setWorldtree({ error: '新建起点失败（存储不可用）' }); return { ok: false }; }
    toast('已建起点：从这里开始长世界树');
    await load({ activeBranchId: main.id, selectedId: root.id, momentOf: root.id, detailOpen: false });
    return { ok: true, nodeId: root.id };
  }

  /** 跳到正文主段（§13.3）：切到该段所在章 → 滚到该段并高亮 1.2s；找不到返 false。 */
  function jumpToPara(paraId: string): boolean {
    var id = String(paraId || '').trim();
    if (!id || typeof document === 'undefined') return false;
    // 段落可能在非当前章：在 ctx.doc.getDocs() 里找到它所在章，切过去再定位
    try {
      if (ctx.doc && typeof ctx.doc.getDocs === 'function' && typeof ctx.doc.getActiveId === 'function') {
        var docs = ctx.doc.getDocs();
        for (var i = 0; i < docs.length; i++) {
          var d = docs[i];
          if (d && Array.isArray(d.paras) && d.paras.some(function (p: any) { return p.id === id; })) {
            if (d.id !== ctx.doc.getActiveId()) {
              ctx.doc.setActiveDoc(d.id);
              if (ctx.commands && ctx.commands.chapters && ctx.commands.chapters.switchDoc) ctx.commands.chapters.switchDoc(d.id);
              if (ctx.commands && ctx.commands.editor && ctx.commands.editor.renderEditor) ctx.commands.editor.renderEditor();
            }
            break;
          }
        }
      }
    } catch { /* 切章失败仍尝试在当前 DOM 找 */ }
    var prose = document.getElementById('prose');
    if (!prose) return false;
    var ps = Array.prototype.slice.call(prose.querySelectorAll('p.para')) as HTMLElement[];
    var hit = ps.find(function (p) { return p.dataset && p.dataset.id === id; }) || null;
    if (!hit) {
      if (ctx.commands && ctx.commands.editor && ctx.commands.editor.renderEditor) {
        try { ctx.commands.editor.renderEditor(); } catch { /* 渲染失败：放弃 */ }
        var prose2 = document.getElementById('prose');
        if (prose2) {
          var ps2 = Array.prototype.slice.call(prose2.querySelectorAll('p.para')) as HTMLElement[];
          hit = ps2.find(function (p) { return p.dataset && p.dataset.id === id; }) || null;
        }
      }
    }
    if (!hit) return false;
    var target: HTMLElement = hit;
    try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* jsdom 无实现 */ }
    target.classList.add('ref-hit');
    setTimeout(function () { target.classList.remove('ref-hit'); }, 1200);
    return true;
  }

  /** 重读（正文改了进度可能变；外部事件后调）。 */
  async function refresh(): Promise<TreeView | null> {
    if (!isOpen()) return getWorldtree().view;
    return load();
  }

  function reset(): void {
    seq = 0;
    if (typeof document !== 'undefined') document.body.classList.remove('worldtree-open');
    resetWorldtree();
  }

  return {
    open, close, isOpen, refresh, pickNode, enterNode, closeMoment, switchBranch,
    forkAt, rollback, askRollback, createRoot, jumpToPara, load, reset,
  };
}
