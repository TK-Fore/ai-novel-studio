/**
 * @novel/kernel —— 领域内核出口。零 UI 依赖。
 * 装配一个 KernelFacade 供交互层消费（本轮 world / conflict / events 三端口）。
 */

import type { KernelFacade, DomainEventBus, ConstraintRules } from '@novel/contracts';
import { InMemoryUnitOfWork } from './unit-of-work.js';
import { InMemoryDomainEventBus } from './domain-event-bus.js';
import { WorldStateEngine } from './world-state-engine.js';
import { detectHardConflicts } from './hard-constraint-engine.js';

export { InMemoryUnitOfWork, entityScopeKey, timelineScopeKey, type WorldStore, type Tx } from './unit-of-work.js';
export { InMemoryDomainEventBus } from './domain-event-bus.js';
export { WorldStateEngine } from './world-state-engine.js';
export { detectHardConflicts, overlaps } from './hard-constraint-engine.js';

export interface CreateKernelOptions {
  bus?: DomainEventBus;
  rules?: ConstraintRules;
}

export function createKernel(opts: CreateKernelOptions = {}): KernelFacade {
  const uow = new InMemoryUnitOfWork();
  const bus = opts.bus ?? new InMemoryDomainEventBus();
  const world = new WorldStateEngine(uow, bus, opts.rules);
  return {
    world,
    conflict: { detect: detectHardConflicts },
    events: bus,
  };
}
