/**
 * commands/world.ts：世界设定（WorldEvent 数据源）在壳层的唯一门面。
 *
 * 数据流（2026-12-29 拍板「快照数据源复用 WorldEvent + 最小录入入口」）：
 *   录入草稿 → usecase `buildProposedEvent`（校验）→ `normalizeWorldEvent`（补 valid/contentHash/id）
 *   → `WorldEventRepo.append`（append-only、幂等）→ `list` → `snapshotFromEvents`（纯函数物化）
 *   → 推 `WorldUiSnapshot` 给设置弹窗「世界设定」段。
 *
 * 静态口径：工厂闭包（2 空格缩进），无顶层 var；跨模块只经 ctx.commands。<域>。
 */
import {
  buildProposedEvent,
  normalizeWorldEvent,
  snapshotFromEvents,
  type WorldEventDraft,
  type WorldEventRepo,
  type WorldEventScope,
} from '@novel/usecase';
import type { WorldEvent } from '@novel/contracts';
import { setWorldUi } from '../../ui/features/world/world-store';

/** 缺省 scope：同一本书（projectId = 当前书 id）→ main 分支 / T1 时间线。 */
export const DEFAULT_BRANCH_ID = 'main';
export const DEFAULT_TIMELINE_ID = 'T1';

export interface WorldDeps {
  repo: WorldEventRepo;
  currentBookId?: () => string;
  now?: () => string;
}

export function createWorldCommands(ctx: any, deps: WorldDeps) {
  const repo = deps.repo;
  const now = deps.now ?? (() => new Date().toISOString());

  function currentBookId(): string {
    if (typeof deps.currentBookId === 'function') return deps.currentBookId();
    return (ctx.commands && ctx.commands.shelf && ctx.commands.shelf.getCurrentBookId && ctx.commands.shelf.getCurrentBookId()) || '';
  }

  function scope(): WorldEventScope {
    return { projectId: currentBookId() || 'local', branchId: DEFAULT_BRANCH_ID, timelineId: DEFAULT_TIMELINE_ID };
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

  function countsOf(snap: ReturnType<typeof snapshotFromEvents>): { characters: number; items: number; locations: number; factions: number; plots: number; rules: number } {
    function uniq(list: Array<{ entityId: string }>): number {
      var seen: Record<string, boolean> = {};
      var n = 0;
      for (var i = 0; i < list.length; i++) {
        var cur = list[i];
        if (!cur || seen[cur.entityId]) continue;
        seen[cur.entityId] = true;
        n += 1;
      }
      return n;
    }
    return {
      characters: uniq(snap.characters),
      items: uniq(snap.items),
      locations: uniq(snap.locations),
      factions: uniq(snap.factions),
      plots: uniq(snap.activePlots),
      rules: uniq(snap.rules),
    };
  }

  /** 读回当前 scope 的事件 + 物化此刻快照 → 推快照给 UI。返回此次快照。 */
  async function refresh(): Promise<{ scope: WorldEventScope; events: WorldEvent[]; tick: number; counts: any }> {
    var sc = scope();
    try {
      var events = await repo.list(sc);
      var tick = maxTick(events, sc);
      var snap = snapshotFromEvents(events, sc, tick);
      var counts = countsOf(snap);
      setWorldUi({ scope: sc, events: events, tick: tick, counts: counts, error: '' });
      return { scope: sc, events: events, tick: tick, counts: counts };
    } catch {
      setWorldUi({ scope: sc, error: '读取世界事件失败（存储不可用）' });
      return { scope: sc, events: [], tick: 0, counts: countsOf(snapshotFromEvents([], sc, 0)) };
    }
  }

  /** 最小录入入口：草稿 → ProposedEvent → WorldEvent → append → refresh。 */
  async function addEvent(draft: WorldEventDraft): Promise<{ ok: boolean; message?: string; id?: string }> {
    var sc = scope();
    var built = buildProposedEvent(draft, sc);
    if (!built.ok) return { ok: false, message: built.message };
    var event = normalizeWorldEvent({ ...built.event, recordedAt: now() });
    try {
      var res = await repo.append([event]);
      if (!res.ok) {
        setWorldUi({ error: '写入世界事件失败（存储不可用）' });
        return { ok: false, message: '写入世界事件失败（存储不可用）' };
      }
      await refresh();
      return { ok: true, id: event.id };
    } catch {
      setWorldUi({ error: '写入世界事件失败（存储不可用）' });
      return { ok: false, message: '写入世界事件失败（存储不可用）' };
    }
  }

  /** 纯读：给 T1 总览/关系网用（取当前 scope 全部事件 + 物化 at 时刻快照）。 */
  async function snapshotAt(at?: number): Promise<ReturnType<typeof snapshotFromEvents>> {
    var sc = scope();
    var events = await repo.list(sc);
    var t = typeof at === 'number' ? at : maxTick(events, sc);
    return snapshotFromEvents(events, sc, t);
  }

  function getScope(): WorldEventScope {
    return scope();
  }

  return { scope: getScope, refresh, addEvent, snapshotAt };
}
