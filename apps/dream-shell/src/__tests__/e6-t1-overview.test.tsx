// @vitest-environment jsdom
/**
 * T1-UI · 设定总览（顶栏「设定」）+ 编辑器右侧「资料」抽屉（⌘P）行为与接线测试。
 *
 * 覆盖：
 *  - usecase 整页视图里的 presence / locationOf（关系网节点四态点与资料行位置）；
 *  - commands/overview：打开 → body.overview-open + chrome.activeView='overview'；setAt 只读回放；pickPerson 再点同人回全景；close；
 *  - SettingsOverviewIsland：三栏（左六类计数+条目，中关系网边/节点/四态，右人物卡），点人/拖时间切片/点空白/空态/错误态；
 *  - commands/reference：⌘P 开关（直接调 toggle）→ body.ref-open；复用 side 层 pushGuard（不新增层，Esc closeTop 关）；
 *    三 tab；jumpToPara 高亮 1.2s 后摘；找不到返 false；
 *  - ReferenceIsland：三 tab 只读、点人展开简化卡、跳到该段按钮、空态文案；
 *  - chrome 四档 seg：列表/章纲(禁用)/世界树(禁用)/设定，点设定 → actions.setView('overview')；
 *  - 静态接线：index.html 挂载点与 title=" 0 处；registry 命令与岛两行；session ⌘P；shell.css 两段样式；不新增 layerStack 层。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityState, WorldEvent, WorldSnapshotAt } from '@novel/contracts';
import { buildOverviewPage } from '@novel/usecase';
import { act, cleanup, fireEvent, installDomStubs, screen, waitFor } from '../ui/test-utils';
import { layerStack } from '../ui/services/layer-stack';
import { createOverviewCommands } from '../shell/commands/overview';
import { createWorldCommands } from '../shell/commands/world';
import { createReferenceCommands } from '../shell/commands/reference';
import { mountSettingsOverview, type OverviewActions } from '../ui/features/settings-overview/SettingsOverviewIsland';
import { mountReference, type ReferenceActions } from '../ui/features/reference/ReferenceIsland';
import { getOverview, resetOverview, setOverview } from '../ui/features/settings-overview/overview-store';
import { getReference, resetReference, setReference } from '../ui/features/reference/reference-store';
import { ChromeIsland, type ChromeActions } from '../ui/features/chrome/ChromeIsland';
import { resetChrome, setChrome } from '../ui/features/chrome/chrome-store';
import { createRoot, type Root } from 'react-dom/client';

installDomStubs();

const REGISTRY = readFileSync('apps/dream-shell/src/shell/registry.js', 'utf8');
const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');
const SESSION = readFileSync('apps/dream-shell/src/shell/session.ts', 'utf8');
const SHELL_CSS = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');

function st(entityId: string, attribute: string, value: unknown, from = 1, to: number | null = null, entityType = 'character'): EntityState {
  return {
    id: `${entityId}:${attribute}:${from}`,
    projectId: 'p', branchId: 'main', timelineId: 'T1',
    entityId, entityType: entityType as EntityState['entityType'], attribute,
    value: value as EntityState['value'], valid: { from, to },
    sourceEventId: `e-${entityId}-${attribute}-${from}`, storyTime: from, contentHash: `h-${entityId}-${attribute}`,
  };
}

function ev(entityId: string, storyTime: number, attribute = 'name', value: unknown = 'x', recordedAt = '2026-01-01T00:00:00.000Z'): WorldEvent {
  return {
    id: `${entityId}-${storyTime}-${attribute}`, projectId: 'p', branchId: 'main', timelineId: 'T1', storyTime,
    type: 'state_set', entityId, entityType: 'character', attribute, value: value as WorldEvent['value'],
    valid: { from: storyTime, to: null }, causeEventIds: [], requires: [], source: 'user',
    contentHash: `h-${entityId}-${storyTime}`, recordedAt,
  };
}

function snap(over: Partial<WorldSnapshotAt> = {}, at = 12): WorldSnapshotAt {
  return { branchId: 'main', timelineId: 'T1', at, characters: [], items: [], activePlots: [], factions: [], rules: [], locations: [], ...over };
}

const EVENTS = [
  ev('linche', 12, 'name', '林澈'),
  ev('linche', 12, 'where', 'at'),
  ev('linche', 12, 'rel.shen', { sid: 'r1', type: 'foe' }),
  ev('shen', 12, 'name', '沈砚'),
  ev('shen', 12, 'where', 'traveling'),
  ev('sujiu', 12, 'name', '苏九'),
];

const SNAP = snap({
  characters: [
    st('linche', 'name', '林澈'), st('linche', 'role', '外环值守', 12), st('linche', 'alias', '小林 / 澈哥', 12),
    st('linche', 'location', { id: 'hall', label: '前厅' }, 12), st('linche', 'where', 'at', 12),
    st('linche', 'rel.shen', { sid: 'r1', type: 'foe' }, 12),
    st('shen', 'name', '沈砚'), st('shen', 'where', 'traveling', 12),
    st('sujiu', 'name', '苏九'),
  ],
  locations: [st('hall', 'name', '前厅', 1, null, 'location')],
}, 12);

const VIEW = buildOverviewPage(SNAP, EVENTS);

function ovActions(): OverviewActions & Record<string, ReturnType<typeof vi.fn>> {
  return {
    setAt: vi.fn(), setGroup: vi.fn(), pickPerson: vi.fn(), clearFocus: vi.fn(), refresh: vi.fn(), jumpToPara: vi.fn(() => true),
    addPerson: vi.fn(), openSettings: vi.fn(),
  } as unknown as OverviewActions & Record<string, ReturnType<typeof vi.fn>>;
}

let roots: Root[] = [];

function mountOv(actions: OverviewActions): void {
  const box = document.createElement('div');
  document.body.appendChild(box);
  act(() => { const r = mountSettingsOverview(box, { actions }); if (r) roots.push(r); });
}

function mountRef(actions: ReferenceActions): void {
  const box = document.createElement('div');
  document.body.appendChild(box);
  act(() => { const r = mountReference(box, { actions }); if (r) roots.push(r); });
}

beforeEach(() => {
  layerStack.reset();
  document.body.className = '';
  document.body.innerHTML = '';
  resetOverview();
  resetReference();
  resetChrome();
});

afterEach(() => {
  for (const r of roots) { act(() => r.unmount()); }
  roots = [];
  cleanup();
  layerStack.reset();
  document.body.className = '';
  document.body.innerHTML = '';
  resetOverview();
  resetReference();
  resetChrome();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/* ======================= usecase 补充字段 ======================= */

describe('buildOverviewPage · 四态与位置映射（岛用）', () => {
  it('presence 覆盖每个人（where 优先），locationOf 只给有位置的人', () => {
    expect(VIEW.presence.linche).toBe('at');
    expect(VIEW.presence.shen).toBe('traveling');
    expect(VIEW.presence.sujiu).toBe('unknown');
    expect(VIEW.locationOf.linche).toBe('前厅');
    expect(VIEW.locationOf.sujiu).toBeUndefined();
  });
});

/* ======================= 设定总览岛（行为） ======================= */

describe('T1 · SettingsOverviewIsland 三栏渲染', () => {
  it('空态（无视图）：loading 文案；有视图但无设定：EmptyState 文案 + 两个入口按钮', () => {
    const a = ovActions();
    mountOv(a);
    expect(screen.getByTestId('ovLoading').textContent).toContain('还没有读取设定');
    act(() => { setOverview({ view: buildOverviewPage(snap({}, 0), [], '', 0), loading: false }); });
    expect(document.body.textContent).toContain('这本书还没有设定');
    fireEvent.click(screen.getByTestId('ovAddPerson'));
    expect(a.addPerson).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('ovOpenWorld'));
    expect(a.openSettings).toHaveBeenCalledTimes(1);
  });

  it('错误态：显示错误 + 重试按钮 → actions.refresh', () => {
    const a = ovActions();
    mountOv(a);
    act(() => { setOverview({ error: '读取世界事件失败（存储不可用）' }); });
    expect(screen.getByTestId('ovError').textContent).toContain('读取世界事件失败');
    fireEvent.click(screen.getByText('重试'));
    expect(a.refresh).toHaveBeenCalledTimes(1);
  });

  it('三栏：左六类计数/条目/未连上/待复核 0；中关系网边与节点 + 四态点；右人物卡', () => {
    const a = ovActions();
    mountOv(a);
    act(() => { setOverview({ view: VIEW, loading: false }); });
    // 左栏
    const groups = document.querySelectorAll('#overviewLayer .sg-item[data-group]');
    expect(groups.length).toBe(6);
    expect(document.querySelector('[data-group="characters"] .c')!.textContent).toBe('3');
    expect(document.querySelector('[data-group="locations"] .c')!.textContent).toBe('1');
    expect(document.querySelector('#overviewLayer .ov-review .c')!.textContent).toBe('0 条');
    expect(screen.getByTestId('ovEntries').textContent).toContain('苏九');
    // 中栏：未选人时只有关系边、节点全部 ring1
    expect(document.querySelectorAll('#overviewLayer [data-node]').length).toBe(3);
    expect(document.querySelectorAll('#overviewLayer [data-edge]').length).toBe(1);
    const shen = document.querySelector('[data-node="shen"]') as HTMLElement;
    expect(shen.querySelector('.gw')!.textContent).toBe('◐');
    expect(shen.querySelector('.gw')!.getAttribute('aria-label')).toBe('在途');
    const sujiu = document.querySelector('[data-node="sujiu"]') as HTMLElement;
    expect(sujiu.querySelector('.gw')!.textContent).toBe('？');
    // 未选人：右栏是提示卡
    expect(document.querySelector('[data-testid="ovPersonCard"]')).toBeNull();
    expect(document.body.textContent).toContain('关系是这一刻的事实');
  });

  it('点关系网节点 / 人物条目 → actions.pickPerson；选中后右栏人物卡 + 网格 1 跳（中心 ring0、外环 ghosted）', () => {
    const a = ovActions();
    mountOv(a);
    act(() => { setOverview({ view: VIEW, loading: false }); });
    fireEvent.click(document.querySelector('[data-node="linche"]')!);
    expect(a.pickPerson).toHaveBeenCalledWith('linche');
    act(() => { setOverview({ view: VIEW, loading: false, group: 'characters' }); });
    fireEvent.click(document.querySelector('[data-entry="shen"]')!);
    expect(a.pickPerson).toHaveBeenCalledWith('shen');

    act(() => { setOverview({ view: buildOverviewPage(SNAP, EVENTS, 'linche', 12), loading: false }); });
    const card = screen.getByTestId('ovPersonCard');
    expect(card.textContent).toContain('林澈');
    expect(card.textContent).toContain('外环值守');
    expect(card.textContent).toContain('小林 / 澈哥');
    expect(card.textContent).toContain('前厅');
    expect(card.textContent).toContain('敌对 沈砚');
    expect(card.textContent).toContain('N12');
    const center = document.querySelector('[data-node="linche"]') as HTMLElement;
    expect(center.getAttribute('data-ring')).toBe('0');
    expect(center.className).toContain('cur');
    expect((document.querySelector('[data-node="sujiu"]') as HTMLElement).className).toContain('ghosted');
    fireEvent.click(screen.getByText('跳到该段'));
    expect(a.jumpToPara).toHaveBeenCalledWith('林澈');
  });

  it('切类 → actions.setGroup；拖时间切片 → actions.setAt(数字)；点空白 → actions.clearFocus', () => {
    const a = ovActions();
    mountOv(a);
    act(() => { setOverview({ view: VIEW, loading: false, at: 12 }); });
    fireEvent.click(document.querySelector('[data-group="locations"]')!);
    expect(a.setGroup).toHaveBeenCalledWith('locations');
    const slider = document.getElementById('ovTimeSlice') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '0' } });
    expect(a.setAt).toHaveBeenCalledWith(0);
    fireEvent.click(screen.getByTestId('ovGraphSvg'));
    expect(a.clearFocus).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('ovTimeLabel').textContent).toContain('此刻 N12');
  });
});

/* ======================= commands/overview ======================= */

function fakeRepo(events: WorldEvent[] = EVENTS, fail = false) {
  return {
    append: vi.fn(async () => ({ ok: true as const, appended: 0 })),
    list: vi.fn(async () => {
      if (fail) throw new Error('disk');
      return events;
    }),
  };
}

function makeCtx() {
  return { commands: {} as Record<string, any>, doc: {} };
}

describe('T1 · commands/overview', () => {
  it('open：body.overview-open + chrome.activeView=overview + 读快照出视图；close：摘类 + activeView=editor', async () => {
    const ctx = makeCtx();
    const repo = fakeRepo();
    const ov = createOverviewCommands(ctx, { repo, currentBookId: () => 'book1' });
    await act(async () => { await ov.open(); });
    expect(document.body.classList.contains('overview-open')).toBe(true);
    expect(getOverview().view?.focusId).toBe('');
    expect(getOverview().at).toBe(12);
    expect(getOverview().bookId).toBe('book1');
    expect(repo.list).toHaveBeenCalledWith({ projectId: 'book1', branchId: 'main', timelineId: 'T1' });
    ov.close();
    expect(document.body.classList.contains('overview-open')).toBe(false);
    expect(ov.isOpen()).toBe(false);
  });

  it('setAt：只读回放（at 夹到最大 tick；回到 0 关系消失）；再回到此刻关系回来', async () => {
    const ctx = makeCtx();
    const ov = createOverviewCommands(ctx, { repo: fakeRepo(), currentBookId: () => 'book1' });
    await act(async () => { await ov.open(); });
    await act(async () => { await ov.setAt(0); });
    expect(getOverview().at).toBe(0);
    expect(getOverview().view!.relations).toEqual([]);
    expect(getOverview().view!.graph.edges).toEqual([]);
    await act(async () => { await ov.setAt(999); });
    expect(getOverview().at).toBe(12);
    expect(getOverview().view!.graph.edges.length).toBe(1);
  });

  it('pickPerson：选中 → 1 跳；再点同一个 → 回全景；clearFocus 清空；setGroup 只换类', async () => {
    const ctx = makeCtx();
    const ov = createOverviewCommands(ctx, { repo: fakeRepo(), currentBookId: () => 'book1' });
    await act(async () => { await ov.open(); });
    await act(async () => { await ov.pickPerson('linche'); });
    expect(getOverview().view!.focusId).toBe('linche');
    expect(getOverview().view!.card?.name).toBe('林澈');
    await act(async () => { await ov.pickPerson('linche'); });
    expect(getOverview().view!.focusId).toBe('');
    await act(async () => { await ov.pickPerson('shen'); });
    expect(getOverview().view!.graph.nodes.find((n) => n.id === 'shen')!.ring).toBe(0);
    await act(async () => { await ov.clearFocus(); });
    expect(getOverview().view!.focusId).toBe('');
    ov.setGroup('rules');
    expect(getOverview().group).toBe('rules');
  });

  it('读事件失败：置 error，不抛', async () => {
    const ctx = makeCtx();
    const ov = createOverviewCommands(ctx, { repo: fakeRepo([], true), currentBookId: () => 'book1' });
    await act(async () => { await ov.open(); });
    expect(getOverview().error).toContain('读取世界事件失败');
    expect(getOverview().loading).toBe(false);
  });

  it('addPerson：空名不写；合法 → 写一条 character.name 事件 → 总览出现新人物并选中；同名幂等', async () => {
    resetOverview();
    const events: WorldEvent[] = [];
    const repo = {
      append: vi.fn(async (evs: WorldEvent[]) => { events.push(...evs); return { ok: true as const, appended: evs.length }; }),
      list: vi.fn(async () => events),
    };
    const ctx = makeCtx();
    ctx.commands.world = createWorldCommands(ctx, { repo, currentBookId: () => 'book1', now: () => '2026-12-29T00:00:00.000Z' });
    const ov = createOverviewCommands(ctx, { repo, currentBookId: () => 'book1' });
    await act(async () => { await ov.open(); });
    expect(getOverview().view!.total).toBe(0);
    const bad = await ov.addPerson('   ');
    expect(bad.ok).toBe(false);
    expect(repo.append).not.toHaveBeenCalled();

    let r: any;
    await act(async () => { r = await ov.addPerson('林澈'); });
    expect(r.ok).toBe(true);
    expect(r.id).toMatch(/^c-/);
    expect(events.length).toBe(1);
    expect(events[0]!.entityType).toBe('character');
    expect(events[0]!.attribute).toBe('name');
    expect(events[0]!.value).toBe('林澈');
    expect(events[0]!.entityId).toBe(r.id);
    expect(getOverview().group).toBe('characters');
    expect(getOverview().view!.total).toBe(1);
    expect(getOverview().view!.focusId).toBe(r.id);
    expect(getOverview().view!.card!.name).toBe('林澈');
    expect(getOverview().view!.people.length).toBe(1);

    // 同名再点：同实体 id、同一事件（contentHash 相同 → 幂等）、人物数不涨
    const again = await ov.addPerson('林澈');
    expect(again.ok).toBe(true);
    expect(again.id).toBe(r.id);
    expect(getOverview().view!.people.length).toBe(1);
  });

  it('addPerson：world 命令缺失 → ok:false 不抛', async () => {
    const ctx = makeCtx();
    const ov = createOverviewCommands(ctx, { repo: fakeRepo(), currentBookId: () => 'book1' });
    const r = await ov.addPerson('林澈');
    expect(r.ok).toBe(false);
    expect(r.message).toContain('未就绪');
  });

  it('askAddPerson：弹系统输入框（标题「新人物」）→ 回调里写事件', async () => {
    const events: WorldEvent[] = [];
    const repo = {
      append: vi.fn(async (evs: WorldEvent[]) => { events.push(...evs); return { ok: true as const, appended: evs.length }; }),
      list: vi.fn(async () => events),
    };
    const ctx = makeCtx();
    let cb: any = null;
    ctx.commands.system = { openInputDlg: vi.fn((_t: string, _d: string, _v: string, f: any) => { cb = f; }) };
    ctx.commands.world = createWorldCommands(ctx, { repo, currentBookId: () => 'book1', now: () => '2026-12-29T00:00:00.000Z' });
    const ov = createOverviewCommands(ctx, { repo, currentBookId: () => 'book1' });
    ov.askAddPerson();
    expect(ctx.commands.system.openInputDlg).toHaveBeenCalledTimes(1);
    expect(ctx.commands.system.openInputDlg.mock.calls[0]![0]).toBe('新人物');
    await act(async () => { cb('苏九'); await Promise.resolve(); });
    await waitFor(() => expect(events.length).toBe(1));
    expect(events[0]!.value).toBe('苏九');
  });
});

/* ======================= commands/reference ======================= */

describe('T1 · commands/reference（⌘P 资料抽屉）', () => {
  it('toggle/open/close：body.ref-open；复用 side 层守卫（Esc closeTop 按 prio 40 关）；不新增层', async () => {
    const ctx = makeCtx();
    const ref = createReferenceCommands(ctx, { repo: fakeRepo(), currentBookId: () => 'book1' });
    await act(async () => { ref.toggle(); });
    expect(getReference().open).toBe(true);
    expect(document.body.classList.contains('ref-open')).toBe(true);
    expect(layerStack.isOpen('side')).toBe(true);
    expect(layerStack.size()).toBe(1);
    // Esc 唯一权威：closeTop 摘 side → 回调里只关不二次摘
    expect(layerStack.closeTop()).toBe('side');
    expect(getReference().open).toBe(false);
    expect(document.body.classList.contains('ref-open')).toBe(false);
    expect(layerStack.size()).toBe(0);
    await act(async () => { ref.open(); });
    expect(getReference().open).toBe(true);
    ref.close();
    expect(layerStack.isOpen('side')).toBe(false);
    expect(getReference().open).toBe(false);
  });

  it('open 后读快照：view 出人物/地点/关系；setTab 只换 tab', async () => {
    const ctx = makeCtx();
    const ref = createReferenceCommands(ctx, { repo: fakeRepo(), currentBookId: () => 'book1' });
    await act(async () => { ref.open('locations'); });
    expect(getReference().tab).toBe('locations');
    expect(getReference().view?.people.length).toBe(3);
    expect(getReference().view?.entries.characters?.length).toBe(3);
    expect(getReference().view?.relations.length).toBe(1);
    ref.setTab('relations');
    expect(getReference().tab).toBe('relations');
  });

  it('pickPerson：点开 → profileId + 卡；再点同人 → 收起', async () => {
    const ctx = makeCtx();
    const ref = createReferenceCommands(ctx, { repo: fakeRepo(), currentBookId: () => 'book1' });
    await act(async () => { ref.open(); });
    await act(async () => { ref.pickPerson('linche'); });
    expect(getReference().profileId).toBe('linche');
    expect(getReference().view?.card?.name).toBe('林澈');
    await act(async () => { ref.pickPerson('linche'); });
    expect(getReference().profileId).toBe('');
    expect(getReference().view?.card).toBeNull();
  });

  it('jumpToPara：当前章 p.para 含名字 → 加 ref-hit、1.2s 后摘；找不到/空名返 false', () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="prose"><p class="para">他推开门。</p><p class="para">「林澈？」她问。</p></div>';
    const ctx = makeCtx();
    const ref = createReferenceCommands(ctx, { repo: fakeRepo(), currentBookId: () => 'book1' });
    expect(ref.jumpToPara('林澈')).toBe(true);
    const hit = document.querySelectorAll('#prose p.para')[1]!;
    expect(hit.classList.contains('ref-hit')).toBe(true);
    vi.advanceTimersByTime(1199);
    expect(hit.classList.contains('ref-hit')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(hit.classList.contains('ref-hit')).toBe(false);
    expect(ref.jumpToPara('不存在')).toBe(false);
    expect(ref.jumpToPara('')).toBe(false);
  });

  it('读事件失败：view 置 null、error 有文案、抽屉仍打开', async () => {
    const ctx = makeCtx();
    const ref = createReferenceCommands(ctx, { repo: fakeRepo([], true), currentBookId: () => 'book1' });
    await act(async () => { ref.open(); });
    expect(getReference().open).toBe(true);
    expect(getReference().view).toBeNull();
    expect(getReference().error).toContain('读取世界事件失败');
  });
});

/* ======================= 资料抽屉岛（行为） ======================= */

function refActions(): ReferenceActions & Record<string, ReturnType<typeof vi.fn>> {
  return {
    close: vi.fn(), setTab: vi.fn(), pickPerson: vi.fn(), jumpToPara: vi.fn(() => true),
    addPerson: vi.fn(), openSettings: vi.fn(),
  } as unknown as ReferenceActions & Record<string, ReturnType<typeof vi.fn>>;
}

describe('T1 · ReferenceIsland（只读三 tab）', () => {
  it('关闭态：不渲染内容（aria-hidden=true）', () => {
    mountRef(refActions());
    const aside = document.getElementById('refDrawer')!;
    expect(aside.getAttribute('aria-hidden')).toBe('true');
    expect(aside.textContent).toBe('');
  });

  it('人物 tab：列表（首字圆点/身份/位置+四态）+ 只读标记；点行 → pickPerson；展开简化人物卡 + 跳到该段', () => {
    const a = refActions();
    mountRef(a);
    act(() => {
      setReference({ open: true, tab: 'characters', view: buildOverviewPage(SNAP, EVENTS, 'linche', 12), profileId: 'linche' });
    });
    expect(document.getElementById('refDrawer')!.getAttribute('aria-hidden')).toBe('false');
    expect(document.body.textContent).toContain('只读 · 去设定页改');
    const shen = document.querySelector('[data-ref-person="shen"]')!;
    expect(shen.textContent).toContain('沈砚');
    expect(shen.textContent).toContain('在途 ◐');
    expect(shen.querySelector('.g')!.textContent).toBe('沈');
    fireEvent.click(shen.querySelector('button')!);
    expect(a.pickPerson).toHaveBeenCalledWith('shen');
    const card = screen.getByTestId('refPersonCard');
    expect(card.textContent).toContain('小林 / 澈哥');
    expect(card.textContent).toContain('前厅');
    expect(card.textContent).toContain('敌对 沈砚');
    fireEvent.click(screen.getByText('跳到该段'));
    expect(a.jumpToPara).toHaveBeenCalledWith('林澈');
  });

  it('地点 / 关系 tab 内容；切 tab → setTab；关闭按钮 → close', () => {
    const a = refActions();
    mountRef(a);
    act(() => { setReference({ open: true, tab: 'characters', view: VIEW }); });
    fireEvent.click(document.querySelector('[data-ref-tab="locations"]')!);
    expect(a.setTab).toHaveBeenCalledWith('locations');
    act(() => { setReference({ tab: 'locations', view: VIEW }); });
    expect(document.querySelector('[data-ref-location="hall"]')!.textContent).toContain('前厅');
    act(() => { setReference({ tab: 'relations', view: VIEW }); });
    expect(document.querySelector('[data-ref-relation="linche>shen"]')!.textContent).toContain('林澈 → 沈砚');
    expect(document.querySelector('[data-ref-relation="linche>shen"]')!.textContent).toContain('敌对');
    fireEvent.click(document.querySelector('.sd-close')!);
    expect(a.close).toHaveBeenCalledTimes(1);
  });

  it('空态：人物 → 「这本书还没写设定。点『+ 人物』或去『设定』页。」；地点/关系也有空态；error 显示错误', () => {
    const a = refActions();
    mountRef(a);
    const empty = buildOverviewPage(snap({}, 0), [], '', 0);
    act(() => { setReference({ open: true, tab: 'characters', view: empty }); });
    expect(document.body.textContent).toContain('这本书还没写设定。点『+ 人物』或去『设定』页。');
    fireEvent.click(screen.getByTestId('refAddPerson'));
    expect(a.addPerson).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('refOpenWorld'));
    expect(a.openSettings).toHaveBeenCalledTimes(1);
    act(() => { setReference({ tab: 'locations', view: empty }); });
    expect(document.body.textContent).toContain('还没有地点设定');
    fireEvent.click(screen.getByTestId('refLocOpenWorld'));
    expect(a.openSettings).toHaveBeenCalledTimes(2);
    act(() => { setReference({ tab: 'relations', view: empty }); });
    expect(document.body.textContent).toContain('还没有人物关系');
    fireEvent.click(screen.getByTestId('refRelOpenWorld'));
    expect(a.openSettings).toHaveBeenCalledTimes(3);
    act(() => { setReference({ error: '读取世界事件失败（存储不可用）', view: null }); });
    expect(document.getElementById('refDrawer')!.textContent).toContain('读取世界事件失败');
  });
});

/* ======================= chrome 四档 seg ======================= */

describe('T1 · 顶栏四档 seg（ChromeIsland）', () => {
  it('列表/章纲(启用)/世界树/设定；点章纲与世界树与设定与列表 → actions.setView；快照 activeView 翻 aria-pressed', () => {
    document.body.innerHTML = '<span class="rd-slot" id="slotViewSeg"></span><span class="rd-slot" id="slotSideToggle"></span><span class="rd-slot" id="slotShelfViewSeg"></span>';
    const calls: string[] = [];
    const actions: ChromeActions = { toggleSide: () => calls.push('side'), setShelfView: () => {}, setView: (v) => calls.push('view:' + v) };
    // 渲染到宿主：portal 目标 slot 必须已在文档中
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => { root.render(<ChromeIsland actions={actions} />); });
    const seg = document.getElementById('viewSeg')!;
    expect(seg.className).toContain('seg');
    expect(seg.getAttribute('aria-label')).toBe('视图');
    const items = Array.from(seg.querySelectorAll('[data-view]')) as HTMLButtonElement[];
    expect(items.map((i) => i.textContent)).toEqual(['列表', '章纲', '世界树', '设定']);
    expect(items[1]!.disabled).toBe(false);
    expect(items[2]!.disabled).toBe(false);
    expect(items[0]!.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(items[1]!);
    expect(calls).toContain('view:outline');
    fireEvent.click(items[2]!);
    expect(calls).toContain('view:worldtree');
    fireEvent.click(items[3]!);
    expect(calls).toContain('view:overview');
    act(() => { setChrome({ activeView: 'outline' }); });
    expect((document.querySelector('#viewSeg [data-view="outline"]') as HTMLElement).getAttribute('aria-pressed')).toBe('true');
    act(() => { setChrome({ activeView: 'overview' }); });
    expect((document.querySelector('#viewSeg [data-view="overview"]') as HTMLElement).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(document.querySelector('#viewSeg [data-view="editor"]')!);
    expect(calls).toContain('view:editor');
    act(() => { root.unmount(); });
  });
});

/* ======================= 静态接线 ======================= */

describe('T1 · 静态接线（index.html / registry / session / shell.css）', () => {
  it('index.html：三个新挂载点/占位在、title=" 为 0 处；旧 seg 静态按钮不写死', () => {
    expect(INDEX_HTML).toContain('id="slotViewSeg"');
    expect(INDEX_HTML).toContain('id="reactOverview"');
    expect(INDEX_HTML).toContain('id="reactReference"');
    expect((INDEX_HTML.match(/\btitle="/g) ?? []).length).toBe(0);
    expect(INDEX_HTML).not.toContain('id="viewSeg"');
  });

  it('registry.js：overview/reference 命令一行 + 两岛 mount 一行（字面保留）', () => {
    expect(REGISTRY).toContain("createOverviewCommands(ctx, { repo: worldRepo, currentBookId: commandsDeps.currentBookId })");
    expect(REGISTRY).toContain("createReferenceCommands(ctx, { repo: worldRepo, currentBookId: commandsDeps.currentBookId })");
    expect(REGISTRY).toContain("mountSettingsOverview(document.getElementById('reactOverview')");
    expect(REGISTRY).toContain("mountReference(document.getElementById('reactReference')");
    expect(REGISTRY).toContain("setView: function (view) { if (view === 'overview') { ctx.commands.overview.open(); return; } if (view === 'worldtree') { ctx.commands.worldtree.open(); return; } if (view === 'outline') { ctx.commands.outline.open(); return; } ctx.commands.worldtree.close(); ctx.commands.overview.close(); ctx.commands.outline.close(); }");
    // 旧字面仍在（13 个测试文件的接线断言不必改）
    expect(REGISTRY).toContain("mountChrome(document.getElementById('reactChrome')");
    expect(REGISTRY).toContain('toggleSide: function ()');
    expect(REGISTRY).toContain('setShelfView: function (view)');
  });

  it('registry.js：总览/资料两岛回注 addPerson（overview.askAddPerson）与 openSettings（system.openSettingsSection）', () => {
    expect(REGISTRY).toContain('addPerson: function () { ctx.commands.overview.askAddPerson(); },');
    expect(REGISTRY).toContain("openSettings: function () { ctx.commands.system.openSettingsSection('world'); },");
    // 空态两个按钮的 data-testid 在岛里
    const OV = readFileSync('apps/dream-shell/src/ui/features/settings-overview/SettingsOverviewIsland.tsx', 'utf8');
    const REF = readFileSync('apps/dream-shell/src/ui/features/reference/ReferenceIsland.tsx', 'utf8');
    expect(OV).toContain('data-testid="ovAddPerson"');
    expect(OV).toContain('data-testid="ovOpenWorld"');
    expect(REF).toContain('data-testid="refAddPerson"');
    expect(REF).toContain('data-testid="refOpenWorld"');
  });

  it('openSettings 关窗后：总览开着就刷新、资料抽屉刷新（设置里录完事件回总览不用手点）', () => {
    const SYS = readFileSync('apps/dream-shell/src/shell/commands/system.ts', 'utf8');
    expect(SYS).toContain('function openSettingsSection(section: string): void');
    expect(SYS).toContain("section === 'world' ? '#worldEventSection' : ''");
    expect(SYS).toContain('if (commands().overview && commands().overview.isOpen && commands().overview.isOpen()) void commands().overview.refresh();');
    expect(SYS).toContain('if (commands().reference && commands().reference.refresh) void commands().reference.refresh();');
  });

  it('session.ts：⌘P 接 reference.toggle；Esc 仍是唯一权威 closeTop', () => {
    expect(SESSION).toContain("if (mod && (e.key === 'p' || e.key === 'P')) { e.preventDefault(); if (!ctx.commands.reference) return; ctx.commands.reference.toggle(); return; }");
    expect(SESSION).toContain('layerStack.closeTop();');
  });

  it('shell.css：总览层/资料抽屉/高亮样式在；不新增 layerStack 层（side 复用）', () => {
    expect(SHELL_CSS).toContain('.overview-layer {');
    expect(SHELL_CSS).toContain('body.overview-open .overview-layer');
    expect(SHELL_CSS).toContain('.ref-drawer {');
    expect(SHELL_CSS).toContain('.ref-drawer.open');
    expect(SHELL_CSS).toContain('#prose p.para.ref-hit');
    expect(SHELL_CSS).toContain('#viewSeg.seg');
  });
});
