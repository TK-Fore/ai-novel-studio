/**
 * electron/secrets.test.ts —— 对齐旧 `secrets.rs` 的 11 条（其中第 11 条由基线的
 * `keyring_error_display_is_safe` merge 而来：错误文案安全性）。
 *
 * 顶层 `it('…')`，名字与 rustMapping.vitestId 逐字一致。
 * 后端用 FakeSafeStorage（内存 Map，可注入失败），不触碰系统钥匙串、不写用户目录；
 * 假密钥故意拆开拼、低熵，避免触发仓库 scan-secrets 的熵规则。
 */

import { expect, it } from 'vitest';
import {
  MAX_PROVIDER_ID_LEN,
  MAX_SECRET_CHARS,
  SecretStore,
  SERVICE,
  accountFor,
  type SecretBackend,
} from './secrets.js';

/** 拆开写，避免触发密钥形态扫描。 */
const FAKE = ['unit', 'test', 'secret', '0001'].join('-');

class FakeSafeStorageBackend implements SecretBackend {
  readonly items = new Map<string, string>();
  private failWith: string | null = null;

  static failing(message: string): FakeSafeStorageBackend {
    const b = new FakeSafeStorageBackend();
    b.failWith = message;
    return b;
  }

  set(account: string, secret: string): void {
    this.guard();
    this.items.set(account, secret);
  }

  get(account: string): string | null {
    this.guard();
    return this.items.get(account) ?? null;
  }

  delete(account: string): void {
    this.guard();
    this.items.delete(account);
  }

  private guard(): void {
    if (this.failWith !== null) throw new Error(this.failWith);
  }
}

it('service 名与 account 形状（provider:<id>，id 去空白）', () => {
  expect(SERVICE).toBe('com.ainovelstudio.desktop');
  expect(accountFor('acme')).toBe('provider:acme');
  expect(accountFor('  acme  ')).toBe('provider:acme');
});

it('空 id 被拒绝（set/get/has/delete）', () => {
  const store = new SecretStore(new FakeSafeStorageBackend());
  for (const bad of ['', '   ', '\t\n']) {
    expect(() => store.set(bad, 'value')).toThrow('provider id 不能为空');
    expect(() => store.get(bad)).toThrow('provider id 不能为空');
    expect(() => store.has(bad)).toThrow('provider id 不能为空');
    expect(() => store.delete(bad)).toThrow('provider id 不能为空');
  }
  expect(store.get('real')).toBeNull();
});

it('非法 id 被拒绝（大写/数字开头/连字符开头/空格/斜杠/控制字符/中文/超长），32 位边界合法', () => {
  const store = new SecretStore(new FakeSafeStorageBackend());
  const tooLong = 'a'.repeat(MAX_PROVIDER_ID_LEN + 1);
  const badIds = [
    'Acme',
    '1acme',
    '-acme',
    '_acme',
    'ac me',
    'ac\tme',
    'acme/evil',
    'acme\u0007',
    '中文',
    tooLong,
  ];
  for (const bad of badIds) {
    let err = '';
    try {
      store.set(bad, 'value');
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    expect(err, `非法 id 应被拒绝: ${JSON.stringify(bad)}`).toContain('provider id');
    expect(() => store.get(bad)).toThrow();
    expect(() => store.has(bad)).toThrow();
    expect(() => store.delete(bad)).toThrow();
  }
  // 上限 32 位合法
  const ok32 = 'a'.repeat(MAX_PROVIDER_ID_LEN);
  store.set(ok32, 'value');
  expect(store.get(ok32)).toBe('value');
});

it('合法 id 形状可往返', () => {
  const store = new SecretStore(new FakeSafeStorageBackend());
  for (const id of ['a', 'deepseek', 'acme-gateway_2', 'a-b_c-09']) {
    store.set(id, 'value');
    expect(store.get(id), `id=${id}`).toBe('value');
    store.delete(id);
    expect(store.has(id)).toBe(false);
  }
});

it('超长密钥被拒绝且报文不含密钥片段（上限 4096）', () => {
  const store = new SecretStore(new FakeSafeStorageBackend());
  const secret = 'x'.repeat(MAX_SECRET_CHARS + 1);
  let err = '';
  try {
    store.set('acme', secret);
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }
  expect(err).toBe(`密钥过长（上限 ${MAX_SECRET_CHARS} 字符）`);
  expect(err).not.toContain(secret);
  expect(err).not.toContain('xxxxxxxx');
  expect(store.has('acme')).toBe(false);
  expect(store.get('acme')).toBeNull();

  // 恰好上限可写入并读回
  const atLimit = 'y'.repeat(MAX_SECRET_CHARS);
  store.set('acme', atLimit);
  expect(store.get('acme')).toBe(atLimit);

  // 非法 id + 超长密钥：优先报 id 问题，且错误不含密钥
  let err2 = '';
  try {
    store.set('Bad', secret);
  } catch (e) {
    err2 = e instanceof Error ? e.message : String(e);
  }
  expect(err2).toContain('provider id');
  expect(err2).not.toContain(secret);
});

it('空/纯空白密钥被拒绝且不写入', () => {
  const store = new SecretStore(new FakeSafeStorageBackend());
  for (const bad of ['', '   ', '\t\n']) {
    expect(() => store.set('acme', bad)).toThrow('密钥不能为空');
  }
  expect(store.has('acme')).toBe(false);
  expect(store.get('acme')).toBeNull();
});

it('缺失条目为 null 且 delete 幂等', () => {
  const store = new SecretStore(new FakeSafeStorageBackend());
  expect(store.get('ghost')).toBeNull();
  expect(store.has('ghost')).toBe(false);
  // 删除不存在的条目视为成功（幂等）
  expect(() => store.delete('ghost')).not.toThrow();
  expect(() => store.delete('ghost')).not.toThrow();
});

it('set/get/has/覆盖/delete 往返（后端用 FakeSafeStorage）', () => {
  const backend = new FakeSafeStorageBackend();
  const store = new SecretStore(backend);
  store.set('acme', 'first-value');
  expect(store.has('acme')).toBe(true);
  expect(store.get('acme')).toBe('first-value');

  // 覆盖写
  store.set('acme', 'second-value');
  expect(store.get('acme')).toBe('second-value');

  // 不同 provider 互不影响
  store.set('beta', 'beta-value');
  expect(store.get('beta')).toBe('beta-value');

  store.delete('acme');
  expect(store.has('acme')).toBe(false);
  expect(store.get('acme')).toBeNull();
  expect(store.get('beta')).toBe('beta-value');

  // 后端里存的就是规范化后的 account
  expect([...backend.items.keys()]).toEqual(['provider:beta']);
});

it('写入时 trim 密钥与 id', () => {
  const store = new SecretStore(new FakeSafeStorageBackend());
  store.set('  acme  ', `  ${FAKE}  `);
  expect(store.get('acme')).toBe(FAKE);
  // 落库的 account 为规范化后的 provider:<id>
  expect(store.get(' acme')).toBe(FAKE);
});

it('后端错误被包装且不含密钥（FakeSafeStorage 可注入失败）', () => {
  const store = new SecretStore(FakeSafeStorageBackend.failing('钥匙串被锁定'));
  const e1 = (() => {
    try {
      store.set('acme', FAKE);
      return '';
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  })();
  expect(e1).toContain('系统钥匙串访问失败');
  expect(e1).toContain('写入');
  expect(e1).not.toContain(FAKE);

  let e2 = '';
  try {
    store.get('acme');
  } catch (e) {
    e2 = e instanceof Error ? e.message : String(e);
  }
  expect(e2).toContain('系统钥匙串访问失败（读取）');
  expect(e2).not.toContain(FAKE);

  let e3 = '';
  try {
    store.delete('acme');
  } catch (e) {
    e3 = e instanceof Error ? e.message : String(e);
  }
  expect(e3).toContain('系统钥匙串访问失败（删除）');
  expect(e3).not.toContain(FAKE);

  expect(() => store.has('acme')).toThrow('系统钥匙串访问失败');
});

it('后端错误摘要可读且不含密码', () => {
  // 底层错误只给平台摘要时，文案仍可读（指出动作 + 摘要），且绝不包含密码
  const store = new SecretStore(FakeSafeStorageBackend.failing('No matching entry'));
  let msg = '';
  try {
    store.get('acme');
  } catch (e) {
    msg = e instanceof Error ? e.message : String(e);
  }
  expect(msg).toContain('系统钥匙串访问失败（读取）');
  expect(msg).toContain('No matching entry');
  expect(msg).not.toContain(FAKE);

  // 底层信息意外夹带密钥原文时，先脱敏再抛出
  const leaky = new SecretStore(FakeSafeStorageBackend.failing(`写入失败：value=${FAKE} 被拒绝`));
  let leaked = '';
  try {
    leaky.set('acme', FAKE);
  } catch (e) {
    leaked = e instanceof Error ? e.message : String(e);
  }
  expect(leaked).toContain('系统钥匙串访问失败（写入）：');
  expect(leaked).toContain('[已脱敏]');
  expect(leaked).not.toContain(FAKE);

  // 后端已带「系统钥匙串」前缀时原样透传，不二次包装
  const prefixed = new SecretStore(FakeSafeStorageBackend.failing('系统钥匙串访问失败（写入）：目标被锁定'));
  let passThrough = '';
  try {
    prefixed.set('acme', FAKE);
  } catch (e) {
    passThrough = e instanceof Error ? e.message : String(e);
  }
  expect(passThrough).toBe('系统钥匙串访问失败（写入）：目标被锁定');
});