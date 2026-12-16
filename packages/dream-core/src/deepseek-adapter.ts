/**
 * DeepSeekAdapter —— BYOK 真实模型适配器。
 * 密钥只从构造参数（由调用方从 DEEPSEEK_API_KEY 环境变量读取）注入，绝不落盘、不进日志。
 * OpenAI-compatible /chat/completions 流式 SSE；AbortController 取消；失败可降级到 MockAdapter。
 */

import type { GenerateOptions, GenerateRequest, ModelAdapter } from './types.js';
import { createOpenAIDeltaParser } from './sse.js';

export interface DeepSeekAdapterOptions {
  /** 默认 https://api.deepseek.com/chat/completions；测试可注入假端点 */
  endpoint?: string;
  model?: string;
  /** 注入 fetch 实现（测试用假 fetch；默认全局 fetch） */
  fetchImpl?: typeof fetch;
}

/**
 * 从环境变量读取密钥；缺失返回 null，调用方据此走 Mock 降级。不在任何地方打印密钥。
 * 浏览器（Vite）无 process 全局：用 typeof 守卫，避免 ReferenceError；
 * 浏览器侧的环境变量预填改由 Vite `import.meta.env`（见 dream-shell 的 App.tsx 与 vite.config.ts）。
 */
export function readDeepSeekKey(env?: NodeJS.ProcessEnv): string | null {
  let raw: string | undefined;
  if (env) {
    raw = env.DEEPSEEK_API_KEY;
  } else if (typeof process !== 'undefined' && process.env) {
    raw = process.env.DEEPSEEK_API_KEY;
  }
  return raw && raw.trim().length > 0 ? raw.trim() : null;
}

export class DeepSeekAdapter implements ModelAdapter {
  readonly name = 'DeepSeek (BYOK)';
  readonly kind = 'byok' as const;
  private controller: AbortController | null = null;
  private readonly endpoint: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly apiKey: string,
    opts: DeepSeekAdapterOptions = {},
  ) {
    if (!apiKey || apiKey.trim().length === 0) {
      throw new Error('DeepSeekAdapter 需要 API Key（请从 DEEPSEEK_API_KEY 读取）');
    }
    this.endpoint = opts.endpoint ?? 'https://api.deepseek.com/chat/completions';
    this.model = opts.model ?? 'deepseek-chat';
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async generate(req: GenerateRequest, opts: GenerateOptions = {}): Promise<string> {
    const internal = new AbortController();
    this.controller = internal;
    const signal = this.combine(opts.signal, internal.signal);

    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: req.messages,
          stream: true,
          temperature: req.temperature ?? 0.85,
          max_tokens: req.maxTokens,
        }),
        signal,
      });
    } catch (err) {
      if (this.isAbort(err) || signal.aborted) throw this.abortError();
      throw new Error(`DeepSeek 网络请求失败：${(err as Error).message}`);
    }

    if (!response.ok) {
      // 只暴露状态码，绝不回显请求头或密钥
      throw new Error(`DeepSeek HTTP ${response.status}`);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('DeepSeek 响应无可读流');

    const parser = createOpenAIDeltaParser();
    const decoder = new TextDecoder();
    let full = '';
    try {
      for (;;) {
        if (signal.aborted) throw this.abortError();
        const { done, value } = await reader.read();
        if (done) break;
        const deltas = parser.feed(decoder.decode(value, { stream: true }));
        for (const delta of deltas) {
          full += delta;
          opts.onToken?.(delta);
        }
      }
    } finally {
      reader.releaseLock();
    }
    return full;
  }

  cancel(): void {
    this.controller?.abort();
  }

  private combine(a?: AbortSignal, b?: AbortSignal): AbortSignal {
    const list = [a, b].filter((s): s is AbortSignal => Boolean(s));
    if (list.length === 0) return new AbortController().signal;
    if (list.length === 1) return list[0] as AbortSignal;
    if (typeof AbortSignal.any === 'function') return AbortSignal.any(list);
    const merged = new AbortController();
    const onAbort = (): void => merged.abort();
    list.forEach((s) => (s.aborted ? onAbort() : s.addEventListener('abort', onAbort, { once: true })));
    return merged.signal;
  }

  private isAbort(err: unknown): boolean {
    return err instanceof Error && err.name === 'AbortError';
  }

  private abortError(): Error {
    const err = new Error('生成已取消');
    err.name = 'AbortError';
    return err;
  }
}
