/**
 * 模型提供商偏好持久化 —— 仿 theme.ts 的可注入 storage 写法。
 *
 * 安全边界（与 providers.ts 一致）：
 * - ProviderConfig 里永远没有密钥字段；持久化键只有 providers 与 selection。
 * - API 密钥不进本层任何存储键：桌面端由系统钥匙串经 SecretVaultPort 保存（启动时水合到
 *   会话缓存 secrets），浏览器端只存在于会话内存 secrets（Record<providerId, key>）；不落盘、不回显。
 */

import { parseProviderList, serializeProviderList, type ProviderConfig } from '@novel/dream-core';

export const PROVIDERS_STORAGE_KEY = 'dream-shell.providers';
export const SELECTION_STORAGE_KEY = 'dream-shell.model-selection';

export interface ProviderStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type ModelSelection =
  | { kind: 'mock' }
  | { kind: 'provider'; providerId: string; modelId: string };

export type EffectiveModel =
  | { kind: 'mock' }
  | { kind: 'provider'; provider: ProviderConfig; modelId: string; apiKey: string };

function safeLocalStorage(): ProviderStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function store(storage?: ProviderStorage | null): ProviderStorage | null {
  return storage === undefined ? safeLocalStorage() : storage;
}

export function loadProviders(storage?: ProviderStorage | null): ProviderConfig[] {
  const s = store(storage);
  if (!s) return parseProviderList(null);
  try {
    return parseProviderList(s.getItem(PROVIDERS_STORAGE_KEY));
  } catch {
    return parseProviderList(null);
  }
}

/** 写 JSON；隐私模式 / 配额满时静默，仅本次会话生效。 */
export function saveProviders(list: ProviderConfig[], storage?: ProviderStorage | null): void {
  const s = store(storage);
  if (!s) return;
  try {
    s.setItem(PROVIDERS_STORAGE_KEY, serializeProviderList(list));
  } catch {
    // 忽略
  }
}

/** 无记录 / 坏 JSON / 结构非法 → { kind: 'mock' }；modelId 缺失 → ''（等用户输入）。 */
export function loadSelection(storage?: ProviderStorage | null): ModelSelection {
  const s = store(storage);
  if (!s) return { kind: 'mock' };
  try {
    const raw = s.getItem(SELECTION_STORAGE_KEY);
    if (!raw) return { kind: 'mock' };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'mock' };
    const o = parsed as Record<string, unknown>;
    if (o.kind !== 'provider') return { kind: 'mock' };
    const providerId = typeof o.providerId === 'string' ? o.providerId.trim() : '';
    if (!providerId) return { kind: 'mock' };
    const modelId = typeof o.modelId === 'string' ? o.modelId.trim() : '';
    return { kind: 'provider', providerId, modelId };
  } catch {
    return { kind: 'mock' };
  }
}

export function saveSelection(sel: ModelSelection, storage?: ProviderStorage | null): void {
  const s = store(storage);
  if (!s) return;
  try {
    s.setItem(SELECTION_STORAGE_KEY, JSON.stringify(sel));
  } catch {
    // 忽略
  }
}

/**
 * 由 (selection, providers, secrets) 派生唯一生效模型：
 * provider 不存在 / modelId 空 → 离线模板；
 * 需要密钥的协议还要求 apiKey trim 后非空，但 ollama-native（本机模型）豁免密钥门槛。
 */
export function resolveEffectiveModel(
  selection: ModelSelection,
  providers: ProviderConfig[],
  secrets: Record<string, string>,
): EffectiveModel {
  if (selection.kind === 'mock') return { kind: 'mock' };
  const provider = providers.find((p) => p.id === selection.providerId);
  if (!provider) return { kind: 'mock' };
  const modelId = selection.modelId.trim();
  if (!modelId) return { kind: 'mock' };
  const apiKey = (secrets[provider.id] ?? '').trim();
  // 本机 Ollama 不需要密钥：即使 secrets 里没有也照常生效。
  if (provider.protocol !== 'ollama-native' && !apiKey) return { kind: 'mock' };
  return { kind: 'provider', provider, modelId, apiKey };
}

/**
 * 当「用户明明选了提供商/模型」却仍退化到离线模板时，给出说人话的原因与下一步。
 * 典型场景：还没填过 API 密钥（浏览器端刷新后会话内存清空、钥匙串中也没有记录）→ 用户以为还在用真 AI，
 * 实际回复来自固定模板脚本，显得「换好了真实 API 还是很机械」。
 * 显式离线模板（selection.kind === 'mock'）不算退化，返回 null。
 */
export interface OfflineFallback {
  kind: 'provider-missing' | 'model-missing' | 'key-missing';
  text: string;
  cta: string;
}

export function explainOfflineFallback(
  selection: ModelSelection,
  providers: ProviderConfig[],
  secrets: Record<string, string>,
): OfflineFallback | null {
  if (selection.kind === 'mock') return null;
  const provider = providers.find((p) => p.id === selection.providerId);
  if (!provider) {
    return { kind: 'provider-missing', text: '所选提供商已不存在，现在跑的是离线模板（固定剧本）。点右侧回设置重新选一个。', cta: '去设置' };
  }
  if (!selection.modelId.trim()) {
    return { kind: 'model-missing', text: '还没选模型 ID，现在跑的是离线模板（固定剧本）。点右侧挑一个模型，或直接输入模型 ID。', cta: '去设置' };
  }
  // 本机 Ollama 豁免密钥：不要误报「未填密钥」把 live 状态说成离线模板。
  if (provider.protocol !== 'ollama-native' && !(secrets[provider.id] ?? '').trim()) {
    return {
      kind: 'key-missing',
      text: `已选「${provider.name} · ${selection.modelId}」，但当前没有可用的 API 密钥——桌面端请确认密钥已保存到系统钥匙串，浏览器端刷新后需重新填写；现在跑的是离线模板（固定剧本）。`,
      cta: '去填密钥',
    };
  }
  return null;
}

/**
 * 保存提供商后的选中策略（修复：填密钥保存不再覆盖已选模型，含目录外 modelId）：
 * - 选择指向该提供商且 modelId 非空 → 原样保留（目录外 ID 也保留）；
 * - 选择指向该提供商但 modelId 为空 → 补第一个目录模型（无目录则保持空等用户输入）；
 * - 选择指向其他提供商 → 不动当前选择；
 * - 选择为离线模板 → 仅「新增」提供商时自动选中它；编辑不打断用户显式选择的离线模板。
 */
export function nextSelectionAfterProviderSave(
  selection: ModelSelection,
  provider: ProviderConfig,
  isNew: boolean,
): ModelSelection {
  if (selection.kind === 'provider') {
    if (selection.providerId !== provider.id) return selection;
    if (selection.modelId.trim()) return selection;
    return { kind: 'provider', providerId: provider.id, modelId: provider.models[0]?.id ?? '' };
  }
  if (!isNew) return selection;
  return { kind: 'provider', providerId: provider.id, modelId: provider.models[0]?.id ?? '' };
}
