/**
 * 密钥同步纯逻辑（无 DOM / 无 vault / 无 @tauri-apps 依赖，便于单测）：
 *
 * - `SecretRevisions`：按 providerId 记录密钥版本号。水合（启动时从系统钥匙串读取）在
 *   await 前 capture 版本号；await 返回后版本已变（用户刚保存了新密钥 / 清除了密钥 /
 *   删除了提供商 / 把协议改成 Ollama）则丢弃结果，避免在途旧值顶掉新值。
 * - `decideHydrate`：判断一次水合结果能否写入会话缓存（版本未变、提供商仍在、非本机
 *   Ollama、值非空）。
 * - `decideSaveVaultOp`：保存提供商时对钥匙串应做什么——写入新密钥 / 删除旧条目 / 不动。
 *   本机 Ollama 免密钥：保存时绝不写钥匙串；从其它协议改成 Ollama 时删除旧条目。
 * - `createKeyedQueue`：按 providerId 串行化钥匙串写操作，避免慢授权弹窗等情况下
 *   「先保存后清除」乱序完成。
 */

export const LOCAL_PROTOCOL = 'ollama-native';

/* ================= 版本号（watermark / epoch） ================= */

export class SecretRevisions {
  private readonly revs = new Map<string, number>();

  /** 当前版本号（未 bump 过为 0）。 */
  current(providerId: string): number {
    return this.revs.get(providerId) ?? 0;
  }

  /** 本地对某 id 的密钥做了显式变更（保存 / 清除 / 删除 / 改协议）：版本 +1，作废在途水合。 */
  bump(providerId: string): number {
    const next = this.current(providerId) + 1;
    this.revs.set(providerId, next);
    return next;
  }
}

/* ================= 水合结果判定 ================= */

export type HydrateDiscardReason = 'stale' | 'missing' | 'local' | 'empty';

export type HydrateDecision =
  | { action: 'apply'; value: string }
  | { action: 'discard'; reason: HydrateDiscardReason };

export interface HydrateCheck {
  /** 发起 getSecret 之前 capture 的版本号 */
  capturedRev: number;
  /** await 返回后该 providerId 的当前版本号 */
  currentRev: number;
  /** 当前 providers 列表里是否仍有该 id */
  exists: boolean;
  /** 当前协议（提供商不存在时传 ''） */
  protocol: string;
  /** 钥匙串读取结果（未保存 / 失败为 null） */
  value: string | null;
}

export function decideHydrate(check: HydrateCheck): HydrateDecision {
  if (check.currentRev !== check.capturedRev) return { action: 'discard', reason: 'stale' };
  if (!check.exists) return { action: 'discard', reason: 'missing' };
  if (check.protocol === LOCAL_PROTOCOL) return { action: 'discard', reason: 'local' };
  const value = typeof check.value === 'string' ? check.value.trim() : '';
  if (!value) return { action: 'discard', reason: 'empty' };
  return { action: 'apply', value };
}

/* ================= 保存时对钥匙串的动作 ================= */

export type SaveVaultOp =
  | { action: 'set'; value: string }
  | { action: 'delete' }
  | { action: 'none' };

export interface SaveVaultInput {
  /** 保存后的协议 */
  nextProtocol: string;
  /** 保存前该提供商的协议（新增时为 null） */
  prevProtocol: string | null;
  /** 本次表单里新填的密钥（已 trim；可为空） */
  freshKey: string;
  /** 保存前该 id 是否已有会话密钥 */
  hadMemoryKey: boolean;
  /** 保存前是否已标记为在系统钥匙串中 */
  wasInKeychain: boolean;
}

export function decideSaveVaultOp(input: SaveVaultInput): SaveVaultOp {
  if (input.nextProtocol === LOCAL_PROTOCOL) {
    // 本机 Ollama 免密钥：绝不写钥匙串；新建直接不动，从其它协议改过来或此前存过密钥则删旧条目。
    if (input.prevProtocol === null) return { action: 'none' };
    const hadPrevKey = input.prevProtocol !== LOCAL_PROTOCOL;
    const hadKey = Boolean(input.freshKey) || input.hadMemoryKey || input.wasInKeychain;
    return hadPrevKey || hadKey ? { action: 'delete' } : { action: 'none' };
  }
  if (input.freshKey) return { action: 'set', value: input.freshKey };
  // 留空：沿用已保存 / 会话中的密钥，绝不覆盖为空
  return { action: 'none' };
}

/* ================= 按 providerId 串行化的写队列 ================= */

export interface KeyedQueue {
  /** 排在同一个 id 的已有任务之后执行；返回的 Promise 在任务结束（无论成败）后 resolve。 */
  run(providerId: string, task: () => Promise<void>): Promise<void>;
}

export function createKeyedQueue(): KeyedQueue {
  const tails = new Map<string, Promise<void>>();
  return {
    run(providerId, task) {
      const prev = tails.get(providerId) ?? Promise.resolve();
      const next = prev.then(task).catch(() => undefined);
      tails.set(providerId, next);
      void next.then(() => {
        if (tails.get(providerId) === next) tails.delete(providerId);
      });
      return next;
    },
  };
}
