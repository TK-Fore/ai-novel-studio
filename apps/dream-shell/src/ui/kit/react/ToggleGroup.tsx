/**
 * kit/ToggleGroup + Toggle（React 薄封装，#13 .seg 三处 / #themeGrid）。
 *
 * ⚠ 1.10.0 里这两个都是**单组件**（不是命名空间）：ToggleGroup 只给一组
 * Toggle 提供共享状态，子项必须是 <Toggle value="…">。互斥单选 multiple=false
 * （默认），选中态 aria-pressed / data-pressed 由原语代管，不再手写。
 * 选中态配色：kit.css 的 .ui-toggle[data-pressed] 走 --brand 系（W11 裁决）。
 */

import type { ComponentProps } from 'react';
import { ToggleGroup as BaseToggleGroup, Toggle as BaseToggle } from './primitives';
import { mergeClass } from './class-names';

export type ToggleGroupProps = ComponentProps<typeof BaseToggleGroup>;
export type ToggleProps = ComponentProps<typeof BaseToggle>;

export function ToggleGroup({ className, ...rest }: ToggleGroupProps) {
  return <BaseToggleGroup {...rest} className={mergeClass('ui-toggle-group', className)} />;
}

export function Toggle({ className, ...rest }: ToggleProps) {
  return <BaseToggle {...rest} className={mergeClass('ui-toggle', className)} />;
}