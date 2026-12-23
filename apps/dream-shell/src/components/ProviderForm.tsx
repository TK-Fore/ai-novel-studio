/**
 * 自定义模型提供商表单（添加 / 编辑），内嵌于设置模态。
 * API 密钥只作为受控输入短期存在：永不回显已有密钥、不写日志、不落盘。
 */

import type { JSX } from 'react';
import { useRef, useState } from 'react';
import {
  API_PROTOCOLS,
  baseUrlCredentialHint,
  fetchProviderModels,
  normalizeProviderBaseUrl,
  upsertProvider,
  type ApiProtocol,
  type ModelEntry,
  type ProviderConfig,
  type ProviderDraft,
  type ProviderErrors,
} from '@novel/dream-core';
import { nextSelectionAfterProviderSave, type ModelSelection } from '../provider-store.js';

interface Props {
  providers: ProviderConfig[];
  secrets: Record<string, string>;
  selection: ModelSelection;
  /** undefined 表示「添加」 */
  editing?: ProviderConfig;
  onSaved: (providers: ProviderConfig[], selection: ModelSelection, secrets: Record<string, string>) => void;
  onCancel: () => void;
}

const EMPTY_MODELS_HINT = '模型选择器中将不显示任何模型；目录外 ID 仍可直接发送。';

export function ProviderForm({
  providers, secrets, selection, editing, onSaved, onCancel,
}: Props): JSX.Element {
  const formRef = useRef<HTMLDivElement>(null);
  const [id, setId] = useState(editing?.id ?? '');
  const [name, setName] = useState(editing?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(editing?.baseUrl ?? '');
  const [protocol, setProtocol] = useState<ApiProtocol>(editing?.protocol ?? 'openai-chat');
  const [keyInput, setKeyInput] = useState('');
  const [models, setModels] = useState<ModelEntry[]>(() => (editing?.models ?? []).map((m) => ({ ...m })));
  const [newModel, setNewModel] = useState('');
  const [showModelInput, setShowModelInput] = useState(false);
  const [errors, setErrors] = useState<ProviderErrors>({});
  const [fetching, setFetching] = useState(false);
  const [modelNotice, setModelNotice] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  /** 地址里夹带凭据时即时警告；此类地址会被存进 localStorage，等于密钥落盘。 */
  const credentialHint = baseUrlCredentialHint(baseUrl);

  /** 当前可用于请求目录的密钥：表单新填优先，编辑留空则沿用本次会话内存。 */
  const effectiveKey = (): string => {
    const fresh = keyInput.trim();
    if (fresh) return fresh;
    return editing ? (secrets[editing.id] ?? '').trim() : '';
  };

  const focusFirstError = (errs: ProviderErrors): void => {
    const field = (['id', 'name', 'baseUrl', 'protocol', 'models'] as const).find((f) => errs[f]);
    if (!field) return;
    window.setTimeout(() => {
      formRef.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
    }, 0);
  };

  const addModel = (): void => {
    const value = newModel.trim();
    if (!value) return;
    if (!models.some((m) => m.id === value)) setModels((prev) => [...prev, { id: value }]);
    setNewModel('');
    setShowModelInput(false);
    setModelNotice(null);
  };

  const onFetchModels = async (): Promise<void> => {
    setModelNotice(null);
    setModelError(null);
    if (credentialHint !== null) {
      setModelError('请先把地址里的密钥/令牌移到下方「API 密钥」输入框后再获取模型。');
      return;
    }
    if (normalizeProviderBaseUrl(baseUrl) === null) {
      setModelError('API 地址不合法，需要以 http:// 或 https:// 开头的完整地址');
      return;
    }
    const key = effectiveKey();
    if (!key) {
      setModelError('请先填写 API 密钥');
      return;
    }
    setFetching(true);
    try {
      const fetched = await fetchProviderModels({ baseUrl, protocol, apiKey: key });
      if (fetched.length === 0) {
        setModelNotice('接口未返回模型，可手动添加模型 ID');
      } else {
        const seen = new Set(fetched.map((m) => m.id));
        setModels([...fetched, ...models.filter((m) => !seen.has(m.id))]);
        setModelNotice(`已获取 ${fetched.length} 个模型`);
      }
    } catch (err) {
      setModelError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetching(false);
    }
  };

  const onSave = (): void => {
    setModelError(null);
    setModelNotice(null);
    const draft: ProviderDraft = { id, name, baseUrl, protocol, models };
    const result = upsertProvider(providers, draft, editing?.id);
    if (!result.ok) {
      setErrors(result.errors);
      focusFirstError(result.errors);
      return;
    }
    setErrors({});
    const freshKey = keyInput.trim();
    const nextSecrets = freshKey ? { ...secrets, [result.provider.id]: freshKey } : secrets;
    // 仅当确实没有可保留的 modelId 时才补目录第一个模型；用户已选（含目录外）不覆盖。
    const nextSelection = nextSelectionAfterProviderSave(selection, result.provider, !editing);
    onSaved(result.providers, nextSelection, nextSecrets);
  };

  return (
    <div className="provider-form" ref={formRef}>
      <div className="form-head">
        <h3 id="provider-form-title">{editing ? '编辑模型提供商' : '添加自定义模型提供商'}</h3>
        <p className="form-desc">连接中转站、自部署服务或其他兼容 OpenAI / Anthropic / Gemini 协议的接口，需填写 API 地址、协议和模型。</p>
      </div>

      <div className="field">
        <label htmlFor="pf-id">Provider ID</label>
        <input
          id="pf-id" name="id" className="field-input" value={id}
          placeholder="acme-gateway" readOnly={Boolean(editing)}
          aria-invalid={Boolean(errors.id)} aria-describedby={errors.id ? 'pf-id-err' : 'pf-id-hint'}
          onChange={(e) => setId(e.target.value)}
        />
        <p className="field-hint" id="pf-id-hint">以小写字母开头的标识，在请求中唯一标识该提供商，并用于派生凭据名。</p>
        {errors.id && <p className="field-error" id="pf-id-err" role="alert">{errors.id}</p>}
      </div>

      <div className="field">
        <label htmlFor="pf-name">显示名称</label>
        <input
          id="pf-name" name="name" className="field-input" value={name}
          placeholder="显示名称" aria-invalid={Boolean(errors.name)}
          onChange={(e) => setName(e.target.value)}
        />
        {errors.name && <p className="field-error" role="alert">{errors.name}</p>}
      </div>

      <div className="field">
        <label htmlFor="pf-base">API 地址</label>
        <input
          id="pf-base" name="baseUrl" className="field-input" value={baseUrl}
          placeholder="https://gateway.example/v1"
          aria-invalid={Boolean(errors.baseUrl) || credentialHint !== null}
          aria-describedby={credentialHint !== null ? 'pf-base-cred' : undefined}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
        {credentialHint !== null && <p className="field-error" id="pf-base-cred" role="alert">{`地址中包含凭据参数（${credentialHint}），请改用下方密钥输入框。`}</p>}
        {errors.baseUrl && <p className="field-error" role="alert">{errors.baseUrl}</p>}
      </div>

      <div className="field">
        <label htmlFor="pf-protocol">API 协议</label>
        <select
          id="pf-protocol" name="protocol" className="field-input" value={protocol}
          aria-invalid={Boolean(errors.protocol)}
          onChange={(e) => setProtocol(e.target.value as ApiProtocol)}
        >
          {API_PROTOCOLS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        {errors.protocol && <p className="field-error" role="alert">{errors.protocol}</p>}
      </div>

      <div className="field">
        <label htmlFor="pf-key">API 密钥</label>
        <input
          id="pf-key" name="apiKey" className="field-input" type="password" autoComplete="off"
          value={keyInput}
          placeholder={editing ? '留空表示沿用本次会话已填的密钥' : '输入 API 密钥'}
          onChange={(e) => setKeyInput(e.target.value)}
        />
        <p className="field-hint">仅存本次会话内存，刷新页面需重新填写；编辑时不回显已有密钥。</p>
      </div>

      <div className="field" id="pf-models-anchor">
        <div className="field-row">
          <label id="pf-models-label">模型目录</label>
          <button type="button" className="btn btn-quiet" onClick={() => void onFetchModels()} disabled={fetching}>
            {fetching ? '获取中…' : '获取可用模型'}
          </button>
        </div>
        <input name="models" className="sr-only" tabIndex={-1} aria-hidden="true" readOnly value="" />
        {errors.models && <p className="field-error" role="alert">{errors.models}</p>}
        {modelError && <p className="field-error" role="alert">{modelError}</p>}
        {modelNotice && <p className="field-hint" role="status">{modelNotice}</p>}

        {models.length === 0 ? (
          <div className="models-empty">{EMPTY_MODELS_HINT}</div>
        ) : (
          <ul className="model-list" aria-labelledby="pf-models-label">
            {models.map((m) => (
              <li key={m.id}>
                <span className="model-id">{m.id}</span>
                {m.label && <span className="model-label">{m.label}</span>}
                <button
                  type="button" className="btn-icon" aria-label={`移除模型 ${m.id}`}
                  onClick={() => setModels((prev) => prev.filter((x) => x.id !== m.id))}
                >×</button>
              </li>
            ))}
          </ul>
        )}

        {showModelInput && (
          <div className="model-add-row">
            <input
              className="field-input" autoFocus value={newModel}
              placeholder="模型 ID，如 deepseek-chat" aria-label="模型 ID"
              onChange={(e) => setNewModel(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addModel(); } }}
            />
            <button type="button" className="btn btn-quiet" onClick={addModel}>添加</button>
          </div>
        )}
        <button type="button" className="btn btn-quiet add-model" onClick={() => setShowModelInput(true)} disabled={showModelInput}>
          ＋ 添加模型
        </button>
      </div>

      <div className="form-actions">
        <button type="button" className="btn btn-primary" onClick={onSave}>保存</button>
        <button type="button" className="btn btn-quiet" onClick={onCancel}>取消</button>
      </div>
    </div>
  );
}
