/**
 * kit/Tooltip（React 薄封装，#10）。
 *
 * 口径：delay=400 显式写在 Provider 上（不许依赖任何默认值）。
 * 1.10.0 实测三级优先级：Trigger.delay > Provider(group).delay > OPEN_DELAY(=600)
 * （TooltipTrigger.mjs:86 `delay ?? group.delay ?? OPEN_DELAY`；constants.mjs:1 OPEN_DELAY=600）。
 * Root 没有 delay prop；Trigger 上有（@default 600）。Provider.d.mts 里的 @default 400
 * 挂在 timeout 上（组内相邻 tooltip 即时开的窗口），不是 delay 的默认值 —— Provider.delay 无默认。
 * 偏差 6（已裁定接受）：同 Provider 组内一旦有 tooltip 显示过，相邻 tooltip 即时开（0ms，
 * getOpenDelay 开头 group.current 短路）；首个必须 400ms —— F2 起用 jsdom 断言证明首个 400ms。
 * hover 只对 mouse 生效（useHoverTriggerInteraction mouseOnly:true，pen/touch 不触发）；
 * focus 可触发；不承载唯一信息；原语 1.10.0 不给（Trigger/Popup 源码无 aria 关联）；
 * 由调用侧在 Trigger 写 aria-describedby={open ? tipId(id) : undefined} + Popup id + role="tooltip"
 * （F2 TipButton 已做，见清单 #10）。
 * 手机不出现 —— hover:hover 媒体查询门控由调用方做，这里不做 UA 嗅探。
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