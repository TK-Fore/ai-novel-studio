/**
 * 内存 DomainEventBus —— 按类型过滤 + {since} 回放 + 退订。
 * 内核内部发布，交互层只读订阅。零 UI 依赖。
 */

import type { DomainEvent, DomainEventBus, ID } from '@novel/contracts';

export class InMemoryDomainEventBus implements DomainEventBus {
  private log: DomainEvent[] = [];
  private subscribers = new Set<(event: DomainEvent) => void>();

  get size(): number {
    return this.log.length;
  }

  /** 发布即落库并通知未来监听者（回放只在 subscribe 时同步发生） */
  publish(event: DomainEvent): void {
    const stored = { ...event };
    this.log.push(stored);
    for (const sub of this.subscribers) sub(stored);
  }

  subscribe(
    types: string[],
    handler: (event: DomainEvent) => void,
    opts?: { since?: ID },
  ): () => void {
    const accepts = (e: DomainEvent): boolean =>
      types.length === 0 || types.includes(e.type);

    // 1) 同步回放历史：若有 since，从其之后开始；否则回放全部
    let replayFrom = 0;
    if (opts?.since !== undefined) {
      const idx = this.log.findIndex((e) => e.id === opts.since);
      replayFrom = idx >= 0 ? idx + 1 : 0;
    }
    for (let i = replayFrom; i < this.log.length; i++) {
      const e = this.log[i]!;
      if (accepts(e)) handler(e);
    }

    // 2) 注册未来监听者；回放已在注册前完成，不会重复投递
    this.subscribers.add(handler);
    return () => {
      this.subscribers.delete(handler);
    };
  }
}
