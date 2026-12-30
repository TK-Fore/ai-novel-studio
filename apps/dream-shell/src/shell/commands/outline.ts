/**
 * commands/outline.ts：T5 章纲视图（顶栏第 2 档「章纲」）在壳层的唯一门面。
 *
 * 数据流：
 *   WorldTreeRepo.listBranches(workId) + listNodes(主线) + ctx.doc 当前段落
 *   → usecase `buildOutlineView`（卷分组 / 当前卷窗口 / 历史卷折叠 / 下个 planned）
 *   → 推快照 `setOutline` → 岛 ui/features/outline/OutlineIsland.tsx。
 *
 * 口径（设计 §13.5 B / §13.7 / §13.8）：
 *  - 互斥视图：body.outline-open（同总览/世界树，不占 layerStack，不新增 Esc 层）；
 *  - 卷折叠只做视图折叠（历史卷点开 = 整卷铺开），不落库；
 *  - 「写到下一节点」/「写到这里」：解析下一个 planned 节点 → 交续写抽屉（逐节点确认、落地即停）；
 *    抽屉流程在 continuation-drawer.ts（startToNextNodeFlow），这里只解析目标节点；
 *  - 章末钩子 L2 软提示：只问一次、可「以后不再问」（偏好记 data/outline-prefs-store）；钩子写进 plan.hook；
 *  - 节点间 ＋：在节点后补一个 planned 大节点（§13.8「先补下一个节点」）。
 * 状态全部在本工厂闭包内（无顶层 var，不 import 兄弟命令，跨域只经 ctx.commands / ctx.doc）。
 */
import type { TreeNode } from '@novel/contracts';
import {
  TO_NEXT_NODE_COPY,
  buildOutlineView,
  resolveToNextNode,
  type NextNodePlan,
  type OutlineView,
  type WorldTreeRepo,
} from '@novel/usecase';
import { getOutline, resetOutline, setOutline, type OutlineHookPrompt } from '../../ui/features/outline/outline-store';
import { setChrome } from '../../ui/features/chrome/chrome-store';
import { toast } from '../../ui/features/feedback/toast-bridge';
import { createLocalOutlinePrefsRepo, type OutlinePrefsRepo } from '../../data/outline-prefs-store';

export interface OutlineDeps {
  repo: WorldTreeRepo;
  currentBookId?: () => string;
  /** 章纲偏好（「以后不再问」/ 已问过的节点）；缺省用本地仓。 */
  prefs?: OutlinePrefsRepo;
}

export function createOutlineCommands(ctx: any, deps: OutlineDeps) {
  const repo = deps.repo;
  const prefs = deps.prefs ?? createLocalOutlinePrefsRepo();
  var seq = 0;
  var nodesCache: TreeNode[] = [];

  function currentBookId(): string {
    if (typeof deps.currentBookId === 'function') return deps.currentBookId();
    return (ctx.commands && ctx.commands.shelf && ctx.commands.shelf.getCurrentBookId && ctx.commands.shelf.getCurrentBookId()) || '';
  }

  function workId(): string {
    return currentBookId() || 'local';
  }

  function nowIso(): string {
    return new Date().toISOString();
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

  /** 章末钩子软提示：只看最后一个已落地的「章」（大节点）——没钩子、没问过、且没点过「以后不再问」才问一次。 */
  function pickHookPrompt(view: OutlineView | null): OutlineHookPrompt | null {
    if (!view || !view.cards.length) return null;
    try {
      if (prefs.get().noHookAsk) return null;
      var landed = view.cards.filter(function (c) {
        return c.progress === 'landed' && c.tier === 'major';
      });
      var last = landed[landed.length - 1];
      if (!last || last.hook || prefs.hasAsked(last.id)) return null;
      return { nodeId: last.id, label: last.label };
    } catch {
      return null;
    }
  }

  /** 读枝 + 节点 + 当前段落 → 章纲投影 → 推快照。返回视图（失败返 null）。 */
  async function load(): Promise<OutlineView | null> {
    var cur = getOutline();
    var wid = workId();
    try {
      var branches = await repo.listBranches(wid);
      var main = branches.find(function (b) { return b.isMain; }) || branches[0] || null;
      var nodes: TreeNode[] = main ? await repo.listNodes(main.id) : [];
      nodesCache = nodes;
      var view = buildOutlineView(main ? [main] : [], nodes, currentParas(), {
        currentId: cur.currentId || undefined,
        expandedVolumes: cur.expandedVolumes,
      });
      var selectedId = view.cards.some(function (c) { return c.id === cur.selectedId; }) ? cur.selectedId : view.currentId;
      setOutline({
        view: view,
        currentId: view.currentId,
        selectedId: selectedId,
        loading: false,
        error: '',
        bookId: wid,
        hookPrompt: pickHookPrompt(view),
      });
      return view;
    } catch {
      setOutline({ loading: false, error: '读取章纲失败（存储不可用）' });
      return null;
    }
  }

  /** 打开章纲（工作台互斥视图，不 push layerStack）；顶栏 seg 同步「章纲」。 */
  async function open(): Promise<OutlineView | null> {
    if (ctx.commands && ctx.commands.shelf && ctx.commands.shelf.showEditorLayer) ctx.commands.shelf.showEditorLayer();
    if (ctx.commands && ctx.commands.overview && ctx.commands.overview.isOpen && ctx.commands.overview.isOpen()) ctx.commands.overview.close();
    if (ctx.commands && ctx.commands.worldtree && ctx.commands.worldtree.isOpen && ctx.commands.worldtree.isOpen()) ctx.commands.worldtree.close();
    if (ctx.commands && ctx.commands.map && ctx.commands.map.isOpen && ctx.commands.map.isOpen()) ctx.commands.map.close();
    if (typeof document !== 'undefined') document.body.classList.add('outline-open');
    setChrome({ activeView: 'outline' });
    setOutline({ open: true, loading: true, error: '', hookPrompt: null });
    return load();
  }

  /** 关闭章纲（顶栏 seg 切回「列表」）：只改显隐，不改数据。 */
  function close(): void {
    if (typeof document !== 'undefined') document.body.classList.remove('outline-open');
    setOutline({ open: false, hookPrompt: null });
    setChrome({ activeView: 'editor' });
  }

  function isOpen(): boolean {
    return typeof document !== 'undefined' && document.body.classList.contains('outline-open');
  }

  /** 重读（正文改了进度可能变；外部事件后调）。 */
  async function refresh(): Promise<OutlineView | null> {
    if (!isOpen()) return getOutline().view;
    return load();
  }

  /** 选中（只做 UI 高亮，不改当前写作节点）。 */
  function select(id: string): void {
    var cur = getOutline();
    var next = cur.selectedId === id ? '' : id;
    setOutline({ selectedId: next || '' });
  }

  /** 卷折叠：点一下历史卷，展开/收起（当前卷恒展开，不参与）。 */
  function toggleVolume(volumeNo: number): void {
    var cur = getOutline();
    var v = Math.floor(Number(volumeNo));
    if (!Number.isFinite(v) || v < 1) return;
    var has = cur.expandedVolumes.indexOf(v) >= 0;
    var next = has ? cur.expandedVolumes.filter(function (x) { return x !== v; }) : cur.expandedVolumes.concat([v]);
    setOutline({ expandedVolumes: next });
    load();
  }

  /** 解析目标节点 → 起「写到下一节点」抽屉流程（逐节点确认、落地即停）。 */
  function startToNextNode(nodeId?: string, anchorEl?: any): { ok: boolean; code?: string; nodeId?: string } {
    var cur = getOutline();
    var view = cur.view;
    if (!view) return { ok: false, code: 'at-end' };
    var nextId = view.nextPlannedId;
    var target = nodeId
      ? view.cards.find(function (c) { return c.id === nodeId; })
      : view.cards.find(function (c) { return c.id === nextId; });
    if (!target) {
      toast(TO_NEXT_NODE_COPY.atEnd);
      return { ok: false, code: 'at-end' };
    }
    var beat = String(target.beat || '').trim();
    var nextNode: NextNodePlan = { beat: beat, plan: target.plan || null };
    var res = resolveToNextNode({ hasNext: true, nextNode: nextNode });
    if (!res.ok) {
      toast(res.code === 'no-plan' ? TO_NEXT_NODE_COPY.noPlan : TO_NEXT_NODE_COPY.atEnd);
      return { ok: false, code: res.code };
    }
    var nn: NextNodePlan = { label: target.label, beat: res.nextNode.beat || '', plan: res.nextNode.plan || null };
    var drawer = ctx.commands && ctx.commands.drawer;
    if (drawer && typeof drawer.startToNextNodeFlow === 'function') {
      drawer.startToNextNodeFlow({ id: target.id, nextNode: nn, anchorEl: anchorEl });
    }
    return { ok: true, nodeId: target.id };
  }

  /** 续写处「写到下一节点」：确保章纲已加载 → 从当前节点写向下一 planned。 */
  async function writeToNext(anchorEl?: any): Promise<{ ok: boolean; code?: string; nodeId?: string }> {
    if (!getOutline().view) await load();
    return startToNextNode(undefined, anchorEl);
  }

  /** 章纲卡「写到这里」：已落地 → 跳到它的正文段；已忽略 → 跳过；计划中 → 以它为目标写到下一节点。 */
  function writeHere(nodeId: string): { ok: boolean; code?: string; nodeId?: string } {
    var cur = getOutline();
    var card = cur.view ? cur.view.cards.find(function (c) { return c.id === nodeId; }) : null;
    if (!card) return { ok: false, code: 'at-end' };
    if (card.progress === 'landed') {
      var node = nodesCache.find(function (n) { return n.id === nodeId; });
      var ref = node && node.p_refs && node.p_refs.length ? node.p_refs[0] : '';
      if (ref && jumpToPara(ref)) return { ok: true, nodeId: nodeId };
      toast('这个节点还没有绑定正文段。');
      return { ok: false, code: 'no-para' };
    }
    if (card.progress === 'skipped') {
      toast('这个节点已忽略，跳过它写下一个。');
      return { ok: false, code: 'skipped' };
    }
    return startToNextNode(nodeId);
  }

  /** 在节点后补一个 planned 大节点（§13.8「要接着写，先补下一个节点」）。 */
  async function addAfter(afterId: string, beat: string): Promise<{ ok: boolean; nodeId?: string }> {
    var text = String(beat || '').trim();
    if (!text) return { ok: false };
    var cur = getOutline();
    var view = cur.view;
    var card = view ? view.cards.find(function (c) { return c.id === afterId; }) : null;
    if (!card) return { ok: false };
    var wid = workId();
    var branches = await repo.listBranches(wid);
    var main = branches.find(function (b) { return b.id === card!.branchId; }) || branches.find(function (b) { return b.isMain; }) || branches[0] || null;
    if (!main) {
      main = { id: card.branchId || 'main', workId: wid, name: '主线', isMain: true, createdAt: nowIso() };
      if (typeof repo.saveBranch === 'function') {
        var rb = await repo.saveBranch(main);
        if (!rb || !rb.ok) { toast('补节点失败（存储不可用）'); return { ok: false }; }
      }
    }
    seq += 1;
    var node: TreeNode = {
      id: 'tn-' + Date.now().toString(36) + '-' + seq,
      branchId: main.id,
      parentId: afterId,
      tier: 'major',
      beat: text,
      p_refs: [],
      progress: 'planned',
      snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
      factRefs: [],
      createdBy: 'human',
      createdAt: nowIso(),
    };
    var r = await repo.appendNode(node);
    if (!r || !r.ok) {
      toast(r && r.code === 'stale' ? '父节点不在同一分枝，没补上。' : '补节点失败（存储不可用）');
      return { ok: false };
    }
    await load();
    return { ok: true, nodeId: node.id };
  }

  /** 节点间 `＋`：弹输入框问一句下一节点走向 → 补在 afterId 后面（system 缺失时降级）。 */
  function askAddAfter(afterId: string): void {
    var sys = ctx.commands && ctx.commands.system;
    if (sys && typeof sys.openInputDlg === 'function') {
      sys.openInputDlg('补一个节点', '在它后面补一句：下一章要写什么？', '', function (val: any) {
        addAfter(afterId, String(val || ''));
      });
    }
  }

  /** 续写抽屉采纳后落地：把新段 id 记进 p_refs + 进度标 landed，并把当前写作节点推到这里。 */
  async function landNext(nodeId: string, paraIds: readonly string[]): Promise<{ ok: boolean }> {
    var ok = true;
    try {
      if (typeof repo.appendNodeRefs === 'function') {
        var r1 = await repo.appendNodeRefs(nodeId, paraIds || []);
        if (r1 && r1.ok === false) ok = false;
      }
      var r2 = await repo.updateNodeProgress(nodeId, 'landed');
      if (r2 && r2.ok === false) ok = false;
    } catch {
      ok = false;
    }
    if (ok) {
      setOutline({ currentId: nodeId });
      await load();
    }
    return { ok: ok };
  }

  /** 改节点走向（beat / plan）：端口没有该方法（旧仓）→ ok:false。 */
  async function updatePlan(nodeId: string, patch: { beat?: string; plan?: { when?: string; where?: string; hook?: string } }): Promise<{ ok: boolean }> {
    if (typeof repo.updateNodePlan !== 'function') return { ok: false };
    try {
      var r = await repo.updateNodePlan(nodeId, patch);
      if (r && r.ok) await load();
      return { ok: !!(r && r.ok) };
    } catch {
      return { ok: false };
    }
  }

  /** 章末钩子软提示作答：keep（写入 plan.hook）/ skip（这一章不问）/ never（以后不再问）。 */
  async function answerHook(choice: 'keep' | 'skip' | 'never', text?: string): Promise<{ ok: boolean }> {
    var cur = getOutline();
    var prompt = cur.hookPrompt;
    if (!prompt) return { ok: false };
    if (choice === 'keep') {
      var hook = String(text || '').trim();
      if (!hook) return { ok: false };
      var r = await updatePlan(prompt.nodeId, { plan: { hook: hook } });
      if (!r.ok) return { ok: false };
      try { prefs.markAsked(prompt.nodeId); } catch { /* 软偏好 */ }
      setOutline({ hookPrompt: null });
      return { ok: true };
    }
    try {
      if (choice === 'never') prefs.setNoHookAsk(true);
      prefs.markAsked(prompt.nodeId);
    } catch { /* 软偏好 */ }
    setOutline({ hookPrompt: null });
    return { ok: true };
  }

  /** 「跳到正文」：关章纲层 → 复用世界树的段落定位（切章 + 滚到 + 高亮）。 */
  function jumpToPara(paraId: string): boolean {
    if (!paraId) return false;
    close();
    var wt = ctx.commands && ctx.commands.worldtree;
    if (wt && typeof wt.jumpToPara === 'function') return !!wt.jumpToPara(paraId);
    return false;
  }

  function reset(): void {
    seq = 0;
    nodesCache = [];
    if (typeof document !== 'undefined') document.body.classList.remove('outline-open');
    resetOutline();
  }

  return {
    open, close, isOpen, refresh, select, toggleVolume, load, writeToNext, writeHere,
    startToNextNode, addAfter, askAddAfter, landNext, updatePlan, answerHook, jumpToPara, reset,
  };
}
