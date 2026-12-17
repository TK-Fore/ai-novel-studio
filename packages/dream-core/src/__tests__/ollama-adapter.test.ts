import { describe, it, expect, vi } from 'vitest';
import { createOllamaAdapter, fetchOllamaModels } from '../ollama-adapter.js';
import { createOllamaDeltaParser } from '../sse.js';
import { isLoopbackUrl, validateProvider } from '../providers.js';

const encoder = new TextEncoder();

function ndjsonResponse(lines: string[], status = 200): unknown {
  const body = lines.map((l) => l + '\n').join('');
  return {
    ok: status >= 200 && status < 300,
    status,
    body: {
      getReader: () => {
        let sent = false;
        return {
          read: async () =>
            sent
              ? { done: true, value: undefined }
              : ((sent = true), { done: false, value: encoder.encode(body) }),
          releaseLock: () => {},
        };
      },
    },
    json: async () => ({ error: 'model not found' }),
  };
}

function jsonResponse(json: unknown, status = 200): unknown {
  return { ok: status >= 200 && status < 300, status, json: async () => json };
}

function asFetch(spy: ReturnType<typeof vi.fn>): typeof fetch {
  return spy as unknown as typeof fetch;
}

function callOf(spy: ReturnType<typeof vi.fn>, index = 0): [string, RequestInit] {
  return (spy.mock.calls[index] ?? []) as unknown as [string, RequestInit];
}

async function caught(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected rejection but promise resolved');
}

const target = () => ({
  providerName: '本机 Ollama',
  baseUrl: 'http://127.0.0.1:11434',
  modelId: 'llama3.2',
});

const messages = [
  { role: 'system' as const, content: '你是 DM' },
  { role: 'user' as const, content: '开始' },
];

describe('createOllamaDeltaParser · NDJSON', () => {
  it('只取 message.content，忽略 thinking，跨 chunk 半行安全', () => {
    const p = createOllamaDeltaParser();
    const l1 = '{"message":{"role":"assistant","content":"你"}}\n';
    expect(p.feed(l1.slice(0, 20))).toEqual([]);
    expect(
      p.feed(
        l1.slice(20) +
          '{"message":{"role":"assistant","content":"","thinking":"思考中"}}\n' +
          '{"message":{"role":"assistant","content":"好"},"done":false}\n',
      ),
    ).toEqual(['你', '好']);
  });

  it('尾部无换行的最后一行经 flush 吐出', () => {
    const p = createOllamaDeltaParser();
    expect(p.feed('{"message":{"content":"甲"}}\n{"message":{"content":"乙"}}')).toEqual(['甲']);
    expect(p.flush()).toEqual(['乙']);
  });

  it('单行 {"error":...} 抛错；坏 JSON 安全跳过', () => {
    const p = createOllamaDeltaParser();
    expect(() => p.feed('{bad json}\n{"error":"boom"}\n')).toThrow('boom');
  });
});

describe('createOllamaAdapter', () => {
  it('kind=byok；URL/headers/body 正确，content 聚合，thinking 不喂 onToken', async () => {
    const lines = [
      '{"model":"llama3.2","message":{"role":"assistant","content":"第一"},"done":false}',
      '{"model":"llama3.2","message":{"role":"assistant","content":"","thinking":"思考"},"done":false}',
      '{"model":"llama3.2","message":{"role":"assistant","content":"第二"},"done":false}',
      '{"model":"llama3.2","message":{"role":"assistant","content":""},"done":true}',
    ];
    const spy = vi.fn(async () => ndjsonResponse(lines));
    const a = createOllamaAdapter(target(), { fetchImpl: asFetch(spy) });
    expect(a.kind).toBe('byok');
    expect(a.name).toBe('本机 Ollama · llama3.2');

    const deltas: string[] = [];
    const raw = await a.generate(
      { messages, temperature: 0.5, maxTokens: 321 },
      { onToken: (d) => deltas.push(d) },
    );
    expect(raw).toBe('第一第二');
    expect(deltas).toEqual(['第一', '第二']);

    const [url, init] = callOf(spy);
    expect(url).toBe('http://127.0.0.1:11434/api/chat');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization|x-api-key/i);
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'llama3.2', stream: true, think: false });
    expect(body.messages).toEqual(messages);
    expect(body.options).toEqual({ temperature: 0.5, num_predict: 321 });
    expect(body).not.toHaveProperty('format');
    expect(JSON.stringify(body)).not.toMatch(/api[_-]?key|secret/i);
  });

  it('思考模型预算耗尽、正文全空 → 抛明确错误，不静默返回空串', async () => {
    // 只有 thinking、content 全空（deepseek-r1:1.5b 在 maxTokens 较小时的真实表现）
    const lines = [
      '{"message":{"role":"assistant","content":"","thinking":"嗯"},"done":false}',
      '{"message":{"role":"assistant","content":"","thinking":"让我算一下"},"done":false}',
      '{"message":{"role":"assistant","content":""},"done":true}',
    ];
    const spy = vi.fn(async () => ndjsonResponse(lines));
    const a = createOllamaAdapter(target(), { fetchImpl: asFetch(spy) });
    const deltas: string[] = [];
    const err = await caught(a.generate({ messages }, { onToken: (d) => deltas.push(d) }));
    expect(deltas).toEqual([]); // thinking 没有被当正文吐出
    expect(err.message).toContain('只输出了思考过程');
    expect(err.message).toContain('没有生成正文');
    expect(err.message).toContain('llama3.2');
    expect(err.message).toContain('最大输出调高');
    // 文案不含密钥/地址原文，也不被误包装成「生成流中断」
    expect(err.message).not.toContain('生成流中断');
    expect(err.message).not.toContain(target().baseUrl);
  });

  it('jsonMode 时请求体带 format:"json"；默认不带', async () => {
    const spy = vi.fn(async () => ndjsonResponse(['{"message":{"content":"{}"},"done":true}']));
    const a = createOllamaAdapter(target(), { fetchImpl: asFetch(spy) });
    await a.generate({ messages, jsonMode: true });
    const body = JSON.parse(callOf(spy)[1].body as string) as Record<string, unknown>;
    expect(body.format).toBe('json');

    await a.generate({ messages });
    const body2 = JSON.parse(callOf(spy, 1)[1].body as string) as Record<string, unknown>;
    expect(body2).not.toHaveProperty('format');
  });

  it('流中 error 行 → 抛错；HTTP 404 读 {"error"} 文案', async () => {
    const spy = vi.fn(async () => ndjsonResponse(['{"error":"context overflow"}']));
    const a = createOllamaAdapter(target(), { fetchImpl: asFetch(spy) });
    const err = await caught(a.generate({ messages }));
    expect(err.message).toContain('生成流中断');
    expect(err.message).toContain('context overflow');

    const spy404 = vi.fn(async () => jsonResponse({ error: "model 'x' not found" }, 404));
    const a404 = createOllamaAdapter(target(), { fetchImpl: asFetch(spy404) });
    const err404 = await caught(a404.generate({ messages }));
    expect(err404.message).toContain('HTTP 404');
    expect(err404.message).toContain('模型不存在或未安装');
    expect(err404.message).toContain('not found');
  });

  it('cancel() 中止当前请求，抛 name=AbortError', async () => {
    const spy = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          });
        }),
    );
    const a = createOllamaAdapter(target(), { fetchImpl: asFetch(spy) });
    const pending = a.generate({ messages });
    a.cancel();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', message: '生成已取消' });
  });

  it('构造时拒绝非 loopback 地址与空 modelId', () => {
    expect(() => createOllamaAdapter({ ...target(), baseUrl: 'https://cloud.example' })).toThrow(/loopback/);
    expect(() => createOllamaAdapter({ ...target(), baseUrl: 'http://192.168.1.5:11434' })).toThrow(/loopback/);
    expect(() => createOllamaAdapter({ ...target(), modelId: '  ' })).toThrow(/模型 ID/);
  });
});

describe('fetchOllamaModels', () => {
  it('GET /api/tags，过滤 embedding-only，去重，不带鉴权头', async () => {
    const spy = vi.fn(async () =>
      jsonResponse({
        models: [
          { name: 'llama3.2:latest', capabilities: ['completion', 'tools'] },
          { name: 'deepseek-r1:1.5b', capabilities: ['tools', 'thinking', 'completion'] },
          { name: 'nomic-embed-text:latest', capabilities: ['embedding'] },
          { name: 'llama3.2:latest', capabilities: ['completion'] },
          { name: 'legacy-model' }, // 无 capabilities 字段：旧版本保守保留
        ],
      }),
    );
    const got = await fetchOllamaModels({ baseUrl: 'http://127.0.0.1:11434' }, { fetchImpl: asFetch(spy) });
    expect(got).toEqual([
      { id: 'llama3.2:latest' },
      { id: 'deepseek-r1:1.5b' },
      { id: 'legacy-model' },
    ]);
    const [url, init] = callOf(spy);
    expect(url).toBe('http://127.0.0.1:11434/api/tags');
    expect(init.method).toBe('GET');
    expect(init.headers).toBeUndefined();
  });

  it('非 loopback 拒绝；HTTP 错误与格式错误文案', async () => {
    await expect(
      fetchOllamaModels({ baseUrl: 'http://example.com' }, { fetchImpl: asFetch(vi.fn()) }),
    ).rejects.toThrow(/loopback/);

    const spy = vi.fn(async () => jsonResponse({}, 500));
    await expect(
      fetchOllamaModels({ baseUrl: 'http://127.0.0.1:11434' }, { fetchImpl: asFetch(spy) }),
    ).rejects.toThrow(/HTTP 500/);

    const spy2 = vi.fn(async () => jsonResponse({ nope: true }));
    await expect(
      fetchOllamaModels({ baseUrl: 'http://127.0.0.1:11434' }, { fetchImpl: asFetch(spy2) }),
    ).rejects.toThrow(/接口返回格式无法识别/);
  });
});

describe('ollama-native 协议门槛', () => {
  it('isLoopbackUrl 覆盖常见本机地址，拒绝远程与相似域名', () => {
    for (const ok of [
      'http://127.0.0.1:11434',
      'http://localhost:11434',
      'http://[::1]:11434',
      'https://127.0.0.2:9999',
    ]) {
      expect(isLoopbackUrl(ok)).toBe(true);
    }
    for (const no of [
      'http://0.0.0.0:11434',
      'http://192.168.1.5:11434',
      'http://example.com',
      'http://localhost.evil.com',
      'ftp://127.0.0.1',
      '',
    ]) {
      expect(isLoopbackUrl(no)).toBe(false);
    }
  });

  it('validateProvider 对 ollama-native 强制 loopback，其他协议不受影响', () => {
    const base = { id: 'local', name: '本机', models: [] };
    const ok = validateProvider({ ...base, baseUrl: 'http://127.0.0.1:11434', protocol: 'ollama-native' });
    expect(ok.ok).toBe(true);
    const bad = validateProvider({ ...base, baseUrl: 'https://cloud.example', protocol: 'ollama-native' });
    expect(bad.ok).toBe(false);
    const other = validateProvider({ ...base, baseUrl: 'https://cloud.example', protocol: 'openai-chat' });
    expect(other.ok).toBe(true);
  });
});
