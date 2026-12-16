import { describe, it, expect, beforeEach } from 'vitest';
import { createKernel } from '@novel/kernel';
import type { KernelFacade } from '@novel/contracts';
import { DreamMachine } from '../dream-machine.js';
import { MockAdapter } from '../mock-adapter.js';
import type { DreamScope, DreamTone, EventSeed, Proposal } from '../types.js';

const scope: DreamScope = { projectId: 'p1', branchId: 'main', timelineId: 'T1' };
const tone: DreamTone = { genre: '近未来科幻', theme: '悬疑', style: '冷峻', protagonist: '林澈', raw: '科幻悬疑' };
const entities = [
  { entityId: 'linche', entityType: 'character' as const },
  { entityId: 'key', entityType: 'item' as const },
  { entityId: 'lab', entityType: 'location' as const },
];

/** 起点事件：林澈出生 + 钥匙初始归属 */
const origin: EventSeed[] = [
  { id: 'o-birth', entityId: 'linche', entityType: 'character', attribute: 'alive', value: true, storyTime: 1, type: 'birth' },
  { id: 'o-keyowner', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche', storyTime: 2 },
];

/** 正常提案：把钥匙位置设为 lab */
const goodProposal = (n = 12): Proposal => ({
  narration: `第 ${n} 刻，林澈走进实验室。`,
  origin: 'template',
  followUp: '要捡起钥匙吗？',
  choices: [
    {
      id: 'c-pick',
      title: '捡起钥匙',
      narration: '你拾起冰冷的钥匙。',
      consequences: [`第 ${n} 刻 · key.location = lab`],
      origin: 'template',
      events: [{ id: `e-pick-${n}`, entityId: 'key', entityType: 'item', attribute: 'location', value: 'lab', storyTime: n, valid: { from: n, to: n + 5 } }],
    },
  ],
});

/** 冲突提案：让 key.owner 同时归 qilin（未登记→H7；若登记则 H6 重叠） */
const badProposal = (): Proposal => ({
  narration: '有人要把钥匙交给麒麟。',
  origin: 'template',
  followUp: '确定吗？',
  choices: [
    {
      id: 'c-bad',
      title: '钥匙归麒麟',
      narration: '钥匙换主人。',
      consequences: ['key.owner = qilin 与现有归属重叠'],
      origin: 'template',
      events: [{ id: 'e-bad-owner', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'qilin', storyTime: 3, valid: { from: 3, to: null } }],
    },
  ],
});

let kernel: KernelFacade;
beforeEach(() => { kernel = createKernel(); });

describe('DreamMachine 完整一轮', () => {
  it('定基调 → 提案 → 选卡 → 预览 → 提交 → 快照刷新', async () => {
    const machine = new DreamMachine({ kernel, adapter: new MockAdapter([goodProposal()]), scope, at: 12 });
    expect(machine.phase).toBe('idle');

    const proposal = await machine.startTone(tone, entities, origin);
    expect(machine.phase).toBe('awaiting_decision');
    expect(proposal.choices).toHaveLength(1);
    expect(proposal.origin).toBe('template'); // Mock 提案明确标模板，非 AI 生成

    const preview = machine.previewChoice('c-pick');
    expect(machine.phase).toBe('preview');
    expect(preview.events[0]!.entityId).toBe('key');
    expect(preview.consequences[0]).toContain('key.location');

    const result = await machine.commitPreview();
    expect(result.ok).toBe(true);
    expect(machine.phase).toBe('committed');
    expect(machine.snapshot.items.some((s) => s.entityId === 'key' && s.attribute === 'location')).toBe(true);
  });

  it('自由输入优先：记录 user turn 后再提案', async () => {
    const machine = new DreamMachine({ kernel, adapter: new MockAdapter([goodProposal(), goodProposal(14)]), scope, at: 12 });
    await machine.startTone(tone, entities, origin);
    await machine.freeInput('我想换个方向：先别捡钥匙');
    expect(machine.history.some((t) => t.speaker === 'user' && t.text.includes('先别捡'))).toBe(true);
    expect(machine.phase).toBe('awaiting_decision');
  });

  it('流式 token 回调可驱动打字机', async () => {
    const machine = new DreamMachine({ kernel, adapter: new MockAdapter([goodProposal()]), scope, at: 12 });
    const tokens: string[] = [];
    machine.onToken = (d) => tokens.push(d);
    await machine.startTone(tone, entities, origin);
    expect(tokens.length).toBeGreaterThan(1);
  });

  it('硬冲突 → Blocked 且携带 resolutionOptions 与可裁决预览', async () => {
    const machine = new DreamMachine({ kernel, adapter: new MockAdapter([badProposal()]), scope, at: 12 });
    await machine.startTone(tone, entities, origin);
    machine.previewChoice('c-bad');
    const result = await machine.commitPreview();
    expect(result.ok).toBe(false);
    expect(machine.phase).toBe('blocked');
    expect(machine.blocked).not.toBeNull();
    expect(machine.blocked!.conflicts[0]!.code).toMatch(/^H[1-7]_/);
    expect(machine.blocked!.conflicts[0]!.resolutionOptions.length).toBeGreaterThan(0);
  });

  it('Blocked 后 change_time 裁决改写事件并回到 preview 可重检', async () => {
    // 先落库 key.location=lab@[12,17)，再提案 location=study@[13,18) 触发 H1 重叠，
    // 用 change_time 挪到 [23,28) 后不再重叠 → 可成功提交。
    const conflict: Proposal = {
      narration: '钥匙被放到书房。', origin: 'template', followUp: '确定吗？',
      choices: [{
        id: 'c-conflict', title: '钥匙在书房', narration: '钥匙出现在书房。',
        consequences: ['key.location = study'],
        origin: 'template',
        events: [{ id: 'e-loc-study', entityId: 'key', entityType: 'item', attribute: 'location', value: 'study', storyTime: 13, valid: { from: 13, to: 18 } }],
      }],
    };
    const machine = new DreamMachine({
      kernel, adapter: new MockAdapter([goodProposal(), conflict]), scope, at: 12,
    });
    await machine.startTone(tone, entities, origin);
    machine.previewChoice('c-pick');
    expect((await machine.commitPreview()).ok).toBe(true); // location=lab@[12,17)

    await machine.propose();
    machine.previewChoice('c-conflict');
    const blocked = await machine.commitPreview();
    expect(blocked.ok).toBe(false);
    expect(machine.phase).toBe('blocked');
    expect(machine.blocked!.conflicts.map((c) => c.code)).toContain('H1_OVERLAP');

    const before = machine.blocked!.preview.events[0]!.storyTime;
    const revised = machine.resolveBlock('change_time', { shift: 10 });
    expect(machine.phase).toBe('preview');
    expect(revised.events[0]!.storyTime).toBe(before + 10);
    expect(revised.events[0]!.valid).toEqual({ from: 23, to: 28 });

    const result = await machine.commitPreview();
    expect(result.ok).toBe(true);
    expect(machine.phase).toBe('committed');
  });

  it('模型解析失败时降级为模板提案（明确标记 template）', async () => {
    const BrokenAdapter = {
      name: 'broken', kind: 'mock' as const,
      generate: async () => 'not a json', cancel: () => {},
    };
    const machine = new DreamMachine({ kernel, adapter: BrokenAdapter, scope, at: 12 });
    const fallen = await machine.propose(goodProposal());
    expect(fallen.origin).toBe('template');
    expect(fallen.choices.every((c) => c.origin === 'template')).toBe(true);
  });

  it('取消流式生成不会写入世界', async () => {
    const machine = new DreamMachine({ kernel, adapter: new MockAdapter([goodProposal()], { chunkDelayMs: 2 }), scope, at: 12 });
    const p = machine.startTone(tone, entities, origin);
    machine.cancel();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(kernel.world.view().events.length).toBe(2); // 仅起点事件，无提案事件
  });

  it('点选即生效 → 自动下一轮 → 脚本耗尽抛 ScriptExhausted', async () => {
    const second: Proposal = {
      narration: '走廊尽头有人影。', origin: 'template', followUp: '要搭话吗？',
      choices: [{
        id: 'c-role', title: '主动搭话', narration: '你开口。',
        consequences: ['第 14 刻 · shen.role = stranger'],
        origin: 'template',
        events: [{ id: 'e-role', entityId: 'shen', entityType: 'character', attribute: 'role', value: 'stranger', storyTime: 14 }],
      }],
    };
    const machine = new DreamMachine({
      kernel,
      adapter: new MockAdapter([goodProposal(12), second]),
      scope, at: 12,
    });
    await machine.startTone(tone, [...entities, { entityId: 'shen', entityType: 'character' }], origin);

    // 点卡即提交（UI 连续调 previewChoice + commitPreview），ok 后调用方自动 propose 下一轮
    machine.previewChoice('c-pick');
    expect((await machine.commitPreview()).ok).toBe(true);

    const p2 = await machine.propose();
    expect(p2.choices[0]!.id).toBe('c-role');
    machine.previewChoice('c-role');
    expect((await machine.commitPreview()).ok).toBe(true);
    // 事件在 t=14，查 t=14 的确定性快照才可见（at=12 快照不含未来事件）
    const snap14 = kernel.world.snapshotAt({ branchId: scope.branchId, timelineId: scope.timelineId, at: 14 });
    expect(snap14.characters.some((s) => s.entityId === 'shen' && s.attribute === 'role')).toBe(true);

    // 脚本走完：默认不循环，抛 ScriptExhausted（上层据此进入 exhausted「先到这儿」）
    await expect(machine.propose()).rejects.toMatchObject({ name: 'ScriptExhausted' });
  });
});

describe('DreamMachine 上下文接续（不机械的关键）', () => {
  it('历史写入「人话选了什么」而非内部 id，且下一轮提示带上已登记实体名录', async () => {
    const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    const adapter = {
      name: 'capture', kind: 'byok' as const,
      async generate(req: { messages: Array<{ role: string; content: string }> }) {
        requests.push(req);
        return JSON.stringify(goodProposal(12));
      },
      cancel() {},
    };
    const machine = new DreamMachine({ kernel, adapter, scope, at: 12 });
    await machine.startTone(
      tone,
      [
        { entityId: 'linche', entityType: 'character' as const, label: '林澈，主角' },
        { entityId: 'key', entityType: 'item' as const, label: '旧钥匙' },
        { entityId: 'lab', entityType: 'location' as const },
      ],
      origin,
    );
    machine.previewChoice('c-pick');
    expect((await machine.commitPreview()).ok).toBe(true);
    const picked = machine.history.filter((t) => t.speaker === 'user').at(-1)!;
    expect(picked.text).toContain('捡起钥匙');
    expect(picked.text).toContain('你拾起冰冷的钥匙。');
    expect(picked.text).not.toContain('c-pick');

    await machine.propose();
    const second = requests[1]!.messages[1]!.content;
    expect(second).toContain('【已登记实体');
    expect(second).toContain('linche（character）：林澈，主角');
    expect(second).toContain('我选「捡起钥匙」：你拾起冰冷的钥匙。');
  });
});
