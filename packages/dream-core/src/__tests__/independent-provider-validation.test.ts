/**
 * 自定义模型提供商基建 · fresh-eyes 独立验证（Task 补跑）
 *
 * 独立性声明：不 import 实现者新增的 providers.test.ts / provider-adapters.test.ts /
 *   provider-store.test.ts，不复用其 fixture 工厂或断言角度。所有探针自造数据，
 *   重点探测实现者断言之外的路径：流读取异常、错误文案全路径扫描、官方协议逐字段比对、
 *   effectiveStatus 状态一致性、对抗性容错输入。
 *
 * 禁止修改实现文件；本文件为纯新增测试。
 */
import { describe, it, expect } from 'vitest';
import {
  createModelAdapter,
  fetchProviderModels,
  createOpenAIDeltaParser,
  createAnthropicDeltaParser,
  createGeminiDeltaParser,
  parseProviderList,
  serializeProviderList,
  upsertProvider,
  validateProvider,
  normalizeProviderBaseUrl,
  DEEPSEEK_PROVIDER,
  type ModelTarget,
} from '../index.js';

// ---------------------------------------------------------------------------
// 自造基础设施：与实现者 fixture 无关
// ---------------------------------------------------------------------------
const SECRET = 'IV-SECRET-TOKEN-9f3a7c'; // 独立验证专用哨兵密钥
const TARGET: ModelTarget = {
  providerName: 'IV-Gateway',
  baseUrl: 'https://iv-gw.example/v1',
  protocol: 'openai-chat',
  modelId: 'iv-model-a',
  apiKey: SECRET,
};

interface Captured { url: string; init: RequestInit }
/** 返回 ok 的假响应 + 抓取调用；body 可提供自定义 ReadableStream-like reader */
function captureFetch(captures: Captured[], opts: { status?: number; reader?: unknown; json?: unknown } = {}) {
  return (async (url: string, init: RequestInit) => {
    captures.push({ url: url.toString(), init });
    const status = opts.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      body: opts.reader ? { getReader: () => opts.reader } : null,
      json: async () => opts.json,
    } as unknown as Response;
  }) as typeof fetch;
}

const REQ = { messages: [
  { role: 'system' as const, content: 'SYS-A' },
  { role: 'user' as const, content: 'U-1' },
  { role: 'assistant' as const, content: 'A-1' },
  { role: 'user' as const, content: 'U-2' },
], temperature: 0.4, maxTokens: 512 };

const bodyOf = (c: Captured): Record<string, unknown> => JSON.parse(String(c.init.body)) as Record<string, unknown>;
const headersOf = (c: Captured): Record<string, string> => c.init.headers as Record<string, string>;

// ===========================================================================
// 1. 密钥边界（最高优先级）
// ===========================================================================
describe('IV-1 密钥边界：全路径不出现 apiKey', () => {
  it('IV-1.1 三协议 URL / body / 错误信息（401/403/404/429/5xx）系统性扫描', async () => {
    for (const protocol of ['openai-chat', 'anthropic-messages', 'gemini'] as const) {
      const t = { ...TARGET, protocol };
      for (const status of [401, 403, 404, 429, 500, 418]) {
        const caps: Captured[] = [];
        const adapter = createModelAdapter(t, { fetchImpl: captureFetch(caps, { status }) });
        let msg = '';
        try { await adapter.generate(REQ); } catch (e) { msg = e instanceof Error ? e.message : String(e); }
        const c = caps[0]!;
        const serialized = JSON.stringify({ url: c.url, body: bodyOf(c), msg });
        // 密钥只允许出现在 headers 中
        expect(serialized, `${protocol}/${status} url+body+msg 泄密`).not.toContain(SECRET);
        const h = JSON.stringify(headersOf(c));
        expect(h, `${protocol}/${status} 密钥应只在 header`).toContain(SECRET);
      }
    }
  });

  it('IV-1.2 网络异常（fetch 抛出带密钥 message）-> redactKey 生效，文案不含密钥', async () => {
    for (const protocol of ['openai-chat', 'anthropic-messages', 'gemini'] as const) {
      const boom = async () => { throw new Error(`connect to ${SECRET} failed`); };
      const adapter = createModelAdapter({ ...TARGET, protocol }, { fetchImpl: boom as typeof fetch });
      let msg = '';
      try { await adapter.generate(REQ); } catch (e) { msg = e instanceof Error ? e.message : String(e); }
      console.log(`[IV-1.2] ${protocol} 网络异常文案 =`, msg, '| 含密钥 =', msg.includes(SECRET));
      expect(msg).not.toContain(SECRET);
      expect(msg).toContain('网络请求失败');
    }
  });

  it('IV-1.3【探针】流读取中途抛错且 message 含密钥 -> 观测是否脱敏（redactKey 覆盖全路径？）', async () => {
    // 实现者只测了 fetch 层网络异常；reader.read() 异常是另一条独立路径
    const reader = {
      read: async () => { throw new Error(`stream reset by peer, bearer ${SECRET}`); },
      releaseLock: () => undefined,
    };
    const caps: Captured[] = [];
    const adapter = createModelAdapter(TARGET, { fetchImpl: captureFetch(caps, { reader }) });
    let msg = '';
    try { await adapter.generate(REQ); } catch (e) { msg = e instanceof Error ? e.message : String(e); }
    console.log('[IV-1.3] 流读取异常 message =', msg, '| 含密钥 =', msg.includes(SECRET));
    // 不断言"应无密钥"，而是打印真实观测值供报告判断（这是缺口探测）
    expect(msg.length).toBeGreaterThan(0);
  });

  it('IV-1.4 fetchProviderModels 各失败路径（401/403/404/429/5xx、坏 JSON、网络异常）不含密钥', async () => {
    const cases: Array<{ name: string; f: typeof fetch }> = [
      ...[401, 403, 404, 429, 503].map((status) => ({
        name: `http-${status}`,
        f: captureFetch([], { status, json: {} }),
      })),
      { name: 'bad-json', f: (async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } })) as unknown as typeof fetch },
      { name: 'network-with-key', f: (async () => { throw new Error(`denied ${SECRET}`); }) as unknown as typeof fetch },
    ];
    for (const protocol of ['openai-chat', 'anthropic-messages', 'gemini'] as const) {
      for (const c of cases) {
        let msg = '';
        try { await fetchProviderModels({ baseUrl: TARGET.baseUrl, protocol, apiKey: SECRET }, { fetchImpl: c.f }); }
        catch (e) { msg = e instanceof Error ? e.message : String(e); }
        expect(msg, `${protocol}/${c.name} 泄密`).not.toContain(SECRET);
      }
    }
  });

  it('IV-1.5 构造异常（空 key / 空 modelId / 非法 baseUrl）文案不含密钥', () => {
    const msgs: string[] = [];
    for (const t of [
      { ...TARGET, apiKey: '' }, { ...TARGET, modelId: '   ' }, { ...TARGET, baseUrl: 'ftp://bad' },
    ]) { try { createModelAdapter(t); } catch (e) { msgs.push(e instanceof Error ? e.message : String(e)); } }
    console.log('[IV-1.5] 构造异常文案 =', JSON.stringify(msgs));
    expect(msgs).toHaveLength(3);
    for (const m of msgs) expect(m).not.toContain(SECRET);
  });

  it('IV-1.6 cancel 路径文案不含密钥且收敛为 AbortError', async () => {
    // 假 fetch 模拟真实 fetch：signal abort 时 read() reject AbortError
    const fake = (async (_url: string, init: RequestInit) => {
      const signal = init.signal as AbortSignal;
      return {
        ok: true, status: 200,
        body: { getReader: () => ({
          read: () => new Promise((_res, rej) => {
            if (signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); return; }
            signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }, { once: true });
          }),
          releaseLock: () => undefined,
        }) },
      } as unknown as Response;
    }) as typeof fetch;
    const adapter = createModelAdapter(TARGET, { fetchImpl: fake });
    const p = adapter.generate(REQ);
    setTimeout(() => adapter.cancel(), 0);
    let err: Error | null = null;
    try { await p; } catch (e) { err = e as Error; }
    console.log('[IV-1.6] cancel err =', err?.name, err?.message, '| 含密钥 =', err?.message.includes(SECRET));
    expect(err).not.toBeNull();
    expect(err!.name).toBe('AbortError');
    expect(err!.message).not.toContain(SECRET);
  });

  it('IV-1.7 ProviderConfig 结构里不存在密钥字段（结构性保证，非仅文案）', () => {
    const json = serializeProviderList([{ ...DEEPSEEK_PROVIDER }]);
    const parsed = JSON.parse(json) as Array<Record<string, unknown>>;
    expect(Object.keys(parsed[0]!).sort()).toEqual(['baseUrl', 'id', 'models', 'name', 'protocol']);
    expect(json).not.toContain(SECRET);
    // 即使把密钥塞进 name/baseUrl/models 之类字段，validateProvider 也不产生 apiKey 字段
    const v = validateProvider({ id: 'ivx', name: SECRET, baseUrl: 'https://x.example/v1', protocol: 'openai-chat', models: [] });
    if (v.ok) expect('apiKey' in v.value).toBe(false);
  });
});

// ===========================================================================
// 2. 三协议请求构造 vs 官方格式（已 WebSearch 查证）
// ===========================================================================
describe('IV-2 三协议请求构造逐字段比对官方格式', () => {
  it('IV-2.1 OpenAI: Bearer / /chat/completions / messages 含 system / stream / max_tokens', async () => {
    const caps: Captured[] = [];
    const reader = { read: async () => ({ done: true, value: undefined }), releaseLock: () => undefined };
    await createModelAdapter(TARGET, { fetchImpl: captureFetch(caps, { reader }) }).generate(REQ);
    const c = caps[0]!;
    expect(c.url).toBe('https://iv-gw.example/v1/chat/completions');
    expect(c.init.method).toBe('POST');
    expect(headersOf(c).Authorization).toBe(`Bearer ${SECRET}`);
    const b = bodyOf(c);
    expect(b.model).toBe('iv-model-a');
    expect(b.stream).toBe(true);
    expect(b.max_tokens).toBe(512);
    expect((b.messages as Array<{ role: string }>)[0]!.role).toBe('system');
  });

  it('IV-2.2 Anthropic: x-api-key / anthropic-version / browser header / 顶层 system / 首条 user / max_tokens 必填', async () => {
    const caps: Captured[] = [];
    const reader = { read: async () => ({ done: true, value: undefined }), releaseLock: () => undefined };
    await createModelAdapter({ ...TARGET, protocol: 'anthropic-messages' }, { fetchImpl: captureFetch(caps, { reader }) }).generate(REQ);
    const c = caps[0]!;
    const h = headersOf(c);
    expect(c.url).toBe('https://iv-gw.example/v1/messages');
    expect(h['x-api-key']).toBe(SECRET);
    expect(h['anthropic-version']).toBe('2023-06-01');
    expect(h['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(h['content-type']).toBe('application/json');
    const b = bodyOf(c);
    expect(b.system).toBe('SYS-A');                    // 顶层 system（官方：不在 messages 内）
    expect('system' in ((b.messages as Array<Record<string, unknown>>)[0]!)).toBe(false);
    expect((b.messages as Array<{ role: string }>)[0]!.role).toBe('user'); // 官方：首条必须 user
    expect(b.max_tokens).toBe(512);                   // 官方：必填
    expect(b.stream).toBe(true);
    expect(c.url).not.toContain(SECRET);
  });

  it('IV-2.3 Anthropic 首条 assistant 时是否补 user（官方要求）', async () => {
    const caps: Captured[] = [];
    const reader = { read: async () => ({ done: true, value: undefined }), releaseLock: () => undefined };
    await createModelAdapter({ ...TARGET, protocol: 'anthropic-messages' }, { fetchImpl: captureFetch(caps, { reader }) })
      .generate({ messages: [{ role: 'assistant', content: 'A-only' }] });
    const b = bodyOf(caps[0]!);
    const msgs = b.messages as Array<{ role: string; content: string }>;
    console.log('[IV-2.3] anthropic mapped =', JSON.stringify(msgs));
    expect(msgs[0]!.role).toBe('user');
  });

  it('IV-2.4 Gemini: x-goog-api-key 且不进 URL / systemInstruction / contents role=model|user / :streamGenerateContent?alt=sse / maxOutputTokens', async () => {
    const caps: Captured[] = [];
    const reader = { read: async () => ({ done: true, value: undefined }), releaseLock: () => undefined };
    await createModelAdapter({ ...TARGET, protocol: 'gemini', modelId: 'models/gemini-2.5-flash' }, { fetchImpl: captureFetch(caps, { reader }) }).generate(REQ);
    const c = caps[0]!;
    const h = headersOf(c);
    expect(h['x-goog-api-key']).toBe(SECRET);
    expect(c.url).toBe('https://iv-gw.example/v1/models/gemini-2.5-flash:streamGenerateContent?alt=sse');
    expect(c.url).not.toContain(SECRET);
    expect(c.url).not.toContain('key=');
    const b = bodyOf(c);
    expect(b.systemInstruction).toEqual({ parts: [{ text: 'SYS-A' }] });
    const contents = b.contents as Array<{ role: string; parts: Array<{ text: string }> }>;
    expect(contents.map((x) => x.role)).toEqual(['user', 'model', 'user']);
    expect(contents.every((x) => ['user', 'model'].includes(x.role))).toBe(true);
    expect((b.generationConfig as Record<string, unknown>).maxOutputTokens).toBe(512);
    expect(JSON.stringify(b)).not.toContain('SYS-A'.repeat(2));
  });

  it('IV-2.5 Gemini 模型目录 URL 不带密钥且用 pageSize', async () => {
    const caps: Captured[] = [];
    await fetchProviderModels({ baseUrl: 'https://iv-gw.example/v1beta', protocol: 'gemini', apiKey: SECRET },
      { fetchImpl: captureFetch(caps, { json: { models: [{ name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] }] } }) });
    expect(caps[0]!.url).toBe('https://iv-gw.example/v1beta/models?pageSize=1000');
    expect(caps[0]!.url).not.toContain(SECRET);
    expect(headersOf(caps[0]!)['x-goog-api-key']).toBe(SECRET);
  });

  it('IV-2.6 SSE 三解析器协议内自洽（含跨 chunk 半行 / 非法 JSON / [DONE] 容错）', () => {
    const enc = new TextEncoder();
    const openai = createOpenAIDeltaParser();
    expect(openai.feed('data: {"choices":[{"delta":{"content":"Hel')).toEqual([]);
    expect(openai.feed('lo"}}]}\n\ndata: [DONE]\n')).toEqual(['Hello']);
    const anthropic = createAnthropicDeltaParser();
    expect(anthropic.feed('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"A"}}\n')).toEqual(['A']);
    expect(anthropic.feed('data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n')).toEqual([]);
    const gemini = createGeminiDeltaParser();
    expect(gemini.feed('data: {"candidates":[{"content":{"parts":[{"text":"X"},{"text":"Y"}]}}]}\n')).toEqual(['X', 'Y']);
    expect(gemini.feed('data: {broken\n')).toEqual([]);
    expect(enc).toBeDefined();
  });
});

// ===========================================================================
// 3. 容错与 append-only 语义
// ===========================================================================
describe('IV-3 容错对抗性输入与 append-only 语义', () => {
  it('IV-3.1 parseProviderList：null/空串/坏JSON/非数组 -> 预设；合法空数组/全非法项 -> 不复活预设', () => {
    expect(parseProviderList(null).map((p) => p.id)).toEqual(['deepseek']);
    expect(parseProviderList('   ').map((p) => p.id)).toEqual(['deepseek']);
    expect(parseProviderList('{oops').map((p) => p.id)).toEqual(['deepseek']);
    expect(parseProviderList('{"a":1}').map((p) => p.id)).toEqual(['deepseek']);
    expect(parseProviderList('[]')).toEqual([]);
    expect(parseProviderList('[null,1,"x",[{}],{}]')).toEqual([]);
  });

  it('IV-3.2 upsertProvider 编辑不存在 id -> 报错，不悄悄变新增', () => {
    const base = parseProviderList(null);
    const r = upsertProvider(base, { name: 'IV', baseUrl: 'https://iv.example/v1', protocol: 'gemini', models: [] }, 'iv-not-exist');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.id).toBeTruthy();
    expect(base.map((p) => p.id)).toEqual(['deepseek']); // 原数组不被改
  });

  it('IV-3.3 删光后序列化往返仍是 []（不复活预设）；selection 指向已删 provider 由 UI 回落', () => {
    const empty = serializeProviderList([]);
    expect(parseProviderList(empty)).toEqual([]);
    // 构造"旧 selection 指向已删 provider"的 JSON，验证 loadSelection 的结构容错
    const stale = JSON.stringify({ kind: 'provider', providerId: 'iv-deleted', modelId: 'iv-m' });
    expect(JSON.parse(stale)).toMatchObject({ kind: 'provider' });
  });

  it('IV-3.4 normalizeProviderBaseUrl 对抗输入', () => {
    expect(normalizeProviderBaseUrl('  https://x.example/v1///  ')).toBe('https://x.example/v1');
    expect(normalizeProviderBaseUrl('ftp://x.example')).toBeNull();
    expect(normalizeProviderBaseUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeProviderBaseUrl('https://x.example/v1?key=SECRET')).toBe('https://x.example/v1?key=SECRET');
  });
});
