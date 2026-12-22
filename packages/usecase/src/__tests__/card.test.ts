import { describe, expect, it } from 'vitest';
import {
  CARD_READY_CHOICES,
  RULES_MAX,
  RULES_PER_KIND_MAX,
  SAMPLE_MAX_CHARS,
  applyRuleEnabled,
  buildStyleCard,
  collectRules,
  foldDecisions,
  isSerializableCard,
  type ChoiceEvent,
  type ChoiceKind,
  type StyleCard,
  type StyleRuleKind,
  type StyleSample,
} from '../index.js';

/* ================= 造数据的小工具 ================= */

function sample(text: string, extra: Partial<StyleSample> = {}): StyleSample {
  return { chapter: '第 1 章', para: '1', text, ...extra };
}

let seq = 0;
/** 造一条事件：默认锚点唯一（每次都是新锚点 → 各自独立成一次决策）。 */
function choice(kind: ChoiceKind, extra: Partial<ChoiceEvent> = {}): ChoiceEvent {
  seq += 1;
  return {
    id: extra.id ?? `e${seq}`,
    workId: extra.workId ?? 'w1',
    kind,
    anchorRef: extra.anchorRef ?? { docId: 'd1', paraId: `p${seq}`, at: 10 },
    ...(extra.meta ? { meta: extra.meta } : {}),
  };
}

/** 造 n 次「各自独立」的决策（默认全 accept）。 */
function choices(n: number, kind: ChoiceKind = 'accept'): ChoiceEvent[] {
  return Array.from({ length: n }, () => choice(kind));
}

/** 同一锚点上的事件（用于折叠测试）。 */
function onAnchor(anchor: { docId: string; paraId: string; at: number }, kinds: ChoiceKind[]): ChoiceEvent[] {
  return kinds.map((kind, i) => ({
    id: `same-${anchor.paraId}-${i}`,
    workId: 'w1',
    kind,
    anchorRef: anchor,
  }));
}

/* ================= 三条产品写死的断言 ================= */

describe('buildStyleCard · 产品裁决写死的三条', () => {
  it('① buildStyleCard([], []) → 非 null、ready:false、choiceCount:0、paraCount:0、sample 缺省', () => {
    const card = buildStyleCard([], []);
    expect(card).not.toBeNull();
    expect(card.ready).toBe(false);
    expect(card.choiceCount).toBe(0);
    expect(card.paraCount).toBe(0);
    expect(card.metrics).toBeNull();
    expect(card.contrast).toEqual([]);
    expect(card.rules).toEqual([]);
    expect('sample' in card).toBe(false);
    // 端口层契约：新用户也拿得到卡（ok:true + 一张未就绪的卡），不是 null
    expect(typeof card.id).toBe('string');
    expect(card.name).toBe('我的文风卡');
  });

  it('② 同锚点连续 5 次 cycle 折叠成 1 次决策；随后一个 accept 结算 → 2 次', () => {
    const anchor = { docId: 'd1', paraId: 'p1', at: 5 };
    const cycles = onAnchor(anchor, ['cycle', 'cycle', 'cycle', 'cycle', 'cycle']);
    expect(buildStyleCard([], cycles).choiceCount).toBe(1);

    const settled = onAnchor(anchor, ['cycle', 'cycle', 'cycle', 'cycle', 'cycle', 'accept']);
    expect(buildStyleCard([], settled).choiceCount).toBe(2);

    // 折叠结果本身也直接断言（不只透过 choiceCount 间接看）
    expect(foldDecisions(cycles).map((d) => d.kind)).toEqual(['cycle']);
    expect(foldDecisions(settled).map((d) => d.kind)).toEqual(['cycle', 'accept']);
  });

  it('③ choiceCount === 8 且 paraCount === 0 → ready === true（锁住「只采纳不自己写」的死角）', () => {
    const card = buildStyleCard([], choices(CARD_READY_CHOICES));
    expect(card.choiceCount).toBe(8);
    expect(card.paraCount).toBe(0);
    expect(card.ready).toBe(true);
    // 没有自己的段 → 读感留空（不显假读数），但卡是「就绪」的
    expect(card.metrics).toBeNull();
    expect(card.sample).toBeUndefined();
  });
});

describe('buildStyleCard · ready 唯一判据是 choiceCount ≥ 8', () => {
  it('7 次不到门槛 → ready:false，且不显假读数（metrics=null / contrast=[]）', () => {
    const samples = [sample('我写的第一段。'), sample('我写的第二段。', { para: '2' })];
    const card = buildStyleCard(samples, choices(7));
    expect(card.choiceCount).toBe(7);
    expect(card.ready).toBe(false);
    expect(card.metrics).toBeNull();
    expect(card.contrast).toEqual([]);
  });

  it('恰好 8 次 → ready:true，metrics 真的算出来', () => {
    const samples = [sample('他推开门。屋里很暗。'), sample('雨停了。', { para: '2' })];
    const card = buildStyleCard(samples, choices(8));
    expect(card.ready).toBe(true);
    expect(card.metrics).not.toBeNull();
    expect(card.metrics!.pov).toBe('第三人称');
  });

  it('regression：加一个 paraCount 条件会打死「只采纳不自己写」的用户 —— 这里反向断言', () => {
    const onlyAi = [sample('模型写的一段文字。', { ai: true })];
    const card = buildStyleCard(onlyAi, choices(8));
    expect(card.paraCount).toBe(0);
    expect(card.ready).toBe(true); // 绝不因为 paraCount=0 就 false
  });
});

describe('buildStyleCard · 去重折叠口径', () => {
  it('id 重复的事件只算一次（落库 INSERT OR IGNORE 的两侧同口径）', () => {
    const e = choice('accept', { id: 'dup' });
    expect(buildStyleCard([], [e]).choiceCount).toBe(1);
    expect(buildStyleCard([], [e, e, e]).choiceCount).toBe(1);
  });

  it('同一锚点、不同写入点（at 不同）是两次不同决策', () => {
    const list = [
      choice('accept', { id: 'a1', anchorRef: { docId: 'd1', paraId: 'p1', at: 3 } }),
      choice('accept', { id: 'a2', anchorRef: { docId: 'd1', paraId: 'p1', at: 9 } }),
    ];
    expect(buildStyleCard([], list).choiceCount).toBe(2);
  });

  it('不同锚点的 cycle 不互相折叠', () => {
    const list = [
      ...onAnchor({ docId: 'd1', paraId: 'p1', at: 5 }, ['cycle']),
      ...onAnchor({ docId: 'd1', paraId: 'p2', at: 5 }, ['cycle']),
    ];
    expect(buildStyleCard([], list).choiceCount).toBe(2);
  });

  it('被别处事件打断之后，同锚点再来 cycle 是新的一次决策', () => {
    const anchor = { docId: 'd1', paraId: 'p1', at: 5 };
    const list = [
      ...onAnchor(anchor, ['cycle']),
      choice('accept', { id: 'other', anchorRef: { docId: 'd1', paraId: 'p9', at: 0 } }),
      ...onAnchor(anchor, ['cycle']).map((e, i) => ({ ...e, id: `again-${i}` })),
    ];
    expect(foldDecisions(list).length).toBe(3);
  });

  it('accept 一次（哪怕一次采纳多段）只算 1 次；dismiss / pick / edit 各算 1 次', () => {
    const anchor = { docId: 'd1', paraId: 'p1', at: 5 };
    const list: ChoiceEvent[] = [
      choice('accept', { id: 'acc', anchorRef: anchor }),
      choice('dismiss', { id: 'dis', anchorRef: anchor }),
      choice('pick', { id: 'pk', anchorRef: anchor }),
      choice('edit', { id: 'ed', anchorRef: anchor }),
    ];
    expect(buildStyleCard([], list).choiceCount).toBe(4);
  });

  it('5 种 kind 都能造出事件并计入计数（含本期新增的 edit）', () => {
    const list = (['accept', 'cycle', 'dismiss', 'pick', 'edit'] as ChoiceKind[]).map((k) =>
      choice(k, { anchorRef: { docId: 'd1', paraId: `p-${k}`, at: 1 } }),
    );
    expect(list.length).toBe(5);
    expect(buildStyleCard([], list).choiceCount).toBe(5);
  });
});

describe('buildStyleCard · 规则卡上限', () => {
  const makeRules = (spec: Array<[StyleRuleKind, number]>): ChoiceEvent[] => {
    const list: ChoiceEvent[] = [];
    let n = 0;
    for (const [kind, count] of spec) {
      for (let i = 0; i < count; i += 1) {
        n += 1;
        list.push(
          choice('accept', {
            id: `r${n}`,
            anchorRef: { docId: 'd1', paraId: `p${n}`, at: 1 },
            meta: { rule: { kind, text: `${kind}-规则-${i + 1}` } },
          }),
        );
      }
    }
    return list;
  };

  it('上限常量就是设计口径：总 ≤12、每类 ≤4', () => {
    expect(RULES_MAX).toBe(12);
    expect(RULES_PER_KIND_MAX).toBe(4);
  });

  it('分类型各 ≤4：每类喂 6 条 → 每类只剩 4 条，总 12', () => {
    const rules = collectRules(makeRules([['ban', 6], ['risk', 6], ['boost', 6]]));
    expect(rules.length).toBe(12);
    expect(rules.filter((r) => r.kind === 'ban').length).toBe(4);
    expect(rules.filter((r) => r.kind === 'risk').length).toBe(4);
    expect(rules.filter((r) => r.kind === 'boost').length).toBe(4);
  });

  it('顺序固定 禁止 → 风险 → 鼓励（与设计 §3 一致）', () => {
    const rules = collectRules(makeRules([['boost', 1], ['ban', 1], ['risk', 1]]));
    expect(rules.map((r) => r.kind)).toEqual(['ban', 'risk', 'boost']);
  });

  it('总上限 12 生效（每类 4 条已用满则不再增）', () => {
    const rules = collectRules(makeRules([['ban', 4], ['risk', 4], ['boost', 4], ['ban', 1]]));
    expect(rules.length).toBe(RULES_MAX);
  });

  it('同 kind 同 text 去重；空 text / 未知 kind 丢弃', () => {
    const list: ChoiceEvent[] = [
      choice('accept', { id: 'x1', meta: { rule: { kind: 'ban', text: '不要用成语' } } }),
      choice('accept', { id: 'x2', meta: { rule: { kind: 'ban', text: '不要用成语' } } }),
      choice('accept', { id: 'x3', meta: { rule: { kind: 'ban', text: '   ' } } }),
      choice('accept', { id: 'x4', meta: { rule: { kind: 'weird' as StyleRuleKind, text: '未知类' } } }),
    ];
    const rules = collectRules(list);
    expect(rules.length).toBe(1);
    expect(rules[0]).toMatchObject({ kind: 'ban', text: '不要用成语', enabled: true });
  });

  it('规则与 ready 无关：未满 8 次也能带出真实规则（它不是读数）', () => {
    const card = buildStyleCard([], makeRules([['ban', 2]]));
    expect(card.ready).toBe(false);
    expect(card.rules.length).toBe(2);
    expect(card.metrics).toBeNull();
  });

  it('rules 的 id 稳定可预测（面板开开关要用）', () => {
    const rules = collectRules(makeRules([['ban', 2], ['boost', 1]]));
    expect(rules.map((r) => r.id)).toEqual(['rule:ban:1', 'rule:ban:2', 'rule:boost:1']);
  });
});

describe('buildStyleCard · 原文样例', () => {
  it('paraCount < 2 → sample 缺省（少一块，不显假读数）', () => {
    const card = buildStyleCard([sample('只有我自己写的一段。')], choices(8));
    expect(card.paraCount).toBe(1);
    expect(card.sample).toBeUndefined();
    expect(card.ready).toBe(true); // 卡仍就绪，其余三块照常
  });

  it('paraCount ≥ 2 → 给出 sample，且 ≤80 字 + 带章节段号', () => {
    const card = buildStyleCard(
      [sample('字'.repeat(200), { chapter: '第 3 章', para: '12' }), sample('另一段。', { para: '13' })],
      choices(8),
    );
    expect(card.sample).toBeDefined();
    expect(Array.from(card.sample!.text).length).toBeLessThanOrEqual(SAMPLE_MAX_CHARS);
    expect(card.sample!.chapter).toBe('第 3 章');
    expect(card.sample!.para).toBe('12');
  });

  it('只取自己写的段：ai 段绝不进 sample（与 C3 同一个 is-ai 判据）', () => {
    const card = buildStyleCard(
      [
        sample('模型写的很长很长的段落'.repeat(10), { ai: true }),
        sample('我写的第一段。', { para: '2' }),
        sample('我写的第二段。', { para: '3' }),
      ],
      choices(8),
    );
    expect(card.sample!.text).not.toContain('模型');
    expect(card.paraCount).toBe(2);
  });
});

describe('buildStyleCard · 可序列化与稳定性', () => {
  it('输出是纯数据：JSON 往返逐字相等（跨端/落盘前提）', () => {
    const card = buildStyleCard(
      [sample('他推开门。', { para: '1' }), sample('屋里很暗。', { para: '2' })],
      choices(8),
    );
    expect(isSerializableCard(card)).toBe(true);
    expect(JSON.parse(JSON.stringify(card))).toEqual(card);
    // 判别：不能有 undefined 值以外的不可序列化物
    expect(() => JSON.stringify(card)).not.toThrow();
  });

  it('同样的输入 → 逐字相同的卡（id 也是派生的，不含时间/随机）', () => {
    const samples = [sample('他推开门。'), sample('屋里很暗。', { para: '2' })];
    const list = choices(8);
    expect(JSON.stringify(buildStyleCard(samples, list))).toBe(
      JSON.stringify(buildStyleCard(samples, list)),
    );
  });

  it('defensive：非数组入参（脏数据）不抛，按空处理', () => {
    const card = buildStyleCard(
      undefined as unknown as StyleSample[],
      null as unknown as ChoiceEvent[],
    );
    expect(card).not.toBeNull();
    expect(card.ready).toBe(false);
    expect(card.choiceCount).toBe(0);
  });
});

describe('applyRuleEnabled · 面板唯一的写操作', () => {
  const base: StyleCard = buildStyleCard(
    [],
    ['ban', 'risk'].map((kind, i) => ({
      id: `s${i}`,
      workId: 'w1',
      kind: 'accept' as ChoiceKind,
      anchorRef: { docId: 'd1', paraId: `p${i}`, at: 1 },
      meta: { rule: { kind: kind as StyleRuleKind, text: `${kind} 规则` } },
    })),
  );

  it('命中规则 → 就地改 enabled，其余字段不变（不可变式更新）', () => {
    const next = applyRuleEnabled(base, 'rule:ban:1', false);
    expect(next).not.toBe(base);
    expect(next.rules[0]!.enabled).toBe(false);
    expect(base.rules[0]!.enabled).toBe(true); // 未就地变异原卡
    expect(next.ready).toBe(base.ready);
    expect(next.choiceCount).toBe(base.choiceCount);
  });

  it('找不到 ruleId → 原样返回（不静默改别的）', () => {
    expect(applyRuleEnabled(base, 'rule:nope:9', false)).toBe(base);
  });

  it('enabled 强制布尔化（脏值不会溜进卡里）', () => {
    const next = applyRuleEnabled(base, 'rule:ban:1', 0 as unknown as boolean);
    expect(next.rules[0]!.enabled).toBe(false);
  });
});