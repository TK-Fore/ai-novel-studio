/**
 * 读 app.js 源码做「接线静态断言」的一个小工具。
 *
 * 为什么需要两个版本：
 *  - `scripts/check-arch.mjs` 的 `stripCode()` 会把注释**和**字符串一起换成空格 →
 *    适合断言「某个标识符有没有出现」，但不适合断言 `pushLayer('cand'` 这种带字符串字面量的写法；
 *  - 直接读原文又会被注释骗过（我在注释里写过 `layerStack.closeTop()` 的说明）。
 *
 * ⚠ 适用范围（E6 裁定 A）：本工具**只用于非 JSX 文件**（app.js 引导、services、registry 等
 * 命令式岛）。JS 词法启发式对 JSX 标签/文本区不成立（闭合标签 `</p>`、撇号、URL 都会带偏，
 * 见 jsx-lexer.test.ts 的 characterization fixture）；.tsx 组件的断言一律走 jsdom 行为断言。
 * check-arch 侧的 JSX 漏检已由 scripts/check-arch.mjs 的 blankJsx（TS AST 等长剥 JSX）解决。
 *
 * 所以这里补一个 `blankComments()`：**只**把注释换成空格，字符串与正则原样保留。
 * 实现与 `stripCode()` 同构（含正则/除号的启发式），只是「字符串 / 正则」分支改成原样输出 ——
 * 否则像 `v.replace(/^[「『"'【]+/, '')` 这种含引号的正则会把后面的代码吃成字符串
 * （实测过：会把 690 行附近之后整份文件的注释判失效）。
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

// jsdom 环境下 import.meta.url 可能是 http 方案（vite 注入）→ 用仓库根 cwd 定位（vitest root = 仓库根）。
function shellDir(): string {
  const a = resolve(process.cwd(), 'apps/dream-shell/src/shell');
  if (existsSync(join(a, 'app.js'))) return a;
  const b = resolve(process.cwd(), '../../apps/dream-shell/src/shell');
  if (existsSync(join(b, 'app.js'))) return b;
  throw new Error('e2-source: 找不到 apps/dream-shell/src/shell（cwd=' + process.cwd() + '）');
}

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...listTs(p));
    else if (/\.(ts|tsx|js|mjs)$/.test(ent.name)) out.push(p);
  }
  return out.sort();
}

/**
 * Phase 1 起命令逻辑拆进 `shell/commands/*.ts`，静态接线断言改为读「app.js + core + commands」聚合源；
 * Phase 5 起会话装配拆进 `shell/dom.ts` + `shell/session.ts`（同属组合根），一并纳入。
 * 顺序：app.js 全文在前，随后 shell 根的 dom.ts / session.ts，其余按路径排序（core/** 再 commands/**）。
 * 数组元素：{ path（相对 shell/）, text }，供「按文件扫描」的断言（e2-kit 顶层声明唯一性）使用。
 */
export function shellFileSources(): Array<{ path: string; text: string }> {
  const SHELL_DIR = shellDir();
  const appPath = join(SHELL_DIR, 'app.js');
  const list: Array<{ path: string; text: string }> = [
    { path: 'app.js', text: readFileSync(appPath, 'utf8') },
  ];
  for (const extra of ['dom.ts', 'session.ts', 'registry.js']) {
    const abs = join(SHELL_DIR, extra);
    if (existsSync(abs)) list.push({ path: extra, text: readFileSync(abs, 'utf8') });
  }
  for (const sub of ['core', 'commands']) {
    const dir = join(SHELL_DIR, sub);
    for (const abs of listTs(dir)) {
      list.push({
        path: sub + '/' + abs.slice(dir.length + 1).replace(/\\/g, '/'),
        text: readFileSync(abs, 'utf8'),
      });
    }
  }
  return list;
}

export function shellSources(): string {
  return shellFileSources()
    .map((f) => f.text)
    .join('\n');
}

export function blankComments(source: string): string {
  const src = String(source ?? '');
  const out: string[] = [];
  const n = src.length;
  let i = 0;
  let prevSignificant = '';
  const regexCanStart = (prev: string): boolean => prev === '' || '(,=:[!&|?{};+-*%^~<>'.includes(prev);

  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];

    // 行注释 → 空格到行尾
    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') {
        out.push(' ');
        i += 1;
      }
      continue;
    }
    // 块注释 → 空格（保留换行）
    if (ch === '/' && next === '*') {
      out.push(' ', ' ');
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        out.push(src[i] === '\n' ? '\n' : ' ');
        i += 1;
      }
      if (i < n) {
        out.push(' ', ' ');
        i += 2;
      }
      continue;
    }
    // 字符串字面量 → 原样保留（含转义）
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out.push(ch);
      i += 1;
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < n) {
          out.push(src[i] as string, src[i + 1] as string);
          i += 2;
          continue;
        }
        out.push(src[i] as string);
        i += 1;
      }
      if (i < n) {
        out.push(src[i] as string);
        i += 1;
      }
      prevSignificant = quote;
      continue;
    }
    // 正则字面量 → 原样保留（含引号，不能让它们被当成字符串开头）
    if (ch === '/' && regexCanStart(prevSignificant)) {
      out.push(ch);
      i += 1;
      let inClass = false;
      while (i < n) {
        const c = src[i] as string;
        if (c === '\\' && i + 1 < n) {
          out.push(c, src[i + 1] as string);
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          out.push(c);
          i += 1;
          break;
        } else if (c === '\n') {
          break;
        }
        out.push(c);
        i += 1;
      }
      prevSignificant = '/';
      continue;
    }

    out.push(ch as string);
    if (!/\s/.test(ch as string)) prevSignificant = ch as string;
    i += 1;
  }
  return out.join('');
}