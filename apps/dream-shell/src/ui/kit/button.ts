/**
 * kit/Button：三个变体，一套类名。
 *
 * 变体只有 3 个（设计 §3.1 第 3 条，不许每 feature 新变体）：
 *   primary —— 主色底（现网 `.btn`）
 *   ghost   —— 描边（现网 `.btn-ghost`）
 *   quiet   —— 透明（现网 `.btn-quiet`，只在 React 壳里用；shell.css 还没这段）
 *
 * **双跑**：E2 不给新类名，直接落现有 class，样式一丝不变；等 E6 换 React 时
 * 再统一挂 `.ui-btn`。所以这里只做两件事：选 class、绑点击。
 * 危险态保持现网写法 `btn-ghost is-danger`（设计里那 2 处仍需 is-danger）。
 */

export type ButtonVariant = 'primary' | 'ghost' | 'quiet';

export const BUTTON_CLASS: Record<ButtonVariant, string> = {
  primary: 'btn',
  ghost: 'btn-ghost',
  quiet: 'btn btn-quiet',
};

export interface ButtonOptions {
  variant?: ButtonVariant;
  label?: string;
  /** 危险操作（现网用 `is-danger` 修饰 `btn-ghost`）。 */
  danger?: boolean;
  /** 无障碍名（纯图标按钮必须给）。 */
  ariaLabel?: string;
  id?: string;
  /** `data-*` 属性（如 `data-close="export"`）。 */
  data?: Record<string, string>;
  disabled?: boolean;
  onClick?: (e: MouseEvent) => void;
}

/** 只要 class 名（不建元素）——给「已有 button 元素只需要换类」的调用点。 */
export function buttonClass(variant: ButtonVariant = 'primary', danger = false): string {
  const base = BUTTON_CLASS[variant] ?? BUTTON_CLASS.primary;
  if (!danger) return base;
  return variant === 'ghost' ? `${base} is-danger` : `${base} is-danger`;
}

/** 建一个按钮元素。 */
export function createButton(opts: ButtonOptions = {}): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = buttonClass(opts.variant ?? 'primary', opts.danger === true);
  if (opts.id) b.id = opts.id;
  if (opts.label !== undefined) b.textContent = opts.label;
  if (opts.ariaLabel) b.setAttribute('aria-label', opts.ariaLabel);
  if (opts.disabled) b.disabled = true;
  if (opts.data) {
    for (const k of Object.keys(opts.data)) b.dataset[k] = opts.data[k] as string;
  }
  if (opts.onClick) b.addEventListener('click', opts.onClick);
  return b;
}

/**
 * 把一个**已存在的**按钮换成 kit 的 class（双跑：旧 class 仍是 kit 的 class，所以是幂等的）。
 * 返回原元素，方便链式。
 */
export function adoptButton(node: HTMLButtonElement | null | undefined, variant: ButtonVariant = 'primary', danger = false): HTMLButtonElement | null {
  if (!node) return null;
  node.className = buttonClass(variant, danger);
  return node;
}