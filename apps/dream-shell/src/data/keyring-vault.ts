/**
 * 桌面端（Tauri 2）系统钥匙串实现（SecretVaultPort）：macOS 钥匙串 / Windows 凭据管理器。
 *
 * 对应 Rust 命令（apps/dream-shell/src-tauri/src/secrets.rs + lib.rs）：
 * - secret_set(providerId, secret) / secret_get(providerId) /
 *   secret_has(providerId) / secret_delete(providerId)
 * 服务名固定为 com.ainovelstudio.desktop，账户为 provider:<providerId>。
 *
 * 安全边界：
 * - 密钥只经命令参数 / 返回值传递，不写 localStorage / SQLite / 错误日志，也不进入任何提示文案；
 * - 所有失败统一包装为「系统钥匙串访问失败（动作）：原因」，若底层信息意外带出密钥则先脱敏；
 * - 空白 providerId / 密钥与 MemoryVault 行为一致：直接忽略（读取返回 null / false）。
 */

import { invoke } from '@tauri-apps/api/core';
import type { SecretVaultPort } from './secret-vault.js';

/** 便于单测注入的最小 invoke 形状。 */
export type VaultInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

const defaultInvoke: VaultInvoke = <T>(cmd: string, args?: Record<string, unknown>) =>
  invoke<T>(cmd, args);

function cleanId(providerId: string): string {
  return typeof providerId === 'string' ? providerId.trim() : '';
}

function cleanSecret(secret: string): string {
  return typeof secret === 'string' ? secret.trim() : '';
}

function rawMessage(err: unknown): string {
  if (err instanceof Error) return err.message.trim() || '未知错误';
  if (typeof err === 'string') return err.trim() || '未知错误';
  return '未知错误';
}

/** 包装为不含密钥的错误；Rust 侧已带「系统钥匙串」前缀时原样透传（仍做脱敏）。 */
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
    try {
      await this.call('secret_set', { providerId: id, secret: value });
    } catch (err) {
      throw describeVaultError('写入', err, value);
    }
  }

  async hasSecret(providerId: string): Promise<boolean> {
    const id = cleanId(providerId);
    if (!id) return false;
    try {
      return Boolean(await this.call<boolean>('secret_has', { providerId: id }));
    } catch (err) {
      throw describeVaultError('检查', err);
    }
  }

  async getSecret(providerId: string): Promise<string | null> {
    const id = cleanId(providerId);
    if (!id) return null;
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
    try {
      await this.call('secret_delete', { providerId: id });
    } catch (err) {
      throw describeVaultError('删除', err);
    }
  }
}
