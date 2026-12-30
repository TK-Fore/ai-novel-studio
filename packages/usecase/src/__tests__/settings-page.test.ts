/**
 * §14 设定总览 · T1-UI 纯函数层：layout（关系网坐标）/ entries（条目+人物卡+最近改变）/ page（整页视图+时间切片）。
 * 零 IO、零 DOM；相对路径 import（vitest 走 TS 源）。
 */
import { describe, expect, it } from 'vitest';
import type { EntityState, WorldEvent, WorldSnapshotAt } from '@novel/contracts';
import type { PersonSummary } from '../settings/overview.js';
import type { RelationView } from '../settings/relations.js';
import {
  GRAPH_CX,
  GRAPH_CY,
  GRAPH_HEIGHT,
  GRAPH_WIDTH,
  layoutRelations,
} from '../settings/layout.js';
import {
  PRESENCE_MARKS,
  isPresence,
  personAliases,
  personCard,
  presenceMark,
  projectAllEntries,
  projectEntries,
  recentChange,
} from '../settings/entries.js';
import { buildOverviewPage, timelineRange } from '../settings/page.js';

function st(entityId: string, attribute: string, value: unknown, from = 1, to: number | null = null, entityType = 'character'): EntityState {
  return {
    id: `${entityId}:${attribute}:${from}`,
    projectId: 'p',
    branchId: 'main',
    timelineId: 'T1',
    entityId,
    entityType: entityType as EntityState['entityType'],
    attribute,
    value: value as EntityState['value'],
    valid: { from, to },
    sourceEventId: `e-${entityId}-${attribute}-${from}`,
    storyTime: from,
    contentHash: `h-${entityId}-${attribute}`,
  };
}

function relValue(type: string, extra: Record<string, unknown> = {}) {
  return { sid: `r-${type}`, type, ...extra };
}

function snap(over: Partial<WorldSnapshotAt> = {}, at = 12): WorldSnapshotAt {
  return {
    branchId: 'main',
    timelineId: 'T1',
    at,
    characters: [],
    items: [],
    activePlots: [],
    factions: [],
    rules: [],
    locations: [],
    ...over,
  };
}

function ev(entityId: string, storyTime: number, attribute = 'name', value: unknown = 'x', recordedAt = '2026-01-01T00:00:00.000Z'): WorldEvent {
  return {
    id: `${entityId}-${storyTime}-${attribute}`,
    projectId: 'p',
    branchId: 'main',
    timelineId: 'T1',
    storyTime,
    type: 'state_set',
    entityId,
    entityType: 'character',
    attribute,
    value: value as WorldEvent['value'],
    valid: { from: storyTime, to: null },
    causeEventIds: [],
    requires: [],
    source: 'user',
    contentHash: `h-${entityId}-${storyTime}`,
    recordedAt,
  };
}

const P = (id: string, name: string): PersonSummary => ({ id, name, locationId: '', attrCount: 1 });

/* ======================= layout.ts ======================= */

describe('layoutRelations · 关系网固定布局（坐标与渲染分离）', () => {
  it('画布常量固定 520×470，圆心在正中', () => {
    expect(GRAPH_WIDTH).toBe(520);
    expect(GRAPH_HEIGHT).toBe(470);
    expect(GRAPH_CX).toBe(260);
    expect(GRAPH_CY).toBe(235);
  });

  it('未选中：所有人物摆内环，稳定可复现；边连两端、标签取中点', () => {
    const people = [P('a', '阿绿'), P('b', '沈砚'), P('c', '老周')];
    const rels: RelationView[] = [{ from: 'a', to: 'b', type: 'ally', sid: 'r1' }];
    const g = layoutRelations(people, rels);
    expect(g.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c']);
    expect(g.nodes.every((n) => n.ring === 1)).toBe(true);
    // 均匀在白环上：距圆心 ≈ R1
    for (const n of g.nodes) {
      const dist = Math.hypot(n.x - GRAPH_CX, n.y - GRAPH_CY);
      expect(dist).toBeGreaterThan(135);
      expect(dist).toBeLessThan(145);
    }
    expect(g.edges).toHaveLength(1);
    const e = g.edges[0]!;
    const a = g.nodes.find((n) => n.id === 'a')!;
    const b = g.nodes.find((n) => n.id === 'b')!;
    expect([e.x1, e.y1, e.x2, e.y2]).toEqual([a.x, a.y, b.x, b.y]);
    expect(e.lx).toBeCloseTo((a.x + b.x) / 2, 1);
    expect(e.ly).toBeCloseTo((a.y + b.y) / 2, 1);
    // 同输入两次 → 逐值相等
    expect(layoutRelations(people, rels)).toEqual(g);
  });

  it('选中 focus：TA 在圆心（ring 0），直接相连的人在 ring 1，其余 ring 2；边只留 1 跳', () => {
    const people = [P('linche', '林澈'), P('lv', '阿绿'), P('shen', '沈砚'), P('sujiu', '苏九')];
    const rels: RelationView[] = [
      { from: 'linche', to: 'lv', type: 'ally', sid: 'r1' },
      { from: 'shen', to: 'linche', type: 'foe', sid: 'r2' },
      { from: 'lv', to: 'sujiu', type: 'kin', sid: 'r3' }, // 与 linche 无关的边
    ];
    const g = layoutRelations(people, rels, 'linche');
    const focus = g.nodes.find((n) => n.id === 'linche')!;
    expect(focus.ring).toBe(0);
    expect(focus.x).toBe(GRAPH_CX);
    expect(focus.y).toBe(GRAPH_CY);
    const ringOf = (id: string) => g.nodes.find((n) => n.id === id)!.ring;
    expect(ringOf('lv')).toBe(1);
    expect(ringOf('shen')).toBe(1);
    expect(ringOf('sujiu')).toBe(2);
    // 边只留与 focus 直接相关的两条
    expect(g.edges.map((e) => `${e.from}>${e.to}`).sort()).toEqual(['linche>lv', 'shen>linche']);
  });

  it('focus 不在 people 里 → 视为未选中（全部内环）；关系端点不在 people → 跳过该边', () => {
    const people = [P('a', '阿绿'), P('b', '沈砚')];
    const rels: RelationView[] = [
      { from: 'a', to: 'ghost', type: 'ally', sid: 'r1' },
      { from: 'a', to: 'b', type: 'foe', sid: 'r2' },
    ];
    const g = layoutRelations(people, rels, 'nobody');
    expect(g.nodes.every((n) => n.ring === 1)).toBe(true);
    expect(g.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['a>b']);
  });

  it('空人物 / 空边 → 空图，不抛', () => {
    expect(layoutRelations([], [])).toEqual({ width: 520, height: 470, nodes: [], edges: [] });
  });
});

/* ======================= entries.ts ======================= */

describe('entries · 四态与条目投影', () => {
  it('四态：固定 4 个枚举 + 每个都有状态点，未知兜底', () => {
    expect(PRESENCE_MARKS.map((m) => m.key)).toEqual(['at', 'traveling', 'unknown', 'absent']);
    expect(presenceMark('at').glyph).toBe('●');
    expect(presenceMark('traveling').glyph).toBe('◐');
    expect(presenceMark('unknown').glyph).toBe('？');
    expect(presenceMark('absent').glyph).toBe('○');
    expect(presenceMark('nope' as never).key).toBe('unknown');
    expect(isPresence('at')).toBe(true);
    expect(isPresence('dead')).toBe(false);
  });

  it('projectEntries：名字取 name，缺省 id 兜底；rel.* 与空值不进行；同名属性取 open + from 最大', () => {
    const s = snap({
      characters: [
        st('linche', 'name', '林澈', 1, null),
        st('linche', 'name', '旧名', 2, 5),
        st('linche', 'role', '鉴证师', 1, null),
        st('linche', 'rel.shen', relValue('ally'), 1, null),
        st('linche', 'empty', '   ', 1, null),
        st('shen', 'role', '对头', 1, null),
      ],
    });
    const list = projectEntries(s, 'characters');
    expect(list.map((e) => e.id)).toEqual(['linche', 'shen']);
    expect(list[0]!.name).toBe('林澈');
    expect(list[0]!.attrs).toEqual([
      { attribute: 'name', value: '林澈' },
      { attribute: 'role', value: '鉴证师' },
    ]);
    expect(list[1]!.name).toBe('shen'); // 没 name → id
  });

  it('projectAllEntries：六类齐全，数量与实体去重一致', () => {
    const s = snap({
      characters: [st('a', 'name', 'A'), st('a', 'role', 'R'), st('b', 'name', 'B')],
      locations: [st('lab', 'name', '实验室', 1, null, 'location')],
      items: [st('key', 'name', '旧钥匙', 1, null, 'item')],
      factions: [],
      rules: [st('r1', 'name', '不许复活', 1, null, 'rule')],
      activePlots: [st('p1', 'status', 'active', 1, null, 'plot')],
    });
    const all = projectAllEntries(s);
    expect(Object.keys(all)).toEqual(['characters', 'locations', 'factions', 'items', 'rules', 'activePlots']);
    expect(all.characters).toHaveLength(2);
    expect(all.locations[0]!.name).toBe('实验室');
    expect(all.factions).toEqual([]);
    expect(all.activePlots[0]!.id).toBe('p1');
  });
});

describe('personCard · 人物卡（右栏）', () => {
  it('名字 / 位置名 / 四态（缺省：有位置=在场）/ 关系一览 / 未连上', () => {
    const s = snap({
      characters: [
        st('linche', 'name', '林澈'),
        st('linche', 'location', 'lab'),
        st('linche', 'role', '鉴证师'),
        st('linche', 'rel.shen', relValue('ally')),
        st('shen', 'name', '沈砚'),
        st('sujiu', 'name', '苏九'),
      ],
      locations: [st('lab', 'name', '废弃实验室', 1, null, 'location')],
    });
    const c = personCard(s, 'linche')!;
    expect(c.name).toBe('林澈');
    expect(c.locationId).toBe('lab');
    expect(c.locationName).toBe('废弃实验室');
    expect(c.presence).toBe('at');
    expect(c.relations).toHaveLength(1);
    expect(c.relationNames.shen).toBe('沈砚');
    expect(c.unconnected).toBe(false);

    const su = personCard(s, 'sujiu')!;
    expect(su.presence).toBe('unknown'); // 没位置 → 未知（不猜在场）
    expect(su.unconnected).toBe(true);
    expect(personCard(s, 'nobody')).toBeNull();
  });

  it('where 属性四态优先；非 4 态脏值回落到缺省口径；位置支持 {id,label}', () => {
    const s = snap({
      characters: [
        st('a', 'name', '甲'),
        st('a', 'locationId', { id: 'town', label: '镇上' }),
        st('a', 'where', 'traveling'),
        st('b', 'name', '乙'),
        st('b', 'location', 'town'),
        st('b', 'where', 'dead-ish'),
        st('c', 'name', '丙'),
        st('c', 'where', 'absent'),
      ],
      locations: [st('town', 'name', '小镇', 1, null, 'location')],
    });
    const a = personCard(s, 'a')!;
    expect(a.presence).toBe('traveling');
    expect(a.locationId).toBe('town');
    expect(a.locationName).toBe('小镇');
    const b = personCard(s, 'b')!;
    expect(b.presence).toBe('at'); // 脏 where → 缺省（有位置=在场）
    const c = personCard(s, 'c')!;
    expect(c.presence).toBe('absent');
    expect(c.locationId).toBe('');
  });

  it('personAliases：alias / aliases / aka 任一有值就取', () => {
    expect(personAliases([{ attribute: 'alias', value: '小林' }])).toBe('小林');
    expect(personAliases([{ attribute: 'aka', value: '澈哥' }])).toBe('澈哥');
    expect(personAliases([])).toBe('');
  });
});

describe('recentChange · 最近一次改变（§14.6 #9）', () => {
  it('取该实体 storyTime 最大的事件；同 tick 取后写入（recordedAt 更大）', () => {
    const events = [
      ev('linche', 2, 'name', '林澈'),
      ev('linche', 7, 'location', '前厅', '2026-01-02T00:00:00.000Z'),
      ev('linche', 7, 'role', '值守', '2026-01-03T00:00:00.000Z'),
      ev('shen', 9, 'name', '沈砚'),
    ];
    const r = recentChange(events, 'linche')!;
    expect(r.storyTime).toBe(7);
    expect(r.attribute).toBe('role');
    expect(r.valueText).toBe('值守');
    expect(recentChange(events, 'nobody')).toBeNull();
  });

  it('对象值文本化优先 label / id', () => {
    const events = [ev('a', 1, 'location', { id: 'lab', label: '实验室' })];
    expect(recentChange(events, 'a')!.valueText).toBe('实验室');
  });
});

/* ======================= page.ts ======================= */

describe('timelineRange · 时间切片', () => {
  it('min=0、max=最大 storyTime、ticks 升序去重；at 缺省取 max，越界夹紧', () => {
    const events = [ev('a', 3), ev('a', 7), ev('b', 12), ev('b', 7)];
    expect(timelineRange(events)).toEqual({ min: 0, max: 12, at: 12, ticks: [0, 3, 7, 12] });
    expect(timelineRange(events, 3).at).toBe(3);
    expect(timelineRange(events, 999).at).toBe(12);
    expect(timelineRange(events, -5).at).toBe(0);
    expect(timelineRange([])).toEqual({ min: 0, max: 0, at: 0, ticks: [0] });
  });
});

describe('buildOverviewPage · 整页视图', () => {
  const events = [ev('linche', 12, 'name', '林澈')];
  const s = snap({
    characters: [
      st('linche', 'name', '林澈'),
      st('linche', 'role', '外环值守', 12),
      st('linche', 'rel.shen', relValue('ally'), 12),
      st('shen', 'name', '沈砚'),
      st('sujiu', 'name', '苏九'),
    ],
    locations: [st('lab', 'name', '实验室', 1, null, 'location')],
  }, 12);

  it('没选人：六类计数 / 条目 / 总条数 / 关系网 / 空卡 / 待复核 0', () => {
    const v = buildOverviewPage(s, events);
    expect(v.at).toBe(12);
    expect(v.timeline.max).toBe(12);
    expect(v.total).toBe(4); // 3 人物 + 1 地点
    expect(v.counts.characters).toBe(3);
    expect(v.entries.locations).toHaveLength(1);
    expect(v.focusId).toBe('');
    expect(v.card).toBeNull();
    expect(v.recent).toBeNull();
    expect(v.graph.nodes).toHaveLength(3);
    expect(v.graph.nodes.every((n) => n.ring === 1)).toBe(true);
    expect(v.pendingReview).toBe(0);
    expect(v.nameOf.linche).toBe('林澈');
    expect(v.roleOf.linche).toBe('外环值守');
    expect(v.unconnected).toEqual(['sujiu']);
  });

  it('选中 linche：卡 + 最近改变 + 关系网 1 跳（中心 + 内环）', () => {
    const v = buildOverviewPage(s, events, 'linche', 12);
    expect(v.focusId).toBe('linche');
    expect(v.card?.name).toBe('林澈');
    expect(v.recent?.storyTime).toBe(12);
    expect(v.graph.nodes.find((n) => n.id === 'linche')!.ring).toBe(0);
    expect(v.graph.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['linche>shen']);
    expect(v.focusRelations).toHaveLength(1);
  });

  it('时间切片拖回 0：at=0 时 12 才成立的关系不出现（只读回放）', () => {
    const snapAt0 = snap({
      characters: [
        st('linche', 'name', '林澈'),
        st('shen', 'name', '沈砚'),
      ],
    }, 0);
    const v = buildOverviewPage(snapAt0, events, '', 0);
    expect(v.at).toBe(0);
    expect(v.timeline.at).toBe(0);
    expect(v.relations).toEqual([]);
    expect(v.graph.edges).toEqual([]);
    expect(v.unconnected).toEqual(['linche', 'shen']);
  });
});
