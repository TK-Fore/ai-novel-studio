/**
 * 自定义模型提供商领域层 —— 纯类型 + 校验 + 列表纯函数（零 DOM / 零 React）。
 *
 * ProviderConfig 里永远没有密钥字段：配置（本机持久化）与凭据（桌面端系统钥匙串 / 浏览器端会话内存）严格分离。
 */

export type ApiProtocol = 'openai-chat' | 'anthropic-messages' | 'gemini' | 'ollama-native';

export interface ModelEntry {
  id: string;
  label?: string;
}

export interface ProviderConfig {
  /** 小写字母开头，[a-z][a-z0-9_-]{0,31}，全库唯一 */
  id: string;
  /** 显示名称，1..40 字 */
  name: string;
  /** http(s) 地址，已 normalize（去首尾空白与末尾 /） */
  baseUrl: string;
  protocol: ApiProtocol;
  /** 可为空（目录外 modelId 仍可直接发送） */
  models: ModelEntry[];
}

export const API_PROTOCOLS: ReadonlyArray<{ value: ApiProtocol; label: string; noKey?: boolean }> = [
  { value: 'openai-chat', label: 'OpenAI Chat Completions' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'gemini', label: 'Google Gemini' },
  { value: 'ollama-native', label: '本机 Ollama（无需密钥）', noKey: true },
];

export const DEEPSEEK_PROVIDER: ProviderConfig = {
  id: 'deepseek',
  name: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/v1',
  protocol: 'openai-chat',
  models: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }],
};

export type ProviderField = 'id' | 'name' | 'baseUrl' | 'protocol' | 'models';
export type ProviderErrors = Partial<Record<ProviderField, string>>;
export interface ProviderDraft {
  id?: unknown;
  name?: unknown;
  baseUrl?: unknown;
  protocol?: unknown;
  models?: unknown;
}

const ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;

export const ERRORS = {
  idRequired: '必填：用小写字母开头的标识（如 acme-gateway）',
  idFormat: '以小写字母开头，只能包含小写字母、数字、- 和 _，最长 32 位',
  idDuplicate: '该 Provider ID 已存在',
  idMissing: '要编辑的提供商不存在',
  nameRequired: '必填：给这个提供商起个显示名称',
  nameTooLong: '最多 40 个字',
  baseUrlRequired: '必填：接口地址，如 https://gateway.example/v1',
  baseUrlFormat: '需要以 http:// 或 https:// 开头的完整地址',
  baseUrlCredential: '接口地址里不要放密钥/令牌（?key=、api_key=、token= 等）。请改用下方「API 密钥」输入框——地址会被保存到本机，密钥不写进地址（桌面端存系统钥匙串，浏览器端仅会话内存）。',
  baseUrlLoopback: '本机 Ollama 只支持 loopback 地址（如 http://127.0.0.1:11434，端口可改），不允许远程地址',
  protocol: '请选择 API 协议',
  models: '模型目录格式不正确',
} as const;

export function isApiProtocol(value: unknown): value is ApiProtocol {
  return API_PROTOCOLS.some((p) => p.value === value);
}

export function protocolLabel(protocol: ApiProtocol): string {
  return API_PROTOCOLS.find((p) => p.value === protocol)?.label ?? protocol;
}

/** 文本字段统一取字符串并 trim；非字符串视为空。 */
function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * normalize baseUrl：去首尾空白与末尾斜杠，且必须是合法 http(s) URL。
 * 返回 null 表示非法（供 UI 内联校验与适配器构造共用同一判据）。
 */
export function normalizeProviderBaseUrl(raw: unknown): string | null {
  const s = text(raw).replace(/\/+$/, '');
  if (!s) return null;
  try {
    const url = new URL(s);
    return url.protocol === 'http:' || url.protocol === 'https:' ? s : null;
  } catch {
    return null;
  }
}

/**
 * 判断地址是否指向本机 loopback（用于 ollama-native 协议的安全门槛）。
 * 允许 localhost / 127.0.0.0/8 / IPv6 ::1，端口不限（Ollama 不一定在 11434）。
 * 拒绝其它任何 host（含 0.0.0.0、局域网与公网地址），避免把「本机模型」误接到远程。
 * 只做只读判断，不回显地址。
 */
export function isLoopbackUrl(raw: unknown): boolean {
  const s = text(raw);
  if (!s) return false;
  try {
    const url = new URL(s.includes('://') ? s : `http://${s}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    let host = url.hostname.toLowerCase();
    // URL.hostname 对 IPv6 保留方括号：'[::1]'
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
    if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
    const m = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.exec(host);
    if (m) {
      return host.split('.').slice(1).every((part) => {
        const n = Number(part);
        return Number.isInteger(n) && n >= 0 && n <= 255;
      });
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * 检测 baseUrl 里夹带的凭据（query / userinfo）。这类地址一旦保存到 localStorage 就等于密钥落盘，
 * 必须拦截。返回命中的参数名（如 'api_key'）或 'userinfo'，未命中返回 null。
 * 只做只读检测，绝不回显 URL 原文或凭据值。
 *
 * searchParams 只会解码一层，所以 `?%256bey=` 到这里仍是字面量 `%6bey`，会绕过白名单。
 * 因此对每个参数名再解码一次（非法百分号序列原样退回，不抛）后再匹配 —— 双重编码无法规避拦截。
 */
export function baseUrlCredentialHint(raw: unknown): string | null {
  const s = text(raw);
  if (!s) return null;
  const isCredentialName = (name: string): boolean =>
    /^(api[-_]?key|key|token|access[-_]?token|auth|secret|password|pwd)$/i.test(name);
  try {
    const url = new URL(s.includes('://') ? s : `https://${s}`);
    if (url.username || url.password) return 'userinfo';
    for (const key of url.searchParams.keys()) {
      if (isCredentialName(key)) return key;
      let decoded = key;
      try {
        decoded = decodeURIComponent(key);
      } catch {
        // 非法百分号序列（如孤立的 %）：保持原样继续匹配，绝不因脏输入抛错
      }
      if (decoded !== key && isCredentialName(decoded)) return decoded;
    }
  } catch {
    // URL 无法解析时交由 baseUrlFormat 报错，这里不误报凭据
  }
  return null;
}

/**
 * models：数组，逐项 trim id、去空、按 id 去重（保留首个），label trim 后可选。
 * undefined / null 按空目录容错（旧配置可能没有 models 字段）；非数组的其它值判为格式错误。
 */
function normalizeModels(raw: unknown): ModelEntry[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const out: ModelEntry[] = [];
  for (const item of raw) {
    let id = '';
    let label = '';
    if (typeof item === 'string') {
      id = item.trim();
    } else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>;
      id = text(o.id);
      label = text(o.label);
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(label ? { id, label } : { id });
  }
  return out;
}

export type ValidationResult =
  | { ok: true; value: ProviderConfig }
  | { ok: false; errors: ProviderErrors };

export function validateProvider(
  input: ProviderDraft,
  opts: { existing?: ProviderConfig[]; editingId?: string } = {},
): ValidationResult {
  const errors: ProviderErrors = {};
  const editingId = opts.editingId;

  // 编辑时 id 只读：以 editingId 定位，忽略草稿里的 id
  const id = editingId ?? text(input.id);
  if (!editingId && !id) errors.id = ERRORS.idRequired;
  else if (!ID_RE.test(id)) errors.id = ERRORS.idFormat;
  else if ((opts.existing ?? []).some((p) => p.id === id && p.id !== editingId)) {
    errors.id = ERRORS.idDuplicate;
  }

  const name = text(input.name);
  if (!name) errors.name = ERRORS.nameRequired;
  else if (name.length > 40) errors.name = ERRORS.nameTooLong;

  const baseUrl = normalizeProviderBaseUrl(input.baseUrl);
  const protocol = input.protocol;
  if (!text(input.baseUrl)) errors.baseUrl = ERRORS.baseUrlRequired;
  else if (baseUrl === null) errors.baseUrl = ERRORS.baseUrlFormat;
  else if (baseUrlCredentialHint(input.baseUrl) !== null) errors.baseUrl = ERRORS.baseUrlCredential;
  else if (protocol === 'ollama-native' && !isLoopbackUrl(baseUrl)) errors.baseUrl = ERRORS.baseUrlLoopback;

  if (!isApiProtocol(protocol)) errors.protocol = ERRORS.protocol;

  const models = normalizeModels(input.models);
  if (models === null) errors.models = ERRORS.models;

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      id,
      name,
      baseUrl: baseUrl as string,
      protocol: protocol as ApiProtocol,
      models: models as ModelEntry[],
    },
  };
}

export function cloneDeepseekProvider(): ProviderConfig {
  return { ...DEEPSEEK_PROVIDER, models: DEEPSEEK_PROVIDER.models.map((m) => ({ ...m })) };
}

/**
 * 容错 JSON 解析；丢弃非法项、按 id 去重。
 * 只有 null / 空串 / 坏 JSON / 非数组才回退 [DEEPSEEK_PROVIDER] 的拷贝；
 * 合法数组（含空数组与全为非法项的数组）原样保留其语义 —— 用户删光所有提供商后刷新不该让预设复活。
 */
export function parseProviderList(raw: string | null): ProviderConfig[] {
  let parsed: unknown;
  try {
    if (typeof raw !== 'string' || raw.trim().length === 0) return [cloneDeepseekProvider()];
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [cloneDeepseekProvider()];
  }
  if (!Array.isArray(parsed)) return [cloneDeepseekProvider()];

  const kept: ProviderConfig[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const result = validateProvider(item as ProviderDraft, { existing: kept });
    if (result.ok) kept.push(result.value);
  }
  return kept;
}

export function serializeProviderList(list: ProviderConfig[]): string {
  return JSON.stringify(list, null, 2);
}

export type UpsertResult =
  | { ok: true; providers: ProviderConfig[]; provider: ProviderConfig }
  | { ok: false; errors: ProviderErrors };

export function upsertProvider(
  list: ProviderConfig[],
  draft: ProviderDraft,
  editingId?: string,
): UpsertResult {
  const result = validateProvider(draft, { existing: list, editingId });
  if (!result.ok) return result;
  const value = result.value;
  if (editingId) {
    const index = list.findIndex((p) => p.id === editingId);
    // 「编辑」不允许悄悄退化成「新增」
    if (index < 0) return { ok: false, errors: { id: ERRORS.idMissing } };
    const next = list.slice();
    next[index] = value;
    return { ok: true, providers: next, provider: value };
  }
  return { ok: true, providers: [...list, value], provider: value };
}

export function removeProvider(list: ProviderConfig[], id: string): ProviderConfig[] {
  return list.filter((p) => p.id !== id);
}
