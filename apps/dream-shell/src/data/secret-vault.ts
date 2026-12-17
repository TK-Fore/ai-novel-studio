/**
 * 密钥保险箱接口（SecretVaultPort）—— 与数据层分离，对齐 Phase4 安全裁决。
 *
 * 核心约束（不可协商）：
 * - 密钥只存在实现内部（当前为会话内存），绝不写 localStorage / IndexedDB / 任何持久化存储；
 * - 不回显密钥本身：getSecret 仅供适配器在内存中构造请求头使用，UI 永不展示原值；
 * - ProviderConfig 与 WorkspaceSnapshot 里都没有密钥字段。
 *
 * 当前 MemoryVault 复刻 model-settings.ts 的既有会话内存行为（键为 providerId）。
 * 未来桌面端可实现 OS keyring / 网关托管版本，替换时调用方无需改动。
 */

export interface SecretVaultPort {
  saveSecret(providerId: string, secret: string): Promise<void>;
  hasSecret(providerId: string): Promise<boolean>;
  getSecret(providerId: string): Promise<string | null>;
  deleteSecret(providerId: string): Promise<void>;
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
