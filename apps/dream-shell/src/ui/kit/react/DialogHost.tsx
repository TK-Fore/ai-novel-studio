/**
 * kit/DialogHost（React 侧）：store-backed 注册表 ↔ services/layer-stack。
 *
 * 语义照旧手写 createDialogHost（kit/dialog.ts，F5 已删）逐点对齐：
 *  - register({ id, layer })：有层名 → open 时 pushHistory(layer, closeFromLayer)，
 *    Esc/返回键经 layerStack 关；代码关 → stack.close(layer) 摘栈；
 *  - 无层名（confirm/input 类）→ 不进 layerStack（双跑期不新增 Esc 行为）；
 *  - onOpenChange(open, reason)：'api' = 代码开关；'layer' = Esc/返回键经栈关；
 *  - closeFromLayer 里再 stack.close 是幂等空操作（栈已先摘），防幽灵层。
 *
 * 与手写版的差别只在状态载体：hidden 布尔换成 store（React 经 useStore 订阅），
 * DOM/焦点/滚动锁交给 Base UI Dialog 原语。手写六件原地不动、继续服务命令式岛。
 */

import type { ComponentProps, ReactNode } from 'react';
import { createStore, useStore, type Store } from '../../store';
import { Dialog } from './Dialog';
import { AlertDialog } from './AlertDialog';

export type HostChangeReason = 'api' | 'layer';

/** 只依赖栈的两个方法（测试可注入假栈）。 */
export interface HostStack {
  pushHistory(name: string, close: () => void): void;
  close(name: string): boolean;
}

export interface HostedDialogSpec {
  id: string;
  /** 省略 = 不进 layerStack。 */
  layer?: string;
  onOpenChange?: (open: boolean, reason: HostChangeReason) => void;
}

export interface HostDialogHandle {
  readonly id: string;
  readonly layer: string | null;
  isOpen(): boolean;
  open(): boolean;
  close(): boolean;
  closeFromLayer(): boolean;
}

export interface ReactDialogHost {
  register(spec: HostedDialogSpec): HostDialogHandle;
  get(id: string): HostDialogHandle | null;
  openDialogs(): string[];
  dispose(): void;
  /** React 绑定订阅的开合表（id → boolean）。 */
  readonly store: Store<{ open: Record<string, boolean> }>;
}

export function createReactDialogHost(stack: HostStack): ReactDialogHost {
  const store = createStore<{ open: Record<string, boolean> }>({ open: {} });
  const handles = new Map<string, HostDialogHandle>();
  const order: string[] = [];

  const setOpen = (id: string, value: boolean): void => {
    store.setState((s) => ({ open: { ...s.open, [id]: value } }));
  };

  function register(spec: HostedDialogSpec): HostDialogHandle {
    const layer = spec.layer ?? null;
    const notify = spec.onOpenChange;

    const forget = (): void => {
      const i = order.indexOf(spec.id);
      if (i >= 0) order.splice(i, 1);
    };

    const handle: HostDialogHandle = {
      id: spec.id,
      layer,
      isOpen: () => store.getState().open[spec.id] === true,
      open: () => {
        if (handle.isOpen()) return false;
        setOpen(spec.id, true);
        order.push(spec.id);
        if (layer) {
          stack.pushHistory(layer, () => {
            handle.closeFromLayer();
          });
        }
        notify?.(true, 'api');
        return true;
      },
      close: () => {
        if (!handle.isOpen()) return false;
        setOpen(spec.id, false);
        forget();
        if (layer) stack.close(layer);
        notify?.(false, 'api');
        return true;
      },
      closeFromLayer: () => {
        if (!handle.isOpen()) return false;
        setOpen(spec.id, false);
        forget();
        // 正常路径栈已先摘 → 此处幂等；直接调 closeFromLayer 时不留幽灵层。
        if (layer) stack.close(layer);
        notify?.(false, 'layer');
        return true;
      },
    };
    handles.set(spec.id, handle);
    return handle;
  }

  return {
    register,
    get: (id) => handles.get(id) ?? null,
    openDialogs: () => order.slice(),
    dispose: () => {
      handles.clear();
      order.length = 0;
    },
    store,
  };
}

export interface HostedDialogProps extends Omit<ComponentProps<typeof Dialog.Root>, 'open' | 'onOpenChange'> {
  host: ReactDialogHost;
  id: string;
  children?: ReactNode;
}

/** 受控绑定：开合真源在 host.store；Base UI 侧的关闭请求（Esc/backdrop）交回 host。 */
export function HostedDialog({ host, id, children, ...rest }: HostedDialogProps) {
  const open = useStore(host.store, (s) => s.open[id] === true);
  return (
    <Dialog.Root
      {...rest}
      open={open}
      onOpenChange={(next) => {
        if (!next) host.get(id)?.close();
      }}
    >
      {children}
    </Dialog.Root>
  );
}

export interface HostedAlertDialogProps extends Omit<ComponentProps<typeof AlertDialog.Root>, 'open' | 'onOpenChange'> {
  host: ReactDialogHost;
  id: string;
  children?: ReactNode;
}

/** AlertDialog 的受控绑定（F5，#12）：与 HostedDialog 同一份 host.store；原生 Esc/Close 关闭请求交回 host。 */
export function HostedAlertDialog({ host, id, children, ...rest }: HostedAlertDialogProps) {
  const open = useStore(host.store, (s) => s.open[id] === true);
  return (
    <AlertDialog.Root
      {...rest}
      open={open}
      onOpenChange={(next) => {
        if (!next) host.get(id)?.close();
      }}
    >
      {children}
    </AlertDialog.Root>
  );
}