import { describe, it, expect } from 'vitest';
import { assembleContext } from '../context-assembler.js';
import { extractJson, extractPartialNarration, parseProposal, seedToEvents, summarizeSnapshot } from '../proposal.js';
import type { AssembleInput, DreamTurn } from '../types.js';
import type { WorldSnapshotAt } from '@novel/contracts';

const emptySnap = (): WorldSnapshotAt => ({
  branchId: 'main', timelineId: 'T1', at: 12,
  characters: [], items: [], locations: [], factions: [], rules: [], activePlots: [],
});

const tone = { genre: '近未来科幻', theme: '悬疑', style: '冷峻', protagonist: '林澈', raw: ' sci-fi ' };
const turns: DreamTurn[] = [
  { id: 't1', speaker: 'user', origin: 'user', text: '让林澈进实验室', at: new Date(0).toISOString() },
  { id: 't2', speaker: 'dm', origin: 'template', text: '门后有把钥匙', at: new Date(0).toISOString() },
];

describe('ContextAssembler', () => {
  it('纯函数：相同输入产出完全相同消息', () => {
    const input: AssembleInput = {
      tone, snapshot: emptySnap(), recentTurns: turns,
      branchId: 'main', timelineId: 'T1', at: 12,
    };
    expect(assembleContext(input)).toEqual(assembleContext(input));
  });

  it('把基调、确定性快照、对话历史都装入提示', () => {
    const msg = assembleContext({
      tone, snapshot: emptySnap(), recentTurns: turns,
      branchId: 'main', timelineId: 'T1', at: 12,
    });
    expect(msg).toHaveLength(2);
    expect(msg[0]!.role).toBe('system');
    expect(msg[1]!.content).toContain('近未来科幻');
    expect(msg[1]!.content).toContain('让林澈进实验室');
    expect(msg[1]!.content).toContain('第 12 刻');
  });

  it('summarizeSnapshot 折叠六组状态为可读文本', () => {
    const snap = emptySnap();
    snap.items.push({
      id: 'e1', projectId: 'p', branchId: 'main', timelineId: 'T1',
      entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche',
      valid: { from: 12, to: null }, sourceEventId: 'e1', storyTime: 12, contentHash: 'h',
    });
    expect(summarizeSnapshot(snap)).toContain('key.owner="linche"');
    expect(summarizeSnapshot(emptySnap())).toContain('尚无已落库事实');
  });

  it('已登记实体名录装入提示（entityId + 类型 + 人话名称），并约束只能使用这些 entityId', () => {
    const msg = assembleContext({
      tone, snapshot: emptySnap(), recentTurns: turns,
      branchId: 'main', timelineId: 'T1', at: 12,
      entities: [
        { entityId: 'linche', entityType: 'character', label: '林澈，主角' },
        { entityId: 'key', entityType: 'item' },
      ],
    });
    expect(msg[1]!.content).toContain('linche（character）：林澈，主角');
    expect(msg[1]!.content).toContain('key（item）');
    expect(msg[0]!.content).toContain('只能从【已登记实体】里选');
    expect(msg[0]!.content).toMatch(/2–4 句/);
    expect(msg[0]!.content).toContain('禁止写 key=value');
  });

  it('没有实体名录时显式写（无），不把 undefined 塞进提示', () => {
    const msg = assembleContext({ tone, snapshot: emptySnap(), recentTurns: [], branchId: 'main', timelineId: 'T1', at: 12 });
    expect(msg[1]!.content).toContain('（无）');
    expect(msg[1]!.content).not.toContain('undefined');
  });
});

describe('extractPartialNarration（流式只显示正文，不显示原始 JSON）', () => {
  it('完整字段 → 取到整段正文', () => {
    expect(extractPartialNarration('{"narration":"雨夜，门开了。","choices":[]}')).toBe('雨夜，门开了。');
  });

  it('流式到一半（字符串未闭合）→ 只返回已到达的正文', () => {
    expect(extractPartialNarration('{"narration":"雨夜，门')).toBe('雨夜，门');
  });

  it('转义序列：\\n、\\"、\\uXXXX 正确还原；末尾不完整转义不输出半个字符', () => {
    expect(extractPartialNarration('{"narration":"他说\\"走\\"\\n门外\\u6709人')).toBe('他说"走"\n门外有人');
    expect(extractPartialNarration('{"narration":"灯灭\\')).toBe('灯灭');
    expect(extractPartialNarration('{"narration":"灯灭\\u26')).toBe('灯灭');
  });

  it('字段未到时返回空串；非 JSON 文本不误取；仅含其他字段的 JSON 返回空串', () => {
    expect(extractPartialNarration('')).toBe('');
    expect(extractPartialNarration('{"choices":[')).toBe('');
    expect(extractPartialNarration('纯文本没有字段')).toBe('');
  });

  it('与 parseProposal 一致：同一段 JSON 的 narration 完全一致', () => {
    const raw = JSON.stringify({ narration: '冷气扑面，展柜里躺着一枚钥匙。\n「你终于来了。」', choices: [] });
    const p = parseProposal(raw);
    expect(extractPartialNarration(raw)).toBe(p.narration);
  });
});

describe('提案解析与事件补全', () => {
  it('extractJson 容忍 markdown 代码块', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toBe('{"a":1}');
  });

  it('parseProposal 容错缺字段并保留 consequences', () => {
    const p = parseProposal('{"narration":"n","choices":[{"title":"选A","consequences":["会写入钥匙归属"],"events":[{"id":"e1","entityId":"key","entityType":"item","attribute":"owner","value":"linche","storyTime":12}]}],"followUp":"?"}');
    expect(p.choices[0]!.id).toBe('choice-1');
    expect(p.choices[0]!.consequences).toEqual(['会写入钥匙归属']);
    expect(p.origin).toBe('ai');
  });

  it('seedToEvents 注入 scope/source，且 hash 稳定可幂等', () => {
    const scope = { projectId: 'p', branchId: 'main', timelineId: 'T1' };
    const e = seedToEvents([{ id: 'e1', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche', storyTime: 12 }], scope);
    expect(e[0]!.projectId).toBe('p');
    expect(e[0]!.source).toBe('user');
    expect(e[0]!.valid).toEqual({ from: 12, to: null });
    expect(seedToEvents([{ id: 'e1', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche', storyTime: 12 }], scope)[0]!.contentHash).toBe(e[0]!.contentHash);
  });
});
