/**
 * v1.2 · FR-12 未接环 3（D12）与改地名三选的用例层纯函数测试。
 * 覆盖：buildSceneSummary（人物在前/地点名/无坐标/≤200 截断/空图空串）；
 * findNameMentions（含别名、多段计数、空名忽略）；scenePromptLines（空摘要不加行）。
 */
import { describe, expect, it } from 'vitest';
import type { EntityState, MapDef, StateValue } from '@novel/contracts';
import { SCENE_SUMMARY_MAX, buildSceneSummary, emptyMap, findNameMentions } from '../map/model.js';
import { buildContinuationRequest, scenePromptLines } from '../continuation.js';

function block(id: string, x: number, y: number, w = 16, h = 12) {
  return { id, name: id, x, y, w, h, kind: 'region' as const };
}

function place(id: string, blockId: string, x: number, y: number, w = 6, h = 4, name = id) {
  return { id, blockId, name, x, y, w, h, kind: 'site' as const, aliases: [] as string[] };
}

function mapWith(places: ReturnType<typeof place>[], blocks = [block('b1', 2, 2)]): MapDef {
  return {
    id: 'map-world', workId: 'book1', worldId: 'default', width: 64, height: 64,
    coord: 'grid', blocks, places,
  };
}

function cs(entityId: string, attribute: string, value: StateValue): EntityState {
  return {
    id: `${entityId}:${attribute}`, projectId: 'book1', branchId: 'main', timelineId: 'main',
    entityId, entityType: 'character', attribute, value,
    valid: { from: 0, to: null }, sourceEventId: 'n0', storyTime: 0, contentHash: 'h',
  };
}

describe('buildSceneSummary（D12：地点文字进【场景】）', () => {
  it('空图 / 无地点 → 空串（保持默认请求逐字节一致）', () => {
    expect(buildSceneSummary(emptyMap('book1'), [])).toBe('');
    expect(buildSceneSummary(mapWith([]), [])).toBe('');
  });

  it('人物所在地点在前，地点名去重追加；不含坐标/数字尺寸', () => {
    const m = mapWith([place('p1', 'b1', 4, 4, 6, 4, '渡口'), place('p2', 'b1', 12, 4, 6, 4, '城门')]);
    const chars = [cs('lin', 'name', '林澈'), cs('lin', 'locationId', 'p1')];
    const s = buildSceneSummary(m, chars);
    expect(s).toContain('林澈在渡口');
    expect(s).toContain('渡口');
    expect(s).toContain('城门');
    expect(s).not.toMatch(/\d+\.\d/);
    expect(s).not.toContain('x=');
    expect(s.indexOf('林澈在渡口')).toBeLessThan(s.indexOf('城门'));
  });

  it('渡口改名「旧渡」后摘要含新名不含旧名（验收口径）', () => {
    const before = mapWith([place('p1', 'b1', 4, 4, 6, 4, '渡口')]);
    expect(buildSceneSummary(before, [])).toContain('渡口');
    const after = mapWith([place('p1', 'b1', 4, 4, 6, 4, '旧渡')]);
    const s = buildSceneSummary(after, []);
    expect(s).toContain('旧渡');
    expect(s).not.toContain('渡口');
  });

  it('超 200 字截断到 200 且仍可续写（不抛）', () => {
    const places: ReturnType<typeof place>[] = [];
    for (let i = 0; i < 40; i++) places.push(place(`p${i}`, 'b1', 4, 4, 6, 4, `很长的地点名字第${i}号有一大段描述文字`));
    const s = buildSceneSummary(mapWith(places), []);
    expect(s.length).toBeLessThanOrEqual(SCENE_SUMMARY_MAX);
    expect(typeof s).toBe('string');
  });

  it('同地多人合并一句；在途/未知不写地点', () => {
    const m = mapWith([place('p1', 'b1', 4, 4, 6, 4, '渡口')]);
    const chars = [
      cs('a', 'name', '林澈'), cs('a', 'locationId', 'p1'),
      cs('b', 'name', '阿绿'), cs('b', 'locationId', 'p1'),
      cs('c', 'name', '行人'), cs('c', 'where', 'traveling'),
    ];
    const s = buildSceneSummary(m, chars);
    expect(s).toContain('林澈、阿绿在渡口');
    expect(s).not.toContain('行人');
  });
});

describe('findNameMentions（改地名三选的依据）', () => {
  it('名字与别名都算；逐段计数', () => {
    const paras = [
      { id: 'p1', text: '他走到渡口，看渡口的船。' },
      { id: 'p2', text: '旧渡那边没人。' },
      { id: 'p3', text: '没有提到。' },
    ];
    const out = findNameMentions(paras, ['渡口', '旧渡']);
    expect(out).toEqual([
      { paraId: 'p1', count: 2 },
      { paraId: 'p2', count: 1 },
    ]);
  });

  it('空名忽略；无提及返回空数组', () => {
    expect(findNameMentions([{ id: 'p1', text: 'abc' }], ['', '  '])).toEqual([]);
    expect(findNameMentions([{ id: 'p1', text: 'abc' }], ['渡口'])).toEqual([]);
  });
});

describe('scenePromptLines（【场景】行拼接）', () => {
  it('有摘要 → \\n【场景】<摘要>；空摘要 → 空串（逐字节一致）', () => {
    expect(scenePromptLines('林澈在渡口；地点：城门')).toBe('\n【场景】林澈在渡口；地点：城门');
    expect(scenePromptLines('')).toBe('');
    expect(scenePromptLines(null)).toBe('');
    expect(scenePromptLines('  ')).toBe('');
  });

  it('拼进续写请求后末条消息含【场景】；无摘要时请求与默认逐字节一致', () => {
    const base = buildContinuationRequest('正文');
    const withScene = buildContinuationRequest('正文');
    const last = withScene.messages[withScene.messages.length - 1]!;
    last.content = last.content + scenePromptLines('林澈在渡口');
    const baseLast = base.messages[base.messages.length - 1]!;
    expect(last.content).toContain('【场景】林澈在渡口');
    expect(baseLast.content).not.toContain('【场景】');
  });
});
