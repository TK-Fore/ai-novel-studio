import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  ERROR_LOG_KEY,
  LOG_DEDUPE_MS,
  LOG_DETAIL_MAX,
  LOG_MAX_AGE_MS,
  LOG_MAX_ENTRIES,
  LOG_MESSAGE_MAX,
  appendEntry,
  clearErrorLog,
  formatLogText,
  formatLogTime,
  getErrorLog,
  getErrorLogText,
  initErrorLog,
  parseStoredEntries,
  recordError,
  recordMessage,
  redactSecrets,
  type LogEntry,
} from '../shell/error-log.js';

const MIN = 60_000;
const DAY = 24 * 60 * 60 * 1000;

/* ================= redactSecrets ================= */

describe('redactSecrets', () => {
  it('脱敏 Bearer token', () => {
    expect(redactSecrets('Authorization: Bearer abcdef123456')).toBe('Authorization: Bearer [已脱敏]');
    expect(redactSecrets('authorization: bearer eyJhbGciOi.payload.sig')).toContain('[已脱敏]');
    expect(redactSecrets('Authorization: Bearer abcdef123456')).not.toContain('abcdef123456');
  });

  it('脱敏 Authorization: Basic（大小写不敏感）', () => {
    expect(redactSecrets('Authorization: Basic dXNlcjpwYXNz')).toBe('Authorization: Basic [已脱敏]');
    expect(redactSecrets('authorization:basic dXNlcjpwYXNz')).toBe('authorization:basic [已脱敏]');
    expect(redactSecrets('Authorization: Basic dXNlcjpwYXNz')).not.toContain('dXNlcjpwYXNz');
  });

  it('脱敏 URL userinfo（保留协议），不带 userinfo 的地址不误伤', () => {
    expect(redactSecrets('POST https://user:p4ssw0rd@gateway.example/v1/models')).toBe(
      'POST https://[已脱敏]@gateway.example/v1/models',
    );
    expect(redactSecrets('http://token:secret@127.0.0.1:8080/v1')).toBe(
      'http://[已脱敏]@127.0.0.1:8080/v1',
    );
    expect(redactSecrets('http://127.0.0.1:18900/v1/models')).toBe(
      'http://127.0.0.1:18900/v1/models',
    );
  });

  it('脱敏 sk- 开头的长串', () => {
    // 假密钥拆开拼接：避免仓库密钥扫描（sk-[A-Za-z0-9]{16,}）把测试字面量误判为真密钥
    const fakeKey = 'sk-' + 'proj1234567890abcdef';
    const out = redactSecrets('key ' + fakeKey + ' rejected');
    expect(out).toBe('key [已脱敏] rejected');
    expect(out).not.toContain(fakeKey);
  });

  it('脱敏 api_key / apiKey / apikey 的 = : 与 JSON 值', () => {
    expect(redactSecrets('api_key=supersecret')).toBe('api_key=[已脱敏]');
    expect(redactSecrets('apikey: supersecret')).toBe('apikey: [已脱敏]');
    expect(redactSecrets('{"apiKey":"s3cr3t-value"}')).toBe('{"apiKey":"[已脱敏]"}');
    expect(redactSecrets("{'api_key': 's3cr3t-value'}")).toBe("{'api_key': '[已脱敏]'}");
    expect(redactSecrets('api_key=supersecret&x=1')).toBe('api_key=[已脱敏]&x=1');
  });

  it('脱敏 URL 查询参数 ?key= / &key= / &token= / &api_key=', () => {
    expect(redactSecrets('http://127.0.0.1:18900/v1/models?key=abc123')).toBe(
      'http://127.0.0.1:18900/v1/models?key=[已脱敏]',
    );
    expect(redactSecrets('https://h/v1?foo=1&key=abc123&bar=2')).toBe(
      'https://h/v1?foo=1&key=[已脱敏]&bar=2',
    );
    expect(redactSecrets('https://h/v1?token=abc123')).toBe('https://h/v1?token=[已脱敏]');
    expect(redactSecrets('https://h/v1?api_key=abc123')).toBe('https://h/v1?api_key=[已脱敏]');
  });

  it('不误伤普通文案，且幂等', () => {
    const plain = 'error sending request for url (http://127.0.0.1:18900/v1/models)';
    expect(redactSecrets(plain)).toBe(plain);
    expect(redactSecrets('')).toBe('');

    const mixed =
      'POST https://user:pass@h/v1?key=abc&token=def failed: Authorization: Bearer tok123456 ' +
      'Authorization: Basic dXNlcjpwYXNz api_key=xyz sk-1234567890';
    const once = redactSecrets(mixed);
    expect(redactSecrets(once)).toBe(once);
    expect(once).not.toContain('tok123456');
    expect(once).not.toContain('abc');
    expect(once).not.toContain('user:pass');
    expect(once).not.toContain('dXNlcjpwYXNz');
    expect(once).not.toContain('sk-1234567890');
  });
});

/* ================= parseStoredEntries ================= */

describe('parseStoredEntries', () => {
  const now = 1_800_000_000_000;

  it('坏 JSON / 非数组 / 空值 → []', () => {
    for (const raw of [null, '', 'not json', '{"a":1}', '42', '"x"']) {
      expect(parseStoredEntries(raw, now)).toEqual([]);
    }
  });

  it('逐条校验：非法项丢弃', () => {
    const raw = JSON.stringify([
      { t: now - 1000, scope: 'a', message: 'ok' },
      { t: 'x', scope: 'a', message: 't 非数字' },
      { scope: 'a', message: '缺 t' },
      { t: now, scope: 42, message: 'scope 非字符串' },
      { t: now, scope: 'a', message: { x: 1 } },
      null,
      'string-item',
      { t: now, scope: 'a', message: 'detail 非字符串', detail: 123 },
    ]);
    const out = parseStoredEntries(raw, now);
    expect(out.map((e) => e.message)).toEqual(['detail 非字符串', 'ok']);
    expect(out[0]!.detail).toBeUndefined();
  });

  it('超过 7 天的过滤掉；明显在未来的（>1 天）过滤掉；轻微未来保留', () => {
    const raw = JSON.stringify([
      { t: now - LOG_MAX_AGE_MS - 1, scope: 'a', message: '太老了' },
      { t: now - LOG_MAX_AGE_MS + 1000, scope: 'a', message: '刚好在 7 天内' },
      { t: now + 2 * DAY, scope: 'a', message: '未来太远' },
      { t: now + 60 * MIN, scope: 'a', message: '未来一小时' },
    ]);
    const out = parseStoredEntries(raw, now);
    expect(out.map((e) => e.message).sort()).toEqual(['刚好在 7 天内', '未来一小时'].sort());
  });

  it('按 t 降序，最多取最新 100 条', () => {
    const items: Array<{ t: number; scope: string; message: string }> = [];
    for (let i = 0; i < 150; i++) items.push({ t: now - (150 - i) * 1000, scope: 'a', message: `m${i}` });
    const out = parseStoredEntries(JSON.stringify(items), now);
    expect(out).toHaveLength(LOG_MAX_ENTRIES);
    expect(out[0]!.message).toBe('m149'); // 最新
    expect(out[LOG_MAX_ENTRIES - 1]!.message).toBe('m50');
    for (let i = 1; i < out.length; i++) expect(out[i]!.t).toBeLessThanOrEqual(out[i - 1]!.t);
  });

  it('超长 message / detail 截断，且内容被脱敏', () => {
    const raw = JSON.stringify([
      {
        t: now - 1000,
        scope: 'model.fetch',
        message: 'api_key=supersecret ' + 'x'.repeat(LOG_MESSAGE_MAX + 200),
        detail: 'Bearer tok123456 ' + 'y'.repeat(LOG_DETAIL_MAX + 200),
      },
    ]);
    const out = parseStoredEntries(raw, now);
    expect(out).toHaveLength(1);
    expect(out[0]!.message.length).toBeLessThanOrEqual(LOG_MESSAGE_MAX);
    expect(out[0]!.message).not.toContain('supersecret');
    expect(out[0]!.detail!.length).toBeLessThanOrEqual(LOG_DETAIL_MAX);
    expect(out[0]!.detail).not.toContain('tok123456');
  });
});

/* ================= appendEntry ================= */

describe('appendEntry', () => {
  const now = 1_800_000_000_000;
  const entry = (message: string, scope = 'model.generate'): Omit<LogEntry, 't'> => ({
    scope,
    message,
  });

  it('新的在前，且不修改入参数组', () => {
    const prev: LogEntry[] = [{ t: now - 10_000, scope: 'model.generate', message: '旧' }];
    const next = appendEntry(prev, entry('新'), now);
    expect(next).not.toBe(prev);
    expect(prev).toHaveLength(1); // 原数组没被改
    expect(next).toHaveLength(2);
    expect(next[0]!.message).toBe('新');
    expect(next[0]!.t).toBe(now);
    expect(next[1]!.message).toBe('旧');
  });

  it('60s 内同 scope + message 去重（返回原数组）', () => {
    const first = appendEntry([], entry('Error: boom'), now);
    const again = appendEntry(first, entry('Error: boom'), now + 1000);
    expect(again).toBe(first);
    expect(again).toHaveLength(1);
  });

  it('同 scope 但 message 不同、或 scope 不同、或超过 60s 都可再次记录', () => {
    const first = appendEntry([], entry('Error: boom'), now);
    expect(appendEntry(first, entry('Error: boom2'), now + 1000)).toHaveLength(2);
    expect(appendEntry(first, entry('Error: boom', 'persist.local'), now + 1000)).toHaveLength(2);
    expect(appendEntry(first, entry('Error: boom'), now + LOG_DEDUPE_MS)).toHaveLength(2);
  });

  it('上限 100 条（新的最多）', () => {
    let list: LogEntry[] = [];
    for (let i = 0; i < LOG_MAX_ENTRIES + 30; i++) {
      list = appendEntry(list, entry(`m${i}`), now + i);
    }
    expect(list).toHaveLength(LOG_MAX_ENTRIES);
    expect(list[0]!.message).toBe(`m${LOG_MAX_ENTRIES + 29}`);
    expect(list.some((e) => e.message === 'm0')).toBe(false);
  });

  it('写入前脱敏 + 截断', () => {
    const next = appendEntry(
      [],
      { scope: 'a', message: 'z'.repeat(600) + ' api_key=secret', detail: 'Bearer tok123456' },
      now,
    );
    expect(next[0]!.message.length).toBe(LOG_MESSAGE_MAX);
    expect(next[0]!.message).not.toContain('secret');
    expect(next[0]!.detail).toBe('Bearer [已脱敏]');
  });
});

/* ================= formatLogText ================= */

describe('formatLogText / formatLogTime', () => {
  it('时间格式为本地时间 YYYY-MM-DD HH:mm:ss', () => {
    const t = new Date(2026, 11, 17, 16, 32, 5).getTime();
    expect(formatLogTime(t)).toBe('2026-12-17 16:32:05');
    expect(formatLogTime(new Date(2026, 0, 2, 3, 4, 5).getTime())).toBe('2026-01-02 03:04:05');
  });

  it('单条形如 `时间 [scope] message`，detail 下一行缩进', () => {
    const t = new Date(2026, 11, 17, 16, 32, 5).getTime();
    expect(formatLogText([])).toBe('');
    expect(formatLogText([{ t, scope: 'model.fetch', message: 'Error: boom' }])).toBe(
      '2026-12-17 16:32:05 [model.fetch] Error: boom',
    );
    const text = formatLogText([
      { t, scope: 'model.generate', message: 'Error: boom', detail: 'Error: boom\n  at foo.ts:1:1' },
    ]);
    expect(text).toBe(
      '2026-12-17 16:32:05 [model.generate] Error: boom\n' +
        '  Error: boom\n' +
        '    at foo.ts:1:1',
    );
  });
});

/* ================= 运行时 API ================= */

function withMemoryStorage(): { store: Record<string, string>; restore: () => void } {
  const store: Record<string, string> = {};
  const fake = {
    getItem: (k: string): string | null => (k in store ? store[k]! : null),
    setItem: (k: string, v: string): void => {
      store[k] = String(v);
    },
    removeItem: (k: string): void => {
      delete store[k];
    },
  };
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: fake as unknown as Storage,
    configurable: true,
    writable: true,
  });
  return {
    store,
    restore: (): void => {
      if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    },
  };
}

describe('运行时 API（无 localStorage：退化为纯内存）', () => {
  beforeEach(() => {
    clearErrorLog();
  });
  afterEach(() => {
    clearErrorLog();
  });

  it('无 localStorage 时也能记录、读取、清空（不抛）', () => {
    const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    delete (globalThis as { localStorage?: unknown }).localStorage;
    try {
      recordMessage('model.fetch', 'Error: failed');
      expect(getErrorLog()).toHaveLength(1);
      expect(getErrorLogText()).toContain('Error: failed');
      clearErrorLog();
      expect(getErrorLog()).toHaveLength(0);
      expect(getErrorLogText()).toBe('');
    } finally {
      if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
    }
  });

  it('recordError：Error 取 `${name}: ${message}` + stack', () => {
    const err = new Error('模型返回为空');
    recordError('model.generate', err, 'drawer:改写');
    const list = getErrorLog();
    expect(list).toHaveLength(1);
    expect(list[0]!.scope).toBe('model.generate');
    expect(list[0]!.message).toBe('Error: 模型返回为空');
    expect(list[0]!.detail).toContain('Error: 模型返回为空'); // stack 首行
    expect(list[0]!.detail).toContain('drawer:改写'); // extra 拼进 detail
    expect(typeof list[0]!.t).toBe('number');
  });

  it('recordError：非 Error 取 String(err)', () => {
    recordError('model.fetch', 'plain failure');
    expect(getErrorLog()[0]!.message).toBe('plain failure');
    recordError('model.fetch', { plain: 1 });
    expect(getErrorLog()[0]!.message).toBe('[object Object]');
  });

  it('无 localStorage 时重复 initErrorLog 不清空已记录的内存条目', () => {
    // 场景：main.js 与 app.js 启动各调一次 initErrorLog；无存储时内存是唯一真源，
    // 第二次调用不能把 boot 期（如 desktop.bootstrap）已记录的条目清掉。
    recordMessage('desktop.bootstrap', 'Error: boot failed');
    expect(getErrorLog()).toHaveLength(1);
    initErrorLog();
    initErrorLog();
    expect(getErrorLog()).toHaveLength(1);
    expect(getErrorLog()[0]!.scope).toBe('desktop.bootstrap');
    expect(getErrorLog()[0]!.message).toBe('Error: boot failed');
  });

  it('AbortError 不入库', () => {
    const err = new Error('aborted');
    err.name = 'AbortError';
    recordError('model.generate', err, 'ghost');
    expect(getErrorLog()).toHaveLength(0);
  });

  it('recordMessage 写入，同一文案 60s 内去重', () => {
    recordMessage('persist.local', 'QuotaExceededError: 配额满了', 'localStorage');
    recordMessage('persist.local', 'QuotaExceededError: 配额满了', 'localStorage');
    expect(getErrorLog()).toHaveLength(1);
    expect(getErrorLog()[0]!.detail).toBe('localStorage');
  });

  it('记录进日志的文案同样脱敏', () => {
    recordMessage('model.fetch', 'GET http://127.0.0.1:18900/v1/models?key=abc123 失败', 'Bearer tok123456');
    const list = getErrorLog();
    expect(list[0]!.message).not.toContain('abc123');
    expect(list[0]!.message).toContain('[已脱敏]');
    expect(list[0]!.detail).toBe('Bearer [已脱敏]');
  });
});

describe('运行时 API（有 localStorage：持久化 / 载入 / 清空）', () => {
  afterEach(() => {
    clearErrorLog();
  });

  it('写入后落 localStorage，clearErrorLog 后键被移除', () => {
    const mem = withMemoryStorage();
    try {
      clearErrorLog();
      recordMessage('persist.local', 'QuotaExceededError: 配额满了');
      const raw = mem.store[ERROR_LOG_KEY];
      expect(typeof raw).toBe('string');
      const stored = JSON.parse(raw!) as LogEntry[];
      expect(stored).toHaveLength(1);
      expect(stored[0]!.scope).toBe('persist.local');
      expect(stored[0]!.message).toBe('QuotaExceededError: 配额满了');

      clearErrorLog();
      expect(mem.store[ERROR_LOG_KEY]).toBeUndefined();
      expect(getErrorLog()).toHaveLength(0);
    } finally {
      mem.restore();
    }
  });

  it('initErrorLog 从 localStorage 载入并裁剪，把规范值写回', () => {
    const mem = withMemoryStorage();
    try {
      const now = Date.now();
      // 假密钥拆开拼接：避免仓库密钥扫描误报
      const fakeSk = 'sk-' + 'abcdefgh12345678';
      mem.store[ERROR_LOG_KEY] = JSON.stringify([
        { t: now - 8 * DAY, scope: 'old', message: '太老了' },
        'junk',
        {
          t: now - 5_000,
          scope: 'model.fetch',
          message: 'Error: failed',
          detail: 'stack with ' + fakeSk,
        },
      ]);
      initErrorLog();
      const list = getErrorLog();
      expect(list).toHaveLength(1);
      expect(list[0]!.scope).toBe('model.fetch');
      expect(list[0]!.message).toBe('Error: failed');
      expect(list[0]!.detail).toContain('[已脱敏]');
      expect(list[0]!.detail).not.toContain(fakeSk);
      // 裁剪过 → 写回规范内容
      const written = JSON.parse(mem.store[ERROR_LOG_KEY]!) as LogEntry[];
      expect(written).toHaveLength(1);
      expect(written[0]!.scope).toBe('model.fetch');
    } finally {
      mem.restore();
    }
  });

  it('localStorage 抛错时静默降级（不把主流程弄挂）', () => {
    const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const throwing = {
      getItem: (): string | null => {
        throw new Error('SecurityError');
      },
      setItem: (): void => {
        throw new Error('QuotaExceededError');
      },
      removeItem: (): void => {
        throw new Error('SecurityError');
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: throwing as unknown as Storage,
      configurable: true,
      writable: true,
    });
    try {
      expect(() => recordMessage('model.fetch', 'Error: storage broken')).not.toThrow();
      expect(getErrorLog()).toHaveLength(1);
      expect(() => clearErrorLog()).not.toThrow();
    } finally {
      if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});
