/**
 * 三栏工作台 · 原生 IndexedDB 持久化（零第三方依赖）。
 *
 * 安全边界：
 * - ProviderConfig 只存白名单字段 id/name/baseUrl/protocol/models；任何 apiKey/secret/token
 *   字段都不得进入磁盘。密钥不存 IndexedDB：桌面端在系统钥匙串，浏览器端仅在会话内存。
 * - SSR / 无 indexedDB 环境（Node、隐私模式受限）：所有方法安全降级为空读 / 静默写，不抛错。
 */

import type { NovelDocument } from './document/DocModel.js';

export interface StoredDocument extends NovelDocument {}

export interface StoredProviderModel {
  id: string;
  label?: string;
}

/** dream-core ProviderConfig 的可持久化形状 —— 结构上绝无 apiKey。 */
export interface StoredProvider {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  models: StoredProviderModel[];
}

export interface SelectionRow {
  key: 'selection';
  value: { kind: string; providerId?: string; modelId?: string };
}

export interface PrefsRow {
  key: 'prefs';
  value: Record<string, unknown>;
}

export interface WorldEventRow {
  seq: number;
  event: unknown;
  committedAt: string;
}

const DB_NAME = 'ai-novel-workbench';
const DB_VERSION = 1;

const STORE_DOCS = 'documents';
const STORE_PROVIDERS = 'providers';
const STORE_KV = 'kv';
const STORE_EVENTS = 'eventlog';

/** 把任意输入裁剪为安全 provider：只保留白名单字段，绝不携带密钥类字段。 */
function whitelistProvider(raw: unknown): StoredProvider | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const models = Array.isArray(p.models)
    ? p.models
        .map((m): StoredProviderModel | null => {
          if (typeof m === 'string') return { id: m };
          if (!m || typeof m !== 'object') return null;
          const o = m as Record<string, unknown>;
          if (typeof o.id !== 'string' || !o.id) return null;
          return typeof o.label === 'string' ? { id: o.id, label: o.label } : { id: o.id };
        })
        .filter((m): m is StoredProviderModel => m !== null)
    : [];
  return {
    id: typeof p.id === 'string' ? p.id : '',
    name: typeof p.name === 'string' ? p.name : '',
    baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : '',
    protocol: typeof p.protocol === 'string' ? p.protocol : 'openai-chat',
    models,
  };
}

function factory(): IDBFactory | null {
  try {
    return typeof indexedDB !== 'undefined' ? indexedDB : null;
  } catch {
    return null;
  }
}

/** 把 IDBRequest 包成 Promise；错误通过 reject 上抛，由各方法按需降级。 */
function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** 等待事务完成；abort/error 都视为失败。 */
function done(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export class NovelDB {
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  open(): Promise<void> {
    if (!this.dbPromise) {
      this.dbPromise = this.openInternal();
    }
    return this.dbPromise.then(() => undefined);
  }

  private openInternal(): Promise<IDBDatabase | null> {
    const f = factory();
    if (!f) return Promise.resolve(null);
    return new Promise<IDBDatabase | null>((resolve) => {
      let req: IDBOpenDBRequest;
      try {
        req = f.open(DB_NAME, DB_VERSION);
      } catch {
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_DOCS)) {
          const docs = db.createObjectStore(STORE_DOCS, { keyPath: 'id' });
          docs.createIndex('by-scope', ['projectId', 'branchId', 'timelineId'], { unique: false });
          docs.createIndex('by-parent', 'parentId', { unique: false });
          docs.createIndex('by-updated', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_PROVIDERS)) {
          db.createObjectStore(STORE_PROVIDERS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_KV)) {
          db.createObjectStore(STORE_KV, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_EVENTS)) {
          db.createObjectStore(STORE_EVENTS, { keyPath: 'seq', autoIncrement: true });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      // 打开失败（版本冲突 / 隐私模式）→ 降级为无库，不抛
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }

  private async db(): Promise<IDBDatabase | null> {
    await this.open();
    return (await this.dbPromise) ?? null;
  }

  // ---- documents ----

  async putDocument(doc: NovelDocument): Promise<void> {
    const db = await this.db();
    if (!db) return;
    try {
      const tx = db.transaction(STORE_DOCS, 'readwrite');
      tx.objectStore(STORE_DOCS).put(doc);
      await done(tx);
    } catch {
      // 静默降级
    }
  }

  async getDocument(id: string): Promise<StoredDocument | undefined> {
    const db = await this.db();
    if (!db) return undefined;
    try {
      const tx = db.transaction(STORE_DOCS, 'readonly');
      const value = await request<StoredDocument | undefined>(
        tx.objectStore(STORE_DOCS).get(id) as IDBRequest<StoredDocument | undefined>,
      );
      return value;
    } catch {
      return undefined;
    }
  }

  async listDocuments(scope?: {
    projectId: string;
    branchId: string;
    timelineId: string;
  }): Promise<StoredDocument[]> {
    const db = await this.db();
    if (!db) return [];
    try {
      const tx = db.transaction(STORE_DOCS, 'readonly');
      const store = tx.objectStore(STORE_DOCS);
      let req: IDBRequest<StoredDocument[]>;
      if (scope) {
        const idx = store.index('by-scope');
        req = idx.getAll([scope.projectId, scope.branchId, scope.timelineId]) as IDBRequest<
          StoredDocument[]
        >;
      } else {
        req = store.getAll() as IDBRequest<StoredDocument[]>;
      }
      const rows = await request(req);
      return rows.sort((a, b) => a.order - b.order);
    } catch {
      return [];
    }
  }

  async deleteDocument(id: string): Promise<void> {
    const db = await this.db();
    if (!db) return;
    try {
      const tx = db.transaction(STORE_DOCS, 'readwrite');
      tx.objectStore(STORE_DOCS).delete(id);
      await done(tx);
    } catch {
      // 静默降级
    }
  }

  // ---- providers（白名单，绝不落盘密钥）----

  async saveProviders(list: readonly unknown[]): Promise<void> {
    const db = await this.db();
    if (!db) return;
    const safe = list
      .map(whitelistProvider)
      .filter((p): p is StoredProvider => p !== null && p.id.length > 0);
    try {
      const tx = db.transaction(STORE_PROVIDERS, 'readwrite');
      const store = tx.objectStore(STORE_PROVIDERS);
      store.clear();
      for (const p of safe) store.put(p);
      await done(tx);
    } catch {
      // 静默降级
    }
  }

  async loadProviders(): Promise<StoredProvider[]> {
    const db = await this.db();
    if (!db) return [];
    try {
      const tx = db.transaction(STORE_PROVIDERS, 'readonly');
      const rows = await request<StoredProvider[]>(
        tx.objectStore(STORE_PROVIDERS).getAll() as IDBRequest<StoredProvider[]>,
      );
      // 读取时也再做一次白名单裁剪，防御历史脏数据
      return rows
        .map(whitelistProvider)
        .filter((p): p is StoredProvider => p !== null && p.id.length > 0);
    } catch {
      return [];
    }
  }

  // ---- kv ----

  async saveSelection(value: SelectionRow['value']): Promise<void> {
    await this.saveKv({ key: 'selection', value });
  }

  async loadSelection(): Promise<SelectionRow['value'] | undefined> {
    const row = await this.loadKv<SelectionRow>('selection');
    return row?.value;
  }

  async savePrefs(value: PrefsRow['value']): Promise<void> {
    await this.saveKv({ key: 'prefs', value });
  }

  async loadPrefs(): Promise<PrefsRow['value'] | undefined> {
    const row = await this.loadKv<PrefsRow>('prefs');
    return row?.value;
  }

  private async saveKv(row: SelectionRow | PrefsRow): Promise<void> {
    const db = await this.db();
    if (!db) return;
    try {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(row);
      await done(tx);
    } catch {
      // 静默降级
    }
  }

  private async loadKv<T extends { key: string }>(key: string): Promise<T | undefined> {
    const db = await this.db();
    if (!db) return undefined;
    try {
      const tx = db.transaction(STORE_KV, 'readonly');
      const row = await request<T | undefined>(
        tx.objectStore(STORE_KV).get(key) as IDBRequest<T | undefined>,
      );
      return row;
    } catch {
      return undefined;
    }
  }

  // ---- eventlog ----

  async appendWorldEvent(event: unknown): Promise<void> {
    const db = await this.db();
    if (!db) return;
    try {
      const tx = db.transaction(STORE_EVENTS, 'readwrite');
      tx.objectStore(STORE_EVENTS).add({ event, committedAt: new Date().toISOString() });
      await done(tx);
    } catch {
      // 静默降级
    }
  }

  async loadWorldEvents(): Promise<WorldEventRow[]> {
    const db = await this.db();
    if (!db) return [];
    try {
      const tx = db.transaction(STORE_EVENTS, 'readonly');
      const rows = await request<WorldEventRow[]>(
        tx.objectStore(STORE_EVENTS).getAll() as IDBRequest<WorldEventRow[]>,
      );
      return rows.sort((a, b) => a.seq - b.seq);
    } catch {
      return [];
    }
  }

  async clearWorldEvents(): Promise<void> {
    const db = await this.db();
    if (!db) return;
    try {
      const tx = db.transaction(STORE_EVENTS, 'readwrite');
      tx.objectStore(STORE_EVENTS).clear();
      await done(tx);
    } catch {
      // 静默降级
    }
  }
}
