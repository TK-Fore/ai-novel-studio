/**
 * Ctx（Phase 0 地基）：命令模块与 app.js 组合根之间唯一的依赖注入点。
 *
 * - `doc`       无头文档核心（docs / activeId 唯一写入口，见 doc-core.ts）
 * - `dom`       DOM 引用表（后续把 app.js 的 DOM 捕获迁到 dom.ts，再挂到这里）
 * - `stores`    岛快照发布器（setEditor / setDrawer / … 的映射，后续阶段按需挂）
 * - `bus`       事件表；createCtx 自动把 doc 的每次写入转发为 `doc-changed` 事件
 * - `commands`  跨域命令表（后续阶段按域注册；Phase 0 为空对象）
 * - `env`       环境探针（isMobile / now），无头测试可替换
 *
 * `createHeadlessCtx()` 给 Agent / 单测用：dom 空表、stores 空表、isMobile 恒 false。
 */

import type { DocCore, DocChangeEvent } from './doc-core.js';
import { createDocCore } from './doc-core.js';
import { createEventBus, type EventBus } from './events.js';

export const DOC_CHANGED = 'doc-changed';

export interface Ctx {
  doc: DocCore;
  dom: Record<string, unknown>;
  stores: Record<string, unknown>;
  bus: EventBus;
  commands: Record<string, unknown>;
  env: { isMobile(): boolean; now(): number };
}

export interface CtxInit {
  doc: DocCore;
  dom?: Record<string, unknown>;
  stores?: Record<string, unknown>;
  bus?: EventBus;
  commands?: Record<string, unknown>;
  env?: { isMobile(): boolean; now(): number };
}

export function createCtx(init: CtxInit): Ctx {
  const bus = init.bus ?? createEventBus();
  // doc-core 的每次成功写入 → 总线上发一条 doc-changed（订阅者自己决定推快照 / 重渲染）
  init.doc.subscribe((e: DocChangeEvent) => bus.emit(DOC_CHANGED, e));
  return {
    doc: init.doc,
    dom: init.dom ?? {},
    stores: init.stores ?? {},
    bus,
    commands: init.commands ?? {},
    env: init.env ?? { isMobile: () => false, now: () => Date.now() },
  };
}

/** 无头 ctx：不挂 DOM / stores / 命令，只有 doc + bus（Agent 与单测入口）。 */
export function createHeadlessCtx(doc: DocCore = createDocCore()): Ctx {
  return createCtx({ doc });
}
