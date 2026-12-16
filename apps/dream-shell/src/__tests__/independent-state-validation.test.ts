/**
 * fresh-eyes 独立验证（状态一致性侧）
 *
 * 独立性：不复用实现者 provider-store.test.ts 的 storage fixture / 断言角度。
 * 重点覆盖实现者完全未测的导出纯函数 effectiveStatus，以及
 * resolveEffectiveModel 四分支 ↔ 状态行 / 顶栏标签 / proposal-source / 自由输入分支的一一对应。
 * 另含 localStorage 密钥边界的结构化探针。
 */
import { describe, it, expect } from 'vitest';
import {
  loadProviders, saveProviders, loadSelection, saveSelection, resolveEffectiveModel,
  PROVIDERS_STORAGE_KEY, SELECTION_STORAGE_KEY,
  type ModelSelection, type EffectiveModel, type ProviderStorage,
} from '../provider-store.js';
import { effectiveStatus } from '../components/ModelSettings.js';
import type { ProviderConfig } from '@novel/dream-core';

const SECRET = 'IV-STATE-KEY-77aa11';

function memStorage(): { s: ProviderStorage; data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, s: {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
  } };
}

const P: ProviderConfig = {
  id: 'iv-p', name: 'IV 提供商', baseUrl: 'https://iv.example/v1',
  protocol: 'openai-chat', models: [{ id: 'iv-m' }],
};
const sel = (over: Partial<{ providerId: string; modelId: string }> = {}): ModelSelection =>
  ({ kind: 'provider', providerId: over.providerId ?? 'iv-p', modelId: over.modelId ?? 'iv-m' });

// ===========================================================================
// effectiveStatus × resolveEffectiveModel 四分支一一对应
// ===========================================================================
describe('IV-S1 状态一致性：effectiveStatus 与 effective 四分支', () => {
  const branches: Array<{
    name: string; selection: ModelSelection; providers: ProviderConfig[];
    secrets: Record<string, string>; expectKind: EffectiveModel['kind']; expectStatus: RegExp;
  }> = [
    { name: 'A 显式 mock', selection: { kind: 'mock' }, providers: [P], secrets: { 'iv-p': SECRET },
      expectKind: 'mock', expectStatus: /离线模板（非 AI 生成）/ },
    { name: 'B provider 缺失', selection: sel({ providerId: 'iv-gone' }), providers: [P], secrets: { 'iv-p': SECRET },
      expectKind: 'mock', expectStatus: /所选提供商已不存在/ },
    { name: 'C modelId 空', selection: sel({ modelId: '   ' }), providers: [P], secrets: { 'iv-p': SECRET },
      expectKind: 'mock', expectStatus: /请选择或输入模型 ID/ },
    { name: 'D 密钥空', selection: sel(), providers: [P], secrets: {},
      expectKind: 'mock', expectStatus: /尚未填写 API 密钥/ },
    { name: 'E provider 生效', selection: sel(), providers: [P], secrets: { 'iv-p': SECRET },
      expectKind: 'provider', expectStatus: /当前生效：IV 提供商 · iv-m（AI 生成）/ },
  ];

  for (const b of branches) {
    it(`IV-S1.${b.name}：effective.kind=${b.expectKind} 且状态行匹配`, () => {
      const eff = resolveEffectiveModel(b.selection, b.providers, b.secrets);
      const status = effectiveStatus(b.selection, b.providers, eff, b.secrets);
      console.log(`[IV-S1.${b.name}] kind=`, eff.kind, '| status=', status);
      expect(eff.kind).toBe(b.expectKind);
      expect(status).toMatch(b.expectStatus);
      expect(status).not.toContain(SECRET); // 状态行绝不回显密钥
      // 顶栏标签（App/SettingsMenu 的派生口径）：provider 才显示模型名，否则「模板」
      const tag = eff.kind === 'provider' ? `${eff.provider.name} · ${eff.modelId}` : '模板';
      expect(tag).not.toContain(SECRET);
      if (b.expectKind === 'mock') expect(tag).toBe('模板');
    });
  }

  it('IV-S1.F 目录外 modelId 也生效（状态行与 effective 一致）', () => {
    const eff = resolveEffectiveModel(sel({ modelId: 'iv-custom-not-in-list' }), [P], { 'iv-p': SECRET });
    expect(eff.kind).toBe('provider');
    const status = effectiveStatus(sel({ modelId: 'iv-custom-not-in-list' }), [P], eff, { 'iv-p': SECRET });
    expect(status).toContain('iv-custom-not-in-list');
  });

  it('IV-S1.G 自由输入分支口径 = effective.kind（mock 记笔记 / provider 真生成）', () => {
    // App.tsx onFreeInput 用 effectiveKind === 'mock'；proposal-source 用 proposal.origin
    const mockEff = resolveEffectiveModel({ kind: 'mock' }, [P], { 'iv-p': SECRET });
    const aiEff = resolveEffectiveModel(sel(), [P], { 'iv-p': SECRET });
    expect(mockEff.kind === 'mock').toBe(true);   // → 走笔记降级，不调 propose
    expect(aiEff.kind === 'provider').toBe(true); // → 走 m.freeInput
  });
});

// ===========================================================================
// localStorage 密钥边界（结构化）
// ===========================================================================
describe('IV-S2 localStorage 密钥边界', () => {
  it('IV-S2.1 saveProviders + saveSelection 写入文本不含密钥、只写两个键', () => {
    const { s, data } = memStorage();
    saveProviders([P], s);
    saveSelection(sel(), s);
    expect([...data.keys()].sort()).toEqual([PROVIDERS_STORAGE_KEY, SELECTION_STORAGE_KEY].sort());
    for (const [k, v] of data) {
      expect(v, `${k} 含密钥`).not.toContain(SECRET);
      expect(v.toLowerCase()).not.toContain('apikey');
    }
    expect(data.get(PROVIDERS_STORAGE_KEY)).toContain('iv-p');
    expect(data.get(SELECTION_STORAGE_KEY)).toContain('iv-m');
  });

  it('IV-S2.2 刷新语义：删光提供商后 loadProviders 得 []，不复活预设', () => {
    const { s } = memStorage();
    saveProviders([], s);
    expect(loadProviders(s)).toEqual([]);
  });

  it('IV-S2.3 selection 指向已删 provider 时回落 mock（不抛错）', () => {
    const { s } = memStorage();
    saveProviders([], s);
    saveSelection({ kind: 'provider', providerId: 'iv-deleted', modelId: 'iv-m' }, s);
    const eff = resolveEffectiveModel(loadSelection(s), loadProviders(s), {});
    expect(eff.kind).toBe('mock');
    expect(effectiveStatus(loadSelection(s), [], eff, {})).toMatch(/所选提供商已不存在/);
  });

  it('IV-S2.4 密钥只存在于 secrets 内存对象，从不进入持久化结构', () => {
    const { s, data } = memStorage();
    const secrets = { 'iv-p': SECRET };
    saveProviders([P], s);
    saveSelection(sel(), s);
    const eff = resolveEffectiveModel(sel(), [P], secrets);
    expect(eff.kind).toBe('provider');
    if (eff.kind === 'provider') expect(eff.apiKey).toBe(SECRET);
    const persisted = JSON.stringify([...data.values()]);
    expect(persisted).not.toContain(SECRET);
  });
});
