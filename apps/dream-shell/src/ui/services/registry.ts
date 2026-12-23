/**
 * 6 个 service 的集中出口（E6 阶段 1）。
 *
 * 只做「汇聚 + 冻结」，**不改任何 service 本体**：
 *  - layerStack / persist 本来就是应用级单例，直接收进来；
 *  - anchor / overlays / undo / viewport 是函数模块（无内部状态或状态由调用方持有），
 *    以命名空间对象收进来 —— React 侧经 ServicesProvider 注入，测试可整体替换。
 *
 * Object.freeze：注册表本身不许被运行时改写（要换实现走 Provider 的 services prop，
 * 不是往这张表上偷偷塞键）。
 */

import * as anchor from './anchor';
import { layerStack } from './layer-stack';
import * as overlays from './overlays';
import { persist } from './persist';
import * as undo from './undo';
import * as viewport from './viewport';

export const services = Object.freeze({
  anchor,
  layerStack,
  overlays,
  persist,
  undo,
  viewport,
});

export type Services = typeof services;