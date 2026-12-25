/**
 * F12：设置里的「当前模型 / 模型提供商」状态 + 纯逻辑（原 shell/model-settings.ts 的 DOM 部分
 * 已拆到 ModelSettingsPanel.tsx，这里零 DOM，只做快照 store + 动作）。
 *
 * - 纯逻辑全部复用：provider-store.ts / model-picker.ts / @novel/dream-core（校验、协议、适配器）；
 *   与旧设置页同一份 localStorage 键。
 * - 安全边界：ProviderConfig 里永远没有密钥字段；密钥经 SecretVaultPort（桌面系统钥匙串 / 浏览器
 *   会话内存）存取；快照只暴露「有没有密钥 / 是否在钥匙串」，绝不暴露密钥原文。
 * - shell/model-settings.ts 已退化为门面（re-export 本文件），app.js 的 import 不变。
 */

import {
  API_PROTOCOLS,
  baseUrlCredentialHint,
  createModelAdapter,
  createOllamaAdapter,
  fetchProviderModels,
  fetchOllamaModels,
  isLoopbackUrl,
  normalizeProviderBaseUrl,
  protocolLabel,
  removeProvider,
  upsertProvider,
  type ApiProtocol,
  type ModelAdapter,
  type ModelEntry,
  type ProviderConfig,
  type ProviderDraft,
  type ProviderErrors,
} from '@novel/dream-core';
import {
  explainOfflineFallback,
  loadProviders,
  loadSelection,
  nextSelectionAfterProviderSave,
  resolveEffectiveModel,
  saveProviders,
  saveSelection,
  type EffectiveModel,
  type ModelSelection,
} from '../../../provider-store.js';
import { buildModelPicker, decodeModelValue, type ModelPicker } from '../../../model-picker.js';
import { getDesktopFetch } from '../../../data/desktop-fetch.js';
import { createSecretVault, isPersistentVault, type SecretVaultPort } from '../../../data/secret-vault.js';
import {
  SecretRevisions,
  createKeyedQueue,
  decideHydrate,
  decideSaveVaultOp,
  type KeyedQueue,
} from '../../../data/secret-sync.js';
import { recordError } from '../../../shell/error-log.js';

/* ================= 模块状态（单例） ================= */

let providers: ProviderConfig[] = [];
let selection: ModelSelection = { kind: 'mock' };
/** 当前会话可用的密钥缓存（键为 providerId）。绝不写 localStorage / SQLite，绝不回显。 */
const secrets: Record<string, string> = {};
const vault: SecretVaultPort = createSecretVault();
const storedInKeychain = new Set<string>();
let secretRevisions = new SecretRevisions();
let vaultQueue: KeyedQueue = createKeyedQueue();
let modelDraft = '';
let form: 'add' | string | null = null;
let vaultNotice = '';
let initialized = false;
let loaded = false;
let onChange: (() => void) | null = null;

/* ================= 快照（React 只读） ================= */

export interface ProviderVM {
  config: ProviderConfig;
  inUse: boolean;
  hasKey: boolean;
  inKeychain: boolean;
  protocolLabel: string;
  modelCountText: string;
  keyLabel: string;
  keyClass: string;
}

export interface ModelSettingsSnapshot {
  providers: readonly ProviderConfig[];
  selection: ModelSelection;
  modelDraft: string;
  form: 'add' | string | null;
  picker: ModelPicker;
  manualModels: readonly ModelEntry[];
  statusText: string;
  statusClass: string;
  providerCountText: string;
  providerVMs: readonly ProviderVM[];
  vaultNotice: string;
  persistent: boolean;
  keyFlags: Record<string, { hasKey: boolean; inKeychain: boolean }>;
}

const listeners = new Set<() => void>();
let snapshot: ModelSettingsSnapshot | null = null;

function keyConfigured(providerId: string): boolean {
  return Boolean((secrets[providerId] ?? '').trim());
}

function currentEffective(): EffectiveModel {
  return resolveEffectiveModel(selection, providers, secrets);
}

function statusText(): string {
  const eff = currentEffective();
  const sel = selection;
  if (eff.kind === 'provider') {
    return `当前生效：${eff.provider.name} · ${eff.modelId}（AI 生成）`;
  }
  if (sel.kind === 'mock') return '当前生效：离线模板（非 AI 生成）';
  const provider = providers.find((p) => p.id === sel.providerId);
  if (!provider) return '所选提供商已不存在，已回到离线模板';
  if (!sel.modelId.trim()) return '请选择或输入模型 ID，当前以离线模板运行';
  if (provider.protocol !== 'ollama-native' && !keyConfigured(provider.id)) {
    return '该提供商尚未填写 API 密钥，当前以离线模板运行；在下方「模型提供商」里编辑并填入密钥后自动生效';
  }
  return '当前生效：离线模板（非 AI 生成）';
}

function buildSnapshot(): ModelSettingsSnapshot {
  const eff = currentEffective();
  const fallback = eff.kind === 'provider' ? null : explainOfflineFallback(selection, providers, secrets);
  const persistent = isPersistentVault();
  const picker = buildModelPicker(providers, selection);
  const providerVMs: ProviderVM[] = providers.map((p) => {
    const inUse = selection.kind === 'provider' && selection.providerId === p.id;
    const hasKey = keyConfigured(p.id);
    let keyLabel: string;
    let keyClass: string;
    if (p.protocol === 'ollama-native') {
      keyLabel = '本机 Ollama 无需密钥';
      keyClass = 'is-ok';
    } else {
      keyLabel = !hasKey
        ? '未填密钥'
        : !persistent
          ? '密钥已填（仅内存）'
          : storedInKeychain.has(p.id)
            ? '已保存在系统钥匙串'
            : '密钥已填（仅本次会话）';
      keyClass = hasKey ? 'is-ok' : 'is-missing';
    }
    return {
      config: p,
      inUse,
      hasKey,
      inKeychain: storedInKeychain.has(p.id),
      protocolLabel: protocolLabel(p.protocol),
      modelCountText: `${p.models.length} 个模型`,
      keyLabel,
      keyClass,
    };
  });
  const keyFlags: Record<string, { hasKey: boolean; inKeychain: boolean }> = {};
  for (const p of providers) {
    keyFlags[p.id] = { hasKey: keyConfigured(p.id), inKeychain: storedInKeychain.has(p.id) };
  }
  const normalizedForm = form === null ? null : form === 'add' || providers.some((p) => p.id === form) ? form : null;
  return {
    providers: providers.slice(),
    selection,
    modelDraft,
    form: normalizedForm,
    picker,
    manualModels: picker.manualProvider ? picker.manualProvider.models : [],
    statusText: statusText(),
    statusClass: eff.kind === 'provider' ? 'is-live' : fallback ? 'is-warn' : '',
    providerCountText: `${providers.length} 个`,
    providerVMs,
    vaultNotice,
    persistent,
    keyFlags,
  };
}

/** 从 localStorage 读一次（快照在 init 之前被订阅时也能看到已保存的提供商）。 */
function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  providers = loadProviders();
  selection = loadSelection();
  modelDraft = selection.kind === 'provider' ? selection.modelId : '';
}

export function getModelSettingsSnapshot(): ModelSettingsSnapshot {
  ensureLoaded();
  if (!snapshot) snapshot = buildSnapshot();
  return snapshot;
}

export function subscribeModelSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(callChange = false): void {
  snapshot = buildSnapshot();
  for (const l of [...listeners]) l();
  if (callChange && onChange) onChange();
}

/* ================= 密钥保险箱联动 ================= */

function hideVaultNotice(): void {
  if (vaultNotice === '') return;
  vaultNotice = '';
  emit(false);
}

function showVaultNotice(text: string): void {
  vaultNotice = text;
  emit(false);
}

/**
 * 写入保险箱（桌面端 → 系统钥匙串），按 providerId 排队执行；失败只记录并降级为会话内存。
 * `rev` 为发起时的密钥版本号：若期间用户又清除 / 删除 / 改成了别的值，则过期失败不再提示。
 */
function persistSecret(providerId: string, value: string, rev: number): void {
  void vaultQueue.run(providerId, async () => {
    try {
      await vault.saveSecret(providerId, value);
      if (secretRevisions.current(providerId) === rev) hideVaultNotice();
    } catch (err) {
      recordError('secret.vault', err, 'provider=' + providerId);
      if (secretRevisions.current(providerId) !== rev) return;
      storedInKeychain.delete(providerId);
      showVaultNotice(
        '新密钥未能写入系统钥匙串，仅保存在本次会话内存（刷新期间有效）；钥匙串中可能仍保留此前保存的旧密钥，详情见下方「错误日志」。',
      );
    }
  });
}

/** 从保险箱删除密钥（按 providerId 排队）；失败只提示并记录（不包含密钥文本）。 */
function removeStoredSecret(providerId: string, rev: number, failureNotice: string): void {
  void vaultQueue.run(providerId, async () => {
    try {
      await vault.deleteSecret(providerId);
      if (secretRevisions.current(providerId) === rev) hideVaultNotice();
    } catch (err) {
      recordError('secret.vault', err, 'provider=' + providerId);
      if (secretRevisions.current(providerId) !== rev) return;
      showVaultNotice(failureNotice);
    }
  });
}

async function hydrateSecrets(): Promise<void> {
  if (!isPersistentVault()) return;
  let changed = false;
  for (const p of providers.slice()) {
    if (p.protocol === 'ollama-native') continue;
    const rev = secretRevisions.current(p.id);
    try {
      const stored = await vault.getSecret(p.id);
      const current = providers.find((x) => x.id === p.id);
      const decision = decideHydrate({
        capturedRev: rev,
        currentRev: secretRevisions.current(p.id),
        exists: Boolean(current),
        protocol: current ? current.protocol : '',
        value: stored,
      });
      if (decision.action !== 'apply') continue;
      if (secrets[p.id] !== decision.value) {
        secrets[p.id] = decision.value;
        changed = true;
      }
      storedInKeychain.add(p.id);
    } catch (err) {
      if (secretRevisions.current(p.id) !== rev) continue;
      const current = providers.find((x) => x.id === p.id);
      if (!current || current.protocol === 'ollama-native') continue;
      recordError('secret.vault', err, 'provider=' + p.id);
      showVaultNotice('系统钥匙串读取失败，本次会话可能需要重新填写密钥；详情见下方「错误日志」。');
    }
  }
  if (changed) emit(true);
}

/* ================= 对外摘要 / 适配器（app.js 用） ================= */

export interface ModelSummary {
  /** live = 真 AI 生效；warn = 选了提供商但退化到离线模板；offline = 显式离线模板 */
  tone: 'live' | 'warn' | 'offline';
  text: string;
  detail: string;
}

export function getModelSummary(): ModelSummary {
  const eff = currentEffective();
  const sel = selection;
  if (eff.kind === 'provider') {
    return {
      tone: 'live',
      text: `${eff.provider.name} · ${eff.modelId}`,
      detail: `当前模型：${eff.provider.name} · ${eff.modelId}（AI 生成）`,
    };
  }
  if (sel.kind === 'mock') {
    return { tone: 'offline', text: '离线模板', detail: '当前模型：离线模板（非 AI 生成）' };
  }
  const provider = providers.find((p) => p.id === sel.providerId);
  const fallback = explainOfflineFallback(sel, providers, secrets);
  const text = provider
    ? `${provider.name}${sel.modelId.trim() ? ' · ' + sel.modelId.trim() : ''}`
    : '离线模板';
  return {
    tone: 'warn',
    text,
    detail: fallback ? `当前未生效：${fallback.text}` : '当前模型：离线模板（非 AI 生成）',
  };
}

/** 由当前生效配置构造适配器；离线模板/缺密钥/配置不合法时返回 null。 */
export function getActiveAdapter(): ModelAdapter | null {
  const eff = currentEffective();
  if (eff.kind !== 'provider') return null;
  try {
    const fetchImpl = getDesktopFetch();
    if (eff.provider.protocol === 'ollama-native') {
      return createOllamaAdapter(
        {
          providerName: eff.provider.name,
          baseUrl: eff.provider.baseUrl,
          modelId: eff.modelId,
        },
        { fetchImpl },
      );
    }
    return createModelAdapter(
      {
        providerName: eff.provider.name,
        baseUrl: eff.provider.baseUrl,
        protocol: eff.provider.protocol,
        modelId: eff.modelId,
        apiKey: eff.apiKey,
      },
      { fetchImpl },
    );
  } catch {
    return null;
  }
}

/* ================= 状态变更（唯一入口） ================= */

function commit(nextProviders: ProviderConfig[], nextSelection: ModelSelection): void {
  providers = nextProviders;
  selection = nextSelection;
  modelDraft = selection.kind === 'provider' ? selection.modelId : '';
  saveProviders(providers);
  saveSelection(selection);
  emit(true);
}

/* ---- 当前模型 ---- */

/** picker change：返回是否需要把焦点移到模型 ID 输入框（手动输入分支）。 */
export function pickModelValue(value: string): { focusModelId: boolean } {
  const decoded = decodeModelValue(value);
  if (!decoded) {
    emit(false);
    return { focusModelId: false };
  }
  if (decoded.kind === 'mock') {
    modelDraft = '';
    commit(providers, { kind: 'mock' });
    return { focusModelId: false };
  }
  if (decoded.kind === 'invalid') {
    emit(false);
    return { focusModelId: false };
  }
  if (decoded.kind === 'provider') {
    modelDraft = decoded.modelId;
    commit(providers, { kind: 'provider', providerId: decoded.providerId, modelId: decoded.modelId });
    return { focusModelId: false };
  }
  // 手动输入：已在该提供商 → 仅聚焦输入框，保留当前 modelId / draft
  if (selection.kind === 'provider' && selection.providerId === decoded.providerId) {
    return { focusModelId: true };
  }
  // 换到别的提供商 → 空 modelId 等用户输入
  modelDraft = '';
  commit(providers, { kind: 'provider', providerId: decoded.providerId, modelId: '' });
  return { focusModelId: true };
}

export function setModelDraft(value: string): void {
  if (modelDraft === value) return;
  modelDraft = value;
  emit(false);
}

export function commitModelId(): void {
  if (selection.kind !== 'provider') return;
  const value = modelDraft.trim();
  if (value === selection.modelId) {
    if (modelDraft !== value) {
      modelDraft = value;
      emit(false);
    }
    return;
  }
  commit(providers, { kind: 'provider', providerId: selection.providerId, modelId: value });
}

/* ---- 提供商 ---- */

export function openProviderForm(mode: 'add' | string): void {
  form = mode;
  emit(false);
}

export function cancelProviderForm(): void {
  if (form === null) return;
  form = null;
  emit(false);
}

export function deleteProviderById(id: string): void {
  const p = providers.find((x) => x.id === id);
  if (!p) return;
  const nextProviders = removeProvider(providers, p.id);
  delete secrets[p.id];
  storedInKeychain.delete(p.id);
  const rev = secretRevisions.bump(p.id);
  const nextSelection: ModelSelection =
    selection.kind === 'provider' && selection.providerId === p.id ? { kind: 'mock' } : selection;
  if (form === p.id) form = null;
  commit(nextProviders, nextSelection);
  removeStoredSecret(
    p.id,
    rev,
    '已删除该提供商，但未能从系统钥匙串清除对应密钥；可在系统钥匙串中搜索 com.ainovelstudio.desktop 手动删除（详情见错误日志）。',
  );
}

export interface ProviderSaveInput {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  models: ModelEntry[];
  keyInput: string;
}

export type ProviderSaveResult = { ok: true } | { ok: false; errors: ProviderErrors };

export function saveProviderForm(input: ProviderSaveInput): ProviderSaveResult {
  const editing = form === 'add' ? undefined : providers.find((p) => p.id === form);
  const draft: ProviderDraft = {
    id: input.id,
    name: input.name,
    baseUrl: input.baseUrl,
    protocol: input.protocol,
    models: input.models.map((m) => ({ ...m })),
  };
  const result = upsertProvider(providers, draft, editing?.id);
  if (!result.ok) return { ok: false, errors: result.errors };
  const providerId = result.provider.id;
  const freshKey = input.keyInput.trim();
  const op = decideSaveVaultOp({
    nextProtocol: result.provider.protocol,
    prevProtocol: editing ? editing.protocol : null,
    freshKey,
    hadMemoryKey: keyConfigured(providerId),
    wasInKeychain: storedInKeychain.has(providerId),
  });
  if (op.action === 'set') {
    secrets[providerId] = op.value;
    if (isPersistentVault()) storedInKeychain.add(providerId);
  } else if (op.action === 'delete') {
    delete secrets[providerId];
    storedInKeychain.delete(providerId);
  }
  const rev = op.action === 'none' ? secretRevisions.current(providerId) : secretRevisions.bump(providerId);
  const nextSelection = nextSelectionAfterProviderSave(selection, result.provider, !editing);
  form = null;
  commit(result.providers, nextSelection);
  if (op.action === 'set') {
    persistSecret(providerId, op.value, rev);
  } else if (op.action === 'delete') {
    removeStoredSecret(
      providerId,
      rev,
      '已将提供商改为「本机 Ollama（无需密钥）」，但未能从系统钥匙串清除此前保存的旧密钥；请重试，或在系统钥匙串中搜索 com.ainovelstudio.desktop 手动删除（详情见错误日志）。',
    );
  }
  return { ok: true };
}

/** 「清除密钥」两击确认后调用：清会话内存 + 钥匙串 + 刷新状态。 */
export function clearProviderKey(providerId: string): void {
  if (!keyConfigured(providerId) && !storedInKeychain.has(providerId)) return;
  delete secrets[providerId];
  storedInKeychain.delete(providerId);
  const rev = secretRevisions.bump(providerId);
  emit(true);
  removeStoredSecret(
    providerId,
    rev,
    '已清除本次会话中的密钥，但未能从系统钥匙串删除；请重试，或在系统钥匙串中搜索 com.ainovelstudio.desktop 手动删除。',
  );
}

export interface ProviderModelsRequest {
  baseUrl: string;
  protocol: string;
  keyInput: string;
  providerId: string | null;
}

export type ProviderModelsResult =
  | { ok: true; models: ModelEntry[]; notice: string }
  | { ok: false; message: string };

/** 表单「获取可用模型」：校验 → 调远端目录；失败写错误日志（脱敏）。 */
export async function requestProviderModels(input: ProviderModelsRequest): Promise<ProviderModelsResult> {
  const baseUrl = input.baseUrl;
  const protocol = input.protocol;
  if (baseUrlCredentialHint(baseUrl) !== null) {
    return { ok: false, message: '请先把地址里的密钥/令牌移到下方「API 密钥」输入框后再获取模型。' };
  }
  if (normalizeProviderBaseUrl(baseUrl) === null) {
    return { ok: false, message: 'API 地址不合法，需要以 http:// 或 https:// 开头的完整地址' };
  }
  const local = protocol === 'ollama-native';
  if (local && !isLoopbackUrl(baseUrl)) {
    return { ok: false, message: '本机 Ollama 只支持 loopback 地址，如 http://127.0.0.1:11434' };
  }
  const key = input.keyInput.trim() || (input.providerId ? (secrets[input.providerId] ?? '').trim() : '');
  if (!local && !key) {
    return { ok: false, message: '请先填写 API 密钥' };
  }
  const task: Promise<ModelEntry[]> = local
    ? fetchOllamaModels({ baseUrl }, { fetchImpl: getDesktopFetch() })
    : fetchProviderModels({ baseUrl, protocol: protocol as ApiProtocol, apiKey: key }, { fetchImpl: getDesktopFetch() });
  try {
    const fetched = await task;
    if (fetched.length === 0) {
      return { ok: true, models: [], notice: '接口未返回模型，可手动添加模型 ID' };
    }
    return { ok: true, models: fetched, notice: `已获取 ${fetched.length} 个模型` };
  } catch (err: unknown) {
    const raw = err instanceof Error ? err.message : String(err);
    const unreachable = /error sending request|failed to fetch|ECONNREFUSED|Connection refused/i.test(raw);
    const message =
      raw +
      (unreachable
        ? '\n（请求没有到达模型服务：请确认服务已启动、端口正确；若终端设置过 http_proxy / https_proxy，请确认代理可用）'
        : '');
    recordError('model.fetch', err, 'protocol=' + protocol + ' baseUrl=' + baseUrl);
    return { ok: false, message };
  }
}

/* ================= 初始化 ================= */

export interface ModelSettingsOptions {
  /** 提供商 / 选中模型 / 密钥变化后回调（用于刷新状态条上的当前模型标签） */
  onChange?: () => void;
}

export function initModelSettings(opts: ModelSettingsOptions = {}): void {
  if (initialized) {
    if (opts.onChange) onChange = opts.onChange;
    return;
  }
  onChange = opts.onChange ?? null;
  initialized = true;
  ensureLoaded();
  emit(false);
  void hydrateSecrets();
}

/** 供测试或调试查看该提供商当前是否有可用密钥（不返回值本身）。 */
export function hasSessionKey(providerId: string): boolean {
  return keyConfigured(providerId);
}

/** 仅测试用：把单例状态清回初始（避免测试间串味）。 */
export function resetModelSettings(): void {
  providers = [];
  selection = { kind: 'mock' };
  for (const k of Object.keys(secrets)) delete secrets[k];
  storedInKeychain.clear();
  secretRevisions = new SecretRevisions();
  vaultQueue = createKeyedQueue();
  modelDraft = '';
  form = null;
  vaultNotice = '';
  initialized = false;
  loaded = false;
  onChange = null;
  snapshot = null;
}

export { API_PROTOCOLS };
