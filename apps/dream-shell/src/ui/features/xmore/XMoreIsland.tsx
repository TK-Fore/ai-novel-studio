/**
 * F6 ▾ 更多续写选项岛（#6：Base UI Menu + MenuHost 守卫层 layer:'xmore'）。
 *
 * 开合真源在 app.js 建的 createReactMenuHost(layerStack) → host.store（HostedMenu 受控）。
 *  - 锚定：#ghostPillMore（Menu.Positioner 的 anchor getter）；不锁滚动/无 backdrop → modal={false}；
 *  - Esc：escClosable={false} → 否决原语关闭且不吞事件，document 的 layerStack.closeTop() 唯一权威
 *    （xmore prio 110 最高）；关后由 app.js 的 onOpenChange(open,'layer') 回焦 #ghostPillMore；
 *  - 点外 / 点条目：原语 closeOnPressOutside / closeOnClick 关（host.close，不回焦）；
 *  - finalFocus={false}：焦点归还全部由 app.js 管（Esc 回焦、其余不回，旧行为）。
 *  - 业务（连写 2/3 段 / 写到下一节点 / 换写法）在 registry.js —— 经 actions.pick 注入；文案与 data-xmore 保留。
 */

import { createRoot, type Root } from 'react-dom/client';
import { useRef } from 'react';
import { HostedMenu, Menu, type ReactMenuHost } from '../../kit/react';

export type XMoreAction = 'cont2' | 'cont3' | 'toNext' | 'style';

export interface XMoreActions {
  pick(action: XMoreAction): void;
}

const PILL_MORE_ID = 'ghostPillMore';

export function XMoreIsland({ host, actions }: { host: ReactMenuHost; actions: XMoreActions }) {
  const firstRef = useRef<HTMLDivElement>(null);
  return (
    <HostedMenu host={host} id="xmore" modal={false} escClosable={false}>
      <Menu.Portal>
        <Menu.Positioner
          className="x-more-positioner"
          anchor={() => document.getElementById(PILL_MORE_ID)}
          side="bottom"
          align="start"
          sideOffset={6}
        >
          <Menu.Popup className="x-more" aria-label="更多续写选项" finalFocus={false} initialFocus={firstRef}>
            <Menu.Item ref={firstRef} className="x-more-item" data-xmore="cont2" onClick={() => actions.pick('cont2')}>
              连写 2 段
            </Menu.Item>
            <Menu.Item className="x-more-item" data-xmore="cont3" onClick={() => actions.pick('cont3')}>
              连写 3 段
            </Menu.Item>
            <Menu.Item className="x-more-item" data-xmore="toNext" onClick={() => actions.pick('toNext')}>
              写到下一节点
            </Menu.Item>
            <Menu.Separator className="x-more-sep" />
            <Menu.Item className="x-more-item" data-xmore="style" onClick={() => actions.pick('style')}>
              换个写法…
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </HostedMenu>
  );
}

/** app.js 启动时调一次；容器缺失退化 no-op。host/handle 由 app.js 建（xmore 在其上注册）。 */
export function mountXMore(
  container: HTMLElement | null,
  deps: { host: ReactMenuHost; actions: XMoreActions },
): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<XMoreIsland host={deps.host} actions={deps.actions} />);
  return root;
}
