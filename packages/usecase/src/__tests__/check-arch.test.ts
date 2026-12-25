/**
 * 架构门禁的自测（门禁自身要可证伪：该红的红、该绿的绿）。
 *
 * 这里直接 import `scripts/check-arch.mjs` 的纯函数 —— 所以测试本身不会碰文件系统，
 * 全是内存 fixture，毫秒级。
 */
import { describe, expect, it } from 'vitest';
import {
  ARCH_RULES,
  REPO_ROOT,
  check,
  collectFiles,
  inspect,
  scanImportSpecifiers,
  selftest,
  stripCode,
  type ArchFile,
} from '../../../../scripts/check-arch.mjs';

/**
 * ⚠ 本文件自己也在 `packages/usecase/src/**` 下 → **会被门禁扫到**（这是设计意图：
 * 门禁对自己也生效）。因此这里有三条自律：
 *   1) 所有「违规样例」都写成**字符串字面量**（剥字符串后变空格 → 不假红）；
 *   2) 不 import 任何 `node:` 内置（`import-node-builtin` 规则会拦）—— 仓库根从
 *      门禁自己的 `REPO_ROOT` 导出拿；
 *   3) 不写裸的 `process.cwd()` 之类（那是 Node 全局，规则会拦）。
 * 这三条由「仓库现状零违规」那条测试守住：破一条就立刻变红。
 */
const UC = 'packages/usecase/src';
const UI = 'apps/dream-shell/src/ui/features/x';

function file(path: string, text: string): ArchFile {
  return { path, text };
}

/** 命中的 pattern id 列表。 */
function patterns(files: ArchFile[]): string[] {
  return check(files).map((v) => v.pattern);
}

describe('check-arch · 用例层红线（正例：必须红）', () => {
  it('document.title → dom-document', () => {
    expect(patterns([file(`${UC}/a.ts`, 'export const t = document.title;')])).toContain('dom-document');
  });

  it('window.addEventListener → dom-window', () => {
    expect(patterns([file(`${UC}/a.ts`, 'window.addEventListener("x", () => {});')])).toContain('dom-window');
  });

  it('typeof window → dom-window', () => {
    expect(patterns([file(`${UC}/a.ts`, 'export const has = typeof window !== "undefined";')])).toContain(
      'dom-window',
    );
  });

  it('process.env.X → node-process', () => {
    expect(patterns([file(`${UC}/a.ts`, 'export const k = process.env.API_KEY;')])).toContain('node-process');
  });

  it("import fs from 'fs' → import-fs", () => {
    expect(patterns([file(`${UC}/a.ts`, "import fs from 'fs';\nexport const x = fs;")])).toContain('import-fs');
  });

  it("import { readFileSync } from 'node:fs' → import-node-builtin", () => {
    expect(patterns([file(`${UC}/a.ts`, "import { readFileSync } from 'node:fs';")])).toContain(
      'import-node-builtin',
    );
  });

  it("import path from 'node:path' → import-path", () => {
    expect(patterns([file(`${UC}/a.ts`, "import path from 'node:path';")])).toContain('import-path');
  });

  it("require('fs') → import-fs", () => {
    expect(patterns([file(`${UC}/a.ts`, "const fs = require('fs');")])).toContain('import-fs');
  });

  it("动态 import('node:path') → 两条都红", () => {
    const hit = patterns([file(`${UC}/a.ts`, "export const p = await import('node:path');")]);
    expect(hit).toContain('import-node-builtin');
    expect(hit).toContain('import-path');
  });

  it('path.join(...) 兜底规则 → node-path-call（就算来源认不出来也抓得到）', () => {
    expect(patterns([file(`${UC}/a.ts`, 'export const p = path.join("a", "b");')])).toContain('node-path-call');
  });

  it('fs.readFileSync(...) 兜底规则 → node-fs-call', () => {
    expect(patterns([file(`${UC}/a.ts`, 'export const s = fs.readFileSync("x");')])).toContain('node-fs-call');
  });

  it('违规带上正确的行号', () => {
    const v = check([file(`${UC}/a.ts`, 'const a = 1;\nconst b = 2;\nexport const t = document.title;\n')]);
    expect(v.length).toBeGreaterThan(0);
    expect(v[0]!.line).toBe(3);
    expect(v[0]!.file).toBe(`${UC}/a.ts`);
  });
});

describe('check-arch · 用例层红线（负例：不许误报）', () => {
  it('文件名/标识符里含 path、fs、process 的正常代码不报', () => {
    const text = [
      'const filePath = "/a/b";',
      'const paths = [filePath];',
      'const profile = { pathways: 1 };',
      'function processChoice(x: number) { return x; }',
      'const fsharp = "F#";',
      'export const n = paths.length + profile.pathways + processChoice(1) + fsharp.length;',
    ].join('\n');
    expect(check([file(`${UC}/ok.ts`, text)])).toEqual([]);
  });

  it('注释里写 window / document / import fs 不报（先剥注释）', () => {
    const text = [
      '// 注意：用例层不能用 window，也不要 import fs or path',
      '/* document.title = "x";  window.fetch(); */',
      'export const ok = 1;',
    ].join('\n');
    expect(check([file(`${UC}/ok.ts`, text)])).toEqual([]);
  });

  it('字符串字面量里出现 window / document / fetch 不报（先剥字符串）', () => {
    const text = [
      'export const a = "window.document";',
      "export const b = 'use fetch instead of invoke';",
      'export const c = `document.title`;',
    ].join('\n');
    expect(check([file(`${UC}/ok.ts`, text)])).toEqual([]);
  });

  it('obj.window / obj.document 这类成员访问不报（前一位不是标识符边界）', () => {
    const text = 'const obj = { window: 1, document: 2 };\nexport const v = obj.window + obj.document;';
    expect(check([file(`${UC}/ok.ts`, text)])).toEqual([]);
  });

  it('从别的包 import 正常模块不报', () => {
    const text = "import type { ModelAdapter } from '@novel/dream-core';\nexport type X = ModelAdapter;";
    expect(check([file(`${UC}/ok.ts`, text)])).toEqual([]);
  });
});

describe('check-arch · UI 层红线', () => {
  it('adapter.generate(...) → ui-adapter + ui-generate 都要红', () => {
    const hit = patterns([file(`${UI}/view.ts`, 'export const r = adapter.generate({});')]);
    expect(hit).toContain('ui-adapter');
    expect(hit).toContain('ui-generate');
  });

  it('fetch(...) → ui-fetch', () => {
    expect(patterns([file(`${UI}/view.ts`, 'export const r = fetch("/api/x");')])).toContain('ui-fetch');
  });

  it('invoke("cmd") → ui-invoke', () => {
    expect(patterns([file(`${UI}/view.ts`, 'export const r = invoke("workspace_load");')])).toContain('ui-invoke');
  });

  it('字符串常量 "fetch failed" / comments 不报（否则 app.js 的 33 处合法写法会全红）', () => {
    const text = [
      '// 这里不直调 fetch，也不 invoke',
      'export const msg = "fetch failed";',
      "export const t = 'invoke';",
    ].join('\n');
    expect(check([file(`${UI}/view.ts`, text)])).toEqual([]);
  });

  it('用例层文件不受 UI 规则约束，UI 文件不受用例规则约束', () => {
    // usecase 里写 fetch（走端口/adjacent）不算 UI 违规
    const ucHit = patterns([file(`${UC}/a.ts`, 'export const r = fetch("/x");')]);
    expect(ucHit).not.toContain('ui-fetch');
    // ui 里写 document 不算 usecase 违规
    const uiHit = patterns([file(`${UI}/view.ts`, 'export const t = document.title;')]);
    expect(uiHit).not.toContain('dom-document');
  });
});

describe('check-arch · inspect / scanImportSpecifiers / stripCode', () => {
  it('inspect 给出「受检文件 + 各自命中哪条规则」，未受检文件不在 scanned 里', () => {
    const { scanned } = inspect([
      file(`${UC}/a.ts`, 'export const x = 1;'),
      file(`${UI}/view.ts`, 'export const y = 2;'),
      file('apps/dream-shell/src/shell/app.js', 'export const z = 3;'),
    ]);
    expect(scanned.map((s) => s.file)).toEqual([`${UC}/a.ts`, `${UI}/view.ts`]);
    expect(scanned[0]!.rules).toEqual(['usecase-boundary']);
    expect(scanned[1]!.rules).toEqual(['ui-boundary', 'island-boundary']);
  });

  it('scanImportSpecifiers 取说明符原文（不剥字符串）', () => {
    const specs = scanImportSpecifiers(
      [
        "import a from 'node:fs';",
        'import { b } from "./b.js";',
        "export * from './c.js';",
        "const d = require('path');",
        "const e = import('node:path');",
        'import "./side-effect.css";',
      ].join('\n'),
    ).map((s) => s.spec);
    expect(specs).toContain('node:fs');
    expect(specs).toContain('./b.js');
    expect(specs).toContain('./c.js');
    expect(specs).toContain('path');
    expect(specs).toContain('node:path');
    expect(specs).toContain('./side-effect.css');
  });

  it('stripCode 保留换行（行号不能被打乱）', () => {
    const src = 'const a = 1;\n// comment\nconst b = "str";\nconst c = 3;\n';
    const out = stripCode(src);
    expect(out.split('\n').length).toBe(src.split('\n').length);
    expect(out).not.toContain('comment');
    expect(out).not.toContain('str');
    // 非字面量部分保留
    expect(out).toContain('const a = 1;');
    expect(out).toContain('const c = 3;');
  });

  it('stripCode 不吞掉注释后面的代码（含转义引号的字符串）', () => {
    const src = 'const s = "he said \\"hi\\"";\nexport const t = document.title;\n';
    expect(stripCode(src)).toContain('document.title');
  });
});

describe('check-arch · selftest 与现状', () => {
  it('内联 selftest 的 6 条 fixture 全过（门禁自身可证伪）', () => {
    const { cases, failures } = selftest();
    expect(cases).toBeGreaterThanOrEqual(4);
    expect(failures).toEqual([]);
  });

  it('规则集是 5 条红线（Phase 0 加 core-boundary、Phase 1 加 commands-boundary / island-boundary），且不允许把裸词 path/process 写进规则', () => {
    expect(ARCH_RULES.map((r) => r.id)).toEqual(['usecase-boundary', 'core-boundary', 'commands-boundary', 'ui-boundary', 'island-boundary']);
    const uc = ARCH_RULES[0]!;
    for (const p of uc.codePatterns) {
      // 规则文本里不该出现「裸词匹配」的形态（要有前后断言或成员访问限定）
      expect(p.re.source).not.toBe('\\bpath\\b');
      expect(p.re.source).not.toBe('\\bprocess\\b');
    }
  });

  it('仓库现状：受检文件数 > 0 且零违规', () => {
    const roots = [...new Set(ARCH_RULES.flatMap((r) => r.roots))];
    const { files } = collectFiles(REPO_ROOT, roots);
    expect(files.length).toBeGreaterThan(0); // 扫到 0 个文件必须失败（防路径写错）
    expect(check(files)).toEqual([]);
  });

  it('目录不存在（ui/ 还没建）时 collectFiles 不抛，只报 missing', () => {
    const { files, missing } = collectFiles(REPO_ROOT, ['apps/dream-shell/src/ui']);
    expect(Array.isArray(files)).toBe(true);
    expect(missing.includes('apps/dream-shell/src/ui') || files.length > 0).toBe(true);
  });
});