/**
 * 「当前模型」聚合选择器纯函数层（零 React / 零 DOM，可单测）。
 *
 * 设计：一个 <select> 里按提供商分 optgroup 列出**全部提供商的全部模型**，
 * 选任意模型自动带出对应提供商；每个提供商末尾还有「✎ 手动输入模型 ID…」项，
 * 保留输入目录外任意模型 ID 的能力（手动输入框的 datalist 只作辅助）。
 *
 * 之所以不再用「提供商 select + 模型 input(datalist)」两级拆分：原生 datalist 会按输入框已有值
 * 过滤建议项（切换提供商时预填了第一个模型 ID，就只剩 1 条），模型多的提供商会看起来「只有 1 个模型」。
 */

import type { ProviderConfig } from '@novel/dream-core';
import type { ModelSelection } from './provider-store.js';

export const MOCK_OPTION_VALUE = '__mock__';
export const INVALID_OPTION_VALUE = '__invalid__';

export type EncodedModelChoice =
  | { kind: 'provider'; providerId: string; modelId: string }
  | { kind: 'manual'; providerId: string };

/** 用 JSON 编码 option value，避免分隔符与模型 ID 字符冲突。 */
export function encodeModelValue(v: EncodedModelChoice): string {
  return JSON.stringify(v);
}

export type DecodedModelValue =
  | { kind: 'mock' }
  | { kind: 'provider'; providerId: string; modelId: string }
  | { kind: 'manual'; providerId: string }
  | { kind: 'invalid' }
  | null;

/** 解析失败的任意字符串返回 null，不抛；未知 kind / 缺字段同样 null。 */
export function decodeModelValue(value: string): DecodedModelValue {
  if (value === MOCK_OPTION_VALUE) return { kind: 'mock' };
  if (value === INVALID_OPTION_VALUE) return { kind: 'invalid' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const o = parsed as Record<string, unknown>;
  const providerId = typeof o.providerId === 'string' ? o.providerId : '';
  if (providerId.trim().length === 0) return null;
  if (o.kind === 'provider') {
    if (typeof o.modelId !== 'string') return null;
    return { kind: 'provider', providerId, modelId: o.modelId };
  }
  if (o.kind === 'manual') {
    return { kind: 'manual', providerId };
  }
  return null;
}

export interface ModelPickerTopOption {
  value: string;
  label: string;
  kind: 'mock' | 'invalid';
}

export interface ModelPickerOption {
  value: string;
  label: string;
  kind: 'model' | 'custom' | 'manual';
  providerId: string;
  modelId?: string;
}

export interface ModelPickerGroup {
  providerId: string;
  /** `${name}（${id}）` */
  label: string;
  options: ModelPickerOption[];
}

export interface ModelPicker {
  topOptions: ModelPickerTopOption[];
  groups: ModelPickerGroup[];
  /** 必须总是命中 topOptions 或某个 group 的 option */
  currentValue: string;
  /** selection 指向且存在的提供商；否则 null（此时不显示手动输入框） */
  manualProvider: ProviderConfig | null;
}

export function buildModelPicker(providers: ProviderConfig[], selection: ModelSelection): ModelPicker {
  const topOptions: ModelPickerTopOption[] = [
    { value: MOCK_OPTION_VALUE, label: '离线模板（无需 Key）', kind: 'mock' },
  ];

  const selProvider = selection.kind === 'provider'
    ? providers.find((p) => p.id === selection.providerId)
    : undefined;
  const selModelId = selection.kind === 'provider' ? selection.modelId.trim() : '';

  if (selection.kind === 'provider' && !selProvider) {
    topOptions.push({
      value: INVALID_OPTION_VALUE,
      label: `所选提供商已不存在（${selection.providerId}）`,
      kind: 'invalid',
    });
  }

  const groups: ModelPickerGroup[] = providers.map((p) => {
    const options: ModelPickerOption[] = p.models.map((m) => ({
      value: encodeModelValue({ kind: 'provider', providerId: p.id, modelId: m.id }),
      label: m.label ? `${m.label}（${m.id}）` : m.id,
      kind: 'model',
      providerId: p.id,
      modelId: m.id,
    }));

    // 当前选中的目录外 modelId → 在所属提供商组里补一个 custom 项，保证 currentValue 有处可落
    if (selProvider && selProvider.id === p.id && selModelId && !p.models.some((m) => m.id === selModelId)) {
      options.push({
        value: encodeModelValue({ kind: 'provider', providerId: p.id, modelId: selModelId }),
        label: `自定义 · ${selModelId}`,
        kind: 'custom',
        providerId: p.id,
        modelId: selModelId,
      });
    }

    // 即使 models 为空也有 manual 兜底，提供商不会在聚合下拉里「消失」
    options.push({
      value: encodeModelValue({ kind: 'manual', providerId: p.id }),
      label: '✎ 手动输入模型 ID…',
      kind: 'manual',
      providerId: p.id,
    });

    return { providerId: p.id, label: `${p.name}（${p.id}）`, options };
  });

  let currentValue: string;
  if (selection.kind === 'mock') {
    currentValue = MOCK_OPTION_VALUE;
  } else if (!selProvider) {
    currentValue = INVALID_OPTION_VALUE;
  } else if (!selModelId) {
    currentValue = encodeModelValue({ kind: 'manual', providerId: selProvider.id });
  } else {
    // 目录内命中 → 对应 model option；目录外 → 该组 custom option（value 编码一致）
    currentValue = encodeModelValue({ kind: 'provider', providerId: selProvider.id, modelId: selModelId });
  }

  return { topOptions, groups, currentValue, manualProvider: selProvider ?? null };
}
