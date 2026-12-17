import { describe, it, expect } from 'vitest';
import { DEEPSEEK_PROVIDER, type ProviderConfig } from '@novel/dream-core';
import {
  PROVIDERS_STORAGE_KEY,
  SELECTION_STORAGE_KEY,
  explainOfflineFallback,
  loadProviders,
  loadSelection,
  resolveEffectiveModel,
  saveProviders,
  saveSelection,
  type ModelSelection,
  type ProviderStorage,
} from '../provider-store.js';

function makeStorage(): ProviderStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

const custom = (): ProviderConfig => ({
  id: 'acme',
  name: 'Acme 网关',
  baseUrl: 'https://gateway.example/v1',
  protocol: 'anthropic-messages',
  models: [{ id: 'acme-chat' }],
});

describe('provider-store · providers', () => {
  it('无存储 / 无记录时默认 [DeepSeek]', () => {
    expect(loadProviders(null)).toEqual([DEEPSEEK_PROVIDER]);
    expect(loadProviders(makeStorage())).toEqual([DEEPSEEK_PROVIDER]);
  });

  it('坏 JSON / 非数组回落默认', () => {
    for (const raw of ['{bad', '"hello"', '42', 'null', '']) {
      const s = makeStorage();
      s.setItem(PROVIDERS_STORAGE_KEY, raw);
      expect(loadProviders(s)).toEqual([DEEPSEEK_PROVIDER]);
    }
  });

  it('裁决：合法空数组不回落预设', () => {
    const s = makeStorage();
    s.setItem(PROVIDERS_STORAGE_KEY, '[]');
    expect(loadProviders(s)).toEqual([]);
  });

  it('持久化往返稳定，且序列化文本不含任何密钥字样', () => {
    const s = makeStorage();
    const list = [DEEPSEEK_PROVIDER, custom()];
    saveProviders(list, s);
    expect(loadProviders(s)).toEqual(list);
    const text = s.map.get(PROVIDERS_STORAGE_KEY) ?? '';
    expect(text).not.toMatch(/apiKey|api_key|secret|密钥|sk-/i);
  });

  it('无存储时 save 静默不抛', () => {
    expect(() => saveProviders([custom()], null)).not.toThrow();
  });
});

describe('provider-store · selection', () => {
  it('无记录 / 坏 JSON / 结构非法 → mock', () => {
    expect(loadSelection(null)).toEqual({ kind: 'mock' });
    const s = makeStorage();
    for (const raw of ['{bad', '[]', 'null', '{"kind":"weird"}', '{"kind":"provider"}', '{"kind":"provider","providerId":"  "}']) {
      s.setItem(SELECTION_STORAGE_KEY, raw);
      expect(loadSelection(s)).toEqual({ kind: 'mock' });
    }
  });

  it('providerId 合法但 modelId 缺失 → 空字符串，等用户输入', () => {
    const s = makeStorage();
    s.setItem(SELECTION_STORAGE_KEY, '{"kind":"provider","providerId":" acme "}');
    expect(loadSelection(s)).toEqual({ kind: 'provider', providerId: 'acme', modelId: '' });
  });

  it('往返稳定且只写 selection 键', () => {
    const s = makeStorage();
    const sel: ModelSelection = { kind: 'provider', providerId: 'acme', modelId: 'acme-chat' };
    saveSelection(sel, s);
    expect(loadSelection(s)).toEqual(sel);
    expect([...s.map.keys()]).toEqual([SELECTION_STORAGE_KEY]);
    expect(s.map.get(SELECTION_STORAGE_KEY)).not.toMatch(/apiKey|secret|密钥|sk-/i);
  });
});

describe('provider-store · resolveEffectiveModel 五种分支', () => {
  const providers = [DEEPSEEK_PROVIDER, custom()];
  const secrets = { deepseek: 'sk-deepseek', acme: 'sk-acme' };

  it('1) selection 为 mock → mock', () => {
    expect(resolveEffectiveModel({ kind: 'mock' }, providers, secrets)).toEqual({ kind: 'mock' });
  });

  it('2) provider 不存在 → mock', () => {
    expect(resolveEffectiveModel({ kind: 'provider', providerId: 'ghost', modelId: 'x' }, providers, secrets))
      .toEqual({ kind: 'mock' });
  });

  it('3) modelId 空（含纯空白）→ mock', () => {
    expect(resolveEffectiveModel({ kind: 'provider', providerId: 'acme', modelId: '   ' }, providers, secrets))
      .toEqual({ kind: 'mock' });
  });

  it('4) 密钥空 → mock', () => {
    expect(resolveEffectiveModel({ kind: 'provider', providerId: 'acme', modelId: 'acme-chat' }, providers, {}))
      .toEqual({ kind: 'mock' });
    expect(resolveEffectiveModel({ kind: 'provider', providerId: 'acme', modelId: 'acme-chat' }, providers, { acme: '  ' }))
      .toEqual({ kind: 'mock' });
  });

  it('5) 正常 → provider + modelId + apiKey', () => {
    expect(resolveEffectiveModel({ kind: 'provider', providerId: 'acme', modelId: 'acme-chat' }, providers, secrets))
      .toEqual({ kind: 'provider', provider: custom(), modelId: 'acme-chat', apiKey: 'sk-acme' });
  });

  it('目录外 modelId 也可直接生效（不校验目录）', () => {
    const r = resolveEffectiveModel({ kind: 'provider', providerId: 'deepseek', modelId: 'anything-else' }, providers, secrets);
    expect(r.kind).toBe('provider');
    if (r.kind === 'provider') expect(r.modelId).toBe('anything-else');
  });

  it('6) ollama-native 无密钥也生效（豁免密钥门槛）', () => {
    const local: ProviderConfig = {
      id: 'ollama',
      name: '本机 Ollama',
      baseUrl: 'http://127.0.0.1:11434',
      protocol: 'ollama-native',
      models: [{ id: 'llama3.2' }],
    };
    const sel: ModelSelection = { kind: 'provider', providerId: 'ollama', modelId: 'llama3.2' };
    expect(resolveEffectiveModel(sel, [local], {})).toEqual({
      kind: 'provider', provider: local, modelId: 'llama3.2', apiKey: '',
    });
    // 退化说明也不该提示「未填密钥」
    expect(explainOfflineFallback(sel, [local], {})).toBeNull();
  });
});
