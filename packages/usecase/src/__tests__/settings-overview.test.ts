/**
 * §14 设定总览 · 人物关系：纯投影（零 IO）。
 *
 * 覆盖的是「关系怎么从 EntityState 里读出来」：脏数据跳过、同 (from,to) 去重、
 * 5 类型枚举、六类计数按实体去重、未连上关系、1 跳筛选。
 * 相对路径 `../settings/relations.js`（vitest 走 TS 源）。
 */
import { describe, expect, it } from 'vitest';
import type { EntityState, WorldSnapshotAt } from '@novel/contracts';
import {
  REL_TYPES,
  isRelType,
  projectRelations,
  relationOf,
  relationsAround,
  relTargetOf,
  unconnectedPeople,
  type RelationView,
} from '../settings/relations.js';
import {
  OVERVIEW_GROUPS,
  buildOverview,
  personSummary,
} from '../settings/overview.js';

/* ---------------- 夹具 ---------------- */

function st(
  entityId: string,
  attribute: string,
  value: unknown,
  from = 1,
  to: number | null = null,
): EntityState {
  return {
    id: `${entityId}:${attribute}:${from}`,
    projectId: 'p',
    branchId: 'main',
    timelineId: 'T1',
    entityId,
    entityType: 'character',
    attribute,
    value: value as EntityState['value'],
    valid: { from, to },
    sourceEventId: `e-${from}`,
    storyTime: from,
    contentHash: `h-${entityId}-${attribute}`,
  };
}

function relValue(type: string, extra: Record<string, unknown> = {}) {
  return { sid: `r-${type}`, type, ...extra };
}

function snap(over: Partial<WorldSnapshotAt> = {}): WorldSnapshotAt {
  return {
    branchId: 'main',
    timelineId: 'T1',
    at: 12,
    characters: [],
    items: [],
    activePlots: [],
    factions: [],
    rules: [],
    locations: [],
    ...over,
  };
}

/* ======================= relations.ts ======================= */

describe('relations · 5 类型枚举与属性名解析', () => {
  it('REL_TYPES 只有 5 个且固定：ally / foe / mentor / kin / other', () => {
    expect(REL_TYPES).toEqual(['ally', 'foe', 'mentor', 'kin', 'other']);
    expect(isRelType('ally')).toBe(true);
    expect(isRelType('enemy')).toBe(false); // 自造类型不认
    expect(isRelType(null)).toBe(false);
  });

  it('relTargetOf：`rel.shen` → `shen`；非关系属性 / 空 → null', () => {
    expect(relTargetOf('rel.shen')).toBe('shen');
    expect(relTargetOf('rel.')).toBeNull();
    expect(relTargetOf('name')).toBeNull();
    expect(relTargetOf('relations')).toBeNull();
  });

  it('relationOf：合法关系 → from/to/type/sid/sinceEvent/note', () => {
    const r = relationOf(st('linche', 'rel.shen', relValue('foe', { sinceEvent: 'e12', note: '互相提防' })));
    expect(r).toEqual({
      from: 'linche',
      to: 'shen',
      type: 'foe',
      sid: 'r-foe',
      sinceEvent: 'e12',
      note: '互相提防',
    });
  });

  it('relationOf：脏数据一律 null，不抛（缺 type / 非对象 / 数组 / 类型越界）', () => {
    expect(relationOf(st('a', 'rel.b', { sid: 'x' }))).toBeNull();
    expect(relationOf(st('a', 'rel.b', 'ally'))).toBeNull();
    expect(relationOf(st('a', 'rel.b', ['ally']))).toBeNull();
    expect(relationOf(st('a', 'rel.b', relValue('enemy')))).toBeNull();
    expect(relationOf(st('a', 'name', relValue('ally')))).toBeNull();
  });
});

describe('relations · projectRelations', () => {
  it('只看 characters 组；其它组的关系属性不读', () => {
    const s = snap({
      characters: [st('a', 'rel.b', relValue('ally'))],
      items: [st('key', 'rel.b', relValue('ally'))],
    });
    const rels = projectRelations(s);
    expect(rels).toHaveLength(1);
    expect(rels[0]!.from).toBe('a');
  });

  it('同一 (from,to) 去重：优先「仍成立」（to=null）那条', () => {
    const s = snap({
      characters: [
        st('a', 'rel.b', relValue('foe'), 1, 5), // 已结束
        st('a', 'rel.b', relValue('ally'), 6, null), // 仍成立
      ],
    });
    const rels = projectRelations(s);
    expect(rels).toHaveLength(1);
    expect(rels[0]!.type).toBe('ally');
  });

  it('同一 (from,to) 都仍成立时：取 valid.from 最大的那条', () => {
    const s = snap({
      characters: [
        st('a', 'rel.b', relValue('ally'), 3, null),
        st('a', 'rel.b', relValue('foe'), 9, null),
      ],
    });
    expect(projectRelations(s)[0]!.type).toBe('foe');
  });

  it('不强制双向：A→B 与 B→A 是两条独立关系', () => {
    const s = snap({
      characters: [
        st('a', 'rel.b', relValue('ally')),
        st('b', 'rel.a', relValue('mentor')),
      ],
    });
    const rels = projectRelations(s);
    expect(rels).toHaveLength(2);
    expect(rels.map((r) => `${r.from}->${r.to}:${r.type}`)).toEqual(['a->b:ally', 'b->a:mentor']);
  });

  it('输出按 from→to 稳定排序（同输入多次调用结果一致）', () => {
    const s = snap({
      characters: [
        st('c', 'rel.a', relValue('kin')),
        st('a', 'rel.c', relValue('ally')),
        st('a', 'rel.b', relValue('foe')),
      ],
    });
    const a = projectRelations(s).map((r) => `${r.from}>${r.to}`);
    const b = projectRelations(s).map((r) => `${r.from}>${r.to}`);
    expect(a).toEqual(['a>b', 'a>c', 'c>a']);
    expect(a).toEqual(b);
  });

  it('空快照 / characters 缺失 → []', () => {
    expect(projectRelations(snap())).toEqual([]);
    expect(projectRelations({ characters: [] })).toEqual([]);
  });
});

describe('relations · relationsAround / unconnectedPeople', () => {
  const rels: RelationView[] = [
    { from: 'a', to: 'b', type: 'ally', sid: 'r1' },
    { from: 'c', to: 'a', type: 'foe', sid: 'r2' },
  ];

  it('点人只看 1 跳：outgoing / incoming 分开给', () => {
    const around = relationsAround(rels, 'a');
    expect(around.outgoing.map((r) => r.sid)).toEqual(['r1']);
    expect(around.incoming.map((r) => r.sid)).toEqual(['r2']);
  });

  it('无关系的人 → 两边都空', () => {
    expect(relationsAround(rels, 'z')).toEqual({ outgoing: [], incoming: [] });
  });

  it('未连上关系的人：只列完全没出现在任何边上的', () => {
    expect(unconnectedPeople(['a', 'b', 'c', 'd'], rels)).toEqual(['d']);
    expect(unconnectedPeople(['d', 'e'], [])).toEqual(['d', 'e']);
  });
});

/* ======================= overview.ts ======================= */

describe('overview · buildOverview', () => {
  it('六类计数按「实体」去重（不是 EntityState 条数）', () => {
    const s = snap({
      characters: [
        st('linche', 'name', '林澈'),
        st('linche', 'role', '鉴证师'),
        st('linche', 'location', 'lab'),
        st('shen', 'name', '沈砚'),
      ],
      locations: [st('lab', 'name', '废弃实验室'), st('lab', 'kind', 'site')],
      items: [st('key', 'name', '旧钥匙')],
      factions: [],
      rules: [st('r1', 'name', '不许复活')],
      activePlots: [st('p1', 'status', 'active'), st('p1', 'name', '发现')],
    });
    const v = buildOverview(s);
    expect(OVERVIEW_GROUPS.map((g) => g.key)).toEqual([
      'characters', 'locations', 'factions', 'items', 'rules', 'activePlots',
    ]);
    expect(v.counts.characters).toBe(2); // 林澈 3 条属性只算 1
    expect(v.counts.locations).toBe(1);
    expect(v.counts.factions).toBe(0);
    expect(v.counts.items).toBe(1);
    expect(v.counts.rules).toBe(1);
    expect(v.counts.activePlots).toBe(1);
  });

  it('人物卡摘要：名字取 name，位置取 location/locationId，attrCount 是该人属性条数', () => {
    const chars = [
      st('linche', 'name', '林澈'),
      st('linche', 'location', 'lab'),
      st('linche', 'role', '鉴证师'),
    ];
    expect(personSummary(chars, 'linche')).toEqual({
      id: 'linche',
      name: '林澈',
      locationId: 'lab',
      attrCount: 3,
    });
  });

  it('名字缺失 → 用 id 兜底；位置可为 {id} 引用对象；都没有 → 空串', () => {
    expect(personSummary([], 'abc')).toEqual({ id: 'abc', name: 'abc', locationId: '', attrCount: 0 });
    const chars = [st('x', 'locationId', { id: 'lab', label: '实验室' })];
    expect(personSummary(chars, 'x').locationId).toBe('lab');
  });

  it('此刻位置取「仍成立」的那条：旧 location 已结束 → 用新的', () => {
    const chars = [
      st('linche', 'location', 'lab', 1, 5),
      st('linche', 'location', 'town', 6, null),
    ];
    expect(personSummary(chars, 'linche').locationId).toBe('town');
  });

  it('未连上关系 1 人：林澈/沈砚/苏九 中只有林澈连了沈砚', () => {
    const s = snap({
      characters: [
        st('linche', 'name', '林澈'),
        st('shen', 'name', '沈砚'),
        st('sujiu', 'name', '苏九'),
        st('linche', 'rel.shen', relValue('ally')),
      ],
    });
    const v = buildOverview(s);
    expect(v.people.map((p) => p.id)).toEqual(['linche', 'shen', 'sujiu']);
    expect(v.unconnected).toEqual(['sujiu']);
    expect(v.relations).toHaveLength(1);
  });

  it('focusId 给了 → 只返回该人 1 跳关系；没给 → 空', () => {
    const s = snap({
      characters: [
        st('linche', 'rel.shen', relValue('ally')),
        st('shen', 'rel.lao', relValue('mentor')),
        st('lao', 'name', '老周'),
      ],
    });
    expect(buildOverview(s, 'linche').focusRelations.map((r) => r.to)).toEqual(['shen']);
    expect(buildOverview(s, 'shen').focusRelations).toHaveLength(2);
    expect(buildOverview(s).focusRelations).toEqual([]);
  });

  it('空世界 → 六类都是 0、没人、没边', () => {
    const v = buildOverview(snap());
    expect(v.counts).toEqual({ characters: 0, locations: 0, factions: 0, items: 0, rules: 0, activePlots: 0 });
    expect(v.people).toEqual([]);
    expect(v.relations).toEqual([]);
    expect(v.unconnected).toEqual([]);
  });
});
