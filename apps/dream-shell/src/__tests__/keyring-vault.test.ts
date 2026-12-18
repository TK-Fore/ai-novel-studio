import { describe, expect, it } from 'vitest';
import { KeyringVault, type VaultInvoke } from '../data/keyring-vault.js';
import {
  MemoryVault,
  createSecretVault,
  isPersistentVault,
  type SecretVaultPort,
} from '../data/secret-vault.js';

/** 拆开写，避免触发仓库的密钥形态扫描。 */
const FAKE = ['unit', 'test', 'secret', '0001'].join('-');

interface Call {
  cmd: string;
  args?: Record<string, unknown>;
}

function mocked(handler: (cmd: string, args?: Record<string, unknown>) => unknown): {
  calls: Call[];
  invoke: VaultInvoke;
} {
  const calls: Call[] = [];
  const invoke: VaultInvoke = async <T>(cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    return (await handler(cmd, args)) as T;
  };
  return { calls, invoke };
}

describe('KeyringVault · 命令与参数形状', () => {
  it('saveSecret → secret_set，参数为 camelCase 的 providerId / secret，并裁掉首尾空白', async () => {
    const { calls, invoke } = mocked(() => undefined);
    const vault = new KeyringVault(invoke);
    await vault.saveSecret('  acme  ', `  ${FAKE}  `);
    expect(calls).toEqual([{ cmd: 'secret_set', args: { providerId: 'acme', secret: FAKE } }]);
  });

  it('saveSecret 忽略空 id / 空白密钥（与 MemoryVault 一致，不发命令）', async () => {
    const { calls, invoke } = mocked(() => undefined);
    const vault = new KeyringVault(invoke);
    await vault.saveSecret('', FAKE);
    await vault.saveSecret('   ', FAKE);
    await vault.saveSecret('acme', '');
    await vault.saveSecret('acme', '   \t ');
    expect(calls).toHaveLength(0);
  });

  it('getSecret → secret_get；有值返回去空白后的字符串，null / 空白 / 非字符串视为未保存', async () => {
    const results: unknown[] = [`  ${FAKE}  `, null, '   ', 42];
    const { calls, invoke } = mocked(() => results.shift());
    const vault = new KeyringVault(invoke);
    expect(await vault.getSecret('acme')).toBe(FAKE);
    expect(await vault.getSecret('acme')).toBeNull();
    expect(await vault.getSecret('acme')).toBeNull();
    expect(await vault.getSecret('acme')).toBeNull();
    expect(calls.every((c) => c.cmd === 'secret_get' && c.args?.providerId === 'acme')).toBe(true);
  });

  it('getSecret 空 id 直接返回 null 且不发命令', async () => {
    const { calls, invoke } = mocked(() => FAKE);
    const vault = new KeyringVault(invoke);
    expect(await vault.getSecret('  ')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('hasSecret → secret_has；空 id 返回 false 且不发命令', async () => {
    const { calls, invoke } = mocked((cmd) => (cmd === 'secret_has' ? true : false));
    const vault = new KeyringVault(invoke);
    expect(await vault.hasSecret('acme')).toBe(true);
    expect(await vault.hasSecret('')).toBe(false);
    expect(calls).toEqual([{ cmd: 'secret_has', args: { providerId: 'acme' } }]);
  });

  it('hasSecret 把后端返回值转成布尔', async () => {
    const { invoke } = mocked(() => false);
    const vault = new KeyringVault(invoke);
    expect(await vault.hasSecret('acme')).toBe(false);
  });

  it('deleteSecret → secret_delete；空 id 不发命令', async () => {
    const { calls, invoke } = mocked(() => undefined);
    const vault = new KeyringVault(invoke);
    await vault.deleteSecret('  acme  ');
    await vault.deleteSecret('   ');
    expect(calls).toEqual([{ cmd: 'secret_delete', args: { providerId: 'acme' } }]);
  });
});

describe('KeyringVault · 错误包装不泄露密钥', () => {
  it('Error / 字符串拒绝都包装为「系统钥匙串访问失败（动作）：原因」', async () => {
    const vaultErr = new KeyringVault(
      mocked(() => {
        throw new Error('钥匙串被锁定');
      }).invoke,
    );
    await expect(vaultErr.saveSecret('acme', FAKE)).rejects.toThrow(
      '系统钥匙串访问失败（写入）：钥匙串被锁定',
    );

    const vaultStr = new KeyringVault(
      mocked(() => {
        throw '拒绝访问';
      }).invoke,
    );
    await expect(vaultStr.getSecret('acme')).rejects.toThrow('系统钥匙串访问失败（读取）：拒绝访问');

    const vaultUnknown = new KeyringVault(
      mocked(() => {
        throw { code: 1 };
      }).invoke,
    );
    await expect(vaultUnknown.deleteSecret('acme')).rejects.toThrow(
      '系统钥匙串访问失败（删除）：未知错误',
    );

    const vaultHas = new KeyringVault(
      mocked(() => {
        throw new Error('无权限');
      }).invoke,
    );
    await expect(vaultHas.hasSecret('acme')).rejects.toThrow('系统钥匙串访问失败（检查）：无权限');
  });

  it('底层错误信息意外夹带密钥时，先脱敏再抛出', async () => {
    const vault = new KeyringVault(
      mocked(() => {
        throw new Error(`写入失败：value=${FAKE} 被拒绝`);
      }).invoke,
    );
    let message = '';
    try {
      await vault.saveSecret('acme', FAKE);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain('系统钥匙串访问失败（写入）：');
    expect(message).toContain('[已脱敏]');
    expect(message).not.toContain(FAKE);
  });

  it('Rust 侧已带「系统钥匙串」前缀的错误原样透传，不重复加前缀', async () => {
    const vault = new KeyringVault(
      mocked(() => {
        throw new Error('系统钥匙串访问失败（写入）：目标被锁定');
      }).invoke,
    );
    await expect(vault.saveSecret('acme', FAKE)).rejects.toThrow(
      /^系统钥匙串访问失败（写入）：目标被锁定$/,
    );
  });
});

describe('secret-vault 工厂 · 运行时选择', () => {
  it('无 Tauri 运行时（node / 浏览器）→ MemoryVault，非持久化', async () => {
    expect(isPersistentVault()).toBe(false);
    const vault: SecretVaultPort = createSecretVault();
    expect(vault).toBeInstanceOf(MemoryVault);
    await vault.saveSecret('acme', FAKE);
    expect(await vault.hasSecret('acme')).toBe(true);
    expect(await vault.getSecret('acme')).toBe(FAKE);
    await vault.deleteSecret('acme');
    expect(await vault.getSecret('acme')).toBeNull();
  });

  it('存在 __TAURI_INTERNALS__ → KeyringVault，持久化', () => {
    const g = globalThis as { window?: unknown };
    const prev = g.window;
    g.window = { __TAURI_INTERNALS__: {} };
    try {
      expect(isPersistentVault()).toBe(true);
      expect(createSecretVault()).toBeInstanceOf(KeyringVault);
    } finally {
      if (prev === undefined) delete g.window;
      else g.window = prev;
    }
  });

  it('MemoryVault 忽略空白 id / 密钥', async () => {
    const vault = new MemoryVault();
    await vault.saveSecret('  ', FAKE);
    await vault.saveSecret('acme', '   ');
    expect(await vault.hasSecret('acme')).toBe(false);
    expect(await vault.getSecret('acme')).toBeNull();
  });
});
