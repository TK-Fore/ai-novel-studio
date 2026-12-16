/**
 * MockAdapter —— 无 key 离线演示适配器。
 * 从注入的「模板提案脚本」按轮次产出提案（标记为 template，非 AI 生成），
 * 模拟流式吐字；支持 AbortSignal 取消。零网络，保证 npm run dream 离线可跑通。
 *
 * 脚本耗尽：默认不循环、抛 ScriptExhausted —— 上层据此进入「这段梦境先到这儿」。
 * 绝不把「换下一轮脚本」伪装成「理解了自由输入」。
 */

import type { GenerateOptions, GenerateRequest, ModelAdapter, Proposal } from './types.js';

/** 脚本耗尽错误名（用 name 判定，避免跨包 instanceof 兼容问题） */
export const SCRIPT_EXHAUSTED = 'ScriptExhausted';

export function isScriptExhausted(err: unknown): boolean {
  return err instanceof Error && err.name === SCRIPT_EXHAUSTED;
}

export interface MockAdapterOptions {
  /** 每段吐字间隔（ms）；测试设 0，UI 可设小值制造打字机效果 */
  chunkDelayMs?: number;
  /** 脚本耗尽后是否循环回开头（默认 false：耗尽即止，由上层进入 exhausted 状态） */
  loop?: boolean;
}

export class MockAdapter implements ModelAdapter {
  readonly name = '离线模板 DM';
  readonly kind = 'mock' as const;
  private cursor = 0;
  private controller: AbortController | null = null;
  private readonly delay: number;
  private readonly loop: boolean;

  constructor(
    private readonly script: readonly Proposal[],
    opts: MockAdapterOptions = {},
  ) {
    if (script.length === 0) throw new Error('MockAdapter 需要至少一条模板提案');
    this.delay = opts.chunkDelayMs ?? 0;
    this.loop = opts.loop ?? false;
  }

  async generate(_req: GenerateRequest, opts: GenerateOptions = {}): Promise<string> {
    if (this.cursor >= this.script.length) {
      if (!this.loop) {
        const err = new Error('模板提案脚本已走完');
        err.name = SCRIPT_EXHAUSTED;
        throw err;
      }
      this.cursor = 0;
    }
    const proposal = this.script[this.cursor] as Proposal;
    this.cursor += 1;

    const raw = JSON.stringify(proposal);
    const chunkSize = 24;
    const internal = new AbortController();
    this.controller = internal;
    const aborted = (): boolean => Boolean(opts.signal?.aborted || internal.signal.aborted);

    let full = '';
    for (let i = 0; i < raw.length; i += chunkSize) {
      if (aborted()) throw this.abortError();
      if (this.delay > 0) await this.wait(this.delay, opts.signal, internal.signal);
      if (aborted()) throw this.abortError();
      const piece = raw.slice(i, i + chunkSize);
      full += piece;
      opts.onToken?.(piece);
    }
    return full;
  }

  cancel(): void {
    this.controller?.abort();
  }

  /** 复位脚本游标（重新开始一场梦境） */
  reset(): void {
    this.cursor = 0;
  }

  private wait(ms: number, ...signals: Array<AbortSignal | undefined>): Promise<void> {
    return new Promise((resolve, reject) => {
      const list = signals.filter((s): s is AbortSignal => Boolean(s));
      const detach = (): void => list.forEach((s) => s.removeEventListener('abort', onAbort));
      const onAbort = (): void => {
        clearTimeout(timer);
        detach();
        reject(this.abortError());
      };
      const timer = setTimeout(() => {
        detach();
        resolve();
      }, ms);
      list.forEach((s) => (s.aborted ? onAbort() : s.addEventListener('abort', onAbort, { once: true })));
    });
  }

  private abortError(): Error {
    const err = new Error('生成已取消');
    err.name = 'AbortError';
    return err;
  }

  get scriptSize(): number {
    return this.script.length;
  }
}
