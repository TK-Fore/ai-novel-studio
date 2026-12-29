/**
 * F12：设置弹层（#settingsModal 壳 + 面板全部内容）。
 *
 * 壳：HostedDialog(host, id='settings', escClosable=false) → Dialog.Portal > Dialog.Backdrop(.modal-backdrop)
 *     + Dialog.Viewport(.modal) > Dialog.Popup(.modal-panel, aria-modal="true")。
 * 六段：当前模型（原生 select #msPicker + Field #msModelId + #msStatus）/ 模型提供商（计数 + 列表 +
 *       添加表单 + #msVaultNotice）/ 主题（ThemeGridInline）/ 导出排版（SettingsOptsInline）/
 *       错误日志（#logCount + #btnOpenLog）/ 关于。
 * 全部旧 id/类名/文案逐字保留；输入框一律走 kit/Field（label 必备、手机 16px、aria-invalid）。
 * 开合真源 = host.store（app.js 的 settingsHost/settingsDlg）；Esc 唯一权威仍是 layerStack.closeTop()。
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Dialog, Field, HostedDialog, Switch, type ReactDialogHost } from '../../kit/react';
import { DISABLED_NOTE, usePluginHost, type PluginVM } from '../../plugins/host';
import { PERMISSION_BADGE, PERMISSION_COPY, PERMISSION_ORDER, type PluginPermission } from '../../plugins/manifest';
import { API_PROTOCOLS, baseUrlCredentialHint, type ModelEntry, type ProviderErrors } from '@novel/dream-core';
import { getLog, logCountText, subscribeLog } from '../log/log-store';
import { SettingsOptsInline, ThemeGridInline } from './SettingsIsland';
import { WorldEventSection, type WorldEventDraft } from '../world/WorldEventSection';
import {
  cancelProviderForm,
  clearProviderKey,
  commitModelId,
  deleteProviderById,
  getModelSettingsSnapshot,
  openProviderForm,
  pickModelValue,
  requestProviderModels,
  saveProviderForm,
  setModelDraft,
  subscribeModelSettings,
  type ModelSettingsSnapshot,
  type ProviderVM,
} from './model-store';

export interface SettingsActions {
  /** 点「查看日志」 */
  openLog(): void;
  /** E7 插件开关：首次启用会先弹权限说明（宿主返回 needsConfirm → 弹窗确认后 confirmed:true 再来） */
  setPluginEnabled?(id: string, enabled: boolean, opts?: { confirmed?: boolean }): void;
  /** E7 卸载第三方插件（仅可卸插件显示入口） */
  uninstallPlugin?(id: string): void;
  /** 世界设定（WorldEvent 数据源）：最小录入入口 → commands/world.ts */
  addWorldEvent?(draft: WorldEventDraft): Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string };
  refreshWorld?(): void;
}

/* ================= 插件（E7） ================= */

function permBadgesOf(vm: PluginVM): PluginPermission[] {
  return PERMISSION_ORDER.filter((p) => vm.permissions.includes(p));
}

function PluginCard({ vm, setEnabled, uninstall }: {
  vm: PluginVM;
  setEnabled?: (id: string, enabled: boolean, opts?: { confirmed?: boolean }) => void;
  uninstall?: (id: string) => void;
}) {
  const disabled = !vm.enabled;
  return (
    <li className="plg-card" data-plugin-id={vm.id} data-enabled={vm.enabled ? 'true' : 'false'}>
      <div className="plg-head">
        <div className="plg-main">
          <div className="plg-name">
            {vm.name}
            {vm.locked ? <span className="plg-lock">· 纯外观</span> : null}
          </div>
          <p className="plg-summary">{vm.summary}</p>
          <div className="plg-badges">
            {permBadgesOf(vm).map((p) => (
              <span key={p} className="plg-badge" title={PERMISSION_COPY[p]}>
                {PERMISSION_BADGE[p]}
              </span>
            ))}
          </div>
          <div className={disabled ? 'plg-status is-off' : 'plg-status'}>{disabled ? DISABLED_NOTE : vm.statusText}</div>
        </div>
        <Switch.Root
          checked={vm.enabled}
          disabled={vm.locked === true}
          aria-label={`启用 ${vm.name}`}
          onCheckedChange={(checked: boolean) => setEnabled?.(vm.id, checked, { confirmed: false })}
        >
          <Switch.Thumb />
        </Switch.Root>
      </div>
      {vm.canUninstall && uninstall ? (
        <div className="plg-acts">
          <button type="button" className="ms-btn is-danger plg-uninstall" onClick={() => uninstall(vm.id)}>
            卸载
          </button>
        </div>
      ) : null}
    </li>
  );
}

/* ================= 当前模型 ================= */

function CurrentModelSection({ snap, onFocusModelId }: { snap: ModelSettingsSnapshot; onFocusModelId: () => void }) {
  const picker = snap.picker;
  const manual = picker.manualProvider;
  return (
    <section className="set-section" aria-labelledby="msCurrentTitle">
      <h3 id="msCurrentTitle">当前模型</h3>
      <div className="ms-field">
        <label className="ms-label" htmlFor="msPicker">
          模型
        </label>
        <select
          id="msPicker"
          className="ms-input"
          value={picker.currentValue}
          onChange={(e) => {
            const r = pickModelValue(e.target.value);
            if (r.focusModelId) onFocusModelId();
          }}
        >
          {picker.topOptions.map((o) => (
            <option key={o.value} value={o.value} disabled={o.kind === 'invalid'}>
              {o.label}
            </option>
          ))}
          {picker.groups.map((g) => (
            <optgroup key={g.providerId} label={g.label}>
              {g.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      <div className="ms-field" id="msManualField" hidden={!manual}>
        <div className="ms-field-col">
          <Field
            id="msModelId"
            label="模型 ID"
            list="msModelList"
            placeholder="模型 ID（可从目录选，也可直接输入）"
            autoComplete="off"
            spellCheck={false}
            value={snap.modelDraft}
            onChange={(e) => setModelDraft(e.target.value)}
            onBlur={() => commitModelId()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitModelId();
              }
            }}
          />
        </div>
        <datalist id="msModelList">
          {snap.manualModels.map((m) => (
            <option key={m.id} value={m.id} label={m.label} />
          ))}
        </datalist>
        <p className="ms-hint">目录外的模型 ID 也可以直接输入并发送；上方「模型」下拉已列出全部提供商的所有模型。</p>
      </div>
      <p className={'ms-status' + (snap.statusClass ? ' ' + snap.statusClass : '')} id="msStatus" role="status">
        {snap.statusText}
      </p>
    </section>
  );
}

/* ================= 模型提供商列表 ================= */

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

/* ================= 面板本体 ================= */

export function SettingsDialog({ host, actions }: { host: ReactDialogHost; actions: SettingsActions }) {
  const snap = useSyncExternalStore(subscribeModelSettings, getModelSettingsSnapshot);
  const logList = useSyncExternalStore(subscribeLog, getLog);
  const pluginSnap = usePluginHost();
  const focusModelId = (): void => {
    window.setTimeout(() => {
      const el = document.getElementById('msModelId') as HTMLInputElement | null;
      if (el) el.focus();
    }, 0);
  };
  return (
    <HostedDialog host={host} id="settings" escClosable={false}>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Viewport className="modal">
          <Dialog.Popup id="settingsPanel" className="modal-panel" aria-modal="true">
            <header className="modal-head">
              <Dialog.Title id="settingsTitle">设置</Dialog.Title>
              <span className="grow" />
              <Dialog.Close type="button" className="icon-btn" aria-label="关闭设置">
                ×
              </Dialog.Close>
            </header>
            <div className="modal-body">
              <CurrentModelSection snap={snap} onFocusModelId={focusModelId} />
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
                  {snap.form === null ? null : (
                    <ProviderForm key={snap.form} snap={snap} />
                  )}
                </div>
              </section>
              <section className="set-section">
                <h3>主题</h3>
                <ThemeGridInline />
              </section>
              <section className="set-section">
                <h3>导出排版</h3>
                <div className="opts">
                  <SettingsOptsInline />
                </div>
              </section>
              <section className="set-section">
                <div className="ms-sec-head">
                  <h3>错误日志</h3>
                  <span className="ms-count" id="logCount">
                    {logCountText(logList.length)}
                  </span>
                </div>
                <p className="ms-hint">
                  请求模型、保存稿件等出错时会自动记录（对已知密钥形态自动脱敏，非穷举；可能含请求地址与堆栈）；仅存本机、保留最近 100 条 / 7 天，可随时清空。
                </p>
                <button type="button" className="ms-add" id="btnOpenLog" onClick={() => actions.openLog()}>
                  查看日志
                </button>
              </section>
              <section className="set-section" aria-labelledby="pluginsTitle">
                <div className="ms-sec-head">
                  <h3 id="pluginsTitle">插件</h3>
                  <span className="ms-count" id="pluginsCount">
                    {pluginSnap.items.filter((p) => p.enabled).length} / {pluginSnap.items.length} 已启用
                  </span>
                </div>
                <p className="ms-hint">
                  关掉某个插件，它的入口会消失、数据保留，随时可以在这里再打开；内置插件只可关闭，不可卸载。
                </p>
                <ul className="plg-list" id="pluginsList">
                  {pluginSnap.items.map((vm) => (
                    <PluginCard key={vm.id} vm={vm} setEnabled={actions.setPluginEnabled} uninstall={actions.uninstallPlugin} />
                  ))}
                </ul>
              </section>
              {actions.addWorldEvent ? (
                <WorldEventSection actions={{ addEvent: actions.addWorldEvent, refresh: actions.refreshWorld }} />
              ) : null}
              <section className="set-section">
                <h3>关于</h3>
                <p className="set-about">
                  写稿时一段一行：行尾折行只是软折行，仍属同一段；只有 <kbd>Enter</kbd> 才开新段。
                  <br />
                  梦境（= 抉择模式）里的选项只写进暂存稿，点「确定合并」才会动中栏正文。
                </p>
              </section>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </HostedDialog>
  );
}

/** app.js 启动时调一次；容器缺失退化 no-op。 */
export function mountSettingsDialog(container: HTMLElement | null, deps: { host: ReactDialogHost; actions: SettingsActions }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<SettingsDialog host={deps.host} actions={deps.actions} />);
  return root;
}
