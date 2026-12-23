/**
 * React 岛的两个状态桥（E6 阶段 1）：useLayerCount / useBlocked。
 *
 * 共同原则：**不另立真源**。
 *  - useLayerCount 订阅 layerStack.onOpenChange（回调收的是 LayerOpenEvent 对象，
 *    这里丢弃事件只取 size()），数值来自栈本身；
 *  - useBlocked 仍调 overlays 的 blockedFor(blockersFromDom(...)) —— 与 app.js
 *    currentBlocked 同一套函数。⚠ app.js 的 currentBlocked 一字不动（e2-blocked
 *    硬断言 blockedFor(/blockersFromDom( 在 app.js 各只 1 次），新调用点只在本文件。
 *
 * useBlocked 的订阅机制：现网 overlays 没有订阅 API，DOM 的 hidden/class 变化
 * 由自建 MutationObserver 捕获（body 子树、attributeFilter 只收 hidden/class）。
 * getSnapshot 返回 boolean 原语 —— 引用天然稳定，MutationObserver 多报几次
 * 也不会引起多余渲染（useSyncExternalStore 按 Object.is 比对）。
 */

import { useCallback, useSyncExternalStore } from 'react';
import type { LayerStack } from '../services/layer-stack';
import { blockedFor, blockersFromDom, type DomBlockerSet } from '../services/overlays';
import { useServices } from './ServicesProvider';

/** 当前开着的层数。stack 省略 = Provider 注入的 layerStack（默认应用级单例）。 */
export function useLayerCount(stack?: LayerStack): number {
  const services = useServices();
  const target = stack ?? services.layerStack;
  const subscribe = useCallback(
    (onChange: () => void) => target.onOpenChange(() => onChange()),
    [target],
  );
  const getSnapshot = useCallback(() => target.size(), [target]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * 8 个 blocker 的取法与 app.js 逐一对应：
 *  - 7 个按 id（app.js 的 $('#…')，其中 dreamLayer/settings/trash/log 仍是 DOM 的 hidden）；
 *  - sidebar 无 id、按类（app.js:413 $('.sidebar')）；
 *  - **exportModal 例外（F3）**：#exportModal 节点已随导出弹层迁进 React 岛（Dialog.Portal），
 *    它开没开的真源是 layerStack 的 'export' 层（DialogHost register 时 layer:'export'）。
 *    这里用 LayerLike 的最小形状 `{ hidden: !isOpen('export') }` 喂回同一套 blockersFromDom，
 *    blockedFor 的 8 项语义一字不改（app.js 的 currentBlocked 同样传 `{ hidden: !exportDlg.isOpen() }`）。
 */
function readBlockers(stack: LayerStack): DomBlockerSet {
  return {
    dreamLayer: document.getElementById('dreamLayer'),
    exportModal: { hidden: !stack.isOpen('export') },
    settingsModal: document.getElementById('settingsModal'),
    trashModal: document.getElementById('trashModal'),
    logModal: document.getElementById('logModal'),
    drawer: document.getElementById('drawer'),
    actionSheet: document.getElementById('actionSheet'),
    sidebar: document.querySelector('.sidebar'),
  };
}

function readBlocked(stack: LayerStack): boolean {
  return blockedFor(blockersFromDom(readBlockers(stack)));
}

/**
 * 当前是否被任一浮层挡住（ghost pill / mobile bar 的让位判据）。
 * 缺元素 → missing → true（fail-safe，与 app.js 一致）；服务端快照同样取 true。
 *
 * 订阅两路（F3）：DOM 的 hidden/class（MutationObserver）+ layerStack.onOpenChange
 * （export 层不再翻 DOM hidden —— 只推栈，MutationObserver 看不到，必须单独订）。
 */
export function useBlocked(): boolean {
  const services = useServices();
  const stack = services.layerStack;
  const subscribe = useCallback(
    (onChange: () => void) => {
      const observer = new MutationObserver(() => onChange());
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ['hidden', 'class'],
        subtree: true,
      });
      const off = stack.onOpenChange(() => onChange());
      return () => {
        observer.disconnect();
        off();
      };
    },
    [stack],
  );
  const getSnapshot = useCallback(() => readBlocked(stack), [stack]);
  return useSyncExternalStore(subscribe, getSnapshot, () => true);
}