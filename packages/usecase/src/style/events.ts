/**
 * 选择事件（`choice_events` 的一行）的**构造与幂等 id**。
 *
 * 为什么 id 必须派生而不是随机：
 * `recordChoice` 的落库靠 `INSERT OR IGNORE`（append-only 表，绝不做 UPDATE）。
 * 随机 uid 时，「用户连点 5 次产生 5 个不同 id」写进去就是 5 行 —— 幂等完全失效，
 * 攒卡计数会被连点灌水。派生 id 让「同一个决策」无论写几次都只有一行。
 *
 * 派生规则（纯字符串拼接 + FNV-1a，零依赖、零 Node API，浏览器/Node/云三端结果一致）：
 *   id = `ce_${kind}_${fnv1a32(workId + '\0' + docId + '\0' + paraId + '\0' + at + '\0' + bucket)}`
 * 其中 `bucket = floor(createdAt / bucketMs)`，`bucketMs` 默认 30s。
 *
 * ⚠ 注意：**时间桶只用于「同一决策重复写」的幂等**，**不用于计数去重**——
 * 计数去重（同一锚点连续 `cycle` 折叠成 1 次）由 `foldDecisions` 负责；
 * 两者职责不重叠，所以「用户 5 分钟后又在同一段连点 5 次」仍是 1 次决策，但不会与 5 分钟前那条撞 id。
 */

import type { ChoiceAnchor, ChoiceEvent, ChoiceKind, ChoiceMeta } from './types.js';

/** 幂等时间桶：30 秒（与产品「同段 30 秒内只记 1 次 edit」的口径对齐）。 */
export const CHOICE_ID_BUCKET_MS = 30_000;

/** FNV-1a 32 位（纯算术，无 TypedArray、无 Web Crypto，跨端一致）。 */
function fnv1a32(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    // hash *= 16777619（用移位避免 Math.imul 平台差异）
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
  }
  return hash.toString(36);
}

/** 派生稳定 id。相同入参（同 kind / 同锚点 / 同时间桶）→ 逐字相同。 */
export function deriveChoiceId(
  kind: ChoiceKind,
  workId: string,
  anchor: ChoiceAnchor,
  createdAt: number,
  bucketMs: number = CHOICE_ID_BUCKET_MS,
): string {
  const span = Number.isFinite(bucketMs) && bucketMs > 0 ? Math.floor(bucketMs) : CHOICE_ID_BUCKET_MS;
  const bucket = Math.floor((Number.isFinite(createdAt) ? createdAt : 0) / span);
  const payload = [workId, anchor?.docId, anchor?.paraId, anchor?.at, bucket].map(String).join('\u0000');
  return `ce_${kind}_${fnv1a32(payload)}`;
}

/** 造一条事件（id 由 `deriveChoiceId` 派生，`createdAt` 缺省取 `Date.now()`——纯计算，不读系统时钟以外的东西）。 */
export function makeChoiceEvent(
  input: {
    kind: ChoiceKind;
    workId: string;
    anchorRef: ChoiceAnchor;
    createdAt?: number;
    meta?: ChoiceMeta;
  },
  bucketMs?: number,
): ChoiceEvent {
  const createdAt = Number.isFinite(input.createdAt) ? Number(input.createdAt) : Date.now();
  const event: ChoiceEvent = {
    id: deriveChoiceId(input.kind, input.workId, input.anchorRef, createdAt, bucketMs),
    workId: String(input.workId),
    kind: input.kind,
    anchorRef: {
      docId: String(input.anchorRef?.docId ?? ''),
      paraId: String(input.anchorRef?.paraId ?? ''),
      at: Number(input.anchorRef?.at ?? 0),
    },
    createdAt,
  };
  if (input.meta) event.meta = input.meta;
  return event;
}