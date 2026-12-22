/**
 * `scripts/check-test-baseline.mjs` 的类型声明（供 vitest 自测 import 纯函数）。
 * 与 `check-arch.d.mts` 同理由：门禁脚本零依赖纯 Node，但要被类型安全地打表。
 */

/** 仓库根（脚本位于 `<root>/scripts/`）。 */
export declare const REPO_ROOT: string;

/** vitest JSON reporter 的一条断言结果（只声明用到的字段）。 */
export interface VitestAssertion {
  fullName: string;
  status: string;
}

export interface VitestFileResult {
  assertionResults?: VitestAssertion[];
}

export interface VitestReport {
  success?: boolean;
  numTotalTests?: number;
  numFailedTests?: number;
  numPendingTests?: number;
  numTodoTests?: number;
  testResults?: VitestFileResult[];
}

export interface BaselineEntry {
  file: string;
  fullName: string;
  status: 'live' | 'frozen' | 'mixed';
}

export interface TestBaseline {
  total: number;
  files: number;
  frozenLegacy: number;
  mixed: number;
  protectedFloor: number;
  frozenFiles: string[];
  entries: BaselineEntry[];
  rustMapping: { rustId: string; vitestId: string; state: 'mapped' | 'merged' | 'dropped'; reason: string }[];
}

/** 独立 oracle：磁盘上 `*.test.ts` 的**宽 glob** 计数（排除 node_modules/dist/target/coverage）。 */
export declare function countTestFilesOnDisk(root: string): string[];

/** 核心纯函数：吃报告 + 基线 + 磁盘文件数，吐不满足的断言清单（空数组 = 全过）。 */
export declare function evaluate(
  report: VitestReport,
  baseline: Partial<Omit<TestBaseline, 'entries'>> & { entries?: readonly BaselineEntry[] },
  onDiskTestFileCount: number,
): string[];

/** 读基线 JSON（解析失败时抛人话错误）。 */
export declare function loadBaseline(root?: string, baselineRel?: string): TestBaseline;