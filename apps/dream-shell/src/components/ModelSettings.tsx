/**
 * 「当前模型」与「模型提供商」两个设置区块。
 * 所有模型状态变更都汇聚到 onModelStateChange（= App.applyModelState），保证单一事实源。
 */

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { protocolLabel, removeProvider, type ProviderConfig } from '@novel/dream-core';
import type { EffectiveModel, ModelSelection } from '../provider-store.js';
import { buildModelPicker, decodeModelValue } from '../model-picker.js';
import { ProviderForm } from './ProviderForm.js';

interface Props {
  providers: ProviderConfig[];
  selection: ModelSelection;
  secrets: Record<string, string>;
  effective: EffectiveModel;
  onModelStateChange: (providers: ProviderConfig[], selection: ModelSelection, secrets: Record<string, string>) => void;
}

/** 状态行是「当前到底跑什么」的唯一说明，按 effective 与 selection 的组合派生。 */
export function effectiveStatus(selection: ModelSelection, providers: ProviderConfig[], effective: EffectiveModel, secrets: Record<string, string>): string {
  if (effective.kind === 'provider') {
    return `当前生效：${effective.provider.name} · ${effective.modelId}（AI 生成）`;
  }
  if (selection.kind === 'mock') return '当前生效：离线模板（非 AI 生成）';
  const provider = providers.find((p) => p.id === selection.providerId);
  if (!provider) return '所选提供商已不存在，已回到离线模板';
  if (!selection.modelId.trim()) return '请选择或输入模型 ID，当前以离线模板运行';
  if (!(secrets[provider.id] ?? '').trim()) {
    return '该提供商尚未填写 API 密钥，当前以离线模板运行；在下方「模型提供商」里编辑并填入密钥后自动生效';
  }
  return '当前生效：离线模板（非 AI 生成）';
}

export function ModelSettings({ providers, selection, secrets, effective, onModelStateChange }: Props): JSX.Element {
  const [form, setForm] = useState<'add' | string | null>(null);
  const [modelDraft, setModelDraft] = useState(
    selection.kind === 'provider' ? selection.modelId : '',
  );

  // 外部（表单保存自动选中、删除提供商、下拉切换）改了 selection 时，输入框跟着对齐，
  // 避免状态行说「已生效 X」而输入框还空着。
  useEffect(() => {
    setModelDraft(selection.kind === 'provider' ? selection.modelId : '');
  }, [selection]);

  const picker = buildModelPicker(providers, selection);

  // 手动输入框的聚焦：选了「手动输入」后输入框可能需要本轮渲染才出现，用 tick 触发 effect
  const inputRef = useRef<HTMLInputElement>(null);
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (focusTick > 0) inputRef.current?.focus();
  }, [focusTick]);

  const commit = (p: ProviderConfig[], s: ModelSelection, k: Record<string, string>): void => {
    onModelStateChange(p, s, k);
  };

  const onPickerChange = (value: string): void => {
    const decoded = decodeModelValue(value);
    if (!decoded) return;
    if (decoded.kind === 'mock') {
      setModelDraft('');
      commit(providers, { kind: 'mock' }, secrets);
      return;
    }
    if (decoded.kind === 'invalid') return;
    if (decoded.kind === 'provider') {
      setModelDraft(decoded.modelId);
      commit(providers, { kind: 'provider', providerId: decoded.providerId, modelId: decoded.modelId }, secrets);
      return;
    }
    // 手动输入：已在该提供商 → 仅聚焦输入框，保留当前 modelId / draft
    if (selection.kind === 'provider' && selection.providerId === decoded.providerId) {
      setFocusTick((n) => n + 1);
      return;
    }
    // 换到别的提供商 → 空 modelId 等用户输入（不预填第一个模型，datalist 才能给出全部候选）
    const provider = providers.find((p) => p.id === decoded.providerId);
    if (!provider) return;
    setModelDraft('');
    commit(providers, { kind: 'provider', providerId: provider.id, modelId: '' }, secrets);
    setFocusTick((n) => n + 1);
  };

  const commitModelId = (): void => {
    if (selection.kind !== 'provider') return;
    const value = modelDraft.trim();
    if (value === selection.modelId) return;
    commit(providers, { kind: 'provider', providerId: selection.providerId, modelId: value }, secrets);
  };

  const onDelete = (provider: ProviderConfig): void => {
    if (!window.confirm(`删除提供商「${provider.name}」？`)) return;
    const nextProviders = removeProvider(providers, provider.id);
    const nextSecrets = { ...secrets };
    delete nextSecrets[provider.id];
    const nextSelection: ModelSelection =
      selection.kind === 'provider' && selection.providerId === provider.id
        ? { kind: 'mock' }
        : selection;
    if (form === provider.id) setForm(null);
    commit(nextProviders, nextSelection, nextSecrets);
  };

  const editingProvider = typeof form === 'string' && form !== 'add'
    ? providers.find((p) => p.id === form)
    : undefined;

  return (
    <>
      <section className="settings-section first" aria-labelledby="current-model-title">
        <h3 className="section-title" id="current-model-title">当前模型</h3>

        <div className="field">
          <label htmlFor="model-picker">模型</label>
          <select
            id="model-picker" className="field-input"
            value={picker.currentValue}
            onChange={(e) => onPickerChange(e.target.value)}
          >
            {picker.topOptions.map((o) => (
              <option key={o.value} value={o.value} disabled={o.kind === 'invalid'}>{o.label}</option>
            ))}
            {picker.groups.map((g) => (
              <optgroup key={g.providerId} label={g.label}>
                {g.options.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>

        {picker.manualProvider && (
          <div className="field">
            <label htmlFor="model-id-input">模型 ID</label>
            <input
              ref={inputRef}
              id="model-id-input" className="field-input" list="provider-model-list"
              value={modelDraft}
              placeholder="模型 ID（可从目录选，也可直接输入）"
              onChange={(e) => setModelDraft(e.target.value)}
              onBlur={commitModelId}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitModelId(); } }}
            />
            <datalist id="provider-model-list">
              {picker.manualProvider.models.map((m) => (
                <option key={m.id} value={m.id}>{m.label ?? m.id}</option>
              ))}
            </datalist>
            <p className="field-hint">目录外的模型 ID 也可以直接输入并发送；上方「模型」下拉已列出全部提供商的所有模型，任选一个会自动切换对应提供商。</p>
          </div>
        )}

        <p className="effective-status" role="status">{effectiveStatus(selection, providers, effective, secrets)}</p>
      </section>

      <section className="settings-section" aria-labelledby="providers-title">
        <div className="field-row">
          <h3 className="section-title" id="providers-title">模型提供商</h3>
          <span className="section-count">{providers.length} 个</span>
        </div>

        {providers.length === 0 && <p className="field-hint">还没有提供商，可以添加一个自定义接口。</p>}

        <ul className="provider-list">
          {providers.map((p) => {
            const inUse = selection.kind === 'provider' && selection.providerId === p.id;
            const hasKey = Boolean((secrets[p.id] ?? '').trim());
            return (
              <li className="provider-card" key={p.id}>
                <div className="provider-card-head">
                  <strong>{p.name}</strong>
                  {inUse && <span className="in-use-tag">当前使用</span>}
                </div>
                <dl className="provider-meta">
                  <div><dt>ID</dt><dd>{p.id}</dd></div>
                  <div><dt>协议</dt><dd>{protocolLabel(p.protocol)}</dd></div>
                  <div><dt>地址</dt><dd className="mono">{p.baseUrl}</dd></div>
                  <div><dt>模型</dt><dd>{p.models.length} 个模型</dd></div>
                  <div><dt>密钥</dt><dd className={hasKey ? 'key-ok' : 'key-missing'}>
                    {hasKey ? '密钥已填（仅内存）' : '未填密钥'}
                  </dd></div>
                </dl>
                <div className="provider-actions">
                  <button type="button" className="btn btn-quiet" onClick={() => setForm(p.id)}>编辑</button>
                  <button type="button" className="btn btn-quiet btn-danger" onClick={() => onDelete(p)}>删除</button>
                </div>
              </li>
            );
          })}
        </ul>

        <button type="button" className="btn btn-quiet add-provider" onClick={() => setForm('add')}>
          ＋ 添加自定义模型提供商
        </button>
      </section>

      {form !== null && (
        <section className="settings-section form-section" aria-labelledby="provider-form-title">
          <ProviderForm
            key={form}
            providers={providers}
            secrets={secrets}
            selection={selection}
            editing={form === 'add' ? undefined : editingProvider}
            onSaved={(p, s, k) => { setForm(null); commit(p, s, k); }}
            onCancel={() => setForm(null)}
          />
        </section>
      )}
    </>
  );
}
