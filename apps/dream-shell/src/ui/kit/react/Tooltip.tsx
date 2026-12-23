/**
 * kit/Tooltip（React 薄封装，#10）。
 *
 * 口径：delay=400（1.10.0 里 delay 只在 Provider 上，Root 没有该 prop ——
 * Provider 统一包一层即全站生效）；仅 hover:hover 出现、focus 可触发（原语默认）；
 * 不承载唯一信息；aria-describedby 由原语给。
 * 手机不出现 —— 调用方按媒体查询决定是否渲染，这里不做 UA 嗅探。
 */

import type { ComponentProps } from 'react';
import { Tooltip as Base } from './primitives';
import { mergeClass } from './class-names';

export const TOOLTIP_DELAY_MS = 400;

function TooltipProvider({ delay = TOOLTIP_DELAY_MS, ...rest }: ComponentProps<typeof Base.Provider>) {
  return <Base.Provider {...rest} delay={delay} />;
}

function TooltipPopup({ className, ...rest }: ComponentProps<typeof Base.Popup>) {
  return <Base.Popup {...rest} className={mergeClass('ui-tooltip-popup', className)} />;
}

export const Tooltip = {
  Provider: TooltipProvider,
  Root: Base.Root,
  Trigger: Base.Trigger,
  Portal: Base.Portal,
  Positioner: Base.Positioner,
  Popup: TooltipPopup,
  Arrow: Base.Arrow,
};