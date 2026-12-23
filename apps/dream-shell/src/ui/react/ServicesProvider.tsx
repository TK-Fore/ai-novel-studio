/**
 * React 岛的 service 注入点（E6 阶段 1）。
 *
 * 默认值 = services/registry 的应用级单例；测试用 <ServicesProvider services={…}>
 * 整体或按件替换（如注入 createLayerStack({ history: null })），不碰真单例。
 * 不新造 `@/` 别名 —— 仓内只有 4 个 @novel/*，这里一律相对路径。
 */

import { createContext, useContext, type ReactNode } from 'react';
import { services as defaultServices, type Services } from '../services/registry';

const ServicesContext = createContext<Services>(defaultServices);

export interface ServicesProviderProps {
  /** 省略 = 应用级单例（registry）。测试注入替身。 */
  services?: Services;
  children?: ReactNode;
}

export function ServicesProvider({ services = defaultServices, children }: ServicesProviderProps) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

export function useServices(): Services {
  return useContext(ServicesContext);
}