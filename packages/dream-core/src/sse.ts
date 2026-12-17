/**
 * OpenAI-compatible SSE 增量解析器（纯函数，可独立测试）。
 * 逐 chunk feed，返回其中 data: 载荷里的 choices[0].delta.content 文本片段。
 * 容错：分片边界的半行、非 data 行、[DONE]、非法 JSON 一律安全跳过。
 */
export interface DeltaParser {
  feed(chunk: string): string[];
}

export function createOpenAIDeltaParser(): DeltaParser {
  let buffer = '';
  return {
    feed(chunk: string): string[] {
      buffer += chunk;
      const deltas: string[] = [];
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const rawLine = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        const line = rawLine.trim(); // 同时吃掉 \r
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: unknown } }> };
          const content = parsed.choices?.[0]?.delta?.content;
          if (typeof content === 'string' && content.length > 0) deltas.push(content);
        } catch {
          // 流式分片可能切断 JSON；这类行不完整，忽略即可，后续 chunk 会带上完整行。
        }
      }
      return deltas;
    },
  };
}

/**
 * 三协议共用的 SSE 行扫描：按行切分（含跨 chunk 半行）、只取 data: 载荷、
 * 跳过 [DONE] / 空行 / 非法 JSON，再交给协议相关的 extract 提取文本片段。
 * 追加于此，不改动上方 createOpenAIDeltaParser 的既有行为。
 */
function createLineParser(extract: (payload: unknown) => string[]): DeltaParser {
  let buffer = '';
  return {
    feed(chunk: string): string[] {
      buffer += chunk;
      const deltas: string[] = [];
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          deltas.push(...extract(JSON.parse(payload) as unknown));
        } catch {
          // 分片切断 JSON 或载荷结构不完整：安全跳过，后续 chunk 会带完整行
        }
      }
      return deltas;
    },
  };
}

/**
 * Anthropic Messages SSE：只取 content_block_delta 事件里
 * delta.type === 'text_delta' 的 delta.text；message_start / message_stop /
 * content_block_start / message_delta 等事件一律忽略。
 */
export function createAnthropicDeltaParser(): DeltaParser {
  return createLineParser((payload) => {
    const event = payload as {
      type?: unknown;
      delta?: { type?: unknown; text?: unknown };
    } | null;
    if (!event || event.type !== 'content_block_delta') return [];
    const delta = event.delta;
    if (!delta || delta.type !== 'text_delta' || typeof delta.text !== 'string') return [];
    return delta.text.length > 0 ? [delta.text] : [];
  });
}

/**
 * Google Gemini streamGenerateContent(alt=sse)：取 candidates[0].content.parts[].text。
 * 同一条 data 可含多个 part，按序全部吐出；candidates 为空或结构不符时安全跳过。
 */
export function createGeminiDeltaParser(): DeltaParser {
  return createLineParser((payload) => {
    const body = payload as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }>;
    } | null;
    const parts = body?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return [];
    const out: string[] = [];
    for (const part of parts) {
      if (part && typeof part.text === 'string' && part.text.length > 0) out.push(part.text);
    }
    return out;
  });
}

/**
 * Ollama native /api/chat 的 NDJSON 增量解析器。
 *
 * 与 SSE 不同：每行就是一个完整 JSON 对象，没有 `data:` 前缀与 [DONE]。
 * 只取 message.content；推理模型的 message.thinking（思考链）一律忽略，
 * 绝不混进正文。遇到 {"error": "..."} 立即抛错，交由适配器包装成友好文案。
 * 跨 chunk 的半行缓存；坏行安全跳过（与上面三个 parser 的容错风格一致）。
 */
export interface NdjsonDeltaParser extends DeltaParser {
  /** 流结束后冲刷尾部（最后一行可能没有换行符）。 */
  flush(): string[];
}

export function createOllamaDeltaParser(): NdjsonDeltaParser {
  let buffer = '';
  const consume = (line: string, out: string[]): void => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return; // 坏行跳过，不让脏数据中断整条流
    }
    if (!parsed || typeof parsed !== 'object') return;
    const obj = parsed as { error?: unknown; message?: { content?: unknown; thinking?: unknown } };
    if (obj.error !== undefined && obj.error !== null) {
      throw new Error(typeof obj.error === 'string' && obj.error ? obj.error : 'Ollama 返回错误');
    }
    const content = obj.message?.content;
    if (typeof content === 'string' && content.length > 0) out.push(content);
    // message.thinking 故意不读取：思考链不是正文
  };
  return {
    feed(chunk: string): string[] {
      buffer += chunk;
      const deltas: string[] = [];
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        consume(line, deltas);
      }
      return deltas;
    },
    flush(): string[] {
      const deltas: string[] = [];
      const tail = buffer;
      buffer = '';
      consume(tail, deltas);
      return deltas;
    },
  };
}
