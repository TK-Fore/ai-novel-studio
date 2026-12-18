import { describe, expect, it } from 'vitest';
import {
  SecretRevisions,
  createKeyedQueue,
  decideHydrate,
  decideSaveVaultOp,
} from '../data/secret-sync.js';

describe('secret-sync · SecretRevisions（水合版本号）', () => {
  it('未 bump 过为 0，bump 逐次 +1，不同 providerId 互不影响', () => {
    const revs = new SecretRevisions();
    expect(revs.current('acme')).toBe(0);
    expect(revs.bump('acme')).toBe(1);
    expect(revs.bump('acme')).toBe(2);
    expect(revs.current('acme')).toBe(2);
    expect(revs.current('beta')).toBe(0);
  });
});

describe('secret-sync · decideHydrate（水合结果能否落进会话缓存）', () => {
  const base = {
    capturedRev: 0,
    currentRev: 0,
    exists: true,
    protocol: 'openai-chat',
    value: '  stored-value  ',
  };

  it('版本未变、提供商仍在且非本机 Ollama → apply，并裁掉首尾空白', () => {
    expect(decideHydrate(base)).toEqual({ action: 'apply', value: 'stored-value' });
  });

  it('版本已变（期间保存了新密钥 / 清除 / 删除 / 改协议）→ 丢弃 stale，旧值绝不顶掉新值', () => {
    expect(decideHydrate({ ...base, currentRev: 1 })).toEqual({ action: 'discard', reason: 'stale' });
    // stale 优先于其它原因
    expect(decideHydrate({ ...base, currentRev: 2, exists: false })).toEqual({
      action: 'discard',
      reason: 'stale',
    });
  });

  it('提供商已被删除 → 丢弃 missing', () => {
    expect(decideHydrate({ ...base, exists: false, protocol: '' })).toEqual({
      action: 'discard',
      reason: 'missing',
    });
  });

  it('协议已改成本机 Ollama → 丢弃 local', () => {
    expect(decideHydrate({ ...base, protocol: 'ollama-native' })).toEqual({
      action: 'discard',
      reason: 'local',
    });
  });

  it('钥匙串无值 / 空白 → 丢弃 empty', () => {
    for (const value of [null, '', '   ']) {
      expect(decideHydrate({ ...base, value })).toEqual({ action: 'discard', reason: 'empty' });
    }
  });
});

describe('secret-sync · decideSaveVaultOp（保存时对钥匙串的动作）', () => {
  const local = 'ollama-native';
  const openai = 'openai-chat';
  /** 保存前后协议相同的基线输入（未填密钥、无缓存 / 钥匙串记录）。 */
  const sameProtocol = (protocol: string) => ({
    nextProtocol: protocol,
    prevProtocol: protocol,
    freshKey: '',
    hadMemoryKey: false,
    wasInKeychain: false,
  });

  it('非本机协议：填了新密钥 → set；留空 → none（绝不覆盖为空）', () => {
    expect(
      decideSaveVaultOp({ ...sameProtocol(openai), freshKey: 'new-value' }),
    ).toEqual({ action: 'set', value: 'new-value' });
    expect(decideSaveVaultOp({ ...sameProtocol(openai), freshKey: '' })).toEqual({ action: 'none' });
  });

  it('本机 Ollama：绝不写钥匙串；新建 → none（即使表单残留密钥文本）', () => {
    expect(decideSaveVaultOp({ ...sameProtocol(local), prevProtocol: null })).toEqual({ action: 'none' });
    expect(decideSaveVaultOp({ ...sameProtocol(local), prevProtocol: null, freshKey: 'leftover' })).toEqual({
      action: 'none',
    });
  });

  it('从其它协议改成本机 Ollama 保存 → delete（清掉此前保存的旧条目）', () => {
    expect(decideSaveVaultOp({ ...sameProtocol(local), nextProtocol: local, prevProtocol: openai })).toEqual({
      action: 'delete',
    });
    // 即使没填密钥、会话里也没有，也删一次（后端幂等）
    expect(
      decideSaveVaultOp({
        nextProtocol: local,
        prevProtocol: 'anthropic-messages',
        freshKey: '',
        hadMemoryKey: false,
        wasInKeychain: false,
      }),
    ).toEqual({ action: 'delete' });
  });

  it('本机 Ollama → 本机 Ollama：无密钥残留则 none，有残留则 delete', () => {
    expect(decideSaveVaultOp(sameProtocol(local))).toEqual({ action: 'none' });
    expect(decideSaveVaultOp({ ...sameProtocol(local), hadMemoryKey: true })).toEqual({ action: 'delete' });
    expect(decideSaveVaultOp({ ...sameProtocol(local), wasInKeychain: true })).toEqual({ action: 'delete' });
  });
});

describe('secret-sync · createKeyedQueue（按 providerId 串行化写操作）', () => {
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));

  it('同一 id 的写操作严格按提交顺序执行（先保存后清除不会乱序完成）', async () => {
    const queue = createKeyedQueue();
    const order: string[] = [];
    const first = queue.run('acme', async () => {
      order.push('set:start');
      await tick();
      order.push('set:end');
    });
    const second = queue.run('acme', async () => {
      order.push('delete:start');
      order.push('delete:end');
    });
    await Promise.all([first, second]);
    expect(order).toEqual(['set:start', 'set:end', 'delete:start', 'delete:end']);
  });

  it('不同 id 互不阻塞（快任务不必等慢任务）', async () => {
    const queue = createKeyedQueue();
    const order: string[] = [];
    let releaseSlow: () => void = () => undefined;
    const slow = queue.run('acme', () => new Promise<void>((r) => (releaseSlow = r)));
    const fast = queue.run('beta', async () => {
      order.push('beta-done');
    });
    await fast;
    expect(order).toEqual(['beta-done']);
    releaseSlow();
    await slow;
  });

  it('任务抛错不阻断同 id 的后续任务，且 run 返回的 Promise 以 resolve 结束', async () => {
    const queue = createKeyedQueue();
    const order: string[] = [];
    await queue.run('acme', async () => {
      order.push('boom');
      throw new Error('vault failed');
    });
    await queue.run('acme', async () => {
      order.push('after');
    });
    expect(order).toEqual(['boom', 'after']);
  });

  it('同一 id 任务全部完成后队列清空（再次提交立即执行）', async () => {
    const queue = createKeyedQueue();
    const order: string[] = [];
    await queue.run('acme', async () => {
      order.push('one');
    });
    await tick();
    await queue.run('acme', async () => {
      order.push('two');
    });
    expect(order).toEqual(['one', 'two']);
  });
});
