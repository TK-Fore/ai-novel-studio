/**
 * 演示夹具：梦境模式默认场景（近未来科幻·悬疑·林澈）。
 * 供 npm run dream 与浏览器 Shell 共用，保证两种入口行为一致。
 * 模板提案一律标 origin='template'（非 AI 生成）。
 */

import type {
  DreamScope,
  DreamTone,
  EventSeed,
  Proposal,
} from '@novel/dream-core';

export const SCOPE: DreamScope = { projectId: 'p-dream', branchId: 'main', timelineId: 'T1' };

export const TONE: DreamTone = {
  genre: '近未来科幻',
  theme: '记忆与身份',
  style: '冷峻、克制',
  protagonist: '林澈，一名记忆有缺口的鉴证师',
  pov: '第三人称限知',
  raw: '近未来科幻·悬疑·双主角',
};

export const ENTITIES: Array<{ entityId: string; entityType: EventSeed['entityType']; label?: string }> = [
  { entityId: 'linche', entityType: 'character', label: '林澈，主角，记忆有缺口的鉴证师（叙事正文里称「林澈」）' },
  { entityId: 'key', entityType: 'item', label: '刻着林家纹章的旧钥匙，关键道具' },
  { entityId: 'lab', entityType: 'location', label: '废弃实验室，主场景（lab 是地点实体）' },
  { entityId: 'shen', entityType: 'character', label: '沈，另一名角色，可逐步登场' },
  { entityId: 'plot_discovery', entityType: 'plot', label: '主线伏笔线「发现」：照片、纹章与缺失记忆的真相' },
];

/**
 * 起点事件：林澈出生、钥匙初始归属、实验室命名。
 * 注意：不预设 key.location 的无限区间——否则第 12 刻「取出钥匙」会与
 * 起点位置无限区间重叠触发 H1。钥匙位置留到梦境第②步首次写入。
 */
export const ORIGIN: EventSeed[] = [
  { id: 'o-birth', entityId: 'linche', entityType: 'character', attribute: 'alive', value: true, storyTime: 1, type: 'birth' },
  { id: 'o-keyowner', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche', storyTime: 2 },
  { id: 'o-labname', entityId: 'lab', entityType: 'location', attribute: 'name', value: '废弃实验室', storyTime: 1 },
];

/** 第一轮模板提案。 */
export const PROPOSAL_1: Proposal = {
  narration: '雨夜。林澈刷开废弃实验室的门，冷气扑面。展柜里躺着一枚刻着林家纹章的钥匙。',
  origin: 'template',
  followUp: '先拿钥匙，还是先看看展柜里还有什么？',
  choices: [
    {
      id: 'c-take-key',
      title: '取出钥匙',
      narration: '你摘下钥匙，指腹触到冰冷的纹章。',
      consequences: ['第 12 刻 · key.location = linche（钥匙从展柜转移到林澈手中）'],
      origin: 'template',
      events: [{
        id: 'e-take-key', entityId: 'key', entityType: 'item', attribute: 'location',
        value: 'linche', storyTime: 12, valid: { from: 12, to: null },
        causeEventIds: [],
      }],
    },
    {
      id: 'c-check-display',
      title: '细看展柜',
      narration: '展柜底层压着一张照片，背面写着「S」。',
      consequences: ['第 12 刻 · plot_discovery.status = found（发现伏笔：署名 S 的照片）'],
      origin: 'template',
      events: [{
        id: 'e-find-photo', entityId: 'plot_discovery', entityType: 'plot', attribute: 'status',
        value: 'found', storyTime: 12, valid: { from: 12, to: null },
      }],
    },
  ],
};

/** 第二轮模板提案。 */
export const PROPOSAL_2: Proposal = {
  narration: '钥匙到手，走廊尽头传来脚步声——另一个人影停在门口。',
  origin: 'template',
  followUp: '要主动搭话，还是退回阴影里观察？',
  choices: [
    {
      id: 'c-greet',
      title: '主动搭话',
      narration: '「你也为了那枚钥匙来的？」对方没有回答。',
      consequences: ['第 14 刻 · shen.role = stranger（新角色「沈」以陌生人身份登场）'],
      origin: 'template',
      events: [{
        id: 'e-shen-appear', entityId: 'shen', entityType: 'character', attribute: 'role',
        value: 'stranger', storyTime: 14, valid: { from: 14, to: null },
      }],
    },
    {
      id: 'c-retreat',
      title: '退回阴影',
      narration: '你屏住呼吸，对方从你面前走过。',
      consequences: ['第 14 刻 · linche.location = lab_hall（林澈转移到走廊阴影处）'],
      origin: 'template',
      events: [{
        id: 'e-retreat', entityId: 'linche', entityType: 'character', attribute: 'location',
        value: 'lab_hall', storyTime: 14, valid: { from: 14, to: null },
      }],
    },
  ],
};

/** 冲突提案：钥匙 owner 归「shen」但钥匙已被林澈持有 → 触发 H6/H1。 */
export const CONFLICT_PROPOSAL: Proposal = {
  narration: '沈伸手：「钥匙该归我。」',
  origin: 'template',
  followUp: '要让钥匙改归沈吗？这会与你此前「钥匙归林澈」的设定冲突。',
  choices: [{
    id: 'c-hand-over',
    title: '交出钥匙（会冲突）',
    narration: '你把钥匙递过去——但同一时刻钥匙不能有两个主人。',
    consequences: ['第 12 刻 · key.owner = shen 与已落库的 key.owner = linche 重叠'],
    origin: 'template',
    events: [{
      id: 'e-key-shen', entityId: 'key', entityType: 'item', attribute: 'owner',
      value: 'shen', storyTime: 12, valid: { from: 12, to: null },
    }],
  }],
};

/** 无 key 时按此脚本逐轮吐出模板提案。 */
export const MOCK_SCRIPT: Proposal[] = [PROPOSAL_1, PROPOSAL_2, CONFLICT_PROPOSAL];
