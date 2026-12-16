/**
 * 提案解析与事件补全 —— 纯函数。
 * DM（LLM/Mock）只输出轻量 JSON；这里负责容错解析并注入基建字段，
 * 把 EventSeed 升级为内核可提交的 ProposedEvent（scope/source/contentHash 由基建掌管）。
 */

import type { ProposedEvent, EntityState, WorldSnapshotAt } from '@novel/contracts';
import type { ChoiceCard, DreamScope, EventSeed, Proposal } from './types.js';

/** 去除 LLM 常见的 markdown 代码块包裹，截取首个 JSON 对象/数组。 */
export function extractJson(raw: string): string {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const firstBrace = cleaned.search(/[[{]/);
  if (firstBrace < 0) return cleaned;
  // 从首个 { 或 [ 起，做一次括号配对扫描，截到匹配的收尾符
  const open = cleaned[firstBrace] as string;
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = firstBrace; i < cleaned.length; i++) {
    const ch = cleaned[i] as string;
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return cleaned.slice(firstBrace, i + 1);
    }
  }
  return cleaned.slice(firstBrace);
}

/**
 * 从「流式输出到一半的 JSON」里提前抽出 narration 字段已到达的正文前缀。
 * 用途：流式生成时只给用户看人话正文，而不是 `{"narration":"…` 这类原始 JSON 片段。
 * 找不到字段 / 尚未闭合的转义 → 返回已能确定的部分（不完整转义不输出半个字符）。
 */
export function extractPartialNarration(raw: string): string {
  const m = /"narration"\s*:\s*"/.exec(raw);
  if (!m) return '';
  let i = m.index + m[0].length;
  let out = '';
  while (i < raw.length) {
    const ch = raw[i] as string;
    if (ch === '"') break;
    if (ch === '\\') {
      const next = raw[i + 1];
      if (next === undefined) break;
      if (next === 'n') { out += '\n'; i += 2; continue; }
      if (next === 't') { out += '\t'; i += 2; continue; }
      if (next === 'r') { out += '\r'; i += 2; continue; }
      if (next === 'u') {
        const hex = raw.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
        out += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      out += next;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 解析 DM 输出文本为 Proposal；失败抛错（调用方据此降级为模板提案）。
 *
 * 来源诚实：origin 绝不采信模型自报（模型可自称 template 冒充降级、或自称 ai 冒充真生成）。
 * 唯一事实来源是调用方传入的 adapter.kind —— 由 Shell 依真实适配器派生后注入，默认 ai 仅为兼容旧调用。
 */
export function parseProposal(raw: string, origin: 'ai' | 'template' = 'ai'): Proposal {
  const parsed = JSON.parse(extractJson(raw)) as Record<string, unknown>;
  return proposalFromParsed(parsed, origin);
}

/** 把已解析的 JSON 对象规整为 Proposal；origin 一律沿用调用方注入值，忽略对象内的 origin 字段。 */
function proposalFromParsed(parsed: Record<string, unknown>, origin: 'ai' | 'template'): Proposal {
  const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
  const cards: ChoiceCard[] = choices.map((c, i) => {
    const o = c as Record<string, unknown>;
    const events = Array.isArray(o.events) ? (o.events as EventSeed[]) : [];
    return {
      id: typeof o.id === 'string' ? o.id : `choice-${i + 1}`,
      title: typeof o.title === 'string' ? o.title : `选项 ${i + 1}`,
      narration: typeof o.narration === 'string' ? o.narration : '',
      consequences: Array.isArray(o.consequences) ? (o.consequences as string[]) : [],
      events,
      origin,
    };
  });
  return {
    narration: typeof parsed.narration === 'string' ? parsed.narration : '',
    choices: cards,
    followUp: typeof parsed.followUp === 'string' ? parsed.followUp : '接下来你想怎么做？',
    origin,
  };
}

/** 宽松解析结果：ok 携带 proposal 与是否经过修复；失败携带可读原因（绝不含原文/密钥）。 */
export type ParseOutcome =
  | { ok: true; proposal: Proposal; repaired: boolean }
  | { ok: false; error: string };

/**
 * JSON 兜底解析：先严格解析，失败后尝试有限、确定的修复（尾逗号、ASCII 控制字符转义、截断补全），
 * 修复仍失败则返回失败原因，由调用方降级为模板提案。修复不改变来源判定（origin 仍由调用方注入）。
 * 刻意不做「单引号→双引号」这类会误伤正文撇号的激进替换。
 */
export function parseProposalLoose(raw: string, origin: 'ai' | 'template' = 'ai'): ParseOutcome {
  try {
    return { ok: true, proposal: parseProposal(raw, origin), repaired: false };
  } catch (first) {
    const repairedText = repairJsonText(extractJson(raw));
    if (repairedText === null) {
      return { ok: false, error: `提案 JSON 解析失败：${first instanceof Error ? first.message : '格式错误'}` };
    }
    try {
      const parsed = JSON.parse(repairedText) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: '提案 JSON 顶层不是对象' };
      }
      return { ok: true, proposal: proposalFromParsed(parsed, origin), repaired: true };
    } catch (second) {
      return { ok: false, error: `提案 JSON 修复后仍失败：${second instanceof Error ? second.message : '格式错误'}` };
    }
  }
}

/**
 * 确定性 JSON 修复：① 字符串内裸 ASCII 控制字符转义；② 去尾逗号；③ 补全按栈统计的未闭合括号。
 * 任一不确定情形返回 null（宁可降级模板，也不猜正文）。
 */
function repairJsonText(src: string): string | null {
  let out = '';
  let inStr = false;
  let escaped = false;
  const stack: string[] = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src[i] as string;
    if (inStr) {
      if (escaped) { out += ch; escaped = false; continue; }
      if (ch === '\\') { out += ch; escaped = true; continue; }
      if (ch === '"') { out += ch; inStr = false; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      const code = ch.charCodeAt(0);
      if (code < 0x20) { out += `\\u${code.toString(16).padStart(4, '0')}`; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') { out += ch; inStr = true; continue; }
    if (ch === '{' || ch === '[') { out += ch; stack.push(ch); continue; }
    if (ch === '}' || ch === ']') { out += ch; stack.pop(); continue; }
    out += ch;
  }
  if (inStr) return null; // 字符串未闭合：无法安全猜测正文边界
  // 去尾逗号（在 `,` 后紧跟 } 或 ] 处）
  out = out.replace(/,\s*([}\]])/g, '$1');
  // 补全未闭合括号（逆序闭合）
  while (stack.length > 0) {
    const open = stack.pop();
    out += open === '{' ? '}' : ']';
  }
  return out;
}

/** 稳定内容哈希（FNV-1a 变体）：保证同一 seed 重复提交幂等。 */
export function seedHash(seed: EventSeed, scope: DreamScope): string {
  const basis = JSON.stringify({
    s: scope,
    e: seed.id,
    t: seed.storyTime,
    et: seed.entityType,
    en: seed.entityId,
    a: seed.attribute,
    v: seed.value,
  });
  let h = 0x811c9dc5;
  for (let i = 0; i < basis.length; i++) {
    h ^= basis.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `dm-${(h >>> 0).toString(16)}-${seed.id}`;
}

/**
 * EventSeed[] → ProposedEvent[]：注入 scope、缺省 valid 与 hash。
 *
 * source 恒为 'user'（内核语义：事件是用户已裁决落库的意图，参与 H1–H7 判定不区分来源）；
 * 但绝不「硬编码 source 却丢来源」——真实提案来源写进 proposedBy 仅作审计（不参与约束）。
 * recordedAt 用真实写入时间（绝不写死 epoch），便于审计与导出；不参与 H1–H7（时序一律 storyTime）。
 */
export function seedToEvents(
  seeds: readonly EventSeed[],
  scope: DreamScope,
  opts: { proposedBy?: string; now?: () => string } = {},
): ProposedEvent[] {
  const proposedBy = opts.proposedBy ?? 'user';
  const now = opts.now ?? (() => new Date().toISOString());
  return seeds.map((seed) => ({
    id: seed.id,
    projectId: scope.projectId,
    branchId: scope.branchId,
    timelineId: scope.timelineId,
    storyTime: seed.storyTime,
    type: seed.type ?? 'state_set',
    entityId: seed.entityId,
    entityType: seed.entityType,
    attribute: seed.attribute,
    value: seed.value,
    valid: seed.valid ?? { from: seed.storyTime, to: null },
    causeEventIds: seed.causeEventIds ?? [],
    requires: seed.requires ?? [],
    source: 'user',
    proposedBy,
    contentHash: seedHash(seed, scope),
    recordedAt: now(),
  }));
}

/** 后果预告的兜底文案：把每个事件翻成可读的"将写入"描述。 */
export function describeConsequences(seeds: readonly EventSeed[]): string[] {
  if (seeds.length === 0) return ['（本选项不写入世界事实）'];
  return seeds.map((s) => `第 ${s.storyTime} 刻 · ${s.entityId}.${s.attribute} = ${JSON.stringify(s.value)}`);
}

/** 把任意 EntityState[] 折叠成一行可读文本（上下文组装 / 界面播报共用）。 */
export function describeStates(states: readonly EntityState[]): string {
  return states
    .map((s) => `${s.entityId}.${s.attribute}=${JSON.stringify(s.value)}@[${s.valid.from},${s.valid.to ?? '∞'})`)
    .join('；');
}

/** 快照人性化摘要（纯函数，供 ContextAssembler 与 UI 复用）。 */
export function summarizeSnapshot(snap: WorldSnapshotAt): string {
  const groups: Array<[string, readonly EntityState[]]> = [
    ['角色', snap.characters],
    ['物品', snap.items],
    ['地点', snap.locations],
    ['势力', snap.factions],
    ['规则', snap.rules],
    ['剧情', snap.activePlots],
  ];
  const lines = groups
    .filter(([, list]) => list.length > 0)
    .map(([name, list]) => `- ${name}：${describeStates(list)}`);
  return lines.length > 0 ? lines.join('\n') : '（此刻世界尚无已落库事实）';
}
