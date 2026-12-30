/**
 * commands/reference.ts：T1-UI ③ 编辑器右侧「资料」抽屉（§14.4）在壳层的门面。
 *
 * 口径：
 *  - **只读**：人物 / 地点 / 关系 三个 tab，同一份数据（WorldEvent 快照 → usecase 纯函数投影）；
 *  - 入口 `⌘P`（session 键盘里接线）；固定右侧浮层（`.ref-drawer`，与候选抽屉同一宽度域，不抢栅格列）；
 *  - **复用 `side` 层（prio 40）**，不新增 layerStack 层（13 层是 M4 契约，e2-layer-stack 严格 toEqual）：
 *    用 `layerStack.pushGuard('side', …)` 登记守卫（不占 history），Esc 走 closeTop 按 prio 40 关；
 *  - 「跳到该段」（§13.3）：在当前章 `#prose p.para` 里找提到这个名字的段落 → 高亮 1.2s，找不到返 false；
 *  - 空态：「这本书还没写设定。点『+ 人物』或去『设定』页。」（§14.4）。
 * 状态全部在本工厂闭包内（无顶层 var，不 import 兄弟命令，跨域只经 ctx.commands 或 ctx.doc）。
 */
import {
  buildOverviewPage,
  snapshotFromEvents,
  type WorldEventRepo,
  type WorldEventScope,
} from '@novel/usecase';
import type { WorldEvent } from '@novel/contracts';
import {
  getReference,
  resetReference,
  setReference,
  type ReferenceTab,
} from '../../ui/features/reference/reference-store';
import { layerStack } from '../../ui/services/layer-stack';

export interface ReferenceDeps {
  repo: WorldEventRepo;
  currentBookId: () => string;
}

const BRANCH_ID = 'main';
const TIMELINE_ID = 'T1';

export function createReferenceCommands(ctx: any, deps: ReferenceDeps) {
  const repo = deps.repo;
  var guardPushed = false;

  function refScope(): WorldEventScope {
    return { projectId: deps.currentBookId() || 'local', branchId: BRANCH_ID, timelineId: TIMELINE_ID };
  }

  function refMaxTick(events: readonly WorldEvent[], sc: WorldEventScope): number {
    var t = 0;
    for (var i = 0; i < events.length; i++) {
      var e = events[i];
      if (!e) continue;
      if (e.branchId !== sc.branchId || e.timelineId !== sc.timelineId) continue;
      if (e.storyTime > t) t = e.storyTime;
    }
    return t;
  }

  /** 读事件 → 物化此刻快照 → 整页视图（只读投影；profileId 是抽屉里点开的人）。 */
  async function load(profileId?: string): Promise<void> {
    var sc = refScope();
    try {
      var events = await repo.list(sc);
      var at = refMaxTick(events, sc);
      var snap = snapshotFromEvents(events, sc, at);
      var focus = typeof profileId === 'string' ? profileId : getReference().profileId;
      var view = buildOverviewPage(snap, events, focus, at);
      setReference({ view: view, at: at, error: '', bookId: sc.projectId });
    } catch {
      setReference({ view: null, error: '读取世界事件失败（存储不可用）' });
    }
  }

  function registerSideGuard(): void {
    if (guardPushed) return;
    guardPushed = true;
    layerStack.pushGuard('side', function () { close(true); });
  }

  /** 打开资料抽屉（⌘P）：读快照、挂 body 类、登记 side 守卫层（不新增层）。 */
  function open(tab?: ReferenceTab): void {
    var cur = getReference();
    var want = tab || cur.tab || 'characters';
    setReference({ open: true, tab: want, error: '' });
    if (typeof document !== 'undefined') document.body.classList.add('ref-open');
    registerSideGuard();
    void load();
  }

  /** fromStack=true 表示 layerStack.closeTop 已摘层 —— 只关，不再回摘。 */
  function close(fromStack?: boolean): void {
    if (!fromStack) {
      try {
        layerStack.close('side');
      } catch {
        /* 栈为空也无妨 */
      }
    }
    guardPushed = false;
    if (typeof document !== 'undefined') document.body.classList.remove('ref-open');
    setReference({ open: false });
  }

  function toggle(): void {
    if (getReference().open) close();
    else open();
  }

  function setTab(tab: ReferenceTab): void {
    setReference({ tab: tab });
  }

  /** 点一个人：展开该人物卡（简化版），再点同一个 → 收起。 */
  function pickPerson(id: string): void {
    var cur = getReference();
    var next = cur.profileId === id ? '' : id;
    setReference({ profileId: next });
    void load(next);
  }

  /** 「跳到该段」（§13.3）：找当前章里提到这个名字的第一个段落 → 高亮 1.2s；找不到返 false。 */
  function jumpToPara(name: string): boolean {
    if (typeof document === 'undefined') return false;
    var needle = String(name || '').trim();
    if (!needle) return false;
    var prose = document.getElementById('prose');
    if (!prose) return false;
    var ps = Array.prototype.slice.call(prose.querySelectorAll('p.para')) as HTMLElement[];
    var hit = ps.filter(function (p) { return (p.textContent || '').indexOf(needle) >= 0; })[0] || null;
    if (!hit) return false;
    var el: HTMLElement = hit;
    try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* jsdom 无实现 */ }
    el.classList.add('ref-hit');
    setTimeout(function () { el.classList.remove('ref-hit'); }, 1200);
    return true;
  }

  /** 独立重读（设置弹窗录完世界事件后若抽屉开着也同步）。 */
  async function refresh(): Promise<void> {
    if (!getReference().open) return;
    await load();
  }

  function reset(): void {
    guardPushed = false;
    if (typeof document !== 'undefined') document.body.classList.remove('ref-open');
    resetReference();
  }

  return { open, close, toggle, setTab, pickPerson, jumpToPara, load, refresh, reset, isOpen: () => getReference().open };
}
