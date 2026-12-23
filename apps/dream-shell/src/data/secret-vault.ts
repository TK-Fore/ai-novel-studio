/**
 * 密钥保险箱接口（SecretVaultPort）—— 与数据层分离，对齐 Phase4 安全裁决。
 *
 * 核心约束（不可协商）：
 * - 密钥只存在实现内部，绝不写 localStorage / IndexedDB / SQLite，也不进入 ProviderConfig；
 * - 不回显密钥本身：getSecret 仅供启动时水合到会话缓存 / 适配器构造请求头使用，UI 永不展示原值；
 * - 错误文案与错误日志不得包含密钥文本。
 *
 * 实现：
 * - MemoryVault：会话内存（浏览器 / 无系统钥匙串时），刷新页面即清空；
 * - KeyringVault（keyring-vault.ts）：Electron 桌面端系统钥匙串（safeStorage 加密落盘），
 *   跨重启保留，可在设置里清除或于系统钥匙串中手动删除。
 * 由 createSecretVault() 按运行时选择；调用方只依赖 SecretVaultPort。
 */

import { isElectronRuntime } from './runtime-env.js';
import { KeyringVault } from './keyring-vault.js';

export interface SecretVaultPort {
  saveSecret(providerId: string, secret: string): Promise<void>;
  hasSecret(providerId: string): Promise<boolean>;
  getSecret(providerId: string): Promise<string | null>;
  deleteSecret(providerId: string): Promise<void>;
}

/** 当前运行时是否使用持久化保险箱（桌面端 → 系统钥匙串；浏览器 → 会话内存）。 */
export function isPersistentVault(): boolean {
  return isElectronRuntime();
}

/**
 * 按运行时选择实现：Electron 桌面端 → KeyringVault（系统钥匙串 / safeStorage）；
 * 浏览器 / 静态网页 → MemoryVault（会话内存，行为与 v0.1 一致）。
 */
export function createSecretVault(): SecretVaultPort {
  return isPersistentVault() ? new KeyringVault() : new MemoryVault();
}

/**
 * 会话内存实现：密钥仅存在进程内的 Map，刷新页面 / 重启即清空。
 * 不持有任何 storage 引用，从结构上杜绝误落盘。
 */
export class MemoryVault implements SecretVaultPort {
  private readonly secrets = new Map<string, string>();

  async saveSecret(providerId: string, secret: string): Promise<void> {
    const id = typeof providerId === 'string' ? providerId.trim() : '';
    const value = typeof secret === 'string' ? secret.trim() : '';
    if (!id || !value) return;
    this.secrets.set(id, value);
  }

  async hasSecret(providerId: string): Promise<boolean> {
    return this.secrets.has(providerId);
  }

  async getSecret(providerId: string): Promise<string | null> {
    return this.secrets.get(providerId) ?? null;
  }

  async deleteSecret(providerId: string): Promise<void> {
    this.secrets.delete(providerId);
  }
}
