/**
 * 世界树 · 进度四态（design §13.2）纯函数测试。
 * 覆盖：deriveProgress 真值表（含空白段 / 断引用）、手改覆盖（effectiveProgress）、skipped 只由手改产生、标记表。
 */
import { describe, expect, it } from 'vitest';
import type { TreeNode } from '@novel/contracts';
import {
  PROGRESS_MARKS,
  PROGRESS_ORDER,
  deriveProgress,
  effectiveProgress,
  isNodeProgress,
  isProgressOverridden,
  type ParaLike,
} from '../tree/progress.js';

const PARAS: ParaLike[] = [
  { id: 'p1', text: '雨下了整夜。' },
  { id: 'p2', text: '  ' },
  { id: 'p3', text: '他推开门。' },
];

function plan(p_refs: string[], progress: TreeNode['progress'] = 'planned'): Pick<TreeNode, 'p_refs' | 'progress'> {
  return { p_refs, progress };
}

describe('deriveProgress · 自动判定（不读手改）', () => {
  it('p_refs 为空 → planned', () => {
    expect(deriveProgress(plan([]), PARAS)).toBe('planned');
    expect(deriveProgress(plan([], 'landed'), PARAS)).toBe('planned');
  });
  it('p_refs 全有字 → landed', () => {
    expect(deriveProgress(plan(['p1', 'p3']), PARAS)).toBe('landed');
  });
  it('部分有字 / 空白段 / 断引用 → writing', () => {
    expect(deriveProgress(plan(['p1', 'p2']), PARAS)).toBe('writing');
    expect(deriveProgress(plan(['p1', 'ghost']), PARAS)).toBe('writing');
  });
  it('无正文（paras 空）时：有 p_refs → writing，无 p_refs → planned', () => {
    expect(deriveProgress(plan(['p1']), [])).toBe('writing');
    expect(deriveProgress(plan([]), [])).toBe('planned');
  });
  it('自动判定永不产出 skipped', () => {
    for (const p of [plan([]), plan(['p1']), plan(['p1', 'p2'])]) {
      expect(deriveProgress(p, PARAS)).not.toBe('skipped');
    }
  });
});

describe('effectiveProgress · 手改覆盖', () => {
  it('持久化的合法 progress 为准（含 skipped）', () => {
    expect(effectiveProgress(plan(['p1'], 'writing'), PARAS)).toBe('writing');
    expect(effectiveProgress(plan(['p1'], 'skipped'), PARAS)).toBe('skipped');
  });
  it('脏值回落到自动判定', () => {
    expect(effectiveProgress(plan(['p1'], 'bogus' as never), PARAS)).toBe('landed');
  });
  it('isProgressOverridden：手改与自动判定不同才算覆盖', () => {
    expect(isProgressOverridden(plan(['p1'], 'landed'), PARAS)).toBe(false);
    expect(isProgressOverridden(plan(['p1'], 'skipped'), PARAS)).toBe(true);
    expect(isProgressOverridden(plan(['p1'], 'bogus' as never), PARAS)).toBe(false);
  });
});

describe('进度标记与白名单', () => {
  it('四态顺序与 glyph（○ ◐ ● ◇）', () => {
    expect(PROGRESS_ORDER).toEqual(['planned', 'writing', 'landed', 'skipped']);
    expect(PROGRESS_MARKS.planned.glyph).toBe('○');
    expect(PROGRESS_MARKS.writing.glyph).toBe('◐');
    expect(PROGRESS_MARKS.landed.glyph).toBe('●');
    expect(PROGRESS_MARKS.skipped.glyph).toBe('◇');
  });
  it('isNodeProgress 白名单', () => {
    expect(isNodeProgress('planned')).toBe(true);
    expect(isNodeProgress('skipped')).toBe(true);
    expect(isNodeProgress('done')).toBe(false);
    expect(isNodeProgress(null)).toBe(false);
  });
});
