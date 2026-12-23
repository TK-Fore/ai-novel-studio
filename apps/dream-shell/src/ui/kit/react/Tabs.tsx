/**
 * kit/Tabs（React 薄封装，#13 梦境 tabs）。
 *
 * 现网 #dreamTabs 缺的三件由原语补齐：Panel 渲染 role=tabpanel、Tab 带
 * aria-controls、roving tabindex 代管。aria-selected 不再手写。
 * 选中态配色走 --brand 系（kit.css），不许 --ai（W11：--ai 是来源色不是选中态）。
 */

import type { ComponentProps } from 'react';
import { Tabs as Base } from './primitives';
import { mergeClass } from './class-names';

function TabsList({ className, ...rest }: ComponentProps<typeof Base.List>) {
  return <Base.List {...rest} className={mergeClass('ui-tabs-list', className)} />;
}

function TabsTab({ className, ...rest }: ComponentProps<typeof Base.Tab>) {
  return <Base.Tab {...rest} className={mergeClass('ui-tabs-tab', className)} />;
}

function TabsPanel({ className, ...rest }: ComponentProps<typeof Base.Panel>) {
  return <Base.Panel {...rest} className={mergeClass('ui-tabs-panel', className)} />;
}

export const Tabs = {
  Root: Base.Root,
  List: TabsList,
  Tab: TabsTab,
  Panel: TabsPanel,
  Indicator: Base.Indicator,
};