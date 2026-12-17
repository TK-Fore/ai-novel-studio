import { describe, it, expect, afterEach } from 'vitest';
import {
  LOOPBACK_NO_PROXY,
  DIRECT_PROXY_URL,
  loopbackProxy,
  readRequestUrl,
  withLoopbackProxy,
} from '../data/desktop-fetch-proxy.js';

const LOOPBACK_TARGETS = [
  'http://127.0.0.1:18900/v1/models',
  'http://127.0.0.1:11434/api/tags',
  'http://localhost:11434/v1/chat/completions',
  'http://[::1]:11434/v1/models',
  'http://127.1.2.3:8080/v1/models',
  'https://127.0.0.1:8443/v1/models',
];

describe('loopbackProxy', () => {
  it('本机目标注入 proxy，且 noProxy 覆盖 127.0.0.1 / localhost', () => {
    for (const target of LOOPBACK_TARGETS) {
      const proxy = loopbackProxy(target);
      expect(proxy, target).not.toBeNull();
      expect(proxy!.all.url).toBe(DIRECT_PROXY_URL);
      expect(proxy!.all.noProxy).toBe(LOOPBACK_NO_PROXY);
      expect(proxy!.all.noProxy).toContain('127.0.0.1');
      expect(proxy!.all.noProxy).toContain('localhost');
    }
  });

  it('非本机目标返回 null（保留系统 / 环境代理行为）', () => {
    const remote = [
      'https://api.openai.com/v1/models',
      'https://api.deepseek.com/v1/models',
      'http://localhost.evil.com/v1/models',
      'http://192.168.1.10:8080/v1/models',
      'http://0.0.0.0:18900/v1/models',
    ];
    for (const target of remote) {
      expect(loopbackProxy(target), target).toBeNull();
    }
  });

  it('相对路径 / 空串 / 非 http(s) 一律判非本机', () => {
    for (const target of ['', '   ', '/v1/models', 'v1/models', 'file:///tmp/x', 'ws://127.0.0.1:18900']) {
      expect(loopbackProxy(target), target).toBeNull();
    }
  });
});

describe('readRequestUrl', () => {
  afterEach(() => {
    delete (globalThis as { location?: unknown }).location;
  });

  it('string / URL / Request 都能读出绝对地址', () => {
    const url = 'http://127.0.0.1:18900/v1/models';
    expect(readRequestUrl(url)).toBe(url);
    expect(readRequestUrl(new URL(url))).toBe(url);
    expect(readRequestUrl(new Request(url))).toBe(url);
    expect(readRequestUrl(new Request('http://localhost:11434/api/tags'))).toBe(
      'http://localhost:11434/api/tags',
    );
  });

  it('相对地址用 globalThis.location.href 补全，没有 location 时返回空串', () => {
    expect(readRequestUrl('/v1/models')).toBe('');
    (globalThis as { location?: { href: string } }).location = { href: 'http://localhost:5173/app' };
    expect(readRequestUrl('/v1/models')).toBe('http://localhost:5173/v1/models');
    expect(readRequestUrl('v1/models')).toBe('http://localhost:5173/v1/models');
  });

  it('取不到地址的输入返回空串', () => {
    expect(readRequestUrl('')).toBe('');
    expect(readRequestUrl(null)).toBe('');
    expect(readRequestUrl(undefined)).toBe('');
    expect(readRequestUrl(42)).toBe('');
    expect(readRequestUrl({})).toBe('');
  });
});

describe('withLoopbackProxy', () => {
  it('loopback 目标注入 proxy，且不改动传入的 init 原对象', () => {
    const init = { method: 'POST', headers: { 'content-type': 'application/json' } };
    const snapshot = JSON.stringify(init);
    const res = withLoopbackProxy('http://127.0.0.1:18900/v1/models', init);

    expect(res.proxied).toBe(true);
    expect(res.init).not.toBe(init); // 浅拷贝，新对象
    expect(JSON.stringify(init)).toBe(snapshot); // 原对象未被污染
    expect('proxy' in init).toBe(false);
    expect(res.init.proxy).toEqual({
      all: { url: DIRECT_PROXY_URL, noProxy: LOOPBACK_NO_PROXY },
    });
    // 其余字段原样带过来
    expect(res.init.method).toBe('POST');
    expect(res.init.headers).toEqual({ 'content-type': 'application/json' });
  });

  it('init 为 undefined 时也能注入（基于空对象）', () => {
    const res = withLoopbackProxy(new URL('http://localhost:11434/api/tags'), undefined);
    expect(res.proxied).toBe(true);
    expect(res.init.proxy).toBeTruthy();
  });

  it('非 loopback 目标不注入 proxy 键（原样返回同一个 init）', () => {
    const init = { method: 'GET', headers: { authorization: 'Bearer x' } };
    const res = withLoopbackProxy('https://api.openai.com/v1/models', init);
    expect(res.proxied).toBe(false);
    expect(res.init).toBe(init);
    expect('proxy' in res.init).toBe(false);
  });

  it('非 loopback 且 init 为 undefined 时返回空对象', () => {
    const res = withLoopbackProxy('https://api.openai.com/v1/models', undefined);
    expect(res.proxied).toBe(false);
    expect(res.init).toEqual({});
  });

  it('相对路径 / 空串不会误注入 proxy', () => {
    expect(withLoopbackProxy('/v1/models', {}).proxied).toBe(false);
    expect(withLoopbackProxy('', {}).proxied).toBe(false);
  });

  it('调用方自带 proxy 时不覆盖', () => {
    const own = { all: { url: 'http://10.0.0.1:7890' } };
    const init = { method: 'GET', proxy: own };
    const res = withLoopbackProxy('http://127.0.0.1:18900/v1/models', init);
    expect(res.proxied).toBe(false);
    expect(res.init).toBe(init);
    expect(res.init.proxy).toBe(own);
  });

  it('init 是不可用值时安全降级（不抛）', () => {
    const res = withLoopbackProxy('http://127.0.0.1:18900/v1/models', 'not-an-init');
    expect(res.proxied).toBe(true);
    expect(res.init.proxy).toBeTruthy();
  });
});
