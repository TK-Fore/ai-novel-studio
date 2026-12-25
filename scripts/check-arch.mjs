#!/usr/bin/env node
/**
 * check-arch.mjs — 架构边界门禁（纯 Node、毫秒级；唯一依赖 typescript —— 仅供 blankJsx 用官方 parser 定 JSX 边界）
 *
 * 两条红线（总纲 §4「分层与依赖方向」/ 汇编 §6 门禁表）：
 *   A. `packages/usecase/src/**`  —— 用例层零 DOM、零 Node 专有 API
 *   A2. `apps/dream-shell/src/shell/core/**` —— 无头核心零 DOM、不 import UI / 命令模块
 *      不得出现：document / window / process.* / 导入 fs · path（含 node: 前缀）
 *   B. `apps/dream-shell/src/ui/**` —— UI 层不直连外部
 *      不得出现：invoke / fetch / adapter / generate
 *
 * 四条设计约束（踩过坑才有的）：
 *   1) **剥注释 + 剥字符串字面量** 之后再匹配。否则会自伤：
 *      ui 层写 `const label = 'fetch failed'`、用例层写注释「不要用 window」都会假红；
 *      更隐蔽的是**门禁自己的测试 fixture** 里写着 `import fs from 'fs'` 这种字符串 →
 *      所以 import 说明符也改成「在剥离后的源码上找关键字，再回原文同一 offset 读引号内容」。
 *   2) **不扫裸词 `path` / `process`**。裸词会打到 `filePath` / `paths` / `processChoice`
 *      这类正常标识符 —— 只认「锚定形态」：
 *        - `document` / `window` 这类 DOM 全局的**标识符引用**（前一位不是标识符字符、也不是 `.`，
 *          后面不是对象字面量的 `:`）；`typeof window` 也算（`typeof` 不是标识符字符，天然命中）；
 *        - `process.env` / `process.cwd()` 这类**成员访问**；
 *        - `fs` / `path` 只在**模块说明符**里判（`/^node:/` 全部内置 + `fs` / `path` 前缀），
 *          另加一层兜底：`path.join(...)`、`fs.readFile(...)` 这类**成员调用**。
 *   3) **可证伪**：核心是纯函数 `check(files, rules)`，CLI 只是一层壳；
 *      `--selftest` 用内联 fixture（含 JSX 场景）验证「该红的红、该绿的绿」。
 *   4) **容忍目录尚不存在**：`apps/dream-shell/src/ui/` 在 E1 之前不存在 → 跳过，不报错；
 *      但「一个文件都没扫到」是异常（多半是路径写错）→ exit 1。
 *   5) **JSX 预处理（E6 裁定 G）**：`.tsx` 先经 `blankJsx` 把 JSX 标签/文本区等长替空格
 *      （`{}` 表达式容器内的代码保留并递归），再交给 stripCode。stripCode 的启发式只对
 *      纯 JS 成立：不剥 JSX 时，闭合标签 `</p>`、自闭合 `}/>` 的 `/` 会被误判正则开头、
 *      JSX 文本的撇号/URL 会被误判字符串/行注释 → **真实违规被吞（假绿，实测 5 类全漏）**。
 *      ⚠ ScriptKind 必须按扩展名选：对 `.ts` 也用 TSX 会把 `<T>(…)=>` 泛型箭头当 JSX 剥掉
 *      （persist.ts:82 踩过）。非 .tsx 一律恒等返回，保证对现有受检文件零回归。
 *
 * 退出码：有违规 → 1；零文件可扫 → 1；其余 → 0。
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SELF = resolve(fileURLToPath(import.meta.url));
/** 仓库根（脚本在 `<root>/scripts/` 下）。导出给自测用 —— 免得测试文件为了算路径去 import node:url。 */
export const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/**
 * 遍历时整体跳过的目录（与 .gitignore / 构建产物一致）。
 * 注意**故意不跳过 `build`**：被检的两棵子树都很窄（`packages/usecase/src`、`apps/dream-shell/src/ui`），
 * 里面真出现一个叫 `build` 的目录也只可能是源码 —— 跳过它就是留一个静默的洞。
 */
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'target',
  '.git',
  'coverage',
  '.vite',
  'playwright-report',
  'test-results',
]);

/* ================= 规则集（对外可见，便于单测直接引用） ================= */

const IDENT = '(?<![\\w$.])'; // 前一字符不是标识符字符、也不是 `.`（排除 obj.window 这类成员）

/**
 * `document` / `window` 的「值是值」判定：后面不能紧跟 `:`。
 * 理由：`const shapes = { window: 1 }` 这类**对象字面量的键**不是 DOM 引用，
 * 误报会让整条门禁失去公信力（人们会直接关掉它）。
 * 已知取舍：三元 `cond ? window : null` 的 `window` 会漏 —— 但它必然还有
 * 别处真用到（`window.x` / `typeof window`），那处照样命中；宁可漏一个分支，不制造噪声。
 */
const NOT_A_KEY = '(?!\\s*:)';

export const ARCH_RULES = [
  {
    id: 'usecase-boundary',
    desc: '用例层：零 DOM、零 Node 专有 API',
    roots: ['packages/usecase/src'],
    codePatterns: [
      { id: 'dom-document', re: new RegExp(`${IDENT}document\\b${NOT_A_KEY}`, 'g'), what: 'document（DOM 全局）' },
      { id: 'dom-window', re: new RegExp(`${IDENT}window\\b${NOT_A_KEY}`, 'g'), what: 'window（DOM 全局）' },
      { id: 'node-process', re: /(?<![\w$.])process\s*(?:\.|\[)/g, what: 'process.*（Node 全局）' },
      // 兜底：就算有人把 fs / path 藏着掖着（解构别名、全局注入）也抓得到成员调用
      {
        id: 'node-path-call',
        re: /(?<![\w$.])path\s*\.\s*(?:join|resolve|dirname|basename|relative|normalize|extname|parse|sep|delimiter|posix|win32)\b/g,
        what: 'path.*（Node 内置模块）',
      },
      {
        id: 'node-fs-call',
        re: /(?<![\w$.])fs\s*\.\s*(?:readFile|readFileSync|writeFile|writeFileSync|appendFile|readdir|readdirSync|existsSync|stat|statSync|mkdir|mkdirSync|unlink|unlinkSync|promises)\b/g,
        what: 'fs.*（Node 内置模块）',
      },
    ],
    /** 模块说明符（import / export from / require / 动态 import）黑名单 */
    importPatterns: [
      { id: 'import-node-builtin', re: /^node:/, what: 'node: 内置模块导入' },
      { id: 'import-fs', re: /^(?:node:)?fs(?:\/|$)/, what: '导入 fs' },
      { id: 'import-path', re: /^(?:node:)?path(?:\/|$)/, what: '导入 path' },
    ],
  },
  {
    id: 'core-boundary',
    desc: '无头核心 shell/core：零 DOM、不 import UI / 命令模块（Phase 0 起）',
    roots: ['apps/dream-shell/src/shell/core'],
    codePatterns: [
      { id: 'dom-document', re: new RegExp(`${IDENT}document\\b${NOT_A_KEY}`, 'g'), what: 'document（DOM 全局）' },
      { id: 'dom-window', re: new RegExp(`${IDENT}window\\b${NOT_A_KEY}`, 'g'), what: 'window（DOM 全局）' },
      { id: 'dom-query', re: /(?<![\w$.])\$\$?\s*\(/g, what: '$() / $$() 选择器' },
    ],
    importPatterns: [
      { id: 'core-import-ui', re: /(?:^|\/)ui\/(?:features|kit)\//, what: '核心不得 import UI（features / kit）' },
      { id: 'core-import-commands', re: /(?:^|\/)shell\/commands\//, what: '核心不得 import 命令模块' },
    ],
  },
  {
    id: 'commands-boundary',
    desc: '命令模块 shell/commands：互不 import（只经 ctx.commands）、禁顶层共享 var（Phase 1 起）',
    roots: ['apps/dream-shell/src/shell/commands'],
    codePatterns: [
      {
        id: 'commands-top-level-var',
        // 顶层（行首无缩进）var 声明 = 跨命令共享状态的口子；跨域状态只能走 ctx.doc / ctx.commands 接口。
        // 工厂体内（2 空格缩进）的 var 是模块私有状态，不命中。
        re: /^var[ \t]+[A-Za-z_$][\w$]*\s*=/gm,
        what: '顶层 var（跨命令共享状态；只能走 ctx.doc / ctx.commands）',
      },
    ],
    importPatterns: [
      {
        id: 'commands-import-sibling',
        // `./x` 兄弟命令模块；任意路径里的 `commands/` 也拒（含 ../shell/commands/x）。
        // 同域子目录（如 ./shelf/render）不命中（`./x` 后不能有 `/`）。
        re: /^(?:\.\/[^/]+$|(?:.*\/)?commands\/)/,
        what: '命令模块不得 import 兄弟命令模块（跨域只经 ctx.commands）',
      },
    ],
  },
  {
    id: 'ui-boundary',
    desc: 'UI 层：不直连接口/模型（只经 usecase 与 ports）',
    roots: ['apps/dream-shell/src/ui'],
    codePatterns: [
      { id: 'ui-invoke', re: /(?<![\w$])invoke\b/g, what: 'invoke（直连壳命令）' },
      { id: 'ui-fetch', re: /(?<![\w$])fetch\b/g, what: 'fetch（直连网络）' },
      { id: 'ui-adapter', re: /(?<![\w$])adapter\b/gi, what: 'adapter（直连模型适配器）' },
      { id: 'ui-generate', re: /(?<![\w$])generate\b/gi, what: 'generate（直调模型）' },
    ],
    /**
     * E6 阶段 1：组件库进口管制。**必须两条**，不许合成一条带 except ——
     * except 是规则级的，合一条会让 primitives.ts 引 radix/vaul 也蹭到豁免（外溢）。
     * except 用**精确全等**（includes），相似路径（primitives.tsx / primitives.ts.bak）不许蹭。
     */
    importPatterns: [
      {
        id: 'ui-baseui-direct',
        re: /^@base-ui\//,
        what: '直接 import Base UI（唯一入口 kit/react/primitives.ts，feature 走 kit barrel）',
        except: ['apps/dream-shell/src/ui/kit/react/primitives.ts'],
      },
      {
        id: 'ui-other-kit-lib',
        re: /^(?:radix-|@radix-ui\/|vaul(?:$|\/))/,
        what: '引入其它组件库（radix / vaul 一律拒，无豁免）',
      },
    ],
  },
  {
    id: 'island-boundary',
    desc: '岛 ui/features：不得 import shell/commands 或 shell/core（只吃快照、发 actions；Phase 1 起）',
    roots: ['apps/dream-shell/src/ui/features'],
    codePatterns: [],
    importPatterns: [
      { id: 'island-import-commands', re: /(?:^|\/)shell\/commands\//, what: '岛不得 import shell/commands（岛只经 actions 回注命令）' },
      { id: 'island-import-core', re: /(?:^|\/)shell\/core\//, what: '岛不得 import shell/core（无头核心归命令/装配层用）' },
    ],
  },
];

/* ================= JSX 预处理：TS AST 等长剥 JSX（E6 裁定 G） ================= */

/**
 * 把 `.tsx` 里的 **JSX 开/闭标签 + JsxText 文本区**按 offset 等长替空格（保留换行），
 * `{}` 表达式容器内的代码**原样保留并递归**（容器里本来就是 JS，违规照样要抓）。
 * 之后交给 stripCode —— 它的启发式输入域回到「纯 JS」，一字不用改。
 *
 * 为什么不是「完整词法器」：JSX 边界由 **TS 官方 parser** 给出（仓内 typescript，零新增依赖），
 * 这里只做「按 AST 区间打空格」一件事。不 transpile —— transpile 会摇掉未使用的 import、
 * 注入 react/jsx-runtime，破坏 scanImportSpecifiers 的说明符保真与 offset 对应。
 *
 * ⚠ **ScriptKind 必须按扩展名选**（isTsx 由调用方按 path 判）：对 `.ts` 用 TSX 会把
 * `<T>(key: string): T | null =>` 泛型箭头当 JSX 元素整段剥掉（persist.ts:82 实测踩过）。
 * 非 .tsx 恒等返回 → 对现有受检文件零回归。
 *
 * 等长保行号：输出与输入逐字符等长、换行原位保留 → lineOf 与 scanImportSpecifiers
 * 的「剥后找关键字、回原文同 offset 读说明符」对应关系不破。
 *
 * ⚠ **开标签不能整段剥**（G2 修正）：属性值 `{}` 里是纯 JS，**UI 层违规最可能就藏在
 * onClick 回调里**（`<Foo onClick={() => invoke('…')} />`）。整段剥开标签/自闭合元素会把
 * JsxAttributes → JsxAttribute → JsxExpression → ArrowFunction 一起打空格 → 假绿；
 * 属性内动态 `import('node:fs')` 也会因此漏掉 importPatterns 黑名单。
 * 所以开标签只剥「皮」（`<`+tagName、属性名/=、字符串值、收尾 `>`/`/>`），
 * 属性的 `{}` 表达式容器与 children 的容器走**同一个** walkExprContainer，语义不许两套。
 */
export function blankJsx(source, isTsx) {
  const src = String(source ?? '');
  if (!isTsx) return src;
  const sf = ts.createSourceFile('v.tsx', src, ts.ScriptTarget.Latest, /* setParentNodes */ true, ts.ScriptKind.TSX);
  const out = src.split('');
  /** [a, b) 区间打空格（换行保留）。 */
  const br = (a, b) => {
    for (let i = a; i < b && i < out.length; i += 1) if (out[i] !== '\n') out[i] = ' ';
  };
  /** `{}` 表达式容器：只剥 `{`/`}` 皮，表达式递归。children 与属性值共用，语义完全一致。 */
  const walkExprContainer = (ch) => {
    const e = ch.expression;
    br(ch.getStart(sf), e ? e.getStart(sf) : ch.end);
    if (e) walk(e);
    br(e ? e.end : ch.getStart(sf), ch.end);
  };
  /** 孩子列表：JsxText 剥掉；JsxExpression 走容器；嵌套元素递归。 */
  const walkChildren = (children) => {
    for (const ch of children) {
      if (ts.isJsxText(ch)) br(ch.getStart(sf), ch.end);
      else if (ts.isJsxExpression(ch)) walkExprContainer(ch);
      else walk(ch);
    }
  };
  /** 开标签（含自闭合）：剥 `<`+tagName，属性逐个处理，剥结尾 `>` 或 `/>`（同时消灭 R1 的 `/` 误判）。 */
  const walkOpening = (open) => {
    br(open.getStart(sf), open.tagName.end);
    for (const a of open.attributes.properties) {
      if (ts.isJsxSpreadAttribute(a)) {
        // {...props} → 只剥 { 与 }，表达式递归
        const e = a.expression;
        br(a.getStart(sf), e.getStart(sf));
        walk(e);
        br(e.end, a.end);
      } else if (ts.isJsxAttribute(a)) {
        const init = a.initializer;
        if (!init) {
          // 布尔属性 <Foo disabled />
          br(a.getStart(sf), a.end);
          continue;
        }
        if (ts.isJsxExpression(init)) {
          // onClick={…} → 剥属性名/= 皮，{} 容器复用 children 那套
          br(a.getStart(sf), init.getStart(sf));
          walkExprContainer(init);
          br(init.end, a.end);
        } else if (ts.isStringLiteral(init)) {
          // aria-label="generate draft" → 整体剥（含引号）
          br(a.getStart(sf), a.end);
        } else {
          // icon={<b>…</b>} → 属性值本身是 JSX，递归
          br(a.getStart(sf), init.getStart(sf));
          walk(init);
          br(init.end, a.end);
        }
      } else {
        walk(a);
      }
    }
    br(open.attributes.end, open.end);
  };
  function walk(node) {
    if (ts.isJsxElement(node)) {
      walkOpening(node.openingElement);
      walkChildren(node.children);
      br(node.closingElement.getStart(sf), node.end);
      return;
    }
    if (ts.isJsxSelfClosingElement(node)) {
      walkOpening(node);
      return;
    }
    if (ts.isJsxFragment(node)) {
      br(node.getStart(sf), node.openingFragment.end);
      walkChildren(node.children);
      br(node.closingFragment.getStart(sf), node.end);
      return;
    }
    ts.forEachChild(node, walk);
  }
  walk(sf);
  return out.join('');
}

/* ================= 词法：剥注释 + 剥字符串（保留行号与列位） ================= */

/**
 * 把注释、字符串字面量、正则字面量替换成空格（**保留换行**，所以行号不变）。
 * 目的：后续正则只在「真正的代码」上匹配，注释里写 `不要用 window` 不假红。
 *
 * 不追求成为完整 JS 词法器 —— 只保证「不误判」：
 * 认不出的 `@` 等字符原样保留；斜杠用「前一个有效字符」启发式区分除号 / 正则。
 */
export function stripCode(source) {
  const src = String(source ?? '');
  const out = [];
  const n = src.length;
  let i = 0;
  /** 上一个非空白、非注释的有效字符（用于区分 `/` 是正则还是除号）。 */
  let prevSignificant = '';

  const blank = (ch) => (ch === '\n' ? '\n' : ' ');

  const regexCanStart = (prev) => prev === '' || '(,=:[!&|?{};+-*%^~<>'.includes(prev);

  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];

    // 行注释
    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') {
        out.push(' ');
        i += 1;
      }
      continue;
    }
    // 块注释
    if (ch === '/' && next === '*') {
      out.push(' ', ' ');
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        out.push(blank(src[i]));
        i += 1;
      }
      if (i < n) {
        out.push(' ', ' ');
        i += 2;
      }
      continue;
    }
    // 字符串字面量（' " `）
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out.push(' ');
      i += 1;
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < n) {
          out.push(blank(src[i]), blank(src[i + 1]));
          i += 2;
          continue;
        }
        // 模板字面量里的 ${...}：整体按字符串处理（**不**展开表达式 —— 宁可少抓也不假红）
        out.push(blank(src[i]));
        i += 1;
      }
      if (i < n) {
        out.push(' ');
        i += 1;
      }
      prevSignificant = quote;
      continue;
    }
    // 正则字面量（启发式：`/` 出现在「表达式开头」的位置）
    if (ch === '/' && regexCanStart(prevSignificant)) {
      out.push(' ');
      i += 1;
      let inClass = false;
      while (i < n) {
        const c = src[i];
        if (c === '\\' && i + 1 < n) {
          out.push(' ', ' ');
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          out.push(' ');
          i += 1;
          break;
        } else if (c === '\n') {
          // 不是正则（行内没闭合）→ 停止，避免吞掉后面整份文件
          break;
        }
        out.push(' ');
        i += 1;
      }
      prevSignificant = '/';
      continue;
    }

    out.push(ch);
    if (!/\s/.test(ch)) prevSignificant = ch;
    i += 1;
  }
  return out.join('');
}

/* ================= 取 import / require 的模块说明符（用原文） ================= */

/**
 * 扫描模块说明符。返回 `[{ spec, index }]`。
 *
 * ⚠ 为什么不能只在原文上跑正则：**门禁自己的测试 fixture** 里写着 `import fs from 'fs'`
 * 这种字符串 —— 原文正则会把它当真的 import，门禁就把自己的测试打了（自伤）。
 *
 * 做法：**在剥离后的源码上找关键字位置**（字符串/注释已变成空格，所以 fixture 里的
 * `import` 字样不会命中），再**回到原文的同一 offset** 把引号里的说明符读出来。
 * stripCode 保留换行且等长替换 → 两边的 offset 一一对应。
 */
export function scanImportSpecifiers(source) {
  const src = String(source ?? '');
  const code = stripCode(src);
  const found = [];

  // `from 'x'`（import/export ... from）、`import 'x'`、`import('x')`、`require('x')`
  const KEYWORD = /\b(from|import|require)\b/g;
  let m;
  while ((m = KEYWORD.exec(code)) !== null) {
    let i = m.index + m[0].length;
    // 跳过空白与可选的 `(`（import(...) / require(...)）
    while (i < src.length && /[\s(]/.test(src[i])) i += 1;
    const quote = src[i];
    if (quote !== '"' && quote !== "'") continue;
    const end = src.indexOf(quote, i + 1);
    if (end === -1) continue;
    const spec = src.slice(i + 1, end);
    if (!spec || spec.includes('\n')) continue;
    found.push({ spec, index: m.index });
  }

  found.sort((a, b) => a.index - b.index);
  return found;
}

/* ================= 行号/列号 ================= */

function lineOf(source, index) {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

/* ================= 核心：纯函数 check(files, rules) / inspect(files, rules) ================= */

/**
 * 纯函数核心：吃「文件列表（path + text）」与规则集，吐违规清单。
 * 不碰文件系统、不读时钟、不依赖进程状态 —— 所以能用内联 fixture 完整打表。
 *
 * @param {{path: string, text: string}[]} files 相对路径用 `/` 分隔
 * @param {typeof ARCH_RULES} [rules]
 * @returns {Array<{rule:string,pattern:string,file:string,line:number,what:string,hits:string}>}
 */
export function check(files, rules = ARCH_RULES) {
  return inspect(files, rules).violations;
}

/**
 * check 的带统计版本（CLI 打印用）：多给一份「哪些文件被哪条规则管着」。
 * @returns {{violations: Array<{rule:string,pattern:string,file:string,line:number,what:string,hits:string}>,
 *            scanned: Array<{file:string, rules:string[]}>}}
 */
export function inspect(files, rules = ARCH_RULES) {
  const list = Array.isArray(files) ? files : [];
  const violations = [];
  const scanned = [];

  for (const file of list) {
    const p = String(file?.path ?? '').split(sep).join('/');
    const text = String(file?.text ?? '');
    const hitRules = rules.filter((r) => r.roots.some((root) => p === root || p.startsWith(`${root}/`)));
    if (hitRules.length === 0) continue;
    scanned.push({ file: p, rules: hitRules.map((r) => r.id) });

    // E6 裁定 G：.tsx 先等长剥 JSX（标签/文本区），再走已被验证的纯 JS 词法。
    // 说明符扫描也吃预处理后的文本（等长 → 回原文 offset 仍一一对应），import 语句在 JSX 外不受影响。
    const pre = blankJsx(text, p.endsWith('.tsx'));
    const stripped = stripCode(pre);
    const specs = scanImportSpecifiers(pre);

    for (const rule of hitRules) {
      for (const pat of rule.codePatterns) {
        pat.re.lastIndex = 0;
        let m;
        while ((m = pat.re.exec(stripped)) !== null) {
          violations.push({
            rule: rule.id,
            pattern: pat.id,
            file: p,
            line: lineOf(stripped, m.index),
            what: pat.what,
            hits: m[0].trim(),
          });
          if (m[0].length === 0) pat.re.lastIndex += 1; // 死循环保护
        }
      }
      for (const pat of rule.importPatterns) {
        if (pat.except?.includes(p)) continue; // 精确全等豁免（不许 startsWith/正则，防相似路径蹭）
        for (const s of specs) {
          pat.re.lastIndex = 0;
          if (pat.re.test(s.spec)) {
            violations.push({
              rule: rule.id,
              pattern: pat.id,
              file: p,
              line: lineOf(text, s.index),
              what: pat.what,
              hits: `'${s.spec}'`,
            });
          }
        }
      }
    }
  }

  // 目录存在性只用于提示（CLI 里做），纯函数不碰文件系统。
  return { violations, scanned };
}

/* ================= 遍历文件 ================= */

/** 递归收集文件（跳过 SKIP_DIRS、跳过自己）。返回 [{path, text}]，path 相对 root 且用 `/` 分隔。 */
export function collectFiles(root, roots, extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']) {
  const out = [];
  const walk = (absDir) => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = join(absDir, entry.name);
      if (resolve(abs) === SELF) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!extensions.some((ext) => entry.name.endsWith(ext))) continue;
      if (entry.name.endsWith('.d.ts')) continue;
      out.push({ path: relative(root, abs).split(sep).join('/'), text: readFileSync(abs, 'utf8') });
    }
  };
  const missing = [];
  for (const rel of roots) {
    const abs = resolve(root, rel);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      missing.push(rel);
      continue;
    }
    walk(abs);
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files: out, missing };
}

/* ================= 自测（--selftest）：规则必须可证伪 ================= */

export function selftest() {
  const cases = [
    {
      name: '🔴 用例层写 document.title 必须红',
      path: 'packages/usecase/src/evil.ts',
      text: 'export const t = document.title;\n',
      expect: 'violation',
      pattern: 'dom-document',
    },
    {
      name: '🔴 用例层 import fs from "node:fs" 必须红',
      path: 'packages/usecase/src/evil2.ts',
      text: "import fs from 'node:fs';\nexport const r = fs.readFileSync('x');\n",
      expect: 'violation',
      pattern: 'import-fs',
    },
    {
      name: '🟢 用例层 const filePath / paths / processChoice 不许误报',
      path: 'packages/usecase/src/ok.ts',
      text:
        'const filePath = "/a/b";\nconst paths = [filePath];\nfunction processChoice(x: number) { return x; }\nexport const n = paths.length + processChoice(1);\n',
      expect: 'clean',
      pattern: '',
    },
    {
      name: '🟢 用例层注释与字符串里出现 window/fetch 不许误报',
      path: 'packages/usecase/src/ok2.ts',
      text:
        "// 注意：这里不能用 window，也不要 import path\nexport const label = 'window.fetch 不可用';\nexport const tpl = `document.body`;\n",
      expect: 'clean',
      pattern: '',
    },
    {
      name: '🔴 UI 层写 adapter.generate(...) 必须红',
      path: 'apps/dream-shell/src/ui/features/x/view.ts',
      text: 'export async function go(adapter: any) {\n  return adapter.generate({});\n}\n',
      expect: 'violation',
      pattern: 'ui-adapter',
    },
    {
      name: '🟢 UI 层的字符串常量 "fetch failed" 不许误报',
      path: 'apps/dream-shell/src/ui/features/x/view2.ts',
      text: "export const msg = 'fetch failed';\nexport const title = 'invoke';\n",
      expect: 'clean',
      pattern: '',
    },
    // —— E6 裁定 G：JSX 场景（path 必须 .tsx 才走 blankJsx 分支）。
    //    红例全部是「不剥 JSX 时 stripCode 会吞掉真违规 → 假绿」的实测漏检面。 ——
    {
      name: '🔴 tsx 撇号文本后的真 fetch 必须红（不剥 JSX 会被撇号跨行吞到 EOF）',
      path: 'apps/dream-shell/src/ui/features/x/jsx1.tsx',
      text: "export function V(){ return <p>it's fine</p>; }\nexport function bad(){ return fetch('/x'); }\n",
      expect: 'violation',
      pattern: 'ui-fetch',
    },
    {
      name: '🔴 tsx 自闭合 {…}/> 后同行 fetch 必须红（/ 会被误判正则开头）',
      path: 'apps/dream-shell/src/ui/features/x/jsx2.tsx',
      text: "const a = <Foo x={1}/>; fetch('/x');\n",
      expect: 'violation',
      pattern: 'ui-fetch',
    },
    {
      name: '🔴 tsx 闭合标签 </p> 后同行 invoke 必须红',
      path: 'apps/dream-shell/src/ui/features/x/jsx3.tsx',
      text: "const a = <p>hi</p>; invoke('x');\n",
      expect: 'violation',
      pattern: 'ui-invoke',
    },
    {
      name: '🔴 tsx URL 文本后同行 fetch 必须红（// 会被误判行注释）',
      path: 'apps/dream-shell/src/ui/features/x/jsx4.tsx',
      text: "const a = <p>https://x.com</p>; fetch('/y');\n",
      expect: 'violation',
      pattern: 'ui-fetch',
    },
    {
      name: '🔴 tsx 表达式容器内的真 fetch 必须红（容器是 JS，不许放过）',
      path: 'apps/dream-shell/src/ui/features/x/jsx5.tsx',
      text: "export function V(){ return <div>{fetch('/x')}</div>; }\n",
      expect: 'violation',
      pattern: 'ui-fetch',
    },
    {
      name: '🔴 tsx 多行 JSX 后的 generate 必须红',
      path: 'apps/dream-shell/src/ui/features/x/jsx6.tsx',
      text: "export function V(){ return (<div><p>don't</p></div>); }\nexport async function bad(a){ return a.generate({}); }\n",
      expect: 'violation',
      pattern: 'ui-generate',
    },
    {
      name: '🔴 tsx 剥 JSX 后 import 说明符仍保真（node:fs 必须红）',
      path: 'packages/usecase/src/evil3.tsx',
      text: "import fs from 'node:fs';\nexport function V(){ return <p>it's ok</p>; }\nexport const r = fs.readFileSync('x');\n",
      expect: 'violation',
      pattern: 'import-fs',
    },
    {
      name: '🟢 tsx 的 JSX 文本/aria-label/注释里出现四个禁词不许误报',
      path: 'apps/dream-shell/src/ui/features/x/jsxok.tsx',
      text: 'export function V(){ return (<div>\n{/* 这里不要直接 invoke */}\n<p>fetch failed</p>\n<button aria-label="generate draft">go</button>\n</div>); }\n',
      expect: 'clean',
      pattern: '',
    },
    {
      name: '🟢 tsx 泛型箭头 <T,> 不许误报',
      path: 'apps/dream-shell/src/ui/features/x/jsxok2.tsx',
      text: "const get = <T,>(k: string): T | null => null;\nexport const n = get<number>('a');\n",
      expect: 'clean',
      pattern: '',
    },
    {
      name: '🟢 .ts 泛型箭头不许被当 JSX（ScriptKind 必须按扩展名选，persist.ts:82 的坑）',
      path: 'apps/dream-shell/src/ui/services/g.ts',
      text: 'export const read = <T>(key: string): T | null => null;\n',
      expect: 'clean',
      pattern: '',
    },
    // —— G2：开标签不能整段剥 —— 属性值 {} 里是纯 JS，违规最可能就藏在 onClick 回调里。
    //    这 5 条红例在「整段剥开标签/自闭合」的旧版下全部漏检（假绿），实测 hits=0。 ——
    {
      name: '🔴 tsx 自闭合·属性箭头内 fetch 必须红（G2 ①）',
      path: 'apps/dream-shell/src/ui/features/x/jsxattr1.tsx',
      text: "const a = <Foo onClick={() => fetch('/x')} />;\n",
      expect: 'violation',
      pattern: 'ui-fetch',
    },
    {
      name: '🔴 tsx 开标签·属性箭头内 invoke 必须红（G2 ②）',
      path: 'apps/dream-shell/src/ui/features/x/jsxattr2.tsx',
      text: "const a = <Foo onClick={() => invoke('x')}>hi</Foo>;\n",
      expect: 'violation',
      pattern: 'ui-invoke',
    },
    {
      name: '🔴 tsx 属性内多语句 generate 必须红（G2 ③）',
      path: 'apps/dream-shell/src/ui/features/x/jsxattr3.tsx',
      text: 'const a = <Foo onX={async () => { await o.generate({}); }} />;\n',
      expect: 'violation',
      pattern: 'ui-generate',
    },
    {
      name: '🔴 tsx spread 属性内 fetch 必须红（G2 ④）',
      path: 'apps/dream-shell/src/ui/features/x/jsxattr4.tsx',
      text: "const a = <Foo {...{ onClick: () => fetch('/x') }} />;\n",
      expect: 'violation',
      pattern: 'ui-fetch',
    },
    {
      name: '🔴 tsx 属性内动态 import node:fs 必须红（G2 ⑤，importPatterns 在属性内也不许漏）',
      path: 'packages/usecase/src/evil4.tsx',
      text: "const a = <Foo load={() => import('node:fs')} />;\n",
      expect: 'violation',
      pattern: 'import-node-builtin',
    },
    {
      name: '🟢 tsx 属性字符串含四个禁词不许误报（G2）',
      path: 'apps/dream-shell/src/ui/features/x/jsxattro1.tsx',
      text: 'const a = <Foo title="fetch invoke adapter generate" />;\n',
      expect: 'clean',
      pattern: '',
    },
    {
      name: '🟢 tsx 布尔属性不许误报（G2）',
      path: 'apps/dream-shell/src/ui/features/x/jsxattro2.tsx',
      text: 'const a = <Foo disabled />;\nexport const b = 2;\n',
      expect: 'clean',
      pattern: '',
    },
    // —— E6 阶段 1：ui importPatterns 两条（Base UI 唯一入口 primitives.ts；radix/vaul 无豁免）。
    //    except 是精确全等（includes）：相似路径 primitives.tsx 不许蹭。 ——
    {
      name: '🔴 feature 直接 import @base-ui/react 子路径必须红',
      path: 'apps/dream-shell/src/ui/features/x/direct.tsx',
      text: "import { Dialog } from '@base-ui/react/dialog';\nexport const D = Dialog;\n",
      expect: 'violation',
      pattern: 'ui-baseui-direct',
    },
    {
      name: '🟢 kit/react/primitives.ts 引 Base UI 子路径是唯一豁免口',
      path: 'apps/dream-shell/src/ui/kit/react/primitives.ts',
      text: "export { Dialog } from '@base-ui/react/dialog';\n",
      expect: 'clean',
      pattern: '',
    },
    {
      name: '🔴 相似路径 kit/react/primitives.tsx 不许蹭豁免（except 精确全等）',
      path: 'apps/dream-shell/src/ui/kit/react/primitives.tsx',
      text: "import { Menu } from '@base-ui/react/menu';\nexport const M = Menu;\n",
      expect: 'violation',
      pattern: 'ui-baseui-direct',
    },
    {
      name: '🔴 feature import radix-ui / @radix-ui/* 必须红',
      path: 'apps/dream-shell/src/ui/features/x/radix.ts',
      text: "import { x } from 'radix-ui';\nimport { y } from '@radix-ui/react-dialog';\nexport const z = [x, y];\n",
      expect: 'violation',
      pattern: 'ui-other-kit-lib',
    },
    {
      name: '🔴 primitives.ts 引 vaul 也必须红（豁免不外溢到第二条）',
      path: 'apps/dream-shell/src/ui/kit/react/primitives.ts',
      text: "import { Drawer } from 'vaul';\nexport const D = Drawer;\n",
      expect: 'violation',
      pattern: 'ui-other-kit-lib',
    },
    {
      name: '🟢 feature 相对路径引 kit/react barrel 不许误报',
      path: 'apps/dream-shell/src/ui/features/x/okimport.tsx',
      text: "import { Menu } from '../../kit/react';\nexport const M = Menu;\n",
      expect: 'clean',
      pattern: '',
    },
    // —— Phase 1：commands 边界 + 岛边界 ——
    {
      name: '🔴 命令模块 import 兄弟命令模块必须红',
      path: 'apps/dream-shell/src/shell/commands/editor.ts',
      text: "import { createGhostCommands } from './ghost';\nexport const x = createGhostCommands;\n",
      expect: 'violation',
      pattern: 'commands-import-sibling',
    },
    {
      name: '🔴 命令模块 import 其它路径里的 commands/ 也必须红',
      path: 'apps/dream-shell/src/shell/commands/editor.ts',
      text: "import { x } from '../commands/ghost';\nexport const y = x;\n",
      expect: 'violation',
      pattern: 'commands-import-sibling',
    },
    {
      name: '🟢 命令模块 import 纯模块与 ui 服务不许误报',
      path: 'apps/dream-shell/src/shell/commands/editor.ts',
      text: "import { toast } from '../../ui/features/feedback/toast-bridge';\nimport { getFormat } from '../../ui/features/export/export-store';\nexport const z = [toast, getFormat];\n",
      expect: 'clean',
      pattern: '',
    },
    {
      name: '🔴 命令模块顶层 var 必须红（跨命令共享状态的口子）',
      path: 'apps/dream-shell/src/shell/commands/ghost.ts',
      text: `var sharedSel = null;\nexport function createGhostCommands() {\n  var local = 1;\n  return local;\n}\n`,
      expect: 'violation',
      pattern: 'commands-top-level-var',
    },
    {
      name: '🟢 命令工厂体内缩进的 var 不许误报',
      path: 'apps/dream-shell/src/shell/commands/ghost.ts',
      text: `export function createGhostCommands() {\n  var local = 1;\n  return local;\n}\n`,
      expect: 'clean',
      pattern: '',
    },
    {
      name: '🔴 岛 import shell/commands 必须红',
      path: 'apps/dream-shell/src/ui/features/editor/EditorIsland.tsx',
      text: "import { createEditorCommands } from '../../../shell/commands/editor';\nexport const x = createEditorCommands;\n",
      expect: 'violation',
      pattern: 'island-import-commands',
    },
    {
      name: '🔴 岛 import shell/core 必须红',
      path: 'apps/dream-shell/src/ui/features/editor/EditorIsland.tsx',
      text: "import { createDocCore } from '../../../shell/core/doc-core';\nexport const x = createDocCore;\n",
      expect: 'violation',
      pattern: 'island-import-core',
    },
    {
      name: '🟢 岛 import shell/error-log（非 commands/core）不许误报',
      path: 'apps/dream-shell/src/ui/features/settings/model-store.ts',
      text: "import { recordError } from '../../../shell/error-log';\nexport const x = recordError;\n",
      expect: 'clean',
      pattern: '',
    },
  ];

  const failures = [];
  for (const c of cases) {
    const violations = check([{ path: c.path, text: c.text }]);
    if (c.expect === 'clean') {
      if (violations.length > 0) failures.push(`${c.name} —— 期望干净，实际命中 ${JSON.stringify(violations)}`);
    } else {
      const hit = violations.find((v) => v.pattern === c.pattern);
      if (!hit) failures.push(`${c.name} —— 期望命中 ${c.pattern}，实际 ${JSON.stringify(violations)}`);
    }
  }
  return { cases: cases.length, failures };
}

/* ================= CLI（极薄） ================= */

function main(argv) {
  if (argv.includes('--selftest')) {
    const { cases, failures } = selftest();
    if (failures.length > 0) {
      console.error(`check-arch --selftest: ${failures.length}/${cases} 条 fixture 失败`);
      for (const f of failures) console.error(`  ✗ ${f}`);
      return 1;
    }
    console.log(`check-arch --selftest: ${cases}/${cases} 条 fixture 通过（该红的红、该绿的绿）`);
    return 0;
  }

  const rootIdx = argv.indexOf('--root');
  const root = rootIdx !== -1 && argv[rootIdx + 1] ? resolve(argv[rootIdx + 1]) : REPO_ROOT;

  const allRoots = [...new Set(ARCH_RULES.flatMap((r) => r.roots))];
  const { files, missing } = collectFiles(root, allRoots);

  if (files.length === 0) {
    console.error('check-arch: 一个文件都没扫到 —— 路径写错了？(roots: ' + allRoots.join(', ') + ')');
    return 1;
  }

  const { violations, scanned } = inspect(files);

  if (violations.length > 0) {
    console.error(`check-arch: 发现 ${violations.length} 处架构边界违规`);
    for (const v of violations) {
      console.error(`  ✗ ${v.file}:${v.line}  命中「${v.hits}」 —— ${v.what}〔规则 ${v.rule}/${v.pattern}〕`);
    }
    return 1;
  }

  console.log(
    `check-arch: ✓ ${files.length} 个文件 / ${scanned.length} 个受检文件通过（${ARCH_RULES.length} 条红线）`,
  );
  for (const rule of ARCH_RULES) {
    const n = scanned.filter((s) => s.rules.includes(rule.id)).length;
    const skipped = missing.includes(rule.roots[0]) ? '（目录不存在，跳过）' : '';
    console.log(`  - ${rule.id}: ${n} 文件${skipped} — ${rule.desc}`);
  }
  return 0;
}

// 仅当直接执行本文件时跑 CLI（被 import 时不执行 —— 单测直接 import 纯函数）
const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === SELF;
if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}