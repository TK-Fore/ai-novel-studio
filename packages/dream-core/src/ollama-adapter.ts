/**
 * 本机 Ollama 原生适配器 —— 与三协议 BYOK 适配器并列的第四条通道。
 *
 * 走 Ollama 自己的 `/api/chat`（NDJSON 流）与 `/api/tags`（模型目录），
 * 不需要任何 API 密钥；只接受 loopback 地址，避免把「本机模型」误接到远程。
 *
 * 安全与来源约定：
 * - 无密钥：requests 里不带 Authorization / apiKey，错误文案也不含任何凭据。
 * - kind 固定为 'byok'（真实模型），来源由 DreamMachine 派生为 'ai'；
 *   推理模型的 message.thinking 由 NDJSON parser 丢弃，绝不混进正文或 onToken。
 * - 零 DOM / 零 React，用注入的假 fetch 可在 node/vitest 下完整测试。
 */

import type { GenerateOptions, GenerateRequest, ModelAdapter } from './types.js';
import { createOllamaDeltaParser } from './sse.js';
import {
  ERRORS,
  isLoopbackUrl,
  normalizeProviderBaseUrl,
  type ModelEntry,
} from './providers.js';

export interface OllamaTarget {
  providerName: string;
  baseUrl: string;
  modelId: string;
}

export interface FetchOllamaModelsTarget {
  baseUrl: string;
}

/** 与 provider-adapters.ts 保持一致的取消语义，避免两处行为漂移。 */
function abortError(): Error {
  const err = new Error('生成已取消');
  err.name = 'AbortError';
  return err;
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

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

/**
 * 校验并归一化 Ollama baseUrl：合法 http(s) + loopback 才通过，否则抛错（文案不含地址原文以外的敏感信息）。
 * 复用 providers 的归一化和 loopback 判据，保证 UI 保存门槛与运行时门槛完全一致。
 */
function validatedBase(raw: string): string {
  const base = normalizeProviderBaseUrl(raw);
  if (base === null) throw new Error('API 地址不合法，需要以 http:// 或 https:// 开头的完整地址');
  if (!isLoopbackUrl(base)) throw new Error(ERRORS.baseUrlLoopback);
  return base;
}

/** Ollama 的 4xx/5xx body 可能是 {"error":"..."}，尽量取出人话；失败回退到通用文案。 */
async function httpError(providerName: string, status: number, response: Response): Promise<Error> {
  let detail = '';
  try {
    const json = (await response.json()) as { error?: unknown } | null;
    if (json && typeof json.error === 'string' && json.error.trim()) detail = json.error.trim();
  } catch {
    // 非 JSON / 空 body：用通用文案
  }
  const friendly =
    status === 404
      ? '模型不存在或未安装'
      : status >= 500
        ? '本机 Ollama 服务暂时不可用'
        : '请求失败';
  return new Error(`${providerName}：${friendly}（HTTP ${status}）${detail ? `：${detail}` : ''}`);
}

/**
 * 按 OllamaTarget 构造本机适配器。构造时校验 baseUrl（必须 loopback）与 modelId；
 * 每次 generate 使用独立 AbortController，cancel() 只中止当前请求。
 */
export function createOllamaAdapter(
  target: OllamaTarget,
  opts: { fetchImpl?: typeof fetch } = {},
): ModelAdapter {
  const base = validatedBase(target.baseUrl);
  const modelId = (target.modelId ?? '').trim();
  if (!modelId) throw new Error('请先选择或输入模型 ID');

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const url = `${base}/api/chat`;
  const providerName = target.providerName || '本机 Ollama';
  let controller: AbortController | null = null;

  return {
    name: `${providerName} · ${modelId}`,
    // 本地真实模型必须标记为 byok 而非 mock，来源才会被派生为 'ai' 而不是 'template'。
    kind: 'byok',

    async generate(req: GenerateRequest, genOpts: GenerateOptions = {}): Promise<string> {
      const internal = new AbortController();
      controller = internal;
      const signal = combine(genOpts.signal, internal.signal);

      const body: Record<string, unknown> = {
        model: modelId,
        messages: req.messages,
        stream: true,
        // 关闭思考链的正文产出；即便旧模型忽略该参数、仍在 message.thinking 里输出，parser 也会丢弃。
        think: false,
        options: {
          temperature: req.temperature ?? 0.85,
          ...(req.maxTokens ? { num_predict: req.maxTokens } : {}),
        },
        // 仅当请求显式要求结构化输出时才加 format：json（梦境步骤用）。
        ...(req.jsonMode ? { format: 'json' } : {}),
      };

      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
      } catch (err) {
        if (isAbort(err) || signal.aborted) throw abortError();
        const raw = err instanceof Error ? err.message : String(err);
        throw new Error(`${providerName} 网络请求失败：${raw}`);
      }

      if (!response.ok) throw await httpError(providerName, response.status, response);

      const reader = response.body?.getReader();
      if (!reader) throw new Error(`${providerName} 响应无可读流`);

      const decoder = new TextDecoder();
      const parser = createOllamaDeltaParser();
      let full = '';
      try {
        for (;;) {
          if (signal.aborted) throw abortError();
          const { done, value } = await reader.read();
          const chunk = done ? '' : decoder.decode(value, { stream: true });
          const deltas = done ? parser.flush() : parser.feed(chunk);
          for (const delta of deltas) {
            full += delta;
            genOpts.onToken?.(delta);
          }
          if (done) break;
        }
      } catch (err) {
        if (isAbort(err) || signal.aborted) throw abortError();
        const raw = err instanceof Error ? err.message : String(err);
        throw new Error(`${providerName} 生成流中断：${raw}`);
      } finally {
        reader.releaseLock();
      }
      // 思考模型（如 deepseek-r1:1.5b）在 maxTokens 较小时，预算可能全耗在 thinking 上，
      // 正文为空。此时若静默返回空串，Shell 侧会当作「点了没反应」。改为抛明确错误，
      // 走 app.js 现有的失败回退 toast，让用户看到原因。文案不含密钥/地址原文。
      if (full.trim() === '') {
        throw new Error(
          '本机模型只输出了思考过程、没有生成正文，请换更大的模型（如 llama3.2）或把该模型的最大输出调高',
        );
      }
      return full;
    },

    cancel(): void {
      controller?.abort();
    },
  };
}

/**
 * GET /api/tags 拉取本机模型目录，过滤掉 embedding-only 模型（无 completion 能力），
 * 只返回可用于对话生成的模型。不需要密钥，也不发送任何鉴权头。
 */
export async function fetchOllamaModels(
  target: FetchOllamaModelsTarget,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ModelEntry[]> {
  const base = validatedBase(target.baseUrl ?? '');
  const url = `${base}/api/tags`;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);

  let response: Response;
  try {
    response = await fetchImpl(url, { method: 'GET', signal: opts.signal });
  } catch (err) {
    if (isAbort(err)) throw abortError();
    const raw = err instanceof Error ? err.message : String(err);
    throw new Error(`获取模型失败：${raw}`);
  }
  if (!response.ok) throw await httpError('本机 Ollama', response.status, response);

  let json: unknown;
  try {
    json = (await response.json()) as unknown;
  } catch {
    throw new Error('获取模型失败：接口返回格式无法识别');
  }
  const obj = json as { models?: unknown } | null;
  if (!obj || !Array.isArray(obj.models)) throw new Error('获取模型失败：接口返回格式无法识别');

  const out: ModelEntry[] = [];
  const seen = new Set<string>();
  for (const item of obj.models) {
    if (!item || typeof item !== 'object') continue;
    const m = item as { name?: unknown; model?: unknown; capabilities?: unknown };
    const id = typeof m.name === 'string' ? m.name.trim() : typeof m.model === 'string' ? m.model.trim() : '';
    if (!id || seen.has(id)) continue;
    // capabilities 是数组时，必须含 completion 才算对话模型；缺失字段的旧版本保守保留。
    if (Array.isArray(m.capabilities) && !m.capabilities.includes('completion')) continue;
    seen.add(id);
    out.push({ id });
  }
  return out;
}
