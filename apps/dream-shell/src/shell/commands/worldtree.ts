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
  buildBranchListView,
  buildMomentView,
  buildNodeCardDigest,
  buildTreeEdges,
  buildTreeView,
  isNodeProgress,
  layoutTree,
  planForkCopy,
  PROGRESS_MARKS,
  type BranchListView,
  type MomentView,
  type NodeCardDigest,
  type TreeView,
  type WorldTreeRepo,
} from '@novel/usecase';
import { getWorldtree, resetWorldtree, setWorldtree } from '../../ui/features/worldtree/worldtree-store';
import { setChrome } from '../../ui/features/chrome/chrome-store';
import { toast } from '../../ui/features/feedback/toast-bridge';
import { moveDocToTrash } from '../trash';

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
      var fullLayout = layoutTree(view);
      // D9：超 3 枝折叠子树、超 50 节点折叠，点开展开；view 保持全量（统计/分枝管理不受影响），
      // 只裁剪画布布局与连线，避免压力态挤爆 360px 高的画板。
      var visibleRows = cur.branchesExpanded ? view.rows : view.rows.slice(0, 3);
      var visibleIds = new Set<string>();
      for (var vr = 0; vr < visibleRows.length; vr++) {
        visibleRows[vr]!.nodes.forEach(function (n: any) { visibleIds.add(n.id); });
      }
      var nodeCap = cur.nodesExpanded ? fullLayout.nodes.length : 50;
      var kept: typeof fullLayout.nodes = [];
      for (var ni = 0; ni < fullLayout.nodes.length && kept.length < nodeCap; ni++) {
        if (visibleIds.has(fullLayout.nodes[ni]!.id)) kept.push(fullLayout.nodes[ni]!);
      }
      var hiddenBranches = Math.max(0, view.rows.length - visibleRows.length);
      var hiddenNodes = Math.max(0, fullLayout.nodes.length - kept.length);
      var layout = {
        nodes: kept,
        width: fullLayout.width,
        height: fullLayout.height,
        rowCenters: fullLayout.rowCenters.slice(0, visibleRows.length),
      };
      var edges = buildTreeEdges(view, layout);
      var collapsed = hiddenBranches > 0 || hiddenNodes > 0 ? { branches: hiddenBranches, nodes: hiddenNodes } : null;
      var nextSelected = selectedId;
      if (!nextSelected || !fullLayout.nodes.some(function (n) { return n.id === nextSelected; })) {
        nextSelected = view.rows[0] && view.rows[0].nodes[0] ? view.rows[0].nodes[0].id : '';
      }
      var nextBranch = view.activeBranchId || activeBranch || '';
      // 当前枝是空枝 → 不替它选别的枝的节点（空枝只是占位，等分岔/补节点）
      var activeRow = view.rows.find(function (r) { return r.branchId === nextBranch; });
      if (activeRow && activeRow.nodes.length === 0) nextSelected = '';
      var pointerId = patch && typeof patch.pointerId === 'string' ? patch.pointerId : cur.pointerId;
      if (pointerId && !fullLayout.nodes.some(function (n) { return n.id === pointerId; })) pointerId = '';
      var momentNodeId = patch && typeof patch.momentOf === 'string' ? patch.momentOf : nextSelected;
      var nodeHit = momentNodeId ? nodes.find(function (n) { return n.id === momentNodeId; }) || null : null;
      var moment: MomentView | null = nodeHit ? buildMomentView(nodeHit, nodes, currentParas()) : null;
      // S6 分枝管理列表（与世界树同源，按状态/行序投影）
      var branchList: BranchListView = buildBranchListView(branches, nodes, nextBranch);
      var detailOpen = patch && typeof patch.detailOpen === 'boolean' ? patch.detailOpen : cur.detailOpen;
      // 节点卡摘要（§12.3）：人数/物品/地点 + 自身 stateDelta 前 2 条（hover 浮层）
      var digests: Record<string, NodeCardDigest> = {};
      for (var d = 0; d < nodes.length; d++) {
        var nd = nodes[d]!;
        digests[nd.id] = buildNodeCardDigest(nd, nodes);
      }
      // FR-03 / D11：当前枝未挂节点的章数（软提示；不弹绑定条）
      var enabled = nodes.length > 0;
      var branchDocs: any[] = [];
      try {
        if (ctx.commands && ctx.commands.shelf && typeof ctx.commands.shelf.loadBranchDocs === 'function') {
          branchDocs = await ctx.commands.shelf.loadBranchDocs(wid, nextBranch) || [];
        } else if (ctx.state && Array.isArray(ctx.state.docs)) {
          branchDocs = ctx.state.docs;
        }
      } catch { branchDocs = []; }
      var unbound = branchDocs.filter(function (doc: any) {
        return !!doc && !(typeof doc.nodeId === 'string' && doc.nodeId) && doc.pendingSplit !== true;
      }).length;
      // FR-04：待分节点占位卡（pendingSplit=true 的章按父节点分组，虚拟卡不落库）
      var pendingGroups = new Map<string, any[]>();
      for (var pi = 0; pi < branchDocs.length; pi++) {
        var pd = branchDocs[pi];
        if (!pd || pd.pendingSplit !== true) continue;
        var pk = typeof pd.nodeId === 'string' && pd.nodeId ? pd.nodeId : '';
        var plist = pendingGroups.get(pk) || [];
        plist.push(pd);
        pendingGroups.set(pk, plist);
      }
      var pendingCards = Array.from(pendingGroups.entries()).map(function (entry) {
        var list = entry[1];
        var words = 0;
        for (var wi = 0; wi < list.length; wi++) {
          var ps = Array.isArray(list[wi].paras) ? list[wi].paras : [];
          for (var pj = 0; pj < ps.length; pj++) words += String(ps[pj].text || '').replace(/\s/g, '').length;
        }
        return {
          id: 'pending:' + (entry[0] || 'root'),
          branchId: nextBranch,
          parentId: entry[0] || null,
          chapterIds: list.map(function (x: any) { return x.id; }),
          chapterTitles: list.map(function (x: any) { return x.title || '无题'; }),
          count: list.length,
          words: words,
        };
      });
      // FR-05：节点章 chip（只读投影，由各枝 chapters.node_id 按 position 顺序反查）
      var nodeChapters: Record<string, Array<{ id: string; title: string }>> = {};
      for (var rj = 0; rj < view.rows.length; rj++) {
        var rb = view.rows[rj]!;
        var rdocs = rb.branchId === nextBranch ? branchDocs : await sourceChapters(rb.branchId);
        for (var rk = 0; rk < rdocs.length; rk++) {
          var rd = rdocs[rk];
          if (rd && typeof rd.nodeId === 'string' && rd.nodeId) {
            var arr = nodeChapters[rd.nodeId] || [];
            arr.push({ id: rd.id, title: rd.title || '无题' });
            nodeChapters[rd.nodeId] = arr;
          }
        }
      }
      setWorldtree({
        softHint: unbound > 0 ? { unbound: unbound, enabled: enabled } : null,
        pendingCards: pendingCards,
        nodeChapters: nodeChapters,
        collapsed: collapsed,
        view: view,
        layout: layout,
        edges: edges,
        digests: digests,
        branchList: branchList,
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
    setWorldtree({ open: true, loading: true, error: '', page: 'tree' });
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

  /** 是否有未采纳的 AI 草稿（ghost ready）；没有 ghost 能力 → false。 */
  function hasUnacceptedDraft(): boolean {
    try {
      var ghost = ctx.commands && ctx.commands.ghost && typeof ctx.commands.ghost.getGhost === 'function'
        ? ctx.commands.ghost.getGhost() : null;
      return !!ghost && ghost.state === 'ready';
    } catch {
      return false;
    }
  }

  /** 找节点所在的分枝行；找不到 → null。 */
  function findNodeRow(nodeId: string): any {
    var view = getWorldtree().view;
    if (!view) return null;
    for (var i = 0; i < view.rows.length; i++) {
      if (view.rows[i]!.nodes.some(function (c) { return c.id === nodeId; })) return view.rows[i];
    }
    return null;
  }

  /** 当前工作枝的全部章节（ctx.doc.getDocs；无则 []）。 */
  function currentDocsAll(): any[] {
    try {
      if (ctx.doc && typeof ctx.doc.getDocs === 'function') {
        var ds = ctx.doc.getDocs();
        return Array.isArray(ds) ? ds : [];
      }
    } catch { /* 无文档能力 */ }
    return [];
  }

  /** 分岔点所在枝的章节（当前枝走 state.docs；其它枝经 shelf.loadBranchDocs 读）。 */
  async function sourceChapters(branchId: string): Promise<any[]> {
    var shelf = ctx.commands && ctx.commands.shelf;
    if (!shelf) return [];
    try {
      if (typeof shelf.loadBranchDocs === 'function') {
        var list = await shelf.loadBranchDocs(workId(), branchId);
        return Array.isArray(list) ? list : [];
      }
    } catch { /* 读取失败按无章节处理 */ }
    return [];
  }

  /**
   * 切换当前分枝（FR-01 切枝换正文）：
   *  - 有未采纳 AI 草稿 → 先确认（取消则不切）；
   *  - 先 flush 当前章（失败中止 + toast「保存失败，未切换」）；
   *  - 工作集换成目标枝（章节目录 / 正文 / 当前节点 / 状态栏 / 顶栏分枝名），撤销栈清空；
   *  - 树视图只换高亮（画布不换，D7）；空枝也能切过去（选中清空）。
   */
  async function switchBranch(branchId: string): Promise<TreeView | null> {
    var cur = getWorldtree();
    var view = cur.view;
    if (!view) return null;
    var row = view.rows.find(function (r) { return r.branchId === branchId; });
    if (!row) return null;
    var switching = (cur.activeBranchId || '') !== branchId;
    if (switching && hasUnacceptedDraft() && ctx.commands && ctx.commands.system && typeof ctx.commands.system.openConfirmDlg === 'function') {
      ctx.commands.system.openConfirmDlg(
        '切枝会丢弃未采纳草稿，继续？',
        '当前有一段还没采纳的 AI 草稿，切到别的分枝会把它丢掉。',
        function () { void doSwitchBranch(branchId); },
      );
      return getWorldtree().view;
    }
    return doSwitchBranch(branchId);
  }

  /** 真正执行切枝（已经过草稿确认）。 */
  async function doSwitchBranch(branchId: string): Promise<TreeView | null> {
    var cur = getWorldtree();
    var view = cur.view;
    if (!view) return null;
    var row = view.rows.find(function (r) { return r.branchId === branchId; });
    if (!row) return null;
    var switching = (cur.activeBranchId || '') !== branchId;
    var label = row.name || '未命名分枝';
    var shelf = ctx.commands && ctx.commands.shelf;
    if (switching && shelf && typeof shelf.switchBranch === 'function') {
      var res = await shelf.switchBranch(workId(), branchId);
      if (!res || !res.ok) {
        if (res && res.reason === 'flush-failed') toast('保存失败，未切换');
        else if (!res || res.reason !== 'unsupported') toast('切换分枝失败，未改动任何内容');
        return null;
      }
    }
    var firstId = row.nodes[0] ? row.nodes[0].id : '';
    var next = await load({ activeBranchId: branchId, selectedId: firstId, momentOf: firstId, detailOpen: firstId ? cur.detailOpen : false });
    if (switching) {
      toast(firstId ? `已切到「${label}」，正文已换成该枝` : `已切到「${label}」（还没有章节）`);
    }
    return next;
  }

  /** 找下一条「分岔 N」的空号（从 1 起，不与已有分枝名重复）。 */
  async function nextForkNo(wid: string): Promise<number> {
    var existing = await repo.listBranches(wid);
    var used = new Set(existing.map(function (b) { return String(b.name || '').trim(); }));
    var n = 1;
    while (used.has(`分岔 ${n}`)) n += 1;
    return n;
  }

  /**
   * 从这里分岔（FR-02）：复制「祖先链 + 分岔点」为新节点、复制绑定在链上的章节；
   * 新枝默认名「分岔 N」，新枝设为当前（当前章 = 复制后的最后一章），toast「已建立「分岔 N」，已切到该枝」。
   * 单事务提交走 `shelf.forkBranch`（Electron：主进程 Database.forkBranch；浏览器：LocalStorageStore.forkBranch）；
   * 没有提交能力（纯仓库演示 / 旧测试桩）时回退：只把新枝与复制节点写进树仓（不复制章节）。
   */
  async function forkAt(nodeId: string, opts?: { name?: string }): Promise<{ ok: boolean; branchId?: string; nodeId?: string }> {
    var cur = getWorldtree();
    var wid = workId();
    var view = cur.view;
    if (!view) return { ok: false };
    var row = findNodeRow(nodeId);
    if (!row) return { ok: false };
    var parentBranchId = row.branchId as string;
    var sourceNodes: TreeNode[] = [];
    try {
      var listed = await repo.listNodes(parentBranchId);
      if (Array.isArray(listed)) sourceNodes = listed;
    } catch { sourceNodes = []; }
    var chapters = await sourceChapters(parentBranchId);
    var no = await nextForkNo(wid);
    var branchId = `branch-${no}-${Date.now().toString(36)}`;
    var now = nowIso();
    var seq = 0;
    var plan = planForkCopy({
      sourceBranchId: parentBranchId,
      newBranchId: branchId,
      forkNodeId: nodeId,
      nodes: sourceNodes,
      chapters: chapters,
      newId: function (prefix) {
        seq += 1;
        return `${prefix}-${Date.now().toString(36)}-${no}-${seq}`;
      },
      now: now,
    });
    if (!plan || !plan.nodes.length) return { ok: false };
    var branch: TreeBranch = {
      id: branchId,
      workId: wid,
      name: (opts && opts.name) || `分岔 ${no}`,
      isMain: false,
      parentBranchId: parentBranchId,
      forkedAtNodeId: nodeId,
      createdAt: now,
      updatedAt: now,
      status: 'active',
    };
    var head = plan.nodes[plan.nodes.length - 1]!; // 分岔点的副本（新枝链尾）
    var shelf = ctx.commands && ctx.commands.shelf;
    var committed: any = null;
    if (shelf && typeof shelf.forkBranch === 'function') {
      committed = await shelf.forkBranch({ workId: wid, branch: branch, nodes: plan.nodes, chapters: plan.chapters });
      if (committed && committed.ok) {
        /* 已单事务落库并把新枝设为当前工作集 */
      } else {
        var reason = committed && committed.reason;
        if (reason !== 'unsupported') {
          setWorldtree({ error: '新建分枝失败（存储不可用）' });
          toast(reason === 'flush-failed' ? '保存失败，未分岔' : '分岔失败，未改动任何内容');
          return { ok: false };
        }
        committed = null;
      }
    }
    if (!committed) {
      if (typeof repo.saveBranch !== 'function') return { ok: false };
      var saved = await repo.saveBranch(branch);
      if (!saved || !saved.ok) {
        setWorldtree({ error: '新建分枝失败（存储不可用）' });
        return { ok: false };
      }
      for (var k = 0; k < plan.nodes.length; k++) {
        var appended = await repo.appendNode(plan.nodes[k]!);
        if (!appended || !appended.ok) {
          setWorldtree({ error: '新建分枝失败（存储不可用）' });
          return { ok: false };
        }
      }
    }
    setChrome({ activeView: 'worldtree' });
    toast(`已建立「${branch.name}」，已切到该枝`);
    await load({ activeBranchId: branchId, selectedId: head.id, momentOf: head.id, detailOpen: false });
    return { ok: true, branchId: branchId, nodeId: head.id };
  }

  /** 净字数（与书架 / 回收站同口径）。 */
  function forkPreviewWords(d: any): number {
    var n = 0;
    (d && Array.isArray(d.paras) ? d.paras : []).forEach(function (p: any) {
      n += Array.from(String((p && p.text) || '').replace(/\s/g, '')).length;
    });
    return n;
  }

  /** FR-02 规则 1：打开分岔三段弹窗（新枝名 / 复制章节 / 节点快照）。 */
  async function askFork(nodeId: string): Promise<void> {
    var row = findNodeRow(nodeId);
    if (!row) return;
    var wid = workId();
    var parentBranchId = row.branchId as string;
    var sourceNodes: TreeNode[] = [];
    try {
      var listed = await repo.listNodes(parentBranchId);
      if (Array.isArray(listed)) sourceNodes = listed;
    } catch { sourceNodes = []; }
    var chapters = await sourceChapters(parentBranchId);
    var no = await nextForkNo(wid);
    var seq = 0;
    var preview = planForkCopy({
      sourceBranchId: parentBranchId,
      newBranchId: '__preview__',
      forkNodeId: nodeId,
      nodes: sourceNodes,
      chapters: chapters,
      newId: function (prefix) { seq += 1; return `${prefix}-preview-${seq}`; },
      now: nowIso(),
    });
    if (!preview || !preview.nodes.length) return;
    var chain = sourceNodes.filter(function (n: TreeNode) { return preview!.sourceNodeIds.indexOf(n.id) >= 0; });
    var chainSet = new Set(preview.sourceNodeIds);
    var picked = chapters.filter(function (c: any) { return c && c.nodeId && chainSet.has(c.nodeId); });
    var list = picked.map(function (c: any) { return { id: c.id, title: c.title, words: forkPreviewWords(c) }; });
    var chapterWords = list.reduce(function (n: number, c: any) { return n + c.words; }, 0);
    var fromLabel = chain[0] ? (chain[0]!.beat || 'N0') : 'N0';
    var toLabel = chain[chain.length - 1] ? (chain[chain.length - 1]!.beat || row.label || 'N1') : (row.label || 'N1');
    setWorldtree({
      forkDialog: {
        nodeId: nodeId,
        nodeLabel: toLabel,
        defaultName: `分岔 ${no}`,
        fromLabel: fromLabel,
        chapters: list,
        chapterCount: list.length,
        chapterWords: chapterWords,
        copying: false,
      },
    });
  }

  /** 确认分岔：>300ms 才显示「正在复制…」并禁用确认按钮（FR-02 规则 7）。 */
  async function confirmFork(nodeId: string, name: string): Promise<void> {
    var d = getWorldtree().forkDialog;
    if (!d || d.copying) return;
    var timer: any = setTimeout(function () {
      var cur = getWorldtree().forkDialog;
      if (cur && cur.nodeId === nodeId) setWorldtree({ forkDialog: { ...cur, copying: true } });
    }, 300);
    try {
      await forkAt(nodeId, { name: name || d.defaultName });
    } finally {
      clearTimeout(timer);
      setWorldtree({ forkDialog: null });
    }
  }

  function cancelFork(): void {
    var d = getWorldtree().forkDialog;
    if (d && d.copying) return;
    setWorldtree({ forkDialog: null });
  }

  /** D9：点折叠提示条展开全部分枝 / 全部节点。 */
  async function toggleCollapse(kind: 'branches' | 'nodes'): Promise<void> {
    if (kind === 'branches') setWorldtree({ branchesExpanded: true });
    else setWorldtree({ nodesExpanded: true });
    await load();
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

  /** 手改进度（§13.2）：四态之一 → 落库 → 重读 + toast；非法值/存储失败不抛。 */
  async function setProgress(nodeId: string, p: string): Promise<{ ok: boolean }> {
    if (!nodeId || !isNodeProgress(p) || typeof repo.updateNodeProgress !== 'function') return { ok: false };
    var r = await repo.updateNodeProgress(nodeId, p);
    if (!r || !r.ok) {
      toast('改进度失败（节点不存在或存储不可用）');
      return { ok: false };
    }
    var cur = getWorldtree();
    await load({ selectedId: nodeId, momentOf: nodeId, detailOpen: cur.detailOpen });
    toast(`节点已标为「${PROGRESS_MARKS[p].label}」`);
    return { ok: true };
  }

  /** 「从这一刻开始写」（§13.3）：关树回编辑器，光标落到正文末段；不自动生成、不改数据。 */
  function startWrite(nodeId: string): { ok: boolean; code?: string } {
    var lb = '';
    var view = getWorldtree().view;
    if (view) {
      for (var i = 0; i < view.rows.length && !lb; i++) {
        var c = view.rows[i]!.nodes.find(function (n) { return n.id === nodeId; });
        if (c) lb = c.label;
      }
    }
    close();
    var prose = document.getElementById('prose');
    if (!prose && ctx.commands && ctx.commands.editor && ctx.commands.editor.renderEditor) {
      try { ctx.commands.editor.renderEditor(); } catch { /* 渲染失败：放弃 */ }
      prose = document.getElementById('prose');
    }
    if (!prose) return { ok: false, code: 'no-prose' };
    var ps = Array.prototype.slice.call(prose.querySelectorAll('p.para')) as HTMLElement[];
    var target = ps[ps.length - 1] || null;
    if (!target) return { ok: false, code: 'no-para' };
    try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* jsdom 无实现 */ }
    try {
      if (ctx.commands && ctx.commands.editor && typeof ctx.commands.editor.placeCaretEnd === 'function') {
        ctx.commands.editor.placeCaretEnd(target);
      } else if (typeof target.focus === 'function') {
        target.focus();
      }
    } catch { /* 光标落点失败不拦 */ }
    toast(lb ? `光标已放到正文（${lb}），从这里开始写` : '光标已放到正文，从这里开始写');
    return { ok: true };
  }

  /** 「进入这一刻」（§12.4 / §13.3）：有正文段 → 关树并定位主段高亮；还没绑正文 → 从这一刻开始写。 */
  async function enterMoment(nodeId: string): Promise<{ ok: boolean; code?: string }> {
    var cur = getWorldtree();
    var m: MomentView | null = cur.moment && cur.moment.nodeId === nodeId ? cur.moment : null;
    if (!m) {
      await load({ selectedId: nodeId, momentOf: nodeId, detailOpen: true });
      m = getWorldtree().moment;
    }
    var hit = m ? m.paras.find(function (p) { return !!p.id && !p.missing; }) : null;
    if (!hit) return startWrite(nodeId);
    close();
    var jumped = jumpToPara(hit.id);
    return { ok: jumped, code: jumped ? undefined : 'no-para' };
  }

  /* ================= S6 分枝管理（§4.2 / §4.3） ================= */

  /** 页内切换：世界树（时间视图）/ 分枝列表（管理视图）。只改视图，不重读。 */
  function setPage(page: string): void {
    setWorldtree({ page: page === 'list' ? 'list' : 'tree' });
  }

  /** 从当前快照里找一行分枝（含空枝）。 */
  function findRow(branchId: string): any {
    var list = getWorldtree().branchList;
    return list ? list.rows.find(function (r) { return r.branchId === branchId; }) || null : null;
  }

  async function saveBranchMeta(branchId: string, patch: Record<string, any>): Promise<{ ok: boolean }> {
    var wid = workId();
    var branches = await repo.listBranches(wid);
    var hit = branches.find(function (b) { return b.id === branchId; });
    if (!hit) return { ok: false };
    if (typeof repo.saveBranch !== 'function') return { ok: false };
    var next: TreeBranch = Object.assign({}, hit, patch, { updatedAt: nowIso() });
    var r = await repo.saveBranch(next);
    if (!r || !r.ok) {
      toast('保存分枝失败（存储不可用）');
      return { ok: false };
    }
    await load();
    return { ok: true };
  }

  /** 重命名（允许空名 → 占位「未命名分枝」；重名只提示不拦）。 */
  async function renameBranch(branchId: string, name: string): Promise<{ ok: boolean; duplicated?: boolean }> {
    var wid = workId();
    var branches = await repo.listBranches(wid);
    if (!branches.some(function (b) { return b.id === branchId; })) return { ok: false };
    var nm = String(name ?? '').trim();
    var dup = !!nm && branches.some(function (b) { return b.id !== branchId && String(b.name || '').trim() === nm; });
    var r = await saveBranchMeta(branchId, { name: nm });
    if (r.ok && dup) toast('已有同名分枝（只提示，不拦）');
    return { ok: r.ok, duplicated: dup };
  }

  /** 改备注（一行；空串 = 清掉）。 */
  async function setBranchNote(branchId: string, note: string): Promise<{ ok: boolean }> {
    var hit = findRow(branchId);
    if (!hit) return { ok: false };
    return saveBranchMeta(branchId, { note: String(note ?? '').trim() });
  }

  /** 归档 / 恢复（主枝不可归档；不影响正文与指针）。 */
  async function archiveBranch(branchId: string, archived?: boolean): Promise<{ ok: boolean }> {
    var hit = findRow(branchId);
    if (!hit) return { ok: false };
    if (hit.isMain) {
      toast('主线不能归档');
      return { ok: false };
    }
    var to = typeof archived === 'boolean' ? (archived ? 'archived' : 'active') : hit.status === 'archived' ? 'active' : 'archived';
    var r = await saveBranchMeta(branchId, { status: to });
    if (r.ok) toast(to === 'archived' ? '已归档（列表折叠，随时可恢复）' : '已恢复在用');
    return r;
  }

  /** 废弃 / 恢复（需确认；不能废弃当前枝与主线；进废弃区，仍占名字）。 */
  async function discardBranch(branchId: string, discarded?: boolean): Promise<{ ok: boolean }> {
    var hit = findRow(branchId);
    if (!hit) return { ok: false };
    if (hit.isMain) {
      toast('主线不能废弃');
      return { ok: false };
    }
    if (hit.isCurrent && discarded !== false) {
      toast('当前分枝不能废弃，先切到别的分枝');
      return { ok: false };
    }
    var to = discarded === false ? 'active' : hit.status === 'discarded' ? 'active' : 'discarded';
    var r = await saveBranchMeta(branchId, { status: to });
    if (r.ok) toast(to === 'discarded' ? '已废弃（默认不显示，仍占名字）' : '已恢复在用');
    return r;
  }

  function askDiscard(branchId: string): boolean {
    var hit = findRow(branchId);
    if (!hit) return false;
    if (hit.status === 'discarded') {
      void discardBranch(branchId, false);
      return true;
    }
    var desc = `废弃「${hit.displayName}」后将默认不显示（仍占着名字，可恢复）。正文与设定不会删除。`;
    if (ctx.commands && ctx.commands.system && typeof ctx.commands.system.openConfirmDlg === 'function') {
      ctx.commands.system.openConfirmDlg('废弃这条分枝？', desc, function () { void discardBranch(branchId, true); });
      return true;
    }
    void discardBranch(branchId, true);
    return true;
  }

  /** 读某枝全部章节（不切当前枝；经 shelf 端口）。 */
  async function branchChapters(branchId: string): Promise<any[]> {
    var sh = (ctx.commands || {}).shelf;
    if (sh && typeof sh.loadBranchDocs === 'function') {
      var docs = await sh.loadBranchDocs(workId(), branchId);
      return Array.isArray(docs) ? docs : [];
    }
    return [];
  }

  /** 统计章节净字数（与书架 / 回收站口径一致）。 */
  function branchWordCount(docs: any[]): number {
    var sh = (ctx.commands || {}).shelf;
    if (sh && typeof sh.docsWordCount === 'function') return sh.docsWordCount(docs);
    var n = 0;
    (docs || []).forEach(function (d: any) {
      (d && Array.isArray(d.paras) ? d.paras : []).forEach(function (p: any) {
        n += Array.from(String((p && p.text) || '').replace(/\s/g, '')).length;
      });
    });
    return n;
  }

  /**
   * 删除分枝（FR-01 规则 4 / D2）：主枝不能删；被删枝章节先移入回收站（可恢复），
   * 节点与枝本身不可恢复；删当前枝 → 自动回到母枝 / 主线。
   */
  async function deleteBranch(branchId: string): Promise<{ ok: boolean }> {
    var hit = findRow(branchId);
    if (!hit) return { ok: false };
    if (hit.isMain) {
      toast('主线不能删除');
      return { ok: false };
    }
    if (typeof repo.deleteBranch !== 'function') {
      toast('删除分枝失败（存储不可用）');
      return { ok: false };
    }
    var sh = (ctx.commands || {}).shelf;
    if (sh && typeof sh.flushCurrentBookSync === 'function') {
      if (!(await sh.flushCurrentBookSync())) {
        toast('保存失败，未删除');
        return { ok: false };
      }
    }
    var docs = await branchChapters(branchId);
    var words = branchWordCount(docs);
    var trashed = { ok: true, count: 0, words: 0 };
    if (docs.length && sh && typeof sh.trashBranchDocs === 'function') {
      trashed = await sh.trashBranchDocs(workId(), branchId, docs);
      if (!trashed.ok) {
        toast('保存失败，未删除');
        return { ok: false };
      }
    }
    var n = hit.nodeCount || 0;
    var wasCurrent = getWorldtree().activeBranchId === branchId;
    var fallback = hit.parentBranchId || '';
    var r = await repo.deleteBranch(branchId);
    if (!r || !r.ok) {
      toast('删除分枝失败（存储不可用）');
      return { ok: false };
    }
    var msg = trashed.count > 0
      ? `已删除分枝「${hit.displayName}」：${trashed.count} 章（${trashed.words} 字）已进回收站${n > 0 ? `，${n} 个节点不可恢复` : ''}`
      : n > 0
        ? `已删除分枝「${hit.displayName}」（连带 ${n} 个节点，不可恢复）`
        : `已删除分枝「${hit.displayName}」（名字已释放）`;
    toast(msg);
    if (wasCurrent) {
      var wid = workId();
      var branches = await repo.listBranches(wid);
      var back = branches.find(function (b) { return b.id === fallback; }) || branches.find(function (b) { return b.isMain; }) || branches[0] || null;
      await load({ activeBranchId: back ? back.id : '', selectedId: '', momentOf: '', detailOpen: false });
    } else {
      await load();
    }
    return { ok: true };
  }

  function askDeleteBranch(branchId: string): boolean {
    var hit = findRow(branchId);
    if (!hit) return false;
    if (hit.isMain) { toast('主线不能删除'); return false; }
    var n = hit.nodeCount || 0;
    void (async function () {
      var docs = await branchChapters(branchId);
      var words = branchWordCount(docs);
      var desc = !docs.length && n === 0
        ? `删除空枝「${hit.displayName}」后不可恢复；名字会被释放。`
        : docs.length && n > 0
          ? `删除分枝「${hit.displayName}」会连带删掉它的 ${n} 个节点（不可恢复）；${docs.length} 章（${words} 字）会移入回收站，仍可恢复。想保留就改「归档」或「废弃」。`
          : docs.length
            ? `删除分枝「${hit.displayName}」后，${docs.length} 章（${words} 字）会移入回收站，仍可恢复；分枝本身不可恢复。`
            : `删除分枝「${hit.displayName}」会连带删掉它的 ${n} 个节点（不可恢复）。想保留就改「归档」或「废弃」。`;
      var sys = (ctx.commands || {}).system;
      if (sys && typeof sys.openConfirmDlg === 'function') {
        sys.openConfirmDlg(docs.length || n > 0 ? '删除这条分枝？' : '删除这条空枝？', desc, function () { void deleteBranch(branchId); });
      } else {
        void deleteBranch(branchId);
      }
    })();
    return true;
  }

  /** 管理器「+ 新建分枝」：建一条空枝（默认名「分岔 N」），成为当前，可在树里从某点分岔或直接写。 */
  async function newBranch(): Promise<{ ok: boolean; branchId?: string }> {
    var wid = workId();
    var no = await nextForkNo(wid);
    var branchId = `branch-${no}-${Date.now().toString(36)}`;
    var b: TreeBranch = {
      id: branchId,
      workId: wid,
      name: `分岔 ${no}`,
      isMain: false,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      status: 'active',
    };
    if (typeof repo.saveBranch !== 'function') return { ok: false };
    var r = await repo.saveBranch(b);
    if (!r || !r.ok) {
      toast('新建分枝失败（存储不可用）');
      return { ok: false };
    }
    toast('已新建空分枝；可以先从某一点分岔，或直接切过去写');
    await load({ activeBranchId: branchId, selectedId: '', momentOf: '', detailOpen: false });
    return { ok: true, branchId: branchId };
  }

  /** 列表里「切到这里」：切当前枝 + 回世界树视图（空枝则选中清空）。 */
  async function switchToBranch(branchId: string): Promise<TreeView | null> {
    setWorldtree({ page: 'tree' });
    return switchBranch(branchId);
  }

  /** 「重命名」：走系统输入弹窗（预填当前名；允许空 → 占位「未命名分枝」）。 */
  function askRenameBranch(branchId: string): void {
    var hit = findRow(branchId);
    if (!hit) return;
    var sys = ctx.commands && ctx.commands.system;
    if (!sys || typeof sys.openInputDlg !== 'function') return;
    sys.openInputDlg('重命名分枝', '给这条分枝起一句人话名字（允许留空，会显示「未命名分枝」）', hit.name || '', function (val: any) {
      void renameBranch(branchId, String(val ?? ''));
    });
  }

  /** 「改备注」：走系统输入弹窗（一行备注；空 = 清掉）。 */
  function askNoteBranch(branchId: string): void {
    var hit = findRow(branchId);
    if (!hit) return;
    var sys = ctx.commands && ctx.commands.system;
    if (!sys || typeof sys.openInputDlg !== 'function') return;
    sys.openInputDlg('改备注', '一行备注（例如「试过一次」「主线写到 ch2」；留空清除）', hit.note || '', function (val: any) {
      void setBranchNote(branchId, String(val ?? ''));
    });
  }

  /* ---- FR-04：删节点二选一 + 待分节点占位卡 + 重新分节点 ---- */

  function wordsOfDoc(d: any): number {
    const ps = Array.isArray(d && d.paras) ? d.paras : [];
    let n = 0;
    for (const p of ps) n += String((p as any)?.text || '').replace(/\s/g, '').length;
    return n;
  }

  /** 点删除节点：无绑定章直接删（子上挂）；有绑定章弹固定三段二选一。 */
  async function askDeleteNode(nodeId: string): Promise<void> {
    const row = findNodeRow(nodeId);
    if (!row) return;
    const all = await repo.listNodes(row.branchId);
    const hit = all.find((n) => n.id === nodeId);
    if (!hit) return;
    const docs = await sourceChapters(row.branchId);
    const bound = docs.filter((d) => d && d.nodeId === nodeId);
    if (!bound.length) { await doDeleteNode(nodeId, 'A'); return; }
    const chapters = bound.map((d) => ({ id: d.id, title: d.title || '无题', words: wordsOfDoc(d) }));
    setWorldtree({
      deleteNodeDialog: {
        nodeId,
        nodeLabel: hit.beat || '未命名节点',
        branchName: row.name,
        chapters,
        chapterCount: chapters.length,
        chapterWords: chapters.reduce((s, c) => s + c.words, 0),
        childCount: all.filter((n) => n.parentId === nodeId).length,
      },
    });
  }

  function closeDeleteNodeDialog(): void {
    setWorldtree({ deleteNodeDialog: null });
  }

  /** 执行删节点：A 连章节一起删（进回收站）/ B 重新分节点（章改绑父节点 + pendingSplit=1）。 */
  async function doDeleteNode(nodeId: string, mode: 'A' | 'B'): Promise<{ ok: boolean }> {
    const row = findNodeRow(nodeId);
    if (!row) return { ok: false };
    const branchId = row.branchId;
    const all = await repo.listNodes(branchId);
    const hit = all.find((n) => n.id === nodeId);
    if (!hit) return { ok: false };
    const parentId = hit.parentId ?? null;
    const docs = await sourceChapters(branchId);
    const boundIds = new Set(docs.filter((d) => d && d.nodeId === nodeId).map((d) => d.id));

    if (mode === 'A' && boundIds.size) {
      const activeBranch = (ctx.state && ctx.state.activeBranchId) || 'main';
      if (branchId !== activeBranch) { toast('请先切到该分枝再删除带章节的节点'); return { ok: false }; }
      let curDocs = currentDocsAll().slice();
      let trash = (ctx.state && Array.isArray(ctx.state.trash) ? ctx.state.trash : []).slice();
      for (const id of boundIds) {
        const moved = moveDocToTrash(curDocs as any, trash as any, id, Date.now());
        curDocs = moved.docs as any[];
        trash = moved.trash as any[];
      }
      if (ctx.doc && typeof ctx.doc.replaceDocs === 'function') {
        const aid = ctx.doc.getActiveId && ctx.doc.getActiveId();
        ctx.doc.replaceDocs(curDocs, curDocs.some((d) => d.id === aid) ? aid : (curDocs[0]?.id || ''));
      } else if (ctx.state) { ctx.state.docs = curDocs; }
      if (ctx.state) ctx.state.trash = trash;
    }
    if (mode === 'B' && boundIds.size) {
      for (const d of docs) {
        if (boundIds.has(d.id)) { d.nodeId = parentId; d.pendingSplit = true; }
      }
    }
    const r = typeof repo.deleteNodeCascade === 'function'
      ? await repo.deleteNodeCascade(nodeId)
      : await repo.deleteNode(nodeId);
    if (!r || !r.ok) { toast('删除节点失败（存储不可用）'); return { ok: false }; }
    if (boundIds.size) {
      if ((ctx.commands || {}).session && typeof (ctx.commands || {}).session.persistNow === 'function') (ctx.commands || {}).session.persistNow();
      if ((ctx.commands || {}).shelf && typeof (ctx.commands || {}).shelf.flushCurrentBookSync === 'function') await (ctx.commands || {}).shelf.flushCurrentBookSync();
      if ((ctx.commands || {}).chapters && typeof (ctx.commands || {}).chapters.renderDocList === 'function') (ctx.commands || {}).chapters.renderDocList();
      if ((ctx.commands || {}).system && typeof (ctx.commands || {}).system.syncTrashStore === 'function' && mode === 'A') (ctx.commands || {}).system.syncTrashStore();
    }
    setWorldtree({ deleteNodeDialog: null, pendingPanel: null });
    await load({ selectedId: parentId || '' });
    toast(mode === 'A'
      ? (boundIds.size ? `已删除节点，${boundIds.size} 章进回收站，可恢复；节点不可恢复` : '已删除节点，子节点已上挂一级')
      : `已删除节点，${boundIds.size} 章待重新分节点`);
    return { ok: true };
  }

  function openPendingPanel(cardId: string): void {
    setWorldtree({ pendingPanel: cardId });
  }
  function closePendingPanel(): void {
    setWorldtree({ pendingPanel: null });
  }

  /** 占位卡四选一：AI 归纳 1 个 / AI 拆成 2 个 / 我自己手写 / 全部归到上一个节点。 */
  async function resolvePending(
    cardId: string,
    action: 'manual' | 'all-prev' | 'ai-one' | 'ai-two',
    beat?: string,
  ): Promise<{ ok: boolean; reason?: string }> {
    const card = getWorldtree().pendingCards.find((c) => c.id === cardId);
    if (!card) return { ok: false };
    const docs = currentDocsAll();
    const targets = docs.filter((d) => card.chapterIds.indexOf(d.id) >= 0);
    if (!targets.length) { setWorldtree({ pendingPanel: null }); return { ok: false }; }
    if (action === 'ai-one' || action === 'ai-two') {
      // §12：AI 归纳失败 / 无模型 → 降级为手写入口，不阻断
      setWorldtree({ pendingPanel: cardId });
      toast('AI 归纳暂不可用，请手写节点');
      return { ok: false, reason: 'fallback-manual' };
    }
    let nodeId: string | null = card.parentId;
    if (action === 'manual') {
      const label = String(beat || '').trim();
      if (!label) { toast('请先写一句节点摘要'); return { ok: false }; }
      const node: TreeNode = {
        id: newId('tn'),
        branchId: card.branchId,
        parentId: card.parentId,
        tier: card.parentId ? 'minor' : 'major',
        beat: label,
        p_refs: [],
        progress: 'planned',
        snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
        factRefs: [],
        createdBy: 'human',
        createdAt: nowIso(),
      };
      const r = await repo.appendNode(node);
      if (!r || !r.ok) { toast('重新分节点失败（存储不可用）'); return { ok: false }; }
      nodeId = node.id;
    }
    for (const d of targets) { d.nodeId = nodeId; delete d.pendingSplit; }
    if ((ctx.commands || {}).session && typeof (ctx.commands || {}).session.persistNow === 'function') (ctx.commands || {}).session.persistNow();
    if ((ctx.commands || {}).shelf && typeof (ctx.commands || {}).shelf.flushCurrentBookSync === 'function') await (ctx.commands || {}).shelf.flushCurrentBookSync();
    setWorldtree({ pendingPanel: null });
    await load({ selectedId: nodeId || '' });
    toast(action === 'all-prev' ? '已全部归到上一个节点' : '已重新分节点');
    return { ok: true };
  }

  /* ---- FR-05：节点展开成章（chip 只读投影 + 节点下新建章） ---- */

  /** 点节点卡上的章 chip：切到该章并回编辑台。 */
  async function openChapterDoc(docId: string): Promise<void> {
    const curDocs = currentDocsAll();
    let hit = curDocs.find((d) => d.id === docId);
    let branchId = (ctx.state && ctx.state.activeBranchId) || 'main';
    if (!hit) {
      const rows = getWorldtree().view?.rows || [];
      for (const r of rows) {
        const list = await sourceChapters(r.branchId);
        hit = list.find((d) => d.id === docId);
        if (hit) { branchId = r.branchId; break; }
      }
    }
    if (!hit) return;
    if (branchId !== ((ctx.state && ctx.state.activeBranchId) || 'main')) await switchBranch(branchId);
    if (ctx.doc && typeof ctx.doc.setActiveDoc === 'function') ctx.doc.setActiveDoc(docId);
    const ch = (ctx.commands || {}) as any;
    if (ch.chapters && typeof ch.chapters.switchDoc === 'function') ch.chapters.switchDoc(docId);
    if (ch.chapters && typeof ch.chapters.renderDocList === 'function') ch.chapters.renderDocList();
    if (ch.editor && typeof ch.editor.renderEditor === 'function') ch.editor.renderEditor();
    close();
  }

  /** 节点卡「＋ 章」：在当前枝该节点下新建章（branchId / nodeId 落章字段）。 */
  async function addChapterToNode(nodeId: string): Promise<{ ok: boolean }> {
    const row = findNodeRow(nodeId);
    if (!row) return { ok: false };
    const branchId = row.branchId;
    const activeBranch = (ctx.state && ctx.state.activeBranchId) || 'main';
    if (branchId !== activeBranch) { toast('请先切到该分枝再新建章'); return { ok: false }; }
    const docs = currentDocsAll();
    const id = newId('d');
    const d = {
      id,
      title: `第 ${docs.length + 1} 章 无题`,
      paras: [{ id: newId('p'), text: '', ai: false }],
      branchId,
      nodeId,
    };
    if (ctx.doc && typeof ctx.doc.addDoc === 'function') ctx.doc.addDoc(d, true);
    else if (ctx.state) { ctx.state.docs.push(d); ctx.state.activeId = id; }
    const ch = (ctx.commands || {}) as any;
    if (ch.chapters && typeof ch.chapters.renderDocList === 'function') ch.chapters.renderDocList();
    if (ch.editor && typeof ch.editor.renderEditor === 'function') ch.editor.renderEditor();
    if (ch.session && typeof ch.session.persistNow === 'function') ch.session.persistNow();
    close();
    toast('已在该节点下新建章');
    return { ok: true };
  }

  function reset(): void {
    seq = 0;
    if (typeof document !== 'undefined') document.body.classList.remove('worldtree-open');
    resetWorldtree();
  }

  return {
    open, close, isOpen, refresh, pickNode, enterNode, closeMoment, switchBranch,
    forkAt, askFork, confirmFork, cancelFork, toggleCollapse, rollback, askRollback, createRoot, jumpToPara, load, reset,
    setProgress, enterMoment, startWrite,
    setPage, renameBranch, setBranchNote, archiveBranch, discardBranch, askDiscard,
    deleteBranch, askDeleteBranch, newBranch, switchToBranch, findRow,
    askRenameBranch, askNoteBranch,
    askDeleteNode, doDeleteNode, closeDeleteNodeDialog,
    openPendingPanel, closePendingPanel, resolvePending,
    openChapterDoc, addChapterToNode,
  };
}
