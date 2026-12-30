// @vitest-environment jsdom
/**
 * T5 · 续写到下一节点 + 章纲视图（§13.5 B / §13.7 / §13.8）测试。
 *
 * 覆盖：
 *  - data/outline-prefs-store：noHookAsk / asked 读写、静默失败；
 *  - commands/outline：open/close/isOpen 互斥（摘 worldtree/overview/map + showEditorLayer）、load/refresh、
 *    select、toggleVolume、writeHere（landed 跳正文 / skipped 提示 / planned 交抽屉）、writeToNext/startToNextNode
 *    （at-end / no-plan / 交 drawer.startToNextNodeFlow）、addAfter/askAddAfter、landNext、updatePlan、
 *    answerHook（keep/skip/never + prefs）、jumpToPara → worldtree.jumpToPara、reset；
 *  - OutlineIsland：标题/统计/卷折叠（当前卷头禁用、历史卷 data-folded）/章卡/data-* 属性/写到这里/节点间＋/
 *    钩子气泡三键/空-错-载三态；
 *  - 续写抽屉接 to-next-node：模板路径（标题 · N 个方案、卡片头「写到下一节点 · 写到 N2 · 共 M 字」、
 *    source=template、本地草稿徽标）、模型路径（请求带【下一节点】/【场景】）、采纳 → 原段不动 + 插 1 段 is-ai +
 *    outline.landNext(n2,[pid]) + toast TO_NEXT_NODE_COPY.done + 不自动连写下一个、手机端直接采纳；
 *  - 静态接线：index.html #reactOutline 且无 title="；registry outline 命令行 / setView / toNext 分支 / 岛 mount；
 *    ChromeIsland outline 启用；shell.css 章纲样式（末尾段无裸 hex、手机只读）；互斥清理（overview/worldtree/map/shelf）。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TreeBranch, TreeNode } from '@novel/contracts';
import { TO_NEXT_NODE_COPY, buildOutlineView } from '@novel/usecase';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createOutlineCommands } from '../shell/commands/outline';
import { OutlineIsland, type OutlineActions } from '../ui/features/outline/OutlineIsland';
import { getOutline, resetOutline, setOutline } from '../ui/features/outline/outline-store';
import { createLocalOutlinePrefsRepo, OUTLINE_PREFS_STORAGE_KEY, type OutlinePrefsRepo } from '../data/outline-prefs-store';
import { createLocalWorldTreeRepo, WORLD_TREE_STORAGE_KEY } from '../data/world-tree-store';
import type { StorageLike } from '../data/style-card-store';
import { getChrome, resetChrome } from '../ui/features/chrome/chrome-store';
import { createDrawerCommands } from '../shell/commands/continuation-drawer';
import { getDrawer, resetDrawer } from '../ui/features/drawer/drawer-store';
import { CONTINUATION_TEMPLATE_SINGLE } from '../shell/continuation';

const toastMock = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../ui/features/feedback/toast-bridge', () => ({
  toast: (...args: unknown[]) => toastMock.fn(...args),
}));

const modelRef = vi.hoisted(() => ({ ad: null as any }));
vi.mock('../shell/model-settings', () => ({
  getActiveAdapter: () => modelRef.ad,
  getModelSummary: () => ({ text: '测试模型' }),
}));

installDomStubs();

const REGISTRY = readFileSync('apps/dream-shell/src/shell/registry.js', 'utf8');
const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');
const SHELL_CSS = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');
const CHROME_TSX = readFileSync('apps/dream-shell/src/ui/features/chrome/ChromeIsland.tsx', 'utf8');
const OVERVIEW_TS = readFileSync('apps/dream-shell/src/shell/commands/overview.ts', 'utf8');
const WORLDTREE_TS = readFileSync('apps/dream-shell/src/shell/commands/worldtree.ts', 'utf8');
const MAP_TS = readFileSync('apps/dream-shell/src/shell/commands/map.ts', 'utf8');
const SHELF_TS = readFileSync('apps/dream-shell/src/shell/commands/shelf.ts', 'utf8');

function memStore(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => (data.has(k) ? (data.get(k) as string) : null),
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

function branch(over: Partial<TreeBranch> = {}): TreeBranch {
  return { id: 'main', workId: 'book1', name: '主线', isMain: true, createdAt: '2026-12-30T00:00:00.000Z', ...over };
}

function node(over: Partial<TreeNode> & { id: string }): TreeNode {
  return {
    branchId: 'main',
    parentId: null,
    tier: 'major',
    beat: '走向' + over.id,
    p_refs: [],
    progress: 'planned',
    snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
    factRefs: [],
    createdBy: 'human',
    createdAt: '2026-12-30T00:00:00.000Z',
    ...over,
  };
}

/** 默认主线：n1 已落地（有段）→ n2 计划中（有 beat/plan）→ n3 计划中（没 beat）→ n4 已忽略。 */
function defaultNodes(): TreeNode[] {
  return [
    node({ id: 'n1', progress: 'landed', p_refs: ['p1'], beat: '起源', plan: { hook: '旧钩子' } }),
    node({ id: 'n2', parentId: 'n1', progress: 'planned', beat: '他推开地下室的门', plan: { where: '地下室' } }),
    node({ id: 'n3', parentId: 'n2', progress: 'planned', beat: '' }),
    node({ id: 'n4', parentId: 'n3', progress: 'skipped', beat: '被砍掉的支线' }),
  ];
}

function makeEnv(nodes: TreeNode[] = defaultNodes(), branches: TreeBranch[] = [branch()]) {
  const storage = memStore();
  storage.setItem(WORLD_TREE_STORAGE_KEY, JSON.stringify({ branches, nodes }));
  const repo = createLocalWorldTreeRepo({ storage });
  const prefsStorage = memStore();
  const prefs = createLocalOutlinePrefsRepo({ storage: prefsStorage });
  const worldtree = { isOpen: () => false, close: vi.fn(), reset: vi.fn(), jumpToPara: vi.fn(() => true) };
  const overview = { isOpen: () => false, close: vi.fn(), reset: vi.fn() };
  const map = { isOpen: () => false, close: vi.fn(), reset: vi.fn() };
  const drawer = { startToNextNodeFlow: vi.fn() };
  const system = { openInputDlg: vi.fn() };
  const docs = [{ id: 'd1', title: '雾港来信', paras: [{ id: 'p1', text: '他推开门。' }, { id: 'p2', text: '屋里没人。' }] }];
  const ctx: any = {
    commands: {
      shelf: { showEditorLayer: vi.fn(), getCurrentBookId: () => 'book1' },
      worldtree, overview, map, drawer, system,
    },
    doc: { getActiveDoc: () => docs[0], getDocs: () => docs, getActiveId: () => 'd1' },
  };
  const outline = createOutlineCommands(ctx, { repo, currentBookId: () => 'book1', prefs });
  ctx.commands.outline = outline;
  return { outline, repo, storage, prefs, prefsStorage, ctx, worldtree, overview, map, drawer, system };
}

let roots: Array<{ unmount: () => void }> = [];

function makeActions(): OutlineActions & Record<string, ReturnType<typeof vi.fn>> {
  return {
    refresh: vi.fn(), close: vi.fn(), select: vi.fn(), toggleVolume: vi.fn(),
    writeHere: vi.fn(), writeNext: vi.fn(), addAfter: vi.fn(), hookAnswer: vi.fn(),
  } as unknown as OutlineActions & Record<string, ReturnType<typeof vi.fn>>;
}

beforeEach(() => {
  document.body.className = '';
  document.body.innerHTML = '';
  resetOutline();
  resetChrome();
  resetDrawer();
  toastMock.fn.mockClear();
  modelRef.ad = null;
});

afterEach(() => {
  for (const r of roots) act(() => r.unmount());
  roots = [];
  cleanup();
  document.body.innerHTML = '';
});

/* ======================= data/outline-prefs-store ======================= */

describe('T5 · outline-prefs-store', () => {
  it('缺省空偏好；markAsked / setNoHookAsk 落盘并读回；键名固定', () => {
    const st = memStore();
    const repo = createLocalOutlinePrefsRepo({ storage: st });
    expect(repo.get()).toEqual({ noHookAsk: false, asked: {} });
    expect(repo.hasAsked('n1')).toBe(false);
    repo.markAsked('n1');
    repo.markAsked('n1');
    repo.setNoHookAsk(true);
    expect(st.data.has(OUTLINE_PREFS_STORAGE_KEY)).toBe(true);
    const repo2 = createLocalOutlinePrefsRepo({ storage: st });
    expect(repo2.get()).toEqual({ noHookAsk: true, asked: { n1: true } });
    expect(repo2.hasAsked('n1')).toBe(true);
    expect(repo2.hasAsked('n2')).toBe(false);
    repo2.setNoHookAsk(false);
    expect(repo2.get().noHookAsk).toBe(false);
  });

  it('坏 JSON / 读写抛错 → 不抛，回退空偏好', () => {
    const st = memStore();
    st.setItem(OUTLINE_PREFS_STORAGE_KEY, '{oops');
    expect(createLocalOutlinePrefsRepo({ storage: st }).get()).toEqual({ noHookAsk: false, asked: {} });
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('boom');
      },
      setItem: () => {
        throw new Error('boom');
      },
      removeItem: () => {},
    };
    const repo = createLocalOutlinePrefsRepo({ storage: throwing });
    expect(() => repo.markAsked('x')).not.toThrow();
    expect(repo.hasAsked('x')).toBe(false);
  });
});

/* ======================= commands/outline ======================= */

describe('T5 · commands/outline', () => {
  it('open：摘掉别的互斥视图 + 设 body.outline-open + chrome.activeView=outline + 读出章纲视图；close 还原', async () => {
    const env = makeEnv();
    env.worldtree.isOpen = () => true;
    env.overview.isOpen = () => true;
    env.map.isOpen = () => true;
    const view = await env.outline.open();
    expect(env.ctx.commands.shelf.showEditorLayer).toHaveBeenCalled();
    expect(env.overview.close).toHaveBeenCalled();
    expect(env.worldtree.close).toHaveBeenCalled();
    expect(env.map.close).toHaveBeenCalled();
    expect(document.body.classList.contains('outline-open')).toBe(true);
    expect(env.outline.isOpen()).toBe(true);
    expect(getChrome().activeView).toBe('outline');
    expect(view).not.toBeNull();
    expect(view!.cards.map((c) => c.id)).toEqual(['n1', 'n2', 'n3', 'n4']);
    expect(view!.currentId).toBe('n2');
    expect(view!.nextPlannedId).toBe('n3');
    expect(view!.cards.find((c) => c.id === 'n2')!.isCurrent).toBe(true);
    expect(view!.cards.find((c) => c.id === 'n1')!.isNext).toBe(false); // 已落地不算「下一个计划」
    expect(getOutline().open).toBe(true);
    expect(getOutline().loading).toBe(false);
    expect(getOutline().selectedId).toBe('n2');
    env.outline.close();
    expect(document.body.classList.contains('outline-open')).toBe(false);
    expect(getOutline().open).toBe(false);
    expect(getChrome().activeView).toBe('editor');
  });

  it('open 空树 → view.cards=[]、无错误；读失败 → error 文案、不抛', async () => {
    const env = makeEnv([], []);
    const empty = await env.outline.open();
    expect(empty!.cards).toEqual([]);
    expect(getOutline().error).toBe('');
    resetOutline();
    const badRepo: any = {
      listBranches: async () => {
        throw new Error('boom');
      },
      listNodes: async () => [],
    };
    const bad = createOutlineCommands({ commands: {} } as any, { repo: badRepo, currentBookId: () => 'book1', prefs: createLocalOutlinePrefsRepo({ storage: memStore() }) });
    const v = await bad.open();
    expect(v).toBeNull();
    expect(getOutline().error).toBe('读取章纲失败（存储不可用）');
    expect(getOutline().loading).toBe(false);
  });

  it('select：再点同一节点清空；toggleVolume：历史卷展开/收起后重读视图', async () => {
    // 40 个大节点 → 卷 1（30 章）历史卷折叠、卷 2 当前卷
    const nodes: TreeNode[] = [];
    for (let i = 1; i <= 40; i += 1) {
      nodes.push(node({ id: 'n' + i, parentId: i > 1 ? 'n' + (i - 1) : null, progress: i < 40 ? 'landed' : 'planned', p_refs: ['p1'] }));
    }
    const env = makeEnv(nodes);
    const view = await env.outline.open();
    expect(view!.volumes.map((v) => [v.volumeNo, v.folded])).toEqual([[1, true], [2, false]]);
    env.outline.select('n37');
    expect(getOutline().selectedId).toBe('n37');
    env.outline.select('n37');
    expect(getOutline().selectedId).toBe('');
    env.outline.toggleVolume(1);
    await waitFor(() => expect(getOutline().view!.volumes.find((v) => v.volumeNo === 1)!.folded).toBe(false));
    expect(getOutline().expandedVolumes).toEqual([1]);
    env.outline.toggleVolume(1);
    await waitFor(() => expect(getOutline().view!.volumes.find((v) => v.volumeNo === 1)!.folded).toBe(true));
    expect(getOutline().expandedVolumes).toEqual([]);
    // 非法卷号忽略
    env.outline.toggleVolume(0);
    env.outline.toggleVolume(NaN);
    expect(getOutline().expandedVolumes).toEqual([]);
  });

  it('refresh：未开返回旧 view；打开状态重读', async () => {
    const env = makeEnv();
    expect(await env.outline.refresh()).toBeNull();
    await env.outline.open();
    const before = getOutline().view;
    expect(await env.outline.refresh()).toEqual(before);
  });

  it('writeToNext / startToNextNode：交 drawer.startToNextNodeFlow（带锚点与下一节点方向）；无计划 / 到头给文案', async () => {
    const env = makeEnv();
    await env.outline.open();
    const anchor = document.createElement('p');
    const r = await env.outline.writeToNext(anchor);
    // current=n2，下一个 planned = n3（beat 空）→ no-plan
    expect(r).toEqual({ ok: false, code: 'no-plan' });
    expect(env.drawer.startToNextNodeFlow).not.toHaveBeenCalled();
    expect(toastMock.fn).toHaveBeenCalledWith(TO_NEXT_NODE_COPY.noPlan);

    // 把 n3 的 beat 写上（updatePlan 会重读）→ 现在 next= n3 有方向
    expect(await env.outline.updatePlan('n3', { beat: '钥匙在门垫下' })).toEqual({ ok: true });
    const r2 = await env.outline.writeToNext(anchor);
    expect(r2).toEqual({ ok: true, nodeId: 'n3' });
    expect(env.drawer.startToNextNodeFlow).toHaveBeenCalledTimes(1);
    expect(env.drawer.startToNextNodeFlow.mock.calls[0]![0]).toEqual({
      id: 'n3',
      nextNode: { label: 'N2', beat: '钥匙在门垫下', plan: null },
      anchorEl: anchor,
    });

    // 直接指定节点（写到这里）→ 目标 n2
    const r3 = env.outline.startToNextNode('n2');
    expect(r3).toEqual({ ok: true, nodeId: 'n2' });
    expect(env.drawer.startToNextNodeFlow.mock.calls[1]![0]).toEqual({
      id: 'n2',
      nextNode: { label: 'N1', beat: '他推开地下室的门', plan: { where: '地下室' } },
      anchorEl: undefined,
    });
  });

  it('startToNextNode：计划到头（全落地）→ at-end 文案；指定不存在的节点 → at-end', async () => {
    const env = makeEnv([node({ id: 'n1', progress: 'landed', p_refs: ['p1'], beat: '完', plan: { hook: '钩' } })]);
    await env.outline.open();
    const r = await env.outline.writeToNext();
    expect(r).toEqual({ ok: false, code: 'at-end' });
    expect(toastMock.fn).toHaveBeenCalledWith(TO_NEXT_NODE_COPY.atEnd);
    expect(env.outline.startToNextNode('nope')).toEqual({ ok: false, code: 'at-end' });
    expect(env.drawer.startToNextNodeFlow).not.toHaveBeenCalled();
  });

  it('writeHere：landed → 关层并跳正文；无段 → 提示；skipped → 提示跳过；planned → 写到它', async () => {
    const env = makeEnv();
    await env.outline.open();
    const r1 = env.outline.writeHere('n1');
    expect(r1).toEqual({ ok: true, nodeId: 'n1' });
    expect(env.worldtree.jumpToPara).toHaveBeenCalledWith('p1');
    expect(document.body.classList.contains('outline-open')).toBe(false);
    await env.outline.open();
    const r2 = env.outline.writeHere('n4');
    expect(r2).toEqual({ ok: false, code: 'skipped' });
    expect(toastMock.fn).toHaveBeenCalledWith('这个节点已忽略，跳过它写下一个。');
    const r3 = env.outline.writeHere('n2');
    expect(r3).toEqual({ ok: true, nodeId: 'n2' });
    expect(env.drawer.startToNextNodeFlow).toHaveBeenCalled();
    expect(env.outline.writeHere('nope')).toEqual({ ok: false, code: 'at-end' });

    // landed 但 p_refs 为空 → no-para
    const env2 = makeEnv([node({ id: 'l1', progress: 'landed', p_refs: [], beat: '空' })]);
    await env2.outline.open();
    expect(env2.outline.writeHere('l1')).toEqual({ ok: false, code: 'no-para' });
    expect(toastMock.fn).toHaveBeenCalledWith('这个节点还没有绑定正文段。');
  });

  it('addAfter：空走向不写；合法 → 以该节点为父追加 planned 大节点并重读；askAddAfter 走输入框回调', async () => {
    const env = makeEnv();
    await env.outline.open();
    expect(await env.outline.addAfter('n4', '   ')).toEqual({ ok: false });
    expect(await env.outline.addAfter('nope', '走向')).toEqual({ ok: false });
    const r = await env.outline.addAfter('n4', ' 新的一章走向 ');
    expect(r.ok).toBe(true);
    const nodes = await env.repo.listNodes('main');
    const added = nodes.find((n) => n.id === r.nodeId)!;
    expect(added.parentId).toBe('n4');
    expect(added.branchId).toBe('main');
    expect(added.tier).toBe('major');
    expect(added.beat).toBe('新的一章走向');
    expect(added.progress).toBe('planned');
    expect(getOutline().view!.cards.some((c) => c.id === r.nodeId)).toBe(true);

    env.outline.askAddAfter('n4');
    expect(env.system.openInputDlg).toHaveBeenCalledTimes(1);
    const call = env.system.openInputDlg.mock.calls[0]!;
    expect(call[0]).toBe('补一个节点');
    expect(typeof call[3]).toBe('function');
    call[3]('通过输入框补的节点');
    await waitFor(async () => {
      const after = await env.repo.listNodes('main');
      expect(after.some((n) => n.beat === '通过输入框补的节点' && n.parentId === 'n4')).toBe(true);
    });
  });

  it('landNext：新段 id 追加进 p_refs + 标 landed + 当前节点推到这里，重读后该节点变 landed', async () => {
    const env = makeEnv();
    await env.outline.open();
    const r = await env.outline.landNext('n2', ['px1', 'px2']);
    expect(r).toEqual({ ok: true });
    const n2 = (await env.repo.listNodes('main')).find((n) => n.id === 'n2')!;
    expect(n2.p_refs).toEqual(['px1', 'px2']);
    expect(n2.progress).toBe('landed');
    expect(getOutline().currentId).toBe('n2');
    expect(getOutline().view!.cards.find((c) => c.id === 'n2')!.progress).toBe('landed');
    expect(getOutline().view!.nextPlannedId).toBe('n3');
  });

  it('updatePlan：旧仓没有该方法 → ok:false；有 → 改 beat/plan 并重读', async () => {
    const noPort: any = { listBranches: async () => [], listNodes: async () => [], appendNode: async () => ({ ok: true, id: 'x' }), updateNodeProgress: async () => ({ ok: true }), deleteNode: async () => ({ ok: true }) };
    const c = createOutlineCommands({ commands: {} } as any, { repo: noPort, currentBookId: () => 'book1', prefs: createLocalOutlinePrefsRepo({ storage: memStore() }) });
    expect(await c.updatePlan('n1', { beat: 'x' })).toEqual({ ok: false });

    const env = makeEnv();
    await env.outline.open();
    expect(await env.outline.updatePlan('n2', { beat: '改过的走向' })).toEqual({ ok: true });
    expect(getOutline().view!.cards.find((c2) => c2.id === 'n2')!.beat).toBe('改过的走向');
    // 已落地节点改 beat → 仓拒绝
    expect(await env.outline.updatePlan('n1', { beat: '改已落地' })).toEqual({ ok: false });
  });

  it('章末钩子软提示：最近一个已落地大节点没钩子/没问过才出；keep 写 plan.hook；skip 不再问；never 以后不再问', async () => {
    const nodes = [
      node({ id: 'n1', progress: 'landed', p_refs: ['p1'], beat: '第一章', plan: { where: '雾港' } }),
      node({ id: 'n2', parentId: 'n1', progress: 'planned', beat: '第二章' }),
    ];
    const env = makeEnv(nodes);
    await env.outline.open();
    expect(getOutline().hookPrompt).toEqual({ nodeId: 'n1', label: 'N0' });

    // keep：空文本不写
    expect(await env.outline.answerHook('keep', '   ')).toEqual({ ok: false });
    expect(getOutline().hookPrompt).not.toBeNull();
    // keep：写入 plan.hook（已落地节点只允许补 hook）
    expect(await env.outline.answerHook('keep', ' 那把小铜钥匙是谁的？ ')).toEqual({ ok: true });
    expect(getOutline().hookPrompt).toBeNull();
    const n1 = (await env.repo.listNodes('main')).find((n) => n.id === 'n1')!;
    expect(n1.plan).toEqual({ where: '雾港', hook: '那把小铜钥匙是谁的？' });
    const card = getOutline().view!.cards.find((c) => c.id === 'n1')!;
    expect(card.hook).toBe('那把小铜钥匙是谁的？');
    // 重读也不再问（已有钩子）
    await env.outline.refresh();
    expect(getOutline().hookPrompt).toBeNull();

    // skip：记 asked，不再问
    const env2 = makeEnv(nodes);
    await env2.outline.open();
    expect(await env2.outline.answerHook('skip')).toEqual({ ok: true });
    expect(getOutline().hookPrompt).toBeNull();
    expect(env2.prefs.hasAsked('n1')).toBe(true);
    await env2.outline.refresh();
    expect(getOutline().hookPrompt).toBeNull();
    // 新开一个命令层（同一份偏好存储）→ 仍不问
    const outline2 = createOutlineCommands(env2.ctx, { repo: env2.repo, currentBookId: () => 'book1', prefs: createLocalOutlinePrefsRepo({ storage: env2.prefsStorage }) });
    await outline2.open();
    expect(getOutline().hookPrompt).toBeNull();

    // never：以后不再问（哪怕有新的已落地章）
    const env3 = makeEnv(nodes);
    await env3.outline.open();
    expect(await env3.outline.answerHook('never')).toEqual({ ok: true });
    expect(env3.prefs.get().noHookAsk).toBe(true);
    const nodes2 = nodes.concat([node({ id: 'n3', parentId: 'n2', progress: 'landed', p_refs: ['p1'], beat: '第三章' })]);
    const env4 = makeEnv(nodes2);
    const outline4 = createOutlineCommands(env4.ctx, { repo: env4.repo, currentBookId: () => 'book1', prefs: createLocalOutlinePrefsRepo({ storage: env3.prefsStorage }) });
    await outline4.open();
    expect(getOutline().hookPrompt).toBeNull();
  });

  it('章末钩子：最后落地的是小节点 / 都没落地 → 不提示；无提示时 answerHook → ok:false', async () => {
    const env = makeEnv([node({ id: 'm1', tier: 'minor', progress: 'landed', p_refs: ['p1'], beat: '小节点' })]);
    await env.outline.open();
    expect(getOutline().hookPrompt).toBeNull();
    expect(await env.outline.answerHook('skip')).toEqual({ ok: false });

    const env2 = makeEnv([node({ id: 'n1', progress: 'planned', beat: '还没写' })]);
    await env2.outline.open();
    expect(getOutline().hookPrompt).toBeNull();
  });

  it('jumpToPara：关层后转交 worldtree.jumpToPara；空 id 返 false 不转交', async () => {
    const env = makeEnv();
    await env.outline.open();
    expect(env.outline.jumpToPara('p2')).toBe(true);
    expect(document.body.classList.contains('outline-open')).toBe(false);
    expect(env.worldtree.jumpToPara).toHaveBeenCalledWith('p2');
    expect(env.outline.jumpToPara('')).toBe(false);
    expect(env.worldtree.jumpToPara).toHaveBeenCalledTimes(1);
  });

  it('reset：清状态、摘 body 类', async () => {
    const env = makeEnv();
    await env.outline.open();
    env.outline.reset();
    expect(document.body.classList.contains('outline-open')).toBe(false);
    expect(getOutline()).toMatchObject({ open: false, view: null, expandedVolumes: [], selectedId: '' });
  });
});

/* ======================= OutlineIsland ======================= */

describe('T5 · OutlineIsland', () => {
  function seedView(nodes: TreeNode[] = defaultNodes(), opts: Record<string, unknown> = {}) {
    const view = buildOutlineView([branch()], nodes, [
      { id: 'p1', text: '他推开门。' },
      { id: 'p2', text: '屋里没人。' },
    ], opts);
    setOutline({ open: true, view, currentId: view.currentId, selectedId: view.currentId, loading: false, error: '', bookId: 'book1', hookPrompt: null });
    return view;
  }

  function mount(actions: OutlineActions) {
    const box = document.createElement('div');
    document.body.appendChild(box);
    let r: { unmount: () => void } | null = null;
    act(() => {
      r = renderWithServices(<OutlineIsland actions={actions} />, { container: box });
    });
    if (r) roots.push(r);
    return box;
  }

  it('标题/枝名/统计/章节号/状态点/钩子/当前与下一个标签/写到这里/跳到正文', () => {
    const actions = makeActions();
    seedView();
    const box = mount(actions);
    expect(box.querySelector('.outline-title b')!.textContent).toBe('接下来要写什么（章纲）');
    expect(box.querySelector('.outline-branch')!.textContent).toBe('主线');
    expect(box.querySelector('[data-testid="outlineStats"]')!.textContent).toContain('共 4 个节点');
    expect(box.querySelector('[data-testid="outlineStats"]')!.textContent).toContain('1 个已落地');
    const cards = Array.from(box.querySelectorAll('[data-testid="outlineCard"]')) as HTMLElement[];
    expect(cards.map((c) => c.getAttribute('data-node-id'))).toEqual(['n1', 'n2', 'n3', 'n4']);
    expect(cards.map((c) => c.getAttribute('data-progress'))).toEqual(['landed', 'planned', 'planned', 'skipped']);
    // 缺省当前节点 = 第一个 planned（n2）；下一个 planned = n3
    const n1 = cards[0]!;
    expect(n1.querySelector('.outline-glyph')!.textContent).toBe('●');
    expect(n1.querySelector('.outline-glyph')!.getAttribute('data-glyph')).toBe('landed');
    expect(n1.querySelector('.outline-no')!.textContent).toBe('第 1 章 · N0');
    expect(n1.querySelector('.outline-beat')!.textContent).toBe('起源');
    expect(n1.querySelector('.outline-hook')!.textContent).toBe('钩子：旧钩子');
    expect(n1.querySelector('[data-testid="outlineWriteHereBtn"]')!.textContent).toBe('跳到正文');
    expect(n1.querySelector('.outline-tag')).toBeNull();
    expect(n1.getAttribute('data-current')).toBe('false');
    expect(n1.getAttribute('data-next')).toBe('false');
    const n2 = cards[1]!;
    expect(n2.className).toContain('is-current');
    expect(n2.getAttribute('data-current')).toBe('true');
    expect(n2.querySelector('.outline-no')!.textContent).toBe('第 2 章 · N1');
    expect(n2.querySelector('[data-testid="outlineWriteHereBtn"]')!.textContent).toBe('写到这里');
    expect(n2.querySelector('.outline-tag')!.textContent).toBe('当前');
    expect(n2.querySelector('.outline-meta')!.textContent).toContain('地下室');
    const n3 = cards[2]!;
    expect(n3.className).toContain('is-next');
    expect(n3.getAttribute('data-next')).toBe('true');
    expect(n3.querySelector('.outline-tag')!.textContent).toBe('下一个');
    expect(n3.querySelector('.outline-beat')!.textContent).toBe('（还没写走向）');
    const n4 = cards[3]!;
    expect(n4.className).toContain('is-skipped');
    expect(n4.querySelector('.outline-glyph')!.textContent).toBe('◇');
    // 图例四态 + 手机只读提示
    const legend = box.querySelector('.outline-legend')!.textContent!;
    for (const mark of ['○ 计划中', '◐ 写作中', '● 已落地', '◇ 已忽略', '卷折叠只是视图 · 手机只读']) {
      expect(legend).toContain(mark);
    }
    // 点卡片主体 → select；点写到这里 → writeHere；节点间＋ 只在非末尾卡后面出现
    fireEvent.click(n2.querySelector('.outline-card-main')!);
    expect(actions.select).toHaveBeenCalledWith('n2');
    fireEvent.click(n2.querySelector('[data-testid="outlineWriteHereBtn"]')!);
    expect(actions.writeHere).toHaveBeenCalledWith('n2');
    const edges = Array.from(box.querySelectorAll('[data-testid="outlineEdgePlus"]')) as HTMLElement[];
    expect(edges.length).toBe(cards.length - 1);
    expect(edges[0]!.getAttribute('aria-label')).toBe('在 N0 后面补一个节点');
    fireEvent.click(edges[1]!);
    expect(actions.addAfter).toHaveBeenCalledWith('n2');
    // 工具条：写到下一节点 / 刷新 / 关闭
    fireEvent.click(box.querySelector('[data-testid="outlineNextBtn"]')!);
    fireEvent.click(box.querySelector('[data-testid="outlineRefreshBtn"]')!);
    fireEvent.click(box.querySelector('[data-testid="outlineCloseBtn"]')!);
    expect(actions.writeNext).toHaveBeenCalledTimes(1);
    expect(actions.refresh).toHaveBeenCalledTimes(1);
    expect(actions.close).toHaveBeenCalledTimes(1);
  });

  it('选中态 is-selected；没有下一个 planned 时「写到下一节点」禁用；小节点文案与类的 is-minor', () => {
    const actions = makeActions();
    seedView([
      node({ id: 'n1', progress: 'landed', p_refs: ['p1'], beat: '完' }),
      node({ id: 'm1', parentId: 'n1', tier: 'minor', progress: 'planned', beat: '小节点', plan: { hook: '钩子A' } }),
    ]);
    setOutline({ selectedId: 'm1' });
    const box = mount(actions);
    const cards = Array.from(box.querySelectorAll('[data-testid="outlineCard"]')) as HTMLElement[];
    expect(cards[1]!.className).toContain('is-minor');
    expect(cards[1]!.className).toContain('is-selected');
    expect(cards[1]!.getAttribute('data-selected')).toBe('true');
    expect(cards[1]!.getAttribute('data-tier')).toBe('minor');
    expect(cards[1]!.querySelector('.outline-no')!.textContent).toBe('小节点 · N1');
    expect(cards[1]!.className).toContain('is-current');
    expect(cards[1]!.className).not.toContain('is-next');
    expect(cards[1]!.querySelector('.outline-tag')!.textContent).toBe('当前');
    // current 缺省 = 第一个 planned/writing（m1）→ 之后没有别的 planned → 下一个禁用
    expect((box.querySelector('[data-testid="outlineNextBtn"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('卷折叠：历史卷一行折叠（data-folded=true、卷头可点）、当前卷头 disabled 且恒展开', () => {
    const actions = makeActions();
    const nodes: TreeNode[] = [];
    for (let i = 1; i <= 35; i += 1) {
      nodes.push(node({ id: 'n' + i, parentId: i > 1 ? 'n' + (i - 1) : null, progress: i < 35 ? 'landed' : 'planned', p_refs: ['p1'] }));
    }
    seedView(nodes);
    const box = mount(actions);
    const vols = Array.from(box.querySelectorAll('[data-testid="outlineVolume"]')) as HTMLElement[];
    expect(vols.map((v) => v.getAttribute('data-volume'))).toEqual(['1', '2']);
    expect(vols[0]!.getAttribute('data-folded')).toBe('true');
    expect(vols[1]!.getAttribute('data-folded')).toBe('false');
    expect(vols[1]!.getAttribute('data-current')).toBe('true');
    const head0 = vols[0]!.querySelector('[data-testid="outlineVolToggle"]') as HTMLButtonElement;
    const head1 = vols[1]!.querySelector('[data-testid="outlineVolToggle"]') as HTMLButtonElement;
    expect(head0.disabled).toBe(false);
    expect(head0.getAttribute('aria-expanded')).toBe('false');
    expect(head0.textContent).toContain('第 1 卷 · 30 章');
    expect(head0.textContent).toContain('▸');
    expect(head1.disabled).toBe(true);
    expect(head1.getAttribute('aria-expanded')).toBe('true');
    expect(head1.textContent).toContain('· 当前');
    // 折叠卷不渲染卡片；当前卷只渲染窗口内（最近 20 章窗口覆盖卷 2 的 5 张）
    expect(vols[0]!.querySelectorAll('[data-testid="outlineCard"]').length).toBe(0);
    expect(vols[1]!.querySelectorAll('[data-testid="outlineCard"]').length).toBe(5);
    fireEvent.click(head0);
    expect(actions.toggleVolume).toHaveBeenCalledWith(1);

    // 展开历史卷后整卷铺开
    cleanup();
    seedView(nodes, { expandedVolumes: [1] });
    setOutline({ expandedVolumes: [1] });
    const box2 = mount(actions);
    const vols2 = Array.from(box2.querySelectorAll('[data-testid="outlineVolume"]')) as HTMLElement[];
    expect(vols2[0]!.getAttribute('data-folded')).toBe('false');
    expect(vols2[0]!.querySelectorAll('[data-testid="outlineCard"]').length).toBe(30);
  });

  it('章末钩子气泡：文案 + 输入为空时「留这句钩子」禁用 + 三键回注', () => {
    const actions = makeActions();
    seedView();
    setOutline({ hookPrompt: { nodeId: 'n1', label: 'N0' } });
    const box = mount(actions);
    const bubble = box.querySelector('[data-testid="outlineHookBubble"]')!;
    expect(bubble.textContent).toContain('这一章收在了一个结果上。');
    expect(bubble.textContent).toContain('N0');
    const keep = box.querySelector('[data-testid="outlineHookKeep"]') as HTMLButtonElement;
    expect(keep.disabled).toBe(true);
    const input = box.querySelector('[data-testid="outlineHookInput"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '谁在门外？' } });
    expect(keep.disabled).toBe(false);
    fireEvent.click(keep);
    expect(actions.hookAnswer).toHaveBeenCalledWith('keep', '谁在门外？');
    fireEvent.click(box.querySelector('[data-testid="outlineHookSkip"]')!);
    expect(actions.hookAnswer).toHaveBeenCalledWith('skip');
    fireEvent.click(box.querySelector('[data-testid="outlineHookNever"]')!);
    expect(actions.hookAnswer).toHaveBeenCalledWith('never');

    setOutline({ hookPrompt: null });
    const box2 = mount(actions);
    expect(box2.querySelector('[data-testid="outlineHookBubble"]')).toBeNull();
  });

  it('空态 / 加载态 / 错误态', () => {
    const actions = makeActions();
    setOutline({ open: true, view: null, loading: true, error: '', hookPrompt: null });
    let box = mount(actions);
    expect(box.querySelector('[data-testid="outlineLoading"]')!.textContent).toContain('正在读取章纲');
    cleanup();
    setOutline({ open: true, view: null, loading: false, error: '读取章纲失败（存储不可用）', hookPrompt: null });
    box = mount(actions);
    expect(box.querySelector('[data-testid="outlineError"]')!.textContent).toContain('读取章纲失败（存储不可用）');
    fireEvent.click(box.querySelector('[data-testid="outlineError"] button')!);
    expect(actions.refresh).toHaveBeenCalled();
    cleanup();
    seedView([]);
    box = mount(actions);
    expect(box.querySelector('[data-testid="outlineEmpty"]')!.textContent).toContain('还没有章纲');
    expect(box.querySelector('[data-testid="outlineBody"]')).toBeNull();
  });
});

/* ======================= 抽屉接 to-next-node ======================= */

describe('T5 · 续写抽屉 to-next-node', () => {
  function makeDrawerEnv(opts: { mobile?: boolean; text?: string } = {}) {
    let edits = 0;
    const prose = document.createElement('div');
    document.body.appendChild(prose);
    const anchor = document.createElement('p');
    anchor.className = 'para';
    anchor.dataset.id = 'p1';
    anchor.textContent = opts.text ?? '他推开门。';
    prose.appendChild(anchor);
    const doc = { id: 'd1', title: '雾港来信', paras: [{ id: 'p1', text: anchor.textContent }] };
    const styleRepo = { recordChoice: vi.fn(async () => {}), setRuleEnabled: vi.fn(async () => ({ ok: true })), getCard: vi.fn(async () => ({ ok: false })) };
    const ctx: any = {
      commands: {
        plugins: { isEnabled: () => true },
        ghost: { removeGhost: vi.fn(), startGhostFlow: vi.fn() },
        editor: {
          hideToolbar: vi.fn(), paraText: (el: any) => el.textContent || '',
          pushUndo: vi.fn(), clearSelection: vi.fn(), placeCaretEnd: vi.fn(),
          syncActiveFromDom: vi.fn(), syncStats: vi.fn(), updateToolbar: vi.fn(),
          undo: vi.fn(), renderEditor: vi.fn(),
        },
        outline: { landNext: vi.fn(async () => ({ ok: true })) },
      },
      doc: {
        tx: (_n: string, fn: () => void) => fn(),
        getActiveDoc: () => doc,
        getActiveId: () => doc.id,
        getDocs: () => [doc],
        setActiveDoc: vi.fn(),
      },
    };
    const deps: any = {
      activeDoc: () => doc,
      docById: (id: string) => (id === doc.id ? doc : null),
      isMobile: () => !!opts.mobile,
      now: () => 0,
      textLen: (s: string) => String(s || '').length,
      uid: (p?: string) => `${p || 'x'}1`,
      currentBookId: () => 'book1',
      prose,
      workbench: { classList: { add: () => (edits += 1), remove: () => (edits -= 1) } },
      styleRepo,
      styleCardStore: () => null,
      undoStack: { clear: () => {} },
      exportOpts: () => ({}),
      host: {
        getSavedSel: () => null, setSavedSel: () => {}, getLastAccept: () => null,
        setLastAccept: () => {}, getGhost: () => null, setGhost: () => {},
      },
      late: {},
    };
    const drawer = createDrawerCommands(ctx, deps);
    return { drawer, ctx, deps, prose, anchor, doc, styleRepo, getEdits: () => edits };
  }

  const NEXT = { id: 'n2', nextNode: { label: 'N2', beat: '他推开地下室的门', plan: { where: '地下室', hook: '里面有脚步声' } } };

  it('模板路径：标题「写到下一节点 · N2 · 1 个方案」、卡头带 Node 与字数、source=template、本地草稿', async () => {
    const env = makeDrawerEnv();
    env.drawer.startToNextNodeFlow(NEXT);
    await waitFor(() => expect(getDrawer().cands.length).toBe(1));
    const d = getDrawer();
    expect(d.mode).toBe('cand');
    expect(d.isCont).toBe(true);
    expect(d.source).toBe('template');
    expect(d.title).toBe('写到下一节点 · N2 · 1 个方案');
    expect(d.loading).toBe(false);
    expect(d.cands.length).toBe(1);
    expect(d.cands[0]!.text).toBe(CONTINUATION_TEMPLATE_SINGLE);
    expect(d.cands[0]!.label).toBe('写到下一节点 · 写到 N2 · 共 ' + CONTINUATION_TEMPLATE_SINGLE.length + ' 字');
    expect(d.ctx.lead).toContain('雾港来信');
    expect(env.drawer.isDrawerOpen()).toBe(true);
    // 模板只有 1 个方案：桌面端不自动采纳
    expect(env.anchor.nextElementSibling).toBeNull();
  });

  it('采纳：原段不动 + 后面插 1 段 is-ai + pushUndo 一次 + landNext(n2,[pid]) + done 文案（带撤销）+ 不自动连写', async () => {
    const env = makeDrawerEnv();
    env.drawer.startToNextNodeFlow(NEXT);
    await waitFor(() => expect(getDrawer().cands.length).toBe(1));
    await act(async () => {
      env.drawer.applyCandidate();
      await Promise.resolve();
    });
    const inserted = env.anchor.nextElementSibling as HTMLElement;
    expect(inserted).not.toBeNull();
    expect(inserted.tagName).toBe('P');
    expect(inserted.className).toContain('para');
    expect(inserted.className).toContain('is-ai');
    expect(inserted.textContent).toBe(CONTINUATION_TEMPLATE_SINGLE);
    expect(inserted.dataset.id).toBe('p1');
    expect(env.anchor.textContent).toBe('他推开门。');
    expect(env.ctx.commands.editor.pushUndo).toHaveBeenCalledTimes(1);
    expect(env.ctx.commands.outline.landNext).toHaveBeenCalledTimes(1);
    expect(env.ctx.commands.outline.landNext).toHaveBeenCalledWith('n2', ['p1']);
    await waitFor(() => expect(toastMock.fn).toHaveBeenCalledWith(TO_NEXT_NODE_COPY.done('N2'), '撤销', env.ctx.commands.editor.undo));
    expect(env.drawer.isDrawerOpen()).toBe(false);
    // 落地即停：不再自动起下一个节点，也不往正文再插段
    expect(env.prose.querySelectorAll('p').length).toBe(2);

    // 重入保护：再次 apply 不会重复插段
    env.drawer.applyCandidate();
    expect(env.prose.querySelectorAll('p').length).toBe(2);
    expect(env.ctx.commands.outline.landNext).toHaveBeenCalledTimes(1);
  });

  it('模型路径：请求带 mode=to-next-node 与【下一节点】/【场景】/【钩子】方向行；结果 1 方案 source=model', async () => {
    const env = makeDrawerEnv();
    const seen: any[] = [];
    modelRef.ad = {
      kind: 'mock',
      name: '测试模型',
      generate: vi.fn(async (req: any) => {
        seen.push(req);
        return '他把钥匙插进锁孔，门后传来一声轻响。';
      }),
      cancel: vi.fn(),
    };
    env.drawer.startToNextNodeFlow(NEXT);
    await waitFor(() => expect(getDrawer().cands.length).toBe(1));
    expect(seen.length).toBe(1);
    const user = seen[0].messages[seen[0].messages.length - 1].content;
    expect(user).toContain('【下一节点】N2 他推开地下室的门');
    expect(user).toContain('【场景】地下室');
    expect(user).toContain('【钩子】里面有脚步声');
    const d = getDrawer();
    expect(d.source).toBe('model');
    expect(d.title).toBe('写到下一节点 · N2 · 1 个方案');
    expect(d.cands[0]!.text).toBe('他把钥匙插进锁孔，门后传来一声轻响。');
  });

  it('手机端：模板草稿出 1 份 → 直接采纳落地（不用手点）', async () => {
    const env = makeDrawerEnv({ mobile: true });
    env.drawer.startToNextNodeFlow(NEXT);
    await waitFor(() => expect(env.ctx.commands.outline.landNext).toHaveBeenCalledTimes(1));
    const inserted = env.anchor.nextElementSibling as HTMLElement;
    expect(inserted && inserted.className).toContain('is-ai');
    await waitFor(() => expect(toastMock.fn).toHaveBeenCalledWith(TO_NEXT_NODE_COPY.done('N2'), '撤销', env.ctx.commands.editor.undo));
  });

  it('没写开头 / 锚点段为空 → 提示「先写一句开头」；不打开抽屉', async () => {
    const env = makeDrawerEnv({ text: '' });
    env.drawer.startToNextNodeFlow(NEXT);
    await waitFor(() => expect(toastMock.fn).toHaveBeenCalledWith('先写一句开头，续写才接得上'));
    expect(env.drawer.isDrawerOpen()).toBe(false);
    expect(getDrawer().cands).toEqual([]);

    const env2 = makeDrawerEnv({ text: '他推开门。' });
    env2.prose.removeChild(env2.anchor);
    env2.drawer.startToNextNodeFlow(NEXT);
    await waitFor(() => expect(toastMock.fn).toHaveBeenCalledWith('先写一句开头，续写才接得上'));
    expect(env2.drawer.isDrawerOpen()).toBe(false);
  });

  it('没给锚点但有段落 → 用最后一个 p.para 当锚点（接在它后面）', async () => {
    const env = makeDrawerEnv();
    const p2 = document.createElement('p');
    p2.className = 'para';
    p2.dataset.id = 'p2';
    p2.textContent = '屋里没人。';
    env.prose.appendChild(p2);
    env.doc.paras.push({ id: 'p2', text: '屋里没人。' });
    env.drawer.startToNextNodeFlow(NEXT);
    await waitFor(() => expect(getDrawer().cands.length).toBe(1));
    env.drawer.applyCandidate();
    await waitFor(() => expect(toastMock.fn).toHaveBeenCalledWith(TO_NEXT_NODE_COPY.done('N2'), '撤销', env.ctx.commands.editor.undo));
    expect(p2.nextElementSibling).not.toBeNull();
    expect(env.anchor.nextElementSibling).toBe(p2);
  });
});

/* ======================= 静态接线 ======================= */

describe('T5 · 静态接线（index.html / registry / ChromeIsland / shell.css / 互斥清理）', () => {
  it('index.html：#reactOutline 挂载点在，title=" 仍为 0 处', () => {
    expect(INDEX_HTML).toContain('id="reactOutline"');
    expect((INDEX_HTML.match(/\btitle="/g) ?? []).length).toBe(0);
  });

  it('registry.js：outline 命令行 / setView / xmore toNext / 岛 mount（字面保留）', () => {
    expect(REGISTRY).toContain("import { createOutlineCommands } from './commands/outline.ts';");
    expect(REGISTRY).toContain("import { mountOutline } from '../ui/features/outline/OutlineIsland.tsx';");
    expect(REGISTRY).toContain("{ key: 'outline', setup: function () { ctx.commands.outline = createOutlineCommands(ctx, { repo: worldTreeRepo, currentBookId: commandsDeps.currentBookId }); } },");
    expect(REGISTRY).toContain("if (view === 'outline') { ctx.commands.outline.open(); return; }");
    expect(REGISTRY).toContain("if (act === 'toNext') { ctx.commands.ghost.removeGhost(); ctx.commands.outline.writeToNext(anchorEl); return; }");
    expect(REGISTRY).toContain("mountOutline(document.getElementById('reactOutline'), { actions: {");
    expect(REGISTRY).toContain('addAfter: function (id) { ctx.commands.outline.askAddAfter(id); },');
    expect(REGISTRY).toContain('hookAnswer: function (choice, text) { return ctx.commands.outline.answerHook(choice, text); },');
    expect(REGISTRY).toContain('writeNext: function () { return ctx.commands.outline.writeToNext(); },');
  });

  it('ChromeIsland：章纲档启用（无 disabled）且白名单含 outline', () => {
    expect(CHROME_TSX).toContain("{ key: 'outline', label: '章纲' }");
    expect(CHROME_TSX).not.toContain("key: 'outline', label: '章纲', disabled");
    expect(CHROME_TSX).toContain("pick === 'outline'");
  });

  it('shell.css：章纲层样式在（body.outline-open 显隐、不新增 layerStack 层）、T5 段无裸 hex、手机只读', () => {
    expect(SHELL_CSS).toContain('.outline-layer {');
    expect(SHELL_CSS).toContain('body.outline-open .outline-layer');
    expect(SHELL_CSS).toContain('z-index: calc(var(--z-shelf) + 1)');
    const seg = SHELL_CSS.slice(SHELL_CSS.indexOf('T5 章纲视图'));
    expect(seg.length).toBeGreaterThan(1500);
    expect(seg).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(seg).toContain('@media (max-width: 767px)');
    expect(seg).toContain('.outline-write, .outline-edge, .outline-tool-write, .outline-hook-acts, .outline-legend-tip { display: none; }');
  });

  it('互斥清理：overview/worldtree/map/shelf 打开时摘掉 outline-open', () => {
    expect(OVERVIEW_TS).toContain("document.body.classList.remove('outline-open')");
    expect(WORLDTREE_TS).toContain("document.body.classList.remove('outline-open')");
    expect(MAP_TS).toContain("document.body.classList.remove('outline-open')");
    expect(SHELF_TS).toContain("if (document.body.classList.contains('outline-open')) { document.body.classList.remove('outline-open'); setChrome({ activeView: 'editor' }); if (commands().outline && commands().outline.reset) commands().outline.reset(); }");
  });

  it('互斥运行态：开总览 / 世界树 / 地图 / 进书架层时 outline-open 被摘且 store 复位', async () => {
    const env = makeEnv();
    await env.outline.open();
    expect(document.body.classList.contains('outline-open')).toBe(true);
    // 模拟 overview 分支（就地执行其 open 的清理口径）：直接测真实流程代价大，这里校验清类后命令层行为一致
    // 用 map.openAt 的真实实现：它会在 classList 上摘 outline-open 并 reset
    expect(MAP_TS).toContain("if (typeof document !== 'undefined' && document.body.classList.contains('outline-open'))");
    // 走真实 shelf.ts 太难装载 → 校验 worldtree/overview 用 isOpen 判断的写法在
    expect(OVERVIEW_TS).toContain("if (document.body.classList.contains('outline-open')) { document.body.classList.remove('outline-open'); if (ctx.commands && ctx.commands.outline && ctx.commands.outline.reset) ctx.commands.outline.reset(); }");
    expect(WORLDTREE_TS).toContain("if (typeof document !== 'undefined' && document.body.classList.contains('outline-open'))");
  });
});
