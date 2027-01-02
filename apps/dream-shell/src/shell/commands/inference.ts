/**
 * commands/inference.ts（v1.2 · FR-13 节点形态）：AI 出节点候选 → 三选一 → 确认动作三选。
 *
 * 流程（PRD FR-13 规则 2）：
 *   节点候选（2–3 个 beat 方案）→ 三选一（暂存，**不点不入库**）
 *     → 确认后动作三选：追加到当前枝（新建节点）/ 分岔并追加（新枝 + 新节点）/ 不要
 *   - 离线 / 模型失败 → `seedNodeCandidates` 降级候选（确定性、可单测）；
 *   - 「追加」用 `repo.appendNode`；「分岔并追加」先 `ctx.commands.worldtree.forkAt`（单事务）再在新枝头下挂节点；
 *   - 一条 ⌘Z 可退：`undoLast()` 删掉刚追加的节点（minor + planned 才允许，与 §13.1 口径一致）。
 * 「梦境 → 推演」改名（FR-13 规则 1）：内部标识 dream 保留，本命令域即推演的节点形态入口。
 */
import type { TreeNode } from '@novel/contracts';
import { toast } from '../../ui/features/feedback/toast-bridge';
import { getActiveAdapter } from '../model-settings';

export interface InferenceDeps {
  treeRepo: any;
  currentBookId(): string;
  uid(prefix?: string): string;
  nowIso(): string;
  activeDoc(): { id: string; title: string; paras: any[] } | null;
}

export interface InferenceCandidate {
  id: string;
  beat: string;
}

/** 离线降级候选：从上一节点走向派生 3 个确定性方向（不调模型也能走完整流程）。 */
export function seedNodeCandidates(prevBeat: string): string[] {
  const base = String(prevBeat || '').trim().slice(0, 16);
  const b1 = base ? `${base}——意外来客打乱计划` : '意外来客打乱计划';
  const b2 = base ? `${base}之后，后果在次日显现` : '时间跳到次日，后果显现';
  const b3 = base ? `另一条线逼近：${base}的代价` : '另一条线逼近，代价浮现';
  return [b1, b2, b3];
}

/** 从模型输出解析候选（JSON 数组；失败回退到文本行拆分）。 */
export function parseCandidates(text: string): string[] {
  const raw = String(text || '');
  let list: string[] = [];
  try {
    const v = JSON.parse(raw.slice(raw.indexOf('['), raw.lastIndexOf(']') + 1)) as unknown;
    if (Array.isArray(v)) list = v.map((x) => String(x));
  } catch {
    list = raw.split(/\n+/).map((s) => s.replace(/^[\s\-–*\d.、()（）]+/, '').trim());
  }
  return list.map((s) => s.trim()).filter(Boolean).slice(0, 3);
}

export function createInferenceCommands(ctx: any, deps: InferenceDeps) {
  var candidates: InferenceCandidate[] = [];
  var stagedBeat = '';
  var lastNodeId = '';

  function treeRepo(): any {
    return deps.treeRepo || ((ctx.commands || {}).worldtree || {}).repo || null;
  }

  function workId(): string {
    return deps.currentBookId() || 'local';
  }

  function activeBranchId(): string {
    return (ctx.state && ctx.state.activeBranchId) || 'main';
  }

  async function tailNode(branchId: string): Promise<TreeNode | null> {
    const repo = treeRepo();
    if (!repo) return null;
    const nodes = (await repo.listNodes(branchId)) || [];
    if (!nodes.length) return null;
    return nodes[nodes.length - 1] as TreeNode;
  }

  function lastParaText(max = 300): string {
    const d = deps.activeDoc();
    const paras = (d && Array.isArray(d.paras) ? d.paras : []).filter((p: any) => String(p && p.text ? p.text : '').trim());
    const last = paras[paras.length - 1];
    return String(last && last.text ? last.text : '').slice(-max);
  }

  /** 生成节点候选（2–3 个 beat 方案）：模型优先，离线/失败 → 确定性降级候选。 */
  async function generate(): Promise<InferenceCandidate[]> {
    const tail = await tailNode(activeBranchId());
    const prevBeat = tail ? String(tail.beat || '') : '';
    let beats: string[] = [];
    const adapter = getActiveAdapter();
    if (adapter && typeof adapter.generate === 'function') {
      try {
        const req = {
          messages: [
            { role: 'system' as const, content: '你是小说推演助手。给出 3 个不同的下一步情节走向（beat），每个不超过 20 字，只输出 JSON 数组，如 ["...","...","..."]。' },
            { role: 'user' as const, content: `当前节点走向：${prevBeat || '（起点）'}\n最近正文：${lastParaText()}` },
          ],
        };
        const text = await adapter.generate(req, {});
        beats = parseCandidates(text);
      } catch {
        beats = [];
      }
    }
    if (!beats.length) beats = seedNodeCandidates(prevBeat);
    candidates = beats.slice(0, 3).map((beat, i) => ({ id: `inf-${i + 1}`, beat }));
    stagedBeat = '';
    return candidates;
  }

  /** 三选一：只暂存，不入库（不 commit 不落库）。 */
  function pick(index: number): string {
    const hit = candidates[Number(index)];
    stagedBeat = hit ? hit.beat : '';
    return stagedBeat;
  }

  function staged(): string {
    return stagedBeat;
  }

  function list(): InferenceCandidate[] {
    return candidates.slice();
  }

  function makeNode(branchId: string, parentId: string | null, beat: string): TreeNode {
    return {
      id: deps.uid('tn'),
      branchId,
      parentId,
      tier: parentId ? 'minor' : 'major',
      beat,
      p_refs: [],
      progress: 'planned',
      snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
      factRefs: [],
      createdBy: 'ai',
      createdAt: deps.nowIso(),
    };
  }

  /** 在某枝尾（或指定父节点下）追加一个 planned 小节点。 */
  async function appendToBranch(branchId: string, parentId: string | null, beat: string): Promise<{ ok: boolean; nodeId?: string }> {
    const repo = treeRepo();
    if (!repo || typeof repo.appendNode !== 'function') return { ok: false };
    const node = makeNode(branchId, parentId, beat);
    const r = await repo.appendNode(node);
    if (!r || !r.ok) return { ok: false };
    lastNodeId = node.id;
    return { ok: true, nodeId: node.id };
  }

  /** 确认后动作三选（PRD FR-13 规则 2）。'none' 不入库。 */
  async function commit(action: 'append' | 'fork' | 'none'): Promise<{ ok: boolean; branchId?: string; nodeId?: string }> {
    const beat = stagedBeat.trim();
    if (action === 'none' || !beat) {
      stagedBeat = '';
      candidates = [];
      return { ok: action === 'none' };
    }
    const branchId = activeBranchId();
    if (action === 'append') {
      const tail = await tailNode(branchId);
      const r = await appendToBranch(branchId, tail ? tail.id : null, beat);
      if (!r.ok) { toast('推演节点写入失败（存储不可用）'); return { ok: false }; }
      stagedBeat = '';
      candidates = [];
      toast(`已追加节点：${beat}`);
      return { ok: true, branchId, nodeId: r.nodeId };
    }
    // 分岔并追加：先单事务分岔（当前枝尾），再在新枝头下挂新节点
    const tail = await tailNode(branchId);
    if (!tail) return { ok: false };
    const wt = (ctx.commands || {}).worldtree;
    if (!wt || typeof wt.forkAt !== 'function') return { ok: false };
    const fr = await wt.forkAt(tail.id, {});
    if (!fr || !fr.ok || !fr.branchId) { toast('分岔失败，未写入推演节点'); return { ok: false }; }
    const r = await appendToBranch(fr.branchId, fr.nodeId || tail.id, beat);
    if (!r.ok) { toast('推演节点写入失败（存储不可用）'); return { ok: false }; }
    stagedBeat = '';
    candidates = [];
    toast(`已分岔并追加节点：${beat}`);
    return { ok: true, branchId: fr.branchId, nodeId: r.nodeId };
  }

  /** 一条 ⌘Z 可退：删掉刚追加的节点（minor + planned 才允许）。 */
  async function undoLast(): Promise<{ ok: boolean }> {
    if (!lastNodeId) return { ok: false };
    const repo = treeRepo();
    if (!repo || typeof repo.deleteNode !== 'function') return { ok: false };
    const r = await repo.deleteNode(lastNodeId);
    if (!r || !r.ok) return { ok: false };
    const id = lastNodeId;
    lastNodeId = '';
    toast(`已撤销推演节点 ${id.slice(0, 6)}…`);
    return { ok: true };
  }

  /** 完整入口：生成候选 → 三选一 → 动作三选（UI 走现有 showSheet，零新样式）。 */
  async function open(): Promise<{ ok: boolean }> {
    const sheet = ((ctx.commands || {}).chapters || {}).showSheet;
    if (typeof sheet !== 'function') return { ok: false };
    const cands = await generate();
    if (!cands.length) return { ok: false };
    return await new Promise((resolve) => {
      sheet({
        title: '推演 · 下一步节点走向（三选一）',
        items: cands.map((c, i) => ({
          label: c.beat,
          sub: `候选 ${i + 1}`,
          onPick: function () {
            pick(i);
            sheet({
              title: `暂存走向「${c.beat}」· 确认后动作（不点不入库）`,
              items: [
                { label: '追加到当前枝', sub: '在当前枝尾新建一个 planned 节点', onPick: function () { void commit('append').then(() => resolve({ ok: true })); } },
                { label: '分岔并追加', sub: '建新枝，并把新节点落在该枝', onPick: function () { void commit('fork').then((r) => resolve({ ok: !!r.ok })); } },
                { label: '不要', sub: '丢弃这次走向，什么都不写', danger: true, onPick: function () { void commit('none'); resolve({ ok: true }); } },
              ],
            });
          },
        })),
      });
      resolve({ ok: true });
    });
  }

  function reset(): void {
    candidates = [];
    stagedBeat = '';
    lastNodeId = '';
  }

  return { open, generate, pick, staged, list, commit, undoLast, reset };
}
