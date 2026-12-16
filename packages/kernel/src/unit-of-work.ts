/**
 * 内存 UnitOfWork —— 事务原子性 + 幂等键。
 * 语义：transaction(fn) 在暂存副本上执行；fn 正常返回才整体提交，
 * 抛异常则丢弃暂存（回滚）。无 Dexie 依赖。
 */

import type {
  WorldEvent,
  EntityState,
  ID,
} from '@novel/contracts';

/** 作用域键工具：跨 branch/timeline 严格隔离 */
export const entityScopeKey = (k: {
  projectId: ID;
  branchId: ID;
  timelineId: ID;
  entityId: ID;
}): string => `${k.projectId}|${k.branchId}|${k.timelineId}|${k.entityId}`;

export const timelineScopeKey = (k: {
  projectId: ID;
  branchId: ID;
  timelineId: ID;
}): string => `${k.projectId}|${k.branchId}|${k.timelineId}`;

export interface WorldStore {
  events: WorldEvent[];
  states: EntityState[];
  entities: Set<string>;
  timelines: Set<string>;
}

const cloneStore = (s: WorldStore): WorldStore => ({
  events: [...s.events],
  states: [...s.states],
  entities: new Set(s.entities),
  timelines: new Set(s.timelines),
});

/** 事务上下文：写入暂存区，仅在事务成功时可见 */
export class Tx {
  constructor(private readonly staged: WorldStore) {}

  appendEvent(e: WorldEvent): void {
    this.staged.events.push(e);
  }

  appendState(s: EntityState): void {
    this.staged.states.push(s);
  }

  registerEntity(key: { projectId: ID; branchId: ID; timelineId: ID; entityId: ID }): void {
    this.staged.entities.add(entityScopeKey(key));
  }

  registerTimeline(key: { projectId: ID; branchId: ID; timelineId: ID }): void {
    this.staged.timelines.add(timelineScopeKey(key));
  }
}

export class InMemoryUnitOfWork {
  private store: WorldStore = {
    events: [],
    states: [],
    entities: new Set(),
    timelines: new Set(),
  };

  /**
   * 原子事务：fn 正常返回 → 提交暂存；fn 抛错 → 整体回滚（store 不变）。
   * 幂等由调用方按 event.id / contentHash 去重后决定追加哪些事件。
   */
  transaction<T>(fn: (tx: Tx) => T): T {
    const staged = cloneStore(this.store);
    const tx = new Tx(staged);
    const result = fn(tx); // 抛错则 staged 被丢弃，this.store 未变
    this.store = staged;
    return result;
  }

  /** 只读快照（拷贝），供冲突检测构造视图，绝不暴露可变引用 */
  snapshot(): WorldStore {
    return cloneStore(this.store);
  }
}
