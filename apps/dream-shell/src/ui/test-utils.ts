/**
 * React 行为测试的工具箱（E6 阶段 1）。
 *
 * 两件事：
 *  1. installDomStubs()：补 jsdom 31 的实测缺口 —— ResizeObserver /
 *     IntersectionObserver / requestAnimationFrame(+cancel) /
 *     Element.prototype.scrollIntoView / window.visualViewport。
 *     （MutationObserver / matchMedia / getComputedStyle / focus 都有，不用补。）
 *     **不加全局 setupFiles**：需要 DOM 的测试文件首行 `// @vitest-environment jsdom`，
 *     文件内自行调 installDomStubs()；node 环境的测试不受影响。
 *     全部幂等：已有实现不覆盖。
 *  2. renderWithServices()：@testing-library/react 的 render 包一层
 *     ServicesProvider（可注入替身 services）。vitest globals=false →
 *     RTL 不自动 cleanup，测试文件自己在 afterEach 调 cleanup()。
 */

import { createElement, type ReactElement } from 'react';
import { render, type RenderOptions, type RenderResult } from '@testing-library/react';
import { ServicesProvider } from './react/ServicesProvider';
import type { Services } from './services/registry';

export function installDomStubs(): void {
  const g = globalThis as Record<string, unknown>;

  // React 19 act 环境声明（与 react-jsdom-smoke 同口径）
  g.IS_REACT_ACT_ENVIRONMENT = true;

  if (typeof g.ResizeObserver === 'undefined') {
    g.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  if (typeof g.IntersectionObserver === 'undefined') {
    g.IntersectionObserver = class {
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds = [];
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): unknown[] {
        return [];
      }
    };
  }
  if (typeof g.requestAnimationFrame !== 'function') {
    g.requestAnimationFrame = (fn: (t: number) => void): number =>
      setTimeout(() => fn(Date.now()), 16) as unknown as number;
    g.cancelAnimationFrame = (id: number): void => clearTimeout(id);
  }
  if (typeof Element !== 'undefined' && typeof Element.prototype.scrollIntoView !== 'function') {
    Element.prototype.scrollIntoView = function scrollIntoView(): void {};
  }
  const w = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null;
  if (w && typeof w.visualViewport === 'undefined') {
    Object.defineProperty(w, 'visualViewport', {
      configurable: true,
      writable: true,
      value: {
        width: w.innerWidth,
        height: w.innerHeight,
        offsetLeft: 0,
        offsetTop: 0,
        scale: 1,
        addEventListener(): void {},
        removeEventListener(): void {},
        dispatchEvent(): boolean {
          return true;
        },
      },
    });
  }
}

export interface RenderWithServicesOptions extends RenderOptions {
  /** 省略 = 应用级单例（registry）。测试注入替身。 */
  services?: Services;
}

export function renderWithServices(ui: ReactElement, options: RenderWithServicesOptions = {}): RenderResult {
  const { services, ...rest } = options;
  return render(ui, {
    wrapper: ({ children }) => createElement(ServicesProvider, { services }, children),
    ...rest,
  });
}

export { cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react';