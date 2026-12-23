/**
 * 系统钥匙串（Electron `safeStorage`）—— 模型提供商 API 密钥的持久化。
 *
 * 语义与旧 `src-tauri/src/secrets.rs` 逐条对齐（E5 删除 Rust 版前的唯一真源）：
 * - service 固定 `com.ainovelstudio.desktop`（仅命名，不再写进任何系统 API），
 *   account 为 `provider:<providerId>`（providerId 去首尾空白）；
 * - `providerId` 去首尾空白后必须匹配 `^[a-z][a-z0-9_-]{0,31}$`（IPC 校验纵深：不信任前端校验，
 *   任意调用也拒绝大写 / 数字开头 / 内部空白 / 控制字符 / 超 32 位）；
 * - `secret` 去首尾空白后必须非空且不超过 `MAX_SECRET_CHARS` 个字符，超长直接拒绝不写入；
 * - 读取不存在的条目返回 `null`（不报错）；删除不存在的条目幂等成功；
 * - 错误文本只描述「哪一步失败 + 底层错误摘要」，**绝不含密钥原文**；
 * - 真实磁盘访问封装在 `SafeStorageBackend`（safeStorage 加密后写 userData/secrets/<id>.bin，
 *   权限 0600）；单测注入 `SafeStorageLike` 替身，不触碰系统钥匙串、不写用户目录；
 * - 密钥只存在系统钥匙串加密文件里，不写 `workspace.sqlite3`、不进 `ProviderConfig`、不进前端存储。
 *
 * Linux 说明：`safeStorage` 在没有 gnome-keyring / kwallet 时会退化成 `basic_text`
 * （明文混淆）或直接不可用。两者都**拒绝落盘**并用带 `no-os-keyring` 的错误告知调用方，
 * 绝不静默把明文密钥写进文件。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 钥匙串 service（与旧 Tauri identifier 同名，仅作命名与文档）。 */
export const SERVICE = 'com.ainovelstudio.desktop';

/** providerId 长度上限（与前端 `^[a-z][a-z0-9_-]{0,31}$` 一致）。 */
export const MAX_PROVIDER_ID_LEN = 32;

/** 密钥长度上限（字符数）：超长直接拒绝，避免误把巨型文本写进钥匙串。 */
export const MAX_SECRET_CHARS = 4096;

/** providerId 规则：小写字母开头，仅小写字母 / 数字 / `_` / `-`，最长 32 位。 */
const PROVIDER_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;

/** account 命名：`provider:<providerId>`（providerId 去首尾空白）。 */
export function accountFor(providerId: string): string {
  return `provider:${typeof providerId === 'string' ? providerId.trim() : ''}`;
}

/** 校验并规范化 providerId（去空白）；非法直接抛带报文错误。 */
export function validateProviderId(providerId: string): string {
  const id = typeof providerId === 'string' ? providerId.trim() : '';
  if (!id) throw new Error('provider id 不能为空');
  if (id.length > MAX_PROVIDER_ID_LEN || !PROVIDER_ID_RE.test(id)) {
    throw new Error(
      'provider id 格式不合法：需以小写字母开头，仅含小写字母 / 数字 / _ / -，最长 32 位',
    );
  }
  return id;
}

/** 校验密钥：空 / 全空白拒绝；超长拒绝（错误文案不回显密钥）；合法值去首尾空白后返回。 */
export function validateSecret(secret: string): string {
  const value = typeof secret === 'string' ? secret.trim() : '';
  if (!value) throw new Error('密钥不能为空');
  if (Array.from(value).length > MAX_SECRET_CHARS) {
    throw new Error(`密钥过长（上限 ${MAX_SECRET_CHARS} 字符）`);
  }
  return value;
}

/** 钥匙串后端抽象：生产用 `SafeStorageBackend`，测试注入替身。 */
export interface SecretBackend {
  set(account: string, secret: string): void;
  /** 不存在返回 null；其它失败抛错。 */
  get(account: string): string | null;
  /** 不存在视为成功（幂等）。 */
  delete(account: string): void;
}

/** `safeStorage` 的最小子集（便于测试注入替身）。 */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  /** 仅 Linux 有；返回 'basic_text' 时表示无系统钥匙串（拒绝落盘）。 */
  getSelectedStorageBackend?(): string;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/** 底层错误摘要（只取 message；未知形状给「未知错误」）。 */
function detailOf(err: unknown): string {
  if (err instanceof Error) return err.message.trim() || '未知错误';
  if (typeof err === 'string') return err.trim() || '未知错误';
  return '未知错误';
}

/**
 * 统一的可读错误文案：指出失败步骤 + 底层摘要，**不含密钥**。
 * 底层信息若意外夹带密钥原文，先替换为 `[已脱敏]`。
 * 底层已带「系统钥匙串」前缀时原样透传（避免二次包装）。
 */
function wrapErr(action: string, err: unknown, secret?: string): Error {
  let detail = detailOf(err);
  const hidden = typeof secret === 'string' ? secret.trim() : '';
  if (hidden && detail.includes(hidden)) detail = detail.split(hidden).join('[已脱敏]');
  if (detail.startsWith('系统钥匙串')) return new Error(detail);
  return new Error(`系统钥匙串访问失败（${action}）：${detail}`);
}

/**
 * 生产后端：`safeStorage.encryptString` 加密后写 `<dir>/<providerId>.bin`（0600）。
 * 任何系统钥匙串不可用（`!isEncryptionAvailable()` / Linux `basic_text`）都拒绝落盘。
 */
export class SafeStorageBackend implements SecretBackend {
  private readonly dir: string;
  private readonly storage: SafeStorageLike;

  constructor(options: { dir: string; storage: SafeStorageLike }) {
    this.dir = options.dir;
    this.storage = options.storage;
  }

  /** 系统钥匙串必须真的可用（Linux 退化成 basic_text 视为不可用）。 */
  private assertAvailable(): void {
    let available = false;
    try {
      available = this.storage.isEncryptionAvailable() === true;
    } catch {
      available = false;
    }
    let selected: string | undefined;
    try {
      selected =
        typeof this.storage.getSelectedStorageBackend === 'function'
          ? this.storage.getSelectedStorageBackend()
          : undefined;
    } catch {
      selected = undefined;
    }
    if (!available || selected === 'basic_text') {
      throw new Error(
        'no-os-keyring：当前系统没有可用的安全凭证存储（Linux 需 gnome-keyring / kwallet），拒绝把密钥写入磁盘',
      );
    }
  }

  /** account → 文件路径；只接受已校验的 providerId（`provider:<id>` 形状）。 */
  private fileFor(account: string): string {
    const id = account.startsWith('provider:') ? account.slice('provider:'.length) : '';
    if (!PROVIDER_ID_RE.test(id)) throw new Error('账号名不合法，拒绝读写密钥文件');
    return join(this.dir, `${id}.bin`);
  }

  set(account: string, secret: string): void {
    this.assertAvailable();
    const file = this.fileFor(account);
    const encrypted = this.storage.encryptString(secret);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, encrypted, { mode: 0o600 });
  }

  get(account: string): string | null {
    this.assertAvailable();
    const file = this.fileFor(account);
    if (!existsSync(file)) return null;
    return this.storage.decryptString(readFileSync(file));
  }

  delete(account: string): void {
    this.assertAvailable();
    const file = this.fileFor(account);
    rmSync(file, { force: true });
  }
}

/** 密钥存取门面：校验 + account 映射 + 后端调用（业务逻辑与系统 API 解耦）。 */
export class SecretStore {
  private readonly backend: SecretBackend;

  constructor(backend: SecretBackend) {
    this.backend = backend;
  }

  set(providerId: string, secret: string): void {
    const id = validateProviderId(providerId);
    const value = validateSecret(secret);
    try {
      this.backend.set(accountFor(id), value);
    } catch (err) {
      throw wrapErr('写入', err, value);
    }
  }

  get(providerId: string): string | null {
    const id = validateProviderId(providerId);
    try {
      return this.backend.get(accountFor(id));
    } catch (err) {
      throw wrapErr('读取', err);
    }
  }

  has(providerId: string): boolean {
    return this.get(providerId) !== null;
  }

  delete(providerId: string): void {
    const id = validateProviderId(providerId);
    try {
      this.backend.delete(accountFor(id));
    } catch (err) {
      throw wrapErr('删除', err);
    }
  }
}