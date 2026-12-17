/**
 * 梦境模式共享类型 —— Shell 侧基建层。
 * 只依赖 @novel/contracts 稳定类型；零 DOM、零 React 依赖，可在 node/vitest 下测试。
 */

import type {
  EntityType,
  Interval,
  Precondition,
  StateValue,
  HardConflict,
  MutationResult,
  WorldSnapshotAt,
} from '@novel/contracts';

/** 四色来源协议：任何一条对话/卡片都必须声明来源，且不得只靠颜色区分（配图标+文字）。 */
export type Origin = 'ai' | 'template' | 'user' | 'kernel';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** 生成请求：与 OpenAI-compatible chat/completions 对齐的最小集。 */
export interface GenerateRequest {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  /**
   * 要求模型输出严格 JSON（additive；只有支持的协议会消费）。
   * 当前仅 ollama-native 映射为 Ollama 的 `format: 'json'`，
   * openai-chat / anthropic-messages / gemini 一律忽略，保持既有行为。
   */
  jsonMode?: boolean;
}

/** 生成选项：流式 token 回调 + 取消信号。 */
export interface GenerateOptions {
  signal?: AbortSignal;
  onToken?: (delta: string) => void;
}

/**
 * 模型适配器：BYOK DeepSeek 与离线 Mock 共用的唯一接口。
 * generate 返回完整文本；流式增量经 opts.onToken 逐段吐出。
 */
export interface ModelAdapter {
  readonly name: string;
  readonly kind: 'byok' | 'mock';
  generate(req: GenerateRequest, opts?: GenerateOptions): Promise<string>;
  cancel(): void;
}

/** 创作基调（定基调步骤的结构化收敛结果）。 */
export interface DreamTone {
  genre: string;
  theme: string;
  style: string;
  protagonist: string;
  pov?: string;
  raw: string;
}

/** 作用域：梦境挂在哪个 project/branch/timeline 下。 */
export interface DreamScope {
  projectId: string;
  branchId: string;
  timelineId: string;
}

/**
 * 事件种子：DM 提案里的轻量事件（只带业务字段）。
 * DreamMachine 负责注入 scope、source、contentHash 等基建字段，保证提案不越权写世界。
 */
export interface EventSeed {
  id: string;
  entityId: string;
  entityType: EntityType;
  attribute: string;
  value: StateValue;
  storyTime: number;
  type?: string;
  valid?: Interval;
  causeEventIds?: string[];
  requires?: Precondition[];
}

/** 选项卡：背后是 1..n 个 EventSeed（+ 可选 register），必须显示"将影响"后果预告。 */
export interface ChoiceCard {
  id: string;
  title: string;
  /** DM 判别与场景描述 */
  narration: string;
  /** "将影响"后果预告：让用户知道选它等于把什么写进世界 */
  consequences: string[];
  events: EventSeed[];
  /** 该提案来源：ai（LLM 生成）或 template（离线模板降级） */
  origin: 'ai' | 'template';
}

/** 一轮 DM 提案：判别 + 2–3 选项 + 一句开放式追问。 */
export interface Proposal {
  narration: string;
  choices: ChoiceCard[];
  followUp: string;
  origin: 'ai' | 'template';
}

/** 对话回合（渲染 + 上下文组装用）。 */
export interface DreamTurn {
  id: string;
  speaker: 'dm' | 'user' | 'system';
  origin: Origin;
  text: string;
  at: string;
}

/** 梦境状态机相位。 */
export type DreamPhase =
  | 'idle'
  | 'tone'
  | 'proposing'
  | 'awaiting_decision'
  | 'preview'
  | 'committed'
  | 'blocked';

/** 预览：用户选卡后、确认落库前看到的准确写入内容。 */
export interface Preview {
  choiceId: string;
  /** 被选中卡片的标题与画面（写入对话历史，供下一轮 AI 接续；不是只留内部 id） */
  choiceTitle?: string;
  choiceNarration?: string;
  /** 已注入基建字段、可直接提交内核的提案事件 */
  events: import('@novel/contracts').ProposedEvent[];
  consequences: string[];
}

/** Blocked 状态载荷：硬冲突 + 可裁决选项。 */
export interface BlockedState {
  conflicts: HardConflict[];
  preview: Preview;
}

/** DreamMachine 单步执行结果（统一信封，复用内核 MutationResult）。 */
export type DreamStepResult = MutationResult & {
  phase: DreamPhase;
  /** 落库/刷新后的确定性世界快照（与内核 MutationResult.snapshot 引用区分命名） */
  worldSnapshot?: WorldSnapshotAt;
};

/** 上下文组装输入（纯函数入参）。 */
export interface AssembleInput {
  tone: DreamTone;
  snapshot: WorldSnapshotAt;
  recentTurns: DreamTurn[];
  branchId: string;
  timelineId: string;
  at: number;
  /** 已登记实体名录（id / 类型 / 人话名称），让 AI 知道能用哪些 entityId 与如何称呼它们 */
  entities?: ReadonlyArray<{ entityId: string; entityType: string; label?: string }>;
}
