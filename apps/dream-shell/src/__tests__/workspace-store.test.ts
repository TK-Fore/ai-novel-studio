import { describe, it, expect } from 'vitest';
import {
  LS_KEYS,
  LEGACY_KEYS,
  LocalStorageStore,
  buildWorkspaceSnapshot,
  serializeWorkspaceSnapshot,
  buildLegacySnapshot,
  applyLegacySnapshot,
  type KVStorage,
  type WorkspaceSnapshot,
} from '../data/workspace-store.js';
import { MemoryVault } from '../data/secret-vault.js';

function makeStorage(seed: Record<string, string> = {}): KVStorage & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

const snapshot = (): WorkspaceSnapshot => ({
  docs: [
    {
      id: 'd1',
      title: '第 1 章 雨夜',
      paras: [
        { id: 'p1', text: '雨下了整夜。', ai: false },
        { id: 'p2', text: '他推开门。', ai: true },
      ],
    },
    { id: 'd2', title: '第 2 章 钥匙', paras: [{ id: 'p3', text: '钥匙在桌上。', ai: false }] },
  ],
  activeId: 'd2',
  exportOpts: { indent: true, blank: false, skipEmpty: true },
  trash: [],
});

describe('WorkspacePort · LocalStorageStore', () => {
  it('loadWorkspace / saveWorkspace 往返稳定，且只写 workspace 键', async () => {
    const s = makeStorage();
    const store = new LocalStorageStore(s);
    expect(await store.loadWorkspace()).toBeNull(); // 空存储 → null（调用方保留默认文档）

    const snap = snapshot();
    await store.saveWorkspace(snap);
    expect([...s.map.keys()]).toEqual([LS_KEYS.workspace]);
    expect(await store.loadWorkspace()).toEqual(snap);
  });

  it('saveWorkspace 使用与 app.js 一致的字段顺序', async () => {
    const s = makeStorage();
    await new LocalStorageStore(s).saveWorkspace(snapshot());
    const raw = s.map.get(LS_KEYS.workspace) ?? '';
    expect(raw.indexOf('"docs"')).toBeLessThan(raw.indexOf('"activeId"'));
    expect(raw.indexOf('"activeId"')).toBeLessThan(raw.indexOf('"exportOpts"'));
  });

  it('无存储（null storage）时 load/save 静默不抛', async () => {
    const store = new LocalStorageStore(null);
    expect(await store.loadWorkspace()).toBeNull();
    await expect(store.saveWorkspace(snapshot())).resolves.toBeUndefined();
  });

  it('listProviders / saveProviders / getSelection / setSelection 复用现有键', async () => {
    const s = makeStorage();
    const store = new LocalStorageStore(s);
    expect(await store.listProviders()).toHaveLength(1); // 默认 DeepSeek 预设
    expect(await store.getSelection()).toEqual({ kind: 'mock' });

    await store.setSelection({ kind: 'provider', providerId: 'acme', modelId: 'm-1' });
    expect(await store.getSelection()).toEqual({ kind: 'provider', providerId: 'acme', modelId: 'm-1' });
    expect([...s.map.keys()]).toContain(LS_KEYS.selection);
  });
});

describe('buildWorkspaceSnapshot · 异常数据容错', () => {
  it('null / 空串 / 坏 JSON / 非对象 / docs 非数组或空 → null', () => {
    for (const raw of [null, '', '  ', '{bad', '42', '"str"', '{}', '{"docs":[]}', '{"docs":{}}']) {
      expect(buildWorkspaceSnapshot(raw)).toBeNull();
    }
  });

  it('逐字段过滤：非法文档/段落被丢弃，缺 id 补生成，ai 强制布尔', () => {
    const raw = JSON.stringify({
      docs: [
        { id: 'ok', title: '好文档', paras: [
          { id: 'p1', text: '甲', ai: 1 },
          { text: '乙' },                       // 缺 id → 补
          { id: 'p3', ai: true },               // 缺 text → 丢
          null, 42,                             // 非对象 → 丢
        ] },
        { id: 3, title: '坏 id', paras: [] },   // id 非字符串 → 整篇丢
        null,
      ],
      activeId: '不存在',                       // 不命中 → 回退第一篇
      exportOpts: { indent: 'yes', blank: false, skipEmpty: 0 }, // 仅布尔被接受
    });
    const got = buildWorkspaceSnapshot(raw);
    expect(got).not.toBeNull();
    expect(got!.docs).toHaveLength(1);
    expect(got!.docs[0]!.paras).toEqual([
      { id: 'p1', text: '甲', ai: true },
      { id: 'p-migrated-2', text: '乙', ai: false },
    ]);
    expect(got!.activeId).toBe('ok');
    expect(got!.exportOpts).toEqual({ indent: true, blank: false, skipEmpty: true });
    expect(got!.trash).toEqual([]); // 旧数据没有 trash 字段 → 空数组
  });

  it('trash：缺省为 []，带回收站的快照往返保留，非法条目被剔除', () => {
    // 旧版快照（无 trash 字段）→ trash: []
    const legacy = JSON.stringify({
      docs: [{ id: 'd1', title: '第 1 章', paras: [{ id: 'p1', text: '甲', ai: false }] }],
      activeId: 'd1',
      exportOpts: { indent: true, blank: true, skipEmpty: true },
    });
    expect(buildWorkspaceSnapshot(legacy)!.trash).toEqual([]);

    // 带回收站 → 往返字段与值完整保留
    const withTrash = {
      ...snapshot(),
      trash: [
        {
          id: 'd9',
          title: '第 9 章 被删',
          paras: [
            { id: 'p9', text: '回收站里的段落', ai: true },
            { id: 'p10', text: '', ai: false },
          ],
          deletedAt: 1730000000000,
          origIndex: 1,
        },
      ],
    };
    const round = buildWorkspaceSnapshot(serializeWorkspaceSnapshot(withTrash));
    expect(round).toEqual(withTrash);
    expect(round!.trash[0]).toEqual(withTrash.trash[0]);

    // 非法 trash（非数组 / 混入非法条目）→ 只保留合法条目
    const mixed = JSON.stringify({
      ...JSON.parse(serializeWorkspaceSnapshot(snapshot())),
      trash: [null, 42, { id: 1, title: 'x', paras: [] }, withTrash.trash[0]],
    });
    expect(buildWorkspaceSnapshot(mixed)!.trash).toEqual(withTrash.trash);
    const badShapeObj = JSON.parse(serializeWorkspaceSnapshot(snapshot())) as Record<string, unknown>;
    badShapeObj.trash = 'oops';
    expect(buildWorkspaceSnapshot(JSON.stringify(badShapeObj))!.trash).toEqual([]);
  });
});

describe('legacy 迁移：buildLegacySnapshot / applyLegacySnapshot', () => {
  it('采集全部 legacy 键原始值并解析快照；往返后原始数据保留', () => {
    const s = makeStorage();
    const snap = snapshot();
    s.setItem(LS_KEYS.workspace, serializeWorkspaceSnapshot(snap));
    s.setItem(LS_KEYS.theme, 'graphite');
    s.setItem(LS_KEYS.fontSize, '17');

    const data = buildLegacySnapshot(s);
    expect(data.snapshot).toEqual(snap);
    // 全部 legacy 键都在 entries 里，未设置的为 null（保留原始状态，供归档）
    expect(Object.keys(data.entries).sort()).toEqual([...LEGACY_KEYS].sort());
    expect(data.entries[LS_KEYS.theme]).toBe('graphite');
    expect(data.entries[LS_KEYS.fontSize]).toBe('17');
    expect(data.entries[LS_KEYS.providers]).toBeNull();

    const target = makeStorage();
    const written = applyLegacySnapshot(data, target);
    expect(written).toBeGreaterThanOrEqual(3);
    expect(target.map.get(LS_KEYS.theme)).toBe('graphite');
    expect(target.map.get(LS_KEYS.fontSize)).toBe('17');
    // snapshot 优先写回规范化结果，往返稳定
    expect(buildWorkspaceSnapshot(target.map.get(LS_KEYS.workspace) ?? null)).toEqual(snap);
    expect(buildLegacySnapshot(target).snapshot).toEqual(snap);
  });

  it('无可用 workspace 时 snapshot 为 null，但原始键值仍被完整保留', () => {
    const s = makeStorage({ [LS_KEYS.workspace]: '{bad json', [LS_KEYS.lastDark]: 'paper' });
    const data = buildLegacySnapshot(s);
    expect(data.snapshot).toBeNull();
    expect(data.entries[LS_KEYS.workspace]).toBe('{bad json');
    expect(data.entries[LS_KEYS.lastDark]).toBe('paper');
    // apply 不写 null 键，坏 workspace 原样保留供归档，不伪造快照
    const target = makeStorage();
    applyLegacySnapshot(data, target);
    expect(target.map.get(LS_KEYS.workspace)).toBe('{bad json');
  });

  it('applyLegacySnapshot 在无存储时安全返回 0', () => {
    const data = buildLegacySnapshot(null);
    expect(applyLegacySnapshot(data, null)).toBe(0);
  });

  it('LocalStorageStore.importLegacy 写入并返回快照', async () => {
    const s = makeStorage({ [LS_KEYS.theme]: 'paper' });
    const store = new LocalStorageStore(s);
    const data = buildLegacySnapshot(makeStorage({
      [LS_KEYS.workspace]: serializeWorkspaceSnapshot(snapshot()),
      [LS_KEYS.theme]: 'paper',
    }));
    const got = await store.importLegacy(data);
    expect(got).toEqual(snapshot());
    expect(await store.loadWorkspace()).toEqual(snapshot());
  });
});

describe('MemoryVault', () => {
  it('存取删语义正确；trim 后空值不写入；hasSecret 不泄露值', async () => {
    const vault = new MemoryVault();
    expect(await vault.hasSecret('deepseek')).toBe(false);
    expect(await vault.getSecret('deepseek')).toBeNull();

    await vault.saveSecret('deepseek', '  sk-abc  ');
    expect(await vault.hasSecret('deepseek')).toBe(true);
    expect(await vault.getSecret('deepseek')).toBe('sk-abc'); // trim

    await vault.saveSecret('deepseek', '   ');
    expect(await vault.getSecret('deepseek')).toBe('sk-abc'); // 空值不覆盖

    await vault.deleteSecret('deepseek');
    expect(await vault.hasSecret('deepseek')).toBe(false);
    expect(await vault.getSecret('deepseek')).toBeNull();
  });

  it('绝不落盘：写入后假 storage 与 localStorage 均无密钥痕迹', async () => {
    // 注入一个会被所有 setItem 捕获的假 localStorage，断言 MemoryVault 从不触碰它
    const writes: Array<[string, string]> = [];
    const fake = {
      getItem: () => null,
      setItem: (k: string, v: string) => { writes.push([k, v]); },
    } as unknown as Storage;
    const prev = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true });
    try {
      const vault = new MemoryVault();
      await vault.saveSecret('acme', 'sk-TOP-SECRET-9527');
      expect(writes).toEqual([]);
      expect(await vault.getSecret('acme')).toBe('sk-TOP-SECRET-9527');
      // 内部状态也不含任何 storage 字段
      expect(Object.keys(vault as unknown as Record<string, unknown>)).toEqual(['secrets']);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { value: prev, configurable: true });
    }
  });
});
