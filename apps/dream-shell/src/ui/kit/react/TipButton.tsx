/**
 * kit/TipButton（#10 tooltip 触发器标准件）。
 *
 * F2 起先在 SettingsIsland 内（5 个触发器）；F8 提为 kit 共享件（originToggle / originReopen / sideToggle 复用）。
 * 一个标准 Tooltip 触发器：Root > Trigger(真按钮) + Portal > Positioner > Popup。
 * 触发器本体就是那个按钮（id/class/aria-label/aria-* 全照原样），不额外包壳。
 * `hover:hover` 不成立时退化成裸按钮（不挂 Tooltip —— 手机不出现）。
 *
 * ⚠ 两处原语不给、由本组件补的等价物（实测 Base UI 1.10.0）：
 *  1) `Tooltip.Trigger` 的 `disabled` prop **只关 tooltip 交互、不给 button 加 disabled 属性**
 *     → 要经 `render` prop 把真 `<button disabled>` 传下去；
 *  2) 原语 Tooltip 不给 trigger 写 `aria-describedby`、popup 也不带 `role="tooltip"`/id
 *     → 我们补 `aria-describedby={tipId(id)}` + popup `id={tipId(id)} role="tooltip"`，
 *     把旧原生 `title` 的描述语义保住（原生 title 一律不写）。
 */

import { useEffect, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import { Tooltip } from './Tooltip';

/** `hover:hover` 门控：手机（无 hover）不渲染 tooltip（原语 hover 只认 mouse）。 */
export function useHoverCapable(): boolean {
  const read = (): boolean =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(hover: hover)').matches
      : true;
  const [ok, setOk] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mql = window.matchMedia('(hover: hover)');
    const on = (): void => setOk(mql.matches);
    mql.addEventListener?.('change', on);
    return () => mql.removeEventListener?.('change', on);
  }, []);
  return ok;
}

/** tooltip 内容节点的 id：触发器 aria-describedby 指向它（旧原生 title 的描述语义，换成显式 ARIA 关联）。 */
export function tipId(id: string): string {
  return `${id}-tip`;
}

export interface TipButtonProps
  extends Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    'id' | 'className' | 'children' | 'onClick' | 'disabled' | 'type' | 'aria-label'
  > {
  id: string;
  className?: string;
  /** 给则写 aria-label；不给则无障碍名来自按钮文字（如 sbTheme 的「石墨靛」）。 */
  ariaLabel?: string;
  tip: string;
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}

export function TipButton({ id, className, ariaLabel, tip, disabled, onClick, children, ...rest }: TipButtonProps) {
  const hoverCapable = useHoverCapable();
  const [open, setOpen] = useState(false);
  if (!hoverCapable) {
    return (
      <button
        type="button"
        id={id}
        className={className}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={onClick}
        {...rest}
      >
        {children}
      </button>
    );
  }
  /* render 传的就是那个真 <button>（rest：aria-controls / aria-expanded / hidden 等直落 DOM），不额外包壳；
   * aria-describedby 只在 popup 真的在 DOM 里时才挂（不悬空引用；popup 关闭即卸载）。 */
  return (
    <Tooltip.Root onOpenChange={setOpen}>
      <Tooltip.Trigger
        id={id}
        className={className}
        aria-label={ariaLabel}
        aria-describedby={open ? tipId(id) : undefined}
        onClick={onClick}
        closeOnClick
        render={<button type="button" disabled={disabled} {...rest} />}
      >
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner side="top" sideOffset={6}>
          <Tooltip.Popup id={tipId(id)} role="tooltip">
            {tip}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export interface TipSpanProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'id' | 'className' | 'children' | 'title'> {
  id: string;
  className?: string;
  tip: string;
  children: ReactNode;
}

/**
 * 非交互文本触发器（proto-chip / sb-saved / sb-proto 等 `<span>`）。
 * 与 TipButton 同一口径：hover:hover 门控、aria-describedby + role=tooltip、不写原生 title。
 * span 不可聚焦 → 只有 mouse hover 触发（与原生 title 语义一致）。
 */
export function TipSpan({ id, className, tip, children, ...rest }: TipSpanProps) {
  const hoverCapable = useHoverCapable();
  const [open, setOpen] = useState(false);
  if (!hoverCapable) {
    return (
      <span id={id} className={className} {...rest}>
        {children}
      </span>
    );
  }
  return (
    <Tooltip.Root onOpenChange={setOpen}>
      <Tooltip.Trigger
        id={id}
        className={className}
        aria-describedby={open ? tipId(id) : undefined}
        render={<span {...rest} />}
      >
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner side="top" sideOffset={6}>
          <Tooltip.Popup id={tipId(id)} role="tooltip">
            {tip}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
