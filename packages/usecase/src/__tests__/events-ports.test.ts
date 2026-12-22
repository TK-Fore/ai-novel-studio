import { describe, expect, it } from 'vitest';
import { MockAdapter } from '@novel/dream-core';
import {
  CHOICE_ID_BUCKET_MS,
  CHOICE_KINDS,
  deriveChoiceId,
  makeChoiceEvent,
  type ChoiceAnchor,
  type ChoiceEvent,
  type ModelPort,
  type StyleCardRepo,
} from '../index.js';

const anchor: ChoiceAnchor = { docId: 'd1', paraId: 'p1', at: 12 };

describe('选择事件：稳定派生 id', () => {
  it('同一决策（同 kind/同锚点/同 30s 桶）→ 逐字相同的 id（INSERT OR IGNORE 才兜得住幂等）', () => {
    const t = 1_700_000_000_000;
    const a = deriveChoiceId('accept', 'w1', anchor, t);
    const b = deriveChoiceId('accept', 'w1', anchor, t + 1000); // 同桶
    expect(a).toBe(b);
    expect(a.startsWith('ce_accept_')).toBe(true);
    expect(CHOICE_ID_BUCKET_MS).toBe(30_000);
  });

  it('换 kind / 换锚点 / 换时间桶 → 不同 id', () => {
    const t = 1_700_000_000_000;
    const base = deriveChoiceId('accept', 'w1', anchor, t);
    expect(deriveChoiceId('dismiss', 'w1', anchor, t)).not.toBe(base);
    expect(deriveChoiceId('accept', 'w2', anchor, t)).not.toBe(base);
    expect(deriveChoiceId('accept', 'w1', { ...anchor, at: 13 }, t)).not.toBe(base);
    expect(deriveChoiceId('accept', 'w1', { ...anchor, paraId: 'p2' }, t)).not.toBe(base);
    expect(deriveChoiceId('accept', 'w1', anchor, t + CHOICE_ID_BUCKET_MS)).not.toBe(base);
  });

  it('makeChoiceEvent 走同一条派生路径，且带全必填字段', () => {
    const t = 1_700_000_000_000;
    const e = makeChoiceEvent({ kind: 'edit', workId: 'w1', anchorRef: anchor, createdAt: t });
    expect(e.id).toBe(deriveChoiceId('edit', 'w1', anchor, t));
    expect(e).toMatchObject({ workId: 'w1', kind: 'edit', createdAt: t });
    expect(e.anchorRef).toEqual(anchor);
  });

  it('事件是纯数据：JSON 往返逐字相等（append-only 事件日志的前提）', () => {
    const e = makeChoiceEvent({
      kind: 'accept',
      workId: 'w1',
      anchorRef: anchor,
      createdAt: 1_700_000_000_000,
      meta: { rule: { kind: 'ban', text: '不要用成语' } },
    });
    expect(JSON.parse(JSON.stringify(e))).toEqual(e);
  });

  it('kind 白名单是 5 种（含本期新增的 edit）', () => {
    expect([...CHOICE_KINDS]).toEqual(['accept', 'cycle', 'dismiss', 'pick', 'edit']);
  });

  it('连续 5 次 cycle 用同一套派生 id 只会产生 1 个 id（幂等）', () => {
    const t = 1_700_000_000_000;
    const ids = new Set(
      Array.from({ length: 5 }, (_, i) =>
        makeChoiceEvent({ kind: 'cycle', workId: 'w1', anchorRef: anchor, createdAt: t + i * 100 }).id,
      ),
    );
    expect(ids.size).toBe(1);
  });
});

describe('端口形状：ModelPort 复用 dream-core 的 ModelAdapter', () => {
  it('MockAdapter（kind=mock）可以直接当 ModelPort 用（同一个 generate 形状）', async () => {
    const mock = new MockAdapter([
      {
        narration: '测试提案',
        choices: [],
        followUp: '',
        origin: 'template',
      },
    ]);
    const port: ModelPort = mock; // 编译期就证明形状兼容（kind=mock ⊆ byok|mock|server）
    expect(port.name).toBe('离线模板 DM');
    expect(port.kind).toBe('mock');
    expect(typeof port.generate).toBe('function');
    expect(typeof port.cancel).toBe('function');

    const tokens: string[] = [];
    const text = await port.generate(
      { messages: [{ role: 'user', content: 'hi' }] },
      { onToken: (d) => tokens.push(d) },
    );
    expect(typeof text).toBe('string');
    expect(text.length).toBeGreaterThan(0);
  });

  it('kind 允许 server（云端托管，不暴露密钥）—— 这是与 ModelAdapter 的唯一差异', async () => {
    const server: ModelPort = {
      name: '云端',
      kind: 'server',
      generate: async () => 'ok',
      cancel: () => {},
    };
    expect(server.kind).toBe('server');
    expect(await server.generate({ messages: [] })).toBe('ok');
  });
});

describe('端口形状：StyleCardRepo / DocReader 无 scope、全 Promise', () => {
  it('StyleCardRepo 的 getCard / setRuleEnabled 不带 scope 参数（本期 N 跨书累计）', async () => {
    const calls: string[] = [];
    const repo: StyleCardRepo = {
      async getCard() {
        calls.push('getCard');
        return {
          ok: true,
          card: {
            id: 'style-card:0:0',
            name: '我的文风卡',
            ready: false,
            choiceCount: 0,
            paraCount: 0,
            metrics: null,
            contrast: [],
            rules: [],
          },
        };
      },
      async setRuleEnabled(ruleId, enabled) {
        calls.push(`setRuleEnabled:${ruleId}:${String(enabled)}`);
        return { ok: false, code: 'not-found' } as const;
      },
      async recordChoice(e: ChoiceEvent) {
        calls.push(`recordChoice:${e.id}`);
      },
    };

    const read = await repo.getCard();
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.card.ready).toBe(false);
    expect(await repo.setRuleEnabled('rule:ban:1', false)).toEqual({ ok: false, code: 'not-found' });
    await repo.recordChoice(makeChoiceEvent({ kind: 'pick', workId: 'w', anchorRef: anchor }));
    expect(calls.length).toBe(3);
  });

  it('「读失败」是 ok:false 而不是 null 卡（null 卡这个状态在契约里不存在）', async () => {
    const repo: StyleCardRepo = {
      async getCard() {
        return { ok: false, code: 'read-failed', message: '存储读失败' };
      },
      async setRuleEnabled() {
        return { ok: false, code: 'write-failed' };
      },
      async recordChoice() {},
    };
    const read = await repo.getCard();
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.code).toBe('read-failed');
  });
});