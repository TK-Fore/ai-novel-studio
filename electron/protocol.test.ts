/**
 * 协议层 CSP 回归：`app://novel` 的 script-src 里 sha256 哈希必须是**带单引号**的 CSP 源表达式。
 *
 * 2026-12-25 Electron 冒烟发现：`script-src 'self' sha256-…`（缺引号）被 Chromium 视为非法源，
 * 首屏内联主题脚本整段被 CSP 拦截（用户选过的主题在桌面端首屏闪回默认 graphite）。
 * 这里把「引号写法」与「哈希值必须等于 index.html 内联脚本的实际 sha256」一起钉死，
 * 防止改 index.html 那段脚本或改 protocol.ts 时再次静默失效。
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { INLINE_SCRIPT_SHA256, PROD_CSP } from './protocol.js';

const INDEX_HTML = readFileSync(fileURLToPath(new URL('../apps/dream-shell/index.html', import.meta.url)), 'utf8');

describe('electron/protocol · 生产 CSP 内联脚本哈希', () => {
  it('script-src 里哈希带单引号（CSP 源表达式语法要求）', () => {
    expect(PROD_CSP).toContain(`script-src 'self' '${INLINE_SCRIPT_SHA256}'`);
    // 反例：裸哈希（缺引号）是 2026-12-25 冒烟抓到的真实 bug
    expect(PROD_CSP).not.toContain(`script-src 'self' ${INLINE_SCRIPT_SHA256}`);
  });

  it('哈希值等于 index.html 首屏主题内联脚本的实际 sha256', () => {
    const m = /<script>([\s\S]*?)<\/script>/.exec(INDEX_HTML);
    expect(m, 'index.html 缺少首屏主题内联脚本').not.toBeNull();
    const actual = createHash('sha256').update(m![1]!).digest('base64');
    expect(INLINE_SCRIPT_SHA256).toBe(`sha256-${actual}`);
  });
});
