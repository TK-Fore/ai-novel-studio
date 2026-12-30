/**
 * 设置弹窗 · 模型提供商段（列表 + ProviderItem + 添加/编辑表单 ProviderForm）。
 *
 * 模型提供商的增删改与校验都在 model-store（纯逻辑），这里只渲染。
 * 全部旧 id/类名/文案逐字保留；输入框一律走 kit/Field（label 必备、手机 16px、aria-invalid）。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Field } from '../../kit/react';
import { API_PROTOCOLS, baseUrlCredentialHint, type ModelEntry, type ProviderErrors } from '@novel/dream-core';
import {
  cancelProviderForm,
  clearProviderKey,
  deleteProviderById,
  getModelSettingsSnapshot,
  openProviderForm,
  requestProviderModels,
  saveProviderForm,
  subscribeModelSettings,
  type ModelSettingsSnapshot,
  type ProviderVM,
} from './model-store';

/* ================= 提供商列表 ================= */

function ProviderItem({ p, onEdit, onDelete }: { p: ProviderVM; onEdit: () => void; onDelete: () => void }) {
  const c = p.config;
  return (
    <li className="ms-provider" data-provider-id={c.id}>
      <div className="ms-provider-head">
        <strong>{c.name}</strong>
        {p.inUse ? <span className="ms-tag">当前使用</span> : null}
      </div>
      <dl className="ms-meta">
        <div>
          <dt>ID</dt>
          <dd>{c.id}</dd>
        </div>
        <div>
          <dt>协议</dt>
          <dd>{p.protocolLabel}</dd>
        </div>
        <div>
          <dt>地址</dt>
          <dd className="mono">{c.baseUrl}</dd>
        </div>
        <div>
          <dt>模型</dt>
          <dd>{p.modelCountText}</dd>
        </div>
        <div>
          <dt>密钥</dt>
          <dd className={p.keyClass}>{p.keyLabel}</dd>
        </div>
      </dl>
      <div className="ms-actions">
        <button type="button" className="ms-btn" data-ms-edit={c.id} onClick={onEdit}>
          编辑
        </button>
        <button type="button" className="ms-btn is-danger" data-ms-del={c.id} onClick={onDelete}>
          删除
        </button>
      </div>
    </li>
  );
}

/* ================= 提供商表单（添加 / 编辑） ================= */

const FIELD_IDS = {
  id: 'msPfId',
  name: 'msPfName',
  baseUrl: 'msPfBase',
  protocol: 'msPfProtocol',
  key: 'msPfKey',
} as const;

function keyHintText(isLocal: boolean, persistent: boolean, inKeychain: boolean, hasFormKey: boolean): string {
  if (isLocal) return '本机 Ollama 无需 API 密钥，留空即可。';
  if (!persistent) return '仅存本次会话内存，刷新页面需重新填写；不落盘、不回显。';
  if (inKeychain) return '已保存在系统钥匙串（留空保持不变）；不写入 localStorage / SQLite，不回显。';
  if (hasFormKey) return '已填写但未写入系统钥匙串（仅本次会话有效，刷新需重填）；留空保持不变。';
  return '保存后写入系统钥匙串（macOS 钥匙串 / Windows 凭据管理器）；不写入 localStorage / SQLite，不回显。';
}

function keyPlaceholder(editing: boolean, persistent: boolean, hasFormKey: boolean): string {
  if (!editing) return persistent ? '输入 API 密钥（保存后写入系统钥匙串）' : '输入 API 密钥';
  if (!persistent) return '留空表示沿用本次会话已填的密钥';
  return hasFormKey ? '留空保持不变' : '输入 API 密钥';
}

function ProviderForm({ snap }: { snap: ModelSettingsSnapshot }) {
  const editing = snap.form === 'add' ? undefined : snap.providers.find((p) => p.id === snap.form);
  const editingId = editing ? editing.id : null;
  const flags = editingId ? snap.keyFlags[editingId] : undefined;
  const inKeychain = snap.persistent && Boolean(flags && flags.inKeychain);
  const hasFormKey = Boolean(flags && flags.hasKey);

  const [idValue, setIdValue] = useState(editing?.id ?? '');
  const [nameValue, setNameValue] = useState(editing?.name ?? '');
  const [nameEdited, setNameEdited] = useState(Boolean(editing && editing.name));
  const [baseValue, setBaseValue] = useState(editing?.baseUrl ?? '');
  const [protocol, setProtocol] = useState<string>(editing?.protocol ?? 'openai-chat');
  const [keyValue, setKeyValue] = useState('');
  const [models, setModels] = useState<ModelEntry[]>(() => (editing?.models ?? []).map((m) => ({ ...m })));
  const [errors, setErrors] = useState<ProviderErrors>({});
  const [fetchErr, setFetchErr] = useState('');
  const [fetchNotice, setFetchNotice] = useState('');
  const [fetching, setFetching] = useState(false);
  const [addRowOpen, setAddRowOpen] = useState(false);
  const [newModel, setNewModel] = useState('');
  const [clearArmed, setClearArmed] = useState(false);

  const idRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const baseRef = useRef<HTMLInputElement>(null);
  const protoRef = useRef<HTMLSelectElement>(null);
  const modelsBoxRef = useRef<HTMLDivElement>(null);
  const newModelRef = useRef<HTMLInputElement>(null);
  const clearTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const t = window.setTimeout(() => idRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(
    () => () => {
      if (clearTimer.current !== undefined) window.clearTimeout(clearTimer.current);
    },
    [],
  );

  const isLocal = protocol === 'ollama-native';
  const credHint = baseUrlCredentialHint(baseValue);
  const clearLabel = inKeychain || !hasFormKey ? '清除已保存密钥' : '清除本次会话密钥';

  const disarmClear = (): void => {
    setClearArmed(false);
    if (clearTimer.current !== undefined) {
      window.clearTimeout(clearTimer.current);
      clearTimer.current = undefined;
    }
  };

  const showErrors = (errs: ProviderErrors): void => {
    setErrors(errs);
    window.setTimeout(() => {
      const target = errs.id
        ? idRef.current
        : errs.name
          ? nameRef.current
          : errs.baseUrl
            ? baseRef.current
            : errs.protocol
              ? protoRef.current
              : errs.models
                ? modelsBoxRef.current
                : null;
      if (target && typeof target.focus === 'function') target.focus();
    }, 0);
  };

  const addModel = (): void => {
    const value = newModel.trim();
    if (!value) return;
    if (!models.some((m) => m.id === value)) setModels([...models, { id: value }]);
    setNewModel('');
    setAddRowOpen(false);
    setFetchNotice('');
  };

  const onFetch = async (): Promise<void> => {
    setFetchNotice('');
    setFetchErr('');
    if (fetching) return;
    setFetching(true);
    try {
      const r = await requestProviderModels({
        baseUrl: baseValue,
        protocol,
        keyInput: keyValue,
        providerId: editingId,
      });
      if (!r.ok) {
        setFetchErr(r.message);
        return;
      }
      if (r.models.length > 0) {
        const seen = new Set(r.models.map((m) => m.id));
        setModels([...r.models, ...models.filter((m) => !seen.has(m.id))]);
      }
      setFetchNotice(r.notice);
    } finally {
      setFetching(false);
    }
  };

  const clearKeyNow = (): void => {
    if (!editingId) return;
    if (!clearArmed) {
      setClearArmed(true);
      clearTimer.current = window.setTimeout(() => {
        setClearArmed(false);
        clearTimer.current = undefined;
      }, 3000);
      return;
    }
    disarmClear();
    setKeyValue('');
    clearProviderKey(editingId);
  };

  const onSave = (): void => {
    setFetchErr('');
    setFetchNotice('');
    const r = saveProviderForm({
      id: idValue,
      name: nameValue,
      baseUrl: baseValue,
      protocol,
      models,
      keyInput: keyValue,
    });
    if (!r.ok) {
      showErrors(r.errors);
      return;
    }
    setErrors({});
  };

  return (
    <div className="ms-form">
      <div className="ms-form-head">
        <h4>{editing ? '编辑模型提供商' : '添加自定义模型提供商'}</h4>
      </div>
      <p className="ms-form-desc">
        连接中转站、自部署服务或其他兼容 OpenAI / Anthropic / Gemini 协议的接口，需填写 API 地址、协议和模型。
      </p>
      <div className="ms-form-grid">
        <div className="ms-field">
          <Field
            ref={idRef}
            id={FIELD_IDS.id}
            name="id"
            label="Provider ID"
            placeholder="acme-gateway"
            autoComplete="off"
            spellCheck={false}
            readOnly={Boolean(editing)}
            value={idValue}
            invalid={Boolean(errors.id)}
            onChange={(e) => {
              const v = e.target.value;
              setIdValue(v);
              if (!nameEdited) setNameValue(v);
            }}
          />
          <p className="ms-hint">以小写字母开头的标识，在请求中唯一标识该提供商。</p>
          <p className="ms-err" id="msPfIdErr" role="alert" hidden={!errors.id}>
            {errors.id ?? ''}
          </p>
        </div>
        <div className="ms-field">
          <Field
            ref={nameRef}
            id={FIELD_IDS.name}
            name="name"
            label="显示名称"
            placeholder="显示名称"
            autoComplete="off"
            value={nameValue}
            invalid={Boolean(errors.name)}
            onChange={(e) => {
              setNameValue(e.target.value);
              setNameEdited(true);
            }}
          />
          <p className="ms-err" id="msPfNameErr" role="alert" hidden={!errors.name}>
            {errors.name ?? ''}
          </p>
        </div>
        <div className="ms-field is-full">
          <Field
            ref={baseRef}
            id={FIELD_IDS.baseUrl}
            name="baseUrl"
            label="API 地址"
            placeholder={isLocal ? 'http://127.0.0.1:11434' : 'https://gateway.example/v1'}
            autoComplete="off"
            spellCheck={false}
            value={baseValue}
            invalid={Boolean(errors.baseUrl) || credHint !== null}
            onChange={(e) => setBaseValue(e.target.value)}
          />
          <p className="ms-err" id="msPfBaseErr" role="alert" hidden={!errors.baseUrl}>
            {errors.baseUrl ?? ''}
          </p>
          <p className="ms-err" id="msPfBaseCred" role="alert" hidden={credHint === null}>
            {credHint === null ? '' : `地址中包含凭据参数（${credHint}），请改用下方密钥输入框。`}
          </p>
        </div>
        <div className="ms-field">
          <label className="ms-label" htmlFor={FIELD_IDS.protocol}>
            API 协议
          </label>
          <select
            ref={protoRef}
            id={FIELD_IDS.protocol}
            name="protocol"
            className="ms-input"
            value={protocol}
            aria-invalid={errors.protocol ? 'true' : undefined}
            onChange={(e) => setProtocol(e.target.value)}
          >
            {API_PROTOCOLS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          <p className="ms-err" id="msPfProtocolErr" role="alert" hidden={!errors.protocol}>
            {errors.protocol ?? ''}
          </p>
        </div>
        <div className="ms-field is-full" hidden={isLocal}>
          <Field
            id={FIELD_IDS.key}
            name="apiKey"
            type="password"
            label="API 密钥"
            autoComplete="off"
            placeholder={keyPlaceholder(Boolean(editing), snap.persistent, hasFormKey)}
            value={keyValue}
            onChange={(e) => setKeyValue(e.target.value)}
          />
          <p className="ms-hint">{keyHintText(isLocal, snap.persistent, inKeychain, hasFormKey)}</p>
          <button
            type="button"
            className={'ms-key-clear' + (clearArmed ? ' is-armed' : '')}
            hidden={!(snap.persistent && hasFormKey)}
            onClick={clearKeyNow}
          >
            {clearArmed ? '再点一次确认清除' : clearLabel}
          </button>
          {/* 校验器不产 key 字段错误（旧代码同样只清空该槽位），保留槽位保持 DOM 对等 */}
          <p className="ms-err" id="msPfKeyErr" role="alert" hidden>
            {''}
          </p>
        </div>
        <div className="ms-field is-full" ref={modelsBoxRef} tabIndex={-1}>
          <div className="ms-field-row">
            <span className="ms-label">模型目录</span>
            <button type="button" className="ms-btn" disabled={fetching} onClick={() => void onFetch()}>
              {fetching ? '获取中…' : '获取可用模型'}
            </button>
          </div>
          <ul className="ms-models" hidden={models.length === 0}>
            {models.map((m) => (
              <li key={m.id}>
                <span className="id">{m.id}</span>
                {m.label ? <span className="lbl">{m.label}</span> : null}
                <button
                  type="button"
                  className="x"
                  aria-label={`移除模型 ${m.id}`}
                  onClick={() => setModels(models.filter((x) => x !== m))}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <div className="ms-models-empty" hidden={models.length > 0}>
            模型选择器中将不显示任何模型；目录外 ID 仍可直接发送。
          </div>
          <p className="ms-err" role="alert" hidden={!errors.models}>
            {errors.models ?? ''}
          </p>
          <p className="ms-err" role="alert" hidden={!fetchErr}>
            {fetchErr}
          </p>
          <p className="ms-hint" role="status" hidden={!fetchNotice}>
            {fetchNotice}
          </p>
          <div className="ms-model-add" hidden={!addRowOpen}>
            <input
              ref={newModelRef}
              className="ms-input"
              aria-label="模型 ID"
              placeholder="模型 ID，如 deepseek-chat"
              autoComplete="off"
              spellCheck={false}
              value={newModel}
              onChange={(e) => setNewModel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addModel();
                }
              }}
            />
            <button type="button" className="ms-btn" onClick={addModel}>
              添加
            </button>
          </div>
          <button
            type="button"
            className="ms-add"
            hidden={addRowOpen}
            onClick={() => {
              setAddRowOpen(true);
              window.setTimeout(() => newModelRef.current?.focus(), 0);
            }}
          >
            ＋ 添加模型
          </button>
        </div>
      </div>
      <div className="ms-form-actions">
        <button type="button" className="ms-btn is-primary" onClick={onSave}>
          保存
        </button>
        <button type="button" className="ms-btn" onClick={() => cancelProviderForm()}>
          取消
        </button>
      </div>
    </div>
  );
}

/* ================= 模型提供商段 ================= */

export function ProviderSection() {
  const snap = useSyncExternalStore(subscribeModelSettings, getModelSettingsSnapshot);
  return (
    <section className="set-section" aria-labelledby="msProvidersTitle">
      <div className="ms-sec-head">
        <h3 id="msProvidersTitle">模型提供商</h3>
        <span className="ms-count" id="msProviderCount">
          {snap.providerCountText}
        </span>
      </div>
      <ul className="ms-provider-list" id="msProviderList">
        {snap.providerVMs.length === 0 ? (
          <li className="ms-empty">还没有提供商，可以添加一个自定义接口。</li>
        ) : (
          snap.providerVMs.map((p) => (
            <ProviderItem
              key={p.config.id}
              p={p}
              onEdit={() => openProviderForm(p.config.id)}
              onDelete={() => {
                if (window.confirm(`删除提供商「${p.config.name}」？`)) deleteProviderById(p.config.id);
              }}
            />
          ))
        )}
      </ul>
      <p className="ms-err" id="msVaultNotice" role="alert" hidden={!snap.vaultNotice}>
        {snap.vaultNotice}
      </p>
      <button type="button" className="ms-add" id="msAddProvider" onClick={() => openProviderForm('add')}>
        ＋ 添加自定义模型提供商
      </button>
      <div className="ms-form-wrap" id="msFormWrap" hidden={snap.form === null}>
        {snap.form === null ? null : <ProviderForm key={snap.form} snap={snap} />}
      </div>
    </section>
  );
}
