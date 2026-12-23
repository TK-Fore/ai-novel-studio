/**
 * E3 用例层：continuation 的 P1 纯函数 + 四个用例（prepare / request / commit / recordChoice）。
 *
 * ⚠ 本文件在 `packages/usecase/src/**` 下 → 会被 `scripts/check-arch.mjs` 的 usecase-boundary 扫。
 * 所以：不 import 任何 node 内置、不写 DOM 全局标识符（假件都是纯对象）。
 *
 * 相对路径：同包内 `../continuation.js`（vitest 走 TS 源，写成 .js 与 moduleResolution: Bundler 对齐）。
 */
import { describe, expect, it } from 'vitest';
import {
  CONTINUATION_TEMPLATE_SINGLE,
  buildMultiParagraphRequest,
  commitContinuation,
  ghostMultiCandidates,
  multiParagraphSystemPrompt,
  parseParagraphs,
  prepareContinuation,
  recordChoice,
  requestContinuation,
  stylePromptLines,
} from '../continuation.js';
import { deriveChoiceId } from '../style/events.js';
import type { DocView, ModelPort, StyleCardRepo } from '../ports.js';
import type { ChoiceEvent } from '../style/types.js';

/* ======================= P1 纯函数 ======================= */

describe('stylePromptLines：写法约束两行', () => {
  it('空 / null / undefined → 空串（调用方据此保持 P0 逐字节一致）', () => {
    expect(stylePromptLines(null)).toBe('');
    expect(stylePromptLines(undefined)).toBe('');
    expect(stylePromptLines({})).toBe('');
  });

  it('意图 + 口吻 + 去 AI 味：拼成 `【写法】意图：…；口吻：…；去 AI 味：是`', () => {
    expect(stylePromptLines({ intent: '心理', tone: '更冷', deai: true })).toBe(
      '\n【写法】意图：心理；口吻：更冷；去 AI 味：是',
    );
  });

  it('只有意图时只有一段；去 AI 味 false 不写', () => {
    expect(stylePromptLines({ intent: '景物' })).toBe('\n【写法】意图：景物');
    expect(stylePromptLines({ intent: '景物', deai: false })).toBe('\n【写法】意图：景物');
  });

  it('自由指令单独一行，且截到 80 字（换行压成空格）', () => {
    const long = '甲'.repeat(120);
    const out = stylePromptLines({ extra: long });
    expect(out.startsWith('\n【要求】')).toBe(true);
    expect(out.length).toBe('\n【要求】'.length + 80);
    expect(stylePromptLines({ extra: '少\n比喻' })).toBe('\n【要求】少 比喻');
  });
});

describe('multiParagraphSystemPrompt / buildMultiParagraphRequest', () => {
  it('system 写明「用空行分成恰好 n 段」；n 夹到 2–3；非法值回落 2', () => {
    expect(multiParagraphSystemPrompt(2)).toContain('恰好 2 段');
    expect(multiParagraphSystemPrompt(3)).toContain('恰好 3 段');
    expect(multiParagraphSystemPrompt(9)).toContain('恰好 3 段');
    expect(multiParagraphSystemPrompt(1)).toContain('恰好 2 段');
    expect(multiParagraphSystemPrompt('x' as never)).toContain('恰好 2 段');
  });

  it('maxTokens = n * 420；temperature 0.9；无 style 时 user 就是上下文本身', () => {
    const r2 = buildMultiParagraphRequest('正文', 2);
    expect(r2.maxTokens).toBe(840);
    expect(buildMultiParagraphRequest('正文', 3).maxTokens).toBe(1260);
    expect(r2.temperature).toBe(0.9);
    expect(r2.messages[0]?.role).toBe('system');
    expect(r2.messages[1]?.content).toBe('正文');
  });

  it('越界 n 被夹；带 style 时 user = 上下文 + stylePromptLines', () => {
    expect(buildMultiParagraphRequest('甲', 99).maxTokens).toBe(1260);
    expect(buildMultiParagraphRequest('甲', 0).maxTokens).toBe(840);
    const r = buildMultiParagraphRequest('上下文', 2, { intent: '动作', tone: '更热' });
    expect(r.messages[1]?.content).toBe('上下文\n【写法】意图：动作；口吻：更热');
  });
});

describe('parseParagraphs：解析模型多段输出', () => {
  it('按空行切、去编号、取前 n 段', () => {
    const text = '1. 第一句。\n\n2. 第二句。\n\n3. 第三句。';
    expect(parseParagraphs(text, 2)).toEqual(['第一句。', '第二句。']);
    expect(parseParagraphs(text, 3)).toEqual(['第一句。', '第二句。', '第三句。']);
  });

  it('单换行（没有空行）退化：每行一段', () => {
    expect(parseParagraphs('甲。\n乙。\n丙。', 2)).toEqual(['甲。', '乙。']);
  });

  it('去首尾引号与「第 N 段：」/「方案 N：」前缀', () => {
    expect(parseParagraphs('第 1 段：「雨停了。」\n\n方案 2：他回过头。', 2)).toEqual(['雨停了。', '他回过头。']);
  });

  it('元信息行（【写法】/【要求】/意图：…）整段丢弃', () => {
    const text = '【写法】意图：心理\n\n雨停了。\n\n意图：动作\n\n他回过头。';
    expect(parseParagraphs(text, 2)).toEqual(['雨停了。', '他回过头。']);
  });

  it('不足 n 段按实际返回；全空 / 空白 → []', () => {
    expect(parseParagraphs('只有一段。', 3)).toEqual(['只有一段。']);
    expect(parseParagraphs('', 2)).toEqual([]);
    expect(parseParagraphs('  \n\n \n', 2)).toEqual([]);
  });

  it('段内换行并成空格、多空白压缩；超过 n 段的丢弃', () => {
    expect(parseParagraphs('他推开门，\n冷气扑面而来。\n\n门外有脚步声。', 2)).toEqual([
      '他推开门， 冷气扑面而来。',
      '门外有脚步声。',
    ]);
    expect(parseParagraphs('甲。\n\n乙。\n\n丙。', 2)).toEqual(['甲。', '乙。']);
  });

  it('「第 N 段」这类无冒号的编号也会被剥（P1 既有口径；正文里写「第二段。」也会被剥 → 已知取舍）', () => {
    expect(parseParagraphs('第二段。', 2)).toEqual(['。']);
  });
});

describe('ghostMultiCandidates：离线多段草稿池', () => {
  it('返回 2 个方案，每方案 n 段、互不相同、每段非空', () => {
    const two = ghostMultiCandidates('原文', 2);
    expect(two).toHaveLength(2);
    expect(two[0]).toHaveLength(2);
    expect(two[1]).toHaveLength(2);
    expect(two[0]).not.toEqual(two[1]);
    for (const p of [...(two[0] ?? []), ...(two[1] ?? [])]) expect(p.length).toBeGreaterThan(0);
  });

  it('n=3 各 3 段；n 越界夹到 2–3', () => {
    expect(ghostMultiCandidates('原文', 3).map((a) => a.length)).toEqual([3, 3]);
    expect(ghostMultiCandidates('原文', 9).map((a) => a.length)).toEqual([3, 3]);
    expect(ghostMultiCandidates('原文', 1).map((a) => a.length)).toEqual([2, 2]);
  });
});

/* ======================= 用例 1：prepareContinuation ======================= */

function doc(paras: Array<{ id: string; text: string; ai?: boolean }>): DocView {
  return { id: 'd1', title: '第 1 章', paras: paras.map((p) => ({ id: p.id, text: p.text, ai: !!p.ai })) };
}

describe('prepareContinuation：读 DocView → resolveAnchor', () => {
  it('段尾（at 缺省）→ ok，at = 段长、before 原文、context 含本段前文', async () => {
    const d = doc([{ id: 'p1', text: '他推开门。' }, { id: 'p2', text: '冷气扑面而来。' }]);
    const r = await prepareContinuation({ docId: 'd1', paraId: 'p2' }, { getDoc: () => d });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.at).toBe('冷气扑面而来。'.length);
    expect(r.before).toBe('冷气扑面而来。');
    expect(r.context).toBe('他推开门。\n冷气扑面而来。');
    expect(r.n).toBe(2);
  });

  it('getDoc 返回 null → no-doc；段落 id 不存在 → no-para', async () => {
    expect(await prepareContinuation({ docId: 'x', paraId: 'p1' }, { getDoc: () => null })).toEqual({
      ok: false,
      code: 'no-doc',
    });
    const d = doc([{ id: 'p1', text: '甲。' }]);
    expect(await prepareContinuation({ docId: 'd1', paraId: 'zz' }, { getDoc: () => d })).toEqual({
      ok: false,
      code: 'no-para',
    });
  });

  it('空段且没有前文 → need-first-line；非空段 at=0 → at-start', async () => {
    const d1 = doc([{ id: 'p1', text: '' }]);
    expect(await prepareContinuation({ docId: 'd1', paraId: 'p1' }, { getDoc: () => d1 })).toEqual({
      ok: false,
      code: 'need-first-line',
    });
    const d2 = doc([{ id: 'p1', text: '他推开门。' }]);
    expect(await prepareContinuation({ docId: 'd1', paraId: 'p1', at: 0 }, { getDoc: () => d2 })).toEqual({
      ok: false,
      code: 'at-start',
    });
  });

  it('prevTexts 只取锚点之前的非空段、近→远最多 4 段（空段跳过）', async () => {
    const d = doc([
      { id: 'p1', text: '一。' },
      { id: 'p2', text: '  ' },
      { id: 'p3', text: '三。' },
      { id: 'p4', text: '四。' },
      { id: 'p5', text: '五。' },
      { id: 'p6', text: '六。' },
      { id: 'p7', text: '' }, // 空段：靠前文补上下文
    ]);
    const r = await prepareContinuation({ docId: 'd1', paraId: 'p7' }, { getDoc: () => d });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.at).toBe(0);
    // 只看最近 4 段（六、五、四、三），「一。」被 PREV_LIMIT=4 挡在外面
    expect(r.context).toBe('三。\n四。\n五。\n六。');
  });

  it('at 传数值 → 用它做写入点（段中续写）；n 夹到 2..3，缺省 2', async () => {
    const d = doc([{ id: 'p1', text: '他推开门，冷气扑面而来。' }]);
    const r = await prepareContinuation({ docId: 'd1', paraId: 'p1', at: 5, n: 9 }, { getDoc: () => d });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.at).toBe(5);
    expect(r.context).toBe('他推开门，');
    expect(r.n).toBe(3);
    const r2 = await prepareContinuation({ docId: 'd1', paraId: 'p1', n: 1 }, { getDoc: () => d });
    expect(r2.ok && r2.n).toBe(2); // 本用例按多段设计：n===1 也夹成 2
  });

  it('异步 getDoc（Promise）同样可用', async () => {
    const d = doc([{ id: 'p1', text: '甲。' }]);
    const r = await prepareContinuation({ docId: 'd1', paraId: 'p1' }, { getDoc: async () => d });
    expect(r.ok).toBe(true);
  });
});

/* ======================= 用例 2：requestContinuation ======================= */

function fakeModel(impl: (req: unknown, opts?: unknown) => Promise<string>): ModelPort & { calls: number } {
  const m = {
    name: '假模型',
    kind: 'mock' as const,
    calls: 0,
    cancel() {},
    generate(req: unknown, opts?: unknown) {
      m.calls += 1;
      return impl(req, opts);
    },
  };
  return m as unknown as ModelPort & { calls: number };
}

describe('requestContinuation：模型优先 / 模板兜底', () => {
  it('无模型 → template，恒满足 text === paras.join("\\n\\n") 且 paras.length >= 1', async () => {
    const r = await requestContinuation({ context: '上文' }, {});
    expect(r.source).toBe('template');
    expect(r.paras.length).toBeGreaterThanOrEqual(1);
    expect(r.text).toBe(r.paras.join('\n\n'));
    expect(r.paras).toHaveLength(2);
  });

  it('无模型 n=1 → 固定单段模板（写死、可测）', async () => {
    const r = await requestContinuation({ context: '上文', n: 1 }, {});
    expect(r.source).toBe('template');
    expect(r.paras).toEqual([CONTINUATION_TEMPLATE_SINGLE]);
    expect(r.text).toBe(CONTINUATION_TEMPLATE_SINGLE);
  });

  it('模型成功（n=2）→ source=model，paras 按空行切成 n 段，text 用空行拼回', async () => {
    const model = fakeModel(async () => '1. 甲段。\n\n2. 乙段。');
    const r = await requestContinuation({ context: '上文', n: 2 }, { model });
    expect(r.source).toBe('model');
    expect(r.paras).toEqual(['甲段。', '乙段。']);
    expect(r.text).toBe('甲段。\n\n乙段。');
    expect(model.calls).toBe(1);
  });

  it('n=1 且模型成功 → cleanContinuation 清洗（去换行/引号）成单段', async () => {
    const model = fakeModel(async () => '「他回过头来。」');
    const r = await requestContinuation({ context: '上文', n: 1 }, { model });
    expect(r.source).toBe('model');
    expect(r.paras).toEqual(['他回过头来。']);
    expect(r.text).toBe('他回过头来。');
  });

  it('onToken / signal 只透传给模型（不传给模板路径）', async () => {
    const seen: string[] = [];
    const deltas: string[] = [];
    const model = fakeModel(async (_req, opts) => {
      const o = opts as { onToken?: (d: string) => void; signal?: AbortSignal };
      seen.push(typeof o?.onToken);
      if (o?.onToken) o.onToken('甲');
      if (o?.onToken) o.onToken('乙');
      return '甲乙\n\n丙丁';
    });
    const ctrl = new AbortController();
    const r = await requestContinuation(
      { context: '上文', n: 2 },
      { model, onToken: (d) => deltas.push(d), signal: ctrl.signal },
    );
    expect(seen).toEqual(['function']);
    expect(deltas).toEqual(['甲', '乙']);
    expect(r.source).toBe('model');
    // 无模型时不报错、也没人收 token
    const t = await requestContinuation({ context: '上文', n: 2 }, { onToken: (d) => deltas.push(d) });
    expect(t.source).toBe('template');
  });

  it('模型抛普通错 → 回退模板（不向上抛）', async () => {
    const model = fakeModel(async () => {
      throw new Error('网络挂了');
    });
    const r = await requestContinuation({ context: '上文', n: 2 }, { model });
    expect(r.source).toBe('template');
    expect(r.paras).toEqual(ghostMultiCandidates('上文', 2)[0]);
  });

  it('AbortError 直接向上抛（取消不是失败，不兜成模板）', async () => {
    const model = fakeModel(async () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    });
    await expect(requestContinuation({ context: '上文', n: 2 }, { model })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('模型返回垃圾（清洗后为空）→ 按失败回退模板', async () => {
    const model = fakeModel(async () => '   \n\n  ');
    const r = await requestContinuation({ context: '上文', n: 2 }, { model });
    expect(r.source).toBe('template');
    expect(r.paras.length).toBeGreaterThanOrEqual(1);
    const model1 = fakeModel(async () => '""');
    const r1 = await requestContinuation({ context: '上文', n: 1 }, { model: model1 });
    expect(r1.source).toBe('template');
    expect(r1.paras).toEqual([CONTINUATION_TEMPLATE_SINGLE]);
  });

  it('usedCard 原样回传（无则 null；给 name 也只回 {id}）', async () => {
    const none = await requestContinuation({ context: '上文' }, {});
    expect(none.usedCard).toBeNull();
    const withCard = await requestContinuation(
      { context: '上文', usedCard: { id: 'style-card:8:3', name: '我的文风卡' } },
      {},
    );
    expect(withCard.usedCard).toEqual({ id: 'style-card:8:3' });
  });

  it('n 缺省 2；n 越界夹到 2–3（模板路径也是 n 段）', async () => {
    const a = await requestContinuation({ context: '上文' }, {});
    expect(a.paras).toHaveLength(2);
    const b = await requestContinuation({ context: '上文', n: 99 }, {});
    expect(b.paras).toHaveLength(3);
  });
});

/* ======================= 用例 3：commitContinuation ======================= */

function fakeWriter(res: { ok: true; snapshotId: string } | { ok: false; code: 'stale' | 'no-doc' }) {
  const calls: Array<{ docId: string; paraId: string; before: string; next: string }> = [];
  return {
    calls,
    async replaceParaText(docId: string, paraId: string, before: string, next: string) {
      calls.push({ docId, paraId, before, next });
      return res;
    },
  };
}

describe('commitContinuation：只增不改 + CAS 交给 DocWriter', () => {
  it('ok：透传 snapshotId；writer 收到的 next 就是 applyContinuation 的结果（原文逐字保留）', async () => {
    const d = doc([{ id: 'p1', text: '他推开门，冷气扑面而来。' }]);
    const w = fakeWriter({ ok: true, snapshotId: 'snap-1' });
    const r = await commitContinuation(
      { docId: 'd1', paraId: 'p1', at: 5, cand: '抬头看了一眼。' },
      { getDoc: () => d, writer: w },
    );
    expect(r).toEqual({ ok: true, snapshotId: 'snap-1' });
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0]).toEqual({
      docId: 'd1',
      paraId: 'p1',
      before: '他推开门，冷气扑面而来。',
      next: '他推开门，抬头看了一眼。冷气扑面而来。',
    });
  });

  it('stale 透传（CAS 失败，绝不按位置硬写）', async () => {
    const d = doc([{ id: 'p1', text: '原文。' }]);
    const r = await commitContinuation(
      { docId: 'd1', paraId: 'p1', at: 3, cand: '续。' },
      { getDoc: () => d, writer: fakeWriter({ ok: false, code: 'stale' }) },
    );
    expect(r).toEqual({ ok: false, code: 'stale' });
  });

  it('no-doc（doc 不存在）/ no-before（段不存在）/ no-writer（没给 writer）', async () => {
    expect(
      await commitContinuation({ docId: 'x', paraId: 'p1', at: 0, cand: '甲' }, { getDoc: () => null }),
    ).toEqual({ ok: false, code: 'no-doc' });
    const d = doc([{ id: 'p1', text: '甲。' }]);
    expect(
      await commitContinuation({ docId: 'd1', paraId: 'zz', at: 0, cand: '乙' }, { getDoc: () => d }),
    ).toEqual({ ok: false, code: 'no-before' });
    expect(
      await commitContinuation({ docId: 'd1', paraId: 'p1', at: 2, cand: '乙' }, { getDoc: () => d }),
    ).toEqual({ ok: false, code: 'no-writer' });
  });

  it('段尾（at = 段长）：只在后面追加，前面逐字不动', async () => {
    const before = '他推开门，冷气扑面而来。';
    const d = doc([{ id: 'p1', text: before }]);
    const w = fakeWriter({ ok: true, snapshotId: 's' });
    await commitContinuation({ docId: 'd1', paraId: 'p1', at: before.length, cand: '他愣在原地。' }, { getDoc: () => d, writer: w });
    const next = w.calls[0]?.next ?? '';
    expect(next.startsWith(before)).toBe(true);
    expect(next).toBe(before + '他愣在原地。');
  });
});

/* ======================= 用例 4：recordChoice ======================= */

function fakeRepo(opts: { throws?: boolean } = {}) {
  const events: ChoiceEvent[] = [];
  const repo: StyleCardRepo = {
    async getCard() {
      return { ok: false, code: 'not-found' };
    },
    async setRuleEnabled() {
      return { ok: false, code: 'not-found' };
    },
    async recordChoice(ev) {
      if (opts.throws) throw new Error('quota');
      events.push(ev);
    },
  };
  return { repo, events };
}

describe('recordChoice：派生 id + 记账失败不阻塞', () => {
  const anchor = { docId: 'd1', paraId: 'p1', at: 12 };
  const base = { kind: 'accept' as const, workId: 'w1', anchorRef: anchor, createdAt: 1_700_000_000_000 };

  it('写进 repo 的事件 id 与 deriveChoiceId 逐字相同（派生幂等，不是随机 uid）', async () => {
    const { repo, events } = fakeRepo();
    const r = await recordChoice(base, { styleCard: repo });
    expect(r).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]?.id).toBe(deriveChoiceId('accept', 'w1', anchor, 1_700_000_000_000));
    expect(events[0]?.anchorRef).toEqual(anchor);
  });

  it('同一决策（同 kind/锚点/时间桶）写两次 → id 逐字相同（落库侧 INSERT OR IGNORE 才兜得住）', async () => {
    const { repo, events } = fakeRepo();
    await recordChoice(base, { styleCard: repo });
    await recordChoice({ ...base, createdAt: base.createdAt + 1000 }, { styleCard: repo });
    expect(events).toHaveLength(2);
    expect(events[0]?.id).toBe(events[1]?.id);
  });

  it('无 repo → { ok: false }（没得记，但不抛）', async () => {
    expect(await recordChoice(base, {})).toEqual({ ok: false });
    expect(await recordChoice(base, { styleCard: null })).toEqual({ ok: false });
  });

  it('repo 抛错 → 吞掉并 { ok: false }（记账失败不打断交互）', async () => {
    const { repo } = fakeRepo({ throws: true });
    expect(await recordChoice(base, { styleCard: repo })).toEqual({ ok: false });
  });

  it('meta 原样带进事件（如「记进卡」的 rule）', async () => {
    const { repo, events } = fakeRepo();
    await recordChoice(
      { ...base, kind: 'pick', meta: { rule: { kind: 'ban', text: '不要用成语' } } },
      { styleCard: repo },
    );
    expect(events[0]?.kind).toBe('pick');
    expect(events[0]?.meta?.rule).toEqual({ kind: 'ban', text: '不要用成语' });
  });
});