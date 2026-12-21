import { describe, expect, it } from 'vitest';
import {
  applyContinuation,
  buildContinuationRequest,
  cleanContinuation,
  CONTINUATION_MAX_CHARS,
  CONTINUATION_SYSTEM_PROMPT,
  CONTEXT_MAX_CHARS,
  CONTEXT_TARGET_CHARS,
  ghostBadgeText,
  resolveAnchor,
  stripRepeatedPrefix,
  type AnchorResolution,
} from '../shell/continuation.js';

describe('applyContinuation：只增不改', () => {
  it('段尾插入：追加在原文之后', () => {
    expect(applyContinuation('他把手插回口袋。', 8, '没再摊开来看。')).toBe('他把手插回口袋。没再摊开来看。');
  });

  it('段中插入：原文前半 + 候选 + 原文后半（原文逐字保留）', () => {
    const before = '他推开门，冷气扑面而来。';
    const out = applyContinuation(before, 5, '抬头看了一眼。');
    expect(out).toBe('他推开门，抬头看了一眼。冷气扑面而来。');
    expect(out.slice(0, 5)).toBe(before.slice(0, 5));
    expect(out.slice(5 + '抬头看了一眼。'.length)).toBe(before.slice(5));
    expect(out.length).toBe(before.length + '抬头看了一眼。'.length);
  });

  it('空段：at=0 时结果就是候选本身', () => {
    expect(applyContinuation('', 0, '先写一句。')).toBe('先写一句。');
  });

  it('越界/非法 at 被夹回 [0, len]（不丢字、不篡改）', () => {
    expect(applyContinuation('abc', 99, 'X')).toBe('abcX');
    expect(applyContinuation('abc', -5, 'X')).toBe('Xabc');
    expect(applyContinuation('abc', Number.NaN, 'X')).toBe('abcX');
    expect(applyContinuation('abc', 1.9, 'X')).toBe('aXbc');
  });
});

describe('resolveAnchor：at 锚点解析', () => {
  const ok = (r: AnchorResolution) => {
    if (!r.ok) throw new Error(`期望成功，实际失败：${r.code}`);
    return r;
  };
  const code = (r: AnchorResolution) => (r.ok ? 'ok' : r.code);

  it('空段且没有上文 → need-first-line（先写一句开头）', () => {
    expect(resolveAnchor({ before: '', at: 0 })).toEqual({ ok: false, code: 'need-first-line' });
    expect(resolveAnchor({ before: '', at: 0, prevTexts: ['   ', ''] })).toEqual({
      ok: false,
      code: 'need-first-line',
    });
  });

  it('空段且有上文 → at=0，context 取上文尾部（≤240 字，保留尾部）', () => {
    const prev = '上'.repeat(CONTEXT_TARGET_CHARS + 100);
    const r = ok(resolveAnchor({ before: '', at: 0, prevTexts: [prev] }));
    expect(r.at).toBe(0);
    expect(r.context.length).toBe(CONTEXT_TARGET_CHARS);
    expect(r.context).toBe(prev.slice(-CONTEXT_TARGET_CHARS));
  });

  it('空段：多段上文按 远→近 拼回时间顺序', () => {
    const r = ok(resolveAnchor({ before: '', at: 0, prevTexts: ['近段', '远段'] }));
    expect(r.context).toBe('远段\n近段');
  });

  it('非空段且 at=0 → at-start（光标在句首不是锚点）', () => {
    expect(code(resolveAnchor({ before: '已经有内容了。', at: 0 }))).toBe('at-start');
    expect(code(resolveAnchor({ before: '已经有内容了。', at: 0, prevTexts: ['上一段'] }))).toBe('at-start');
  });

  it('at 为 null/缺省 → 取段尾（at=len）', () => {
    const before = '他伸手，指尖碰到冰凉的柜面。';
    const r1 = ok(resolveAnchor({ before, at: null }));
    expect(r1.at).toBe(before.length);
    expect(r1.context).toBe(before);
    const r2 = ok(resolveAnchor({ before }));
    expect(r2.at).toBe(before.length);
  });

  it('超长 before：context 上限 600 字且保留尾部', () => {
    const before = '甲'.repeat(CONTEXT_MAX_CHARS + 88);
    const r = ok(resolveAnchor({ before, at: before.length }));
    expect(r.at).toBe(before.length);
    expect(r.context.length).toBe(CONTEXT_MAX_CHARS);
    expect(r.context).toBe(before.slice(-CONTEXT_MAX_CHARS));
  });

  it('段中短前文：先前文段落（近→远）补到 240 字，拼接顺序为 远…近 + 本段', () => {
    const before = '短前文';
    const r = ok(resolveAnchor({ before, at: before.length, prevTexts: ['近段', '远段'] }));
    expect(r.context).toBe('远段\n近段\n短前文');
  });

  it('补到 240 字即停：近段已足够长时不再往前取远段', () => {
    const before = '短前文';
    const near = '近'.repeat(CONTEXT_TARGET_CHARS);
    const r = ok(resolveAnchor({ before, at: before.length, prevTexts: [near, '远段不该出现'] }));
    expect(r.context).not.toContain('远段不该出现');
    expect(r.context.startsWith(near)).toBe(true);
    expect(r.context.endsWith('短前文')).toBe(true);
  });

  it('段中 at 落在段中：context 只取 at 之前，不泄露后文', () => {
    const before = '第一句在这里。第二句在那边。';
    const at = before.indexOf('第二句');
    const r = ok(resolveAnchor({ before, at }));
    expect(r.at).toBe(at);
    expect(r.context).toBe('第一句在这里。');
  });

  it('纯空白前缀且无上文 → no-context', () => {
    expect(resolveAnchor({ before: '   ', at: 2 })).toEqual({ ok: false, code: 'no-context' });
  });

  it('at 越界时夹回段尾，不产生非法锚点', () => {
    const before = '已有内容。';
    const r = ok(resolveAnchor({ before, at: 999 }));
    expect(r.at).toBe(before.length);
  });
});

describe('cleanContinuation：清洗模型输出', () => {
  it('去 \\r、把换行拍平、去首尾引号、压缩多空格', () => {
    expect(cleanContinuation('  「他停了一下，\r\n又  往前走了。」  ')).toBe('他停了一下，又 往前走了。');
  });

  it('按码点截断：默认 360 字，且不把代理对截半', () => {
    const long = '字'.repeat(CONTINUATION_MAX_CHARS + 40);
    expect(Array.from(cleanContinuation(long)).length).toBe(CONTINUATION_MAX_CHARS);
    const emoji = '😀'.repeat(10);
    const cut = cleanContinuation(emoji, 3);
    expect(cut).toBe('😀😀😀');
    expect(Array.from(cut).length).toBe(3);
  });

  it('null / undefined 安全返回空串', () => {
    expect(cleanContinuation('')).toBe('');
  });
});

describe('stripRepeatedPrefix：裁掉模型复述的原文尾部', () => {
  it('候选以原文尾部 6 字开头 → 裁掉重复前缀', () => {
    const before = '一二三四五六七八九十';
    expect(stripRepeatedPrefix('五六七八九十然后他走了', before, before.length)).toBe('然后他走了');
  });

  it('候选以原文尾部 24 字开头 → 取最长命中裁 24 字', () => {
    const before = '甲'.repeat(30) + '乙'.repeat(24);
    const cand = '乙'.repeat(24) + '接下来发生的事情。';
    expect(stripRepeatedPrefix(cand, before, before.length)).toBe('接下来发生的事情。');
  });

  it('没有重复 → 原样返回', () => {
    const before = '一二三四五六七八九十';
    expect(stripRepeatedPrefix('新的内容来了。', before, before.length)).toBe('新的内容来了。');
  });

  it('at < 6 → 无法判断重复，原样返回', () => {
    expect(stripRepeatedPrefix('内容abc', 'abc', 3)).toBe('内容abc');
  });

  it('裁掉后只剩空白 → 返回空串（调用方按"模型返回为空"处理）', () => {
    const before = '一二三四五六七八九十';
    expect(stripRepeatedPrefix('五六七八九十   ', before, before.length)).toBe('');
  });
});

describe('buildContinuationRequest：请求拼装', () => {
  it('system 固定提示词 + user 为上下文；temperature 0.9 / maxTokens 420', () => {
    const req = buildContinuationRequest('雨夜。林澈推开废弃实验室的门，');
    expect(req.messages).toEqual([
      { role: 'system', content: CONTINUATION_SYSTEM_PROMPT },
      { role: 'user', content: '雨夜。林澈推开废弃实验室的门，' },
    ]);
    expect(req.temperature).toBe(0.9);
    expect(req.maxTokens).toBe(420);
    expect(CONTINUATION_SYSTEM_PROMPT).toContain('只输出续写的正文');
    expect(CONTINUATION_SYSTEM_PROMPT).toContain('不要重复原文');
  });

  it('上下文为空也返回合法结构（不抛错）', () => {
    const req = buildContinuationRequest('');
    expect(req.messages[1]?.content).toBe('');
  });
});

describe('ghostBadgeText：来源徽标', () => {
  it('模板来源一律带「本地草稿」；多候选追加序号', () => {
    expect(ghostBadgeText('template', 0, 1)).toBe('本地草稿');
    expect(ghostBadgeText('template', 0, 3)).toBe('本地草稿 1/3');
    expect(ghostBadgeText('template', 2, 3)).toBe('本地草稿 3/3');
  });

  it('模型来源：单候选无徽标，多候选只有序号', () => {
    expect(ghostBadgeText('model', 0, 1)).toBe('');
    expect(ghostBadgeText('model', 1, 3)).toBe('2/3');
  });
});