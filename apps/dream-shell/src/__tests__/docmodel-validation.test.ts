/**
 * W1 三栏工作台地基 · QA 独立验收探针（第二道防线）
 *
 * 独立性声明：不复用开发者既有断言角度，自造 deepFreeze / 自造文档 / 自造最小 IDB 假实现。
 * 覆盖：
 *   A 不可变性（deepFreeze 后调用不抛且原对象逐字节不变）
 *   B 无操作短路（未命中 / 零位移 / 无草稿必须返回同一引用）
 *   C splitParagraph 边界与锚点/草稿归属
 *   D acceptDraft / rejectDraft
 *   E moveParagraph 钳制与顺序稳定
 *   F toPlainText
 *   G uid 注入与复位
 *   H db.ts 密钥白名单（零新增依赖，自造 IDB 假实现）+ 无 indexedDB 静默降级
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  createDocument,
  addParagraph,
  updateParagraph,
  removeParagraph,
  moveParagraph,
  acceptDraft,
  rejectDraft,
  splitParagraph,
  toPlainText,
  setDocUid,
  resetDocUid,
  type NovelDocument,
  type Paragraph,
} from '../document/DocModel.js';
import { NovelDB } from '../db.js';

afterEach(() => {
  resetDocUid();
  vi.unstubAllGlobals();
});

/** 递归冻结：任何原地写都会抛 TypeError（严格模式下），或至少留下可比对的结构差异。 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return value;
}

function makeDoc(paragraphs?: Paragraph[]): NovelDocument {
  return createDocument({
    id: 'iv-doc',
    title: '独立探针文档',
    paragraphs: paragraphs ?? [
      { id: 'p-a', text: '甲', source: 'user' },
      { id: 'p-b', text: '乙', source: 'user' },
      { id: 'p-c', text: '丙', source: 'user' },
    ],
  });
}

function drafted(id: string, text: string, origin: 'ai' | 'template' = 'ai'): Paragraph {
  return {
    id,
    text,
    source: 'user',
    draft: {
      id: `draft-${id}`,
      text: `${origin}-改写全文`,
      origin,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'pending',
    },
  };
}

describe('A · 不可变性：deepFreeze 入参后调用不得改写原对象', () => {
  it('A1 addParagraph 不改入参，返回新文档且追加在末尾', () => {
    const doc = deepFreeze(makeDoc());
    const before = JSON.stringify(doc);
    const next = addParagraph(doc, '丁', 'user');

    expect(JSON.stringify(doc)).toBe(before);
    expect(next).not.toBe(doc);
    expect(next.paragraphs).not.toBe(doc.paragraphs);
    expect(next.paragraphs.slice(0, 3).map((p) => p.id)).toEqual(['p-a', 'p-b', 'p-c']);
    expect(next.paragraphs[3]!.text).toBe('丁');
  });

  it('A2 updateParagraph 不改入参，命中段落替换；patch 不能劫持 id', () => {
    const doc = deepFreeze(makeDoc([{ id: 'p-x', text: '原文', source: 'user' }]));
    const before = JSON.stringify(doc);
    const next = updateParagraph(doc, 'p-x', { text: '改后', id: 'HACKED-ID' });

    expect(JSON.stringify(doc)).toBe(before);
    expect(next).not.toBe(doc);
    expect(next.paragraphs[0]!.id).toBe('p-x');
    expect(next.paragraphs[0]!.text).toBe('改后');
  });

  it('A3 removeParagraph 不改入参，未命中段落保持对象引用', () => {
    const doc = deepFreeze(makeDoc());
    const before = JSON.stringify(doc);
    const next = removeParagraph(doc, 'p-b');

    expect(JSON.stringify(doc)).toBe(before);
    expect(next).not.toBe(doc);
    expect(next.paragraphs.map((p) => p.id)).toEqual(['p-a', 'p-c']);
    expect(next.paragraphs[0]).toBe(doc.paragraphs[0]);
    expect(next.paragraphs[1]).toBe(doc.paragraphs[2]);
  });

  it('A4 moveParagraph 不改入参（原顺序保持），返回新顺序', () => {
    const doc = deepFreeze(makeDoc());
    const before = JSON.stringify(doc);
    const next = moveParagraph(doc, 'p-a', 2);

    expect(JSON.stringify(doc)).toBe(before);
    expect(doc.paragraphs.map((p) => p.id)).toEqual(['p-a', 'p-b', 'p-c']);
    expect(next.paragraphs.map((p) => p.id)).toEqual(['p-b', 'p-c', 'p-a']);
  });

  it('A5 acceptDraft 不改入参（原草稿仍在），返回草稿已清的新段落', () => {
    const doc = deepFreeze(makeDoc([drafted('p-d', '原正文'), { id: 'p-e', text: '旁段', source: 'user' }]));
    const before = JSON.stringify(doc);
    const next = acceptDraft(doc, 'p-d');

    expect(JSON.stringify(doc)).toBe(before);
    expect(doc.paragraphs[0]!.draft).toBeDefined();
    expect(next).not.toBe(doc);
    expect(next.paragraphs[0]!.text).toBe('ai-改写全文');
    expect(next.paragraphs[0]!.source).toBe('ai');
    expect(next.paragraphs[0]!.draft).toBeUndefined();
    expect(Object.keys(next.paragraphs[0]!).sort()).toEqual(['id', 'source', 'text']);
    expect(next.paragraphs[1]).toBe(doc.paragraphs[1]);
  });

  it('A6 rejectDraft 不改入参，只清草稿不动正文/来源', () => {
    const doc = deepFreeze(makeDoc([drafted('p-d', '原正文', 'template')]));
    const before = JSON.stringify(doc);
    const next = rejectDraft(doc, 'p-d');

    expect(JSON.stringify(doc)).toBe(before);
    expect(next).not.toBe(doc);
    expect(next.paragraphs[0]!.text).toBe('原正文');
    expect(next.paragraphs[0]!.source).toBe('user');
    expect(next.paragraphs[0]!.draft).toBeUndefined();
  });

  it('A7 splitParagraph 不改入参（原仍为 3 段），返回 4 段新文档', () => {
    const doc = deepFreeze(makeDoc());
    const before = JSON.stringify(doc);
    const next = splitParagraph(doc, 'p-b', 1);

    expect(JSON.stringify(doc)).toBe(before);
    expect(doc.paragraphs).toHaveLength(3);
    expect(next).not.toBe(doc);
    expect(next.paragraphs).toHaveLength(4);
    expect(next.paragraphs.map((p) => p.id)).toEqual(['p-a', 'p-b', expect.any(String), 'p-c']);
  });

  it('A8 toPlainText 对冻结文档只读不抛', () => {
    const doc = deepFreeze(makeDoc());
    // 快照取自同一份文档：makeDoc() 每次调用都会刷新 updatedAt，跨调用比较会偶发不等
    const before = JSON.stringify(doc);
    expect(toPlainText(doc)).toBe('甲\n乙\n丙');
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('A9 createDocument 不改写 partial（冻结 partial 亦可调用）', () => {
    const partial = deepFreeze({ id: 'iv-p', title: 'T', order: 3 });
    const doc = createDocument(partial);

    expect(JSON.stringify(partial)).toBe('{"id":"iv-p","title":"T","order":3}');
    expect(doc.id).toBe('iv-p');
    expect(doc.order).toBe(3);
    expect(doc.kind).toBe('scene');
    expect(doc.parentId).toBeNull();
  });
});

describe('B · 无操作短路：未命中 / 零位移 / 无草稿返回同一引用', () => {
  it('B1 updateParagraph / removeParagraph / splitParagraph 未命中返回原 doc', () => {
    const doc = makeDoc();
    expect(updateParagraph(doc, 'missing', { text: 'x' })).toBe(doc);
    expect(removeParagraph(doc, 'missing')).toBe(doc);
    expect(splitParagraph(doc, 'missing', 1)).toBe(doc);
  });

  it('B2 moveParagraph 未命中或 delta=0 返回原 doc', () => {
    const doc = makeDoc();
    expect(moveParagraph(doc, 'missing', 1)).toBe(doc);
    expect(moveParagraph(doc, 'p-a', 0)).toBe(doc);
  });

  it('B3 acceptDraft / rejectDraft 对无草稿段落返回原 doc', () => {
    const doc = makeDoc();
    expect(acceptDraft(doc, 'p-a')).toBe(doc);
    expect(rejectDraft(doc, 'p-a')).toBe(doc);
    expect(acceptDraft(doc, 'missing')).toBe(doc);
    expect(rejectDraft(doc, 'missing')).toBe(doc);
  });

  it('B4 moveParagraph 被钳制回原位时返回原 doc（不产生假更新）', () => {
    const doc = makeDoc();
    expect(moveParagraph(doc, 'p-a', -99)).toBe(doc);
    expect(moveParagraph(doc, 'p-c', 99)).toBe(doc);
  });
});

describe('C · splitParagraph 边界与归属', () => {
  it('C1 中段切分：左段保留原 id，右段新 id，拼接等于原文', () => {
    const doc = makeDoc([{ id: 'split-me', text: '甲乙丙丁', source: 'user' }]);
    const next = splitParagraph(doc, 'split-me', 2);
    const [left, right] = next.paragraphs as [Paragraph, Paragraph];

    expect(left.id).toBe('split-me');
    expect(right.id).not.toBe('split-me');
    expect(right.id.length).toBeGreaterThan(0);
    expect(left.text).toBe('甲乙');
    expect(right.text).toBe('丙丁');
    expect(left.text + right.text).toBe('甲乙丙丁');
    expect(right.source).toBe('user');
  });

  it('C2 offset=0：左段空文本但保留 id，右段为全文', () => {
    const doc = makeDoc([{ id: 'p', text: '全文', source: 'user' }]);
    const next = splitParagraph(doc, 'p', 0);
    expect(next.paragraphs[0]!.id).toBe('p');
    expect(next.paragraphs[0]!.text).toBe('');
    expect(next.paragraphs[1]!.text).toBe('全文');
  });

  it('C3 offset=text.length：左段全文，右段空文本且仍生成新段', () => {
    const doc = makeDoc([{ id: 'p', text: '全文', source: 'user' }]);
    const next = splitParagraph(doc, 'p', 2);
    expect(next.paragraphs).toHaveLength(2);
    expect(next.paragraphs[0]!.text).toBe('全文');
    expect(next.paragraphs[1]!.text).toBe('');
    expect(next.paragraphs[1]!.id).not.toBe('p');
  });

  it('C4 负 offset 与超长 offset 钳制到 [0, len]', () => {
    const doc = makeDoc([{ id: 'p', text: 'ABC', source: 'user' }]);
    const neg = splitParagraph(doc, 'p', -50);
    const pos = splitParagraph(doc, 'p', 999);
    expect(neg.paragraphs[0]!.text).toBe('');
    expect(neg.paragraphs[1]!.text).toBe('ABC');
    expect(pos.paragraphs[0]!.text).toBe('ABC');
    expect(pos.paragraphs[1]!.text).toBe('');
  });

  it('C5 anchors 深拷贝到右段（不与左段共享数组引用）', () => {
    const anchor = { entityId: 'door', attribute: 'locked', storyTime: 5 };
    const doc = makeDoc([{ id: 'p', text: '锚点段', source: 'user', anchors: [anchor] }]);
    const next = splitParagraph(doc, 'p', 1);
    const left = next.paragraphs[0]!;
    const right = next.paragraphs[1]!;

    expect(left.anchors).toEqual([anchor]);
    expect(right.anchors).toEqual([anchor]);
    expect(right.anchors).not.toBe(left.anchors);
    expect(right.anchors![0]).not.toBe(anchor);
  });

  it('C6 切分后两段都不带草稿层（CONCERN-1 修复：草稿针对整段，切分后语义不再对应）', () => {
    const doc = makeDoc([drafted('p-d', '原正文')]);
    const next = splitParagraph(doc, 'p-d', 1);

    expect(next.paragraphs[0]!.draft).toBeUndefined();
    expect(next.paragraphs[1]!.draft).toBeUndefined();
    expect(Object.keys(next.paragraphs[0]!).sort()).toEqual(['id', 'source', 'text']);
    expect(next.paragraphs[0]!.text).toBe('原');
    expect(next.paragraphs[1]!.text).toBe('正文');
  });
});

describe('D · 接受 / 拒绝草稿', () => {
  it('D1 接受 template 草稿：source 变为 template 且草稿字段不泄漏', () => {
    const doc = makeDoc([drafted('p-d', '原正文', 'template')]);
    const next = acceptDraft(doc, 'p-d');
    const para = next.paragraphs[0]!;

    expect(para.text).toBe('template-改写全文');
    expect(para.source).toBe('template');
    expect(Object.keys(para).sort()).toEqual(['id', 'source', 'text']);
    expect(JSON.stringify(next)).not.toContain('createdAt');
    expect(JSON.stringify(next)).not.toContain('status');
  });

  it('D2 拒绝草稿：正文、来源、锚点均保持原样', () => {
    const anchor = { entityId: 'x', attribute: 'alive', storyTime: 4 };
    const doc = makeDoc([{ ...drafted('p-d', '原正文'), anchors: [anchor] }]);
    const next = rejectDraft(doc, 'p-d');
    const para = next.paragraphs[0]!;

    expect(para.text).toBe('原正文');
    expect(para.source).toBe('user');
    expect(para.anchors).toEqual([anchor]);
    expect(para.draft).toBeUndefined();
  });
});

describe('E · moveParagraph 钳制与顺序稳定', () => {
  it('E1 上移 / 下移位置精确，段落集合不丢不重', () => {
    const doc = makeDoc();
    const down = moveParagraph(doc, 'p-a', 2);
    const up = moveParagraph(doc, 'p-c', -2);

    expect(down.paragraphs.map((p) => p.id)).toEqual(['p-b', 'p-c', 'p-a']);
    expect(up.paragraphs.map((p) => p.id)).toEqual(['p-c', 'p-a', 'p-b']);
    for (const d of [down, up]) {
      expect([...d.paragraphs.map((p) => p.id)].sort()).toEqual(['p-a', 'p-b', 'p-c']);
    }
  });

  it('E2 越过尾部钳制到末位，段落不丢失', () => {
    const next = moveParagraph(makeDoc(), 'p-a', 99);
    expect(next.paragraphs.map((p) => p.id)).toEqual(['p-b', 'p-c', 'p-a']);
  });

  it('E3 越过首部钳制到首位，段落不丢失', () => {
    const next = moveParagraph(makeDoc(), 'p-c', -99);
    expect(next.paragraphs.map((p) => p.id)).toEqual(['p-c', 'p-a', 'p-b']);
  });

  it('E4 单段落文档任意 delta 都保持原引用', () => {
    const single = makeDoc([{ id: 'only', text: 'x', source: 'user' }]);
    expect(moveParagraph(single, 'only', 5)).toBe(single);
    expect(moveParagraph(single, 'only', -5)).toBe(single);
  });
});

describe('F · toPlainText', () => {
  it('F1 按段落顺序以单个换行连接', () => {
    expect(toPlainText(makeDoc())).toBe('甲\n乙\n丙');
  });

  it('F2 空段落保留为空行，不吞段落', () => {
    const doc = makeDoc([
      { id: '1', text: '', source: 'user' },
      { id: '2', text: 'B', source: 'user' },
      { id: '3', text: '', source: 'user' },
    ]);
    expect(toPlainText(doc)).toBe('\nB\n');
  });

  it('F3 零段落返回空串', () => {
    expect(toPlainText(makeDoc([]))).toBe('');
  });
});

describe('G · uid 注入与复位', () => {
  it('G1 注入后 createDocument 的 doc/para id 可预测', () => {
    setDocUid((kind) => `iv-${kind}-fixed`);
    const doc = createDocument({ title: 'T' });
    expect(doc.id).toBe('iv-doc-fixed');
    expect(doc.paragraphs[0]!.id).toBe('iv-para-fixed');
  });

  it('G2 addParagraph 与 splitParagraph 复用同一个注入生成器', () => {
    const doc = makeDoc([{ id: 'p', text: 'ABCD', source: 'user' }]);
    let n = 0;
    setDocUid((kind) => `${kind}-seq-${++n}`);

    const added = addParagraph(doc, '新', 'user');
    expect(added.paragraphs[1]!.id).toBe('para-seq-1');

    const split = splitParagraph(doc, 'p', 2);
    expect(split.paragraphs[1]!.id).toBe('para-seq-2');
  });

  it('G3 resetDocUid 恢复默认计数器且从 doc-1 重新计数（doc/para 共享计数器，故 doc id 跳号）', () => {
    setDocUid((kind) => `custom-${kind}`);
    resetDocUid();
    // createDocument 每次消耗两个 id：doc + 默认段落 para，因此第二个文档是 doc-3。
    const a = createDocument({ title: 'a' });
    expect(a.id).toBe('doc-1');
    expect(a.paragraphs[0]!.id).toBe('para-2');
    const b = createDocument({ title: 'b' });
    expect(b.id).toBe('doc-3');
    expect(b.paragraphs[0]!.id).toBe('para-4');
  });

  it('G4 setDocUid(null) 同样恢复默认生成器', () => {
    setDocUid((kind) => `custom-${kind}`);
    setDocUid(null);
    expect(createDocument({ title: 'a' }).id).toBe('doc-1');
  });
});

// ---- 自造最小 IDB 假实现：零新增依赖，仅覆盖 db.ts 实际使用的 API 面 ----
type StoredRow = Record<string, unknown>;

function installFakeIndexedDB(): Map<string, Map<string, StoredRow>> {
  const stores = new Map<string, Map<string, StoredRow>>();

  function mkRequest<T>(result: T): { result: T; onsuccess?: () => void; onerror?: () => void } {
    const req: { result: T; onsuccess?: () => void; onerror?: () => void } = { result };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }

  function mkStore(name: string) {
    let data = stores.get(name);
    if (!data) {
      data = new Map<string, StoredRow>();
      stores.set(name, data);
    }
    const bucket = data;
    return {
      createIndex: () => undefined,
      index: () => ({ getAll: () => mkRequest([...bucket.values()]) }),
      put: (v: StoredRow) => {
        bucket.set(String(v['id'] ?? v['key']), v);
        return mkRequest(undefined);
      },
      add: (v: StoredRow) => {
        const seq = bucket.size + 1;
        bucket.set(String(seq), { ...v, seq });
        return mkRequest(seq);
      },
      get: (k: string) => mkRequest(bucket.get(k)),
      getAll: () => mkRequest([...bucket.values()]),
      delete: (k: string) => {
        bucket.delete(k);
        return mkRequest(undefined);
      },
      clear: () => {
        bucket.clear();
        return mkRequest(undefined);
      },
    };
  }

  function mkTx(): {
    objectStore: (name: string) => ReturnType<typeof mkStore>;
    oncomplete?: () => void;
    onerror?: () => void;
    onabort?: () => void;
  } {
    const tx = {
      objectStore: (name: string) => mkStore(name),
      oncomplete: undefined as (() => void) | undefined,
      onerror: undefined as (() => void) | undefined,
      onabort: undefined as (() => void) | undefined,
    };
    queueMicrotask(() => tx.oncomplete?.());
    return tx;
  }

  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => {
      stores.set(name, new Map<string, StoredRow>());
      return mkStore(name);
    },
    transaction: (_names: string | string[]) => mkTx(),
    close: () => undefined,
    onversionchange: null as (() => void) | null,
  };

  const factory = {
    open: () => {
      const req = {
        result: db,
        onupgradeneeded: undefined as (() => void) | undefined,
        onsuccess: undefined as (() => void) | undefined,
        onerror: undefined as (() => void) | undefined,
        onblocked: undefined as (() => void) | undefined,
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  vi.stubGlobal('indexedDB', factory);
  return stores;
}

describe('H · db.ts 地基：密钥白名单与无库降级（零新增依赖）', () => {
  it('H1 saveProviders 落盘对象仅含白名单字段，apiKey/secret/token/嵌套密钥全被裁掉', async () => {
    const stores = installFakeIndexedDB();
    const db = new NovelDB();
    await db.open();

    await db.saveProviders([
      {
        id: 'acme',
        name: 'Acme',
        baseUrl: 'https://api.acme.test/v1',
        protocol: 'openai-chat',
        apiKey: 'IV-DISK-SECRET-9c1e',
        secret: 'IV-SECRET-FIELD',
        token: 'IV-TOKEN-FIELD',
        accessToken: 'IV-AT-FIELD',
        models: [
          { id: 'm1', label: 'M1', apiKey: 'IV-NESTED-SECRET' },
          { id: 'm2' },
          'm3',
          { label: 'no-id' },
          null,
        ],
      },
    ]);

    const rows = [...(stores.get('providers')?.values() ?? [])];
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual(['baseUrl', 'id', 'models', 'name', 'protocol']);
    const dumped = JSON.stringify(rows[0]!);
    expect(dumped).not.toContain('IV-DISK-SECRET-9c1e');
    expect(dumped).not.toContain('IV-NESTED-SECRET');
    expect(dumped).not.toContain('IV-SECRET-FIELD');
    expect(rows[0]!['models']).toEqual([{ id: 'm1', label: 'M1' }, { id: 'm2' }, { id: 'm3' }]);
  });

  it('H2 loadProviders 对历史脏数据二次裁剪（防御旧版本落盘密钥）', async () => {
    const stores = installFakeIndexedDB();
    const db = new NovelDB();
    await db.open();
    stores.get('providers')!.set('legacy', {
      id: 'legacy',
      name: 'Legacy',
      baseUrl: 'https://x.test',
      protocol: 'openai-chat',
      models: [],
      apiKey: 'IV-LEGACY-DISK-KEY',
    });

    const loaded = await db.loadProviders();
    expect(loaded).toHaveLength(1);
    expect(JSON.stringify(loaded)).not.toContain('IV-LEGACY-DISK-KEY');
    expect(Object.keys(loaded[0]!).sort()).toEqual(['baseUrl', 'id', 'models', 'name', 'protocol']);
  });

  it('H3 saveProviders 丢弃空 id 项，不写无效行', async () => {
    const stores = installFakeIndexedDB();
    const db = new NovelDB();
    await db.open();
    await db.saveProviders([
      { id: '', name: 'bad', baseUrl: 'https://x.test', protocol: 'openai-chat', models: [] },
      { id: 'ok', name: 'good', baseUrl: 'https://y.test', protocol: 'openai-chat', models: [] },
    ]);

    const rows = [...(stores.get('providers')?.values() ?? [])];
    expect(rows).toHaveLength(1);
    expect(rows[0]!['id']).toBe('ok');
  });

  it('H4 无 indexedDB 时全部方法静默降级为空读 / 静默写，不抛错', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const db = new NovelDB();

    await expect(db.open()).resolves.toBeUndefined();
    await expect(db.putDocument(makeDoc())).resolves.toBeUndefined();
    expect(await db.getDocument('x')).toBeUndefined();
    expect(await db.listDocuments()).toEqual([]);
    await expect(db.deleteDocument('x')).resolves.toBeUndefined();
    await expect(db.saveProviders([{ id: 'x', name: 'X', baseUrl: 'https://x.test', protocol: 'openai-chat', models: [] }])).resolves.toBeUndefined();
    expect(await db.loadProviders()).toEqual([]);
    await expect(db.saveSelection({ kind: 'mock' })).resolves.toBeUndefined();
    expect(await db.loadSelection()).toBeUndefined();
    await expect(db.savePrefs({ theme: 'dark' })).resolves.toBeUndefined();
    expect(await db.loadPrefs()).toBeUndefined();
    await expect(db.appendWorldEvent({ id: 'e' })).resolves.toBeUndefined();
    expect(await db.loadWorldEvents()).toEqual([]);
    await expect(db.clearWorldEvents()).resolves.toBeUndefined();
  });
});
