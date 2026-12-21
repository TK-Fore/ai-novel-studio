import { describe, it, expect } from 'vitest';
import {
  BOOK_KEYS,
  LS_KEYS,
  LocalStorageStore,
  type KVStorage,
  type WorkspaceSnapshot,
} from '../data/workspace-store.js';

function makeStorage(seed: Record<string, string> = {}): KVStorage & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

const snapWith = (title: string): WorkspaceSnapshot => ({
  docs: [{ id: 'd1', title, paras: [{ id: 'p1', text: '正文一二三', ai: false }] }],
  activeId: 'd1',
  exportOpts: { indent: true, blank: true, skipEmpty: true },
  trash: [],
});

describe('WorksPort · LocalStorageStore 多书', () => {
  it('createWork / listWorks / openWork 切书互不污染', async () => {
    const s = makeStorage();
    const store = new LocalStorageStore(s);
    // 先在单书模式存一版内容（模拟老用户）
    await store.saveWorkspace(snapWith('默认书正文'));
    expect([...s.map.keys()]).toEqual([LS_KEYS.workspace]); // 零回归：单书只写 workspace 键

    const a = await store.createWork('w-a', 'A 书');
    const b = await store.createWork('w-b', 'B 书');
    expect(a).toBe('w-a');
    expect((await store.listWorks()).map((w) => w.id)).toEqual(['w-a', 'w-b']);

    // 打开 A，写入 A 独有正文
    await store.openWork('w-a');
    await store.saveWorkspace(snapWith('A 独有'));
    // 打开 B，应读到 B 自己的种子（不是 A 的内容）
    const bSnap = await store.openWork('w-b');
    expect(bSnap?.docs[0]?.title).toBe('第 1 章');
    await store.saveWorkspace(snapWith('B 独有'));
    // 切回 A，内容仍是 A 的
    const aSnap = await store.openWork('w-a');
    expect(aSnap?.docs[0]?.title).toBe('A 独有');
  });

  it('currentWorkId 随 openWork 更新，删除当前书后指向另一本', async () => {
    const s = makeStorage();
    const store = new LocalStorageStore(s);
    await store.createWork('w-a', 'A');
    await store.createWork('w-b', 'B');
    await store.openWork('w-b');
    expect(await store.currentWorkId()).toBe('w-b');
    await store.deleteWork('w-b');
    expect(await store.currentWorkId()).toBe('w-a');
    expect((await store.listWorks()).map((w) => w.id)).toEqual(['w-a']);
  });

  it('删除进回收站，可恢复；彻底删除与清空生效', async () => {
    const s = makeStorage();
    const store = new LocalStorageStore(s);
    await store.createWork('w-x', 'X 书');
    await store.openWork('w-x');
    await store.saveWorkspace(snapWith('要保留的正文'));
    await store.deleteWork('w-x');

    const trash = await store.listWorkTrash();
    expect(trash).toHaveLength(1);
    expect(trash[0]!.name).toBe('X 书');
    expect(trash[0]!.chapterCount).toBe(1);
    expect(s.map.has(BOOK_KEYS.workPrefix + 'w-x')).toBe(false);

    const rid = await store.restoreWork('w-x', 'w-x-new');
    expect(rid).toBe('w-x');
    const back = await store.openWork('w-x');
    expect(back?.docs[0]?.title).toBe('要保留的正文');
    expect(await store.listWorkTrash()).toHaveLength(0);

    // 再删，验证 purge 与 empty
    await store.deleteWork('w-x');
    await store.purgeWork('w-x');
    expect(await store.listWorkTrash()).toHaveLength(0);
    await store.createWork('w-y', 'Y');
    await store.deleteWork('w-y');
    await store.emptyWorkTrash();
    expect(await store.listWorkTrash()).toHaveLength(0);
  });

  it('置顶优先排序，rename/pin 生效', async () => {
    const s = makeStorage();
    const store = new LocalStorageStore(s);
    await store.createWork('w-1', '第一本');
    await store.createWork('w-2', '第二本');
    await store.pinWork('w-2', true);
    await store.renameWork('w-2', '改名后');
    const list = await store.listWorks();
    expect(list[0]!.id).toBe('w-2');
    expect(list[0]!.name).toBe('改名后');
    expect(list[0]!.pinned).toBe(true);
  });

  it('损坏的 works 索引不抛异常，回退空索引', async () => {
    const s = makeStorage({ [BOOK_KEYS.works]: '{not json' });
    const store = new LocalStorageStore(s);
    expect(await store.listWorks()).toEqual([]);
    expect(await store.currentWorkId()).toBe('default');
  });
});
