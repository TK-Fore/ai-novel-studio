/**
 * 自定义模型提供商适配器 —— 三种 API 协议共用同一个 ModelAdapter 门面。
 *
 * 安全约定：apiKey 只进请求头（Authorization / x-api-key / x-goog-api-key），
 * 绝不进 URL、绝不进 body、绝不进任何错误文案或日志。
 * 本文件零 DOM / 零 React，可在 node/vitest 下用注入的假 fetch 完整测试。
 */

import type { GenerateOptions, GenerateRequest, ModelAdapter, ChatMessage } from './types.js';
import {
  createAnthropicDeltaParser,
  createGeminiDeltaParser,
  createOpenAIDeltaParser,
  type DeltaParser,
} from './sse.js';
import { normalizeProviderBaseUrl, type ApiProtocol, type ModelEntry } from './providers.js';

export interface ModelTarget {
  providerName: string;
  baseUrl: string;
  protocol: ApiProtocol;
  modelId: string;
  apiKey: string;
}

export interface FetchModelsTarget {
  baseUrl: string;
  protocol: ApiProtocol;
  apiKey: string;
}

const ANTHROPIC_VERSION = '2023-06-01';
const ANTHROPIC_BROWSER_HEADER = 'anthropic-dangerous-direct-browser-access';

function friendlyHttpError(status: number): string {
  if (status === 401 || status === 403) return '鉴权失败，请检查 API 密钥';
  if (status === 404) return '接口地址或模型不存在，请检查 API 地址与模型 ID';
  if (status === 429) return '请求过于频繁或额度不足';
  if (status >= 500) return '模型服务暂时不可用';
  return '请求失败';
}

/** 兜底脱敏：任何第三方 fetch 抛出的 message 里若带密钥，替换后再上抛。 */
function redactKey(raw: string, apiKey: string): string {
  if (apiKey.length >= 3 && raw.includes(apiKey)) return raw.split(apiKey).join('***');
  return raw;
}

function httpError(providerName: string, status: number): Error {
  return new Error(`${providerName}：${friendlyHttpError(status)}（HTTP ${status}）`);
}

function abortError(): Error {
  const err = new Error('生成已取消');
  err.name = 'AbortError';
  return err;
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

/** 合并外部 signal 与内部（cancel 用）signal；AbortSignal.any 不可用时退化为事件监听。 */
function combine(a?: AbortSignal, b?: AbortSignal): AbortSignal {
  const list = [a, b].filter((s): s is AbortSignal => Boolean(s));
  if (list.length === 0) return new AbortController().signal;
  if (list.length === 1) return list[0] as AbortSignal;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(list);
  const merged = new AbortController();
  const onAbort = (): void => merged.abort();
  list.forEach((s) => (s.aborted ? onAbort() : s.addEventListener('abort', onAbort, { once: true })));
  return merged.signal;
}

/** base 已包含协议端点时原样使用，避免拼出 /chat/completions/chat/completions。 */
function endpointFor(base: string, protocol: ApiProtocol, modelId: string): string {
  switch (protocol) {
    case 'openai-chat':
      return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    case 'anthropic-messages':
      return base.endsWith('/messages') ? base : `${base}/messages`;
    case 'gemini': {
      const id = modelId.replace(/^models\//, '');
      return `${base}/models/${encodeURIComponent(id)}:streamGenerateContent?alt=sse`;
    }
    case 'ollama-native':
      throw new Error('本机 Ollama 请使用专用适配器（createOllamaAdapter）');
  }
}

/** /models 目录的 root：去掉协议专属端点后缀。 */
function rootFor(base: string, protocol: ApiProtocol): string {
  if (protocol === 'openai-chat') return base.replace(/\/chat\/completions\/?$/, '');
  if (protocol === 'anthropic-messages') return base.replace(/\/messages\/?$/, '');
  return base;
}

function headersFor(protocol: ApiProtocol, apiKey: string): Record<string, string> {
  switch (protocol) {
    case 'openai-chat':
      return { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
    case 'anthropic-messages':
      return {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        [ANTHROPIC_BROWSER_HEADER]: 'true',
      };
    case 'gemini':
      return { 'content-type': 'application/json', 'x-goog-api-key': apiKey };
    case 'ollama-native':
      return { 'Content-Type': 'application/json' };
  }
}

/** system 消息按 \n\n 合并；非 system 消息按协议角色映射。 */
function splitMessages(messages: ChatMessage[]): { system: string; rest: ChatMessage[] } {
  const systemParts: string[] = [];
  const rest: ChatMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system' && typeof m.content === 'string' && m.content.length > 0) {
      systemParts.push(m.content);
    } else {
      rest.push(m);
    }
  }
  return { system: systemParts.join('\n\n'), rest };
}

interface BuiltRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  parser: DeltaParser;
}

function buildRequest(
  target: ModelTarget,
  base: string,
  req: GenerateRequest,
): BuiltRequest {
  const { system, rest } = splitMessages(req.messages);
  const temperature = req.temperature ?? 0.85;
  const url = endpointFor(base, target.protocol, target.modelId);
  const headers = headersFor(target.protocol, target.apiKey);

  switch (target.protocol) {
    case 'openai-chat':
      return {
        url,
        headers,
        parser: createOpenAIDeltaParser(),
        body: {
          model: target.modelId,
          messages: req.messages,
          stream: true,
          temperature,
          max_tokens: req.maxTokens,
        },
      };
    case 'anthropic-messages': {
      const mapped = rest.map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      }));
      if (mapped.length === 0 || mapped[0]?.role !== 'user') {
        mapped.unshift({ role: 'user', content: '继续' });
      }
      return {
        url,
        headers,
        parser: createAnthropicDeltaParser(),
        body: {
          model: target.modelId,
          max_tokens: req.maxTokens ?? 1200,
          temperature,
          ...(system ? { system } : {}),
          messages: mapped,
          stream: true,
        },
      };
    }
    case 'gemini': {
      const contents = rest.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
      if (contents.length === 0) throw new Error(`${target.providerName}：没有可发送的内容`);
      return {
        url,
        headers,
        parser: createGeminiDeltaParser(),
        body: {
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          contents,
          generationConfig: {
            temperature,
            ...(req.maxTokens ? { maxOutputTokens: req.maxTokens } : {}),
          },
        },
      };
    }
    case 'ollama-native':
      // 理论上不会走到这里：Shell 层按协议路由到 createOllamaAdapter。
      throw new Error('本机 Ollama 请使用专用适配器（createOllamaAdapter）');
  }
}

/**
 * 按 ModelTarget 构造真实模型适配器。构造时校验必要字段与 baseUrl，
 * 错误文案不含密钥；每次 generate 使用独立 AbortController，cancel() 只中止当前请求。
 */
export function createModelAdapter(
  target: ModelTarget,
  opts: { fetchImpl?: typeof fetch } = {},
): ModelAdapter {
  const base = normalizeProviderBaseUrl(target.baseUrl);
  if (!target.apiKey || target.apiKey.trim().length === 0) {
    throw new Error('请先填写 API 密钥');
  }
  if (!target.modelId || target.modelId.trim().length === 0) {
    throw new Error('请先选择或输入模型 ID');
  }
  if (base === null) throw new Error('API 地址不合法，需要以 http:// 或 https:// 开头的完整地址');

  const apiKey = target.apiKey.trim();
  const modelId = target.modelId.trim();
  const normalizedTarget: ModelTarget = { ...target, apiKey, modelId };
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let controller: AbortController | null = null;

  return {
    name: `${target.providerName} · ${modelId}`,
    kind: 'byok',

    async generate(req: GenerateRequest, genOpts: GenerateOptions = {}): Promise<string> {
      const internal = new AbortController();
      controller = internal;
      const signal = combine(genOpts.signal, internal.signal);
      const built = buildRequest(normalizedTarget, base as string, req);

      let response: Response;
      try {
        response = await fetchImpl(built.url, {
          method: 'POST',
          headers: built.headers,
          body: JSON.stringify(built.body),
          signal,
        });
      } catch (err) {
        if (isAbort(err) || signal.aborted) throw abortError();
        const raw = err instanceof Error ? err.message : String(err);
        throw new Error(`${target.providerName} 网络请求失败：${redactKey(raw, apiKey)}`);
      }

      if (!response.ok) throw httpError(target.providerName, response.status);
      const reader = response.body?.getReader();
      if (!reader) throw new Error(`${target.providerName} 响应无可读流`);

      const decoder = new TextDecoder();
      let full = '';
      try {
        for (;;) {
          if (signal.aborted) throw abortError();
          const { done, value } = await reader.read();
          if (done) break;
          const deltas = built.parser.feed(decoder.decode(value, { stream: true }));
          for (const delta of deltas) {
            full += delta;
            genOpts.onToken?.(delta);
          }
        }
      } catch (err) {
        // reader.read() / onToken 抛错也必须脱敏：任何错误文案都不得带出 apiKey
        if (isAbort(err) || signal.aborted) throw abortError();
        const raw = err instanceof Error ? err.message : String(err);
        throw new Error(`${target.providerName} 生成流中断：${redactKey(raw, apiKey)}`);
      } finally {
        reader.releaseLock();
      }
      return full;
    },

    cancel(): void {
      controller?.abort();
    },
  };
}

function pushEntry(out: ModelEntry[], seen: Set<string>, id: unknown, label: unknown): void {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key || seen.has(key)) return;
  seen.add(key);
  const text = typeof label === 'string' ? label.trim() : '';
  out.push(text ? { id: key, label: text } : { id: key });
}

function parseModelList(json: unknown, protocol: ApiProtocol): ModelEntry[] {
  const obj = json as Record<string, unknown> | null;
  if (!obj || typeof obj !== 'object') throw new Error('获取模型失败：接口返回格式无法识别');
  const out: ModelEntry[] = [];
  const seen = new Set<string>();

  if (protocol === 'gemini') {
    if (!Array.isArray(obj.models)) throw new Error('获取模型失败：接口返回格式无法识别');
    for (const item of obj.models) {
      const m = item as Record<string, unknown> | null;
      if (!m || typeof m !== 'object') continue;
      const methods = m.supportedGenerationMethods;
      if (Array.isArray(methods) && !methods.includes('generateContent')) continue;
      const name = typeof m.name === 'string' ? m.name.replace(/^models\//, '') : '';
      pushEntry(out, seen, name, m.displayName);
    }
    return out;
  }

  if (!Array.isArray(obj.data)) throw new Error('获取模型失败：接口返回格式无法识别');
  for (const item of obj.data) {
    if (typeof item === 'string') {
      pushEntry(out, seen, item, undefined);
    } else if (item && typeof item === 'object') {
      const m = item as Record<string, unknown>;
      pushEntry(out, seen, m.id, protocol === 'anthropic-messages' ? m.display_name : m.displayName);
    }
  }
  return out;
}

/** GET /models 目录头：不带 Content-Type，避免把 GET 变成需要预检的非简单请求。 */
function directoryHeaders(protocol: ApiProtocol, apiKey: string): Record<string, string> {
  const headers = headersFor(protocol, apiKey);
  delete headers['Content-Type'];
  delete headers['content-type'];
  return headers;
}

/** 拉取提供商模型目录；失败文案统一，且不含密钥。 */
export async function fetchProviderModels(
  target: FetchModelsTarget,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ModelEntry[]> {
  const apiKey = typeof target.apiKey === 'string' ? target.apiKey.trim() : '';
  if (!apiKey) throw new Error('请先填写 API 密钥');
  const base = normalizeProviderBaseUrl(target.baseUrl);
  if (base === null) throw new Error('API 地址不合法，需要以 http:// 或 https:// 开头的完整地址');
  const root = rootFor(base, target.protocol);
  const url =
    target.protocol === 'gemini' ? `${root}/models?pageSize=1000` : `${root}/models`;

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let response: Response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers: directoryHeaders(target.protocol, apiKey), signal: opts.signal });
  } catch (err) {
    if (isAbort(err)) throw abortError();
    const raw = err instanceof Error ? err.message : String(err);
    throw new Error(`获取模型失败：${redactKey(raw, apiKey)}`);
  }
  if (!response.ok) throw new Error(`获取模型失败：${friendlyHttpError(response.status)}（HTTP ${response.status}）`);

  let json: unknown;
  try {
    json = (await response.json()) as unknown;
  } catch {
    throw new Error('获取模型失败：接口返回格式无法识别');
  }
  return parseModelList(json, target.protocol);
}
