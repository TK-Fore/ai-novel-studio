/**
 * `scripts/check-arch.mjs` 的类型声明（供 vitest 自测以 `import` 方式引用纯函数）。
 *
 * 为什么单独一个 `.d.mts`：门禁脚本是**纯 Node 直跑的 .mjs**（不经 ts 编译链；E6 起唯一
 * 运行时依赖是仓内 typescript，仅供 blankJsx 用官方 parser 定 JSX 边界），
 * 但它的纯函数又需要被单测以类型安全的方式打表。`.d.mts` 与 `.mjs` 同目录同名，
 * TS 的 Bundler 解析会直接命中，两边都不用改。
 */

/** 一条被检文件：相对路径（`/` 分隔）+ 源码文本。 */
export interface ArchFile {
  path: string;
  text: string;
}

/** 一条命中的违规。 */
export interface ArchViolation {
  /** 规则 id（`usecase-boundary` / `ui-boundary`）。 */
  rule: string;
  /** 模式 id（`dom-document` / `import-fs` / `ui-adapter` …）。 */
  pattern: string;
  file: string;
  /** 1 起的行号。 */
  line: number;
  /** 人话说明。 */
  what: string;
  /** 实际命中的片段（已 trim）。 */
  hits: string;
}

export interface ArchRule {
  id: string;
  desc: string;
  roots: string[];
  codePatterns: { id: string; re: RegExp; what: string }[];
  /** except：精确全等路径豁免（includes，不许前缀/正则匹配），只作用于本条 pattern。 */
  importPatterns: { id: string; re: RegExp; what: string; except?: string[] }[];
}

export interface ArchInspectResult {
  violations: ArchViolation[];
  scanned: { file: string; rules: string[] }[];
}

export declare const ARCH_RULES: ArchRule[];

/** 仓库根（脚本位于 `<root>/scripts/`）。导出给自测用，免得测试文件 import node:path。 */
export declare const REPO_ROOT: string;

/** 纯函数核心：吃文件列表 + 规则集，吐违规清单（不碰文件系统）。 */
export declare function check(files: readonly ArchFile[], rules?: readonly ArchRule[]): ArchViolation[];

/** `check` 的带统计版本（CLI 用）。 */
export declare function inspect(files: readonly ArchFile[], rules?: readonly ArchRule[]): ArchInspectResult;

/**
 * JSX 预处理（E6 裁定 G）：.tsx 先按 TS AST 把 JSX 标签/文本区等长替空格（保留换行），
 * `{}` 表达式容器内的代码保留并递归；isTsx=false 恒等返回。
 * ⚠ isTsx 必须按扩展名判 —— 对 .ts 用 TSX 会把泛型箭头当 JSX。
 */
export declare function blankJsx(source: string, isTsx: boolean): string;

/** 剥注释 + 剥字符串字面量（保留换行 → 行号不变）。只对纯 JS 输入域成立；.tsx 先过 blankJsx。 */
export declare function stripCode(source: string): string;

/** 取 import / export from / require / 动态 import 的模块说明符（原文取，不剥字符串）。 */
export declare function scanImportSpecifiers(source: string): { spec: string; index: number }[];

/** 递归收集文件（跳过 node_modules/dist/target/... 与脚本自身）。 */
export declare function collectFiles(
  root: string,
  roots: readonly string[],
  extensions?: readonly string[],
): { files: ArchFile[]; missing: string[] };

/** 内联 fixture 自测（该红的红、该绿的绿）。 */
export declare function selftest(): { cases: number; failures: string[] };
