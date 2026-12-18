/**
 * v0.1 壳层设置里的「当前模型 / 模型提供商」模块（BYOK）。
 *
 * - 纯逻辑全部复用：provider-store.ts（选中/生效/持久化）、model-picker.ts（聚合下拉）、
 *   @novel/dream-core（校验、协议、适配器）；与旧 React 设置页使用同一份 localStorage 键，
 *   之前保存过的提供商与当前模型选择会直接出现在这里。
 * - 安全边界：ProviderConfig 里永远没有密钥字段；API 密钥经 SecretVaultPort（secret-vault.ts）
 *   存取——桌面端写入系统钥匙串（KeyringVault：macOS 钥匙串 / Windows 凭据管理器），启动时
 *   水合到本模块的会话缓存 secrets；浏览器端仅存在该会话内存中。
 *   密钥不写 localStorage / SQLite、不回显、不进错误日志（错误日志只记 provider id）。
 * - 本模块只管设置 UI 与状态；真正调用模型由 app.js 通过 getActiveAdapter() 取适配器。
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
} from '../provider-store.js';
import { buildModelPicker, decodeModelValue } from '../model-picker.js';
import { getDesktopFetch } from '../data/desktop-fetch.js';
import { createSecretVault, isPersistentVault, type SecretVaultPort } from '../data/secret-vault.js';
import {
  SecretRevisions,
  createKeyedQueue,
  decideHydrate,
  decideSaveVaultOp,
  type KeyedQueue,
} from '../data/secret-sync.js';
import { recordError } from './error-log.js';

/* ================= 模块状态（单例） ================= */

let providers: ProviderConfig[] = [];
let selection: ModelSelection = { kind: 'mock' };
/**
 * 当前会话可用的密钥缓存（键为 providerId）：桌面端启动时由系统钥匙串水合，
 * 浏览器端只在本次会话内存。绝不写 localStorage / SQLite，绝不回显。
 */
const secrets: Record<string, string> = {};
/** 密钥保险箱：桌面端 → 系统钥匙串；浏览器端 → 会话内存。 */
const vault: SecretVaultPort = createSecretVault();
/** 已知确实保存在系统钥匙串中的 providerId（水合 / 写入成功才加入）；只影响展示文案，不存密钥。 */
const storedInKeychain = new Set<string>();
/** 每个 providerId 的密钥版本号：本地变更会 bump，在途水合结果版本不一致即丢弃（防旧值顶掉新值）。 */
const secretRevisions = new SecretRevisions();
/** 按 providerId 串行化钥匙串写操作（保存 / 删除），避免慢授权弹窗导致乱序完成。 */
const vaultQueue: KeyedQueue = createKeyedQueue();
let modelDraft = '';
let form: 'add' | string | null = null;
let initialized = false;
let onChange: (() => void) | null = null;

interface Dom {
  picker: HTMLSelectElement;
  manualField: HTMLElement;
  modelId: HTMLInputElement;
  modelList: HTMLDataListElement;
  status: HTMLElement;
  count: HTMLElement;
  list: HTMLElement;
  add: HTMLButtonElement;
  formWrap: HTMLElement;
  vaultNotice: HTMLElement;
}

let dom: Dom | null = null;

/* ================= 小工具 ================= */

function $id<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function notify(): void {
  if (onChange) onChange();
}

/* ================= 密钥保险箱联动 ================= */

/** 该提供商当前是否有可用密钥（只看有无，绝不返回值本身）。 */
function keyConfigured(providerId: string): boolean {
  return Boolean((secrets[providerId] ?? '').trim());
}

function hideVaultNotice(): void {
  if (!dom) return;
  dom.vaultNotice.textContent = '';
  dom.vaultNotice.hidden = true;
}

function showVaultNotice(text: string): void {
  if (!dom) return;
  dom.vaultNotice.textContent = text;
  dom.vaultNotice.hidden = false;
}

/**
 * 写入保险箱（桌面端 → 系统钥匙串），按 providerId 排队执行；失败只记录并降级为会话内存，不影响本次使用。
 * `rev` 为发起时的密钥版本号：若期间用户又清除 / 删除 / 改成了别的值，则过期失败不再弹提示、不动新状态。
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
      renderProviders();
    }
  });
}

/** 从保险箱删除密钥（按 providerId 排队）；内存缓存已由调用方清除，失败只提示并记录（不包含密钥文本）。 */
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

/**
 * 启动时从系统钥匙串把已保存的密钥水合到会话缓存：不阻塞渲染；
 * 单个提供商读取失败只记录（provider id）并退回会话内存（留空即视为未填）。
 * 每个 id 在 await 前 capture 版本号：await 期间用户若保存了新密钥 / 清除 / 删除 / 改成本机 Ollama，
 * 版本号已变 → 丢弃这次（可能已过期的）钥匙串读结果，绝不覆盖会话里的新状态。
 */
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
      // 过期请求的失败不再提示（用户已经做了新的密钥操作）；提供商已删除 / 改成本机 Ollama 时也不提示。
      if (secretRevisions.current(p.id) !== rev) continue;
      const current = providers.find((x) => x.id === p.id);
      if (!current || current.protocol === 'ollama-native') continue;
      recordError('secret.vault', err, 'provider=' + p.id);
      showVaultNotice('系统钥匙串读取失败，本次会话可能需要重新填写密钥；详情见下方「错误日志」。');
    }
  }
  if (changed) {
    renderAll();
    notify();
  }
}

/* ================= 状态派生 ================= */

function currentEffective(): EffectiveModel {
  return resolveEffectiveModel(selection, providers, secrets);
}

export interface ModelSummary {
  /** live = 真 AI 生效；warn = 选了提供商但退化到离线模板；offline = 显式离线模板 */
  tone: 'live' | 'warn' | 'offline';
  /** 状态条短标签 */
  text: string;
  /** tooltip 完整说明 */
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
    // 桌面（Tauri）下注入 plugin-http 的 fetch（Rust 网络栈，无 CORS，支持流式）；
    // 浏览器下为 undefined，适配器回退 globalThis.fetch。
    const fetchImpl = getDesktopFetch();
    // 本机 Ollama 走原生通道（NDJSON + 无需密钥），其余协议仍是 BYOK 三协议适配器。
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

/* ================= 状态变更（唯一入口） ================= */

function commit(nextProviders: ProviderConfig[], nextSelection: ModelSelection): void {
  providers = nextProviders;
  selection = nextSelection;
  modelDraft = selection.kind === 'provider' ? selection.modelId : '';
  saveProviders(providers);
  saveSelection(selection);
  renderAll();
  notify();
}

/* ================= 渲染：当前模型 ================= */

function renderPicker(): void {
  if (!dom) return;
  const picker = buildModelPicker(providers, selection);

  dom.picker.textContent = '';
  for (const o of picker.topOptions) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    if (o.kind === 'invalid') opt.disabled = true;
    dom.picker.appendChild(opt);
  }
  for (const g of picker.groups) {
    const og = document.createElement('optgroup');
    og.label = g.label;
    for (const o of g.options) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      og.appendChild(opt);
    }
    dom.picker.appendChild(og);
  }
  dom.picker.value = picker.currentValue;

  const manual = picker.manualProvider;
  dom.manualField.hidden = !manual;
  dom.modelList.textContent = '';
  if (manual) {
    for (const m of manual.models) {
      const opt = document.createElement('option');
      opt.value = m.id;
      if (m.label) opt.label = m.label;
      dom.modelList.appendChild(opt);
    }
  }
  dom.modelId.value = modelDraft;
}

function focusModelId(): void {
  window.setTimeout(() => {
    if (!dom || dom.manualField.hidden) return;
    dom.modelId.focus();
  }, 0);
}

function onPickerChange(): void {
  if (!dom) return;
  const decoded = decodeModelValue(dom.picker.value);
  if (!decoded) { renderPicker(); return; }
  if (decoded.kind === 'mock') {
    modelDraft = '';
    commit(providers, { kind: 'mock' });
    return;
  }
  if (decoded.kind === 'invalid') { renderPicker(); return; }
  if (decoded.kind === 'provider') {
    modelDraft = decoded.modelId;
    commit(providers, { kind: 'provider', providerId: decoded.providerId, modelId: decoded.modelId });
    return;
  }
  // 手动输入：已在该提供商 → 仅聚焦输入框，保留当前 modelId / draft
  if (selection.kind === 'provider' && selection.providerId === decoded.providerId) {
    focusModelId();
    return;
  }
  // 换到别的提供商 → 空 modelId 等用户输入（不预填第一个模型，datalist 才能给出全部候选）
  modelDraft = '';
  commit(providers, { kind: 'provider', providerId: decoded.providerId, modelId: '' });
  focusModelId();
}

function commitModelId(): void {
  if (selection.kind !== 'provider') return;
  const value = modelDraft.trim();
  if (value === selection.modelId) {
    modelDraft = value;
    if (dom) dom.modelId.value = value;
    return;
  }
  commit(providers, { kind: 'provider', providerId: selection.providerId, modelId: value });
}

/* ================= 渲染：模型提供商列表 ================= */

function renderProviders(): void {
  if (!dom) return;
  dom.count.textContent = `${providers.length} 个`;
  dom.list.textContent = '';

  if (providers.length === 0) {
    const li = make('li', 'ms-empty', '还没有提供商，可以添加一个自定义接口。');
    dom.list.appendChild(li);
    return;
  }

  for (const p of providers) {
    const inUse = selection.kind === 'provider' && selection.providerId === p.id;
    const hasKey = keyConfigured(p.id);
    const persistent = isPersistentVault();

    const li = make('li', 'ms-provider');
    li.dataset.providerId = p.id;

    const head = make('div', 'ms-provider-head');
    head.appendChild(make('strong', undefined, p.name));
    if (inUse) head.appendChild(make('span', 'ms-tag', '当前使用'));
    li.appendChild(head);

    const meta = make('dl', 'ms-meta');
    const addMeta = (label: string, value: string, cls?: string): void => {
      const row = make('div');
      row.appendChild(make('dt', undefined, label));
      row.appendChild(make('dd', cls, value));
      meta.appendChild(row);
    };
    addMeta('ID', p.id);
    addMeta('协议', protocolLabel(p.protocol));
    addMeta('地址', p.baseUrl, 'mono');
    addMeta('模型', `${p.models.length} 个模型`);
    if (p.protocol === 'ollama-native') {
      addMeta('密钥', '本机 Ollama 无需密钥', 'is-ok');
    } else {
      const keyLabel = !hasKey
        ? '未填密钥'
        : !persistent
          ? '密钥已填（仅内存）'
          : storedInKeychain.has(p.id)
            ? '已保存在系统钥匙串'
            : '密钥已填（仅本次会话）';
      addMeta('密钥', keyLabel, hasKey ? 'is-ok' : 'is-missing');
    }
    li.appendChild(meta);

    const actions = make('div', 'ms-actions');
    const editBtn = make('button', 'ms-btn', '编辑');
    editBtn.type = 'button';
    editBtn.dataset.msEdit = p.id;
    const delBtn = make('button', 'ms-btn is-danger', '删除');
    delBtn.type = 'button';
    delBtn.dataset.msDel = p.id;
    actions.appendChild(editBtn);
    actions.appendChild(delBtn);
    li.appendChild(actions);

    dom.list.appendChild(li);
  }
}

function deleteProvider(p: ProviderConfig): void {
  if (!window.confirm(`删除提供商「${p.name}」？`)) return;
  const nextProviders = removeProvider(providers, p.id);
  delete secrets[p.id];
  storedInKeychain.delete(p.id);
  const rev = secretRevisions.bump(p.id);
  const nextSelection: ModelSelection =
    selection.kind === 'provider' && selection.providerId === p.id ? { kind: 'mock' } : selection;
  if (form === p.id) { form = null; renderForm(); }
  commit(nextProviders, nextSelection);
  removeStoredSecret(
    p.id,
    rev,
    '已删除该提供商，但未能从系统钥匙串清除对应密钥；可在系统钥匙串中搜索 com.ainovelstudio.desktop 手动删除（详情见错误日志）。',
  );
}

function renderStatus(): void {
  if (!dom) return;
  const eff = currentEffective();
  const fallback = eff.kind === 'provider' ? null : explainOfflineFallback(selection, providers, secrets);
  dom.status.textContent = statusText();
  dom.status.className = 'ms-status' + (eff.kind === 'provider' ? ' is-live' : fallback ? ' is-warn' : '');
}

function renderAll(): void {
  renderPicker();
  renderProviders();
  renderStatus();
}

/* ================= 提供商表单（添加 / 编辑） ================= */

function renderForm(): void {
  if (!dom) return;
  dom.formWrap.textContent = '';
  if (form === null) {
    dom.formWrap.hidden = true;
    return;
  }
  const editing = form === 'add' ? undefined : providers.find((p) => p.id === form);
  if (form !== 'add' && !editing) {
    form = null;
    dom.formWrap.hidden = true;
    return;
  }

  const formModels: ModelEntry[] = (editing?.models ?? []).map((m) => ({ ...m }));

  const wrap = make('div', 'ms-form');

  const head = make('div', 'ms-form-head');
  head.appendChild(make('h4', undefined, editing ? '编辑模型提供商' : '添加自定义模型提供商'));
  wrap.appendChild(head);
  wrap.appendChild(
    make(
      'p',
      'ms-form-desc',
      '连接中转站、自部署服务或其他兼容 OpenAI / Anthropic / Gemini 协议的接口，需填写 API 地址、协议和模型。',
    ),
  );

  const grid = make('div', 'ms-form-grid');
  wrap.appendChild(grid);

  const field = (labelText: string, control: HTMLElement, opts: { full?: boolean; hint?: string; errId?: string } = {}): HTMLElement => {
    const box = make('div', 'ms-field' + (opts.full ? ' is-full' : ''));
    const label = make('label', 'ms-label', labelText);
    const ctrlId = control.getAttribute('id');
    if (ctrlId) label.htmlFor = ctrlId;
    box.appendChild(label);
    box.appendChild(control);
    if (opts.hint) box.appendChild(make('p', 'ms-hint', opts.hint));
    if (opts.errId) {
      const err = make('p', 'ms-err');
      err.id = opts.errId;
      err.setAttribute('role', 'alert');
      err.hidden = true;
      box.appendChild(err);
    }
    return box;
  };

  const setErr = (id: string, msg: string | undefined): void => {
    const el = wrap.querySelector<HTMLElement>(`#${id}`);
    if (!el) return;
    el.textContent = msg ?? '';
    el.hidden = !msg;
  };

  /* ---- ID ---- */
  const idInput = make('input', 'ms-input');
  idInput.id = 'msPfId';
  idInput.name = 'id';
  idInput.placeholder = 'acme-gateway';
  idInput.autocomplete = 'off';
  idInput.spellcheck = false;
  idInput.value = editing?.id ?? '';
  idInput.readOnly = Boolean(editing);
  grid.appendChild(
    field('Provider ID', idInput, {
      hint: '以小写字母开头的标识，在请求中唯一标识该提供商。',
      errId: 'msPfIdErr',
    }),
  );

  /* ---- 名称 ---- */
  const nameInput = make('input', 'ms-input');
  nameInput.id = 'msPfName';
  nameInput.name = 'name';
  nameInput.placeholder = '显示名称';
  nameInput.autocomplete = 'off';
  nameInput.value = editing?.name ?? '';
  grid.appendChild(field('显示名称', nameInput, { errId: 'msPfNameErr' }));

  // 显示名称默认跟随 Provider ID（输入 ID 时同步刷进名称框；清空 ID 也会清空名称）。
  // 一旦用户自己输入 / 粘贴 / 删除了名称，nameEdited 置真，之后改 ID 不再覆盖手改的名字。
  // 编辑已有提供商时名称早已定好（且 ID 是 readOnly），直接视为已手动命名。
  let nameEdited = Boolean(editing && editing.name);
  idInput.addEventListener('input', () => {
    if (nameEdited) return;
    nameInput.value = idInput.value;
  });
  nameInput.addEventListener('input', () => {
    nameEdited = true;
  });

  /* ---- API 地址 ---- */
  const baseInput = make('input', 'ms-input');
  baseInput.id = 'msPfBase';
  baseInput.name = 'baseUrl';
  baseInput.placeholder = 'https://gateway.example/v1';
  baseInput.autocomplete = 'off';
  baseInput.spellcheck = false;
  baseInput.value = editing?.baseUrl ?? '';
  const baseBox = field('API 地址', baseInput, { full: true, errId: 'msPfBaseErr' });
  const credErr = make('p', 'ms-err');
  credErr.id = 'msPfBaseCred';
  credErr.setAttribute('role', 'alert');
  credErr.hidden = true;
  baseBox.appendChild(credErr);
  grid.appendChild(baseBox);
  const syncCredHint = (): void => {
    const hint = baseUrlCredentialHint(baseInput.value);
    credErr.hidden = hint === null;
    credErr.textContent = hint === null ? '' : `地址中包含凭据参数（${hint}），请改用下方密钥输入框。`;
    baseInput.setAttribute('aria-invalid', hint !== null ? 'true' : 'false');
  };
  baseInput.addEventListener('input', syncCredHint);
  syncCredHint();

  /* ---- 协议 ---- */
  const protoSelect = make('select', 'ms-input');
  protoSelect.id = 'msPfProtocol';
  protoSelect.name = 'protocol';
  for (const p of API_PROTOCOLS) {
    const opt = document.createElement('option');
    opt.value = p.value;
    opt.textContent = p.label;
    protoSelect.appendChild(opt);
  }
  protoSelect.value = editing?.protocol ?? 'openai-chat';
  grid.appendChild(field('API 协议', protoSelect, { errId: 'msPfProtocolErr' }));

  /* ---- 密钥（本机 Ollama 无需密钥，选该协议时整块隐藏） ---- */
  const persistent = isPersistentVault();
  const keyInput = make('input', 'ms-input');
  keyInput.id = 'msPfKey';
  keyInput.name = 'apiKey';
  keyInput.type = 'password';
  keyInput.autocomplete = 'off';

  /** 该提供商确有密钥保存在系统钥匙串（只判断有无，不读取原值）。 */
  const inKeychain = (): boolean => persistent && (editing ? storedInKeychain.has(editing.id) : false);
  /** 该提供商当前有可用密钥（钥匙串水合或本次会话输入）。 */
  const hasFormKey = (): boolean => (editing ? keyConfigured(editing.id) : false);
  const isLocal = (): boolean => protoSelect.value === 'ollama-native';
  const keyHintText = (): string => {
    if (isLocal()) return '本机 Ollama 无需 API 密钥，留空即可。';
    if (!persistent) return '仅存本次会话内存，刷新页面需重新填写；不落盘、不回显。';
    if (inKeychain()) return '已保存在系统钥匙串（留空保持不变）；不写入 localStorage / SQLite，不回显。';
    if (hasFormKey()) return '已填写但未写入系统钥匙串（仅本次会话有效，刷新需重填）；留空保持不变。';
    return '保存后写入系统钥匙串（macOS 钥匙串 / Windows 凭据管理器）；不写入 localStorage / SQLite，不回显。';
  };
  const keyPlaceholder = (): string => {
    if (!editing) return persistent ? '输入 API 密钥（保存后写入系统钥匙串）' : '输入 API 密钥';
    if (!persistent) return '留空表示沿用本次会话已填的密钥';
    return hasFormKey() ? '留空保持不变' : '输入 API 密钥';
  };
  keyInput.placeholder = keyPlaceholder();

  const keyBox = field('API 密钥', keyInput, {
    full: true,
    hint: keyHintText(),
    errId: 'msPfKeyErr',
  });
  grid.appendChild(keyBox);
  const keyHint = keyBox.querySelector<HTMLElement>('.ms-hint');

  // 「清除已保存密钥」仅桌面端系统钥匙串模式 + 确有密钥时显示；两击确认（3 秒窗口），不弹 confirm。
  const clearLabel = (): string => (inKeychain() || !hasFormKey() ? '清除已保存密钥' : '清除本次会话密钥');
  const clearBtn = make('button', 'ms-key-clear', clearLabel());
  clearBtn.type = 'button';
  clearBtn.hidden = true;
  const keyErr = keyBox.querySelector<HTMLElement>('#msPfKeyErr');
  if (keyErr) keyBox.insertBefore(clearBtn, keyErr);
  else keyBox.appendChild(clearBtn);

  let clearArmed = false;
  let clearTimer: number | undefined;
  const disarmClear = (): void => {
    clearArmed = false;
    if (clearTimer !== undefined) {
      window.clearTimeout(clearTimer);
      clearTimer = undefined;
    }
    clearBtn.textContent = clearLabel();
    clearBtn.classList.remove('is-armed');
  };

  const syncKeyUi = (): void => {
    if (keyHint) keyHint.textContent = keyHintText();
    keyInput.placeholder = keyPlaceholder();
    clearBtn.hidden = !(persistent && hasFormKey());
    if (clearBtn.hidden) disarmClear();
    else if (!clearArmed) clearBtn.textContent = clearLabel();
  };

  clearBtn.addEventListener('click', () => {
    if (!editing) return;
    if (!clearArmed) {
      clearArmed = true;
      clearBtn.textContent = '再点一次确认清除';
      clearBtn.classList.add('is-armed');
      clearTimer = window.setTimeout(disarmClear, 3000);
      return;
    }
    disarmClear();
    delete secrets[editing.id];
    storedInKeychain.delete(editing.id);
    const rev = secretRevisions.bump(editing.id);
    keyInput.value = '';
    syncKeyUi();
    renderAll();
    notify();
    removeStoredSecret(
      editing.id,
      rev,
      '已清除本次会话中的密钥，但未能从系统钥匙串删除；请重试，或在系统钥匙串中搜索 com.ainovelstudio.desktop 手动删除。',
    );
  });

  /** 协议联动：本机 Ollama 隐藏密钥栏、地址提示改为 loopback 示例。 */
  const syncProtocolUi = (): void => {
    keyBox.hidden = isLocal();
    baseInput.placeholder = isLocal() ? 'http://127.0.0.1:11434' : 'https://gateway.example/v1';
    syncKeyUi();
  };
  protoSelect.addEventListener('change', syncProtocolUi);
  syncProtocolUi();

  /* ---- 模型目录 ---- */
  const modelsBox = make('div', 'ms-field is-full');
  const modelsRow = make('div', 'ms-field-row');
  modelsRow.appendChild(make('label', 'ms-label', '模型目录'));
  const fetchBtn = make('button', 'ms-btn', '获取可用模型');
  fetchBtn.type = 'button';
  modelsRow.appendChild(fetchBtn);
  modelsBox.appendChild(modelsRow);

  const modelsList = make('ul', 'ms-models');
  modelsBox.appendChild(modelsList);
  const modelsEmpty = make('div', 'ms-models-empty', '模型选择器中将不显示任何模型；目录外 ID 仍可直接发送。');
  modelsBox.appendChild(modelsEmpty);

  const modelsErr = make('p', 'ms-err');
  modelsErr.setAttribute('role', 'alert');
  modelsErr.hidden = true;
  modelsBox.appendChild(modelsErr);
  const fetchErr = make('p', 'ms-err');
  fetchErr.setAttribute('role', 'alert');
  fetchErr.hidden = true;
  modelsBox.appendChild(fetchErr);
  const fetchNotice = make('p', 'ms-hint');
  fetchNotice.setAttribute('role', 'status');
  fetchNotice.hidden = true;
  modelsBox.appendChild(fetchNotice);

  const addRow = make('div', 'ms-model-add');
  addRow.hidden = true;
  const newModelInput = make('input', 'ms-input');
  newModelInput.placeholder = '模型 ID，如 deepseek-chat';
  newModelInput.setAttribute('aria-label', '模型 ID');
  newModelInput.autocomplete = 'off';
  newModelInput.spellcheck = false;
  const addConfirm = make('button', 'ms-btn', '添加');
  addConfirm.type = 'button';
  addRow.appendChild(newModelInput);
  addRow.appendChild(addConfirm);
  modelsBox.appendChild(addRow);

  const addToggle = make('button', 'ms-add', '＋ 添加模型');
  addToggle.type = 'button';
  modelsBox.appendChild(addToggle);
  grid.appendChild(modelsBox);

  const renderModels = (): void => {
    modelsList.textContent = '';
    modelsList.hidden = formModels.length === 0;
    modelsEmpty.hidden = formModels.length > 0;
    for (const m of formModels) {
      const li = make('li');
      li.appendChild(make('span', 'id', m.id));
      if (m.label) li.appendChild(make('span', 'lbl', m.label));
      const x = make('button', 'x', '×');
      x.type = 'button';
      x.setAttribute('aria-label', `移除模型 ${m.id}`);
      x.addEventListener('click', () => {
        const i = formModels.indexOf(m);
        if (i >= 0) formModels.splice(i, 1);
        renderModels();
      });
      li.appendChild(x);
      modelsList.appendChild(li);
    }
  };
  renderModels();

  const addModel = (): void => {
    const value = newModelInput.value.trim();
    if (!value) return;
    if (!formModels.some((m) => m.id === value)) formModels.push({ id: value });
    newModelInput.value = '';
    addRow.hidden = true;
    addToggle.hidden = false;
    fetchNotice.hidden = true;
    renderModels();
  };
  addConfirm.addEventListener('click', addModel);
  newModelInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addModel(); }
  });
  addToggle.addEventListener('click', () => {
    addRow.hidden = false;
    addToggle.hidden = true;
    newModelInput.focus();
  });

  const effectiveKey = (): string => {
    const fresh = keyInput.value.trim();
    if (fresh) return fresh;
    return editing ? (secrets[editing.id] ?? '').trim() : '';
  };

  fetchBtn.addEventListener('click', () => {
    fetchNotice.hidden = true;
    fetchErr.hidden = true;
    if (baseUrlCredentialHint(baseInput.value) !== null) {
      fetchErr.textContent = '请先把地址里的密钥/令牌移到下方「API 密钥」输入框后再获取模型。';
      fetchErr.hidden = false;
      return;
    }
    if (normalizeProviderBaseUrl(baseInput.value) === null) {
      fetchErr.textContent = 'API 地址不合法，需要以 http:// 或 https:// 开头的完整地址';
      fetchErr.hidden = false;
      return;
    }
    const protocol = protoSelect.value as ApiProtocol;
    const local = protocol === 'ollama-native';
    if (local && !isLoopbackUrl(baseInput.value)) {
      fetchErr.textContent = '本机 Ollama 只支持 loopback 地址，如 http://127.0.0.1:11434';
      fetchErr.hidden = false;
      return;
    }
    const key = effectiveKey();
    if (!local && !key) {
      fetchErr.textContent = '请先填写 API 密钥';
      fetchErr.hidden = false;
      return;
    }
    fetchBtn.disabled = true;
    fetchBtn.textContent = '获取中…';
    const task: Promise<ModelEntry[]> = local
      ? fetchOllamaModels({ baseUrl: baseInput.value }, { fetchImpl: getDesktopFetch() })
      : fetchProviderModels(
          {
            baseUrl: baseInput.value,
            protocol,
            apiKey: key,
          },
          { fetchImpl: getDesktopFetch() },
        );
    void task
      .then((fetched) => {
        if (fetched.length === 0) {
          fetchNotice.textContent = '接口未返回模型，可手动添加模型 ID';
        } else {
          const seen = new Set(fetched.map((m) => m.id));
          const merged: ModelEntry[] = [...fetched, ...formModels.filter((m) => !seen.has(m.id))];
          formModels.length = 0;
          formModels.push(...merged);
          renderModels();
          fetchNotice.textContent = `已获取 ${fetched.length} 个模型`;
        }
        fetchNotice.hidden = false;
      })
      .catch((err: unknown) => {
        const raw = err instanceof Error ? err.message : String(err);
        // 「请求根本没到模型服务」的几类典型文案：补一句可自查的提示，别让用户只看到通用报错。
        const unreachable = /error sending request|failed to fetch|ECONNREFUSED|Connection refused/i.test(raw);
        fetchErr.textContent =
          raw +
          (unreachable
            ? '\n（请求没有到达模型服务：请确认服务已启动、端口正确；若终端设置过 http_proxy / https_proxy，请确认代理可用）'
            : '');
        fetchErr.hidden = false;
        // 写入错误日志（模块内脱敏，地址里的凭据不会落盘）；设置 → 错误日志可查看 / 清空
        recordError('model.fetch', err, 'protocol=' + protocol + ' baseUrl=' + baseInput.value);
      })
      .finally(() => {
        fetchBtn.disabled = false;
        fetchBtn.textContent = '获取可用模型';
      });
  });

  /* ---- 保存 / 取消 ---- */
  const actions = make('div', 'ms-form-actions');
  const saveBtn = make('button', 'ms-btn is-primary', '保存');
  saveBtn.type = 'button';
  const cancelBtn = make('button', 'ms-btn', '取消');
  cancelBtn.type = 'button';
  actions.appendChild(saveBtn);
  actions.appendChild(cancelBtn);
  wrap.appendChild(actions);

  const clearErrors = (): void => {
    ['msPfIdErr', 'msPfNameErr', 'msPfBaseErr', 'msPfProtocolErr', 'msPfKeyErr'].forEach((id) => setErr(id, undefined));
    modelsErr.hidden = true;
  };

  const showErrors = (errs: ProviderErrors): void => {
    clearErrors();
    if (errs.id) setErr('msPfIdErr', errs.id);
    if (errs.name) setErr('msPfNameErr', errs.name);
    if (errs.baseUrl) setErr('msPfBaseErr', errs.baseUrl);
    if (errs.protocol) setErr('msPfProtocolErr', errs.protocol);
    if (errs.models) { modelsErr.textContent = errs.models; modelsErr.hidden = false; }
    const focusTarget =
      (errs.id ? idInput : null) ??
      (errs.name ? nameInput : null) ??
      (errs.baseUrl ? baseInput : null) ??
      (errs.protocol ? protoSelect : null) ??
      (errs.models ? modelsBox : null);
    if (focusTarget && typeof (focusTarget as HTMLElement).focus === 'function') {
      window.setTimeout(() => (focusTarget as HTMLElement).focus(), 0);
    }
  };

  saveBtn.addEventListener('click', () => {
    fetchErr.hidden = true;
    fetchNotice.hidden = true;
    const draft: ProviderDraft = {
      id: idInput.value,
      name: nameInput.value,
      baseUrl: baseInput.value,
      protocol: protoSelect.value,
      models: formModels.map((m) => ({ ...m })),
    };
    const result = upsertProvider(providers, draft, editing?.id);
    if (!result.ok) {
      showErrors(result.errors);
      return;
    }
    clearErrors();
    const providerId = result.provider.id;
    const freshKey = keyInput.value.trim();
    // 保存时对钥匙串的动作：填了新密钥 → 写入（本机 Ollama 绝不写）；改成本机 Ollama → 删旧条目；留空 → 不动（绝不用空值覆盖）。
    const op = decideSaveVaultOp({
      nextProtocol: result.provider.protocol,
      prevProtocol: editing ? editing.protocol : null,
      freshKey,
      hadMemoryKey: keyConfigured(providerId),
      wasInKeychain: storedInKeychain.has(providerId),
    });
    if (op.action === 'set') {
      secrets[providerId] = op.value;
      // 乐观标记为钥匙串已保存，写入失败时回退为「仅本次会话」并提示。
      if (isPersistentVault()) storedInKeychain.add(providerId);
    } else if (op.action === 'delete') {
      delete secrets[providerId];
      storedInKeychain.delete(providerId);
    }
    // 密钥状态有变才 bump（作废在途水合结果）；未变时沿用当前版本号。
    const rev = op.action === 'none' ? secretRevisions.current(providerId) : secretRevisions.bump(providerId);
    const nextSelection = nextSelectionAfterProviderSave(selection, result.provider, !editing);
    form = null;
    renderForm();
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
  });

  cancelBtn.addEventListener('click', () => {
    form = null;
    renderForm();
  });

  dom.formWrap.hidden = false;
  dom.formWrap.appendChild(wrap);
  idInput.focus();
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
  const picker = $id<HTMLSelectElement>('msPicker');
  const manualField = $id<HTMLElement>('msManualField');
  const modelId = $id<HTMLInputElement>('msModelId');
  const modelList = $id<HTMLDataListElement>('msModelList');
  const status = $id<HTMLElement>('msStatus');
  const count = $id<HTMLElement>('msProviderCount');
  const list = $id<HTMLElement>('msProviderList');
  const add = $id<HTMLButtonElement>('msAddProvider');
  const formWrap = $id<HTMLElement>('msFormWrap');
  const vaultNotice = $id<HTMLElement>('msVaultNotice');
  if (!picker || !manualField || !modelId || !modelList || !status || !count || !list || !add || !formWrap || !vaultNotice) {
    return;
  }
  dom = { picker, manualField, modelId, modelList, status, count, list, add, formWrap, vaultNotice };
  onChange = opts.onChange ?? null;
  initialized = true;

  providers = loadProviders();
  selection = loadSelection();
  modelDraft = selection.kind === 'provider' ? selection.modelId : '';

  picker.addEventListener('change', onPickerChange);
  modelId.addEventListener('input', () => { modelDraft = modelId.value; });
  modelId.addEventListener('blur', commitModelId);
  modelId.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitModelId(); }
  });
  add.addEventListener('click', () => {
    form = 'add';
    renderForm();
  });
  list.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const editBtn = target.closest<HTMLElement>('[data-ms-edit]');
    if (editBtn) {
      form = editBtn.dataset.msEdit ?? null;
      renderForm();
      return;
    }
    const delBtn = target.closest<HTMLElement>('[data-ms-del]');
    if (delBtn) {
      const p = providers.find((x) => x.id === delBtn.dataset.msDel);
      if (p) deleteProvider(p);
    }
  });

  renderAll();
  // 桌面端：异步从系统钥匙串水合已保存密钥（不阻塞首屏；失败退回会话内存并提示）。
  void hydrateSecrets();
}

/** 供测试或调试查看该提供商当前是否有可用密钥（系统钥匙串水合或本次会话输入；不返回值本身）。 */
export function hasSessionKey(providerId: string): boolean {
  return keyConfigured(providerId);
}
