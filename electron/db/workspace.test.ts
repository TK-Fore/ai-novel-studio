/**
 * electron/db/workspace.test.ts —— 对齐旧 `db.rs` 的 11 条工作区/多书测试。
 *
 * 命名约定：**顶层 `it('…')`**（不包 describe），因为基线 rustMapping 的 `vitestId`
 * 形如 `electron/db/workspace.test.ts::空库读出 null 与默认值`（vitest fullName = describe 空格 it 拼接，
 * 无 describe 时 fullName 恰为 it 名），必须逐字一致。
 */

import { expect, it } from 'vitest';
import { Database } from './index.js';
import { DEFAULT_WORK_ID, SCHEMA_VERSION } from './schema.js';
import type { ProviderConfig, WorkspaceSnapshot } from './types.js';

function sampleSnapshot(): WorkspaceSnapshot {
  return {
    docs: [
      {
        id: 'd1',
        title: '第 1 章 雨夜',
        paras: [
          { id: 'p1', text: '雨下了整夜。', ai: false },
          { id: 'p2', text: '他推开门。', ai: true },
        ],
      },
      {
        id: 'd2',
        title: '第 2 章 钥匙',
        paras: [{ id: 'p3', text: '钥匙在桌上。', ai: false }],
      },
    ],
    activeId: 'd2',
    exportOpts: { indent: true, blank: false, skipEmpty: true },
    trash: [],
  };
}

it('空库读出 null 与默认值', () => {
  const db = Database.openInMemory();
  expect(db.workspaceLoad()).toBeNull();
  expect(db.providersList()).toEqual([]);
  expect(db.selectionGet()).toEqual({ kind: 'mock' });
  expect(db.currentWorkId()).toBe(DEFAULT_WORK_ID);
  db.close();
});

it('写入后读回逐字段相等（含 origin 映射）', () => {
  const db = Database.openInMemory();
  const snap = sampleSnapshot();
  db.workspaceSave(snap);
  const loaded = db.workspaceLoad();
  expect(loaded).toEqual(snap);
  // 人工确认 origin 映射：p2 是 ai，其余 user
  expect(loaded!.docs[0]!.paras[1]!.ai).toBe(true);
  expect(loaded!.docs[0]!.paras[0]!.ai).toBe(false);
  db.close();
});

it('整树替换且 position 有序', () => {
  const db = Database.openInMemory();
  db.workspaceSave(sampleSnapshot());
  const next: WorkspaceSnapshot = {
    docs: [
      {
        id: 'd9',
        title: '只留一章',
        paras: [
          { id: 'p9', text: '第一段', ai: false },
          { id: 'p10', text: '第二段', ai: true },
        ],
      },
    ],
    activeId: 'd9',
    exportOpts: sampleSnapshot().exportOpts,
    trash: [],
  };
  db.workspaceSave(next);
  const loaded = db.workspaceLoad()!;
  expect(loaded).toEqual(next);
  expect(loaded.docs).toHaveLength(1);
  expect(loaded.docs[0]!.paras.map((p) => p.id)).toEqual(['p9', 'p10']);
  db.close();
});

it('事务失败回滚后旧数据仍在', () => {
  const db = Database.openInMemory();
  const good = sampleSnapshot();
  db.workspaceSave(good);

  // 构造重复章节 id（违反 PRIMARY KEY）：插入到一半失败 → 事务回滚 → 旧数据仍在
  const bad: WorkspaceSnapshot = sampleSnapshot();
  bad.docs.push({
    id: 'd1', // 与第一份重复
    title: '重复章节',
    paras: [{ id: 'pX', text: 'x', ai: false }],
  });
  expect(() => db.workspaceSave(bad)).toThrow();
  // 回滚后状态必须与第一次保存完全一致
  expect(db.workspaceLoad()).toEqual(good);
  db.close();
});

it('provider 往返且表结构无密钥列', () => {
  const db = Database.openInMemory();
  const list: ProviderConfig[] = [
    {
      id: 'deepseek',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      protocol: 'openai-chat',
      models: [
        { id: 'deepseek-chat' },
        { id: 'deepseek-reasoner', label: 'R1' },
      ],
    },
    {
      id: 'ollama-local',
      name: '本机 Ollama',
      baseUrl: 'http://127.0.0.1:11434',
      protocol: 'ollama-native',
      models: [{ id: 'llama3.2:latest' }],
    },
  ];
  db.providersSave(list);
  expect(db.providersList()).toEqual(list);

  // 误传的 apiKey 不会入库：写库只按白名单字段取值，多余字段被丢弃
  const withKey = {
    id: 'x',
    name: 'X',
    baseUrl: 'https://x.example/v1',
    protocol: 'openai-chat',
    models: [],
    apiKey: 'not-a-real-key',
  } as unknown as ProviderConfig;
  db.providersSave([withKey]);
  const stored = db.providersList();
  expect(stored).toHaveLength(1);
  expect(JSON.stringify(stored)).not.toContain('apiKey');
  expect(JSON.stringify(stored)).not.toContain('not-a-real-key');

  // provider_configs 表结构中不存在密钥列
  const cols = db.columnsOf('provider_configs');
  expect(cols.some((c) => c.toLowerCase().includes('key'))).toBe(false);
  expect(cols.some((c) => c.toLowerCase().includes('secret'))).toBe(false);
  db.close();
});

it('selection 往返', () => {
  const db = Database.openInMemory();
  const sel = { kind: 'provider', providerId: 'deepseek', modelId: 'deepseek-chat' } as const;
  db.selectionSet(sel);
  expect(db.selectionGet()).toEqual(sel);
  db.selectionSet({ kind: 'mock' });
  expect(db.selectionGet()).toEqual({ kind: 'mock' });
  db.close();
});

it('无 trash 字段的快照读出空回收站', () => {
  const db = Database.openInMemory();
  // 旧调用方可能不传 trash（TS 侧类型要求，但运行时可能缺字段）
  const legacy = {
    docs: [{ id: 'd1', title: 't', paras: [{ id: 'p1', text: 'x', ai: false }] }],
    activeId: 'd1',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
  } as unknown as WorkspaceSnapshot;
  db.workspaceSave(legacy);
  const loaded = db.workspaceLoad()!;
  expect(loaded.trash).toEqual([]);
  db.close();
});

it('打开库即建全量 schema（含 trash_*），无需 v1 升级路径', () => {
  const db = Database.openInMemory();
  // 新库建表即全量：每张表都在，schema_version 从 1 起
  for (const table of [
    'works',
    'book_trash',
    'chapters',
    'paragraphs',
    'trash_chapters',
    'trash_paragraphs',
    'provider_configs',
    'model_selection',
    'app_prefs',
    'migration_meta',
  ]) {
    expect(() => db.countRows(table)).not.toThrow();
  }
  expect(db.schemaVersion()).toBe(SCHEMA_VERSION);
  // 不再有 migration_archive（取消 Tauri → Electron 迁移）
  expect(() => db.countRows('migration_archive')).toThrow();
  // trash 表可正常保存 / 读取回收站
  const snap = sampleSnapshot();
  snap.trash = [
    {
      id: 'd8',
      title: '回收站章节',
      origIndex: 1,
      deletedAt: 1_234_567_890,
      paras: [{ id: 'p9', text: '回收内容', ai: true }],
    },
  ];
  db.workspaceSave(snap);
  expect(db.workspaceLoad()).toEqual(snap);
  db.close();
});

it('保存一本书不影响其它书', () => {
  const db = Database.openInMemory();
  // 默认作品写入两章
  const a = sampleSnapshot();
  db.workspaceSave(a);
  // 新建第二本
  db.workCreate('第二本', 'w2');
  expect(db.currentWorkId()).toBe(DEFAULT_WORK_ID);
  // 切到第二本，改成一章不同内容并保存
  db.setCurrentWork('w2');
  const b = db.workspaceLoad()!;
  b.docs[0]!.title = '第二本的章';
  b.docs[0]!.paras[0]!.text = '第二本独有正文';
  db.workspaceSave(b);
  // 切回默认作品，内容应原封不动（多书改造最关键的回归点）
  db.setCurrentWork(DEFAULT_WORK_ID);
  expect(db.workspaceLoad()).toEqual(a);
  // 第二本也仍是自己的内容
  db.setCurrentWork('w2');
  expect(db.workspaceLoad()).toEqual(b);
  db.close();
});

it('works 列表返回元数据与排序', () => {
  const db = Database.openInMemory();
  db.workspaceSave(sampleSnapshot()); // default：2 章，含 ai 段落
  db.workCreate('乙书', 'w-b');
  db.workCreate('甲书', 'w-a');
  db.workPin('w-a', true);
  const list = db.worksList();
  expect(list).toHaveLength(3);
  // 置顶的甲书排第一
  expect(list[0]!.name).toBe('甲书');
  expect(list[0]!.pinned).toBe(true);
  expect(list[0]!.chapterCount).toBe(1);
  // default 有 2 章；“雨下了整夜。”(6) + “他推开门。”(5) + “钥匙在桌上。”(6) 按字符计
  const def = list.find((w) => w.id === DEFAULT_WORK_ID)!;
  expect(def.chapterCount).toBe(2);
  expect(def.charCount).toBe(6 + 5 + 6);
  db.close();
});

it('删当前书回退 current_work_id', () => {
  const db = Database.openInMemory();
  db.workspaceSave(sampleSnapshot());
  db.workCreate('另一本', 'w-next');
  db.setCurrentWork('w-next');
  // 删除当前作品后，current 应自动指向剩下的 default
  db.workDelete('w-next');
  expect(db.currentWorkId()).toBe(DEFAULT_WORK_ID);
  expect(db.workspaceLoad()).not.toBeNull();
  db.close();
});