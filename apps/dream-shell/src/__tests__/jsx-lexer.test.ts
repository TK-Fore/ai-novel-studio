/**
 * E6 词法边界 characterization：blankComments / stripCode 对 JSX 的适用性**实测现状**固化。
 *
 * 结论（12 fixture 探针，7 个不成立）：两个词法器都是 JS 启发式，对「JSX 标签/文本区」不成立；
 * 「表达式容器内部」本来就是 JS，基本可靠。三个结构性根因：
 *   R1 `/` 误判正则开头：regexCanStart 集合含 `<` 与 `}` → 闭合标签 `</p>`、自闭合 `}/>` 必中招，
 *      吞到同行下一个 `/` 或行尾（stripCode 假绿）。
 *   R2 JSX 文本引号：文本区的 `'`/`"` 不是字符串定界符。不成对撇号（it's）→ 吞到下一个同类引号
 *      或 EOF（跨行）；成对引号只是侥幸不炸。
 *   R3 JSX 文本 `//`：行注释分支没有 prev 守卫 → URL/斜杠文本直接触发，两个词法器都 blank 到行尾。
 *
 * 裁定落地（本文件是活文档，别按「期望行为」改这些断言）：
 *   - **check-arch 侧已由 blankJsx 解决**（scripts/check-arch.mjs，TS AST 等长剥 JSX 后再 stripCode，
 *     selftest 有对应红绿 fixture）——门禁不再漏，见下方最后一个 describe 的对照实证。
 *   - **剩下不成立的是 blankComments 对 .tsx**：按裁定 A，静态接线断言只落非 JSX 文件
 *     （app.js 引导、services、registry 等命令式岛），.tsx 组件断言一律走 jsdom 行为断言。
 *     blankComments 本体不加 JSX 支持，一字不动。
 */
import { describe, expect, it } from 'vitest';
import { blankComments } from './e2-source.js';
import { blankJsx, stripCode } from '../../../../scripts/check-arch.mjs';

describe('词法边界 · JSX 注释与容器（成立区：本来就是 JS）', () => {
  it('F1 {/* JSX 注释 */} 两个词法器都正确 blank（注释内标识符不残留）', () => {
    const src = 'const A = () => (<div>{/* invoke() fetch() */}<span>ok</span></div>);';
    expect(blankComments(src)).not.toContain('invoke');
    expect(stripCode(src)).not.toContain('invoke');
  });

  it('F8 容器内正则混排（含引号的正则）不跑偏，后续代码保留', () => {
    const src = `const a = <div>{/ab'"/.test(s) && <b>x</b>}</div>; invoke();`;
    const sc = stripCode(src);
    expect(sc).toContain('invoke');
    expect(sc).toContain('.test(s)');
    expect(sc).not.toContain('ab');
  });

  it('F9 blankComments 对 JSX 注释：注释里的 invoke 灭、真代码 invoke 留（恰好 1 处）', () => {
    const src = 'const A = () => (<div>{/* invoke() */}</div>);\ninvoke();';
    expect(blankComments(src).match(/invoke/g)).toHaveLength(1);
  });

  it('F11 容器内行注释 {// …} 两个词法器都 blank', () => {
    const src = 'const A = () => (<div>{\n// invoke()\nx\n}</div>);';
    expect(blankComments(src)).not.toContain('invoke');
    expect(stripCode(src)).not.toContain('invoke');
  });
});

describe('词法边界 · JSX 标签/文本区（不成立区：按实测现状固化，勿改成期望行为）', () => {
  it('F2 现状：{…}/> 的 / 被当正则开头，stripCode 吞掉同行后续代码（R1，假绿方向）', () => {
    const src = 'const a = <input />; invoke();\nconst b = <Foo x={1}/>; fetch();';
    const sc = stripCode(src);
    // <input /> 的 / 前是标识符字符 → 不触发正则误判，invoke 幸存
    expect(sc).toContain('invoke');
    // {1}/> 的 / 前是 }（在 regexCanStart 集合里）→ fetch 被吞。期望行为本应保留！
    expect(sc).not.toContain('fetch');
  });

  it('F3 现状：属性字符串里的 > 本身无害，但同行闭合标签 </div> 吞掉后续代码（R1）', () => {
    const src = 'const a = <div title="a > b">ok</div>; invoke();';
    expect(stripCode(src)).not.toContain('invoke');
  });

  it('F4 现状：JSX 文本撇号 it\'s 被当字符串开头，stripCode 跨行吞到 EOF（R2，灾难级）', () => {
    const src = "const a = <p>it's here</p>;\ninvoke();";
    const sc = stripCode(src);
    expect(sc).not.toContain('invoke');
    // blankComments 的字符串分支原样保留 → 文本不丢（但词法态已被带偏，见 F12）
    expect(blankComments(src)).toContain('invoke');
  });

  it('F5 现状：JSX 文本 URL 的 // 被当行注释，两个词法器都 blank 到行尾（R3）', () => {
    const src = 'const a = <p>see https://x.com</p>; invoke();';
    expect(blankComments(src)).not.toContain('invoke');
    expect(stripCode(src)).not.toContain('invoke');
  });

  it('F6 现状：闭合标签 </p> 的 / 被当正则开头，stripCode 吞掉同行后续代码（R1）', () => {
    const src = 'const a = <p>x</p>; invoke();';
    expect(stripCode(src)).not.toContain('invoke');
  });

  it('F7 现状：属性模板串本身处理正确，但随后 }/> 触发 R1 吞掉同行代码', () => {
    const src = 'const a = <div title={`t${x}c`} />; invoke();';
    expect(stripCode(src)).not.toContain('invoke');
    expect(blankComments(src)).toContain('invoke');
  });

  it('F10 现状：JSX 文本成对双引号侥幸不炸（引号恰好在代码前闭合）——不是可靠保证', () => {
    const src = 'const a = <p>say "hi" now</p>;\ninvoke();';
    expect(stripCode(src)).toContain('invoke');
  });

  it('F12 现状：blankComments 被 JSX 撇号带偏进字符串态，同行真注释没 blank（假匹配方向）', () => {
    const src = "const a = <p>it's here</p>; // invoke()\nfetch();";
    const bc = blankComments(src);
    // 期望行为本应 blank 掉注释里的 invoke！现状是残留 → 静态断言会假匹配注释内容。
    expect(bc).toContain('invoke');
    expect(bc).toContain('fetch');
  });
});

describe('词法边界 · check-arch 侧已由 blankJsx 修复（对照实证）', () => {
  it('blankJsx 等长保行号：输出与输入逐字符等长、换行原位保留', () => {
    const src = "const a = <p>it's here</p>;\ninvoke();\n";
    const pre = blankJsx(src, true);
    expect(pre.length).toBe(src.length);
    expect(pre.split('\n').length).toBe(src.split('\n').length);
  });

  it('F2/F4/F5/F6 的假绿场景经 blankJsx 预处理后，stripCode 全部保留真代码', () => {
    const srcs = [
      'const a = <input />; invoke();\nconst b = <Foo x={1}/>; fetch();',
      "const a = <p>it's here</p>;\ninvoke();",
      'const a = <p>see https://x.com</p>; invoke();',
      'const a = <p>x</p>; invoke();',
    ];
    for (const src of srcs) {
      const sc = stripCode(blankJsx(src, true));
      expect(sc).toContain('invoke');
    }
    expect(stripCode(blankJsx(srcs[0]!, true))).toContain('fetch');
  });

  it('非 .tsx 恒等返回：.ts 泛型箭头不被当 JSX（ScriptKind 按扩展名选的回归防线）', () => {
    const src = 'export const read = <T>(key: string): T | null => null;\n';
    expect(blankJsx(src, false)).toBe(src);
    expect(stripCode(blankJsx(src, false))).toContain('=> null');
  });

  it('G2 可证伪对照：属性箭头里的 fetch，剥前 hits=0（漏）、剥后 hits=1（抓）', () => {
    // 开标签不能整段剥：属性值 {} 里是纯 JS，UI 层违规最可能就藏在 onClick 回调里。
    const src = "const a = <Foo onClick={() => fetch('/x')} />;\n";
    const hits = (t: string) => t.match(/(?<![\w$])fetch\b/g)?.length ?? 0;
    // 旧版 blankJsx 对自闭合元素是 br(start, end) 整段剥 —— 这里按同口径把整个标签打空格复现：
    // 属性回调体一起被剥 → stripCode 后 fetch 消失 → 假绿（G commit 版的真实漏检面）。
    const oldWholeTagBlanked = src.replace(/<Foo[\s\S]*?\/>/, (m) => ' '.repeat(m.length));
    expect(hits(stripCode(oldWholeTagBlanked))).toBe(0);
    // blankJsx（G2 属性逐个处理版）只剥皮 → 回调体保留 → 必抓
    expect(hits(stripCode(blankJsx(src, true)))).toBe(1);
  });
});
