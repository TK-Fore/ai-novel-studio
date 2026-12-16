/**
 * DreamMachine —— 梦境状态机（Shell 侧编排层，只经 KernelFacade 写世界）。
 * 定基调 → 提案 → 选择/自由输入 → 预览 → precheck → commitEvents → 快照刷新；
 * 硬冲突进入 Blocked，携带 resolutionOptions，用户裁决后改写重检。无破坏性。
 */

import type {
  KernelFacade,
  MutationResult,
  ProposedEvent,
  WorldSnapshotAt,
  ResolutionOption,
  StateValue,
} from '@novel/contracts';
import type {
  BlockedState,
  DreamPhase,
  DreamScope,
  DreamStepResult,
  DreamTone,
  DreamTurn,
  EventSeed,
  ModelAdapter,
  Preview,
  Proposal,
} from './types.js';
import { assembleContext } from './context-assembler.js';
import { describeConsequences, parseProposalLoose, seedToEvents } from './proposal.js';

export interface DreamMachineOptions {
  kernel: KernelFacade;
  adapter: ModelAdapter;
  scope: DreamScope;
  /** 当前故事时刻（快照播报/提案锚点），默认 12 */
  at?: number;
}

export class DreamMachine {
  private tone: DreamTone | null = null;
  private phaseValue: DreamPhase = 'idle';
  private turns: DreamTurn[] = [];
  private proposalValue: Proposal | null = null;
  private previewValue: Preview | null = null;
  private blockedValue: BlockedState | null = null;
  private snapshotValue: WorldSnapshotAt;
  private controller: AbortController | null = null;
  private seq = 0;
  private readonly at: number;
  /** 已登记实体名录（id/类型/人话名称），随上下文一起交给 AI，避免它自造 entityId 或写错称呼 */
  private roster: Array<{ entityId: string; entityType: string; label?: string }> = [];

  constructor(private readonly o: DreamMachineOptions) {
    this.at = o.at ?? 12;
    this.snapshotValue = o.kernel.world.snapshotAt({
      branchId: o.scope.branchId,
      timelineId: o.scope.timelineId,
      at: this.at,
    });
  }

  // ---- 只读投影（UI 消费）----
  get phase(): DreamPhase { return this.phaseValue; }
  get proposal(): Proposal | null { return this.proposalValue; }
  get preview(): Preview | null { return this.previewValue; }
  get blocked(): BlockedState | null { return this.blockedValue; }
  get snapshot(): WorldSnapshotAt { return this.snapshotValue; }
  get history(): readonly DreamTurn[] { return this.turns; }
  get currentTick(): number { return this.at; }

  /** 流式 token 订阅（UI 打字机效果）；设置一次，propose 时逐段回调 */
  onToken: ((delta: string) => void) | null = null;

  /**
   * ① 定基调：登记时间线/核心实体，提交起点事件（经内核硬校验），然后产出第一轮提案。
   */
  async startTone(
    tone: DreamTone,
    entitySeeds: Array<{ entityId: string; entityType: EventSeed['entityType']; label?: string }>,
    originSeeds: EventSeed[] = [],
  ): Promise<Proposal> {
    this.tone = tone;
    this.phaseValue = 'tone';
    const { world } = this.o.kernel;
    world.registerTimeline({ ...this.o.scope });
    this.roster = entitySeeds.map((e) => (
      e.label ? { entityId: e.entityId, entityType: e.entityType, label: e.label } : { entityId: e.entityId, entityType: e.entityType }
    ));
    for (const e of entitySeeds) {
      world.registerEntity({ ...this.o.scope, entityId: e.entityId });
    }
    if (originSeeds.length > 0) {
      const r = world.commitEvents({
        branchId: this.o.scope.branchId,
        events: seedToEvents(originSeeds, this.o.scope, { proposedBy: 'user' }),
      });
      if (!r.ok) throw new Error('起点事件被内核硬拦截：' + r.hardConflicts.map((c) => c.code).join(', '));
    }
    this.refreshSnapshot();
    this.pushTurn('system', 'kernel', `基调已确立：${tone.genre} · ${tone.theme}。世界时间线已建立。`);
    return this.propose();
  }

  /**
   * ② 提案：组装上下文 → adapter 流式生成 → 解析为 Proposal。
   * 解析失败/网络异常时，若提供 fallback 则降级为「模板提案」（明确标记 template）。
   */
  async propose(fallback?: Proposal): Promise<Proposal> {
    this.phaseValue = 'proposing';
    const messages = assembleContext({
      tone: this.tone ?? { genre: '', theme: '', style: '', protagonist: '', raw: '' },
      snapshot: this.snapshotValue,
      recentTurns: this.turns,
      branchId: this.o.scope.branchId,
      timelineId: this.o.scope.timelineId,
      at: this.at,
      entities: this.roster,
    });
    this.controller = new AbortController();
    let raw = '';
    try {
      raw = await this.o.adapter.generate(
        { messages },
        { signal: this.controller.signal, onToken: (d) => this.onToken?.(d) },
      );
      // 来源诚实：origin 一律按真实适配器派生（mock→template，byok→ai），绝不采信模型自报。
      // 经 parseProposalLoose 做有限 JSON 兜底，修复仍失败才落到下面的降级分支。
      const actualOrigin = this.o.adapter.kind === 'mock' ? 'template' : 'ai';
      const outcome = parseProposalLoose(raw, actualOrigin);
      if (!outcome.ok) throw new Error(outcome.error);
      const parsed = outcome.proposal;
      if (parsed.choices.length === 0) throw new Error('提案未包含任何选项');
      this.proposalValue = parsed;
    } catch (err) {
      if (this.isAbort(err)) {
        this.phaseValue = 'preview';
        throw err;
      }
      if (!fallback) throw err;
      const degraded: Proposal = {
        ...fallback,
        origin: 'template',
        choices: fallback.choices.map((c) => ({ ...c, origin: 'template' as const })),
      };
      this.proposalValue = degraded;
      this.pushTurn('system', 'template', '模型不可用，已切换为模板提案（非 AI 生成）。');
    }
    this.phaseValue = 'awaiting_decision';
    if (this.proposalValue) {
      this.pushTurn('dm', this.proposalValue.origin, this.proposalValue.narration);
    }
    return this.proposalValue as Proposal;
  }

  /** ③ 选卡 → 生成预览（此时不写世界），后果预告来自 ChoiceCard.consequences。 */
  previewChoice(choiceId: string): Preview {
    const card = this.proposalValue?.choices.find((c) => c.id === choiceId);
    if (!card) throw new Error(`未知选项：${choiceId}`);
    // 事件来自这张卡的提案（ai/template），标进 proposedBy 供审计；source 仍按内核语义为 user。
    const events = seedToEvents(card.events, this.o.scope, { proposedBy: card.origin });
    const consequences = card.consequences.length > 0 ? card.consequences : describeConsequences(card.events);
    this.previewValue = {
      choiceId, events, consequences,
      choiceTitle: card.title,
      choiceNarration: card.narration,
    };
    this.phaseValue = 'preview';
    return this.previewValue;
  }

  /** ④ 确认：precheck → commitEvents → 快照刷新；硬冲突 → Blocked + resolutionOptions。 */
  async commitPreview(): Promise<DreamStepResult> {
    if (!this.previewValue) throw new Error('尚无预览，请先 previewChoice');
    const { world } = this.o.kernel;
    const cmd = { branchId: this.o.scope.branchId, events: this.previewValue.events };
    const pre = world.precheck(cmd);
    if (!pre.ok) return this.enterBlocked(pre);
    const result = world.commitEvents(cmd);
    if (!result.ok) return this.enterBlocked(result);

    const chosen = this.previewValue.choiceId;
    // 历史里写「人话选了什么」而不是内部 id：否则下一轮 AI 只看到「我选择『c1』」，
    // 读不到用户选的画面，接续自然发飘、发机械。
    const pickedTitle = this.previewValue.choiceTitle ?? chosen;
    const pickedNarration = this.previewValue.choiceNarration ?? '';
    this.blockedValue = null;
    this.previewValue = null;
    this.refreshSnapshot();
    this.pushTurn(
      'user', 'user',
      pickedNarration ? `我选「${pickedTitle}」：${pickedNarration}` : `我选「${pickedTitle}」。`,
    );
    this.phaseValue = 'committed';
    return { ...result, phase: 'committed', worldSnapshot: this.snapshotValue };
  }

  /** ⑤ 冲突裁决：按 resolutionOption 改写预览事件，回到 preview 待重检。 */
  resolveBlock(
    option: ResolutionOption['kind'],
    tweak: { shift?: number; newValue?: StateValue } = {},
  ): Preview {
    if (!this.blockedValue) throw new Error('当前没有待裁决的硬冲突');
    const base = this.blockedValue.preview;
    const events = base.events.map((e): ProposedEvent => ({
      ...e,
      valid: e.valid ? { ...e.valid } : undefined,
      causeEventIds: [...(e.causeEventIds ?? [])],
      requires: (e.requires ?? []).map((r) => ({ ...r })),
    }));

    if (option === 'change_time') {
      const shift = tweak.shift ?? 10;
      for (const e of events) {
        e.storyTime += shift;
        if (e.valid) {
          e.valid.from += shift;
          e.valid.to = e.valid.to === null ? null : e.valid.to + shift;
        }
      }
    } else if (option === 'change_location' || option === 'change_state') {
      const nv = tweak.newValue ?? '已修订';
      for (const e of events) {
        if (e.attribute === 'location' || e.attribute === 'owner' || e.attribute === 'status') e.value = nv;
      }
    }
    // parallel_world：MVP 保留事件原样，仅把裁决意图与提示写回后果预告；
    // 真正 fork 新分支依赖版本 DAG（P1），此处不伪造分支已创建。

    this.previewValue = {
      ...base,
      events,
      consequences: [...base.consequences, `已应用裁决：${option}（请重新预检）`],
    };
    this.blockedValue = null;
    this.phaseValue = 'preview';
    return this.previewValue;
  }

  /** 用户自由输入：记录为 user turn，再触发一轮提案（自由输入优先于 AI 选项）。 */
  async freeInput(text: string, fallback?: Proposal): Promise<Proposal> {
    this.pushTurn('user', 'user', text);
    return this.propose(fallback);
  }

  /** 取消当前流式生成。 */
  cancel(): void {
    this.controller?.abort();
    this.o.adapter.cancel();
    if (this.phaseValue === 'proposing') this.phaseValue = 'awaiting_decision';
  }

  private enterBlocked(result: MutationResult): DreamStepResult {
    if (!this.previewValue) throw new Error('内部错误：Blocked 时预览丢失');
    this.blockedValue = { conflicts: result.hardConflicts, preview: this.previewValue };
    this.phaseValue = 'blocked';
    const first = result.hardConflicts[0];
    const opts = first ? first.resolutionOptions.map((o) => o.kind).join(', ') : '(无)';
    this.pushTurn('system', 'kernel', `硬冲突拦截：${result.hardConflicts.map((c) => c.code).join(', ')}。可裁决：${opts}`);
    return { ...result, phase: 'blocked' };
  }

  private refreshSnapshot(): void {
    this.snapshotValue = this.o.kernel.world.snapshotAt({
      branchId: this.o.scope.branchId,
      timelineId: this.o.scope.timelineId,
      at: this.at,
    });
  }

  private pushTurn(speaker: DreamTurn['speaker'], origin: DreamTurn['origin'], text: string): void {
    this.turns.push({
      id: `turn-${++this.seq}`,
      speaker,
      origin,
      text,
      at: new Date(0).toISOString(),
    });
  }

  private isAbort(err: unknown): boolean {
    return err instanceof Error && err.name === 'AbortError';
  }
}
