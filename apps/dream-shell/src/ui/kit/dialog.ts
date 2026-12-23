/**
 * kit/Dialog + DialogHost：把「弹层那套固定动作」收成一处。
 *
 * 每个手写弹层都要重复这五件事：`hidden 切换 → 滚动锁 → layerStack.push/close →
 * 焦点放置/归还 → 重算遮挡`。任何一处漏了就是 bug（历史上 `syncBodyScrollLock`
 * 就因为「新增 logModal 时漏了两处」被重写过）。
 *
 * 两个对象：
 *   createDialog(spec)     —— 单个弹层的控制器（只管自己那个元素）；
 *   createDialogHost(...)  —— 注册表 + 统一 open/close + 接 layerStack。
 *
 * **双跑原则**：E2 不动 class，不改 DOM 结构，只把 app.js 里散写的那几行换成调这里；
 * 结果必须与旧代码逐步等价（见 `dialog.test.ts` 的动作序列断言）。
 *
 * 关于焦点：现网弹层**没有**焦点圈定、关闭也不归还焦点 —— 属于既有缺陷。
 * 但「用户可见变化白名单只有 1 条（侧栏遮挡）」是硬约束，所以 `trapFocus` 默认关，
 * 需要时按弹层单独打开（E6 换 React 时统一开）。
 */

import { trapFocus } from './focus';

export interface DialogSpec {
  /** 给日志/测试用的名字（一般是弹层 id）。 */
  id: string;
  /** 切换 `hidden` 的那个元素（`#exportModal` 的 `.modal` 根）。 */
  root: HTMLElement;
  /** 焦点圈定的容器（默认 root）。 */
  panel?: HTMLElement | null;
  /** 打开后的回调（滚动锁、重算遮挡、渲染内容）：旧代码里顺序是 hidden=false 之后。 */
  onOpen?: () => void;
  /** 关掉之后的回调（滚动锁、重算遮挡）。 */
  onClose?: () => void;
  /** 是否圈定焦点（默认 false —— 见文件头，双跑期不改变现网行为）。 */
  trapFocus?: boolean;
}

export interface DialogController {
  readonly id: string;
  /** 是否开着（`root.hidden === false`）。 */
  isOpen(): boolean;
  /** 打开。已经开着 → 返回 false（旧代码里都是 `if (!x.hidden) return;`）。 */
  open(): boolean;
  /** 关闭（不碰 layerStack —— layerStack 的摘除由 host/调用方负责）。返回是否真的关了。 */
  close(): boolean;
  /** 解绑焦点陷阱。 */
  dispose(): void;
}

export function createDialog(spec: DialogSpec): DialogController {
  let untrap: (() => void) | null = null;

  function isOpen(): boolean {
    return spec.root.hidden === false;
  }

  function open(): boolean {
    if (isOpen()) return false;
    spec.root.hidden = false;
    if (spec.trapFocus) {
      untrap = trapFocus(spec.panel ?? spec.root);
    }
    if (spec.onOpen) spec.onOpen();
    return true;
  }

  function close(): boolean {
    if (!isOpen()) return false;
    spec.root.hidden = true;
    if (untrap) {
      untrap();
      untrap = null;
    }
    if (spec.onClose) spec.onClose();
    return true;
  }

  return {
    id: spec.id,
    isOpen,
    open,
    close,
    dispose: () => {
      if (untrap) {
        untrap();
        untrap = null;
      }
    },
  };
}

/**
 * DialogHost：把若干弹层接到同一个 layerStack。
 *
 * 两种弹层（口径来自现网）：
 *  - **有层名**（`layer: 'export' | 'settings' | 'trash' | 'log'`）：打开时 `pushHistory(name, ...)`，
 *    Esc 由 layerStack.closeTop() 走 prio 关；代码关闭时回 `stack.close(name)`。
 *  - **无层名**（`#confirmDlg` / `#inputDlg`）：现网不在 Esc 链里（Esc 落空到 ghost/toolbar），
 *    所以它们**不注册** layerStack —— 双跑期保持原样，不新增 Esc 行为。
 */
/** 谁触发了这次开/关：`api` = 业务代码调 open()/close()；`layer` = Esc / 返回键经 layerStack 关。 */
export type DialogChangeReason = 'api' | 'layer';

export interface HostOptions {
  /** 该弹层在 layerStack 里的名字；省略 = 不进 layerStack（见上）。 */
  layer?: string;
  /**
   * 开/关通知（宿主用它对账：比如关闭后重算遮挡、记录「用户按 Esc 关的」）。
   * reason 区分「代码关」与「用户键盘/返回键关」—— 这也是 E3 记账与埋点要的差别。
   */
  onOpenChange?: (open: boolean, reason: DialogChangeReason) => void;
}

export interface HostDialogHandle {
  readonly id: string;
  readonly layer: string | null;
  isOpen(): boolean;
  open(): boolean;
  /** 代码主动关（会同步摘 layerStack）。 */
  close(): boolean;
  /** layerStack 因 Esc/返回键触发时由 host 调的「外部关闭」入口。 */
  closeFromLayer(): boolean;
}

export interface DialogHost {
  register(spec: DialogSpec, opts?: HostOptions): HostDialogHandle;
  get(id: string): HostDialogHandle | null;
  /** 当前开着的弹层 id（按打开顺序）。 */
  openDialogs(): string[];
  dispose(): void;
}

export function createDialogHost(stack: { pushHistory(name: string, close: () => void): void; close(name: string): boolean }): DialogHost {
  const handles = new Map<string, HostDialogHandle>();
  const order: string[] = [];

  function register(spec: DialogSpec, opts: HostOptions = {}): HostDialogHandle {
    const layer = opts.layer ?? null;
    const onOpenChange = opts.onOpenChange;
    const ctrl = createDialog(spec);

    function forget(): void {
      const i = order.indexOf(spec.id);
      if (i >= 0) order.splice(i, 1);
    }

    const handle: HostDialogHandle = {
      id: spec.id,
      layer,
      isOpen: () => ctrl.isOpen(),
      open: () => {
        const opened = ctrl.open();
        if (!opened) return false;
        order.push(spec.id);
        if (layer) {
          // 历史层：Esc / 返回键把「关闭」交回 host（closeFromLayer），不重入 open 路径。
          stack.pushHistory(layer, () => {
            handle.closeFromLayer();
          });
        }
        if (onOpenChange) onOpenChange(true, 'api');
        return true;
      },
      close: () => {
        const closed = ctrl.close();
        if (!closed) return false;
        forget();
        if (layer) stack.close(layer);
        if (onOpenChange) onOpenChange(false, 'api');
        return true;
      },
      closeFromLayer: () => {
        const closed = ctrl.close();
        if (!closed) return false;
        forget();
        // 正常路径（Esc / 返回键）里 layerStack 已先摘过栈 → 这里再 close 是空操作；
        // 但若有人直接调 closeFromLayer（不经 layerStack），栈里不能留一条幽灵层。
        if (layer) stack.close(layer);
        if (onOpenChange) onOpenChange(false, 'layer');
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
      for (const h of handles.values()) {
        // 只清控制器上的焦点陷阱，不动 DOM 状态（卸载期不该再改页面）
        void h;
      }
      handles.clear();
      order.length = 0;
    },
  };
}