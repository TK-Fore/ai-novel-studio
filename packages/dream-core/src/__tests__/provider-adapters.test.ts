import { describe, it, expect, vi } from 'vitest';
import { createModelAdapter, fetchProviderModels, type ModelTarget } from '../provider-adapters.js';
import { createAnthropicDeltaParser, createGeminiDeltaParser } from '../sse.js';
import type { ApiProtocol } from '../providers.js';

const KEY = 'sk-SUPER-SECRET-9527';
const encoder = new TextEncoder();

function sseResponse(sse: string, status = 200): unknown {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: {
      getReader: () => {
        let sent = false;
        return {
          read: async () => (sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: encoder.encode(sse) })),
          releaseLock: () => {},
        };
      },
    },
  };
}

function jsonResponse(json: unknown, status = 200): unknown {
  return { ok: status >= 200 && status < 300, status, json: async () => json };
}

function asFetch(spy: ReturnType<typeof vi.fn>): typeof fetch {
  return spy as unknown as typeof fetch;
}

/** vi.fn 的零参数推断会让 mock.calls 变成 []；统一按 [url, init] 读取。 */
function callOf(spy: ReturnType<typeof vi.fn>, index = 0): [string, RequestInit] {
  return (spy.mock.calls[index] ?? []) as unknown as [string, RequestInit];
}

/** 显式收窄拒绝值；未拒绝时让断言失败而不是静默通过。 */
async function caught(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected rejection but promise resolved');
}

const target = (over: Partial<ModelTarget> = {}): ModelTarget => ({
  providerName: 'Acme 网关',
  baseUrl: 'https://gateway.example/v1',
  protocol: 'openai-chat',
  modelId: 'acme-chat',
  apiKey: KEY,
  ...over,
});

const messages = [
  { role: 'system' as const, content: '你是 DM' },
  { role: 'user' as const, content: '开始' },
];

describe('新增 SSE 解析器', () => {
  it('Anthropic 只取 content_block_delta / text_delta，跨 chunk 半行安全', () => {
    const p = createAnthropicDeltaParser();
    const c1 = 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"你"}}\n\n';
    expect(p.feed(c1.slice(0, 42))).toEqual([]);
    expect(p.feed(c1.slice(42) + 'event: message_stop\ndata: {bad json}\n\n' +
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"好"}}\n\ndata: [DONE]\n\n'))
      .toEqual(['你', '好']);
  });

  it('Anthropic 忽略非 text_delta 事件（message_delta / content_block_start）', () => {
    const p = createAnthropicDeltaParser();
    expect(p.feed('data: {"type":"message_start"}\n\ndata: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"x"}}\n\n')).toEqual([]);
  });

  it('Gemini 按序吐出多 part，跨 chunk 半行安全，忽略非 data 行', () => {
    const p = createGeminiDeltaParser();
    const c1 = 'data: {"candidates":[{"content":{"parts":[{"text":"甲"},{"text":"乙"}]}}]}\n\n';
    expect(p.feed(c1.slice(0, 30))).toEqual([]);
    expect(p.feed(c1.slice(30) + ': ping\nevent: msg\ndata: {bad\n\n' +
      'data: {"candidates":[]}\n\ndata: {"candidates":[{"content":{"parts":[{"text":"丙"}]}}]}\n\n'))
      .toEqual(['甲', '乙', '丙']);
  });
});

describe('createModelAdapter · 构造与门面', () => {
  it('kind/name 正确；空 key、空 modelId、非法 baseUrl 直接 throw 且不泄密钥', () => {
    const a = createModelAdapter(target(), { fetchImpl: asFetch(vi.fn()) });
    expect(a.kind).toBe('byok');
    expect(a.name).toBe('Acme 网关 · acme-chat');
    for (const bad of [{ apiKey: '' }, { modelId: '  ' }, { baseUrl: 'ftp://x' }]) {
      expect(() => createModelAdapter(target(bad))).toThrow();
      try { createModelAdapter(target(bad)); } catch (e) {
        expect((e as Error).message).not.toContain(KEY);
      }
    }
  });
});

describe('createModelAdapter · openai-chat', () => {
  it('URL / 头 / body 结构正确，密钥只在 Authorization，SSE 增量聚合', async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"第一"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"第二"}}]}\n\ndata: [DONE]\n\n';
    const spy = vi.fn(async () => sseResponse(sse));
    const a = createModelAdapter(target(), { fetchImpl: asFetch(spy) });
    const deltas: string[] = [];
    const raw = await a.generate({ messages, temperature: 0.5, maxTokens: 800 }, { onToken: (d) => deltas.push(d) });
    expect(raw).toBe('第一第二');
    expect(deltas).toEqual(['第一', '第二']);
    const [url, init] = callOf(spy);
    expect(url).toBe('https://gateway.example/v1/chat/completions');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(headers['Content-Type']).toBe('application/json');
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'acme-chat', stream: true, temperature: 0.5, max_tokens: 800 });
    expect(body.messages).toEqual(messages);
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(url).not.toContain(KEY);
  });

  it('base 已含 /chat/completions 时不重复拼接', async () => {
    const spy = vi.fn(async () => sseResponse('data: [DONE]\n\n'));
    const a = createModelAdapter(target({ baseUrl: 'https://g.example/chat/completions' }), { fetchImpl: asFetch(spy) });
    await a.generate({ messages });
    expect(callOf(spy)[0]).toBe('https://g.example/chat/completions');
  });
});

describe('createModelAdapter · anthropic-messages', () => {
  it('system 合并顶层、首条补 user、默认 max_tokens=1200、密钥只在 x-api-key', async () => {
    const sse = 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"安"}}\n\n' +
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"好"}}\n\n';
    const spy = vi.fn(async () => sseResponse(sse));
    const a = createModelAdapter(target({ protocol: 'anthropic-messages' }), { fetchImpl: asFetch(spy) });
    const raw = await a.generate({
      messages: [
        { role: 'system', content: '你是 DM' },
        { role: 'system', content: '说中文' },
        { role: 'assistant', content: '上一轮' },
        { role: 'user', content: '继续' },
      ],
    });
    expect(raw).toBe('安好');
    const [url, init] = callOf(spy);
    expect(url).toBe('https://gateway.example/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe(KEY);
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(headers['content-type']).toBe('application/json');
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.system).toBe('你是 DM\n\n说中文');
    expect(body.max_tokens).toBe(1200);
    expect(body.temperature).toBe(0.85);
    expect(body.stream).toBe(true);
    expect(body.messages).toEqual([
      { role: 'user', content: '继续' },
      { role: 'assistant', content: '上一轮' },
      { role: 'user', content: '继续' },
    ]);
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(url).not.toContain(KEY);
  });

  it('base 已含 /messages 时原样使用；无 system 时不传 system 字段', async () => {
    const spy = vi.fn(async () => sseResponse(''));
    const a = createModelAdapter(target({ protocol: 'anthropic-messages', baseUrl: 'https://g.example/v1/messages' }), { fetchImpl: asFetch(spy) });
    await a.generate({ messages: [{ role: 'user', content: 'hi' }] });
    expect(callOf(spy)[0]).toBe('https://g.example/v1/messages');
    const body = JSON.parse(callOf(spy)[1].body as string) as Record<string, unknown>;
    expect(body).not.toHaveProperty('system');
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });
});

describe('createModelAdapter · gemini', () => {
  it('URL 带 encodeURIComponent + alt=sse，密钥只在 x-goog-api-key，body 结构正确', async () => {
    const sse = 'data: {"candidates":[{"content":{"parts":[{"text":"月"},{"text":"光"}]}}]}\n\n';
    const spy = vi.fn(async () => sseResponse(sse));
    const a = createModelAdapter(target({ protocol: 'gemini', baseUrl: 'https://g.example/v1beta', modelId: 'models/gemini-2.0 flash' }), { fetchImpl: asFetch(spy) });
    const raw = await a.generate({ messages: [...messages, { role: 'assistant', content: '上一轮' }], maxTokens: 500 });
    expect(raw).toBe('月光');
    const [url, init] = callOf(spy);
    expect(url).toBe('https://g.example/v1beta/models/gemini-2.0%20flash:streamGenerateContent?alt=sse');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.systemInstruction).toEqual({ parts: [{ text: '你是 DM' }] });
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: '开始' }] },
      { role: 'model', parts: [{ text: '上一轮' }] },
    ]);
    expect(body.generationConfig).toEqual({ temperature: 0.85, maxOutputTokens: 500 });
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(url).not.toContain(KEY);
  });

  it('contents 为空时 throw；无 maxTokens 时不带 maxOutputTokens', async () => {
    const spy = vi.fn(async () => sseResponse(''));
    const a = createModelAdapter(target({ protocol: 'gemini' }), { fetchImpl: asFetch(spy) });
    await expect(a.generate({ messages: [{ role: 'system', content: '只有 system' }] })).rejects.toThrow(/没有可发送的内容/);
    await a.generate({ messages: [{ role: 'user', content: 'hi' }] });
    const body = JSON.parse(callOf(spy)[1].body as string) as Record<string, unknown>;
    expect(body.generationConfig).toEqual({ temperature: 0.85 });
  });
});

describe('createModelAdapter · 取消与错误', () => {
  it('cancel() 中止当前请求，抛 name=AbortError', async () => {
    const spy = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const e = new Error('aborted'); e.name = 'AbortError'; reject(e);
      });
    }));
    const a = createModelAdapter(target(), { fetchImpl: asFetch(spy) });
    const pending = a.generate({ messages });
    a.cancel();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', message: '生成已取消' });
  });

  it('外部 signal 取消同样收敛为 AbortError', async () => {
    const spy = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const e = new Error('aborted'); e.name = 'AbortError'; reject(e);
      });
    }));
    const a = createModelAdapter(target(), { fetchImpl: asFetch(spy) });
    const ctrl = new AbortController();
    const pending = a.generate({ messages }, { signal: ctrl.signal });
    ctrl.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('HTTP 401/404/429/500 文案映射，且 message 不含密钥', async () => {
    const cases: Array<[number, string]> = [
      [401, '鉴权失败，请检查 API 密钥'],
      [403, '鉴权失败，请检查 API 密钥'],
      [404, '接口地址或模型不存在，请检查 API 地址与模型 ID'],
      [429, '请求过于频繁或额度不足'],
      [503, '模型服务暂时不可用'],
      [400, '请求失败'],
    ];
    for (const [status, friendly] of cases) {
      const spy = vi.fn(async () => sseResponse('', status));
      const a = createModelAdapter(target(), { fetchImpl: asFetch(spy) });
      const err = await caught(a.generate({ messages }));
      expect(err.message).toBe(`Acme 网关：${friendly}（HTTP ${status}）`);
      expect(err.message).not.toContain(KEY);
    }
  });

  it('网络异常包装为「网络请求失败」且脱敏', async () => {
    const spy = vi.fn(async () => { throw new Error(`connect ${KEY} failed`); });
    const a = createModelAdapter(target(), { fetchImpl: asFetch(spy) });
    await expect(a.generate({ messages })).rejects.toThrow(/Acme 网关 网络请求失败/);
    const err = await caught(a.generate({ messages }));
    expect(err.message).not.toContain(KEY);
    expect(err.message).toContain('***');
  });

  it('生成流读取中途抛错（message 含密钥）→ 包装为「生成流中断」并脱敏，releaseLock 仍执行', async () => {
    const releaseLock = vi.fn();
    const reader = {
      read: async () => { throw new Error(`stream reset by peer, bearer ${KEY}`); },
      releaseLock,
    };
    const spy = vi.fn(async () => ({ ok: true, status: 200, body: { getReader: () => reader } }));
    const a = createModelAdapter(target(), { fetchImpl: asFetch(spy) });
    const err = await caught(a.generate({ messages }));
    expect(err.message).toContain('生成流中断');
    expect(err.message).not.toContain(KEY);
    expect(err.message).toContain('***');
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });

  it('生成流读取抛 AbortError → 收敛为「生成已取消」，不被包装成「生成流中断」', async () => {
    const releaseLock = vi.fn();
    const reader = {
      read: async () => {
        const e = new Error('aborted');
        e.name = 'AbortError';
        throw e;
      },
      releaseLock,
    };
    const spy = vi.fn(async () => ({ ok: true, status: 200, body: { getReader: () => reader } }));
    const a = createModelAdapter(target(), { fetchImpl: asFetch(spy) });
    const err = await caught(a.generate({ messages }));
    expect(err.name).toBe('AbortError');
    expect(err.message).toBe('生成已取消');
    expect(err.message).not.toContain('生成流中断');
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });
});

describe('fetchProviderModels', () => {
  const base = { baseUrl: 'https://gateway.example/v1', apiKey: KEY };

  it('空密钥直接 throw，不发请求', async () => {
    const spy = vi.fn();
    await expect(fetchProviderModels({ ...base, protocol: 'openai-chat', apiKey: '' }, { fetchImpl: asFetch(spy) }))
      .rejects.toThrow('请先填写 API 密钥');
    expect(spy).not.toHaveBeenCalled();
  });

  it('openai-chat：GET /models + Bearer，解析 data[].id 并去重', async () => {
    const spy = vi.fn(async () => jsonResponse({ data: [{ id: 'a' }, { id: 'b' }, { id: 'a' }, { id: '' }, null, 'c'] }));
    const got = await fetchProviderModels({ ...base, protocol: 'openai-chat' }, { fetchImpl: asFetch(spy) });
    expect(got).toEqual([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
    const [url, init] = callOf(spy);
    expect(url).toBe('https://gateway.example/v1/models');
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(url).not.toContain(KEY);
  });

  it('openai-chat：base 含 /chat/completions 时 root 去掉端点', async () => {
    const spy = vi.fn(async () => jsonResponse({ data: [] }));
    await fetchProviderModels({ ...base, baseUrl: 'https://g.example/v1/chat/completions', protocol: 'openai-chat' }, { fetchImpl: asFetch(spy) });
    expect(callOf(spy)[0]).toBe('https://g.example/v1/models');
  });

  it('anthropic-messages：带三个头，读 display_name 为 label，root 去 /messages', async () => {
    const spy = vi.fn(async () => jsonResponse({ data: [{ id: 'claude-x', display_name: 'Claude X' }, { id: 'claude-y' }] }));
    const got = await fetchProviderModels({ ...base, baseUrl: 'https://g.example/v1/messages', protocol: 'anthropic-messages' }, { fetchImpl: asFetch(spy) });
    expect(got).toEqual([{ id: 'claude-x', label: 'Claude X' }, { id: 'claude-y' }]);
    const [url, init] = callOf(spy);
    expect(url).toBe('https://g.example/v1/models');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe(KEY);
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(url).not.toContain(KEY);
  });

  it('gemini：pageSize=1000 + x-goog-api-key，去 models/ 前缀并过滤不支持 generateContent 的项', async () => {
    const spy = vi.fn(async () => jsonResponse({
      models: [
        { name: 'models/gemini-a', displayName: 'Gemini A', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embedding-b', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
        { name: 'gemini-c' },
      ],
    }));
    const got = await fetchProviderModels({ ...base, protocol: 'gemini' }, { fetchImpl: asFetch(spy) });
    expect(got).toEqual([{ id: 'gemini-a', label: 'Gemini A' }, { id: 'gemini-c' }]);
    const [url, init] = callOf(spy);
    expect(url).toBe('https://gateway.example/v1/models?pageSize=1000');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    expect(url).not.toContain(KEY);
  });

  it('非 2xx 与格式错误路径文案，且都不含密钥', async () => {
    const cases: Array<[unknown, number, string]> = [
      [{}, 401, '获取模型失败：鉴权失败，请检查 API 密钥（HTTP 401）'],
      [{}, 404, '获取模型失败：接口地址或模型不存在，请检查 API 地址与模型 ID（HTTP 404）'],
      [{}, 429, '获取模型失败：请求过于频繁或额度不足（HTTP 429）'],
      [{}, 500, '获取模型失败：模型服务暂时不可用（HTTP 500）'],
      [{ nope: true }, 200, '获取模型失败：接口返回格式无法识别'],
    ];
    for (const protocol of ['openai-chat', 'anthropic-messages', 'gemini'] as ApiProtocol[]) {
      for (const [json, status, message] of cases) {
        const spy = vi.fn(async () => jsonResponse(json, status));
        const err = await caught(fetchProviderModels({ ...base, protocol }, { fetchImpl: asFetch(spy) }));
        expect(err.message).toBe(message);
        expect(err.message).not.toContain(KEY);
      }
    }
  });

  it('json() 抛错时按格式无法识别处理', async () => {
    const spy = vi.fn(async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad'); } }));
    await expect(fetchProviderModels({ ...base, protocol: 'openai-chat' }, { fetchImpl: asFetch(spy) }))
      .rejects.toThrow('获取模型失败：接口返回格式无法识别');
  });
});
