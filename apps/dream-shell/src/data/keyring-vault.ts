/**
 * 桌面端（Electron）系统钥匙串实现（SecretVaultPort）：macOS 钥匙串 / Windows 凭据管理器。
 *
 * 通道：`window.novel.secret.*`（preload 白名单 → 主进程 electron/secrets.ts）：
 * - set(providerId, secret) / get(providerId) / has(providerId) / delete(providerId)
 * 服务名固定为 com.ainovelstudio.desktop，账户为 provider:<providerId>（命名与文档用途）。
 *
 * 安全边界：
 * - 密钥只经命令参数 / 返回值传递，不写 localStorage / SQLite / 错误日志，也不进入任何提示文案；
 * - 所有失败统一包装为「系统钥匙串访问失败（动作）：原因」，若底层信息意外带出密钥则先脱敏；
 * - 空白 providerId / 密钥与 MemoryVault 行为一致：直接忽略（读取返回 null / false）；
 * - 非法 providerId（不匹配 `^[a-z][a-z0-9_-]{0,31}$`）与超长密钥（> 4096 字符）**在渲染侧就抛错、
 *   不发任何 IPC 调用**（纵深校验：主进程会再校验一遍）。
 */

import type { SecretVaultPort } from './secret-vault.js';
import { getNovelBridge } from './runtime-env.js';

/** 便于单测注入的最小 invoke 形状（命令串沿用旧名：secret_set / secret_get / secret_has / secret_delete）。 */
export type VaultInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/** providerId 规则：小写字母开头，仅小写字母 / 数字 / `_` / `-`，最长 32 位（与主进程一致）。 */
const PROVIDER_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
/** 密钥字符数上限（与主进程一致）。 */
const MAX_SECRET_CHARS = 4096;

const ID_FORMAT_ERROR =
  'provider id 格式不合法：需以小写字母开头，仅含小写字母 / 数字 / _ / -，最长 32 位';

/** 默认实现：把旧命令串映射到 preload 的 `window.novel.secret.*`（参数形状不变）。 */
const defaultInvoke: VaultInvoke = async <T>(cmd: string, args?: Record<string, unknown>) => {
  const bridge = getNovelBridge();
  if (!bridge) throw new Error('系统钥匙串访问失败：桌面运行时不可用');
  const providerId = typeof args?.providerId === 'string' ? args.providerId : '';
  switch (cmd) {
    case 'secret_set': {
      const secret = typeof args?.secret === 'string' ? args.secret : '';
      return (await bridge.secret.set(providerId, secret)) as T;
    }
    case 'secret_get':
      return (await bridge.secret.get(providerId)) as T;
    case 'secret_has':
      return (await bridge.secret.has(providerId)) as T;
    case 'secret_delete':
      return (await bridge.secret.delete(providerId)) as T;
    default:
      throw new Error(`未知钥匙串命令：${cmd}`);
  }
};

function cleanId(providerId: string): string {
  return typeof providerId === 'string' ? providerId.trim() : '';
}

function cleanSecret(secret: string): string {
  return typeof secret === 'string' ? secret.trim() : '';
}

/** 非空 id 必须是合法 providerId；空白 id 交由调用方按「忽略」处理。 */
function assertValidId(id: string): void {
  if (!id) return;
  if (id.length > 32 || !PROVIDER_ID_RE.test(id)) throw new Error(ID_FORMAT_ERROR);
}

function rawMessage(err: unknown): string {
  if (err instanceof Error) return err.message.trim() || '未知错误';
  if (typeof err === 'string') return err.trim() || '未知错误';
  return '未知错误';
}

/** 包装为不含密钥的错误；主进程已带「系统钥匙串」前缀时原样透传（仍做脱敏）。 */
function describeVaultError(action: string, err: unknown, secret?: string): Error {
  let detail = rawMessage(err);
  const hidden = typeof secret === 'string' ? secret.trim() : '';
  if (hidden && detail.includes(hidden)) detail = detail.split(hidden).join('[已脱敏]');
  if (detail.startsWith('系统钥匙串')) return new Error(detail);
  return new Error(`系统钥匙串访问失败（${action}）：${detail}`);
}

export class KeyringVault implements SecretVaultPort {
  private readonly call: VaultInvoke;

  constructor(invokeFn: VaultInvoke = defaultInvoke) {
    this.call = invokeFn;
  }

  async saveSecret(providerId: string, secret: string): Promise<void> {
    const id = cleanId(providerId);
    const value = cleanSecret(secret);
    if (!id || !value) return;
    assertValidId(id);
    if (Array.from(value).length > MAX_SECRET_CHARS) {
      throw new Error(`密钥过长（上限 ${MAX_SECRET_CHARS} 字符）`);
    }
    try {
      await this.call('secret_set', { providerId: id, secret: value });
    } catch (err) {
      throw describeVaultError('写入', err, value);
    }
  }

  async hasSecret(providerId: string): Promise<boolean> {
    const id = cleanId(providerId);
    if (!id) return false;
    assertValidId(id);
    try {
      return Boolean(await this.call<boolean>('secret_has', { providerId: id }));
    } catch (err) {
      throw describeVaultError('检查', err);
    }
  }

  async getSecret(providerId: string): Promise<string | null> {
    const id = cleanId(providerId);
    if (!id) return null;
    assertValidId(id);
    try {
      const value = await this.call<string | null>('secret_get', { providerId: id });
      if (typeof value !== 'string') return null;
      const trimmed = value.trim();
      return trimmed ? trimmed : null;
    } catch (err) {
      throw describeVaultError('读取', err);
    }
  }

  async deleteSecret(providerId: string): Promise<void> {
    const id = cleanId(providerId);
    if (!id) return;
    assertValidId(id);
    try {
      await this.call('secret_delete', { providerId: id });
    } catch (err) {
      throw describeVaultError('删除', err);
    }
  }
}