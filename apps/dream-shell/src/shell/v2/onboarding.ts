/**
 * 壳层 v2 · 新书二选一与起点引导 5 步（FR-07 / FR-08）。
 *
 * 关键口径：
 *  - 草稿只存本地临时草稿键，写入前不落业务库；关窗再开回到上次步骤；
 *  - 第 5 步一次事务写入：世界设定 1 条 → 人物 1–3 位 → 地点 0–3 个 → 节点 N0–N3 + 第 1 章；
 *  - 写入失败整体回滚、草稿保留、提示重试（无半成品数据）。
 */
import type { MapDef, PlaceDef, TreeBranch, TreeNode, WorldEvent } from '@novel/contracts';
import { BOOK_KEYS, LS_KEYS } from '../../data/workspace-store.js';
import { WORLD_EVENT_STORAGE_KEY } from '../../data/world-event-store.js';
import { MAP_STORAGE_KEY } from '../../data/map-store.js';
import { WORLD_TREE_STORAGE_KEY } from '../../data/world-tree-store.js';

export type OnboardingStep = 1 | 2 | 3 | 4 | 5;

export interface OnboardingDraft {
  step: OnboardingStep;
  workName: string;
  worldLine: string;
  tone: string;
  characters: string[];
  places: string[];
  plan: string[];
  skipped: number[];
  /** 右栏「AI 帮你想」产出：只有采纳后才写入上面的正文字段。 */
  suggestions: Partial<Record<OnboardingStep, string[]>>;
}

export interface OnboardingCommitPlan {
  workId: string;
  workName: string;
  worldEvent: WorldEvent;
  settingsEntries: Array<{ id: string; name: string; role: string }>;
  mapDef: MapDef | null;
  places: PlaceDef[];
  branch: TreeBranch;
  nodes: TreeNode[];
  firstChapter: { id: string; title: string; nodeId: string; paras: Array<{ id: string; text: string; ai: boolean }> };
}

export interface OnboardingWriter {
  /** 一次事务提交；实现须保证失败时不留任何半成品。 */
  commit(plan: OnboardingCommitPlan): Promise<void> | void;
}

export const ONBOARDING_DRAFT_KEY = 'ai-novel-studio:v2-onboarding-draft-v1';

export function emptyDraft(): OnboardingDraft {
  return {
    step: 1, workName: '', worldLine: '', tone: '',
    characters: [], places: [], plan: [], skipped: [], suggestions: {},
  };
}

function safeStorage(): Storage | null {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

export function createOnboardingStore(options: { storage?: Storage | null; idSeq?: () => string } = {}) {
  const storage = options.storage === undefined ? safeStorage() : options.storage;
  let seq = 0;
  const uid = options.idSeq ?? (() => `ob-${Date.now().toString(36)}-${++seq}`);
  let draft = loadDraft();
  const listeners = new Set<() => void>();
  const emit = (): void => { listeners.forEach((fn) => fn()); };

  function loadDraft(): OnboardingDraft {
    if (!storage) return emptyDraft();
    try {
      const raw = storage.getItem(ONBOARDING_DRAFT_KEY);
      if (!raw) return emptyDraft();
      const p = JSON.parse(raw) as Partial<OnboardingDraft>;
      const step = ([1, 2, 3, 4, 5] as const).includes(p.step as OnboardingStep) ? p.step as OnboardingStep : 1;
      return {
        ...emptyDraft(),
        ...p,
        step,
        characters: Array.isArray(p.characters) ? p.characters.filter((x) => typeof x === 'string') : [],
        places: Array.isArray(p.places) ? p.places.filter((x) => typeof x === 'string') : [],
        plan: Array.isArray(p.plan) ? p.plan.filter((x) => typeof x === 'string') : [],
        skipped: Array.isArray(p.skipped) ? p.skipped.filter((x) => typeof x === 'number') : [],
        suggestions: p.suggestions && typeof p.suggestions === 'object' ? p.suggestions : {},
      };
    } catch {
      return emptyDraft();
    }
  }

  function persist(): void {
    if (!storage) return;
    try { storage.setItem(ONBOARDING_DRAFT_KEY, JSON.stringify(draft)); } catch { /* 草稿不阻断 */ }
    emit();
  }

  return {
    get(): OnboardingDraft { return { ...draft, characters: draft.characters.slice(), places: draft.places.slice(), plan: draft.plan.slice() }; },
    patch(patch: Partial<OnboardingDraft>): OnboardingDraft {
      draft = { ...draft, ...patch };
      persist();
      return draft;
    },
    setStep(step: OnboardingStep): void { draft = { ...draft, step }; persist(); },
    skipStep(step: OnboardingStep): void {
      const skipped = draft.skipped.includes(step) ? draft.skipped : [...draft.skipped, step];
      const next = (Math.min(5, step + 1) as OnboardingStep);
      draft = { ...draft, skipped, step: next };
      persist();
    },
    /** 右栏离线模板建议：紫标草稿，未采纳不写正文字段。 */
    suggest(step: OnboardingStep, items: string[]): void {
      draft = { ...draft, suggestions: { ...draft.suggestions, [step]: items } };
      persist();
    },
    adopt(step: OnboardingStep, index: number): void {
      const text = draft.suggestions[step]?.[index];
      if (!text) return;
      if (step === 1) {
        const parts = text.split('｜');
        draft = {
          ...draft,
          worldLine: parts[0] ?? text,
          tone: parts[1] ?? draft.tone,
        };
      } else if (step === 2) {
        draft = { ...draft, characters: [...draft.characters, text].slice(0, 3) };
      } else if (step === 3) {
        draft = { ...draft, places: [...draft.places, text].slice(0, 3) };
      } else if (step === 4) {
        draft = { ...draft, plan: [...draft.plan, text].slice(0, 3) };
      }
      persist();
    },
    clear(): void {
      draft = emptyDraft();
      if (storage) { try { storage.removeItem(ONBOARDING_DRAFT_KEY); } catch { /* ignore */ } }
      emit();
    },
    subscribe(fn: () => void): () => void { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

/** 离线模板「AI 帮你想」：不联网、不假装听懂；产出只是紫标草稿。 */
export function templateSuggestions(step: OnboardingStep): string[] {
  switch (step) {
    case 1: return [
      '一座被潮汐遗忘的灯塔城，雨水总在钟声后落下｜安静、克制、带一点悬疑',
      '边境驿道上的最后一家客栈，来往者都带着没说完的话｜温热、缓慢、有秘密',
    ];
    case 2: return ['守灯人 · 沉默，习惯把重要的事写进潮汐表', '带地图来的旅人 · 追问一座不存在的岛', '客栈老板 · 记得每个人的第二次到来'];
    case 3: return ['灯塔下的旧渡口', '半塌的钟楼', '潮退时才露出的石阶'];
    case 4: return ['雨夜抵达，发现钟声比昨天多响了一次', '在潮汐表里找到一行不是自己写的字', '渡口空船带回一封没有收件人的信'];
    default: return [];
  }
}

/** 纯函数：把草稿转成一次事务的写入计划（Q4：第 1 章绑 N1，无 N1 绑 N0）。 */
export function buildOnboardingPlan(draft: OnboardingDraft, options: {
  workId?: string;
  now?: string;
  idSeq?: () => string;
} = {}): OnboardingCommitPlan {
  let seq = 0;
  const uid = options.idSeq ?? (() => `ob-${Date.now().toString(36)}-${++seq}`);
  const now = options.now ?? new Date().toISOString();
  const workId = options.workId ?? uid();
  const branchId = 'main';
  const workName = draft.workName.trim() || '未命名新书';
  const worldLine = draft.worldLine.trim() || `${workName}：世界初成，故事从一处还未命名的地点开始。`;
  const tone = draft.tone.trim() || '安静、克制';
  const characters = draft.characters.filter((s) => s.trim()).slice(0, 3);
  const settingsEntries = (characters.length ? characters : ['主角 · 尚未命名']).map((name, i) => ({
    id: uid(), name, role: i === 0 ? 'protagonist' : 'supporting',
  }));
  const places = draft.places.filter((s) => s.trim()).slice(0, 3);
  const plans = draft.plan.filter((s) => s.trim()).slice(0, 3);
  const beats = [
    plans[0] || '雨夜抵达，一切从这刻开始',
    plans[1] || '第一处异样被注意到',
    plans[2] || '一个无法回头的选择',
  ];

  const nodes: TreeNode[] = [
    {
      id: 'N0', branchId, parentId: null, tier: 'major', beat: '起点',
      p_refs: [], progress: 'landed',
      snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
      factRefs: [], createdBy: 'human', createdAt: now,
    },
    ...beats.map((beat, i) => ({
      id: `N${i + 1}`, branchId, parentId: i === 0 ? 'N0' : `N${i}`, tier: 'major' as const, beat,
      p_refs: [], progress: 'planned' as const,
      snapshot: { baseSnapshotId: null, delta: { entityDiffs: [] } },
      factRefs: [], createdBy: 'human' as const, createdAt: now,
    })),
  ];
  const branch: TreeBranch = { id: branchId, workId, name: '主线', isMain: true, createdAt: now };
  const worldEventId = uid();
  const worldEvent: WorldEvent = {
    id: worldEventId,
    projectId: workId,
    branchId,
    timelineId: 'T1',
    storyTime: 0,
    type: 'world',
    entityType: 'rule',
    entityId: `world-${workId}`,
    attribute: 'premise',
    value: `${worldLine}（感觉：${tone}）`,
    valid: { from: 0, to: null },
    causeEventIds: [],
    requires: [],
    source: 'onboarding',
    contentHash: `onboarding-${worldEventId}`,
    recordedAt: now,
  } satisfies WorldEvent;

  const mapDef: MapDef | null = places.length ? {
    id: uid(), workId, worldId: 'default', width: 960, height: 600,
    coord: 'grid',
    blocks: [], places: places.map((name, i): PlaceDef => ({
      id: uid(), blockId: '', name, x: 120 + i * 180, y: 180,
      w: 96, h: 40, kind: 'site', aliases: [],
    })),
  } satisfies MapDef : null;
  const firstChapterId = uid();
  return {
    workId, workName, worldEvent, settingsEntries, mapDef, places: mapDef?.places ?? [],
    branch, nodes,
    firstChapter: {
      id: firstChapterId, title: '第 1 章 无题', nodeId: nodes[1]?.id ?? 'N0',
      paras: [{ id: uid(), text: '', ai: false }],
    },
  };
}

/** 本地一次性事务写入：先算出全部目标值，再逐键写；任何失败把已写键恢复原值。 */
export function createLocalOnboardingWriter(options: { storage?: Storage | null } = {}): OnboardingWriter {
  const storage = options.storage === undefined ? safeStorage() : options.storage;
  return {
    commit(plan) {
      if (!storage) throw new Error('存储不可用，无法写入');
      const entries: Array<[string, string]> = [];
      const pushArr = (key: string, item: unknown): void => {
        const raw = storage.getItem(key);
        let list: unknown[] = [];
        if (raw) { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) list = parsed; }
        entries.push([key, JSON.stringify([...list, item])]);
      };
      const pushObj = (key: string, workId: string, item: unknown): void => {
        const raw = storage.getItem(key);
        const obj = raw ? JSON.parse(raw) : {};
        const next = obj && typeof obj === 'object' ? { ...obj } : {};
        next[workId] = item;
        entries.push([key, JSON.stringify(next)]);
      };
      // 1. 世界设定（1 条）
      pushArr(WORLD_EVENT_STORAGE_KEY, plan.worldEvent);
      // 2. 人物（settings entries 1–3 位）
      pushArr(`${BOOK_KEYS.workPrefix}${plan.workId}:settings`, plan.settingsEntries);
      // 3. 地点（MapDef，0 个不写）
      if (plan.mapDef) pushObj(MAP_STORAGE_KEY, plan.workId, plan.mapDef);
      // 4. 节点 N0–N3 + main 枝（单键，原子）
      {
        const raw = storage.getItem(WORLD_TREE_STORAGE_KEY);
        const st = raw ? JSON.parse(raw) : {};
        const branches = Array.isArray(st.branches) ? st.branches : [];
        const nodes = Array.isArray(st.nodes) ? st.nodes : [];
        entries.push([WORLD_TREE_STORAGE_KEY, JSON.stringify({
          ...st, branches: [...branches, plan.branch], nodes: [...nodes, ...plan.nodes],
        })]);
      }
      // 5. 建书 + 第 1 章（空正文，绑 N1/N0）
      const stamp = plan.worldEvent.recordedAt;
      pushObj(BOOK_KEYS.works, plan.workId, {
        id: plan.workId, name: plan.workName, createdAt: stamp,
        updatedAt: stamp, pinned: false, worldTreeEnabled: true,
      });
      entries.push([`${BOOK_KEYS.workPrefix}${plan.workId}`, JSON.stringify({
        docs: [plan.firstChapter], activeId: plan.firstChapter.id,
        exportOpts: { indent: true, blank: true, skipEmpty: true }, trash: [],
        activeBranchId: 'main',
      })]);
      entries.push([LS_KEYS.workspace, JSON.stringify({
        docs: [plan.firstChapter], activeId: plan.firstChapter.id,
        exportOpts: { indent: true, blank: true, skipEmpty: true }, trash: [],
        activeBranchId: 'main',
      })]);

      // 快照 → 全量写入 → 失败回滚
      const before = entries.map(([k]) => [k, storage.getItem(k)] as const);
      const written: string[] = [];
      try {
        for (const [k, v] of entries) {
          storage.setItem(k, v);
          written.push(k);
        }
      } catch (err) {
        for (let i = written.length - 1; i >= 0; i--) {
          const key = written[i];
          if (!key) continue;
          const prev = before.find(([k]) => k === key)?.[1];
          try {
            if (prev === null || prev === undefined) storage.removeItem(key);
            else storage.setItem(key, prev);
          } catch { /* 尽力回滚 */ }
        }
        throw err;
      }
    },
  };
}

/** 写入入口：失败保留草稿并回传可展示的错误，成功清草稿。 */
export async function commitOnboarding(
  draft: OnboardingDraft,
  store: ReturnType<typeof createOnboardingStore>,
  writer: OnboardingWriter,
  options: { workId?: string; now?: string; idSeq?: () => string } = {},
): Promise<{ ok: true; plan: OnboardingCommitPlan } | { ok: false; error: string }> {
  const plan = buildOnboardingPlan(draft, options);
  try {
    await writer.commit(plan);
    store.clear();
    return { ok: true, plan };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
