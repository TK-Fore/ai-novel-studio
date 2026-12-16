/**
 * 聚合模型选择器纯函数单测（零 DOM）：
 * 一个下拉列出全部提供商的全部模型（按提供商分组），handle 手动输入与目录外 ID。
 */

import { describe, it, expect } from 'vitest';
import type { ProviderConfig } from '@novel/dream-core';
import {
  INVALID_OPTION_VALUE,
  MOCK_OPTION_VALUE,
  buildModelPicker,
  decodeModelValue,
  encodeModelValue,
} from '../model-picker.js';
import type { ModelSelection } from '../provider-store.js';

const deepseek: ProviderConfig = {
  id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1',
  protocol: 'openai-chat',
  models: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }],
};

const acme: ProviderConfig = {
  id: 'acme', name: 'Acme 网关', baseUrl: 'https://gateway.example/v1',
  protocol: 'anthropic-messages',
  models: [{ id: 'acme-1', label: 'Acme One' }, { id: 'acme-2' }],
};

const empty: ProviderConfig = {
  id: 'empty', name: '空目录', baseUrl: 'https://empty.example/v1',
  protocol: 'gemini', models: [],
};

const providers = (): ProviderConfig[] => [deepseek, acme, empty];
const sel = (providerId: string, modelId: string): ModelSelection =>
  ({ kind: 'provider', providerId, modelId });

describe('model-picker · 编码/解码', () => {
  it('跨提供商模型 encode → decode 还原 providerId + modelId', () => {
    const v = encodeModelValue({ kind: 'provider', providerId: 'acme', modelId: 'acme-2' });
    expect(decodeModelValue(v)).toEqual({ kind: 'provider', providerId: 'acme', modelId: 'acme-2' });
  });

  it('manual option value 解码为 kind:manual + providerId', () => {
    const v = encodeModelValue({ kind: 'manual', providerId: 'empty' });
    expect(decodeModelValue(v)).toEqual({ kind: 'manual', providerId: 'empty' });
  });

  it('顶层哨兵值与 invalid 哨兵值可解码', () => {
    expect(decodeModelValue(MOCK_OPTION_VALUE)).toEqual({ kind: 'mock' });
    expect(decodeModelValue(INVALID_OPTION_VALUE)).toEqual({ kind: 'invalid' });
  });

  it('非法输入（空串 / 非 JSON / 非对象 / 缺字段 / 未知 kind / 空 providerId）返回 null 不抛', () => {
    const bad = [
      '', '   ', '{bad', 'null', '42', '"str"', '[]',
      '{"kind":"weird"}',
      '{"kind":"provider"}',
      '{"kind":"provider","providerId":""}',
      '{"kind":"provider","providerId":"a"}',
      '{"kind":"provider","providerId":"a","modelId":5}',
      '{"kind":"manual"}',
      '{"kind":"manual","providerId":"  "}',
    ];
    for (const raw of bad) {
      expect(() => decodeModelValue(raw)).not.toThrow();
      expect(decodeModelValue(raw), raw).toBeNull();
    }
  });

  it('目录外任意 ID（含特殊字符）往返不丢字', () => {
    const weird = 'org/model:tag?x=1&y="2" #中文';
    const v = encodeModelValue({ kind: 'provider', providerId: 'acme', modelId: weird });
    expect(decodeModelValue(v)).toEqual({ kind: 'provider', providerId: 'acme', modelId: weird });
  });
});

describe('model-picker · buildModelPicker 聚合全部模型', () => {
  it('多提供商：所有模型都出现在 groups（跨 provider），空目录 provider 也保留 manual 组', () => {
    const p = buildModelPicker(providers(), { kind: 'mock' });
    expect(p.topOptions).toEqual([{ value: MOCK_OPTION_VALUE, label: '离线模板（无需 Key）', kind: 'mock' }]);
    expect(p.groups.map((g) => g.providerId)).toEqual(['deepseek', 'acme', 'empty']);
    expect(p.groups.map((g) => g.label)).toEqual([
      'DeepSeek（deepseek）', 'Acme 网关（acme）', '空目录（empty）',
    ]);
    expect(p.groups[0]!.options.map((o) => [o.kind, o.modelId])).toEqual([
      ['model', 'deepseek-chat'], ['model', 'deepseek-reasoner'], ['manual', undefined],
    ]);
    expect(p.groups[1]!.options.map((o) => [o.kind, o.modelId])).toEqual([
      ['model', 'acme-1'], ['model', 'acme-2'], ['manual', undefined],
    ]);
    expect(p.groups[2]!.options.map((o) => [o.kind, o.modelId])).toEqual([['manual', undefined]]);
    // 每个 model option 都可解码回它自己的 provider+model（选任意一项即切换）
    for (const g of p.groups) {
      for (const o of g.options.filter((x) => x.kind === 'model')) {
        expect(decodeModelValue(o.value)).toEqual({ kind: 'provider', providerId: g.providerId, modelId: o.modelId });
      }
    }
  });

  it('option label：有 label 用 `label（id）`，无 label 用 id', () => {
    const p = buildModelPicker(providers(), { kind: 'mock' });
    expect(p.groups[1]!.options[0]!.label).toBe('Acme One（acme-1）');
    expect(p.groups[1]!.options[1]!.label).toBe('acme-2');
  });

  it('mock：currentValue=MOCK，manualProvider=null，不含 invalid 项', () => {
    const p = buildModelPicker(providers(), { kind: 'mock' });
    expect(p.currentValue).toBe(MOCK_OPTION_VALUE);
    expect(p.manualProvider).toBeNull();
    expect(p.topOptions.some((o) => o.kind === 'invalid')).toBe(false);
  });

  it('选中目录内模型：currentValue 命中该 model option，manualProvider 为该提供商', () => {
    const p = buildModelPicker(providers(), sel('acme', 'acme-2'));
    expect(decodeModelValue(p.currentValue)).toEqual({ kind: 'provider', providerId: 'acme', modelId: 'acme-2' });
    const acmeGroup = p.groups[1]!;
    expect(acmeGroup.options.some((o) => o.value === p.currentValue && o.kind === 'model')).toBe(true);
    // 其他提供商组不出现 custom
    expect(p.groups[0]!.options.some((o) => o.kind === 'custom')).toBe(false);
    expect(p.manualProvider).toBe(acme);
  });

  it('目录外 modelId：在该提供商组补 custom 项且它就是 currentValue', () => {
    const p = buildModelPicker(providers(), sel('acme', 'acme-outside'));
    const acmeGroup = p.groups[1]!;
    const custom = acmeGroup.options.find((o) => o.kind === 'custom');
    expect(custom).toMatchObject({ kind: 'custom', providerId: 'acme', modelId: 'acme-outside', label: '自定义 · acme-outside' });
    expect(custom!.value).toBe(p.currentValue);
    expect(decodeModelValue(p.currentValue)).toEqual({ kind: 'provider', providerId: 'acme', modelId: 'acme-outside' });
    // 25 个真实模型之外的「我觉得是别的提供商的模型」也同理落在自己组里
    const cross = buildModelPicker(providers(), sel('deepseek', 'acme-1'));
    expect(cross.groups[0]!.options.some((o) => o.kind === 'custom' && o.modelId === 'acme-1')).toBe(true);
    expect(cross.groups[1]!.options.some((o) => o.kind === 'custom')).toBe(false);
  });

  it('modelId 为空（含纯空白）：currentValue 是该提供商组的 manual option，不显示 custom', () => {
    for (const mid of ['', '   ']) {
      const p = buildModelPicker(providers(), sel('acme', mid));
      const acmeGroup = p.groups[1]!;
      expect(p.currentValue).toBe(encodeModelValue({ kind: 'manual', providerId: 'acme' }));
      expect(acmeGroup.options.some((o) => o.value === p.currentValue && o.kind === 'manual')).toBe(true);
      expect(acmeGroup.options.some((o) => o.kind === 'custom')).toBe(false);
      expect(p.manualProvider).toBe(acme);
    }
  });

  it('provider 不存在：追加 disabled invalid 项且 currentValue=INVALID，manualProvider=null', () => {
    const p = buildModelPicker(providers(), sel('ghost', 'x'));
    expect(p.currentValue).toBe(INVALID_OPTION_VALUE);
    expect(p.topOptions).toEqual([
      { value: MOCK_OPTION_VALUE, label: '离线模板（无需 Key）', kind: 'mock' },
      { value: INVALID_OPTION_VALUE, label: '所选提供商已不存在（ghost）', kind: 'invalid' },
    ]);
    expect(p.manualProvider).toBeNull();
    // 仍然列出所有已存在提供商的全部模型
    expect(p.groups.flatMap((g) => g.options).filter((o) => o.kind === 'model')).toHaveLength(4);
  });

  it('空 providers 列表：只有 mock 顶层项（selection 指向 provider 时再加 invalid 项）', () => {
    const mock = buildModelPicker([], { kind: 'mock' });
    expect(mock.topOptions).toHaveLength(1);
    expect(mock.groups).toEqual([]);
    expect(mock.currentValue).toBe(MOCK_OPTION_VALUE);
    expect(mock.manualProvider).toBeNull();

    const ghost = buildModelPicker([], sel('ghost', 'm'));
    expect(ghost.topOptions.map((o) => o.kind)).toEqual(['mock', 'invalid']);
    expect(ghost.currentValue).toBe(INVALID_OPTION_VALUE);
    expect(ghost.groups).toEqual([]);
  });

  it('25 模型提供商：下拉含全部 25 个 model 项 + 1 个 manual，顺序保留，currentValue 不影响其他项', () => {
    const models = Array.from({ length: 25 }, (_, i) => ({ id: `free-model-${String(i + 1).padStart(2, '0')}` }));
    const free: ProviderConfig = {
      id: 'free-api', name: 'Free API', baseUrl: 'https://free.example/v1',
      protocol: 'openai-chat', models,
    };
    const list = [free, acme];
    // 选第一个模型（正是原 datalist 会按前缀过滤成只剩 1 条的复发场景）
    const p = buildModelPicker(list, sel('free-api', 'free-model-01'));
    const group = p.groups[0]!;
    const modelOptions = group.options.filter((o) => o.kind === 'model');
    expect(modelOptions).toHaveLength(25);
    expect(group.options).toHaveLength(26); // 25 model + 1 manual
    expect(modelOptions.map((o) => o.modelId)).toEqual(models.map((m) => m.id));
    expect(group.options.some((o) => o.kind === 'manual')).toBe(true);
    // currentValue 是 25 个里的第一个，但其余 24 个仍在 groups 里（浏览器下拉只按当前值选中，不过滤）
    expect(p.currentValue).toBe(modelOptions[0]!.value);
    expect(modelOptions.some((o) => o.value === p.currentValue)).toBe(true);
    expect(decodeModelValue(p.currentValue)).toEqual({ kind: 'provider', providerId: 'free-api', modelId: 'free-model-01' });
    // 跨提供商（acme）的模型也一起列出
    expect(p.groups[1]!.options.filter((o) => o.kind === 'model')).toHaveLength(2);

    // modelId 为空（manual 路径）时 25 个模型一个不少，且 currentValue 落到 manual 项
    const manual = buildModelPicker(list, sel('free-api', ''));
    expect(manual.groups[0]!.options.filter((o) => o.kind === 'model')).toHaveLength(25);
    expect(manual.currentValue).toBe(encodeModelValue({ kind: 'manual', providerId: 'free-api' }));
    expect(manual.groups[0]!.options.some((o) => o.value === manual.currentValue && o.kind === 'manual')).toBe(true);
  });
});
