/**
 * @novel/usecase —— 应用用例层出口。
 *
 * 定位：`ui → usecase → ports ← adapters` 里最内层的「做什么」。
 * 零 DOM、零 IO、零 Node 专有 API（由 `scripts/check-arch.mjs` 门禁把守）；
 * 所有外部依赖都经 `ports.ts` 的 Promise 接口注入。
 *
 * 依赖图（DAG，无环）：
 *   style/types   ← 叶子（无 import）
 *   style/stats   ← 依赖 style/types
 *   style/card    ← 依赖 style/types + style/stats
 *   style/events  ← 依赖 style/types
 *   ports         ← 依赖 style/types + @novel/dream-core（只要它的 ModelAdapter 类型）
 */

export type {
  ChoiceAnchor,
  ChoiceEvent,
  ChoiceKind,
  ChoiceMeta,
  DescDensityBand,
  SentenceLenBand,
  StyleCard,
  StyleCardSample,
  StyleContrastItem,
  StyleMetrics,
  StyleRule,
  StyleRuleKind,
  StyleSample,
} from './style/types.js';

export type {
  BlockDef,
  CardErrorCode,
  CardReadResult,
  ChoiceEventRepo,
  DocReader,
  DocView,
  MapDef,
  MapRepo,
  ModelPort,
  ModelPortKind,
  NodePlanPatch,
  ParaView,
  PlaceDef,
  Ports,
  RecordChoiceInput,
  ReplaceParaErrorCode,
  ReplaceParaResult,
  RuleToggleResult,
  SecretErrorCode,
  SecretResult,
  SecretStore,
  StyleCardRepo,
  SyncPort,
  WorldEventRepo,
  WorldEventScope,
  WorldTreeRepo,
  WorldViewRepo,
  WorksPort,
  WorkspacePort,
  WorkMetaView,
} from './ports.js';

export { CHOICE_KINDS } from './ports.js';

export {
  CONTRAST_MAX,
  CARD_NAME,
  CARD_READY_CHOICES,
  RULE_KIND_ORDER,
  RULES_MAX,
  RULES_PER_KIND_MAX,
  SAMPLE_MIN_PARAS,
  applyRuleEnabled,
  buildStyleCard,
  collectRules,
  foldDecisions,
  isSerializableCard,
  type DecisionUnit,
} from './style/card.js';

export {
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
} from './style/stats.js';

export { CHOICE_ID_BUCKET_MS, deriveChoiceId, makeChoiceEvent } from './style/events.js';
export {
  CONTINUATION_MAX_CHARS,
  CONTINUATION_SYSTEM_PROMPT,
  TO_NEXT_NODE_COPY,
  buildToNextNodeRequest,
  nextNodePromptLines,
  resolveToNextNode,
  scenePromptLines,
  CONTEXT_MAX_CHARS,
  CONTEXT_TARGET_CHARS,
  CONTINUATION_TEMPLATE_SINGLE,
  applyContinuation,
  buildContinuationRequest,
  buildMultiParagraphRequest,
  cleanContinuation,
  commitContinuation,
  ghostBadgeText,
  ghostMultiCandidates,
  multiParagraphSystemPrompt,
  parseParagraphs,
  prepareContinuation,
  recordChoice,
  requestContinuation,
  resolveAnchor,
  stripRepeatedPrefix,
  stylePromptLines,
  styleCardPromptLines,
  type AnchorErrorCode,
  type AnchorInput,
  type AnchorResolution,
  type CommitContinuationInput,
  type CommitContinuationResult,
  type ContinuationChoiceInput,
  type ContinuationMode,
  type ContinuationRequest,
  type NextNodePlan,
  type ResolveNextNodeInput,
  type ResolveNextNodeResult,
  type ContinuationStyle,
  type StyleCardPromptRule,
  type GhostSource,
  type PrepareContinuationCode,
  type PrepareContinuationInput,
  type PrepareContinuationResult,
  type RecordChoiceDeps,
  type RequestContinuationDeps,
  type RequestContinuationInput,
  type RequestContinuationResult,
} from './continuation.js';

/* ================= 设定总览 · 人物关系（§14；零 IO 纯投影） ================= */

export {
  REL_ATTR_PREFIX,
  REL_TYPES,
  isRelType,
  projectRelations,
  relationOf,
  relationsAround,
  relTargetOf,
  unconnectedPeople,
  type RelType,
  type RelationView,
} from './settings/relations.js';

export {
  OVERVIEW_GROUPS,
  buildOverview,
  personSummary,
  type OverviewGroupKey,
  type OverviewView,
  type PersonSummary,
} from './settings/overview.js';

/* ================= 设定总览 · 布局 / 条目 / 整页视图（T1-UI；零 IO 纯函数） ================= */

export {
  GRAPH_CX,
  GRAPH_CY,
  GRAPH_HEIGHT,
  GRAPH_WIDTH,
  layoutRelations,
  type GraphEdge,
  type GraphNode,
  type RelationGraph,
} from './settings/layout.js';

export {
  PRESENCE_MARKS,
  PRESENCE_STATES,
  isPresence,
  personAliases,
  personCard,
  presenceMark,
  presenceOf,
  projectAllEntries,
  projectEntries,
  recentChange,
  type EntryAttr,
  type EntryView,
  type PersonCardView,
  type Presence,
  type PresenceMark,
  type RecentChangeView,
} from './settings/entries.js';

export {
  buildOverviewPage,
  timelineRange,
  type OverviewPageView,
  type TimelineRange,
} from './settings/page.js';

/* ================= 世界事件 → 快照（数据源：WorldEvent，2026-12-29 拍板） ================= */

export {
  ENTITY_TYPES,
  WORLD_EVENT_TYPES,
  buildProposedEvent,
  isEntityType,
  isWorldEventType,
  normalizeWorldEvent,
  snapshotFromEvents,
  stableHash,
  type DraftBuildResult,
  type DraftErrorCode,
  type WorldEventDraft,
} from './world/snapshot.js';

/* ================= 世界树用例（T2；零 IO 纯函数） ================= */

export { ancestorChain, snapshotAt } from './tree/snapshot.js';
export {
  PROGRESS_MARKS,
  PROGRESS_ORDER,
  deriveProgress,
  effectiveProgress,
  isNodeProgress,
  isProgressOverridden,
  type ParaLike,
} from './tree/progress.js';
export {
  mainParaOf,
  missingRefs,
  nodesForPara,
  parasForNode,
  refsForParas,
} from './tree/mapping.js';
export {
  buildTreeView,
  isRootNode,
  nextOpenNode,
  nodeDepth,
  nodesByBranch,
  orderNodes,
  type TreeCellView,
  type TreeRow,
  type TreeView,
} from './tree/view.js';
export {
  TREE_COL_GAP,
  TREE_NODE_H,
  TREE_NODE_W,
  TREE_PAD_X,
  TREE_PAD_Y,
  TREE_ROW_GAP,
  layoutTree,
  buildTreeEdges,
  type PlacedNode,
  type TreeEdge,
  type TreeLayout,
} from './tree/layout.js';
export {
  OUTLINE_MAX_NODES,
  OUTLINE_RECENT_LIMIT,
  OUTLINE_VOLUME_SIZE,
  buildOutlineView,
  nextNodeAfter,
  nextPlannedNode,
  nodeChapterNo,
  type OutlineCard,
  type OutlineOptions,
  type OutlineView,
  type OutlineVolume,
} from './tree/outline.js';
export {
  buildBranchListView,
  type BranchListCell,
  type BranchListRow,
  type BranchListView,
  type BranchStatus,
} from './tree/branches.js';
export {
  planForkCopy,
  type ForkableChapter,
  type ForkCopyInput,
  type ForkCopyPlan,
  type ForkPara,
} from './tree/fork.js';
export {
  buildMomentView,
  buildNodeCardDigest,
  type MomentChange,
  type MomentItem,
  type MomentPara,
  type MomentPerson,
  type MomentView,
  type NodeCardDigest,
} from './tree/moment.js';

/* ================= 世界地图（T4；纯函数，零 IO） ================= */

export {
  MAP_DEFAULT_SIZE,
  MAP_MAX_BLOCKS,
  MAP_MAX_PLACES,
  SCENE_SUMMARY_MAX,
  applyMapDelta,
  buildMapPeople,
  buildSceneSummary,
  findNameMentions,
  clampRect,
  emptyMap,
  placeCenter,
  placeContains,
  placeOf,
  rectsOverlap,
  snapToGrid,
  validateMap,
  type CharWhere,
  type MapIssue,
  type MapIssueCode,
  type MapMarker,
  type MapPeopleView,
  type NameMention,
  type WhereState,
} from './map/model.js';
