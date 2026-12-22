import { describe, expect, it } from 'vitest';
import {
  DESC_DENSITY_HIGH_MIN,
  DESC_DENSITY_LOW_MAX,
  SAMPLE_MAX_CHARS,
  SENTENCE_LEN_LONG_MIN,
  SENTENCE_LEN_SHORT_MAX,
  averageSentenceLen,
  computeMetrics,
  countUserParas,
  descDensityBand,
  descMarkerDensity,
  detectPov,
  dialogueDensity,
  extractDialogue,
  pickSample,
  removeDialogue,
  sentenceLenBand,
  splitSentences,
  type StyleMetrics,
  type StyleSample,
} from '../index.js';

/** 造样本的小工具：默认 ai=false（用户自己写的段）。 */
function sample(text: string, extra: Partial<StyleSample> = {}): StyleSample {
  return { chapter: '第 1 章', para: '1', text, ...extra };
}

describe('stats · 句子切分', () => {
  it('按中英文句末标点切句，丢弃空句', () => {
    expect(splitSentences('他来了。她走了！你呢？…')).toEqual(['他来了', '她走了', '你呢']);
    expect(splitSentences('   ')).toEqual([]);
    expect(splitSentences('没有标点的一句话')).toEqual(['没有标点的一句话']);
  });

  it('平均句长按「有效字数」算（标点与空白不算字）', () => {
    // 「他把手插回口袋」7 个汉字（句末句号不计）→ 单句平均 7
    expect(averageSentenceLen('他把手插回口袋。')).toBe(7);
    expect(averageSentenceLen('雨停了。')).toBe(3);
    expect(averageSentenceLen('')).toBe(0);
    expect(averageSentenceLen('。。。')).toBe(0);
  });

  it('句长分档阈值：short < 15 ≤ mid ≤ 28 < long', () => {
    expect(SENTENCE_LEN_SHORT_MAX).toBe(15);
    expect(SENTENCE_LEN_LONG_MIN).toBe(28);
    expect(sentenceLenBand(0)).toBe('short');
    expect(sentenceLenBand(14.9)).toBe('short');
    expect(sentenceLenBand(15)).toBe('mid');
    expect(sentenceLenBand(28)).toBe('mid');
    expect(sentenceLenBand(28.1)).toBe('long');
    expect(sentenceLenBand(60)).toBe('long');
  });
});

describe('stats · 对白密度', () => {
  it('只统计成对引号内的字符；散落的开引号不猜', () => {
    expect(extractDialogue('他说：“走吧。”然后转身。')).toEqual(['走吧。']);
    expect(extractDialogue('他说：「走」她答：「好。」')).toEqual(['走', '好。']);
    // 只有开引号没有闭引号 → 不计对白
    expect(extractDialogue('他说：“没有闭引号')).toEqual([]);
  });

  it('对白密度 = 对白有效字符 / 全文有效字符（两位小数）', () => {
    // 全文去空白 = 13 个字符（他说：“走吧。”然后转身。），其中对白「走吧。」= 3 → 3/13 ≈ 0.23
    expect(dialogueDensity('他说：“走吧。”然后转身。')).toBe(0.23);
    expect(dialogueDensity('没有对白的一段叙述。')).toBe(0);
    expect(dialogueDensity('')).toBe(0);
  });

  it('removeDialogue 只留叙述部分（描写浓度用）', () => {
    expect(removeDialogue('他低声说：“别动。”然后缓缓退开。')).toBe('他低声说：然后缓缓退开。');
  });
});

describe('stats · 描写浓度', () => {
  it('是「每 100 个非对白有效字的标记词次数」，分档阈值确定', () => {
    expect(DESC_DENSITY_LOW_MAX).toBe(2);
    expect(DESC_DENSITY_HIGH_MIN).toBe(4.5);
    expect(descDensityBand(0)).toBe('low');
    expect(descDensityBand(1.99)).toBe('low');
    expect(descDensityBand(2)).toBe('mid');
    expect(descDensityBand(4.5)).toBe('mid');
    expect(descDensityBand(4.51)).toBe('high');
  });

  it('标记词密度是确定性数值（同一输入恒等）', () => {
    const text = '他缓缓地抬起手，轻轻地，仿佛像一片落叶。';
    const first = descMarkerDensity(text);
    expect(descMarkerDensity(text)).toBe(first);
    expect(first).toBeGreaterThan(0);
    // 纯对白里没有任何叙述 → 0（对白不参与描写浓度）
    expect(descMarkerDensity('“你好。”')).toBe(0);
  });
});

describe('stats · 视角', () => {
  it('按人称代词多数判定；代词全无 → 未定（不猜限知/全知）', () => {
    expect(detectPov('我推开门，我看着他。')).toBe('第一人称');
    expect(detectPov('他推开门，她抬头看他，他们都没说话。')).toBe('第三人称');
    expect(detectPov('你推开门，你们都没说话。')).toBe('第二人称');
    expect(detectPov('雨一直在下。')).toBe('未定');
    expect(detectPov('')).toBe('未定');
  });
});

describe('stats · computeMetrics 聚合', () => {
  it('没有可用段落 → null（调用方据此「不显假读数」）', () => {
    expect(computeMetrics([])).toBeNull();
    expect(computeMetrics([sample('   ')])).toBeNull();
  });

  it('多段按顺序拼接后统计，四项都真的算出来了', () => {
    const metrics = computeMetrics([
      sample('他推开门。屋里很暗。'),
      sample('“谁？”他问。', { para: '2' }),
    ]) as StyleMetrics;
    expect(metrics).not.toBeNull();
    expect(['short', 'mid', 'long']).toContain(metrics.sentenceLen);
    expect(['low', 'mid', 'high']).toContain(metrics.descDensity);
    expect(metrics.dialogueDensity).toBeGreaterThan(0);
    expect(metrics.pov).toBe('第三人称');
  });
});

describe('stats · 用户段与原文样例', () => {
  it('countUserParas 排除 ai 段与空段', () => {
    expect(
      countUserParas([
        sample('我写的第一段。'),
        sample('模型写的段。', { ai: true }),
        sample('我写的第二段。', { para: '3' }),
        sample('   '),
      ]),
    ).toBe(2);
  });

  it('pickSample 只取用户自己的段，排除 ai 段', () => {
    const picked = pickSample([
      sample('模型写的一段很长的文字'.repeat(20), { ai: true }),
      sample('我自己写的这一段。', { para: '7' }),
    ]);
    expect(picked).toBeDefined();
    expect(picked!.text).toBe('我自己写的这一段。');
    expect(picked!.para).toBe('7');
  });

  it('pickSample 按码点截断到 ≤80 字（不截半个 emoji）', () => {
    const long = '字'.repeat(200);
    const picked = pickSample([sample(long)]);
    expect(SAMPLE_MAX_CHARS).toBe(80);
    expect(Array.from(picked!.text).length).toBe(80);

    const emoji = '🙂'.repeat(120);
    const picked2 = pickSample([sample(emoji)]);
    expect(Array.from(picked2!.text).length).toBe(80);
    // 没有半个代理对
    expect(picked2!.text.includes('\uFFFD')).toBe(false);
    expect(picked2!.text.length).toBe(160); // 80 个 emoji = 160 个 UTF-16 code unit
  });

  it('全部是 ai 段 → pickSample 返回 undefined（不把模型的字摆在「这是你自己写的」位置）', () => {
    expect(pickSample([sample('模型写的。', { ai: true })])).toBeUndefined();
    expect(pickSample([])).toBeUndefined();
  });
});