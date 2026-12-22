/**
 * 用例基线门禁的自测：验证 7 条断言真的会红（不然「497 零删除」只是句口号）。
 * 纯函数 evaluate 打表，不读文件、不跑 vitest。
 */
import { describe, expect, it } from 'vitest';
import {
  REPO_ROOT,
  countTestFilesOnDisk,
  evaluate,
  loadBaseline,
} from '../../../../scripts/check-test-baseline.mjs';

const BASE_ENTRIES = [
  { file: 'a.test.ts', fullName: 'A 通过的一条', status: 'live' },
  { file: 'a.test.ts', fullName: 'A 冻结的一条', status: 'frozen' },
  { file: 'a.test.ts', fullName: 'A 混血的一条', status: 'mixed' },
] as const satisfies readonly import('../../../../scripts/check-test-baseline.mjs').BaselineEntry[];

function report(over: Record<string, unknown> = {}) {
  return {
    success: true,
    numTotalTests: 497,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: [
      {
        assertionResults: [
          { fullName: 'A 通过的一条', status: 'passed' },
          { fullName: 'A 冻结的一条', status: 'passed' },
          { fullName: 'A 混血的一条', status: 'passed' },
        ],
      },
    ],
    ...over,
  };
}

describe('check-test-baseline · 基线通过时的形态', () => {
  it('七条断言全过 → 零失败', () => {
    expect(evaluate(report(), { entries: BASE_ENTRIES }, 1)).toEqual([]);
  });
});

describe('check-test-baseline · 每条断言都能红', () => {
  it('① success !== true（有测试文件编译/加载失败）', () => {
    const f = evaluate(report({ success: false }), { entries: BASE_ENTRIES }, 1);
    expect(f.some((s) => s.includes('success'))).toBe(true);
  });

  it('② numTotalTests < 497（总数掉了）', () => {
    const f = evaluate(report({ numTotalTests: 496 }), { entries: BASE_ENTRIES }, 1);
    expect(f.some((s) => s.includes('numTotalTests'))).toBe(true);
  });

  it('③ numFailedTests !== 0', () => {
    const f = evaluate(report({ numFailedTests: 1 }), { entries: BASE_ENTRIES }, 1);
    expect(f.some((s) => s.includes('numFailedTests'))).toBe(true);
  });

  it('④ numPendingTests !== 0（it.skip 凑数）', () => {
    const f = evaluate(report({ numPendingTests: 2 }), { entries: BASE_ENTRIES }, 1);
    expect(f.some((s) => s.includes('numPendingTests'))).toBe(true);
  });

  it('⑤ numTodoTests !== 0（it.todo 凑数）', () => {
    const f = evaluate(report({ numTodoTests: 1 }), { entries: BASE_ENTRIES }, 1);
    expect(f.some((s) => s.includes('numTodoTests'))).toBe(true);
  });

  it('⑥ 磁盘文件数 ≠ 收集文件数（include 漏配）', () => {
    const f = evaluate(report(), { entries: BASE_ENTRIES }, 2);
    expect(f.some((s) => s.includes('include'))).toBe(true);
  });

  it('⑦ baseline 的 live/mixed 条目被删或未通过（「删 10 加 11」也拦得住）', () => {
    const r = report({
      testResults: [
        {
          assertionResults: [
            { fullName: 'A 通过的一条', status: 'passed' },
            // 「A 混血的一条」被删掉了
            { fullName: 'A 冻结的一条', status: 'passed' },
          ],
        },
      ],
    });
    const f = evaluate(r, { entries: BASE_ENTRIES }, 1);
    expect(f.some((s) => s.includes('A 混血的一条'))).toBe(true);
    // frozen 条目不在名单门禁里（清理提交时它们会被一并删掉）
    expect(f.some((s) => s.includes('A 冻结的一条'))).toBe(false);
  });

  it('baseline.entries 为空 → 直接报错（防基线被清空后门禁形同虚设）', () => {
    const f = evaluate(report(), { entries: [] }, 1);
    expect(f.some((s) => s.includes('entries'))).toBe(true);
  });
});

describe('check-test-baseline · 磁盘侧独立 oracle', () => {
  it('宽 glob 数到的测试文件数与 vitest 收集到的对等（含新增的 usecase 测试）', () => {
    const onDisk = countTestFilesOnDisk(REPO_ROOT);
    // 至少包含 31 个原有测试文件 + 本包新增的测试文件
    expect(onDisk.length).toBeGreaterThan(31);
    expect(onDisk.some((p) => p.startsWith('packages/usecase/src/__tests__/'))).toBe(true);
    // 排除了 node_modules / dist / target
    expect(onDisk.every((p) => !p.includes('node_modules/'))).toBe(true);
    expect(onDisk.every((p) => !p.includes('/dist/'))).toBe(true);
  });

  it('基线文件本身可解析，且 frozenLegacy/mixed/protectedFloor 三个数自洽', () => {
    const baseline = loadBaseline(REPO_ROOT) as {
      total: number;
      files: number;
      frozenLegacy: number;
      mixed: number;
      protectedFloor: number;
      entries: { status: string }[];
      frozenFiles: string[];
      rustMapping: { state: string }[];
    };
    expect(baseline.total).toBeGreaterThanOrEqual(497);
    expect(baseline.entries.length).toBe(baseline.total);
    expect(baseline.frozenLegacy).toBe(64);
    expect(baseline.mixed).toBe(11);
    expect(baseline.protectedFloor).toBe(baseline.total - baseline.frozenLegacy - baseline.mixed);
    expect(baseline.protectedFloor).toBeGreaterThanOrEqual(422);
    expect(baseline.frozenFiles.length).toBe(3);
    // Rust 28 条：每一条都要有三态之一，不许缺行
    expect(baseline.rustMapping.length).toBe(28);
    expect(baseline.rustMapping.every((m) => ['mapped', 'merged', 'dropped'].includes(m.state))).toBe(true);
    expect(baseline.rustMapping.filter((m) => m.state !== 'dropped').length).toBeGreaterThanOrEqual(21);
  });
});