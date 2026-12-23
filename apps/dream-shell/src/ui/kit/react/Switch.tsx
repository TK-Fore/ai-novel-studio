/**
 * kit/Switch（React 薄封装，#14 开关 6 处）。
 *
 * role=switch / aria-checked 由原语给；皮按现网 .switch 规格 38×22（kit.css）。
 * 无障碍名由调用方给 aria-label / aria-labelledby（SwitchRow 自动指 .t）。
 */

import type { ComponentProps } from 'react';
import { Switch as Base } from './primitives';
import { mergeClass } from './class-names';

function SwitchRoot({ className, ...rest }: ComponentProps<typeof Base.Root>) {
  return <Base.Root {...rest} className={mergeClass('ui-switch', className)} />;
}

function SwitchThumb({ className, ...rest }: ComponentProps<typeof Base.Thumb>) {
  return <Base.Thumb {...rest} className={mergeClass('ui-switch-thumb', className)} />;
}

export const Switch = {
  Root: SwitchRoot,
  Thumb: SwitchThumb,
};