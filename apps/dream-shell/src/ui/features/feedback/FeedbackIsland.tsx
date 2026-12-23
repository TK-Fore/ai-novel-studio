/**
 * F1 全局反馈层岛（#9 toast）。
 *
 * 挂载模式（F3 起照抄）：app.js 保留引导与编排，createRoot(挂载点).render(<岛/>)
 * 把 DOM 子树交给 React；业务逻辑与触发器仍归命令式岛。
 * 挂载点 = index.html 的 #reactToast（#ghostLive 前），app.js 启动时调一次 mountFeedback。
 * manager 是纯事件总线：Provider 挂载时才订阅，挂载前的 add 丢弃 —— 启动即挂载保证真实调用都在其后。
 *
 * tooltip 不在此岛：#10 随触发器所属 feature 分摊迁移（F2/F8/F9/F10），
 * 谁拥有节点谁渲染 Tooltip —— 不做外部 DOM 适配器（原语无此官方 API，裁定见清单 #10 备注）。
 *
 * ⚠ #ghostLive 保留独立播报（ghost 状态走它，操作结果走 toast，不重复播报）—— 本岛不碰它。
 */
import { createRoot, type Root } from 'react-dom/client';
import { Toast, useToast } from '../../kit/react';
import { toastManager } from './toast-bridge';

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

export function FeedbackIsland() {
  return (
    <Toast.Provider toastManager={toastManager}>
      <ToastList />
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