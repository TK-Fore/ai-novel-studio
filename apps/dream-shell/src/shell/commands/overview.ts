/**
 * commands/overview.ts：T1 设定总览（顶栏第 4 档）在壳层的唯一门面。
 *
 * 数据流：
 *   WorldEventRepo.list(scope) → snapshotFromEvents(events, scope, at)（at 缺省 = 最大 tick = 此刻）
 *   → usecase `buildOverviewPage(snap, events, focusId, at)`（零 IO 纯函数，出整页视图）
 *   → 推快照 `setOverview` → 岛 ui/features/settings-overview/SettingsOverviewIsland.tsx。
 *
 * 口径（§14）：
 *  - 时间切片只读：拖回 N0 = 看当时的世界，不是回滚（回滚在 §4.4，另有实现）；
 *  - 关系网只画人物↔人物、只读；选人 = 1 跳（坐标由 usecase/settings/layout.ts 算好，岛只画）；
 *  - 不新增 Esc 层 —— 总览页是工作台层的互斥视图（同书架层：切层不 push layerStack）；
 *  - 状态全部在本工厂闭包内（无顶层 var，不 import 兄弟命令，跨域只经 ctx.commands）。
 */
import { buildOverviewPage, snapshotFromEvents, stableHash, type WorldEventRepo, type WorldEventScope } from '@novel/usecase';
import type { WorldEvent } from '@novel/contracts';
import { getOverview, resetOverview, setOverview } from '../../ui/features/settings-overview/overview-store';
import { setChrome } from '../../ui/features/chrome/chrome-store';
import { toast } from '../../ui/features/feedback/toast-bridge';

export interface OverviewDeps {
  repo: WorldEventRepo;
  currentBookId?: () => string;
}

/** 缺省 scope：与 commands/world.ts 同一口径（同一本书 / main 分支 / T1 时间线）。 */
const BRANCH_ID = 'main';
const TIMELINE_ID = 'T1';

export function createOverviewCommands(ctx: any, deps: OverviewDeps) {
  const repo = deps.repo;

  function currentBookId(): string {
    if (typeof deps.currentBookId === 'function') return deps.currentBookId();
    return (ctx.commands && ctx.commands.shelf && ctx.commands.shelf.getCurrentBookId && ctx.commands.shelf.getCurrentBookId()) || '';
  }

  function scope(): WorldEventScope {
    return { projectId: currentBookId() || 'local', branchId: BRANCH_ID, timelineId: TIMELINE_ID };
  }

  function maxTick(events: readonly WorldEvent[], sc: WorldEventScope): number {
    var t = 0;
    for (var i = 0; i < events.length; i++) {
      var e = events[i];
      if (!e) continue;
      if (e.branchId !== sc.branchId || e.timelineId !== sc.timelineId) continue;
      if (e.storyTime > t) t = e.storyTime;
    }
    return t;
  }

  /** 读事件 → 物化 at 时刻快照 → 算整页视图 → 推快照。返回整页视图（失败返 null）。 */
  async function refresh(at?: number): Promise<any> {
    var sc = scope();
    var cur = getOverview();
    try {
      var events = await repo.list(sc);
      var top = maxTick(events, sc);
      var useAt = typeof at === 'number' && Number.isFinite(at) ? Math.min(Math.max(0, Math.floor(at)), top) : top; // 缺省 = 此刻（最大 tick）
      var snap = snapshotFromEvents(events, sc, useAt);
      var view = buildOverviewPage(snap, events, cur.view ? cur.view.focusId : '', useAt);
      setOverview({ view: view, at: useAt, loading: false, error: '', bookId: sc.projectId });
      return view;
    } catch {
      setOverview({ loading: false, error: '读取世界事件失败（存储不可用）' });
      return null;
    }
  }

  /** 打开总览页：工作台互斥视图（同书架层，不 push layerStack）；顶部 seg 同步到「设定」。 */
  async function open(): Promise<any> {
    if (ctx.commands && ctx.commands.shelf && ctx.commands.shelf.showEditorLayer) ctx.commands.shelf.showEditorLayer();
    if (ctx.commands && ctx.commands.worldtree && ctx.commands.worldtree.isOpen && ctx.commands.worldtree.isOpen()) {
      document.body.classList.remove('worldtree-open');
      if (ctx.commands.worldtree.reset) ctx.commands.worldtree.reset();
    }
    if (ctx.commands && ctx.commands.map && ctx.commands.map.isOpen && ctx.commands.map.isOpen()) ctx.commands.map.close();
    if (document.body.classList.contains('outline-open')) { document.body.classList.remove('outline-open'); if (ctx.commands && ctx.commands.outline && ctx.commands.outline.reset) ctx.commands.outline.reset(); }
    document.body.classList.add('overview-open');
    setProgress();
    setOverview({ loading: true, error: '' });
    return refresh();
  }

  /** 关闭总览页（顶栏 seg 切回「列表」）：只改显隐，不改数据。 */
  function close(): void {
    document.body.classList.remove('overview-open');
    setChrome({ activeView: 'editor' });
  }

  function setProgress(): void {
    setChrome({ activeView: 'overview' });
  }

  function isOpen(): boolean {
    return typeof document !== 'undefined' && document.body.classList.contains('overview-open');
  }

  /** 切换时间切片（只读回放）：拖到 at → 重物化该时刻快照。 */
  async function setAt(at: number): Promise<any> {
    return refresh(at);
  }

  /** 左栏选类：只换分类（数/条目已随视图算好），不影响关系网。 */
  function setGroup(group: string): void {
    setOverview({ group: group });
  }

  /** 点人：只看 TA 的 1 跳；再点同一人 / 点空白 → 回全景（focusId 清空）。 */
  async function pickPerson(id: string): Promise<any> {
    var cur = getOverview();
    var focusId = cur.view && cur.view.focusId === id ? '' : id;
    var sc = scope();
    var at = cur.at;
    try {
      var events = await repo.list(sc);
      var top = maxTick(events, sc);
      var useAt = Math.min(Math.max(0, at), top);
      var snap = snapshotFromEvents(events, sc, useAt);
      var view = buildOverviewPage(snap, events, focusId, useAt);
      setOverview({ view: view, error: '' });
      return view;
    } catch {
      setOverview({ error: '读取世界事件失败（存储不可用）' });
      return null;
    }
  }

  /** 清空选中（点空白回全景）。 */
  async function clearFocus(): Promise<any> {
    var cur = getOverview();
    if (!cur.view || !cur.view.focusId) return cur.view;
    return pickPerson(cur.view.focusId);
  }

  /** 给设置弹窗「世界设定」段的录入入口复用：写完事件后重读（保持跨域不 import 兄弟命令）。 */
  function reset(): void {
    resetOverview();
  }

  /**
   * 空态「+ 人物」：给一个名字 → 写一条 `character.name` 世界事件（经 ctx.commands.world.addEvent）
   * → 重读总览并选中这个新人物；资料抽屉开着也顺带重读。
   * 实体 ID 由「书 id + 名字」稳定哈希得出（同名同书 = 同一个人，重复点不会造出第二条实体）。
   */
  async function addPerson(name: string): Promise<{ ok: boolean; message?: string; id?: string }> {
    var nm = String(name || '').trim();
    if (!nm) return { ok: false, message: '名字不能为空' };
    var sc = scope();
    var world = ctx.commands && ctx.commands.world;
    if (!world || typeof world.addEvent !== 'function') return { ok: false, message: '世界设定命令未就绪' };
    var cur = getOverview();
    var top = cur.view && cur.view.timeline ? cur.view.timeline.max : 0;
    var id = 'c-' + stableHash(sc.projectId + '|' + nm).replace(/^h:/, '');
    var r = await world.addEvent({
      entityId: id,
      entityType: 'character',
      attribute: 'name',
      value: nm,
      storyTime: top,
      type: 'state_set',
    });
    if (!r || !r.ok) return { ok: false, message: (r && r.message) || '保存失败' };
    setOverview({ group: 'characters' });
    await refresh();
    var fresh = getOverview().view;
    if (!fresh || fresh.focusId !== id) await pickPerson(id);
    if (ctx.commands && ctx.commands.reference && typeof ctx.commands.reference.refresh === 'function') {
      void ctx.commands.reference.refresh();
    }
    return { ok: true, id: id };
  }

  /** 空态「+ 人物」入口：弹输入框问名字 → 回调里写世界事件（system 缺失时降级 no-op）。 */
  function askAddPerson(): void {
    var sys = ctx.commands && ctx.commands.system;
    if (!sys || typeof sys.openInputDlg !== 'function') return;
    sys.openInputDlg('新人物', '给 TA 起个名字（会记成「人物 name」的一条世界事件）', '', function (val: any) {
      void addPerson(String(val || '')).then(function (r: { ok: boolean; message?: string }) {
        if (r && !r.ok) toast(r.message || '保存失败');
      });
    });
  }

  return { open, close, isOpen, refresh, setAt, setGroup, pickPerson, clearFocus, reset, addPerson, askAddPerson, scope: () => scope() };
}
