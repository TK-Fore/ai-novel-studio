import { describe, it, expect } from 'vitest';
import {
  API_PROTOCOLS,
  DEEPSEEK_PROVIDER,
  ERRORS,
  cloneDeepseekProvider,
  isApiProtocol,
  normalizeProviderBaseUrl,
  parseProviderList,
  protocolLabel,
  removeProvider,
  serializeProviderList,
  upsertProvider,
  validateProvider,
  type ProviderConfig,
  type ProviderDraft,
} from '../providers.js';

const draft = (over: Partial<ProviderDraft> = {}): ProviderDraft => ({
  id: 'acme-gateway',
  name: 'Acme 网关',
  baseUrl: 'https://gateway.example/v1/',
  protocol: 'openai-chat',
  models: ['m-1', { id: 'm-2', label: ' 大模型 ' }],
  ...over,
});

describe('providers · 常量与工具', () => {
  it('API_PROTOCOLS 四个枚举与标签齐备；DEEPSEEK_PROVIDER 自身合法', () => {
    expect(API_PROTOCOLS.map((p) => [p.value, p.label])).toEqual([
      ['openai-chat', 'OpenAI Chat Completions'],
      ['anthropic-messages', 'Anthropic Messages'],
      ['gemini', 'Google Gemini'],
      ['ollama-native', '本机 Ollama（无需密钥）'],
    ]);
    expect(isApiProtocol('gemini')).toBe(true);
    expect(isApiProtocol('ollama-native')).toBe(true);
    expect(isApiProtocol('nope')).toBe(false);
    expect(protocolLabel('anthropic-messages')).toBe('Anthropic Messages');
    expect(validateProvider(DEEPSEEK_PROVIDER).ok).toBe(true);
    expect(DEEPSEEK_PROVIDER).not.toHaveProperty('apiKey');
  });

  it('normalizeProviderBaseUrl 去尾斜杠、只接受 http(s)', () => {
    expect(normalizeProviderBaseUrl(' https://a.example/v1/// ')).toBe('https://a.example/v1');
    expect(normalizeProviderBaseUrl('ftp://a.example')).toBeNull();
    expect(normalizeProviderBaseUrl('not a url')).toBeNull();
    expect(normalizeProviderBaseUrl('')).toBeNull();
  });
});

describe('providers · validateProvider', () => {
  it('合法草稿归一化为 ProviderConfig', () => {
    const r = validateProvider(draft());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual({
      id: 'acme-gateway',
      name: 'Acme 网关',
      baseUrl: 'https://gateway.example/v1',
      protocol: 'openai-chat',
      models: [{ id: 'm-1' }, { id: 'm-2', label: '大模型' }],
    });
  });

  it('id：合法 / 缺失 / 格式错 / 与 existing 重复 / 编辑自身不冲突', () => {
    expect(validateProvider(draft({ id: 'a_b-9' })).ok).toBe(true);
    expect(validateProvider(draft({ id: '' }))).toMatchObject({ ok: false, errors: { id: ERRORS.idRequired } });
    expect(validateProvider(draft({ id: '9abc' }))).toMatchObject({ ok: false, errors: { id: ERRORS.idFormat } });
    expect(validateProvider(draft({ id: 'UPPER' }))).toMatchObject({ ok: false, errors: { id: ERRORS.idFormat } });
    expect(validateProvider(draft({ id: 'a'.repeat(33) }))).toMatchObject({ ok: false, errors: { id: ERRORS.idFormat } });
    const existing = [cloneDeepseekProvider()];
    expect(validateProvider(draft({ id: 'deepseek' }), { existing }))
      .toMatchObject({ ok: false, errors: { id: ERRORS.idDuplicate } });
    // 编辑时 id 只读，草稿里的 id 被忽略，且不与自身冲突
    const r = validateProvider(draft({ id: 'ignored' }), { existing, editingId: 'deepseek' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.id).toBe('deepseek');
  });

  it('name / baseUrl / protocol / models 逐字段错误文案', () => {
    expect(validateProvider(draft({ name: '  ' }))).toMatchObject({ ok: false, errors: { name: ERRORS.nameRequired } });
    expect(validateProvider(draft({ name: 'x'.repeat(41) }))).toMatchObject({ ok: false, errors: { name: ERRORS.nameTooLong } });
    expect(validateProvider(draft({ baseUrl: '' }))).toMatchObject({ ok: false, errors: { baseUrl: ERRORS.baseUrlRequired } });
    expect(validateProvider(draft({ baseUrl: 'ftp://x' }))).toMatchObject({ ok: false, errors: { baseUrl: ERRORS.baseUrlFormat } });
    expect(validateProvider(draft({ protocol: 'unknown' }))).toMatchObject({ ok: false, errors: { protocol: ERRORS.protocol } });
    expect(validateProvider(draft({ models: 'm-1' }))).toMatchObject({ ok: false, errors: { models: ERRORS.models } });
    expect(validateProvider(draft({ models: 42 }))).toMatchObject({ ok: false, errors: { models: ERRORS.models } });
  });

  it('models：trim / 去空 / 去重保留首个 / label 可选；undefined 与 null 按空目录容错', () => {
    const r = validateProvider(draft({ models: [' a ', '', 'a', { id: ' b ', label: '  ' }, null, 7] }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.models).toEqual([{ id: 'a' }, { id: 'b' }]);
    for (const value of [undefined, null]) {
      const q = validateProvider(draft({ models: value }));
      expect(q.ok).toBe(true);
      if (q.ok) expect(q.value.models).toEqual([]);
    }
  });
});

describe('providers · 列表纯函数', () => {
  const base = (): ProviderConfig[] => [cloneDeepseekProvider()];

  it('upsert 新增 / 编辑（id 不变）/ 失败不改原数组', () => {
    const list = base();
    const added = upsertProvider(list, draft());
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.providers).toHaveLength(2);
    expect(list).toHaveLength(1); // 纯函数：不改入参

    const edited = upsertProvider(added.providers, draft({ name: '改名', id: 'hack' }), 'acme-gateway');
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.provider.id).toBe('acme-gateway');
    expect(edited.provider.name).toBe('改名');
    expect(edited.providers).toHaveLength(2);

    const failed = upsertProvider(added.providers, draft({ baseUrl: 'bad' }));
    expect(failed.ok).toBe(false);
    expect(added.providers).toHaveLength(2);
  });

  it('裁决：editingId 找不到时返回错误，编辑不悄悄变成新增', () => {
    const list = base();
    expect(upsertProvider(list, draft(), 'ghost')).toEqual({ ok: false, errors: { id: ERRORS.idMissing } });
    expect(list).toHaveLength(1);
  });

  it('removeProvider 只删目标且返回新数组', () => {
    const list = [cloneDeepseekProvider(), { ...cloneDeepseekProvider(), id: 'other' }];
    const next = removeProvider(list, 'other');
    expect(next.map((p) => p.id)).toEqual(['deepseek']);
    expect(list).toHaveLength(2);
  });

  it('serialize / parse 往返稳定', () => {
    const list = [cloneDeepseekProvider()];
    expect(parseProviderList(serializeProviderList(list))).toEqual(list);
  });

  it('parseProviderList 对 null / 空串 / 坏 JSON / 非数组回退 DeepSeek 预设', () => {
    for (const raw of [null, '', '   ', '{bad', '{"data":[]}', '42', 'null']) {
      expect(parseProviderList(raw)).toEqual([DEEPSEEK_PROVIDER]);
    }
  });

  it('裁决：合法空数组返回 []，不让已删光的预设复活', () => {
    expect(parseProviderList('[]')).toEqual([]);
    expect(parseProviderList(serializeProviderList([]))).toEqual([]);
    // 全为非法项的合法数组同样返回 []，而不是复活预设
    expect(parseProviderList('[{"id":"BAD"},null,3]')).toEqual([]);
  });

  it('parseProviderList 丢弃非法项、按 id 去重、容忍旧配置缺 models', () => {
    const raw = JSON.stringify([
      { id: 'one', name: 'One', baseUrl: 'https://a.example/v1', protocol: 'gemini' },
      { id: 'one', name: '重复', baseUrl: 'https://a.example/v1', protocol: 'gemini' },
      { id: 'BAD', name: '坏', baseUrl: 'https://a.example', protocol: 'gemini' },
      null,
      42,
      { ...DEEPSEEK_PROVIDER, models: ['deepseek-chat'] },
    ]);
    const parsed = parseProviderList(raw);
    expect(parsed.map((p) => p.id)).toEqual(['one', 'deepseek']);
    expect(parsed[0]!.models).toEqual([]);
    expect(parsed[1]!.models).toEqual([{ id: 'deepseek-chat' }]);
  });
});
