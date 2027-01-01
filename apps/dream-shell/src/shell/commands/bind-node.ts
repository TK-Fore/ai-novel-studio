/**
 * FR-03 章必绑节点 / FR-06 无树自由写（含 D11 启用判定）· 壳层命令。
 *
 * 启用世界树 = 作品存在 ≥1 个 tree_nodes 行（D11；老书迁移不建节点 → 不弹绑定条、
 * 不亮黄点、状态栏不显示「未绑定节点」，树视图顶部给「N 章未挂节点 · 从章建节点」软提示）。
 * 保存不阻断：字先存，再异步判定；绑定条三选一（A 绑当前节点 / B 按标题建节点并绑（默认）/
 * C 先不绑——本次有效，重新打开该章再次保存提醒一次，再点 C 不再提醒）。
 * 跨域只经 ctx.commands / ctx.doc；状态经 editor-store / chrome-store / bind-node-store / worldtree-store 推送。
 */
import type { TreeNode } from '@novel/contracts';
import type { WorldTreeRepo } from '@novel/usecase';
import { setEditor } from '../../ui/features/editor/editor-store';
import { setChrome } from '../../ui/features/chrome/chrome-store';
import { getBindNode, setBindNode, resetBindNode } from '../../ui/features/bind-node/bind-node-store';
import { isBindSkipped, markBindSkipped, clearBindSkipped } from '../../ui/features/bind-node/skip-store';
import { setWorldtree } from '../../ui/features/worldtree/worldtree-store';
import { toast } from '../../ui/features/feedback/toast-bridge';

export interface BindNodeDeps {
  repo: WorldTreeRepo;
  currentBookId?: () => string;
  now?: () => string;
}

function isUnbound(doc: any): boolean {
  return !!doc && !(typeof doc.nodeId === 'string' && doc.nodeId) && doc.pendingSplit !== true;
}

/** 未绑定章计数（pendingSplit 的章由 FR-04 待分节点占位卡接管，不算未绑定）。 */
export function unboundCountOf(docs: readonly any[]): number {
  return (docs || []).filter(isUnbound).length;
}

export function createBindNodeCommands(ctx: any, deps: BindNodeDeps) {
  const repo = deps.repo;
  var seq = 0;
  var suppress = false;
  var lastDocId = '';

  function commands() { return (ctx.commands || {}) as any; }
  function currentBookId(): string {
    if (typeof deps.currentBookId === 'function') return deps.currentBookId();
    return (commands().shelf && commands().shelf.getCurrentBookId && commands().shelf.getCurrentBookId()) || 'local';
  }
  function workId(): string { return currentBookId() || 'local'; }
  function nowIso(): string { return typeof deps.now === 'function' ? deps.now() : new Date().toISOString(); }
  function newId(prefix: string): string { seq += 1; return `${prefix}-${Date.now().toString(36)}-${seq}`; }
  function docs(): any[] { return (ctx.state && Array.isArray(ctx.state.docs) ? ctx.state.docs : (ctx.doc && ctx.doc.getDocs ? ctx.doc.getDocs() : [])) as any[]; }
  function activeDoc(): any {
    try {
      if (ctx.doc && typeof ctx.doc.getActiveDoc === 'function') return ctx.doc.getActiveDoc();
      if (ctx.state && typeof ctx.state.activeId === 'string') return docs().find((d) => d.id === ctx.state.activeId) || null;
    } catch { /* noop */ }
    return null;
  }
  function activeBranchId(): string {
    return (ctx.state && ctx.state.activeBranchId) || 'main';
  }

  /** 确保主线枝存在（直接写 / 从章建节点时老书可能还没有枝表行）。 */
  async function ensureMainBranch(wid: string): Promise<boolean> {
    const branches = await repo.listBranches(wid);
    if ((branches || []).some((b) => b.isMain || b.id === 'main')) return true;
    if (typeof repo.saveBranch !== 'function') return true;
    const r = await repo.saveBranch({ id: 'main', workId: wid, name: '主线', isMain: true, createdAt: nowIso() });
    return !r || r.ok !== false;
  }

  /** 读作品全部节点（跨所有枝，含枝表缺失时的 main 兜底）：启用判定 = 长度 ≥1。 */
  async function allNodes(wid: string): Promise<TreeNode[]> {
    const branches = await repo.listBranches(wid);
    const ids = new Set<string>((branches || []).map((b) => b.id));
    ids.add('main');
    ids.add(activeBranchId());
    let out: TreeNode[] = [];
    for (const id of ids) {
      const list = await repo.listNodes(id);
      if (Array.isArray(list)) out = out.concat(list);
    }
    return out;
  }
  async function isEnabled(wid: string): Promise<boolean> {
    try { return (await allNodes(wid)).length > 0; } catch { return false; }
  }

  function closeBar(): void {
    resetBindNode();
  }

  /** 同步状态栏「未绑定节点」、世界树入口黄点、树视图软提示。 */
  function syncIndicators(enabled: boolean, allDocs: any[]): void {
    const unbound = unboundCountOf(allDocs);
    setEditor({ bindWarn: enabled && unbound > 0 });
    setChrome({ worldtreeDot: enabled && unbound > 0 });
    if (commands().worldtree && typeof commands().worldtree.isOpen === 'function' && commands().worldtree.isOpen()) {
      setWorldtree({ softHint: unbound > 0 ? { unbound, enabled } : null });
    }
  }

  /** 打开绑定条：列当前枝最近节点（A 默认绑枝尾），B 为默认高亮。 */
  async function openBar(doc: any): Promise<void> {
    let branchNodes: TreeNode[] = [];
    try {
      branchNodes = (await repo.listNodes(activeBranchId())).slice();
    } catch { branchNodes = []; }
    const recent = branchNodes.slice(-5).reverse().map((n) => ({ id: n.id, label: n.beat || '未命名节点' }));
    setBindNode({
      open: true,
      docId: doc.id,
      docTitle: doc.title || '无题',
      currentNodeId: branchNodes.length ? branchNodes[branchNodes.length - 1]!.id : '',
      currentNodeLabel: branchNodes.length ? (branchNodes[branchNodes.length - 1]!.beat || '未命名节点') : '',
      recentNodes: recent,
      choice: 'B',
    });
    // 状态栏提示在绑定条开着时也应可见（FR-03 规则 2）
    setEditor({ bindWarn: true });
    setChrome({ worldtreeDot: true });
  }

  /** 保存后钩子（不阻断保存）：由 session.persistNow 调用。 */
  async function onChapterSaved(): Promise<void> {
    if (suppress) return;
    const doc = activeDoc();
    const allDocs = docs();
    const wid = workId();
    try {
      const enabled = await isEnabled(wid);
      syncIndicators(enabled, allDocs);
      if (!enabled || !doc) { closeBar(); return; }
      // 切章重开：清掉该章的 C 标记，下次保存再提醒一次；再点 C 则重新标记
      if (lastDocId !== doc.id) {
        clearBindSkipped(wid, doc.id);
        lastDocId = doc.id;
      }
      if (!isUnbound(doc)) { closeBar(); return; }
      if (isBindSkipped(wid, doc.id)) { closeBar(); return; }
      await openBar(doc);
    } catch { /* 判定失败不打断写稿 */ }
  }

  /** 把绑定结果写回章并落盘，刷新指示位与世界树。 */
  async function commitBind(docId: string, nodeId: string, message: string): Promise<{ ok: boolean }> {
    const allDocs = docs();
    const hit = allDocs.find((d) => d.id === docId);
    if (!hit) { closeBar(); return { ok: false }; }
    hit.nodeId = nodeId;
    delete hit.pendingSplit;
    suppress = true;
    try {
      if (commands().session && typeof commands().session.persistNow === 'function') commands().session.persistNow();
      if (commands().shelf && typeof commands().shelf.flushCurrentBookSync === 'function') await commands().shelf.flushCurrentBookSync();
    } finally { suppress = false; }
    closeBar();
    syncIndicators(true, allDocs);
    if (commands().worldtree && typeof commands().worldtree.refresh === 'function') await commands().worldtree.refresh();
    toast(message);
    return { ok: true };
  }

  /** A：绑到当前节点（当前枝最近节点）。 */
  async function bindCurrent(): Promise<{ ok: boolean }> {
    const bar = getBindNode();
    if (!bar.currentNodeId) return { ok: false };
    return commitBind(bar.docId, bar.currentNodeId, `已绑到「${bar.currentNodeLabel}」`);
  }

  /** B：按章标题新建空节点并绑（tier=minor / progress=planned；挂在枝尾节点之后）。 */
  async function bindNew(): Promise<{ ok: boolean; nodeId?: string }> {
    const bar = getBindNode();
    const doc = docs().find((d) => d.id === bar.docId) || activeDoc();
    if (!doc) { closeBar(); return { ok: false }; }
    const wid = workId();
    const branchId = activeBranchId();
    if (!(await ensureMainBranch(wid))) { toast('绑定失败（存储不可用）'); return { ok: false }; }
    let branchNodes: TreeNode[] = [];
    try { branchNodes = (await repo.listNodes(branchId)) || []; } catch { /* noop */ }
    const parent = branchNodes.length ? branchNodes[branchNodes.length - 1]! : null;
    const node: TreeNode = {
      id: newId('tn'),
      branchId,
      parentId: parent ? parent.id : null,
      tier: parent ? 'minor' : 'major',
      beat: doc.title || '无题',
      p_refs: [],
      progress: 'planned',
      snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
      factRefs: [],
      createdBy: 'human',
      createdAt: nowIso(),
    };
    try {
      const r = await repo.appendNode(node);
      if (!r || !r.ok) { toast('绑定失败（存储不可用）'); return { ok: false }; }
    } catch { toast('绑定失败（存储不可用）'); return { ok: false }; }
    await commitBind(doc.id, node.id, '已按章名建节点并绑定');
    return { ok: true, nodeId: node.id };
  }

  /** C：先不绑（本次有效；状态栏保留提示）。 */
  function skipOnce(): void {
    const bar = (typeof window !== 'undefined' ? null : null); // 保底：从 store 读（见下）
    void bar;
    const snap = getBindNode();
    if (snap.docId) markBindSkipped(workId(), snap.docId);
    closeBar();
    syncIndicators(true, docs());
  }

  /** D11 / FR-03 规则 6：从已有章节建节点并绑定（启用世界树）。 */
  async function createNodesFromChapters(): Promise<{ ok: boolean; count: number }> {
    const wid = workId();
    const branchId = activeBranchId();
    if (!(await ensureMainBranch(wid))) { toast('启用世界树失败（存储不可用）'); return { ok: false, count: 0 }; }
    const allDocs = docs();
    const targets = allDocs.filter(isUnbound);
    if (!targets.length) return { ok: false, count: 0 };
    let branchNodes: TreeNode[] = [];
    try { branchNodes = (await repo.listNodes(branchId)) || []; } catch { /* noop */ }
    let parentId = branchNodes.length ? branchNodes[branchNodes.length - 1]!.id : null;
    for (const d of targets) {
      const node: TreeNode = {
        id: newId('tn'),
        branchId,
        parentId,
        tier: parentId ? 'minor' : 'major',
        beat: d.title || '无题',
        p_refs: [],
        progress: 'planned',
        snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
        factRefs: [],
        createdBy: 'human',
        createdAt: nowIso(),
      };
      const r = await repo.appendNode(node);
      if (!r || !r.ok) { toast('启用世界树失败（存储不可用）'); return { ok: false, count: 0 }; }
      d.nodeId = node.id;
      delete d.pendingSplit;
      parentId = node.id;
    }
    suppress = true;
    try {
      if (commands().session && typeof commands().session.persistNow === 'function') commands().session.persistNow();
      if (commands().shelf && typeof commands().shelf.flushCurrentBookSync === 'function') await commands().shelf.flushCurrentBookSync();
    } finally { suppress = false; }
    closeBar();
    syncIndicators(true, allDocs);
    if (commands().worldtree && typeof commands().worldtree.refresh === 'function') await commands().worldtree.refresh();
    toast(`已启用世界树：${targets.length} 章已建节点并绑定`);
    return { ok: true, count: targets.length };
  }

  /** FR-06 / FR-03 规则 4：「直接写」首次保存静默建「起点」并绑定（不弹窗）。 */
  async function ensureOriginNode(): Promise<{ ok: boolean; nodeId?: string }> {
    const wid = workId();
    const branchId = activeBranchId();
    if (await isEnabled(wid)) return { ok: true };
    if (!(await ensureMainBranch(wid))) return { ok: false };
    const node: TreeNode = {
      id: newId('tn'),
      branchId,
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
    try {
      const r = await repo.appendNode(node);
      if (!r || !r.ok) return { ok: false };
    } catch { return { ok: false }; }
    const doc = activeDoc();
    if (doc) { doc.nodeId = node.id; delete doc.pendingSplit; }
    suppress = true;
    try {
      if (commands().session && typeof commands().session.persistNow === 'function') commands().session.persistNow();
      if (commands().shelf && typeof commands().shelf.flushCurrentBookSync === 'function') await commands().shelf.flushCurrentBookSync();
    } finally { suppress = false; }
    syncIndicators(true, docs());
    return { ok: true, nodeId: node.id };
  }

  return {
    onChapterSaved, isEnabled, allNodes, unboundCount: () => unboundCountOf(docs()),
    bindCurrent, bindNew, skipOnce, closeBar, createNodesFromChapters, ensureOriginNode, syncIndicators,
  };
}
