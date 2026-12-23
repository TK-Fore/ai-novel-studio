// @vitest-environment jsdom
/**
 * E6 口径冒烟：证明「`.test.tsx` + 文件头 docblock 切 jsdom」这条链路在 vitest 5 下真实生效。
 *
 * 三件事缺一不可，这条用例就是它们的活证据：
 *   1) vitest.config.ts include 的 `*.test.{ts,tsx}` 花括号展开真的收得到本文件；
 *   2) `// @vitest-environment jsdom`（首行 docblock）在 vitest 5 + jsdom 31 下真的解析并切换环境
 *      —— 全局 environment 仍是 node，其余 47 个文件不受影响；
 *   3) React 19 的 createRoot + act 能在 jsdom 里渲染并断言真实 DOM。
 *
 * 放在 src/__tests__/（与 e2/e3 同目录）而非 ui/ 下：check-arch 的 ui-boundary 只扫
 * apps/dream-shell/src/ui，JSX 词法（blankComments/stripCode）对 .tsx 的适用性
 * 由紧随其后的词法 fixture commit 单独验证，这里不提前把 JSX 塞进受检子树。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// React 19 要求显式声明 act 环境，否则 act() 会告警且不生效。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function SmokeBadge({ label }: { label: string }) {
  return (
    <p id="smoke-badge" data-kind="demo">
      {label}
    </p>
  );
}

describe('E6 tsx + jsdom 冒烟', () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      const r = root;
      act(() => r.unmount());
      root = null;
    }
    document.body.innerHTML = '';
  });

  it('docblock 生效：本文件运行在 jsdom 而非 node', () => {
    expect(typeof window).toBe('object');
    expect(typeof document).toBe('object');
    expect(document.createElement('div').tagName).toBe('DIV');
  });

  it('createRoot + act 渲染最小 React 组件并断言 DOM', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const r = root;
    act(() => {
      r.render(<SmokeBadge label="你好，React 19" />);
    });
    const p = host.querySelector('#smoke-badge');
    expect(p).not.toBeNull();
    expect(p?.textContent).toBe('你好，React 19');
    expect(p?.getAttribute('data-kind')).toBe('demo');
  });
});
