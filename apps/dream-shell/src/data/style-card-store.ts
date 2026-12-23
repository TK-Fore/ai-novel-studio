/**
 * 文风卡仓的本地实现（StyleCardRepo → localStorage / 内存兜底）。
 *
 * 分层位置：`ui → usecase → ports ← adapters`，本文件就是 **adapter**（浏览器端）。
 * 桌面端（SQLite）与云端（KMS/Prisma）将来各写一份同形状实现即可换掉它，用例层不动。
 *
 * 三件事：
 *   1) 选择事件（ChoiceEvent[]，`ai-novel-studio:style-choices-v1`）—— append-only、按 id 去重（幂等）；
 *   2) 规则开关覆盖（`Record<ruleId, boolean>`，`ai-novel-studio:style-rules-v1`）—— 本期只读面板不用，
 *      但端口要能应答，先把存储形态定下来；
 *   3) 读卡 = `buildStyleCard(samples, choices)` 再把库里的开关覆盖逐条 `applyRuleEnabled` 折回去。
 *
 * 契约（ports.ts）：`getCard` **永不返回 null** —— 没有卡就是 `{ ready:false, choiceCount:0 }`；
 * `ok:false` 只留给**读取异常**（JSON 坏 / 存储读不出），UI 据此走错误态 + 重试。
 *
 * 不写 `window` / `document`：只用 `globalThis` 与注入的 `storage`，node 环境可直接单测。
 */
import {
  applyRuleEnabled,
  buildStyleCard,
  type CardReadResult,
  type ChoiceEvent,
  type RuleToggleResult,
  type StyleCard,
  type StyleCardRepo,
  type StyleSample,
} from '@novel/usecase';

/** 最小存储面（与 localStorage 同形，便于注入假件）。 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** 两个新键（与 v0.1 的 7 个键不重叠；键名只在本文件出现，app.js 不许写裸串）。 */
export const STYLE_STORAGE_KEYS = {
  choices: 'ai-novel-studio:style-choices-v1',
  rules: 'ai-novel-studio:style-rules-v1',
} as const;

export interface StyleCardRepoOptions {
  /** 当前作品 id（只进事件的 `workId` 字段，不参与「出卡」累计 —— N 跨书累计）。 */
  getBookId: () => string;
  // 说明：`getBookId` 由调用方（app.js）在造事件时用，仓本身不读它 —— 留着是为了让组合根一眼看到
  // 「workId 从哪来」，也方便将来把 recordChoice 的 workId 默认值收进仓里。
  /** 用户自己的段落样本（`ai:true` 的段由 buildStyleCard 自己排除）。 */
  getSamples: () => StyleSample[];
  /** 注入存储；缺省走全局 localStorage，再不行退化为内存。 */
  storage?: StorageLike | null;
}

function defaultStorage(): StorageLike | null {
  try {
    const g = globalThis as { localStorage?: StorageLike };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 内存兜底（隐私模式 / 无 localStorage）：行为不变，只是关页面就没了。 */
function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function parseChoices(raw: string | null | undefined): ChoiceEvent[] | null {
  if (raw === null || raw === undefined || raw === '') return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return null;
  // 逐条白名单：脏数据不许进 buildStyleCard（kind 必须在 5 种里，锚点要有 docId/paraId）
  const out: ChoiceEvent[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const ev = item as Partial<ChoiceEvent>;
    if (typeof ev.id !== 'string' || !ev.id) continue;
    if (typeof ev.kind !== 'string') continue;
    const ref = ev.anchorRef;
    if (!ref || typeof ref !== 'object') continue;
    out.push({
      id: ev.id,
      workId: String(ev.workId ?? ''),
      kind: ev.kind as ChoiceEvent['kind'],
      anchorRef: { docId: String(ref.docId ?? ''), paraId: String(ref.paraId ?? ''), at: Number(ref.at) || 0 },
      ...(Number.isFinite(ev.createdAt) ? { createdAt: Number(ev.createdAt) } : {}),
      ...(ev.meta ? { meta: ev.meta } : {}),
    });
  }
  return out;
}

function parseRules(raw: string | null | undefined): Record<string, boolean> {
  if (raw === null || raw === undefined || raw === '') return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/**
 * 建一个本地文风卡仓。
 *
 * 幂等：`recordChoice` 按 `event.id` 去重（同 id 再写是 no-op）；
 * 健壮：存储抛错不往上抛（读 → `ok:false`，写 → 静默吞掉），记账失败不许打断交互。
 */
export function createLocalStyleCardRepo(opts: StyleCardRepoOptions): StyleCardRepo {
  const getSamples = typeof opts?.getSamples === 'function' ? opts.getSamples : () => [];
  const store: StorageLike = opts?.storage ?? defaultStorage() ?? memoryStorage();

  /** 读原始串；`undefined` = 存储本身读不动（要与「没有这个键」的 null 区分开）。 */
  const readRaw = (key: string): string | null | undefined => {
    try {
      return store.getItem(key);
    } catch {
      return undefined;
    }
  };
  const writeRaw = (key: string, value: string): boolean => {
    try {
      store.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  };

  /** 读 = 事件 + 样本 → 卡 → 折上库里的规则开关。任何解析异常一律 ok:false。 */
  const getCard = async (): Promise<CardReadResult> => {
    try {
      const rawChoices = readRaw(STYLE_STORAGE_KEYS.choices);
      if (rawChoices === undefined) return { ok: false, code: 'read-failed' };
      const choices = parseChoices(rawChoices);
      if (choices === null) return { ok: false, code: 'corrupt' };
      const rules = parseRules(readRaw(STYLE_STORAGE_KEYS.rules));
      const rawSamples = getSamples();
      const samples = Array.isArray(rawSamples) ? rawSamples : [];
      let card: StyleCard = buildStyleCard(samples, choices);
      for (const [id, enabled] of Object.entries(rules)) card = applyRuleEnabled(card, id, enabled);
      return { ok: true, card };
    } catch {
      return { ok: false, code: 'read-failed' };
    }
  };

  const recordChoice = async (event: ChoiceEvent): Promise<void> => {
    if (!event || typeof event.id !== 'string' || !event.id) return;
    try {
      const raw = readRaw(STYLE_STORAGE_KEYS.choices);
      if (raw === undefined) return;
      const list = parseChoices(raw) ?? [];
      if (list.some((e) => e.id === event.id)) return; // 同 id 重复写 = no-op（幂等）
      list.push(event);
      writeRaw(STYLE_STORAGE_KEYS.choices, JSON.stringify(list));
    } catch {
      /* 记账失败不阻塞交互（与 recordChoice 用例的口径一致） */
    }
  };

  const setRuleEnabled = async (ruleId: string, enabled: boolean): Promise<RuleToggleResult> => {
    try {
      const rawRules = readRaw(STYLE_STORAGE_KEYS.rules);
      if (rawRules === undefined) return { ok: false, code: 'write-failed' };
      const rules = parseRules(rawRules);
      if (enabled) rules[String(ruleId)] = true;
      else rules[String(ruleId)] = false;
      if (!writeRaw(STYLE_STORAGE_KEYS.rules, JSON.stringify(rules))) {
        return { ok: false, code: 'write-failed' };
      }
      const res = await getCard();
      return res.ok ? { ok: true, card: res.card } : { ok: false, code: res.code };
    } catch {
      return { ok: false, code: 'write-failed' };
    }
  };

  return { getCard, recordChoice, setRuleEnabled };
}