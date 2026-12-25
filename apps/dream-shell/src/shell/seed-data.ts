/**
 * 离线模板种子数据（阶段 3 从 app.js 顶部常量区抽出，纯数据 + 纯函数，零 DOM 依赖）。
 *
 * - P1..Q2：初始两章正文（旧 app.js 的 mock 文案，字面量逐字照旧）
 * - SCRIPTED / GHOSTS：选中改写候选 / 段尾续写候选的离线脚本
 * - fallbackCandidates / candidatesFor / ghostCandidates：候选选取纯函数
 * - DREAM_STEPS_D1 / genericSteps：梦境脚本模式步骤表（文档 d1 专属 / 其余文档通用）
 *
 * 不依赖 app.js 的闭包状态；app.js 通过 import 复用同一份引用（不可改名遮蔽）。
 */

export const P1 = '雨夜。林澈推开废弃实验室的门，冷气扑面而来。';
export const P2 = '展柜里躺着一枚刻着林家纹章的钥匙，铜面被摩挲得发亮。他记得这枚钥匙——十二年前，母亲把它系在他颈上，说「别弄丢」。';
export const P3 = '他伸手，指尖碰到冰凉的柜面。';
export const Q1 = '走廊尽头的灯坏了，只剩一截忽明忽暗的光。';
export const Q2 = '钥匙在掌心硌出一道红印。';

export const SCRIPTED: Record<string, Record<string, string[]>> = {};
SCRIPTED[P1] = {
  '改写': [
    '雨声砸在铁皮棚上。林澈推开废弃实验室的门，一股冷气迎面扑来。',
    '夜雨未停。林澈推门走进废弃的实验室，冷气霎时裹住全身。',
    '门轴吱呀一声。林澈踏进废弃实验室，雨夜的冷气扑面而来。',
    '雨夜。林澈推开那扇生锈的门，冷气像一堵墙撞在他脸上。'
  ],
  '扩写': [
    '雨夜。林澈推开废弃实验室的门，生锈的合页吱呀作响，冷气扑面而来，灯管在他头顶闪了一下。',
    '雨夜。林澈推开废弃实验室的门，雨水顺着屋檐滴在他肩上，冷气扑面而来，像有人从里面推了他一把。',
    '雨夜，风从走廊尽头灌进来。林澈推开废弃实验室的门，冷气扑面而来，灰尘在门缝里打着旋。'
  ],
  '精简': [
    '雨夜。林澈推开实验室的门，冷气扑面。',
    '雨夜，林澈推门，冷气扑面。',
    '雨夜里，林澈推开了废弃实验室的门。'
  ],
  '续写': [
    P1 + '门缝里透出一线冷光，落在他的鞋尖上。',
    P1 + '他下意识屏住呼吸，听见自己的心跳。',
    P1 + '远处传来拖椅子的声音，一下，又一下。'
  ]
};
SCRIPTED[P2] = {
  '改写': [
    '展柜里躺着一枚刻着林家纹章的钥匙，铜面磨得发亮。他认得它——十二年前，母亲亲手把它系在他颈上，只说了一句「别弄丢」。',
    '玻璃柜里搁着一枚钥匙，铜面上刻着林家的纹章，被摩挲得温润发亮。十二年前母亲把它系在他颈上，说过「别弄丢」。',
    '那是一枚黄铜钥匙，纹章属于林家，边缘已被摩挲得发亮。他记得十二年前母亲把它系在他颈上时说的那句「别弄丢」。'
  ],
  '扩写': [
    '展柜里躺着一枚刻着林家纹章的钥匙，铜面被摩挲得发亮，齿口却磨得有些秃了。他记得这枚钥匙——十二年前，母亲把它系在他颈上，系的是红绳，说「别弄丢」。',
    '展柜里躺着一枚刻着林家纹章的钥匙，铜面被摩挲得发亮，像被人攥在手心许多年。他记得这枚钥匙——十二年前，母亲把它系在他颈上，说「别弄丢」，那时他刚过完七岁生日。',
    '展柜里躺着一枚刻着林家纹章的钥匙，铜面被摩挲得发亮，罩着一层薄灰。他记得这枚钥匙——十二年前，母亲把它系在他颈上，手指是抖的，说「别弄丢」。'
  ],
  '精简': [
    '展柜里躺着一枚林家纹章的钥匙。十二年前，母亲把它系在他颈上。',
    '一枚铜钥匙躺在展柜里，他记得它，也记得那句「别弄丢」。',
    '钥匙上的纹章属于林家，十二年前母亲亲手替他系上。'
  ],
  '续写': [
    P2 + '后来他确实没弄丢，却先弄丢了母亲。',
    P2 + '那年冬天之后，他再没见过这枚钥匙。',
    P2 + '他以为自己早就忘了它的样子。'
  ]
};
SCRIPTED[P3] = {
  '改写': [
    '他伸出手，指尖轻轻抵上冰凉的柜面。',
    '指尖触到柜面的那一刻，凉意顺着指节爬了上来。',
    '他抬手探过去，柜面冷得像一块冰。'
  ],
  '扩写': [
    '他伸手，指尖碰到冰凉的柜面，一层薄灰沾在指腹上，凉意顺着指节往上爬。',
    '他伸手，指尖碰到冰凉的柜面，灯管在头顶闪了一下，影子跟着晃了晃。',
    '他伸手，指尖碰到冰凉的柜面，玻璃上映出半张模糊的脸。'
  ],
  '精简': [
    '他伸手碰到柜面，一片冰凉。',
    '指尖触到柜面，凉得刺骨。',
    '他抬手，触到冰凉的柜面。'
  ],
  '续写': [
    P3 + '那层凉意顺着指尖钻上来，像一只手从里面按住了他。',
    P3 + '他在玻璃上看见自己的脸，模糊得像另一个人。',
    P3 + '柜里的钥匙，忽然轻轻震了一下。'
  ]
};
SCRIPTED[Q1] = {
  '改写': [
    '走廊尽头的灯坏了，只剩一截光忽明忽暗地悬在头顶。',
    '尽头的灯管早坏了，一截忽明忽暗的光勉强撑着走廊。',
    '走廊尽头那盏灯坏了，光一截一截地闪。'
  ],
  '扩写': [
    '走廊尽头的灯坏了，只剩一截忽明忽暗的光，把墙上的裂纹照得像一张蛛网。',
    '走廊尽头的灯坏了，只剩一截忽明忽暗的光，时不时发出电流的轻响。',
    '走廊尽头的灯坏了，只剩一截忽明忽暗的光，在积水的瓷砖上碎成几片。'
  ],
  '精简': ['走廊尽头的灯只剩一截微光。', '尽头的灯坏了，光忽明忽暗。'],
  '续写': [Q1 + '他数着脚下的地砖，一步一步往前走。', Q1 + '风声从楼梯间灌上来，吹得灯影乱晃。']
};
SCRIPTED[Q2] = {
  '改写': [
    '钥匙在他掌心压出一道红印。',
    '掌心里，钥匙的齿口硌出一道通红。',
    '那枚钥匙在他手里攥得太久，留下一道红印。'
  ],
  '扩写': [
    '钥匙在掌心硌出一道红印，带着一点发麻的钝痛。',
    '钥匙在掌心硌出一道红印，他却攥得更紧了些。'
  ],
  '精简': ['钥匙硌红了掌心。', '掌心被钥匙硌出一道红印。'],
  '续写': [Q2 + '他把手插回口袋，没再摊开来看。', Q2 + '他松开手，红印过了好一会儿才消下去。']
};

export const GHOSTS: Record<string, string[]> = {};
GHOSTS[P1] = ['门缝里透出一线冷光，落在他的鞋尖上。', '他下意识屏住呼吸，听见自己的心跳声。', '远处传来拖椅子的声音，一下，又一下。'];
GHOSTS[P2] = ['后来他确实没弄丢，却先弄丢了母亲。', '他以为自己早就忘了它的样子。', '那年冬天之后，他再没见过它。'];
GHOSTS[P3] = ['那层凉意顺着指尖钻上来，像一只手从里面按住了他。', '他在玻璃上看见自己的脸，模糊得像另一个人。', '柜里的钥匙，忽然轻轻震了一下。'];
GHOSTS[Q1] = ['他数着脚下的地砖，一步一步往前走。', '风声从楼梯间灌上来，吹得灯影乱晃。'];
GHOSTS[Q2] = ['他把手插回口袋，没再摊开来看。', '他松开手，红印过了好一会儿才消下去。'];

export function fallbackCandidates(action: string, text: string): string[] {
  const t = text.trim().replace(/[。！？…]+$/, '');
  if (action === '续写') {
    return [t + '。空气忽然安静下来，像有人按下了暂停。', t + '。他停了一下，还是把手伸了过去。', t + '。远处传来一声轻响，再没有别的动静。'];
  }
  if (action === '扩写') {
    return [t + '，空气里有股铁锈味。', t + '，灯管在头顶闪了一下，又暗下去。', t + '，他的呼吸在冷空气里散成一团白雾。'];
  }
  if (action === '精简') {
    const parts = t.split('，');
    return [parts[0] + '。', parts.slice(0, 2).join('，') + '。', t.replace(/忽然|缓缓|轻轻|微微/g, '') + '。'];
  }
  return [t + '——那一刻，他忽然意识到有什么不对。', '后来他才明白，' + t + '。', t + '，只是当时谁也没有说破。'];
}
export function candidatesFor(action: string, selText: string, paraFull?: string): string[] {
  const s = selText.trim();
  const full = String(paraFull || '').trim();
  const fullEntry = SCRIPTED[full];
  const fullList = fullEntry ? fullEntry[action] : undefined;
  if (full && fullEntry && fullList && s.length >= full.length * 0.5) {
    return fullList.slice();
  }
  const entry = SCRIPTED[s];
  const list = entry ? entry[action] : undefined;
  if (list) return list.slice();
  return fallbackCandidates(action, s);
}
export function ghostCandidates(text: string): string[] {
  const t = text.trim();
  const hit = GHOSTS[t];
  if (hit) return hit.slice();
  return ['空气忽然安静下来，像有人按下了暂停。他停了一下，还是把手伸了过去。', '远处传来一声轻响，再没有别的动静。', '他下意识屏住呼吸，听见自己的心跳声一下比一下重。'];
}

export interface SeedEffect {
  type: 'add' | 'replace' | 'replaceLast' | 'remove';
  texts?: string[];
  text?: string;
  srcId?: string;
}
export interface SeedOption {
  title: string;
  desc: string;
  effects: SeedEffect[];
}
export interface SeedStep {
  narration: string;
  options: SeedOption[];
}

export const DREAM_STEPS_D1: SeedStep[] = [
  { narration: '他站在展柜前。下一步往哪推？', options: [
    { title: '发现钥匙不见了', desc: '柜门虚掩，里面空了', effects: [{ type: 'add', texts: ['柜门虚掩着，玻璃后面空空如也。钥匙不在了。', '林澈怔在原地，耳边只剩下自己粗重的呼吸。'] }] },
    { title: '展柜自己锁死', desc: '柜门「咔」一声扣紧', effects: [{ type: 'add', texts: ['「咔」的一声，柜门自己扣紧了。林澈伸手去掰，纹丝不动。'] }] },
    { title: '把第 2 段改写得更旧', desc: '钥匙上添一道干涸的暗红', effects: [{ type: 'replace', srcId: 'p2', text: '展柜里躺着一枚刻着林家纹章的钥匙，铜面磨得发乌，齿口沾着干涸的暗红。他确信自己从没见过这枚钥匙。' }] }
  ]},
  { narration: '钥匙的来历还悬着。下一步？', options: [
    { title: '门外有人走近', desc: '脚步声停在门口', effects: [{ type: 'add', texts: ['走廊尽头传来脚步声，不急不缓，停在了门外。', '门把被人从外面轻轻拧了一下。'] }] },
    { title: '他喊出母亲的名字', desc: '没有人应', effects: [{ type: 'add', texts: ['「妈？」他听见自己的声音在空屋子里散开，没有人应。'] }] },
    { title: '删掉第 3 段', desc: '去掉「指尖碰到柜面」', effects: [{ type: 'remove', srcId: 'p3' }] }
  ]},
  { narration: '脚步停下了。这一下要怎么接？', options: [
    { title: '把门拉开', desc: '走廊里空无一人', effects: [{ type: 'add', texts: ['他猛地拉开门。走廊里空无一人，只有一盏感应灯亮着。'] }] },
    { title: '先躲到实验台后', desc: '门被推开一条缝', effects: [{ type: 'add', texts: ['他矮身躲到实验台后，手心全是汗。', '门被推开了一条缝。'] }] },
    { title: '让感应灯熄灭', desc: '黑暗里有人笑了一声', effects: [{ type: 'add', texts: ['感应灯闪了两下，灭了。黑暗里，有人轻轻笑了一声。'] }] }
  ]},
  { narration: '这一段该收在哪儿？', options: [
    { title: '收在一句话', desc: '把意思点破', effects: [{ type: 'add', texts: ['他忽然明白，钥匙从来就不是用来开这扇门的。'] }] },
    { title: '收在一个动作', desc: '转身走进雨里', effects: [{ type: 'add', texts: ['林澈把钥匙攥进掌心，转身走进了雨里。'] }] },
    { title: '收在一个悬念', desc: '展柜里又响了一声', effects: [{ type: 'add', texts: ['身后，展柜里传来一声轻响，像有什么东西又回到了原位。'] }] }
  ]}
];
export function genericSteps(): SeedStep[] {
  return [
    { narration: '从这里往下推，往哪个方向走？', options: [
      { title: '推进一个动作', desc: '让他先动起来', effects: [{ type: 'add', texts: ['他停下手里的动作，转过身。', '窗外有车驶过，灯光在墙上一扫而过。'] }] },
      { title: '加一个阻碍', desc: '事情没那么顺', effects: [{ type: 'add', texts: ['门在这时响了一声——不是风。'] }] },
      { title: '改写最后一段', desc: '换个收法', effects: [{ type: 'replaceLast', text: '他站在原处，很久没有动。' }] }
    ]},
    { narration: '还差一个落点。', options: [
      { title: '收在一句话', desc: '把意思点破', effects: [{ type: 'add', texts: ['他忽然明白，有些门推开之后，就再也关不上了。'] }] },
      { title: '收在一个声音', desc: '留个余味', effects: [{ type: 'add', texts: ['身后传来一声轻响。'] }] },
      { title: '收在一个决定', desc: '让这一步落地', effects: [{ type: 'add', texts: ['他把门带上，转身往楼下走。'] }] }
    ]}
  ];
}
