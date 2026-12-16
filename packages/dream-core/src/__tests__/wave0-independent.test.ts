/**
 * Wave 0 P0 · QA 独立复核探针（第二道防线）
 *
 * 独立性声明：不复用 wave0-p0.test.ts 的 fixture / 断言角度；自造 JSON 与事件种子。
 * 覆盖：
 *   I  来源诚实（parseProposalLoose 双向注入、逐选项、修复路径均不采信模型自报）
 *   J  字符串未闭合必须 ok:false，不得猜正文 / 回显密钥
 *   K  baseUrl 凭据的百分号编码绕过探针（单层识别 / 双重编码记录）
 *   L  seedToEvents 幂等哈希：审计字段不进哈希，但业务字段/scope 必须改变哈希
 */
import { describe, it, expect } from 'vitest';
import { parseProposalLoose, seedToEvents, seedHash } from '../proposal.js';
import { baseUrlCredentialHint, validateProvider } from '../providers.js';
import type { DreamScope, EventSeed } from '../types.js';
import type { Precondition } from '@novel/contracts';

describe('I · 来源诚实：注入值压过模型自报 origin（parseProposalLoose 路径）', () => {
  it('I1 自报 ai + 注入 template → 顶层与每个选项都被强制为 template', () => {
    const raw = JSON.stringify({
      narration: '模板内容',
      origin: 'ai', // 模型自报 ai，试图冒充真生成
      choices: [
        { id: 'c1', title: '甲', narration: 'n1', origin: 'ai', events: [] },
        { id: 'c2', title: '乙', narration: 'n2', origin: 'template', events: [] },
      ],
    });

    const out = parseProposalLoose(raw, 'template');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.proposal.origin).toBe('template');
    expect(out.proposal.choices.map((c) => c.origin)).toEqual(['template', 'template']);
  });

  it('I2 自报 template + 注入 ai → 顶层与选项都被强制为 ai（与开发者测试方向相反）', () => {
    const raw = JSON.stringify({
      narration: '模型内容',
      origin: 'template', // 模型自报 template，试图冒充降级提案
      choices: [{ id: 'c1', title: '甲', narration: 'n1', origin: 'template', events: [] }],
    });

    const out = parseProposalLoose(raw, 'ai');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.proposal.origin).toBe('ai');
    expect(out.proposal.choices[0]!.origin).toBe('ai');
  });

  it('I3 走 JSON 修复分支时 origin 仍由调用方注入（自报 ai / 尾逗号 / 注入 template）', () => {
    const raw = '{"narration":"修复路径","origin":"ai","choices":[],}';

    const out = parseProposalLoose(raw, 'template');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.repaired).toBe(true);
    expect(out.proposal.origin).toBe('template');
  });
});

describe('J · 字符串未闭合：宁可失败也不猜正文', () => {
  it('J1 narration 字符串未闭合 → ok:false 且不回显疑似密钥', () => {
    const out = parseProposalLoose('{"narration":"IV-UNFINISHED-SECRET', 'ai');
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.length).toBeGreaterThan(0);
      expect(out.error).not.toContain('IV-UNFINISHED-SECRET');
    }
  });

  it('J2 选项内字符串未闭合 → ok:false（不让半截选项混入提案）', () => {
    const out = parseProposalLoose('{"narration":"ok","choices":[{"title":"半截', 'ai');
    expect(out.ok).toBe(false);
  });

  it('J3 结尾是半个转义符 → ok:false（不输出半个字符）', () => {
    const out = parseProposalLoose('{"narration":"a\\', 'ai');
    expect(out.ok).toBe(false);
  });
});

describe('K · baseUrl 凭据的百分号编码绕过探针', () => {
  it('K1 单层编码的 key / api_key / 大小写变体仍被识别', () => {
    expect(baseUrlCredentialHint('https://api.x.test/v1?%6bey=sk-123')).toBe('key');
    expect(baseUrlCredentialHint('https://api.x.test/v1?%61pi_key=sk-123')).toBe('api_key');
    expect(baseUrlCredentialHint('https://api.x.test/v1?%4bey=sk-123')).toBe('Key');
  });

  it('K2 双重编码 %256bey 已被识别（CONCERN-2 修复：参数名二次解码后匹配）', () => {
    // searchParams 只解一层，key 到此处为字面量 "%6bey"，二次 decodeURIComponent 后命中 key 白名单。
    expect(baseUrlCredentialHint('https://api.x.test/v1?%256bey=sk-123')).toBe('key');
  });

  it('K3 validateProvider 对单层编码 key 同样硬拦截', () => {
    const draft = {
      id: 'encoded-key',
      name: 'Encoded',
      baseUrl: 'https://api.x.test/v1?%6bey=sk-123',
      protocol: 'openai-chat',
      models: [],
    };
    const r = validateProvider(draft);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.baseUrl).toContain('密钥');
  });

  it('K4 userinfo 优先命中且检测函数不回显凭据值', () => {
    const raw = 'https://user:IV-PASSWORD@api.x.test/v1?%6bey=IV-VALUE';
    const hint = baseUrlCredentialHint(raw);
    expect(hint).toBe('userinfo');
    expect(hint).not.toContain('IV-PASSWORD');
    expect(hint).not.toContain('IV-VALUE');
  });
});

describe('L · seedToEvents 幂等哈希：审计字段不进哈希，业务字段必须进哈希', () => {
  const scope: DreamScope = { projectId: 'iv-p', branchId: 'iv-b', timelineId: 'iv-t' };
  const seeds: EventSeed[] = [
    { id: 'iv-e1', entityId: 'door', entityType: 'item', attribute: 'locked', value: false, storyTime: 7 },
    { id: 'iv-e2', entityId: 'hero', entityType: 'character', attribute: 'location', value: '厅', storyTime: 8 },
  ];

  it('L1 多事件下不同 proposedBy + 不同 recordedAt 不改变任何一条 contentHash', () => {
    const a = seedToEvents(seeds, scope, {
      proposedBy: 'ai',
      now: () => '2020-01-01T00:00:00.000Z',
    });
    const b = seedToEvents(seeds, scope, {
      proposedBy: 'template',
      now: () => '2099-12-31T23:59:59.999Z',
    });

    expect(a.map((e) => e.contentHash)).toEqual(b.map((e) => e.contentHash));
  });

  it('L2 contentHash 与直接 seedHash 计算一致，证明审计字段未进入哈希基', () => {
    const evs = seedToEvents(seeds, scope, {
      proposedBy: '任意审计值',
      now: () => '2000-01-01T00:00:00.000Z',
    });
    evs.forEach((e, i) => expect(e.contentHash).toBe(seedHash(seeds[i]!, scope)));
  });

  it('L3 业务字段或 scope 变化必须改变哈希（防止常量哈希伪幂等）', () => {
    const base = seedToEvents(seeds, scope)[0]!.contentHash;
    const diffValue = seedToEvents([{ ...seeds[0]!, value: true }], scope)[0]!.contentHash;
    const diffTime = seedToEvents([{ ...seeds[0]!, storyTime: 99 }], scope)[0]!.contentHash;
    const diffAttr = seedToEvents([{ ...seeds[0]!, attribute: 'open' }], scope)[0]!.contentHash;
    const diffScope = seedToEvents(seeds, { ...scope, timelineId: 'iv-t2' })[0]!.contentHash;

    expect(diffValue).not.toBe(base);
    expect(diffTime).not.toBe(base);
    expect(diffAttr).not.toBe(base);
    expect(diffScope).not.toBe(base);
  });

  it('L4 recordedAt 逐事件由注入 clock 生成，非 epoch 且为合法 ISO', () => {
    let n = 0;
    const evs = seedToEvents(seeds, scope, { now: () => `2026-06-0${++n}T00:00:00.000Z` });

    expect(evs.map((e) => e.recordedAt)).toEqual([
      '2026-06-01T00:00:00.000Z',
      '2026-06-02T00:00:00.000Z',
    ]);
    for (const e of evs) {
      expect(e.recordedAt).not.toBe(new Date(0).toISOString());
      expect(Number.isNaN(Date.parse(e.recordedAt!))).toBe(false);
    }
  });

  it('L5 默认审计值：proposedBy=user / source=user / recordedAt 非 epoch / valid 为半开区间', () => {
    const evs = seedToEvents(seeds, scope);
    for (const e of evs) {
      expect(e.proposedBy).toBe('user');
      expect(e.source).toBe('user');
      expect(e.recordedAt).not.toBe(new Date(0).toISOString());
      expect(e.valid).toEqual({ from: e.storyTime, to: null });
      expect(e.causeEventIds).toEqual([]);
      expect(e.requires).toEqual([]);
    }
  });

  it('L6 显式 valid / requires / causeEventIds 不被默认值覆盖', () => {
    const requires: Precondition[] = [{ entityId: 'hero', attribute: 'alive', op: 'eq', value: true }];
    const seed: EventSeed = {
      ...seeds[0]!,
      valid: { from: 3, to: 11 },
      requires,
      causeEventIds: ['iv-e0'],
    };

    const e = seedToEvents([seed], scope)[0]!;
    expect(e.valid).toEqual({ from: 3, to: 11 });
    expect(e.requires).toEqual(requires);
    expect(e.causeEventIds).toEqual(['iv-e0']);
    expect(e.contentHash).toBe(seedHash(seed, scope));
  });
});
