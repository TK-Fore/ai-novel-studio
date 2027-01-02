/**
 * 端口契约（Ports）—— usecase 层与外界之间**唯一**的耦合面。
 *
 * 三条铁律（总纲 §4/§5）：
 * 1. **零 DOM、零 IO**：本文件只有 `interface` / `type`，没有一个实现、没有一次调用。
 *    这一层不许出现 DOM 全局、Node 专有 API、任何存储或网络实现 —— 由 `scripts/check-arch.mjs` 机器把守。
 * 2. **所有 I/O 都走 Promise**：数据全部是可序列化的纯数据（无类实例、无函数、无不可 JSON 化的值），
 *    这样桌面端（SQLite/钥匙串）、浏览器端（localStorage/内存）、云端（Prisma/KMS）三个 adapter 同形。
 * 3. **依赖只朝内**：`ui → usecase → ports ← adapters`。
 *    换 adapter 不改用例；换模型/换存储/换端都只是「加一个实现文件」。
 *
 * 实现在哪：`apps/dream-shell/src/data/*`（当前）+ `electron/**`（E4）+ `apps/server/src/adapters/*`（S7）。
 */

import type { ModelAdapter } from '@novel/dream-core';
import type { ID, ProposedEvent, WorldEvent, WorldSnapshotAt, TreeNode, TreeBranch, NodeProgress, BlockDef, MapDef, PlaceDef, NodeMapDiff } from '@novel/contracts';
import type { ChoiceEvent, ChoiceKind, StyleCard } from './style/types.js';
import type { RelationView } from './settings/relations.js';

/* ================= 文档读写（DocReader / DocWriter） ================= */

/** 段落视图：只读快照（对齐 `WorkspacePara`：id / text / ai）。`ai=true` 表示这段是模型写的。 */
export interface ParaView {
  id: string;
  text: string;
  /** 是否带 AI 标记（来源染色、文风卡「只取你自己写的段」都靠它）。 */
  ai: boolean;
}

/** 单章视图：让用例层不必去摸 UI 的 `state.docs`。 */
export interface DocView {
  id: string;
  title: string;
  paras: ParaView[];
}

/** 文档读端口。读不到（不存在 / 已删）→ `null`，不要抛。 */
export interface DocReader {
  getDoc(docId: string): Promise<DocView | null>;
}

/** 写入失败的两种原因：`stale` = 原文已经变了（CAS 失败），`no-doc` = 目标段/章不存在。 */
export type ReplaceParaErrorCode = 'stale' | 'no-doc';

/** 写入结果：成功给一个快照 id（一次写入 = 一条 undo 记录），失败给原因码。 */
export type ReplaceParaResult =
  | { ok: true; snapshotId: string }
  | { ok: false; code: ReplaceParaErrorCode };

/**
 * 文档写端口：**只增不改 + CAS（比较并交换）**。
 *
 * `expectedBefore` 是调用方读到的段落全文；实现方必须在同一事务里比对当前值，
 * 不相等就返回 `stale`（绝不"按位置硬写"）—— 这是「续写写入恒等、一字不丢」的工程前提。
 * 一次成功写入只产生**一条** undo 快照（设计 D12：一次采纳只 push 一次 undo）。
 */
export interface DocWriter {
  replaceParaText(
    docId: string,
    paraId: string,
    expectedBefore: string,
    nextText: string,
  ): Promise<ReplaceParaResult>;
}

/* ================= 模型（ModelPort） ================= */

/**
 * 模型端形态：`byok` = 用户自带密钥直连；`mock` = 离线脚本；`server` = 云端托管（S7 起）。
 * 与 `@novel/dream-core` 的 `ModelAdapter.kind` 相比多一个 `server`（云端不暴露密钥）。
 */
export type ModelPortKind = 'byok' | 'mock' | 'server';

/**
 * 模型端口：**直接复用 `@novel/dream-core` 的 `ModelAdapter` 形状**（`generate(req, {onToken, signal})`），
 * 只把 `kind` 放宽出 `'server'` 这一个取值。不另造一套签名，是为了让 dream-core 里既有的
 * DeepSeek / Ollama / Mock / 自定义提供商 adapter 一个字都不用改就能当 ModelPort 用。
 *
 * 约定：
 * - 流式增量只经 `opts.onToken` 吐出，返回值仍是完整文本；
 * - 取消靠 `opts.signal` 或 `cancel()`，两者都实现；
 * - 「这次文本是模型写的还是本地草稿」由调用方根据 `generate` 是否成功判定，
 *   来源染色（紫=model / 灰=template）不靠猜。
 */
export interface ModelPort extends Omit<ModelAdapter, 'kind'> {
  readonly kind: ModelPortKind;
}

/* ================= 文风卡仓（StyleCardRepo） ================= */

/**
 * 读卡的两种结果。
 *
 * **`null` 不存在**：新用户不是"没有卡"，而是 `ok:true` + 一张 `ready:false, choiceCount:0` 的卡
 * （`buildStyleCard` 永不返回 null）。
 * `ok:false` 只表示**读取异常**（读失败 / JSON 坏）→ UI 走错误态 + 重试，**不走空态**。
 */
export type CardReadResult =
  | { ok: true; card: StyleCard }
  | { ok: false; code: CardErrorCode; message?: string };

export type CardErrorCode = 'read-failed' | 'corrupt' | 'not-found' | 'write-failed';

/** 开关一条规则的两种结果。失败时 `card` 可缺省 —— UI 据此回滚本地 `applied` 并 toast。 */
export type RuleToggleResult =
  | { ok: true; card: StyleCard }
  | { ok: false; code: CardErrorCode; message?: string };

/** `recordChoice` 的入参：**稳定派生 id** 是它唯一的幂等依据（不要传随机 uid）。 */
export type RecordChoiceInput = ChoiceEvent;

/**
 * 文风卡仓端口。
 *
 * - 无 `scope` 参数：本期 N（决策数）**跨全部书累计**、删书不归零 —— 文风是「你这个人」，不是「这本书」。
 *   将来若要做「按书」，是加参数而不是改语义。
 * - `recordChoice` 返回 `Promise<void>`：记账不该阻塞交互；幂等由 id 保证（同 id 重复写是 no-op）。
 * - `setRuleEnabled` 成功时就地返回最新的卡（UI 用它更新 `applied`），失败返回 `ok:false`。
 */
export interface StyleCardRepo {
  getCard(): Promise<CardReadResult>;
  setRuleEnabled(ruleId: string, enabled: boolean): Promise<RuleToggleResult>;
  recordChoice(event: RecordChoiceInput): Promise<void>;
}

/* ================= 工作区 / 作品 / 密钥 / 同步（最小占位） ================= */

/** 作品元数据（对齐既有 `WorkMeta`；E4/S7 落地时才真用）。 */
export interface WorkMetaView {
  id: string;
  name: string;
  pinned: boolean;
  updatedAt: string;
  chapterCount: number;
  charCount: number;
}

/**
 * 工作区端口（占位）。
 * 现状：`apps/dream-shell/src/data/workspace-store.ts` 已有 `WorkspacePort`，E1 **不做**搬运，
 * 这里只把形状占住，避免用例层将来反向依赖 UI 侧的 data 目录。
 */
export interface WorkspacePort {
  load(): Promise<unknown | null>;
  save(snapshot: unknown): Promise<void>;
}

/** 作品（书架）端口（占位，对齐既有 `WorksPort` 的最小集）。 */
export interface WorksPort {
  listWorks(): Promise<WorkMetaView[]>;
  currentWorkId(): Promise<string>;
  openWork(id: string): Promise<unknown | null>;
}

/** 密钥存取结果：绝不带回密钥原文，也绝不把密钥写进 message。 */
export type SecretResult = { ok: true } | { ok: false; code: SecretErrorCode; message?: string };

/** `no-os-keyring` = 当前环境没有可用的系统密钥库（例如 Linux 无 keyring）→ 拒绝落盘，不静默降级。 */
export type SecretErrorCode = 'no-os-keyring' | 'invalid-id' | 'invalid-secret' | 'backend-failed';

/**
 * 密钥仓端口（占位）：桌面端系统钥匙串 / 云端 KMS 或环境变量。
 * 硬约束：明文密钥不落日志、不落普通存储、不进任何错误文案。
 */
export interface SecretStore {
  saveSecret(providerId: string, secret: string): Promise<SecretResult>;
  hasSecret(providerId: string): Promise<boolean>;
  getSecret(providerId: string): Promise<string | null>;
  deleteSecret(providerId: string): Promise<SecretResult>;
}

/**
 * 同步端口（预留）：本地 ↔ 云按事件日志增量同步。
 * 语义：只传**纯数据、可序列化、不依赖本地 id 顺序、不含本机路径**的事件；按 id 幂等合并。
 */
export interface SyncPort {
  /** 拉取 `sinceCursor` 之后的对端事件。 */
  pull(sinceCursor: string | null): Promise<{ events: readonly ChoiceEvent[]; cursor: string }>;
  /** 推送本地事件（服务端按 id 幂等）。 */
  push(events: readonly ChoiceEvent[]): Promise<{ accepted: number }>;
}

/* ================= 世界事件（WorldEvent 数据源，2026-12-29 拍板） ================= */

/** 世界事件的作用域：同一本书里按 branch/timeline 隔离（缺省 main / T1）。 */
export interface WorldEventScope {
  projectId: string;
  branchId: string;
  timelineId: string;
}

/**
 * 世界事件仓端口（append-only）：**世界快照的唯一数据源**。
 * 语义：
 *  - `append` 只增不改；按 `id` / `contentHash` 幂等（重复追加 = no-op，不报错）；
 *  - `list` 按 scope 过滤（`projectId/branchId/timelineId` 给了就必须相等）；
 *  - 可序列化纯数据，全 Promise —— 浏览器 localStorage / Electron SQLite / 云端同形。
 */
export interface WorldEventRepo {
  append(events: readonly WorldEvent[]): Promise<{ ok: true; appended: number } | { ok: false; code: 'write-failed' }>;
  list(scope: Partial<WorldEventScope>): Promise<WorldEvent[]>;
}

/* ================= 世界树 / 地图 / 视口（T2，补篇 §5.1） ================= */

/**
 * 世界树仓端口：分枝 + 节点（append-only，节点快照只存 COW diff）。
 * 语义：
 *  - `appendNode` 只增不改；按 `id` 幂等，同 id 不同内容 → `conflict`；
 *    父节点缺失 / 父节点不在同一分枝 / 已有子节点时改 `parentId` → `stale`；
 *  - `updateNodeProgress` 手改进度（四态）；`deleteNode` 只允许 `minor` 且 `progress !== 'landed'`（§13.1），
 *    不允许删大节点或已落地节点；
 *  - 所有方法 Promise + 可序列化纯数据。
 */
export interface WorldTreeRepo {
  listBranches(workId: string): Promise<TreeBranch[]>;
  listNodes(branchId: string): Promise<TreeNode[]>;
  /** 新建/更新分枝元数据（T3 分岔最小切片：新分枝默认名「分岔 N」）；非法 → `ok:false`。 */
  saveBranch?(b: TreeBranch): Promise<{ ok: boolean }>;
  appendNode(n: TreeNode): Promise<{ ok: true; id: string } | { ok: false; code: 'stale' | 'conflict' }>;
  updateNodeProgress(nodeId: string, p: NodeProgress): Promise<{ ok: boolean }>;
  deleteNode(nodeId: string): Promise<{ ok: boolean }>;
  /** FR-04：删节点（不限 tier/progress），子节点自动上挂一级；缺省实现不存在时回退 ok:false。 */
  deleteNodeCascade?(nodeId: string): Promise<{ ok: boolean }>;
  /**
   * T5 章纲：改节点的走向（beat / plan）。已落地节点冻结成事实 → 除「只补 `plan.hook`」
   * （章末钩子软提示）外一律 `ok:false`；`plan` 按字段合并（空串 = 删掉该字段）；
   * 缺省实现（旧仓）不存在时命令层回退 `ok:false`。
   */
  updateNodePlan?(nodeId: string, patch: NodePlanPatch): Promise<{ ok: boolean }>;
  /** T5 续写到下一节点：把新写入的段落 id 追加进 `p_refs`（去重，保持原顺序）。 */
  appendNodeRefs?(nodeId: string, paraIds: readonly string[]): Promise<{ ok: boolean }>;
  /**
   * v1.2 FR-12 未接环 2：把节点时刻的地图编辑追加进该节点 `snapshot.delta.mapDiffs`
   * （新增/改名/移动地点；去重不合并同名操作，保持追加顺序）。缺省实现不存在时命令层回退 `ok:false`。
   */
  appendNodeMapDiffs?(nodeId: string, diffs: readonly NodeMapDiff[]): Promise<{ ok: boolean }>;
  /** S6 分枝管理：删除分枝（连该枝节点一并删；主枝不允许 → `ok:false`）。缺省实现不存在时命令层回退 `ok:false`。 */
  deleteBranch?(branchId: string): Promise<{ ok: boolean }>;
}

/** T5：节点走向补丁（beat 与 plan 都可缺省；plan 字段空串 = 删除该字段）。 */
export interface NodePlanPatch {
  beat?: string;
  plan?: { when?: string; where?: string; hook?: string };
}

/** 地图仓端口（T4 落地；契约见 `@novel/contracts` 的 `map.ts`）。 */
export type { BlockDef, MapDef, PlaceDef };

export interface MapRepo {
  /** 一本书一份世界地图；没有返回 null。 */
  getMap(workId: string): Promise<MapDef | null>;
  /** 整图保存（版式编辑只改这里，不写世界事件）；非法返回 ok:false。 */
  saveMap(m: MapDef): Promise<{ ok: boolean }>;
}

/**
 * 设定总览/资料侧栏读端口（T2 只声明形状；实现 = `WorldEventRepo.list` → `snapshotFromEvents`，
 * 归 T3 之后接）。
 */
export interface WorldViewRepo {
  snapshotAt(workId: string, branchId: string, at: number): Promise<WorldSnapshotAt>;
  relationsAt(workId: string, branchId: string, at: number): Promise<RelationView[]>;
  recentChange(entityId: string): Promise<{ nodeId: string; at: number } | null>;
}

/** 选择事件仓端口（S5b）：只建表 + 端口，旧 localStorage 数据不迁。 */
export interface ChoiceEventRepo {
  append(events: readonly ChoiceEvent[]): Promise<{ ok: true; appended: number } | { ok: false; code: 'write-failed' }>;
  list(workId: string): Promise<ChoiceEvent[]>;
}

/* ================= 用例层拿到的端口包 ================= */

/**
 * 用例层从组合根（`main.js` / 将来的 `electron/main.ts`、`server.ts`）拿到的端口集合。
 * 各字段都可缺省：E1/E3 只用到 `docs` / `writer` / `model` / `styleCard`，
 * 其余端口等对应步骤（E4/E7/S5/S7）再接。
 */
export interface Ports {
  docs?: DocReader;
  writer?: DocWriter;
  model?: ModelPort;
  styleCard?: StyleCardRepo;
  workspace?: WorkspacePort;
  works?: WorksPort;
  secrets?: SecretStore;
  sync?: SyncPort;
  worldEvents?: WorldEventRepo;
  worldTree?: WorldTreeRepo;
  map?: MapRepo;
  worldView?: WorldViewRepo;
  choiceEvents?: ChoiceEventRepo;
}

/** 记账事件里出现的 kind 全量（供 adapter 做白名单校验，避免脏数据进库）。 */
export const CHOICE_KINDS: readonly ChoiceKind[] = ['accept', 'cycle', 'dismiss', 'pick', 'edit'];