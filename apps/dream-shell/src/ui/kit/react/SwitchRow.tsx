/**
 * kit/SwitchRow（#15 开关行，kit 第 7 件自建展示件）。
 *
 * 裁决：**整行不可点** —— 只有开关本体可点（防误触改正文设置）。
 * 行容器不挂任何 onClick；aria-labelledby 指向 .t 标题（原语代管 aria-checked）。
 * 双跑：沿用现网 .opt-row / .t / .d 类名与结构。
 */

import { useId, type ReactNode } from 'react';
import { Switch } from './Switch';
import { mergeClass } from './class-names';

export interface SwitchRowProps {
  title: ReactNode;
  desc?: ReactNode;
  /** 显式无障碍名（现网 markup 是 aria-label 的场合逐字照搬；不给则回落到 aria-labelledby → .t）。 */
  ariaLabel?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}

export function SwitchRow({
  title,
  desc,
  ariaLabel,
  checked,
  defaultChecked,
  onCheckedChange,
  disabled,
  className,
}: SwitchRowProps) {
  const titleId = useId();
  return (
    <div className={mergeClass('opt-row', className)}>
      <div>
        <div className="t" id={titleId}>
          {title}
        </div>
        {desc !== undefined ? <div className="d">{desc}</div> : null}
      </div>
      <Switch.Root
        checked={checked}
        defaultChecked={defaultChecked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : titleId}
      >
        <Switch.Thumb />
      </Switch.Root>
    </div>
  );
}