#!/usr/bin/env node
/**
 * check-test-baseline.mjs — 测试用例基线门禁（纯 Node、零依赖）
 *
 * 为什么要有它：「497 用例零删除」如果只靠人眼看 vitest 输出，三种回归都能溜过去：
 *   1) 删 10 条、加 11 条 → 总数还涨了（只看总数看不出来）；
 *   2) 加了测试文件但 `vitest.config.ts` 的 include 没跟上 → 新测试一条没跑，数字仍是 497；
 *   3) `it.skip` / `it.todo` 凑数 → 看起来仍是 497。
 *
 * 所以断言是 7 条（定版，别再改）：
 *   success === true
 *   numTotalTests >= 497
 *   numFailedTests === 0
 *   numPendingTests === 0
 *   numTodoTests === 0
 *   testResults.length === onDiskTestFileCount
 *   baseline.entries(status = live | mixed) 每一条都 passed
 *
 * `onDiskTestFileCount` 用**独立**的宽 glob（`**\/*.test.ts(x)`，排除 node_modules/dist/target/coverage）
 * 现数 —— 绝不复用 `vitest.config.ts` 的 include 数组：共用就变成「自己数自己」，
 * include 漏配时两边一起漏，门禁永远绿。
 *
 * 用法：
 *   node scripts/check-test-baseline.mjs [--report coverage/vitest-report.json]
 *                                       [--baseline scripts/test-baseline.json] [--root .]
 * 生产报告文件：
 *   npx vitest run --reporter=default --reporter=json --outputFile coverage/vitest-report.json
 * 退出码：任一条断言失败 → 1；全过 → 0。
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = resolve(fileURLToPath(import.meta.url));
/** 仓库根（脚本在 `<root>/scripts/` 下）。导出给自测用（测试文件本身受 check-arch 约束，不宜 import node:fs）。 */
export const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** 读基线 JSON（解析失败时说人话）。 */
export function loadBaseline(root = REPO_ROOT, baselineRel = 'scripts/test-baseline.json') {
  const p = resolve(root, baselineRel);
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch (err) {
    throw new Error(`基线文件读不了（${baselineRel}）—— ${err?.message ?? err}`);
  }
}

/** 遍历时跳过的目录（与 .gitignore 一致；与 vitest include 无关 —— 这是独立 oracle）。 */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'target', '.git', 'coverage', '.vite', 'playwright-report', 'test-results']);

/** 磁盘侧口径：**宽** glob —— 任何 `*.test.ts(x)` 都算，不看它在哪个目录。与 vitest include 的 `.test.{ts,tsx}` 同步扩口径（E6）。 */
const ON_DISK_TEST_GLOB = /\.test\.tsx?$/;

/* ================= 独立 oracle：磁盘上的测试文件数 ================= */

export function countTestFilesOnDisk(root) {
  const found = [];
  const walk = (absDir) => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      if (ON_DISK_TEST_GLOB.test(entry.name)) {
        found.push(relative(root, abs).split(sep).join('/'));
      }
    }
  };
  walk(root);
  return found.sort();
}

/* ================= 核心：纯函数 evaluate（可单测） ================= */

/**
 * 吃「vitest JSON 报告 + 基线 + 磁盘测试文件数」，吐不满足的断言清单（空数组 = 全过）。
 * 纯函数：不读文件、不碰时钟。
 *
 * @param {{numTotalTests:number,numFailedTests:number,numPendingTests:number,numTodoTests:number,success:boolean,testResults:Array<any>}} report
 * @param {{entries?: Array<{file:string,fullName:string,status:string}>}} baseline
 * @param {number} onDiskTestFileCount
 * @returns {string[]} 失败原因（人话）
 */
export function evaluate(report, baseline, onDiskTestFileCount) {
  const failures = [];
  const r = report ?? {};

  if (r.success !== true) failures.push(`success !== true（实际 ${String(r.success)}）—— 有测试文件加载/编译失败`);
  if (!(typeof r.numTotalTests === 'number' && r.numTotalTests >= 497)) {
    failures.push(`numTotalTests = ${String(r.numTotalTests)} < 497（用例总数只增不减）`);
  }
  if (r.numFailedTests !== 0) failures.push(`numFailedTests = ${String(r.numFailedTests)} ≠ 0`);
  if (r.numPendingTests !== 0) failures.push(`numPendingTests = ${String(r.numPendingTests)} ≠ 0（不许 skip 凑数）`);
  if (r.numTodoTests !== 0) failures.push(`numTodoTests = ${String(r.numTodoTests)} ≠ 0（不许 todo 凑数）`);

  const collected = Array.isArray(r.testResults) ? r.testResults.length : -1;
  if (collected !== onDiskTestFileCount) {
    failures.push(
      `testResults.length = ${collected} ≠ 磁盘上的测试文件数 ${onDiskTestFileCount} —— ` +
        '多半是 vitest.config.ts 的 include 漏了某个目录（磁盘与收集必须对等）',
    );
  }

  // 名单门禁：baseline 里 live|mixed 的每一条都必须真的跑过且 passed。
  const entries = Array.isArray(baseline?.entries) ? baseline.entries : [];
  if (entries.length === 0) failures.push('baseline.entries 为空 —— 基线文件坏了或被清空');
  const passed = new Set();
  for (const fileResult of r.testResults ?? []) {
    for (const a of fileResult?.assertionResults ?? []) {
      if (a?.status === 'passed') passed.add(`${a.fullName}`);
    }
  }
  const missing = [];
  for (const e of entries) {
    if (e.status !== 'live' && e.status !== 'mixed') continue;
    if (!passed.has(e.fullName)) missing.push(`${e.file} :: ${e.fullName}`);
  }
  if (missing.length > 0) {
    failures.push(
      `baseline 中 ${missing.length} 条 live/mixed 用例未通过或已被删除：\n      - ` + missing.slice(0, 20).join('\n      - ') +
        (missing.length > 20 ? `\n      … 另有 ${missing.length - 20} 条` : ''),
    );
  }
  return failures;
}

/* ================= CLI ================= */

function argOf(argv, flag, dflt) {
  const i = argv.indexOf(flag);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : dflt;
}

function main(argv) {
  const root = resolve(argOf(argv, '--root', REPO_ROOT));
  const reportPath = resolve(root, argOf(argv, '--report', 'coverage/vitest-report.json'));
  const baselinePath = resolve(root, argOf(argv, '--baseline', 'scripts/test-baseline.json'));

  if (!existsSync(reportPath)) {
    console.error(
      `check-test-baseline: 找不到 vitest 报告 ${relative(root, reportPath)}\n` +
        '  先跑：npx vitest run --reporter=default --reporter=json --outputFile coverage/vitest-report.json',
    );
    return 1;
  }
  if (!existsSync(baselinePath)) {
    console.error(`check-test-baseline: 找不到基线文件 ${relative(root, baselinePath)}`);
    return 1;
  }

  let report;
  let baseline;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (err) {
    console.error(`check-test-baseline: 报告 JSON 解析失败 —— ${err?.message ?? err}`);
    return 1;
  }
  try {
    baseline = loadBaseline(root, relative(root, baselinePath));
  } catch (err) {
    console.error(`check-test-baseline: ${err?.message ?? err}`);
    return 1;
  }

  const onDisk = countTestFilesOnDisk(root);
  const failures = evaluate(report, baseline, onDisk.length);

  if (failures.length > 0) {
    console.error(`check-test-baseline: ✗ ${failures.length} 条断言未通过`);
    for (const f of failures) console.error(`  - ${f}`);
    return 1;
  }

  console.log(
    `check-test-baseline: ✓ ${report.numTotalTests} 用例 / ${report.testResults.length} 文件` +
      `（磁盘 ${onDisk.length} 个 *.test.ts(x) 文件，对等）` +
      ` / 失败 0 / skip 0 / todo 0` +
      ` / baseline live+mixed ${baseline.entries.filter((e) => e.status === 'live' || e.status === 'mixed').length} 条全 passed`,
  );
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === SELF;
if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}