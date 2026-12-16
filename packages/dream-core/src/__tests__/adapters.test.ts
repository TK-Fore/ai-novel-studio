import { describe, it, expect, vi } from 'vitest';
import { createOpenAIDeltaParser } from '../sse.js';
import { MockAdapter, isScriptExhausted } from '../mock-adapter.js';
import { DeepSeekAdapter, readDeepSeekKey } from '../deepseek-adapter.js';
import type { Proposal } from '../types.js';

const template: Proposal = {
  narration: '门后站着一个陌生人。',
  origin: 'template',
  followUp: '要搭话吗？',
  choices: [
    {
      id: 'c1',
      title: '捡起钥匙',
      narration: '你弯腰拾起冰冷的钥匙。',
      consequences: ['key.owner = linche'],
      origin: 'template',
      events: [{ id: 'e1', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche', storyTime: 12 }],
    },
  ],
};

describe('SSE 增量解析器', () => {
  it('跨 chunk 的半行 JSON 能正确拼接并提取 delta', () => {
    const p = createOpenAIDeltaParser();
    const chunk1 = 'data: {"choices":[{"delta":{"content":"你"}}]}\n\n';
    const chunk2 = 'data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n';
    // 故意把第一行拆成两次 feed
    expect(p.feed(chunk1.slice(0, 20))).toEqual([]);
    expect(p.feed(chunk1.slice(20) + chunk2)).toEqual(['你', '好']);
  });

  it('忽略非 data 行、注释行与非法 JSON', () => {
    const p = createOpenAIDeltaParser();
    expect(p.feed(': ping\n\nevent: message\nnot json\ndata: {bad json}\n\n')).toEqual([]);
  });
});

describe('MockAdapter', () => {
  it('流式吐出完整 JSON 且标记 template', async () => {
    const a = new MockAdapter([template]);
    const tokens: string[] = [];
    const raw = await a.generate({ messages: [] }, { onToken: (d) => tokens.push(d) });
    expect(tokens.length).toBeGreaterThan(1);
    expect(tokens.join('')).toBe(raw);
    expect(JSON.parse(raw).origin).toBe('template');
  });

  it('cancel() 后 generate 抛出 AbortError', async () => {
    const a = new MockAdapter([template], { chunkDelayMs: 1 });
    const p = a.generate({ messages: [] });
    a.cancel();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('脚本耗尽默认不循环：抛 ScriptExhausted（上层据此进入「先到这儿」）', async () => {
    const a = new MockAdapter([template]);
    await a.generate({ messages: [] });
    const err = await a.generate({ messages: [] }).catch((e: unknown) => e);
    expect(isScriptExhausted(err)).toBe(true);
    expect((err as Error).name).toBe('ScriptExhausted');
  });

  it('loop=true 时脚本耗尽后回到开头，不再抛错', async () => {
    const a = new MockAdapter([template], { loop: true });
    await a.generate({ messages: [] });
    const raw = await a.generate({ messages: [] });
    expect(JSON.parse(raw).narration).toBe(template.narration);
  });

  it('reset() 后游标归零，可重新走脚本', async () => {
    const a = new MockAdapter([template]);
    await a.generate({ messages: [] });
    a.reset();
    await expect(a.generate({ messages: [] })).resolves.toContain('门后站着一个陌生人');
  });
});

describe('DeepSeekAdapter', () => {
  it('readDeepSeekKey 读取并裁剪环境变量，缺失返回 null', () => {
    expect(readDeepSeekKey({ DEEPSEEK_API_KEY: ' sk-test ' })).toBe('sk-test');
    expect(readDeepSeekKey({})).toBeNull();
  });

  it('浏览器环境无 process 全局时不抛 ReferenceError', () => {
    vi.stubGlobal('process', undefined);
    try {
      expect(() => readDeepSeekKey()).not.toThrow();
      expect(readDeepSeekKey()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('无 key 时构造抛错，且不打印密钥', () => {
    expect(() => new DeepSeekAdapter('')).toThrow(/API Key/);
  });

  it('用假 fetch 验证 SSE 流解析与 Authorization 头（密钥只在头里）', async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"第一"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"第二"}}]}\n\n' +
      'data: [DONE]\n\n';
    const encoder = new TextEncoder();
    const fetchSpy = vi.fn(async (_url: string, init: RequestInit) => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => {
          let sent = false;
          return {
            read: async () => (sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: encoder.encode(sse) })),
            releaseLock: () => {},
          };
        },
      },
    }));
    const fakeFetch = fetchSpy as unknown as typeof fetch;
    const a = new DeepSeekAdapter('sk-secret', { fetchImpl: fakeFetch });
    const deltas: string[] = [];
    const raw = await a.generate({ messages: [{ role: 'user', content: 'hi' }] }, { onToken: (d) => deltas.push(d) });
    expect(raw).toBe('第一第二');
    expect(deltas).toEqual(['第一', '第二']);
    const init = fetchSpy.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-secret');
    expect(JSON.stringify(init.body)).not.toContain('sk-secret');
  });
});
