/**
 * kit/MenuHost（React 侧）：#xMore / #cardMenu / #pickerMenu 共用一份。
 *
 * 菜单是**守卫层**（pushGuard，不占浏览器历史），其余语义与 DialogHost 完全
 * 同构 —— 所以直接复用 createReactDialogHost，只把 pushHistory 适配成 pushGuard
 * （prio 省略时由 layerStack 查 LAYER_PRIORITY：xmore=110 等）。
 * 不另写一份注册表逻辑：两份必然漂移（E2 的教训）。
 */

import type { ComponentProps, ReactNode } from 'react';
import { createReactDialogHost, type ReactDialogHost } from './DialogHost';
import { useStore } from '../../store';
import { Menu } from './Menu';

export interface MenuHostStack {
  pushGuard(name: string, close: () => void, prio?: number): void;
  close(name: string): boolean;
}

export type ReactMenuHost = ReactDialogHost;

export function createReactMenuHost(stack: MenuHostStack): ReactMenuHost {
  return createReactDialogHost({
    pushHistory: (name, close) => stack.pushGuard(name, close),
    close: (name) => stack.close(name),
  });
}

export interface HostedMenuProps extends Omit<ComponentProps<typeof Menu.Root>, 'open' | 'onOpenChange'> {
  host: ReactMenuHost;
  id: string;
  children?: ReactNode;
}

export function HostedMenu({ host, id, children, ...rest }: HostedMenuProps) {
  const open = useStore(host.store, (s) => s.open[id] === true);
  return (
    <Menu.Root
      {...rest}
      open={open}
      onOpenChange={(next) => {
        if (!next) host.get(id)?.close();
      }}
    >
      {children}
    </Menu.Root>
  );
}