import { describe, it, expect } from 'vitest';
import type { ProviderConfig } from '@novel/dream-core';
import {
  explainOfflineFallback,
  nextSelectionAfterProviderSave,
  resolveEffectiveModel,
  type ModelSelection,
} from '../provider-store.js';

const freeApi: ProviderConfig = {
  id: 'free-api',
  name: 'Free API',
  baseUrl: 'https://free.example/v1',
  protocol: 'openai-chat',
  models: Array.from({ length: 25 }, (_, i) => ({ id: `free-model-${String(i + 1).padStart(2, '0')}` })),
};

const acme: ProviderConfig = {
  id: 'acme',
  name: 'Acme',
  baseUrl: 'https://acme.example/v1',
  protocol: 'anthropic-messages',
  models: [{ id: 'acme-1' }, { id: 'acme-2' }],
};

describe('provider-store · nextSelectionAfterProviderSave', () => {
  it('复现修复：无密钥时选了目录外 modelId，编辑填密钥保存后不被覆盖，且立即生效', () => {
    const selection: ModelSelection = { kind: 'provider', providerId: 'free-api', modelId: 'custom-model-x' };
    // 保存前：无密钥 → 离线模板
    expect(resolveEffectiveModel(selection, [freeApi], {}).kind).toBe('mock');
    // 保存（填入密钥）后：selection 保留目录外 modelId
    const next = nextSelectionAfterProviderSave(selection, freeApi, false);
    expect(next).toEqual({ kind: 'provider', providerId: 'free-api', modelId: 'custom-model-x' });
    const eff = resolveEffectiveModel(next, [freeApi], { 'free-api': 'sk-test' });
    expect(eff.kind).toBe('provider');
    if (eff.kind === 'provider') {
      expect(eff.provider.id).toBe('free-api');
      expect(eff.modelId).toBe('custom-model-x');
    }
  });

  it('新增带目录的提供商（mock → 自动选中）：取第一个目录模型', () => {
    const next = nextSelectionAfterProviderSave({ kind: 'mock' }, acme, true);
    expect(next).toEqual({ kind: 'provider', providerId: 'acme', modelId: 'acme-1' });
  });

  it('新增空目录提供商：选中该提供商但 modelId 为空，等用户输入', () => {
    const empty: ProviderConfig = { ...acme, models: [] };
    const next = nextSelectionAfterProviderSave({ kind: 'mock' }, empty, true);
    expect(next).toEqual({ kind: 'provider', providerId: 'acme', modelId: '' });
  });

  it('当前指向该提供商但 modelId 为空 → 保存后补第一个目录模型', () => {
    const selection: ModelSelection = { kind: 'provider', providerId: 'acme', modelId: '' };
    expect(nextSelectionAfterProviderSave(selection, acme, false)).toEqual({
      kind: 'provider', providerId: 'acme', modelId: 'acme-1',
    });
  });

  it('当前指向该提供商且 modelId 为空白 → 视为空并补第一个模型', () => {
    const selection: ModelSelection = { kind: 'provider', providerId: 'acme', modelId: '   ' };
    expect(nextSelectionAfterProviderSave(selection, acme, false)).toEqual({
      kind: 'provider', providerId: 'acme', modelId: 'acme-1',
    });
  });

  it('当前指向该提供商但目录为空且 modelId 为空 → 保持空（不凭空编造模型）', () => {
    const empty: ProviderConfig = { ...acme, models: [] };
    const selection: ModelSelection = { kind: 'provider', providerId: 'acme', modelId: '' };
    expect(nextSelectionAfterProviderSave(selection, empty, false)).toEqual({
      kind: 'provider', providerId: 'acme', modelId: '',
    });
  });

  it('当前指向另一个提供商 → 保存别的提供商不劫持选择', () => {
    const selection: ModelSelection = { kind: 'provider', providerId: 'free-api', modelId: 'custom-model-x' };
    expect(nextSelectionAfterProviderSave(selection, acme, false)).toEqual(selection);
    expect(nextSelectionAfterProviderSave(selection, acme, true)).toEqual(selection);
  });

  it('当前是离线模板 → 仅新增时自动切到新提供商；编辑已有提供商不打断离线选择', () => {
    const sel: ModelSelection = { kind: 'mock' };
    expect(nextSelectionAfterProviderSave(sel, acme, false)).toEqual({ kind: 'mock' });
    expect(nextSelectionAfterProviderSave(sel, acme, true)).toEqual({
      kind: 'provider', providerId: 'acme', modelId: 'acme-1',
    });
  });

  it('不修改入参 selection 对象（无副作用）', () => {
    const selection: ModelSelection = { kind: 'provider', providerId: 'acme', modelId: '  ' };
    const snapshot = { ...selection };
    const next = nextSelectionAfterProviderSave(selection, acme, false);
    expect(selection).toEqual(snapshot);
    expect(next).not.toBe(selection);
  });
});

describe('provider-store · explainOfflineFallback（选好了却仍在跑模板的原因横幅）', () => {
  const sel = (providerId: string, modelId: string): ModelSelection => ({ kind: 'provider', providerId, modelId });

  it('显式离线模板 / 真 AI 生效时不出横幅', () => {
    expect(explainOfflineFallback({ kind: 'mock' }, [freeApi], {})).toBeNull();
    expect(explainOfflineFallback(sel('free-api', 'free-model-01'), [freeApi], { 'free-api': 'sk-x' })).toBeNull();
  });

  it('选了真实模型但没有可用密钥（浏览器刷新后内存为空 / 钥匙串未保存）→ 提示缺密钥、正在跑固定模板', () => {
    const fb = explainOfflineFallback(sel('free-api', 'custom-model-x'), [freeApi], {});
    expect(fb?.kind).toBe('key-missing');
    expect(fb?.cta).toBe('去填密钥');
    expect(fb?.text).toContain('Free API · custom-model-x');
    expect(fb?.text).toContain('系统钥匙串');
    expect(fb?.text).toContain('离线模板');
  });

  it('密钥只有空白也算没填', () => {
    expect(explainOfflineFallback(sel('free-api', 'm1'), [freeApi], { 'free-api': '   ' })?.kind).toBe('key-missing');
  });

  it('没选模型 ID → model-missing；提供商被删 → provider-missing', () => {
    expect(explainOfflineFallback(sel('free-api', ''), [freeApi], { 'free-api': 'sk-x' })?.kind).toBe('model-missing');
    expect(explainOfflineFallback(sel('ghost', 'm'), [freeApi], { ghost: 'sk-x' })?.kind).toBe('provider-missing');
  });
});
