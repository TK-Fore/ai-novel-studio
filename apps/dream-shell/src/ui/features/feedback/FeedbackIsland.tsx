/**
 * F1 全局反馈层岛（#9 toast）。
 *
 * 挂载模式（F3 起照抄）：app.js 保留引导与编排，createRoot(挂载点).render(<岛/>)
 * 把 DOM 子树交给 React；业务逻辑与触发器仍归命令式岛。
 * 挂载点 = index.html 的 #reactToast（#ghostLive 前），app.js 启动时调一次 mountFeedback。
 * manager 是纯事件总线：Provider 挂载时才订阅 —— 桥侧挂载前排队、岛挂载后回放（F1b），
 * 启动期 toast 不丢，与旧 mountToast 同步 DOM 服务的能力等价。
 *
 * tooltip 不在此岛：#10 随触发器所属 feature 分摊迁移（F2/F8/F9/F10），
 * 谁拥有节点谁渲染 Tooltip —— 不做外部 DOM 适配器（原语无此官方 API，裁定见清单 #10 备注）。
 *
 * ⚠ #ghostLive 保留独立播报（ghost 状态走它，操作结果走 toast，不重复播报）—— 本岛不碰它。
 */
import { useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Toast, useToast } from '../../kit/react';
import { flushPendingToasts, markToastUnmounted, toastManager } from './toast-bridge';

function ToastList() {
  const { toasts } = useToast();
  return (
    <Toast.Portal>
      <Toast.Viewport>
        {toasts.map((t) => (
          <Toast.Root key={t.id} toast={t}>
            <Toast.Title />
            <Toast.Action />
          </Toast.Root>
        ))}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

/**
 * 排队回放哨兵（F1b）：把桥侧挂载前排队的 toast 在 Provider 订阅就绪后按序弹出。
 *
 * 为什么用 queueMicrotask、不用同步调用（实证：node_modules/@base-ui/react/toast/provider/ToastProvider.mjs:34–54）：
 *  - 订阅发生在 ToastProvider 自己的被动 effect（`React.useEffect(subscribeToToastManager, [store, toastManager])`）；
 *  - React 刷新被动 effect 是「子先父后」，本哨兵的 effect 早于 Provider 的订阅 effect 执行 ——
 *    若在这里同步 flushPendingToasts()，toastManager.add 发出的 'add' 事件还没有监听者，仍会被丢弃；
 *  - queueMicrotask 排的是当前同步调用栈结束后的微任务：React 的整轮 flushPassiveEffects 是同步跑完的
 *    （父 Provider 的订阅也在这一轮里挂好），微任务必然晚于订阅 —— 既不猜 effect 顺序，也不需多等一帧。
 * 卸载时置回排队态（markToastUnmounted）：卸载期间的 toast 进 pending，重新挂载后照常回放。
 */
function PendingToastFlusher() {
  useEffect(() => {
    let alive = true; // 挂载后立刻卸载（如 StrictMode 探针 / 测试 teardown）：微任务别再置回 mounted
    queueMicrotask(() => {
      if (alive) flushPendingToasts();
    });
    return () => {
      alive = false;
      markToastUnmounted();
    };
  }, []);
  return null;
}

export function FeedbackIsland() {
  return (
    <Toast.Provider toastManager={toastManager}>
      <ToastList />
      <PendingToastFlusher />
    </Toast.Provider>
  );
}

/** app.js 启动时调一次；容器缺失退化 no-op（宁可没有 toast，也不要每处调用都抛）。 */
export function mountFeedback(container: HTMLElement | null): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<FeedbackIsland />);
  return root;
}