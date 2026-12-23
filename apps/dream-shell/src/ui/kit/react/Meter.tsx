/**
 * kit/Meter（#18 进度条「已攒 N/8」，自建）。
 *
 * role=progressbar + aria-valuenow/min/max；**非进度条不得借用它**。
 * 尺寸走 tokens 的 --style-meter-w/h（72×4）。
 */

import { mergeClass } from './class-names';

export interface MeterProps {
  value: number;
  max?: number;
  /** 无障碍名（如「已攒文风卡」）。 */
  label: string;
  className?: string;
}

export function Meter({ value, max = 8, label, className }: MeterProps) {
  const clamped = Math.max(0, Math.min(value, max));
  const pct = max > 0 ? (clamped / max) * 100 : 0;
  return (
    <div
      className={mergeClass('ui-meter', className)}
      role="progressbar"
      aria-label={label}
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={max}
    >
      <span className="ui-meter-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}