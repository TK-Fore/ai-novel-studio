/* AI 小说工坊 · 双模式创作工作台（v0.1）
 * 行为来源：设计原型《双模式工作台_全交互》；单文件自包含，不依赖框架与网络。
 * 段落编辑（一段一行 / Enter 才开新段）· 段尾主动续写 ghost · 选中工具条
 * · 梦境（抉择）暂存稿与确定合并 · 导出 TXT/Markdown 排版 · 移动端抽屉/底栏/软键盘。
 * 模型：设置里的「当前模型 / 模型提供商」（model-settings）可接入真实接口；
 * 未配置或调用失败时自动退回本文件内的离线模板脚本。
 */
import { initModelSettings, getActiveAdapter, getModelSummary } from './model-settings.ts';
import {
  initErrorLog,
  recordError,
  getErrorLog,
  getErrorLogText,
  clearErrorLog,
  formatLogTime,
} from './error-log.ts';
import { saveWorkspaceToDesktop } from '../data/desktop-bootstrap.ts';
import { createWorkspaceStore } from '../data/electron-store.ts';
import { createIdSeq, healDocumentIds } from './id-seq.ts';
import { createUpdater, describeState } from './app-updater.ts';
import {
  applyContinuation,
  buildContinuationRequest,
  cleanContinuation,
  resolveAnchor,
  stripRepeatedPrefix,
  ghostBadgeText,
  ghostMultiCandidates,
  prepareContinuation,
  requestContinuation,
  recordChoice,
} from './continuation.ts';
import {
  openStylePanelState,
  stylePanelLoading,
  stylePanelWithCard,
  stylePanelFailed,
  STYLE_COPY,
  splitPlan,
} from '../ui/features/continuation/state.ts';
import { renderStylePanel } from '../ui/features/continuation/view.ts';
import { bindStylePanel } from '../ui/features/continuation/bind.ts';
import { createLocalStyleCardRepo } from '../data/style-card-store.ts';
import {
  moveDocToTrash,
  restoreTrashEntry,
  sanitizeTrashEntries,
  purgeTrashEntry,
  clearTrash,
} from './trash.ts';
import { layerStack } from '../ui/services/layer-stack.ts';
import { blockedFor, blockersFromDom } from '../ui/services/overlays.ts';
import {
  placeAfter as placeAfterPoint,
  placeMenu,
  isInPane,
  applyPoint,
  createRafScheduler,
} from '../ui/services/anchor.ts';
import { createUndoStack, undoOnce } from '../ui/services/undo.ts';
import { createViewport } from '../ui/services/viewport.ts';
import { STORAGE_KEYS, lastThemeKey } from '../ui/services/persist.ts';
import { toast } from '../ui/features/feedback/toast-bridge.ts';
import { mountFeedback } from '../ui/features/feedback/FeedbackIsland.tsx';
import { createDialogHost } from '../ui/kit/dialog.ts';

(function () {
  'use strict';

  // 错误日志先就位：后面所有 catch 与设置弹窗里的「错误日志」都依赖它
  initErrorLog();

  /* ================= 工具 ================= */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  // id 序号全局分配器：重载存档时会把已有序号吸收进来（见下方 healDocumentIds），
  // 避免新 id 与既有 d1 / p1… 相撞。
  var idSeq = createIdSeq();
  function uid(p) { return idSeq.next(p); }
  function textLen(s) { return Array.from(String(s).replace(/\s/g, '')).length; }

  // 全局反馈层（F1）：toast 走 React 岛（kit/react；常量仍源 kit/toast.ts），toast 是桥的同名薄壳
  mountFeedback(document.getElementById('reactToast'));

  /* ================= 数据 ================= */
  var P1 = '雨夜。林澈推开废弃实验室的门，冷气扑面而来。';
  var P2 = '展柜里躺着一枚刻着林家纹章的钥匙，铜面被摩挲得发亮。他记得这枚钥匙——十二年前，母亲把它系在他颈上，说「别弄丢」。';
  var P3 = '他伸手，指尖碰到冰凉的柜面。';
  var Q1 = '走廊尽头的灯坏了，只剩一截忽明忽暗的光。';
  var Q2 = '钥匙在掌心硌出一道红印。';

  var SCRIPTED = {};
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

  var GHOSTS = {};
  GHOSTS[P1] = ['门缝里透出一线冷光，落在他的鞋尖上。', '他下意识屏住呼吸，听见自己的心跳声。', '远处传来拖椅子的声音，一下，又一下。'];
  GHOSTS[P2] = ['后来他确实没弄丢，却先弄丢了母亲。', '他以为自己早就忘了它的样子。', '那年冬天之后，他再没见过它。'];
  GHOSTS[P3] = ['那层凉意顺着指尖钻上来，像一只手从里面按住了他。', '他在玻璃上看见自己的脸，模糊得像另一个人。', '柜里的钥匙，忽然轻轻震了一下。'];
  GHOSTS[Q1] = ['他数着脚下的地砖，一步一步往前走。', '风声从楼梯间灌上来，吹得灯影乱晃。'];
  GHOSTS[Q2] = ['他把手插回口袋，没再摊开来看。', '他松开手，红印过了好一会儿才消下去。'];

  function fallbackCandidates(action, text) {
    var t = text.trim().replace(/[。！？…]+$/, '');
    if (action === '续写') {
      return [t + '。空气忽然安静下来，像有人按下了暂停。', t + '。他停了一下，还是把手伸了过去。', t + '。远处传来一声轻响，再没有别的动静。'];
    }
    if (action === '扩写') {
      return [t + '，空气里有股铁锈味。', t + '，灯管在头顶闪了一下，又暗下去。', t + '，他的呼吸在冷空气里散成一团白雾。'];
    }
    if (action === '精简') {
      var parts = t.split('，');
      return [parts[0] + '。', parts.slice(0, 2).join('，') + '。', t.replace(/忽然|缓缓|轻轻|微微/g, '') + '。'];
    }
    return [t + '——那一刻，他忽然意识到有什么不对。', '后来他才明白，' + t + '。', t + '，只是当时谁也没有说破。'];
  }
  function candidatesFor(action, selText, paraFull) {
    var s = selText.trim();
    var full = String(paraFull || '').trim();
    if (full && SCRIPTED[full] && SCRIPTED[full][action] && s.length >= full.length * 0.5) {
      return SCRIPTED[full][action].slice();
    }
    if (SCRIPTED[s] && SCRIPTED[s][action]) return SCRIPTED[s][action].slice();
    return fallbackCandidates(action, s);
  }
  function ghostCandidates(text) {
    var t = text.trim();
    if (GHOSTS[t]) return GHOSTS[t].slice();
    return ['空气忽然安静下来，像有人按下了暂停。他停了一下，还是把手伸了过去。', '远处传来一声轻响，再没有别的动静。', '他下意识屏住呼吸，听见自己的心跳声一下比一下重。'];
  }

  var DREAM_STEPS_D1 = [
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
  function genericSteps() {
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

  /* ================= 全局状态 ================= */
  var state = {
    docs: [
      { id: 'd1', title: '第 1 章 雨夜', paras: [
        { id: 'p1', text: P1, ai: false },
        { id: 'p2', text: P2, ai: false },
        { id: 'p3', text: P3, ai: false }
      ]},
      { id: 'd2', title: '第 2 章 钥匙', paras: [
        { id: 'p4', text: Q1, ai: false },
        { id: 'p5', text: Q2, ai: false }
      ]}
    ],
    activeId: 'd1',
    theme: 'graphite',
    exportOpts: { indent: true, blank: true, skipEmpty: true },
    // 章节回收站：删除只是移入这里，可恢复；彻底删除 / 清空才真正丢弃
    trash: []
  };
  var exFormat = 'txt';
  // 撤销栈：实现（上限 30 / 上限裁剪 / 空栈安全）在 ui/services/undo.ts，这里只留对象引用
  var undoStack = createUndoStack();

  /* ================= 多书 / 书架状态 =================
   * state.docs / state.activeId / state.trash 仍是「当前书」的镜像，
   * 编辑器既有 2600 行逻辑零改动；books[] 为内存缓存，异步镜像到 store（桌面 SQLite / 浏览器 localStorage）。 */
  var worksStore = createWorkspaceStore();
  var books = [];                 // 每项：{id,name,pinned,updatedAt,chapterCount,charCount,docs,activeDocId,trash}
  var currentBookId = '';
  var viewLayer = 'editor';       // 'editor' | 'shelf'
  var shelfView = 'grid', shelfSort = 'updated';
  var shelfBootstrapped = false;  // 启动引导是否完成（未完成前 persistNow 只写编辑器，不回写书）
  var shelfSaveTimer = null;

  /* ---- 文风卡仓（E3）----
   * 本地实现（localStorage + 内存兜底）；键名与读写都在 data/style-card-store.ts，
   * app.js 不写裸串。样本=当前书里「你自己写的段」（带 AI 标的段由 buildStyleCard 自己排除）。 */
  var styleRepo = createLocalStyleCardRepo({
    getBookId: function () { return currentBookId || 'local'; },
    getSamples: function () {
      var out = [];
      (state.docs || []).forEach(function (d) {
        (d.paras || []).forEach(function (pp, i) {
          if (!pp.ai && pp.text && pp.text.trim()) out.push({ chapter: d.title || '未命名', para: String(i + 1), text: pp.text, ai: false });
        });
      });
      return out;
    },
  });

  /* ================= 本地持久化（v0.1） =================
   * 作品、当前章节、导出排版与主题保存在 localStorage；
   * 首屏主题由 index.html 内联脚本预置，避免先白后黑。
   * 不联网、不上传；清除浏览器站点数据即清空。 */
  // 键名唯一注册处：ui/services/persist.ts 的 STORAGE_KEYS（值就是现网这 7 个键，一个都没改）
  var LS_THEME = STORAGE_KEYS.theme;
  var LS_WS = STORAGE_KEYS.workspace;

  /* 主题目录：暗色 3 套 + 明色 2 套；全部颜色在 shell.css 里按 data-theme 定义 */
  var THEME_LIST = [
    { id: 'graphite', name: '石墨靛', mode: 'dark' },
    { id: 'charcoal', name: '中性炭', mode: 'dark' },
    { id: 'contrast', name: '高对比', mode: 'dark' },
    { id: 'paper', name: '暖纸', mode: 'light' },
    { id: 'day', name: '素白', mode: 'light' }
  ];
  function themeInfo(id) {
    var alias = { dark: 'graphite', light: 'paper' };
    id = alias[id] || id;
    for (var i = 0; i < THEME_LIST.length; i++) if (THEME_LIST[i].id === id) return THEME_LIST[i];
    return THEME_LIST[0];
  }
  // 桌面（Tauri）下 main.js 在启动本脚本前已取回 SQLite 工作区快照并挂到 window：
  // 有就优先用它（SQLite 为权威来源，不再用 localStorage 覆盖）；浏览器下仍走原有读取。
  var desktopBootReady = typeof window !== 'undefined' && window.__WORKSPACE_BOOTSTRAP_READY__ === true;
  var desktopBootWs = desktopBootReady && window.__WORKSPACE_BOOTSTRAP__ ? window.__WORKSPACE_BOOTSTRAP__ : null;
  try {
    var savedTheme = localStorage.getItem(LS_THEME);
    if (savedTheme) state.theme = themeInfo(savedTheme).id;
    var savedWs = desktopBootReady ? desktopBootWs : JSON.parse(localStorage.getItem(LS_WS) || 'null');
    if (savedWs && Object.prototype.toString.call(savedWs.docs) === '[object Array]' && savedWs.docs.length) {
      var okDocs = savedWs.docs.filter(function (d) {
        return d && typeof d.id === 'string' && typeof d.title === 'string' &&
          Object.prototype.toString.call(d.paras) === '[object Array]';
      });
      if (okDocs.length) {
        state.docs = okDocs.map(function (d) {
          return { id: d.id, title: d.title, paras: d.paras.filter(function (p) {
            return p && typeof p.text === 'string';
          }).map(function (p) { return { id: String(p.id || uid('p')), text: p.text, ai: !!p.ai }; }) };
        });
        var hasActive = state.docs.some(function (d) { return d.id === savedWs.activeId; });
        state.activeId = hasActive ? savedWs.activeId : state.docs[0].id;
        if (savedWs.exportOpts) {
          ['indent', 'blank', 'skipEmpty'].forEach(function (k) {
            if (typeof savedWs.exportOpts[k] === 'boolean') state.exportOpts[k] = savedWs.exportOpts[k];
          });
        }
        // 回收站：旧存档没有 trash 字段 → []；逐条容错
        state.trash = sanitizeTrashEntries(savedWs.trash);
      }
    }
  } catch (e) {}
  // 加载存档或首次启动的默认文档都先吸收既有 id 序号并去重（对已 heal 的存档幂等）：
  // 新 id 不再撞 d1 / p1…；docs 在前、回收站在后，重复时保留 docs 的 id、重分配 trash 的 id；
  // 重复 doc 的后出现者换新 id，activeId 仍指向第一个。
  healDocumentIds(state.docs.concat(state.trash), idSeq);
  // 兜底：若存档章节 id 曾被 heal 重分配（如空串 id），先前算出的 activeId 可能悬空 → 回到第一章。
  if (state.docs.length && !state.docs.some(function (d) { return d.id === state.activeId; })) {
    state.activeId = state.docs[0].id;
  }
  var lastSavedSnap = '';
  function persistNow() {
    try {
      if (typeof syncActiveFromDom === 'function' && activeDoc()) syncActiveFromDom();
      var snap = JSON.stringify({ docs: state.docs, activeId: state.activeId, exportOpts: state.exportOpts, trash: state.trash });
      if (snap !== lastSavedSnap) {
        lastSavedSnap = snap;
        localStorage.setItem(LS_WS, snap);
      }
      localStorage.setItem(LS_THEME, state.theme);
      // 桌面（Tauri）下额外异步写 SQLite（fire-and-forget，内部按 JSON 去重 + 失败在下次 tick 重试）；
      // 浏览器下为 no-op，行为完全不变。
      saveWorkspaceToDesktop({ docs: state.docs, activeId: state.activeId, exportOpts: state.exportOpts, trash: state.trash });
      // 多书：把当前编辑器内容回写进内存里的当前书，并异步落盘到 store。
      if (shelfBootstrapped) {
        var cb = curBook();
        if (cb) {
          cb.docs = state.docs;
          cb.trash = state.trash;
          cb.activeDocId = state.activeId;
          cb.updatedAt = Date.now();
          queueShelfSave();
        }
      }
    } catch (e) {
      // 落盘失败（配额满 / 隐私模式）不打断写稿，但要有据可查；60s 内同文案去重，不会刷屏
      recordError('persist.local', e, 'localStorage');
    }
  }

  function activeDoc() { return state.docs.filter(function (d) { return d.id === state.activeId; })[0] || null; }
  function docById(id) { return state.docs.filter(function (d) { return d.id === id; })[0] || null; }

  /* ================= DOM 引用 ================= */
  var prose = $('#prose'), docTitle = $('#docTitle'), statsEl = $('#stats');
  var sbDoc = $('#sbDoc'), sbAi = $('#sbAi'), sbExport = $('#sbExport'), sbTheme = $('#sbTheme'), sbModel = $('#sbModel');
  var fsDec = $('#fsDec'), fsVal = $('#fsVal'), fsInc = $('#fsInc');
  var editorPane = $('#editorPane'), drawer = $('#drawer'), candList = $('#candList');
  var drawerTitle = $('#drawerTitle'), drawerContext = $('#drawerContext');
  var selToolbar = $('#selToolbar');
  var docListEl = $('#docList');
  var workbench = $('#workbench'), sidebar = $('.sidebar'), sideScrim = $('#sideScrim'), drawerScrim = $('#drawerScrim');
  var scrim = $('#scrim'), mTitle = $('#mTitle');
  var paraFab = $('#paraFab'), mDock = $('#mDock'), dockGhost = $('#dockGhost'), dockKb = $('#dockKb'), dockReady = $('#dockReady');
  var actionSheet = $('#actionSheet'), actionTitle = $('#actionTitle'), actionList = $('#actionList'), actionScrim = $('#actionScrim'), actionCancel = $('#actionCancel');
  var dreamTabs = $('#dreamTabs'), dreamBack = $('#dreamBack'), dreamMBar = $('#dreamMBar'), dreamMBMeta = $('#dreamMBMeta'), dreamMMerge = $('#dreamMMerge'), dreamMDiscard = $('#dreamMDiscard'), dreamTabStaged = $('#dreamTabStaged');
  var drawerApplyBtn = $('#drawerApplyBtn'), drawerGrabber = $('#drawerGrabber');
  var stylePanel = $('#stylePanel');   // 文风卡面板容器（E3；与候选抽屉共用 #drawer 壳）

  var mqXS = window.matchMedia('(max-width: 767px)');
  function isMobile() { return mqXS.matches; }
  function bindTap(el, fn) {
    if (!el) return;
    var lastTouch = 0;
    el.addEventListener('mousedown', function (e) { e.preventDefault(); });
    el.addEventListener('touchstart', function (e) { e.preventDefault(); }, { passive: false });
    el.addEventListener('touchend', function (e) { e.preventDefault(); lastTouch = Date.now(); fn(e); }, { passive: false });
    el.addEventListener('click', function (e) { if (Date.now() - lastTouch < 700) return; fn(e); });
  }

  /* ---- 视口 / 软键盘：--vvh / --kb / --vvt 唯一真源（实现见 ui/services/viewport.ts） ---- */
  var vv = window.visualViewport;
  var viewportSvc = createViewport({
    // manual：下方仍保留现网那两条 vv 监听（resize → syncViewport，scroll → scheduleFloatingUpdate），
    // 免得同一事件挂两份监听（会双跑一次 sync）
    manual: true,
    onSync: function () { if (isMobile()) updateGhostPill(); }
  });
  var vp = viewportSvc.state;
  function syncViewport() { return viewportSvc.sync(); }

  /* ---- 浮层栈：实现见 ui/services/layer-stack.ts（history 记录 / Esc 排序 / popstate） ----
   * pushLayer = 有历史记录的层（pushHistory）；Esc 由 layerStack.closeTop() 按 prio 关。 */
  function pushLayer(name, closeFn) { layerStack.pushHistory(name, closeFn); }
  function closeLayer(name) { return layerStack.close(name); }
  window.addEventListener('popstate', function () { layerStack.handlePopState(); });

  /* ================= 编辑器 ================= */
  function paraText(el) {
    var c = el.cloneNode(true);
    $$('.ghost', c).forEach(function (n) { n.remove(); });
    return (c.textContent || '').replace(/\u00a0/g, '').replace(/\s+$/, '');
  }

  function buildPara(p) {
    var el = document.createElement('p');
    el.className = 'para' + (p.ai ? ' is-ai' : '');
    el.dataset.id = p.id;
    el.textContent = p.text || '';
    return el;
  }

  function renderEditor() {
    var doc = activeDoc();
    if (!doc) return;
    if (!doc.paras.length) doc.paras.push({ id: uid('p'), text: '', ai: false });
    docTitle.value = doc.title;
    autoGrowTitle();
    prose.innerHTML = '';
    doc.paras.forEach(function (p) { prose.appendChild(buildPara(p)); });
    syncStats();
    hideToolbar();
    closeDrawer();
    removeGhost();
    lastAccept = null;
  }

  function autoGrowTitle() {
    if (!docTitle || docTitle.tagName !== 'TEXTAREA') return;
    docTitle.style.height = 'auto';
    docTitle.style.height = Math.max(34, docTitle.scrollHeight) + 'px';
  }

  function syncActiveFromDom() {
    var doc = activeDoc();
    if (!doc) return;
    // 把散落的裸文本节点收进段落
    Array.prototype.slice.call(prose.childNodes).forEach(function (n) {
      if (n.nodeType === 3 && n.textContent.trim()) {
        var p = document.createElement('p'); p.className = 'para';
        prose.insertBefore(p, n); p.appendChild(n);
      }
    });
    var els = Array.prototype.slice.call(prose.children);
    if (!els.length) {
      els = [buildPara({ id: uid('p'), text: '', ai: false })];
      prose.appendChild(els[0]);
    }
    doc.paras = els.map(function (el) {
      el.classList.add('para');
      if (!el.dataset.id) el.dataset.id = uid('p');
      return { id: el.dataset.id, text: paraText(el), ai: el.classList.contains('is-ai') };
    });
  }

  function syncStats() {
    var doc = activeDoc();
    if (!doc) return;
    var ps = doc.paras.filter(function (p) { return p.text.trim() !== ''; });
    var chars = 0;
    ps.forEach(function (p) { chars += textLen(p.text); });
    statsEl.textContent = ps.length + ' 段 · ' + chars + ' 字';
    var item = docListEl.querySelector('[data-doc-id="' + doc.id + '"] .doc-count');
    if (item) item.textContent = ps.length + ' 段';
    updateStatusBar();
  }
  function updateStatusBar() {
    var doc = activeDoc(); if (!doc) return;
    var ps = doc.paras.filter(function (p) { return p.text.trim() !== ''; });
    var chars = 0, aiN = 0, aiChars = 0;
    ps.forEach(function (p) { var n = textLen(p.text); chars += n; if (p.ai) { aiN++; aiChars += n; } });
    sbDoc.textContent = doc.title || '未命名';
    sbDoc.setAttribute('title', doc.title || '未命名');
    if (mTitle) mTitle.textContent = doc.title || '未命名';
    var pct = chars ? Math.round(aiChars / chars * 100) : 0;
    sbAi.textContent = aiN ? ('✦ AI ' + aiN + ' 段 · ' + pct + '%') : '✦ 暂无 AI 写入';
    sbAi.classList.toggle('is-on', aiN > 0);
    sbAi.setAttribute('title', aiN ? ('AI 写入 ' + aiN + ' 段 / 共 ' + ps.length + ' 段，占 ' + pct + '% 字数') : '正文里还没有 AI 写入的内容');
    var o = state.exportOpts;
    sbExport.textContent = (exFormat === 'md' ? 'Markdown' : 'TXT') + ' · ' + (o.indent ? '缩进' : '无缩进') + ' · ' + (o.blank ? '空行' : '无空行') + (o.skipEmpty ? '' : ' · 留空段');
    sbTheme.textContent = themeInfo(state.theme).name;
    sbTheme.setAttribute('title', '切换主题（当前：' + themeInfo(state.theme).name + '）');
  }
  function updateModelIndicator() {
    if (!sbModel) return;
    var s = getModelSummary();
    sbModel.textContent = s.text;
    sbModel.title = s.detail + '（点击打开设置）';
    sbModel.className = 'sb-item sb-model' + (s.tone === 'live' ? ' is-live' : s.tone === 'warn' ? ' is-warn' : '');
  }

  function pushUndo() {
    var doc = activeDoc();
    if (!doc) return;
    // 深拷贝仍在调用方（undo 快照的形状必须与存档一致）；上限 30 与裁剪在 services/undo
    undoStack.push({ docId: doc.id, title: doc.title, paras: JSON.parse(JSON.stringify(doc.paras)) });
  }
  function undo() {
    // 「找不到 doc 就丢弃这条、不再继续弹」的规则在 undoOnce 里（只有一份）
    var ok = undoOnce(undoStack, docById, function (snap, doc) {
      doc.title = snap.title;
      doc.paras = snap.paras;
      // 快照可能属于别的章：把 activeId 拨回它（与旧行为一致）
      if (state.activeId !== snap.docId) state.activeId = snap.docId;
    });
    if (!ok) return;
    renderDocList();
    renderEditor();
    toast('已撤销');
  }

  function placeCaretEnd(el) {
    var sel = window.getSelection(); if (!sel) return;
    var r = document.createRange();
    var last = el.lastChild;
    if (last && last.nodeType === 3) r.setStart(last, last.textContent.length);
    else r.selectNodeContents(el);
    r.collapse(false);
    sel.removeAllRanges(); sel.addRange(r);
  }

  function paraOf(node) {
    var el = node && node.nodeType === 3 ? node.parentElement : node;
    return el && el.closest ? el.closest('.para') : null;
  }

  /* ---- 选区工具条 ---- */
  var savedSel = null;
  function boundaryPara(node, offset, isEnd) {
    if (!node) return null;
    if (node.nodeType === 1 && node.classList && node.classList.contains('para')) {
      // 三击/整段选中时，Chrome 会把结束点落在下一段元素的 (para, 0)：归回上一段
      if (isEnd && offset === 0) {
        var prev = node.previousElementSibling;
        if (prev && prev.classList && prev.classList.contains('para')) return prev;
      }
      // 起点落在某段元素末尾：归到下一段
      if (!isEnd && offset >= node.childNodes.length) {
        var next = node.nextElementSibling;
        if (next && next.classList && next.classList.contains('para')) return next;
      }
      return node;
    }
    var p = paraOf(node);
    if (p) return p;
    // 选区边界在 #prose 这类容器上（如选中最后一段到末尾）
    if (node.childNodes && node.childNodes.length) {
      var idx = isEnd ? offset - 1 : offset;
      idx = Math.max(0, Math.min(node.childNodes.length - 1, idx));
      var child = node.childNodes[idx];
      if (child) { var cp = paraOf(child); if (cp) return cp; }
    }
    return null;
  }
  function offsetsInPara(para, range) {
    var full = paraText(para);
    var base = document.createRange();
    base.selectNodeContents(para);
    var cs = base.cloneRange();
    try { cs.setEnd(range.startContainer, range.startOffset); } catch (e) {}
    var ce = base.cloneRange();
    try { ce.setEnd(range.endContainer, range.endOffset); } catch (e) {}
    var from = Math.max(0, Math.min(full.length, cs.toString().length));
    var to = Math.max(0, Math.min(full.length, ce.toString().length));
    if (to < from) to = from;
    return { from: from, to: to };
  }
  function selectionInsideProse() {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    var r = sel.getRangeAt(0);
    var sp = boundaryPara(r.startContainer, r.startOffset, false);
    var ep = boundaryPara(r.endContainer, r.endOffset, true);
    if (!sp || !ep || sp !== ep || !sp.isConnected) return null;
    var off = offsetsInPara(sp, r);
    if (off.to <= off.from) return null;
    return { range: r, para: sp, from: off.from, to: off.to };
  }
  function updateToolbar() {
    var s = selectionInsideProse();
    if (!s) { savedSel = null; hideToolbar(); return; }
    var text = paraText(s.para).slice(s.from, s.to);
    if (!text.trim()) { savedSel = null; hideToolbar(); return; }
    savedSel = { para: s.para, from: s.from, to: s.to, text: text, range: s.range.cloneRange() };
    selToolbar.hidden = false;
    // Esc 栈里的选区工具条（prio 20，守卫层）：只在从隐藏变可见时登记，免得每次 move 都重推
    if (!layerStack.isOpen('sel')) layerStack.pushGuard('sel', function () { clearSelection(); hideToolbar(); });
    if (isMobile()) { selToolbar.style.left = ''; selToolbar.style.top = ''; return; }
    var rect = s.range.getBoundingClientRect();
    var tw = selToolbar.offsetWidth || 220, th = selToolbar.offsetHeight || 38;
    var left = Math.max(10, Math.min(window.innerWidth - tw - 10, rect.left + rect.width / 2 - tw / 2));
    var top = rect.bottom + 8;
    if (top + th > window.innerHeight - 10) top = Math.max(10, rect.top - th - 8);
    selToolbar.style.left = left + 'px';
    selToolbar.style.top = top + 'px';
  }
  function hideToolbar() { selToolbar.hidden = true; layerStack.close('sel'); }

  var selTimer = null;
  document.addEventListener('selectionchange', function () {
    if (isMobile()) {
      if (selTimer) clearTimeout(selTimer);
      selTimer = setTimeout(function () {
        selTimer = null;
        if (!drawer.classList.contains('open')) updateToolbar();
        updateGhostPill();
      }, 220);
      return;
    }
    if (!drawer.classList.contains('open')) updateToolbar();
    updateGhostPill();
  });
  prose.addEventListener('mouseup', function () { setTimeout(updateToolbar, 0); });
  prose.addEventListener('keyup', function (e) {
    if (e.shiftKey || (e.key && e.key.indexOf('Arrow') === 0)) setTimeout(updateToolbar, 0);
  });
  function doSelAct(act) {
    if (act === 'close') { clearSelection(); hideToolbar(); return; }
    if (!savedSel) return;
    if (isMobile()) { try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (e) {} }
    openDrawer(act);
  }
  selToolbar.addEventListener('mousedown', function (e) { e.preventDefault(); });
  var selTouchAt = 0, selTouchAct = null;
  selToolbar.addEventListener('touchstart', function (e) {
    var b = e.target.closest('.sel-act, #selClose');
    if (!b) return;
    e.preventDefault();
    selTouchAct = b.id === 'selClose' ? 'close' : b.getAttribute('data-act');
  }, { passive: false });
  selToolbar.addEventListener('touchend', function (e) {
    if (!selTouchAct) return;
    e.preventDefault();
    var act = selTouchAct; selTouchAct = null; selTouchAt = Date.now();
    doSelAct(act);
  }, { passive: false });
  selToolbar.addEventListener('click', function (e) {
    if (Date.now() - selTouchAt < 700) return;
    var b = e.target.closest('.sel-act');
    if (!b) { if (e.target.closest('#selClose')) doSelAct('close'); return; }
    doSelAct(b.getAttribute('data-act'));
  });
  function clearSelection() {
    var sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    savedSel = null;
  }

  /* ---- 候选抽屉 ----
     「续写」不走抽屉：选区工具条的「续写」在 openDrawer 最前面分流到 startGhostFlow（at=选区.to，只增不改）。 */
  // kind: null（改写族）/ 'cont'（连写 2/3 段）；cont 只对连写有效，改写族各字段一字不变
  var drawerState = { action: null, cands: [], idx: 0, sel: null, touched: false, loading: false, live: false, adapter: null, kind: null, cont: null, candParas: [] };
  var drawerSeq = 0;

  function shortErr(err) {
    var m = err && err.message ? String(err.message) : String(err);
    return m.length > 72 ? m.slice(0, 72) + '…' : m;
  }
  function candidateRequest(action, selText, paraFull, n) {
    var sys = '你是中文小说写作助手。只输出候选正文，不要解释，不要输出多余内容。';
    // 只用「改」组动作（改写/扩写/精简）——「续写」已分流到 startGhostFlow，不再经过抽屉。
    var ask = '请对下面这段小说做「' + action + '」，给出 ' + n + ' 个不同版本。每个版本单独一行，以「1. 」「2. 」开头，行内不要换行。\n\n原句：\n' + selText + '\n\n所在段落：\n' + paraFull;
    return {
      messages: [{ role: 'system', content: sys }, { role: 'user', content: ask }],
      temperature: 0.9,
      maxTokens: 700
    };
  }
  function parseCandidates(text, max) {
    var lines = String(text || '').replace(/\r/g, '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    var out = [];
    lines.forEach(function (l) {
      var m = l.match(/^(?:[-*•]\s*)?(?:\d+\s*[.、)）]\s*|版本\s*\d+\s*[:：]\s*)?(.*)$/);
      var v = (m ? m[1] : l).trim();
      v = v.replace(/^[「『“"'《]+/, '').replace(/[」』”"'》]+$/, '').trim();
      if (v && out.indexOf(v) < 0) out.push(v);
    });
    return out.slice(0, max);
  }
  function showDrawerShell() {
    var wasOpen = drawer.classList.contains('open');
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    workbench.classList.add('drawer-open');
    syncScrim();
    if (!wasOpen) pushLayer('cand', function () { closeDrawer(true); });
    hideToolbar();
  }
  function drawerContextText(sel) {
    // 章节标题来自用户输入：一律 createElement + textContent，不拼 innerHTML（防 <img onerror> 类注入）。
    drawerContext.textContent = '';
    drawerContext.appendChild(document.createTextNode('带入：'));
    var b = document.createElement('b');
    b.textContent = activeDoc().title || '未命名';
    drawerContext.appendChild(b);
    drawerContext.appendChild(document.createTextNode(' · 选区 ' + textLen(sel.text) + ' 字'));
  }

  function openDrawer(action) {
    if (!savedSel) return;
    // 「续写」= 接组（只增不改），不进抽屉：以选区尾为 at 就地起 ghost（先抓 savedSel，再清选区）。
    if (action === '续写') {
      var sel0 = savedSel, at0 = sel0.to;
      clearSelection();
      hideToolbar();
      startGhostFlow(sel0.para, at0);
      return;
    }
    removeGhost();
    var sel = savedSel;
    var paraFull = paraText(sel.para);
    var adapter = getActiveAdapter();
    var seq = ++drawerSeq;
    drawerContextText(sel);
    if (adapter) {
      var want = 4;
      drawerState = { action: action, cands: [], idx: 0, sel: sel, touched: false, loading: true, live: true, adapter: adapter, kind: null, cont: null, candParas: [] };
      drawerTitle.textContent = action + ' · 正在生成…';
      renderCands();
      showDrawerShell();
      adapter.generate(candidateRequest(action, sel.text, paraFull, want))
        .then(function (text) {
          if (seq !== drawerSeq || !drawerState.live) return;
          var cands = parseCandidates(text, want);
          if (!cands.length) throw new Error('模型返回为空');
          drawerState.loading = false;
          drawerState.cands = cands;
          drawerState.idx = 0;
          if (isMobile() && cands.length === 1) { applyCandidate(); return; }
          drawerTitle.textContent = action + ' · ' + cands.length + ' 个写法';
          renderCands();
        })
        .catch(function (err) {
          if (seq !== drawerSeq || !drawerState.live) return;
          if (err && err.name === 'AbortError') return;
          recordError('model.generate', err, 'drawer:' + action);
          toast('模型调用失败，已退回离线模板：' + shortErr(err));
          var cands = candidatesFor(action, sel.text, paraFull);
          drawerState.loading = false;
          drawerState.cands = cands;
          drawerState.idx = 0;
          if (isMobile() && cands.length === 1) { applyCandidate(); return; }
          drawerTitle.textContent = action + ' · ' + cands.length + ' 个写法';
          renderCands();
        });
      return;
    }
    var cands = candidatesFor(action, sel.text, paraFull);
    drawerState = { action: action, cands: cands, idx: 0, sel: sel, touched: false, loading: false, live: false, adapter: null, kind: null, cont: null, candParas: [] };
    if (isMobile() && cands.length === 1) { applyCandidate(); return; }
    drawerTitle.textContent = action + ' · ' + cands.length + ' 个写法';
    renderCands();
    showDrawerShell();
  }
  /** 连写方案的候选卡：卡头「方案 i · n 段 · 共 M 字」+ 正文（段落间空行）+ 来源徽标。 */
  function renderContCands() {
    if (drawerState.loading) {
      var ld = document.createElement('div');
      ld.className = 'cand-loading';
      ld.textContent = STYLE_COPY.planLoading;
      candList.appendChild(ld);
      return;
    }
    var src = (drawerState.cont && drawerState.cont.source === 'model') ? 'model' : 'template';
    drawerState.cands.forEach(function (text, i) {
      var paras = drawerState.candParas[i] || [text];
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'cand'; b.dataset.idx = String(i);
      b.dataset.active = i === drawerState.idx ? 'true' : 'false';
      b.dataset.source = src;
      var head = document.createElement('span'); head.className = 'cand-head';
      var idx = document.createElement('span'); idx.className = 'cand-idx'; idx.textContent = String(i + 1);
      var label = document.createElement('span'); label.className = 'cand-label';
      label.textContent = STYLE_COPY.planCardHead(i, paras);
      head.appendChild(idx); head.appendChild(label);
      if (src === 'template') {
        var badge = document.createElement('span'); badge.className = 'cand-src';
        badge.textContent = STYLE_COPY.localDraft;
        head.appendChild(badge);
      }
      var body = document.createElement('span'); body.className = 'cand-text plan-text'; body.textContent = text;
      b.appendChild(head); b.appendChild(body);
      b.addEventListener('click', function () {
        if (isMobile()) {
          if (drawerState.idx === i && drawerState.touched) { applyCandidate(); return; }
          drawerState.idx = i; drawerState.touched = true;
          Array.prototype.forEach.call(candList.children, function (c) { c.dataset.active = c === b ? 'true' : 'false'; });
          return;
        }
        drawerState.idx = i; applyCandidate();
      });
      candList.appendChild(b);
    });
  }
  function renderCands() {
    candList.innerHTML = '';
    if (drawerState.kind === 'cont') { renderContCands(); return; }
    if (drawerState.loading) {
      var ld = document.createElement('div');
      ld.className = 'cand-loading';
      ld.textContent = '正在调用 ' + (getModelSummary().text || '模型') + '，请稍候…';
      candList.appendChild(ld);
      return;
    }
    candList.innerHTML = '';
    drawerState.cands.forEach(function (c, i) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'cand'; b.dataset.idx = String(i);
      b.dataset.active = i === drawerState.idx ? 'true' : 'false';
      var head = document.createElement('span'); head.className = 'cand-head';
      var idx = document.createElement('span'); idx.className = 'cand-idx'; idx.textContent = String(i + 1);
      var delta = document.createElement('span'); delta.className = 'cand-delta';
      var d = textLen(c) - textLen(drawerState.sel.text);
      delta.textContent = (d >= 0 ? '+' : '') + d + ' 字';
      head.appendChild(idx); head.appendChild(delta);
      var txt = document.createElement('span'); txt.className = 'cand-text'; txt.textContent = c;
      b.appendChild(head); b.appendChild(txt);
      b.addEventListener('click', function () {
        if (isMobile()) {
          if (drawerState.idx === i && drawerState.touched) { applyCandidate(); return; }
          drawerState.idx = i; drawerState.touched = true;
          Array.prototype.forEach.call(candList.children, function (c) { c.dataset.active = c === b ? 'true' : 'false'; });
          return;
        }
        drawerState.idx = i; applyCandidate();
      });
      candList.appendChild(b);
    });
  }
  function moveCand(d) {
    var n = drawerState.cands.length; if (!n) return;
    drawerState.idx = (drawerState.idx + d + n) % n;
    renderCands();
    var active = candList.querySelector('[data-active="true"]');
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
  }
  function closeDrawer(fromPop) {
    // 文风卡面板也住在这个壳里：它有自己的关闭路径（摘 cand 层、清 data-mode）
    if (drawer.dataset.mode === 'style') { closeStylePanel(fromPop); return; }
    if (drawerState.adapter) {
      try { drawerState.adapter.cancel(); } catch (e) {}
      drawerState.adapter = null;
    }
    if (drawerState.cont && drawerState.cont.ctrl) {
      try { drawerState.cont.ctrl.abort(); } catch (e) {}
      drawerState.cont.ctrl = null;
    }
    drawerSeq += 1;
    drawerState.live = false;
    drawerState.loading = false;
    // 关一次就把「连写」上下文清干净：抽屉关着时 applyCandidate()（如手机采纳条误触）不得再插一遍
    drawerState.kind = null;
    drawerState.cont = null;
    drawerState.candParas = [];
    if (!drawer.classList.contains('open')) return;
    drawer.classList.remove('open', 'dragging');
    drawer.style.transform = '';
    drawer.setAttribute('aria-hidden', 'true');
    workbench.classList.remove('drawer-open');
    drawerState.touched = false;
    syncScrim();
    if (!fromPop) closeLayer('cand');
    setTimeout(updateToolbar, 0);
  }
  function applyCandidate() {
    var st = drawerState;
    if (st.kind === 'cont') { applyContPlan(); return; }
    if (!st.sel || !st.cands.length) return;
    var el = st.sel.para;
    if (!el.isConnected) { closeDrawer(); return; }
    pushUndo();
    var base = paraText(el);
    var next = base.slice(0, st.sel.from) + st.cands[st.idx] + base.slice(st.sel.to);
    el.textContent = next;
    el.classList.add('is-ai');
    el.classList.add('cycling');
    setTimeout(function () { el.classList.remove('cycling'); }, 520);
    lastAccept = null;
    closeDrawer();
    clearSelection();
    hideToolbar();
    placeCaretEnd(el);
    if (isMobile()) {
      el.classList.add('just-applied');
      setTimeout(function () { el.classList.remove('just-applied'); }, 1200);
      try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
    }
    syncActiveFromDom();
    syncStats();
    toast('已写入 · 替换了选区', '撤销', undo);
  }

  /* ---- AI 续写（主动触发：段尾「✦ 续写」/ ⌘↵ / 选区工具条「续写」） ----
   * 模型（D2/D3）：写入点统一为 at（段内字符偏移），只增不改；
   * 单实例；来源分 model / template（模板必须灰 + 「本地草稿」）；超时链 8s 改文案 / 20s 自动停。 */
  var ghost = null, lastAccept = null;
  var ghostPill = $('#ghostPill'), ghostPillMain = $('#ghostPillMain'), ghostPillTxt = $('#ghostPillTxt'), ghostPillMore = $('#ghostPillMore'), ghostBar = $('#ghostBar');
  var xMore = $('#xMore');
  var ghostLive = $('#ghostLive');
  var GHOST_SLOW_MS = 8000, GHOST_STOP_MS = 20000;
  var pillAnchor = null;   // 当前 pill 挂着的段落（供 ▾ 菜单取锚点）
  var xMoreOpen = false;

  /* ---- ▾ 更多续写选项（.x-more）----
   * 唯一的下拉面板：开/关、定位、Esc/点外部/滚动即关。菜单项动作在下方 xMore 的 click 里分发。 */
  function closeXMore(refocus) {
    if (!xMoreOpen) return;
    xMoreOpen = false;
    xMore.hidden = true;
    ghostPillMore.setAttribute('aria-expanded', 'false');
    layerStack.close('xmore');   // 守卫层：摘栈（不调回调，避免递归）
    if (refocus && ghostPillMore.isConnected && !ghostPill.hidden) { try { ghostPillMore.focus(); } catch (e) {} }
  }
  /* ---- ▾「连写 2/3 段」（E3）----
   * 三段式：prepareContinuation（锚点 / 上下文）→ 候选抽屉（kind='cont'）→
   * requestContinuation（有模型走模型，无模型/失败回退本地草稿）→ 点一张方案就整批接上：
   * 原段一字不动、后面插 n 段带 ✦ 的新段、整批只 push 一次 undo。 */
  function startContFlow(anchorEl, n) {
    if (!anchorEl || !anchorEl.isConnected) return;
    var doc = activeDoc();
    if (!doc) return;
    var want = n === 3 ? 3 : 2;
    var paraId = anchorEl.dataset.id || '';
    var at = paraText(anchorEl).length;
    var index1 = Array.prototype.indexOf.call(prose.children, anchorEl) + 1;
    hideToolbar();
    prepareContinuation(
      { docId: doc.id, paraId: paraId, at: at, n: want },
      {
        getDoc: function (id) {
          var d = docById(id);
          // 只交只读快照：state 里的对象是活的，用例层不许改它
          return d ? { id: d.id, title: d.title, paras: d.paras.map(function (pp) { return { id: pp.id, text: pp.text, ai: !!pp.ai }; }) } : null;
        },
      }
    ).then(function (prep) {
      if (!prep || !prep.ok) {
        if (prep && (prep.code === 'need-first-line' || prep.code === 'no-context')) toast('先写一句开头，续写才接得上');
        else if (prep && prep.code === 'at-start') toast('光标在句首：把光标放进句子里或段尾');
        else toast('这一段变了，续写已取消');
        return;
      }
      openContDrawer(doc, anchorEl, paraId, prep, index1);
    }).catch(function (err) {
      recordError('model.generate', err, 'continuation:prepare');
      toast('这一段变了，续写已取消');
    });
  }

  /** 进候选抽屉（kind='cont'）：壳复用现有 .drawer + cand 层，改写族分支一个字不动。 */
  function openContDrawer(doc, anchorEl, paraId, prep, index1) {
    if (drawer.classList.contains('open')) closeDrawer();
    removeGhost();
    lastAccept = null;
    hideToolbar();
    var ad = getActiveAdapter();
    var modelPort = ad ? {
      kind: ad.kind === 'mock' ? 'mock' : 'byok',
      name: ad.name || '',
      generate: function (req, opts) { return ad.generate(req, opts); },
      cancel: function () { try { ad.cancel(); } catch (e) {} },
    } : null;
    var cont = {
      anchorEl: anchorEl, docId: doc.id, paraId: paraId, at: prep.at, n: prep.n,
      context: prep.context, source: modelPort ? 'model' : 'template',
      hasModel: !!modelPort, ctrl: null,
    };
    var seq = ++drawerSeq;
    drawerState = {
      action: '续写', cands: [], idx: 0, sel: null, touched: false, loading: true, live: true,
      adapter: null, kind: 'cont', cont: cont, candParas: [],
    };
    drawerContext.textContent = STYLE_COPY.planContext(doc.title || '未命名', index1);
    drawerTitle.textContent = STYLE_COPY.planTitle(prep.n);
    renderCands();
    showDrawerShell();
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    cont.ctrl = ctrl;
    var same = function () { return seq === drawerSeq && drawerState.kind === 'cont' && drawerState.cont === cont; };
    requestContinuation(
      { context: prep.context, n: prep.n },
      { model: modelPort, signal: ctrl ? ctrl.signal : undefined }
    ).then(function (res) {
      if (!same()) return;
      var first = (res && res.paras && res.paras.length) ? res.paras.slice(0, prep.n) : [''];
      var all = [first];
      // 本地草稿只回一个方案 → 用模板池补齐到 2 个方案（每方案 n 段，来源仍是 template）
      if (!res || res.source !== 'model') {
        var pool = ghostMultiCandidates(prep.context, prep.n);
        for (var i = 0; i < pool.length && all.length < 2; i++) {
          var cand = (pool[i] || []).slice(0, prep.n);
          if (!cand.length) continue;
          if (cand.join('\n') === first.join('\n')) continue;
          all.push(cand);
        }
      }
      cont.source = res && res.source === 'model' ? 'model' : 'template';
      drawerState.loading = false;
      drawerState.candParas = all;
      drawerState.cands = all.map(function (ps) { return ps.join('\n\n'); });
      drawerState.idx = 0;
      if (isMobile() && all.length === 1) { applyCandidate(); return; }
      drawerTitle.textContent = STYLE_COPY.planTitle(prep.n) + ' · ' + all.length + ' 个方案';
      renderCands();
    }).catch(function (err) {
      if (!same()) return;
      if (err && err.name === 'AbortError') return;
      recordError('model.generate', err, 'continuation');
      toast('模型没回话，先用本地草稿垫着（不是模型写的）');
      var tpl = ghostMultiCandidates(prep.context, prep.n).map(function (ps) { return (ps || []).slice(0, prep.n); })
        .filter(function (ps) { return ps.length > 0; });
      cont.source = 'template';
      drawerState.loading = false;
      drawerState.candParas = tpl;
      drawerState.cands = tpl.map(function (ps) { return ps.join('\n\n'); });
      drawerState.idx = 0;
      if (isMobile() && tpl.length === 1) { applyCandidate(); return; }
      drawerTitle.textContent = STYLE_COPY.planTitle(prep.n);
      renderCands();
    });
  }

  /** 连写方案的采纳：原段一字不动 + 后面插 n 段 ✦ 段 + 一次 undo（与改写族分支完全分开）。 */
  function applyContPlan() {
    var c = drawerState.cont;
    if (!c) return;
    var el = c.anchorEl;
    if (!el || !el.isConnected) { closeDrawer(); return; }
    var paras = (drawerState.candParas[drawerState.idx] || []).slice();
    if (!paras.length) paras = splitPlan({ text: drawerState.cands[drawerState.idx] || '' }, c.n);
    if (!paras.length) { closeDrawer(); return; }
    pushUndo();   // 整批插入算一步（只 push 一次，绝不 undoStack.clear()）
    var ref = el, lastP = null;
    paras.forEach(function (t) {
      var np = document.createElement('p');
      np.className = 'para is-ai cycling';
      np.dataset.id = uid('p');
      np.textContent = t;
      ref.after(np);
      ref = np;
      lastP = np;
      setTimeout(function () { np.classList.remove('cycling'); }, 520);
    });
    lastAccept = null;
    closeDrawer();
    clearSelection();
    hideToolbar();
    placeCaretEnd(lastP || el);
    if (isMobile()) {
      try { (lastP || el).scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
    }
    syncActiveFromDom();
    syncStats();
    toast(STYLE_COPY.acceptToast(paras.length), '撤销', undo);
    noteChoice('accept', c.docId, c.paraId, c.at);
  }

  /* ---- ▾「换个写法…」= 文风卡面板（E3；本期只读）----
   * 复用 #drawer 壳 + cand 层（LAYER_PRIORITY 的 11 键一个不加）；开面板时先把 ghost 清干净。 */
  var stylePanelState = null;      // 面板开着 = 非 null；关面板置 null（旧的读卡结果据此丢弃）
  var stylePanelAnchorEl = null;   // 「先去写」要把光标放回的段

  function openStylePanel(anchorEl, at, opts) {
    if (!anchorEl || !anchorEl.isConnected) return;
    var doc = activeDoc();
    if (!doc) return;
    if (!stylePanel) return;
    if (drawer.classList.contains('open')) closeDrawer();
    removeGhost();
    lastAccept = null;
    hideToolbar();
    var atNum = at == null ? paraText(anchorEl).length : at;
    stylePanelState = openStylePanelState(
      { docId: doc.id, paraId: anchorEl.dataset.id || '', at: atNum },
      { layer: (opts && opts.layer) || 'mine' }
    );
    stylePanelAnchorEl = anchorEl;
    stylePanel.hidden = false;
    drawer.dataset.mode = 'style';
    drawer.setAttribute('aria-label', '文风卡面板');
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    workbench.classList.add('drawer-open');
    syncScrim();
    pushLayer('cand', function () { closeStylePanel(true); });
    renderStylePanel(stylePanel, stylePanelState);
    loadStyleCard();
  }

  /** 读卡：结果只写回「发起时那一份 state」（面板已关 / 已重开 → 丢弃，别写新状态）。 */
  function loadStyleCard() {
    var st = stylePanelState;
    if (!st) return;
    styleRepo.getCard().then(function (r) {
      if (stylePanelState !== st) return;
      stylePanelState = (r && r.ok) ? stylePanelWithCard(st, r.card) : stylePanelFailed(st);
      if (stylePanel) renderStylePanel(stylePanel, stylePanelState);
    }).catch(function (err) {
      if (stylePanelState !== st) return;
      recordError('style.card', err, 'styleRepo.getCard');
      stylePanelState = stylePanelFailed(st);
      if (stylePanel) renderStylePanel(stylePanel, stylePanelState);
    });
  }

  function closeStylePanel(fromPop) {
    if (stylePanelState === null) return;
    stylePanelState = null;
    stylePanelAnchorEl = null;
    if (stylePanel) stylePanel.hidden = true;
    drawer.removeAttribute('data-mode');
    drawer.setAttribute('aria-label', '候选抽屉');
    drawer.classList.remove('open', 'dragging');
    drawer.style.transform = '';
    drawer.setAttribute('aria-hidden', 'true');
    workbench.classList.remove('drawer-open');
    syncScrim();
    if (!fromPop) closeLayer('cand');
    setTimeout(updateToolbar, 0);
  }

  /** 记账（E3）：派生 id 的事件写进文风卡仓；fire-and-forget，失败不打扰交互。 */
  function noteChoice(kind, docId, paraId, at) {
    recordChoice(
      { kind: kind, workId: currentBookId || 'local', anchorRef: { docId: docId || '', paraId: paraId || '', at: Math.max(0, Math.floor(Number(at) || 0)) } },
      { styleCard: styleRepo }
    ).catch(function () {});
  }
  function noteGhostChoice(kind, el, at) {
    var doc = activeDoc();
    if (!doc || !el) return;
    noteChoice(kind, doc.id, el.dataset.id || '', at);
  }

  /** ▾ 菜单定位：与 pill 同一套边界逻辑，收进 ui/services/anchor.ts 的 placeMenu（纯函数）。 */
  function placeXMore() {
    var pr = ghostPill.getBoundingClientRect();
    var paneR = editorPane.getBoundingClientRect();
    var pt = placeMenu(pr, { w: xMore.offsetWidth || 220, h: xMore.offsetHeight || 150 }, paneR, {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    });
    applyPoint(xMore, pt);
  }
  function openXMore() {
    if (!ghostPill || ghostPill.hidden) return;
    xMoreOpen = true;
    xMore.hidden = false;
    ghostPillMore.setAttribute('aria-expanded', 'true');
    placeXMore();
    // Esc 排序里的最高优先级（110）：无历史记录的守卫层
    layerStack.pushGuard('xmore', function () { closeXMore(true); });
    var first = xMore.querySelector('.x-more-item:not([disabled])');
    if (first) { try { first.focus(); } catch (e) {} }
  }

  function removeGhost() {
    if (ghost) {
      clearGhostWatch(ghost);
      if (ghost.adapter) { try { ghost.adapter.cancel(); } catch (e) {} }
      if (ghost.timer) clearTimeout(ghost.timer);
      if (ghost.streamTimer) clearInterval(ghost.streamTimer);
      if (ghost.span && ghost.span.parentNode) ghost.span.parentNode.removeChild(ghost.span);
      ghost = null;
    }
    ghostBar.hidden = true;
    prose.removeAttribute('aria-busy');
    // Esc 栈里的 ghost 层（prio 30）：ghost 没了就摘掉（幂等：栈已经摘过就是空操作）
    layerStack.close('ghost');
    updateGhostPill();
  }

  /** ghost 出现时登记守卫层（Esc 排序 prio 30，无历史记录）。重复登记先摘旧的，保持单例。 */
  function armGhostGuard() {
    layerStack.close('ghost');
    layerStack.pushGuard('ghost', function () { cancelGhost(); });
  }

  /** 超时链：8s 改文案（慢），20s 自动停 + toast。回调先校验身份（同一 flow + reqId）。 */
  function armGhostWatch(flow, reqId) {
    clearGhostWatch(flow);
    flow.slowTimer = setTimeout(function () {
      flow.slowTimer = null;
      if (ghost !== flow || flow.reqId !== reqId) return;
      flow.slow = true;
      updateGhostPill();
    }, GHOST_SLOW_MS);
    flow.stopTimer = setTimeout(function () {
      flow.stopTimer = null;
      if (ghost !== flow || flow.reqId !== reqId) return;
      removeGhost();
      toast('等了 20 秒还没写完，已停下 · 再按 ⌘↵ 重试');
    }, GHOST_STOP_MS);
  }
  function clearGhostWatch(flow) {
    if (!flow) return;
    if (flow.slowTimer) { clearTimeout(flow.slowTimer); flow.slowTimer = null; }
    if (flow.stopTimer) { clearTimeout(flow.stopTimer); flow.stopTimer = null; }
  }

  /** 读屏公告（sr-only 的 aria-live 区域）：只在 ready 时播一句。 */
  function announceGhost(text) {
    if (ghostLive) ghostLive.textContent = text;
  }

  /** 在段落文本的第 at 个字符处插入 span（跳过已有 .ghost 内部节点）；找不到落点就追加到段尾。 */
  function insertGhostSpanAt(el, at, span) {
    var remaining = Math.max(0, Math.floor(Number(at) || 0));
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
    var node;
    while ((node = walker.nextNode())) {
      if (node.parentElement && node.parentElement.closest('.ghost')) continue;
      var len = node.textContent.length;
      var parent = node.parentNode;
      if (remaining === 0) { parent.insertBefore(span, node); return; }
      if (remaining < len) { var after = node.splitText(remaining); parent.insertBefore(span, after); return; }
      if (remaining === len) { parent.insertBefore(span, node.nextSibling); return; }
      remaining -= len;
    }
    el.appendChild(span);
  }

  /** 把光标放到段落文本的第 offset 个字符处（跳过 .ghost 内部）；找不到退回段尾。 */
  function placeCaretAtOffset(el, offset) {
    if (!el || !el.isConnected) return;
    var sel = window.getSelection(); if (!sel) return;
    var remaining = Math.max(0, Math.floor(Number(offset) || 0));
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
    var node, r = document.createRange(), placed = false;
    while ((node = walker.nextNode())) {
      if (node.parentElement && node.parentElement.closest('.ghost')) continue;
      var len = node.textContent.length;
      if (remaining <= len) { r.setStart(node, remaining); placed = true; break; }
      remaining -= len;
    }
    if (!placed) { placeCaretEnd(el); return; }
    r.collapse(true);
    sel.removeAllRanges(); sel.addRange(r);
  }

  /** 当前光标在段落文本中的字符偏移（折叠选区才有效）；不在段内返回 null。 */
  function caretOffsetIn(el) {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    var r = sel.getRangeAt(0);
    if (r.startContainer !== el && !el.contains(r.startContainer)) return null;
    var scEl = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
    if (scEl && scEl.closest && scEl.closest('.ghost')) return null;
    var base = document.createRange();
    base.selectNodeContents(el);
    var pre = base.cloneRange();
    try { pre.setEnd(r.startContainer, r.startOffset); } catch (e) { return null; }
    var frag = pre.cloneContents();
    $$('.ghost', frag).forEach(function (n) { n.remove(); });
    var n = (frag.textContent || '').length;
    return Math.max(0, Math.min(paraText(el).length, n));
  }

  /** 锚点段之前的段落文本（近 → 远，最多 4 段），用于上下文补足。 */
  function prevParaTexts(el) {
    var out = [];
    var p = el ? el.previousElementSibling : null;
    while (p && out.length < 4) {
      if (p.classList && p.classList.contains('para')) {
        var t = paraText(p).trim();
        if (t) out.push(t);
      }
      p = p.previousElementSibling;
    }
    return out;
  }

  /** 滚动/缩放后重算 fixed 浮标（pill / bar / fab）：rAF 合并同一帧内的多次触发。
   *  下拉菜单/面板贴在 fixed 元素上，滚动即失位 → 直接关掉（简单可靠）。
   *  rAF 合并逻辑在 ui/services/anchor.ts（createRafScheduler），这里只留这一处调度器实例。 */
  var floatSched = createRafScheduler(function () { updateGhostPill(); });
  function scheduleFloatingUpdate() {
    if (xMoreOpen) closeXMore(false);
    floatSched.schedule();
  }

  function endRectOf(el) {
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
    var last = null, n;
    while ((n = walker.nextNode())) { if (n.textContent.length) last = n; }
    var er = el.getBoundingClientRect();
    if (!last) return { left: er.left + 36, right: er.left + 36, top: er.top, bottom: er.bottom, height: Math.max(er.height, 30) };
    var r = document.createRange();
    r.setStart(last, Math.max(0, last.textContent.length - 1));
    r.setEnd(last, last.textContent.length);
    var rect = r.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return { left: er.left + 36, right: er.left + 36, top: er.top, bottom: er.bottom, height: Math.max(er.height, 30) };
    return rect;
  }

  /** 贴锚点定位：坐标计算在 ui/services/anchor.ts（纯函数），这里只做 DOM 读 + 写。 */
  function placeAfter(rect, box, gap) {
    var paneR = editorPane.getBoundingClientRect();
    var pt = placeAfterPoint(rect, { w: box.offsetWidth || 90, h: box.offsetHeight || 26 }, paneR, gap);
    applyPoint(box, pt);
  }

  /**
   * 当前是否被浮层挡住（blockedFor 的唯一调用点）。
   * 8 项布尔由 blockersFromDom 从 DOM 摊出来；元素缺失 ⇒ missing ⇒ blocked（保旧 fail-safe）。
   * 两处调用点（updateMobileBar / updateGhostPill）都走这里，**不许**再各写一份条件。
   */
  function currentBlocked() {
    return blockedFor(blockersFromDom({
      dreamLayer: dreamLayer,
      exportModal: exportModal,
      settingsModal: settingsModal,
      trashModal: trashModal,
      logModal: logModal,
      drawer: drawer,
      actionSheet: actionSheet,
      sidebar: sidebar,
    }));
  }

  var fabTarget = null, fabMute = { el: null, until: 0 };
  function updateMobileBar() {
    if (!mDock) return;
    ghostPill.hidden = true;
    ghostBar.hidden = true;
    if (!isMobile()) {
      mDock.hidden = true; paraFab.hidden = true;
      document.documentElement.style.setProperty('--dockh', '0px');
      return;
    }
    // 遮挡判定唯一真源：ui/services/overlays.ts blockedFor(s)，8 项一份（详见该文件头）
    // 顺序：blocked → 锚点 isConnected → 视口（C10）；此处先取 blocked，字段读取全在 blockersFromDom 里
    var blocked = currentBlocked();
    var paneR = editorPane.getBoundingClientRect();
    var fabPara = null, pendingFab = false;
    if (!blocked) {
      if (ghost && ghost.state !== 'ready' && ghost.el && ghost.el.isConnected) { fabPara = ghost.el; pendingFab = true; }
      else if (!ghost && document.activeElement === prose) {
        var sn = window.getSelection();
        var hasSel = sn && sn.rangeCount && !sn.isCollapsed;
        if (!hasSel) {
          var cp = caretPara();
          if (cp && cp.isConnected && paraText(cp).trim().length >= 2 && selToolbar.hidden) {
            if (!(fabMute.el === cp && Date.now() < fabMute.until)) fabPara = cp;
          }
        }
      }
    }
    fabTarget = fabPara;
    if (fabPara) {
      var pr = fabPara.getBoundingClientRect();
      if (!isInPane(pr, paneR)) { paraFab.hidden = true; }
      else {
        var fr = endRectOf(fabPara), size = 44, left, top;
        if (fr.right + 8 + size <= paneR.right - 4) { left = fr.right + 8; top = fr.top + fr.height / 2 - size / 2; }
        else { left = paneR.right - size - 8; top = fr.bottom + 6; }
        if (top + size > paneR.bottom - 6) top = Math.max(paneR.top + 6, paneR.bottom - size - 6);
        if (top < paneR.top + 6) top = paneR.top + 6;
        if (left + size > paneR.right - 4) left = paneR.right - size - 4;
        if (left < paneR.left + 4) left = paneR.left + 4;
        paraFab.style.left = Math.round(left) + 'px';
        paraFab.style.top = Math.round(top) + 'px';
        paraFab.classList.toggle('is-pending', pendingFab);
        paraFab.setAttribute('aria-label', pendingFab ? '点击取消这次续写' : '续写这一段');
        paraFab.textContent = pendingFab ? '…' : '✦';
        paraFab.hidden = false;
      }
    } else if (paraFab) { paraFab.hidden = true; }

    var showDock = false, state = 'idle';
    if (!blocked && selToolbar.hidden) {
      if (ghost) { showDock = true; state = ghost.state === 'ready' ? 'ready' : 'pending'; }
      else if (document.activeElement === prose && vp.kb > 120) { showDock = true; state = 'idle'; }
    }
    if (showDock) {
      mDock.hidden = false;
      mDock.dataset.state = state;
      dockGhost.classList.toggle('is-pending', state === 'pending');
      dockGhost.textContent = state === 'pending'
        ? (ghost && ghost.slow ? '✦ 还在写…（点一下取消）' : '✦ 正在写…（点一下取消）')
        : '✦ 续写这一段';
    } else { mDock.hidden = true; }
    document.documentElement.style.setProperty('--dockh', showDock ? '48px' : '0px');
  }

  function updateGhostPill() {
    if (!ghostPill) return;
    if (isMobile()) { updateMobileBar(); return; }
    if (mDock && !mDock.hidden) { mDock.hidden = true; document.documentElement.style.setProperty('--dockh', '0px'); }
    if (paraFab && !paraFab.hidden) paraFab.hidden = true;
    // 与 updateMobileBar 同一个真源（blockedFor；8 项一份，桌面/手机逐项相等）——
    // 原来这里少判 sidebar.open 与 actionSheet，是「双真源漂移」的实况，已收。
    var blocked = currentBlocked();
    var paneR = editorPane.getBoundingClientRect();
    if (ghost && ghost.state === 'ready') {
      ghostPill.hidden = true;
      closeXMore(false);
      pillAnchor = null;
      // 早退顺序不许调：blocked → 锚点 isConnected → 视口（C10）
      if (blocked || !ghost.el.isConnected) { ghostBar.hidden = true; return; }
      var gr = endRectOf(ghost.el);
      if (!isInPane(gr, paneR)) { ghostBar.hidden = true; return; }
      ghostBar.hidden = false;
      placeAfter(gr, ghostBar, 6);
      return;
    }
    ghostBar.hidden = true;
    if (blocked) { ghostPill.hidden = true; closeXMore(false); pillAnchor = null; return; }
    var anchor = null, pending = !!ghost;
    if (pending) anchor = ghost.el;
    else if (xMoreOpen && pillAnchor && pillAnchor.isConnected) {
      // ▾ 菜单打开时焦点已离开正文（进了菜单），此时沿用打开前的锚点，别把 pill 收掉
      anchor = pillAnchor;
    } else {
      if (document.activeElement !== prose) { ghostPill.hidden = true; closeXMore(false); pillAnchor = null; return; }
      var selNow = window.getSelection();
      if (selNow && selNow.rangeCount && !selNow.isCollapsed) { ghostPill.hidden = true; closeXMore(false); pillAnchor = null; return; }
      anchor = caretPara();
    }
    if (!anchor || !anchor.isConnected) { ghostPill.hidden = true; closeXMore(false); pillAnchor = null; return; }
    if (!pending && paraText(anchor).trim().length < 2) { ghostPill.hidden = true; closeXMore(false); pillAnchor = null; return; }
    var rect = endRectOf(anchor);
    if (!isInPane(rect, paneR)) { ghostPill.hidden = true; closeXMore(false); pillAnchor = null; return; }
    // ▾ 只在「非 pending 且光标在段尾」时出现；段中续写只给主按钮（连写 n 段只在段尾成立）
    var atEnd = pending ? true : (function () {
      var off = caretOffsetIn(anchor);
      return off == null || off >= paraText(anchor).length;
    })();
    var showMore = !pending && atEnd && paraText(anchor).trim().length >= 2;
    ghostPillMore.hidden = !showMore;
    if (!showMore) closeXMore(false);
    pillAnchor = anchor;
    ghostPill.classList.toggle('is-pending', pending);
    ghostPillMain.setAttribute('title', pending ? '点击取消这次续写' : '让 AI 接着这一段写下去（⌘↵）');
    ghostPillTxt.textContent = pending ? (ghost && ghost.slow ? '还在写…（点一下取消）' : '正在续写…') : '续写';
    ghostPill.hidden = false;
    placeAfter(rect, ghostPill, 8);
    if (xMoreOpen) placeXMore();
  }

  function placeCaretBeforeGhost(el) {
    var sel = window.getSelection(); if (!sel) return;
    var r = document.createRange();
    var g = el.querySelector('.ghost');
    if (g) r.setStartBefore(g); else { r.selectNodeContents(el); r.collapse(false); }
    r.collapse(true);
    sel.removeAllRanges(); sel.addRange(r);
  }
  function maybePlaceCaret(el) {
    if (document.activeElement !== prose) return;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    var r = sel.getRangeAt(0);
    if (r.startContainer !== el && !el.contains(r.startContainer)) return;
    placeCaretBeforeGhost(el);
  }

  /**
   * 续写统一入口：解析 at 锚点（resolveAnchor）→ 有模型走 live，否则走本地草稿（template）。
   * at 为 null/undefined 视作段尾；段首（at=0 非空段）与无上文空段直接给指引文案、不发起。
   */
  function startGhostFlow(el, at) {
    if (!el || !el.isConnected) return;
    var base = paraText(el);
    var anc = resolveAnchor({ before: base, at: at, prevTexts: prevParaTexts(el) });
    if (!anc.ok) {
      if (anc.code === 'need-first-line' || anc.code === 'no-context') toast('先写一句开头，续写才接得上');
      else toast('光标在句首：把光标放进句子里或段尾');
      return;
    }
    removeGhost();
    lastAccept = null;
    hideToolbar();
    prose.setAttribute('aria-busy', 'true');
    var adapter = getActiveAdapter();
    if (adapter) { startGhostFlowLive(el, base, anc.at, anc.context, adapter); return; }
    startGhostFlowScripted(el, base, anc.at, anc.context, 'template');
  }

  /* 真实模型：流式续写；失败自动退回本地草稿（灰 + 本地草稿标）并在 toast 里给出「重试」。 */
  function startGhostFlowLive(el, base, at, context, adapter) {
    var reqId = uid('g');
    var flow = {
      el: el, at: at, before: base, state: 'pending', candidates: [], idx: 0,
      span: null, textEl: null, badgeEl: null, timer: null, streamTimer: null,
      slowTimer: null, stopTimer: null, adapter: adapter, live: true, reqId: reqId,
      source: 'model', slow: false,
    };
    ghost = flow;
    armGhostGuard();
    var span = document.createElement('span');
    span.className = 'ghost is-streaming'; span.contentEditable = 'false'; span.dataset.source = 'model';
    var t = document.createElement('span'); t.className = 'ghost-text';
    var badge = document.createElement('span'); badge.className = 'ghost-badge'; badge.hidden = true;
    span.appendChild(t); span.appendChild(badge);
    insertGhostSpanAt(el, at, span);
    flow.span = span; flow.textEl = t; flow.badgeEl = badge; flow.state = 'streaming';
    maybePlaceCaret(el);
    updateGhostPill();
    armGhostWatch(flow, reqId);
    var full = '';
    adapter.generate(buildContinuationRequest(context), {
      onToken: function (delta) {
        if (ghost !== flow || flow.reqId !== reqId) return;
        full += delta;
        t.textContent = full.replace(/\s*\n+\s*/g, ' ').slice(0, 360);
      }
    }).then(function (text) {
      if (ghost !== flow || flow.reqId !== reqId) return;
      if (!el.isConnected || paraText(el) !== base) {
        removeGhost();
        toast('这一段变了，续写已取消');
        return;
      }
      var out = stripRepeatedPrefix(cleanContinuation(text || full), base, at);
      if (!out) throw new Error('模型返回为空');
      flow.candidates = [out];
      flow.idx = 0;
      flow.textEl.textContent = out;
      flow.state = 'ready';
      flow.span.classList.remove('is-streaming');
      flow.badgeEl.hidden = true;
      clearGhostWatch(flow);
      prose.removeAttribute('aria-busy');
      maybePlaceCaret(el);
      updateGhostPill();
      announceGhost('AI 续写好了，按 Tab 采纳');
    }).catch(function (err) {
      if (ghost !== flow || flow.reqId !== reqId) return;
      removeGhost();
      if (err && err.name === 'AbortError') return;
      recordError('model.generate', err, 'ghost');
      toast('模型没回话，先用本地草稿垫着（不是模型写的）', '重试', function () { startGhostFlow(el, at); });
      startGhostFlowScripted(el, base, at, context, 'template');
    });
  }

  /**
   * 本地草稿（无模型 / 模型失败兜底）：source 决定灰字 + 「本地草稿」标。
   * 所有异步回调都先校验 `ghost === flow`（旧 flow 的定时器不得写进新状态）。
   */
  function startGhostFlowScripted(el, base, at, context, source) {
    var src = source || 'template';
    var reqId = uid('g');
    var cands = ghostCandidates(base);
    var flow = {
      el: el, at: at, before: base, state: 'pending', candidates: cands, idx: 0,
      span: null, textEl: null, badgeEl: null, timer: null, streamTimer: null,
      slowTimer: null, stopTimer: null, adapter: null, live: false, reqId: reqId,
      source: src, slow: false,
    };
    ghost = flow;
    armGhostGuard();
    // 从模型失败路径回退进来时，removeGhost() 已清掉 aria-busy，这里重新挂上（pending/streaming 期间 true）
    prose.setAttribute('aria-busy', 'true');
    updateGhostPill();
    armGhostWatch(flow, reqId);
    flow.timer = setTimeout(function () {
      if (ghost !== flow) return;
      flow.timer = null;
      if (!el.isConnected || paraText(el) !== base) {
        removeGhost();
        toast('这一段变了，续写已取消');
        return;
      }
      var span = document.createElement('span');
      span.className = 'ghost is-streaming' + (src === 'template' ? ' is-tpl' : '');
      span.contentEditable = 'false';
      span.dataset.source = src;
      var t = document.createElement('span'); t.className = 'ghost-text';
      var badge = document.createElement('span'); badge.className = 'ghost-badge';
      badge.textContent = ghostBadgeText(src, 0, cands.length);
      badge.hidden = true;
      span.appendChild(t); span.appendChild(badge);
      insertGhostSpanAt(el, at, span);
      flow.span = span; flow.textEl = t; flow.badgeEl = badge; flow.state = 'streaming';
      maybePlaceCaret(el);
      updateGhostPill();
      var full = cands[0] || '', i = 0;
      flow.streamTimer = setInterval(function () {
        if (ghost !== flow) { clearInterval(flow.streamTimer); flow.streamTimer = null; return; }
        i = Math.min(full.length, i + 2);
        t.textContent = full.slice(0, i);
        maybePlaceCaret(el);
        if (i >= full.length) {
          clearInterval(flow.streamTimer); flow.streamTimer = null;
          flow.state = 'ready';
          span.classList.remove('is-streaming');
          badge.hidden = false;
          clearGhostWatch(flow);
          prose.removeAttribute('aria-busy');
          maybePlaceCaret(el);
          updateGhostPill();
          announceGhost(src === 'template' ? '本地草稿续写好了，按 Tab 采纳' : 'AI 续写好了，按 Tab 采纳');
        }
      }, 34);
    }, 900 + Math.random() * 700);
  }

  function cancelGhost() {
    if (!ghost) return;
    if (ghost.state === 'ready') { dismissGhost(); return; }
    removeGhost();
  }

  function cycleGhost(dir) {
    if (!ghost || ghost.state !== 'ready') return;
    if (ghost.live) {
      // 「换一版」= 同一锚点重开（旧 ghost 先移除，不允许新旧并存）
      var gel = ghost.el, ga = ghost.at;
      removeGhost();
      startGhostFlow(gel, ga);
      return;
    }
    var n = ghost.candidates.length;
    ghost.idx = (ghost.idx + (dir || 1) + n) % n;
    ghost.textEl.textContent = ghost.candidates[ghost.idx];
    ghost.badgeEl.textContent = ghostBadgeText(ghost.source, ghost.idx, n);
    placeCaretBeforeGhost(ghost.el);
    updateGhostPill();
    noteGhostChoice('cycle', ghost.el, ghost.at);
  }
  function dismissGhost() {
    if (!ghost) return;
    var el = ghost.el, at = ghost.at;
    var wasReady = ghost.state === 'ready';
    if (isMobile()) { fabMute.el = el; fabMute.until = Date.now() + 3000; }
    removeGhost();
    if (wasReady && el.isConnected) placeCaretAtOffset(el, at);
    if (wasReady) noteGhostChoice('dismiss', el, at);
  }
  function acceptGhost() {
    if (!ghost || ghost.state !== 'ready') return;
    var g = ghost;
    var el = g.el, cand = g.candidates[g.idx], at = g.at, before = g.before;
    if (!el.isConnected) { removeGhost(); return; }
    syncActiveFromDom();
    pushUndo();
    removeGhost();
    // 只增不改：before.slice(0, at) + 候选 + before.slice(at)
    el.textContent = applyContinuation(before, at, cand);
    el.classList.add('is-ai', 'cycling');
    setTimeout(function () { el.classList.remove('cycling'); }, 520);
    placeCaretAtOffset(el, at + cand.length);
    lastAccept = null;
    syncActiveFromDom();
    syncStats();
    hideToolbar();
    toast('已接上 · 标为 ✦ AI 写入 · 再按 ⌘↵ 接着写', '撤销', undo);
    noteGhostChoice('accept', el, at);
  }

  function caretPara() {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    return paraOf(sel.getRangeAt(0).startContainer);
  }

  /* ---- 编辑器事件 ---- */
  prose.addEventListener('keydown', function (e) {
    if (drawer.classList.contains('open')) return;
    if (e.key === 'Tab') {
      // Tab 只在 ghost ready 时有语义：采纳 / 换一版。无 ghost 完全放行（交还浏览器原生）。
      if (!ghost) return;
      e.preventDefault();
      if (ghost.state === 'ready') { if (e.shiftKey) cycleGhost(-1); else acceptGhost(); }
      return;
    }
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      removeGhost();
      lastAccept = null;
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      var r = sel.getRangeAt(0);
      var para = paraOf(r.startContainer);
      if (!para) return;
      r.deleteContents();
      var tail = document.createRange();
      tail.setStart(r.startContainer, r.startOffset);
      tail.setEnd(para, para.childNodes.length);
      var frag = tail.extractContents();
      var np = document.createElement('p');
      np.className = 'para';
      np.dataset.id = uid('p');
      np.appendChild(frag);
      para.after(np);
      placeCaretEnd(np);
      if (!paraText(np)) np.textContent = '';
      syncActiveFromDom();
      syncStats();
      hideToolbar();
      return;
    }
    if (e.key === 'Escape') {
      if (ghost) { e.preventDefault(); e.stopPropagation(); cancelGhost(); return; }
      if (lastAccept) { lastAccept = null; }
    }
  });

  prose.addEventListener('input', function () {
    // 在锚点段里打字/删字/Enter 拆段 → 静默取消（其它段输入不影响 ghost）
    if (ghost && caretPara() === ghost.el) removeGhost();
    lastAccept = null;
    undoStack.clear();
    syncActiveFromDom();
    syncStats();
    hideToolbar();
    updateGhostPill();
  });

  prose.addEventListener('paste', function (e) {
    e.preventDefault();
    var txt = ((e.clipboardData || window.clipboardData).getData('text/plain') || '').replace(/\r/g, '');
    var parts = txt.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (!parts.length) return;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    var range = sel.getRangeAt(0);
    var para = paraOf(range.startContainer);
    if (!para) return;
    removeGhost();
    range.deleteContents();
    range.insertNode(document.createTextNode(parts[0]));
    var cur = para;
    for (var i = 1; i < parts.length; i++) {
      var np = document.createElement('p');
      np.className = 'para'; np.dataset.id = uid('p'); np.textContent = parts[i];
      cur.after(np); cur = np;
    }
    placeCaretEnd(cur);
    undoStack.clear();
    syncActiveFromDom();
    syncStats();
  });

  prose.addEventListener('blur', function () {
    if (ghost && ghost.state !== 'pending') removeGhost();
    updateGhostPill();
  });

  prose.addEventListener('click', function () { setTimeout(updateGhostPill, 0); });
  prose.addEventListener('touchend', function () { setTimeout(updateGhostPill, 60); setTimeout(updateGhostPill, 320); });

  /* 手机：段落 ✦ 浮标 + 键盘 dock */
  bindTap(paraFab, function () {
    if (ghost) { cancelGhost(); return; }
    var el = (fabTarget && fabTarget.isConnected) ? fabTarget : caretPara();
    if (!el || !el.isConnected) { toast('先点一下要续写的那一段'); return; }
    startGhostFlow(el, paraText(el).length);
  });
  bindTap(dockGhost, function () {
    if (ghost) { cancelGhost(); return; }
    var el = caretPara();
    if (!el) { toast('先点一下要续写的那一段'); return; }
    var at = caretOffsetIn(el);
    startGhostFlow(el, at == null ? paraText(el).length : at);
  });
  bindTap(dockKb, function () { try { prose.blur(); } catch (e) {} });
  $$('#dockReady [data-dgb]').forEach(function (b) {
    bindTap(b, function () {
      var act = b.getAttribute('data-dgb');
      if (act === 'accept') acceptGhost();
      else if (act === 'cycle') cycleGhost(1);
      else dismissGhost();
    });
  });

  /* 主动触发入口：段尾 «✦ 续写» 与 完成后的操作条 */
  ghostPill.addEventListener('mousedown', function (e) { e.preventDefault(); });
  ghostPillMain.addEventListener('click', function () {
    if (xMoreOpen) { closeXMore(false); return; }
    if (ghost) { cancelGhost(); return; }
    var el = caretPara();
    if (!el) { toast('先把光标放进一段正文里'); return; }
    startGhostFlow(el, paraText(el).length);
  });
  /* ▾：开/关下拉。点 ▾ 不触发主按钮（两个独立 button，互不冒泡）。 */
  ghostPillMore.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); });
  ghostPillMore.addEventListener('click', function (e) {
    e.preventDefault(); e.stopPropagation();
    if (xMoreOpen) { closeXMore(true); return; }
    openXMore();
  });
  xMore.addEventListener('mousedown', function (e) { e.preventDefault(); });
  xMore.addEventListener('click', function (e) {
    var b = e.target.closest('[data-xmore]'); if (!b) return;
    var act = b.getAttribute('data-xmore');
    var anchorEl = pillAnchor || caretPara();
    if (!anchorEl || !anchorEl.isConnected) { closeXMore(true); return; }
    var at = paraText(anchorEl).length;
    closeXMore(false);
    if (act === 'cont2' || act === 'cont3') {
      var n = act === 'cont3' ? 3 : 2;
      removeGhost();
      startContFlow(anchorEl, n);
      return;
    }
    if (act === 'style') { openStylePanel(anchorEl, at); return; }
  });
  /* 点外部（pointerdown）/ Esc / 滚动 / resize → 关下拉 */
  document.addEventListener('pointerdown', function (e) {
    if (!xMoreOpen) return;
    if (xMore.contains(e.target) || ghostPillMore.contains(e.target)) return;
    closeXMore(false);
  }, true);
  xMore.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeXMore(true); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    var items = $$('.x-more-item', xMore).filter(function (it) { return !it.disabled; });
    var i = items.indexOf(document.activeElement);
    e.preventDefault();
    var next = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
    if (next) next.focus();
  });
  ghostBar.addEventListener('mousedown', function (e) { e.preventDefault(); });
  ghostBar.addEventListener('click', function (e) {
    var b = e.target.closest('[data-gb]'); if (!b) return;
    var act = b.getAttribute('data-gb');
    if (act === 'accept') acceptGhost();
    else if (act === 'cycle') cycleGhost(1);
    else dismissGhost();
  });

  /* ================= 手机壳层：章节抽屉 / 底部 sheet ================= */
  function syncScrim() {
    if (!scrim) return;
    scrim.classList.toggle('show', isMobile() && drawer.classList.contains('open'));
  }
  function openSide() {
    if (sidebar.classList.contains('open')) return;
    sidebar.classList.add('open');
    sideScrim.classList.add('show');
    updateGhostPill();
    pushLayer('side', function () { closeSide(true); });
  }
  function closeSide(fromPop) {
    if (!sidebar.classList.contains('open')) return;
    sidebar.classList.remove('open');
    sideScrim.classList.remove('show');
    if (!fromPop) closeLayer('side');
    updateGhostPill();
  }
  function showSheet(opts) {
    var already = !actionSheet.hidden;
    actionTitle.textContent = opts.title || '';
    actionTitle.hidden = !opts.title;
    actionList.innerHTML = '';
    (opts.items || []).forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'action-item' + (it.danger ? ' is-danger' : '');
      var lab = document.createElement('span'); lab.textContent = it.label; b.appendChild(lab);
      if (it.sub) { var sub = document.createElement('span'); sub.className = 'action-sub'; sub.textContent = it.sub; b.appendChild(sub); }
      b.addEventListener('click', function () {
        hideSheet();
        if (it.onPick) setTimeout(function () { it.onPick(); }, 70);
      });
      actionList.appendChild(b);
    });
    actionSheet.hidden = false;
    if (!already) pushLayer('sheet', function () { hideSheet(true); });
    // sheet 也是 blockedFor 的 8 项之一：开合都要重算，否则 pill 是否让位取决于「之后有没有别的重算」
    updateGhostPill();
  }
  function hideSheet(fromPop) {
    if (actionSheet.hidden) return;
    actionSheet.hidden = true;
    if (!fromPop) closeLayer('sheet');
    updateGhostPill();
  }
  function openDocActions(id) {
    var d = docById(id); if (!d) return;
    showSheet({
      title: d.title || '无题',
      items: [
        { label: '重命名', sub: '改这一章的标题', onPick: function () {
            closeSide();
            switchDoc(id);
            setTimeout(function () {
              editorPane.scrollTo({ top: 0, behavior: 'smooth' });
              docTitle.focus();
              try { docTitle.select(); } catch (e) {}
            }, 240);
          } },
        { label: '删除这一章', sub: '移入回收站，可随时恢复', danger: true, onPick: function () {
            showSheet({
              title: '把「' + (d.title || '无题') + '」移入回收站？',
              items: [
                { label: '取消', onPick: function () {} },
                { label: '移入回收站', sub: '之后可在回收站里恢复', danger: true, onPick: function () {
                    deleteDoc(id);
                    closeSide();
                  } }
              ]
            });
          } }
      ]
    });
  }

  /* ================= 文件树 ================= */
  function renderDocList() {
    docListEl.innerHTML = '';
    state.docs.forEach(function (d) {
      var li = document.createElement('li');
      li.className = 'doc-item';
      li.dataset.docId = d.id;
      li.setAttribute('aria-current', d.id === state.activeId ? 'true' : 'false');
      var open = document.createElement('button');
      open.type = 'button'; open.className = 'doc-open';
      var g = document.createElement('span'); g.className = 'doc-glyph'; g.setAttribute('aria-hidden', 'true');
      var label = document.createElement('span'); label.className = 'doc-label'; label.textContent = d.title || '无题';
      var cnt = document.createElement('span'); cnt.className = 'doc-count';
      cnt.textContent = d.paras.filter(function (p) { return p.text.trim() !== ''; }).length + ' 段';
      open.appendChild(g); open.appendChild(label); open.appendChild(cnt);
      open.addEventListener('click', function () { switchDoc(d.id); });
      var del = document.createElement('button');
      del.type = 'button'; del.className = 'doc-del'; del.setAttribute('aria-label', '删除 ' + d.title); del.textContent = '×';
      del.addEventListener('click', function (e) { e.stopPropagation(); deleteDoc(d.id); });
      var more = document.createElement('button');
      more.type = 'button'; more.className = 'doc-more'; more.setAttribute('aria-label', '更多操作 ' + (d.title || ''));
      more.textContent = '⋯';
      more.addEventListener('click', function (e) { e.stopPropagation(); openDocActions(d.id); });
      li.appendChild(open); li.appendChild(more); li.appendChild(del);
      docListEl.appendChild(li);
    });
  }
  function switchDoc(id) {
    if (id === state.activeId) return;
    if (dream) closeDream(); // 章节切换：取消在途梦境请求，避免旧结果写进新文档
    syncActiveFromDom();
    state.activeId = id;
    undoStack.clear();
    hideToolbar(); closeDrawer(); closeSide(); removeGhost(); lastAccept = null;
    renderDocList();
    renderEditor();
  }
  function deleteDoc(id) {
    if (state.docs.length <= 1) { toast('至少得留一章'); return; }
    var idx = state.docs.findIndex(function (d) { return d.id === id; });
    if (idx < 0) return;
    if (dream && state.activeId === id) closeDream(); // 别把梦境结果写进已删除的章节
    syncActiveFromDom();
    // 不真正丢弃：移入回收站（可恢复 / 可撤销），只有回收站里的「彻底删除」才永久删除
    var moved = moveDocToTrash(state.docs, state.trash, id, Date.now());
    if (!moved.entry) return;
    state.docs = moved.docs;
    state.trash = moved.trash;
    if (state.activeId === id) {
      state.activeId = state.docs[Math.max(0, idx - 1)].id;
      undoStack.clear();
      renderEditor();
    }
    renderDocList();
    renderTrashUi();
    var entryId = moved.entry.id;
    toast('已移入回收站', '撤销', function () { restoreTrash(entryId); });
  }
  $('#btnNewDoc').addEventListener('click', function () {
    syncActiveFromDom();
    var n = state.docs.length + 1;
    var d = { id: uid('d'), title: '第 ' + n + ' 章 无题', paras: [{ id: uid('p'), text: '', ai: false }] };
    state.docs.push(d);
    state.activeId = d.id;
    undoStack.clear();
    renderDocList();
    renderEditor();
    closeSide();
    docTitle.focus();
    try { docTitle.select(); } catch (e) {}
  });
  docTitle.addEventListener('input', function () {
    var doc = activeDoc(); if (!doc) return;
    doc.title = docTitle.value;
    autoGrowTitle();
    var label = docListEl.querySelector('[data-doc-id="' + doc.id + '"] .doc-label');
    if (label) label.textContent = doc.title || '无题';
    updateStatusBar();
  });

  /* ================= 梦境（= 抉择模式） ================= */
  var dream = null;
  var dreamLayer = $('#dreamLayer');
  var dreamBody = $('#dreamBody');
  var stagedBody = $('#stagedBody');
  var originBody = $('#originBody');
  var stagedCountEl = $('#stagedCount');
  var stagedDeltaEl = $('#stagedDelta');
  var originCountEl = $('#originCount');
  var dreamStepMeta = $('#dreamStepMeta');
  var dreamBarMeta = $('#dreamBarMeta');
  var dreamMergeBtn = $('#dreamMerge');
  var dreamTitleEl = $('#dreamDocTitle');
  var stagedDiffSeg = $('#stagedDiffSeg');

  /* ---- 梦境步骤：真实模型生成（只生成叙述 + 选项，不碰内核/世界事实）---- */

  function cleanDreamText(s, max) {
    return String(s || '').replace(/\s*\n+\s*/g, ' ').trim().slice(0, max);
  }
  function fallbackDreamStep() {
    return {
      narration: '线索已经摊开，下一步由你定方向。',
      options: [
        { title: '顺着刚才往下写', desc: '让情节再进一层', effects: [{ type: 'add', texts: ['他把刚才的念头按了下去，转而看向还亮着的那盏灯。'] }] },
        { title: '添一点意外', desc: '让事情不那么顺', effects: [{ type: 'add', texts: ['就在这时，背后传来一声很轻的响动。'] }] },
        { title: '改写末段收一下', desc: '换个落点', effects: [{ type: 'replaceLast', text: '他停在门口，最终还是没有回头。' }] }
      ]
    };
  }
  /** 脚本模式（或模型失败回退）按 stepIdx 取步骤；越界给一句通用步骤。 */
  function scriptStepAt(idx) {
    var list = dream.docId === 'd1' ? DREAM_STEPS_D1 : genericSteps();
    var s = idx < list.length ? list[idx] : fallbackDreamStep();
    return Object.assign({}, s, { src: 'script' });
  }

  function dreamRequest(seedTexts, idea, history) {
    var sys = '你是中文小说的 DM（主持人）。根据用户给出的正文全文与已选历史，给出下一步的三种不同走向。' +
      '只输出严格 JSON，不要解释、不要 Markdown 代码块。格式：' +
      '{"narration":"甄别式一句，点出当前处境并抛出下一步问题","options":[{"title":"≤14字标题","desc":"≤24字场景","effects":[{"type":"add","texts":["20到60字中文短段"]}]}]}。' +
      'options 必须 3 个且走向互不相同；effects 只能是 add（1到2段，每段20到60字中文）或 replaceLast（把末段改写为不超过60字），禁止 replace/remove 与其他字段。';
    var recent = (history || []).slice(-5).map(function (h, i) { return '第 ' + (i + 1) + ' 步：' + h.title; }).join('\n') || '（尚未选择）';
    var body = '【正文全文】\n' + (seedTexts || []).join('\n') +
      '\n\n【最近已选】\n' + recent +
      '\n\n【本次自由输入】\n' + (idea || '（无）') +
      '\n\n请只输出上述 JSON。';
    return {
      messages: [{ role: 'system', content: sys }, { role: 'user', content: body }],
      temperature: 0.9,
      maxTokens: 700,
      // 本机 Ollama 会映射为 format:'json'；其余 BYOK 协议忽略此字段，保持既有行为。
      jsonMode: true
    };
  }

  /** onToken 打字机：优先显示已经流到的 narration，否则显示原文前缀（都被截断）。 */
  function dreamStreamPreview(raw) {
    var s = String(raw || '');
    var m = s.match(/"narration"\s*:\s*"((?:\\.|[^"\\])*)/);
    var v = m ? m[1] : s;
    if (m) { try { v = JSON.parse('"' + v + '"'); } catch (e) {} }
    return String(v).replace(/\s*\n+\s*/g, ' ').slice(0, 140);
  }

  /** 把模型给的 effects 收敛到 applyEffects 真正支持的 add / replaceLast；replace/remove 一律降级为 add。 */
  function dreamEffects(raw, opt) {
    if (!Array.isArray(raw)) return [];
    var adds = [], last = null;
    raw.forEach(function (e) {
      if (!e || typeof e !== 'object') return;
      if (e.type === 'add' && Array.isArray(e.texts)) {
        e.texts.forEach(function (t) {
          var v = cleanDreamText(t, 80);
          if (v && adds.length < 2 && adds.indexOf(v) < 0) adds.push(v);
        });
      } else if (e.type === 'replaceLast') {
        var v = cleanDreamText(e.text, 80);
        if (v && !last) last = v;
      } else if (e.type === 'replace' || e.type === 'remove') {
        // 模型越权给 replace/remove：绝不引用可能不存在的 srcId，改写为新增短段
        var v2 = cleanDreamText(e.text || (opt && opt.desc) || (opt && opt.title), 80);
        if (v2 && adds.length < 2 && adds.indexOf(v2) < 0) adds.push(v2);
      }
    });
    var out = [];
    if (adds.length) out.push({ type: 'add', texts: adds });
    if (last) out.push({ type: 'replaceLast', text: last });
    return out;
  }

  /** 严格 JSON 优先；容忍 ```json 代码块与前后解释文字（截首 { 到末 }）。解析失败返回 null。 */
  function parseDreamStep(raw) {
    var s = String(raw || '');
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    var obj;
    try { obj = JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
    if (!obj || typeof obj.narration !== 'string' || !obj.narration.trim()) return null;
    if (!Array.isArray(obj.options)) return null;
    var opts = [];
    obj.options.forEach(function (o) {
      if (opts.length >= 3 || !o || typeof o.title !== 'string' || !o.title.trim()) return;
      var effects = dreamEffects(o.effects, o);
      if (!effects.length) return;
      opts.push({
        title: o.title.trim().slice(0, 14),
        desc: typeof o.desc === 'string' ? o.desc.trim().slice(0, 24) : '',
        effects: effects
      });
    });
    if (opts.length < 2) return null;
    return { narration: obj.narration.trim().slice(0, 200), options: opts, src: 'ai' };
  }

  /** 一次模型调用 = 一步。返回 step；离线返回 null；过期/取消返回 undefined（调用方必须原样忽略）。 */
  function generateDreamStep(seedTexts, idea, history) {
    var adapter = getActiveAdapter();
    if (!adapter || !dream) return Promise.resolve(null);
    var seq = ++dream.genSeq;
    dream.adapter = adapter;
    var full = '';
    return adapter.generate(dreamRequest(seedTexts, idea, history), {
      onToken: function (delta) {
        if (!dream || dream.genSeq !== seq) return;
        full += String(delta || '');
        var el = $('.step-narr.is-streaming', dreamBody);
        if (el) el.textContent = dreamStreamPreview(full);
      }
    }).then(function (text) {
      if (!dream || dream.genSeq !== seq) return undefined;
      var step = parseDreamStep(String(text || full));
      if (!step) throw new Error('模型返回的梦境步骤无法解析');
      return step;
    }).catch(function (err) {
      if (!dream || dream.genSeq !== seq || (err && err.name === 'AbortError')) return undefined;
      recordError('model.generate', err, 'dream');
      toast('模型调用失败，已退回离线模板：' + shortErr(err));
      return null;
    });
  }
  function finishDreamStep(step) {
    if (!dream) return;
    dream.steps[dream.stepIdx] = step;
    dream.busy = false;
    dream.adapter = null;
    renderDream();
  }
  /** 推进一步：live 模式现场生成，脚本模式保留 520ms 的节奏。 */
  function dreamAdvance(idea) {
    if (!dream) return;
    if (dream.stepIdx >= dream.maxSteps) { dream.busy = false; renderDream(); return; }
    dream.busy = true;
    if (dream.aiMode === 'live') {
      renderDream(); // thinking + 流式中转的 .step-narr + AI 来源标记
      var seed = visibleBlocks().map(function (b) { return b.text; });
      generateDreamStep(seed, idea || '', dream.history).then(function (step) {
        if (!dream || step === undefined) return;
        finishDreamStep(step || scriptStepAt(dream.stepIdx));
      });
      return;
    }
    renderDream();
    var seq = dream.genSeq;
    setTimeout(function () {
      if (!dream || dream.genSeq !== seq) return;
      finishDreamStep(scriptStepAt(dream.stepIdx));
    }, 520);
  }

  function openDream() {
    syncActiveFromDom();
    var doc = activeDoc();
    if (!doc) return;
    var paras = doc.paras.filter(function (p) { return p.text.trim() !== ''; });
    if (!paras.length) { toast('先写两句，再进梦境'); return; }
    removeGhost(); closeDrawer(); clearSelection(); hideToolbar();
    var adapter = getActiveAdapter();
    var live = !!adapter;
    // live：步骤留空，由模型现场生成；离线：沿用原来的脚本步骤（每步标注来源）
    var steps = live ? [] : (doc.id === 'd1' ? DREAM_STEPS_D1 : genericSteps()).map(function (s) {
      return Object.assign({}, s, { src: 'script' });
    });
    dream = {
      docId: doc.id,
      steps: steps,
      stepIdx: 0,
      history: [],
      blocks: paras.map(function (p) { return { bid: uid('b'), srcId: p.id, text: p.text, kind: 'orig', ai: !!p.ai }; }),
      view: 'full',
      busy: false,
      tab: 'steps',
      aiMode: live ? 'live' : 'script',
      genSeq: 0,
      maxSteps: 8,
      adapter: null
    };
    dreamTitleEl.textContent = '· ' + doc.title;
    dreamLayer.dataset.tab = 'steps';
    if (dreamTabs) $$('#dreamTabs button').forEach(function (b) { b.setAttribute('aria-selected', b.getAttribute('data-dtab') === 'steps' ? 'true' : 'false'); });
    dreamLayer.hidden = false;
    document.documentElement.setAttribute('data-dream', '1');
    syncBodyScrollLock();
    renderStaged();
    renderOrigin();
    pushLayer('dream', function () { closeDream(true); });
    updateGhostPill();
    if (live) dreamAdvance(''); // 有真实模型：进场就现场生成第一步
    else renderDream();          // 离线脚本：第一步立刻可见，保持原体验
  }
  function closeDream(fromPop) {
    if (!dream) return;
    // 让在途请求彻底失效：序号 +1 后迟到的 then/catch/onToken 全部直接返回，不弹 toast
    dream.genSeq += 1;
    if (dream.adapter) {
      try { dream.adapter.cancel(); } catch (e) {}
      dream.adapter = null;
    }
    dream = null;
    dreamLayer.hidden = true;
    document.documentElement.removeAttribute('data-dream');
    syncBodyScrollLock();
    if (!fromPop) closeLayer('dream');
    updateGhostPill();
  }
  function discardDream() {
    closeDream();
    toast('已丢弃暂存稿 · 原文没变');
  }

  function effectHint(effects) {
    return effects.map(function (e) {
      if (e.type === 'add') return '追加 ' + e.texts.length + ' 段';
      if (e.type === 'replace') return '改写 1 段';
      if (e.type === 'replaceLast') return '改写末段';
      if (e.type === 'remove') return '删除 1 段';
      return '';
    }).join(' · ');
  }
  function visibleBlocks() {
    return dream.blocks.filter(function (b) { return b.kind !== 'removed'; });
  }
  function addedChars() {
    var n = 0;
    dream.blocks.forEach(function (b) { if (b.kind === 'added') n += textLen(b.text); });
    return n;
  }

  function applyEffects(effects) {
    effects.forEach(function (e) {
      if (e.type === 'add') {
        e.texts.forEach(function (t) {
          dream.blocks.push({ bid: uid('b'), srcId: null, text: t, kind: 'added', ai: true });
        });
      } else if (e.type === 'replace') {
        var i = dream.blocks.findIndex(function (b) { return b.kind === 'orig' && b.srcId === e.srcId; });
        if (i >= 0) {
          dream.blocks[i].kind = 'removed';
          dream.blocks.splice(i + 1, 0, { bid: uid('b'), srcId: null, text: e.text, kind: 'added', ai: true });
        } else {
          dream.blocks.push({ bid: uid('b'), srcId: null, text: e.text, kind: 'added', ai: true });
        }
      } else if (e.type === 'replaceLast') {
        var idx = -1;
        for (var k = dream.blocks.length - 1; k >= 0; k--) { if (dream.blocks[k].kind === 'orig') { idx = k; break; } }
        if (idx >= 0) {
          dream.blocks[idx].kind = 'removed';
          dream.blocks.splice(idx + 1, 0, { bid: uid('b'), srcId: null, text: e.text, kind: 'added', ai: true });
        } else {
          dream.blocks.push({ bid: uid('b'), srcId: null, text: e.text, kind: 'added', ai: true });
        }
      } else if (e.type === 'remove') {
        var j = dream.blocks.findIndex(function (b) { return b.kind === 'orig' && b.srcId === e.srcId; });
        if (j >= 0) dream.blocks[j].kind = 'removed';
      }
    });
  }

  function renderStaged() {
    if (!dream) return;
    var diff = dream.view === 'diff';
    stagedBody.className = 'staged-body' + (diff ? ' diff' : '');
    Array.prototype.forEach.call(stagedDiffSeg.children, function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-view') === dream.view ? 'true' : 'false');
    });
    stagedBody.innerHTML = '';
    dream.blocks.forEach(function (b) {
      var row = document.createElement('div');
      row.className = 'sb k-' + b.kind;
      var mark = document.createElement('span'); mark.className = 'sb-mark';
      mark.textContent = b.kind === 'added' ? '+' : (b.kind === 'removed' ? '−' : '');
      var text = document.createElement('span'); text.className = 'sb-text'; text.textContent = b.text;
      row.appendChild(mark); row.appendChild(text);
      stagedBody.appendChild(row);
    });
    var vis = visibleBlocks();
    stagedCountEl.textContent = (diff ? 'diff · ' : '全文 · ') + vis.length + ' 段';
    stagedDeltaEl.textContent = '+' + addedChars() + ' 字';
    var barTxt = dream.history.length + ' 步 · 暂存稿 +' + addedChars() + ' 字';
    dreamBarMeta.textContent = barTxt;
    if (dreamMBMeta) dreamMBMeta.textContent = barTxt;
    dreamMergeBtn.disabled = dream.history.length === 0 || dream.busy;
    if (dreamMMerge) dreamMMerge.disabled = dreamMergeBtn.disabled;
    if (dreamTabStaged) dreamTabStaged.textContent = ' · ' + vis.length + ' 段';
    if (dreamTabs && isMobile()) {
      $$('#dreamTabs button').forEach(function (b) { b.setAttribute('aria-selected', b.getAttribute('data-dtab') === (dreamLayer.dataset.tab || 'steps') ? 'true' : 'false'); });
    }
  }

  function renderOrigin() {
    if (!dream) return;
    var doc = docById(dream.docId);
    originBody.innerHTML = '';
    var ps = doc ? doc.paras.filter(function (p) { return p.text.trim() !== ''; }) : [];
    ps.forEach(function (p) {
      var el = document.createElement('p'); el.className = 'ob'; el.textContent = p.text;
      originBody.appendChild(el);
    });
    originCountEl.textContent = ps.length + ' 段 · 只读';
  }

  function renderDream() {
    if (!dream) return;
    dreamBody.innerHTML = '';

    // 章节标题来自用户输入：chip 一律 createElement + textContent，不拼 innerHTML（防注入）。
    var chipTitleText = (docById(dream.docId) || {}).title || '';
    var chipOrigCount = dream.blocks.filter(function (b) { return b.kind === 'orig'; }).length;
    var chip = document.createElement('div');
    chip.className = 'intro-chip';
    var chipStar = document.createElement('span');
    chipStar.className = 'star';
    chipStar.textContent = '✦';
    var chipContent = document.createElement('span');
    chipContent.appendChild(document.createTextNode('已带入：'));
    var chipTitle = document.createElement('b');
    chipTitle.textContent = chipTitleText;
    chipContent.appendChild(chipTitle);
    chipContent.appendChild(
      document.createTextNode(' · ' + chipOrigCount + ' 段。想改就逐项勾选或直接往下推。'),
    );
    chip.appendChild(chipStar);
    chip.appendChild(chipContent);
    dreamBody.appendChild(chip);

    if (dream.history.length) {
      var rail = document.createElement('ul'); rail.className = 'rail';
      dream.history.forEach(function (h, i) {
        var li = document.createElement('li');
        li.innerHTML = '第 ' + (i + 1) + ' 步 · <b></b>';
        li.querySelector('b').textContent = h.title;
        rail.appendChild(li);
      });
      dreamBody.appendChild(rail);
    }

    var total = dream.aiMode === 'live' ? dream.maxSteps : dream.steps.length;
    dreamStepMeta.textContent = dream.stepIdx >= total ? '已完成' : '第 ' + (dream.stepIdx + 1) + ' 步 / 共 ' + total + ' 步';

    if (dream.busy) {
      var th = document.createElement('div'); th.className = 'thinking';
      th.textContent = dream.aiMode === 'live' ? '正在调用模型推演下一步…' : '正在推演下一步…';
      dreamBody.appendChild(th);
      if (dream.aiMode === 'live') {
        // 先挂上 AI 来源标记与空叙述：onToken 会把流式片段写进这个 .step-narr
        var liveTag = document.createElement('span'); liveTag.className = 'step-tag';
        liveTag.textContent = '第 ' + (dream.stepIdx + 1) + ' 步 · AI 生成';
        dreamBody.appendChild(liveTag);
        var liveNarr = document.createElement('p');
        liveNarr.className = 'step-narr is-streaming';
        liveNarr.textContent = '';
        dreamBody.appendChild(liveNarr);
      }
      dreamBody.scrollTop = dreamBody.scrollHeight;
      renderStaged();
      return;
    }

    if (dream.stepIdx >= total) {
      var ex = document.createElement('div'); ex.className = 'exhausted';
      ex.innerHTML = '<b>这段梦境先到这儿。</b><br>已经写下 ' + dream.history.length + ' 步。左边可以点 <b>diff</b> 看改了哪儿；满意就点「确定合并」，不满意可以「丢弃」。';
      dreamBody.appendChild(ex);
      renderStaged();
      return;
    }

    var step = dream.steps[dream.stepIdx];
    var tag = document.createElement('span'); tag.className = 'step-tag';
    tag.textContent = '第 ' + (dream.stepIdx + 1) + ' 步 · 等你选' +
      (step.src === 'ai' ? ' · AI 生成' : (step.src === 'script' ? ' · 离线模板' : ''));
    dreamBody.appendChild(tag);

    var narr = document.createElement('p'); narr.className = 'step-narr'; narr.textContent = step.narration;
    dreamBody.appendChild(narr);

    var list = document.createElement('div'); list.className = 'opt-list';
    step.options.forEach(function (opt, i) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'opt-card';
      var title = document.createElement('span'); title.className = 'opt-title';
      var key = document.createElement('span'); key.className = 'opt-key'; key.textContent = String.fromCharCode(65 + i);
      title.appendChild(key); title.appendChild(document.createTextNode(opt.title));
      var desc = document.createElement('span'); desc.className = 'opt-desc'; desc.textContent = opt.desc || '';
      var hint = document.createElement('span'); hint.className = 'opt-hint';
      hint.textContent = '选了之后：' + effectHint(opt.effects) + '（只写进暂存稿）';
      b.appendChild(title); b.appendChild(desc); b.appendChild(hint);
      b.addEventListener('click', function () { chooseOption(opt); });
      list.appendChild(b);
    });
    dreamBody.appendChild(list);

    if (isMobile()) {
      var toggle = document.createElement('button');
      toggle.type = 'button'; toggle.className = 'idea-toggle'; toggle.textContent = '＋ 说点别的';
      var box = document.createElement('div'); box.className = 'idea-mobile'; box.hidden = true;
      box.innerHTML = '<textarea id="ideaInput" placeholder="例如：让他发现钥匙上有一道新鲜的划痕…"></textarea>' +
        '<button type="button" class="btn idea-send" id="ideaSend">发送</button>';
      toggle.addEventListener('click', function () {
        box.hidden = !box.hidden;
        toggle.textContent = box.hidden ? '＋ 说点别的' : '－ 收起';
        if (!box.hidden) { var t0 = $('#ideaInput', box); if (t0) t0.focus(); }
      });
      dreamBody.appendChild(toggle); dreamBody.appendChild(box);
      var mt = $('#ideaInput', box), ms = $('#ideaSend', box);
      ms.addEventListener('click', function () { submitIdea(mt.value); });
      mt.addEventListener('keydown', function (e) {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submitIdea(mt.value); }
      });
    } else {
      var idea = document.createElement('div'); idea.className = 'idea-box';
      idea.innerHTML = '<label for="ideaInput">也可以写下你的想法后提交</label>' +
        '<div class="idea-row"><textarea id="ideaInput" placeholder="例如：让他发现钥匙上有一道新鲜的划痕…"></textarea>' +
        '<button type="button" class="idea-send" id="ideaSend">提交</button></div>';
      dreamBody.appendChild(idea);
      var ta = $('#ideaInput', idea), send = $('#ideaSend', idea);
      send.addEventListener('click', function () { submitIdea(ta.value); });
      ta.addEventListener('keydown', function (e) {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submitIdea(ta.value); }
      });
    }
    renderStaged();
    dreamBody.scrollTop = dreamBody.scrollHeight;
  }

  function chooseOption(opt) {
    if (!dream || dream.busy) return;
    applyEffects(opt.effects);
    dream.history.push({ title: opt.title });
    dream.stepIdx += 1;
    stagedBody.scrollTop = stagedBody.scrollHeight;
    dreamAdvance('');
  }
  function submitIdea(raw) {
    if (!dream || dream.busy) return;
    var idea = (raw || '').trim();
    if (!idea) { toast('先写一句你的想法'); return; }
    var text = /[。！？…」』）)]$/.test(idea) ? idea : idea + '。';
    dream.blocks.push({ bid: uid('b'), srcId: null, text: text, kind: 'added', ai: true });
    dream.history.push({ title: '你的想法：' + (idea.length > 14 ? idea.slice(0, 14) + '…' : idea) });
    dream.stepIdx += 1;
    stagedBody.scrollTop = stagedBody.scrollHeight;
    dreamAdvance(idea);
  }

  function mergeDream() {
    if (!dream || dream.busy) return;
    if (!dream.history.length) { toast('还没有可合并的步骤'); return; }
    var stepsN = dream.history.length;
    pushUndo();
    var doc = docById(dream.docId);
    doc.paras = visibleBlocks().map(function (b) {
      return { id: b.srcId || uid('p'), text: b.text, ai: b.kind === 'added' ? true : !!b.ai };
    });
    if (state.activeId !== dream.docId) {
      state.activeId = dream.docId;
      renderDocList();
    } else {
      renderDocList();
    }
    renderEditor();
    closeDream();
    toast('已合并 ' + stepsN + ' 步到正文 · 一条 ⌘Z 可退回', '撤销', undo);
  }

  stagedDiffSeg.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-view]');
    if (!b || !dream) return;
    dream.view = b.getAttribute('data-view');
    renderStaged();
  });
  function requestCloseDream() {
    if (!dream) return;
    if (isMobile() && dream.history.length) {
      showSheet({
        title: '还有 ' + dream.history.length + ' 步没有合并',
        items: [
          { label: '存进提案箱', sub: '以后再回来接着改（后续版本开放）', onPick: function () { closeDream(); toast('已存进提案箱 · 正文没变'); } },
          { label: '丢弃这次梦境', sub: '步骤清空，正文一个字都不动', danger: true, onPick: function () { discardDream(); } },
          { label: '继续编辑', onPick: function () {} }
        ]
      });
      return;
    }
    closeDream();
  }
  $('#dreamExit').addEventListener('click', function () { closeDream(); });
  if (dreamBack) dreamBack.addEventListener('click', requestCloseDream);
  $('#dreamDiscard').addEventListener('click', function () { discardDream(); });
  dreamMergeBtn.addEventListener('click', function () { mergeDream(); });
  if (dreamMMerge) dreamMMerge.addEventListener('click', function () { mergeDream(); });
  if (dreamMDiscard) dreamMDiscard.addEventListener('click', function () { discardDream(); });
  if (dreamTabs) dreamTabs.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-dtab]'); if (!b || !dream) return;
    dream.tab = b.getAttribute('data-dtab');
    dreamLayer.dataset.tab = dream.tab;
    renderStaged();
  });
  $('#btnDream').addEventListener('click', openDream);

  /* ================= 导出 ================= */
  var exportModal = $('#exportModal'), settingsModal = $('#settingsModal'), trashModal = $('#trashModal');
  var logModal = $('#logModal');
  var exFmtSeg = $('#exFmtSeg');  var exPreview = $('#exPreview'), exRaw = $('#exRaw'), exFileName = $('#exFileName');
  var exSheetMeta = $('#exSheetMeta'), exMeta = $('#exMeta'), exWarn = $('#exWarn');
  var exDownload = $('#exDownload');

  /**
   * 弹窗 / 梦境层的滚动锁统一收口：任一浮层可见就锁 body 滚动，全部不可见才解锁。
   * 以前每个 open/close 各写一份「其他弹窗都隐藏了吗」的条件，新增 logModal 时就漏了两处；
   * 以后再加浮层，只改这里的列表 + 它自己的 hidden 切换即可。
   */
  function syncBodyScrollLock() {
    var layers = [dreamLayer, exportModal, settingsModal, trashModal, logModal];
    var locked = layers.some(function (m) { return m && !m.hidden; });
    document.body.style.overflow = locked ? 'hidden' : '';
  }

  function allParas() {
    syncActiveFromDom();
    var doc = activeDoc();
    if (!doc) return [];
    return doc.paras.map(function (p) { return p.text.trim() === '' ? '' : p.text; });
  }
  function exportParas(doc) {
    var all = doc.paras.map(function (p) { return p.text.trim() === '' ? '' : p.text; });
    return state.exportOpts.skipEmpty ? all.filter(function (t) { return t !== ''; }) : all;
  }
  function buildExportText(fmt, doc) {
    var o = state.exportOpts;
    var ps = exportParas(doc);
    var body = ps.map(function (p) { return (o.indent && p !== '' ? '\u3000\u3000' : '') + p; }).join(o.blank ? '\n\n' : '\n');
    if (fmt === 'md') return '# ' + ((doc.title || '').trim() || '未命名') + '\n\n' + body + '\n';
    return body + '\n';
  }
  function syncSwitches() {
    $$('.switch[data-opt]').forEach(function (sw) {
      sw.setAttribute('aria-checked', state.exportOpts[sw.getAttribute('data-opt')] ? 'true' : 'false');
    });
  }
  function renderExport() {
    var doc = activeDoc(); if (!doc) return;
    var all = allParas();
    var emptyN = all.filter(function (t) { return t === ''; }).length;
    var o = state.exportOpts;
    var ps = o.skipEmpty ? all.filter(function (t) { return t !== ''; }) : all;
    Array.prototype.forEach.call(exFmtSeg.children, function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-fmt') === exFormat ? 'true' : 'false');
    });
    syncSwitches();
    exPreview.className = 'sheet-body' + (o.indent ? ' indent' : '') + (o.blank ? ' gap' : '');
    exPreview.innerHTML = '';
    if (exFormat === 'md') {
      var h = document.createElement('div'); h.className = 'md-h';
      h.textContent = '# ' + ((doc.title || '').trim() || '未命名');
      exPreview.appendChild(h);
    }
    if (!ps.length) {
      var e = document.createElement('p'); e.className = 'p empty'; e.textContent = '正文还是空的，先在左边写两句。';
      exPreview.appendChild(e);
    } else {
      ps.forEach(function (t) {
        var p = document.createElement('p');
        if (t === '') { p.className = 'p blank'; }
        else { p.className = 'p'; p.textContent = t; }
        exPreview.appendChild(p);
      });
    }
    var warnMd = exFormat === 'md' && !o.blank;
    exWarn.hidden = !warnMd;
    if (warnMd) exWarn.textContent = 'Markdown 靠空行分段：关掉「段间空行」后，预览里两段会连成一段，导出到 Markdown 渲染器里也会如此。';
    var base = ((doc.title || '').trim() || '未命名') + (exFormat === 'md' ? '.md' : '.txt');
    exFileName.textContent = base;
    exSheetMeta.textContent = ps.length + ' 段 · 缩进' + (o.indent ? '开' : '关') + ' · 空行' + (o.blank ? '开' : '关') + ' · 空段' + (o.skipEmpty ? '忽略' : '保留') + (emptyN ? '（' + emptyN + '）' : '');
    exRaw.textContent = buildExportText(exFormat, doc);
    exDownload.textContent = exFormat === 'md' ? '下载 MD' : '下载 TXT';
    exMeta.textContent = '导出的内容就是上面预览 · ' + base;
  }
  /* 弹层控制器（kit/DialogHost）：把「hidden 切换 → 滚动锁 → 重算遮挡 → layerStack」收一处。
   * 旧 class 名与 DOM 结构全部不动（双跑）；Esc 由 layerStack.closeTop() 走 prio 关。 */
  var dialogHost = createDialogHost(layerStack);
  var exportDlg = dialogHost.register({
    id: 'export',
    root: exportModal,
  }, {
    layer: 'export',
    // 开/关通知：reason='layer' = 用户按 Esc / 返回键关的（E3 记账与埋点靠这个区分）
    onOpenChange: function (open, reason) {
      void reason;
      syncBodyScrollLock();
      if (!open) updateGhostPill();
    },
  });

  function openExport() {
    if (exportDlg.isOpen()) return;
    syncActiveFromDom();
    if (!exportDlg.open()) return;
    updateGhostPill();
    renderExport();
  }
  /** fromPop=true 表示「外部（layerStack.closeTop）已经摘了栈」——只关 DOM，不再回摘。 */
  function closeExport(fromPop) {
    if (fromPop) { exportDlg.closeFromLayer(); return; }
    exportDlg.close();
  }
  $('#btnExport').addEventListener('click', openExport);
  $('#btnExportM').addEventListener('click', openExport);
  sbExport.addEventListener('click', openExport);
  exFmtSeg.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-fmt]');
    if (!b) return;
    exFormat = b.getAttribute('data-fmt');
    renderExport();
    updateStatusBar();
  });
  $$('.switch[data-opt]').forEach(function (sw) {
    sw.addEventListener('click', function () {
      var key = sw.getAttribute('data-opt');
      state.exportOpts[key] = !state.exportOpts[key];
      syncSwitches();
      updateStatusBar();
      if (!exportModal.hidden) renderExport();
    });
  });
  $$('.opt-row').forEach(function (row) {
    row.addEventListener('click', function (e) {
      if (!isMobile() || e.target.closest('.switch')) return;
      var sw = row.querySelector('.switch[data-opt]');
      if (sw) sw.click();
    });
  });
  exDownload.addEventListener('click', function () {
    var doc = activeDoc(); if (!doc) return;
    var text = buildExportText(exFormat, doc);
    var name = ((doc.title || '').trim() || '未命名') + (exFormat === 'md' ? '.md' : '.txt');
    var blob = new Blob([text], { type: exFormat === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
    toast('已下载 ' + name);
  });
  $('#exCopy').addEventListener('click', function () {
    var doc = activeDoc(); if (!doc) return;
    var text = buildExportText(exFormat, doc);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制导出文本'); }, function () { toast('复制失败，展开「看导出的原始文本」手动复制'); });
    } else {
      toast('这个环境不支持自动复制，展开「看导出的原始文本」手动复制');
    }
  });

  /* ================= 回收站 =================
   * 删除章节只是移入回收站，可恢复；回收站里的「彻底删除 / 清空回收站」才真正丢弃。
   * 回收站随工作区快照持久化（浏览器 localStorage / 桌面 SQLite）。 */
  var trashListEl = $('#trashList'), trashEmptyEl = $('#trashEmpty'), trashCountEl = $('#trashCount');
  var trashMetaEl = $('#trashMeta'), trashEmptyBtn = $('#trashEmptyBtn');

  function fmtTrashTime(ms) {
    var t = Number(ms);
    if (!isFinite(t) || t <= 0) return '未知时间';
    var d = new Date(t);
    var hh = ('0' + d.getHours()).slice(-2);
    var mm = ('0' + d.getMinutes()).slice(-2);
    var md = (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 ' + hh + ':' + mm;
    return d.getFullYear() === new Date().getFullYear() ? md : d.getFullYear() + ' 年 ' + md;
  }
  function trashParaCount(paras) {
    return (paras || []).filter(function (p) { return p && String(p.text || '').trim() !== ''; }).length;
  }

  function renderTrashUi() {
    var list = state.trash || [];
    var n = list.length;
    if (trashCountEl) {
      trashCountEl.textContent = String(n);
      trashCountEl.classList.toggle('is-zero', n === 0);
    }
    if (trashListEl) {
      trashListEl.innerHTML = '';
      list.forEach(function (e) {
        var li = document.createElement('li');
        li.className = 'trash-item';
        li.dataset.trashId = e.id;
        var main = document.createElement('div');
        main.className = 'trash-item-main';
        var ttl = document.createElement('div');
        ttl.className = 'trash-item-title';
        ttl.textContent = e.title || '无题';
        var meta = document.createElement('div');
        meta.className = 'trash-item-meta';
        meta.textContent = fmtTrashTime(e.deletedAt) + ' · ' + trashParaCount(e.paras) + ' 段';
        main.appendChild(ttl); main.appendChild(meta);

        var acts = document.createElement('div');
        acts.className = 'trash-item-acts';
        var restoreBtn = document.createElement('button');
        restoreBtn.type = 'button'; restoreBtn.className = 'mini-btn'; restoreBtn.textContent = '恢复';
        restoreBtn.addEventListener('click', function () { restoreTrash(e.id); });
        var purgeBtn = document.createElement('button');
        purgeBtn.type = 'button'; purgeBtn.className = 'mini-btn is-danger'; purgeBtn.textContent = '彻底删除';
        purgeBtn.addEventListener('click', function () { confirmPurgeTrash(e); });
        acts.appendChild(restoreBtn); acts.appendChild(purgeBtn);

        li.appendChild(main); li.appendChild(acts);
        trashListEl.appendChild(li);
      });
      trashListEl.hidden = n === 0;
    }
    if (trashEmptyEl) trashEmptyEl.hidden = n !== 0;
    if (trashMetaEl) trashMetaEl.textContent = n ? ('共 ' + n + ' 章 · 彻底删除后无法恢复') : '暂无已删除章节';
    if (trashEmptyBtn) trashEmptyBtn.disabled = n === 0;
  }

  function openTrash() {
    if (!trashModal.hidden) return;
    renderTrashUi();
    trashModal.hidden = false;
    syncBodyScrollLock();
    pushLayer('trash', function () { closeTrash(true); });
    updateGhostPill();
  }
  function closeTrash(fromPop) {
    if (trashModal.hidden) return;
    trashModal.hidden = true;
    syncBodyScrollLock();
    if (!fromPop) closeLayer('trash');
    updateGhostPill();
  }
  function confirmPurgeTrash(entry) {
    showSheet({
      title: '彻底删除「' + (entry.title || '无题') + '」？',
      items: [
        { label: '取消', onPick: function () {} },
        { label: '彻底删除', sub: '删除后无法恢复', danger: true, onPick: function () { purgeTrash(entry.id); } }
      ]
    });
  }
  function purgeTrash(id) {
    state.trash = purgeTrashEntry(state.trash, id);
    renderTrashUi();
    toast('已彻底删除');
  }
  function emptyTrash() {
    state.trash = clearTrash();
    renderTrashUi();
    toast('回收站已清空');
  }
  function restoreTrash(id) {
    syncActiveFromDom(); // 先把当前章节里未落盘的编辑收回 state，避免切章丢失
    var res = restoreTrashEntry(state.docs, state.trash, id, idSeq);
    if (!res.entry) return;
    if (dream) closeDream();
    state.docs = res.docs;
    state.trash = res.trash;
    state.activeId = res.entry.id;
    undoStack.clear();
    renderDocList();
    renderEditor();
    renderTrashUi();
    if (!trashModal.hidden) closeTrash();
    toast('已恢复「' + (res.entry.title || '无题') + '」');
  }
  if ($('#btnTrash')) $('#btnTrash').addEventListener('click', function () { closeSide(); openTrash(); });
  if (trashEmptyBtn) trashEmptyBtn.addEventListener('click', function () {
    var n = (state.trash || []).length;
    if (!n) return;
    showSheet({
      title: '清空回收站？',
      items: [
        { label: '取消', onPick: function () {} },
        { label: '彻底删除 ' + n + ' 章', sub: '删除后无法恢复', danger: true, onPick: function () { emptyTrash(); } }
      ]
    });
  });

  /* ================= 错误日志 =================
   * 捕获点（model.fetch / model.generate / persist.local / desktop.bootstrap / window）
   * 把错误写进 error-log.ts 的内存 + localStorage；这里只负责渲染、复制与主动清空。
   * 渲染一律 createElement + textContent，绝不用 innerHTML：错误文案来自外部接口，不能当 HTML 解析。 */
  var logListEl = $('#logList'), logEmptyEl = $('#logEmpty'), logMetaEl = $('#logMeta');
  var logCopyBtn = $('#logCopyBtn'), logClearBtn = $('#logClearBtn'), logCountEl = $('#logCount');
  var btnOpenLog = $('#btnOpenLog');

  function renderLogUi() {
    var list = getErrorLog();
    var n = list.length;
    if (logCountEl) logCountEl.textContent = n + ' 条';
    if (logMetaEl) logMetaEl.textContent = n ? ('共 ' + n + ' 条') : '暂无记录';
    if (logCopyBtn) logCopyBtn.disabled = n === 0;
    if (logClearBtn) logClearBtn.disabled = n === 0;
    if (logEmptyEl) logEmptyEl.hidden = n !== 0;
    if (!logListEl) return;
    logListEl.textContent = '';
    list.forEach(function (e) {
      var li = document.createElement('li');
      li.className = 'log-item';
      var head = document.createElement('div');
      head.className = 'log-head';
      var time = document.createElement('time');
      time.className = 'log-time';
      time.textContent = formatLogTime(e.t);
      var scope = document.createElement('span');
      scope.className = 'log-scope';
      scope.textContent = e.scope;
      head.appendChild(time); head.appendChild(scope);
      var msg = document.createElement('div');
      msg.className = 'log-msg';
      msg.textContent = e.message;
      li.appendChild(head); li.appendChild(msg);
      if (e.detail) {
        var pre = document.createElement('pre');
        pre.className = 'log-detail';
        pre.textContent = String(e.detail);
        li.appendChild(pre);
      }
      logListEl.appendChild(li);
    });
    logListEl.hidden = n === 0;
  }

  function openLog() {
    if (!logModal || !logModal.hidden) return;
    renderLogUi();
    logModal.hidden = false;
    syncBodyScrollLock();
    pushLayer('log', function () { closeLog(true); });
    updateGhostPill();
  }
  function closeLog(fromPop) {
    if (!logModal || logModal.hidden) return;
    logModal.hidden = true;
    syncBodyScrollLock();
    if (!fromPop) closeLayer('log');
    updateGhostPill();
  }
  if (btnOpenLog) btnOpenLog.addEventListener('click', openLog);
  if (logClearBtn) logClearBtn.addEventListener('click', function () {
    if (getErrorLog().length === 0) return;
    showSheet({
      title: '清空错误日志？',
      items: [
        { label: '取消', onPick: function () {} },
        { label: '清空日志', sub: '清空后无法恢复', danger: true, onPick: function () {
            clearErrorLog();
            renderLogUi();
            toast('错误日志已清空');
          } }
      ]
    });
  });
  if (logCopyBtn) logCopyBtn.addEventListener('click', function () {
    var text = getErrorLogText();
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制错误日志'); }, function () { toast('复制失败，请手动选择文本'); });
    } else {
      toast('复制失败，请手动选择文本');
    }
  });

  /* ================= 设置 / 主题 ================= */
  function applyTheme() {
    var info = themeInfo(state.theme);
    state.theme = info.id;
    document.documentElement.setAttribute('data-theme', info.id);
    document.documentElement.style.colorScheme = info.mode;
    var tb = $('#themeBtn');
    tb.textContent = info.mode === 'dark' ? '☀' : '☾';
    tb.setAttribute('title', '当前：' + info.name + ' · 点击切换到' + (info.mode === 'dark' ? '明色' : '暗色'));
    tb.setAttribute('aria-label', '切换主题（当前：' + info.name + '）');
    $$('#themeGrid button[data-theme-opt]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-theme-opt') === info.id ? 'true' : 'false');
    });
    if (typeof updateStatusBar === 'function') updateStatusBar();
  }
  /* 记住明 / 暗各自最近用的一套，☀/☾ 一键在两组之间来回切 */
  function rememberThemePair() {
    try {
      var mode = themeInfo(state.theme).mode;
      localStorage.setItem(lastThemeKey(mode), state.theme);
    } catch (e) {}
  }
  function lastOf(mode, fallback) {
    try {
      var v = localStorage.getItem(lastThemeKey(mode));
      if (v && themeInfo(v).id === v) return v;
    } catch (e) {}
    return fallback;
  }
  function toggleTheme() {
    rememberThemePair();
    var mode = themeInfo(state.theme).mode;
    state.theme = mode === 'dark' ? lastOf('light', 'paper') : lastOf('dark', 'graphite');
    applyTheme();
  }
  $('#themeBtn').addEventListener('click', toggleTheme);
  sbTheme.addEventListener('click', toggleTheme);
  $('#themeGrid').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-theme-opt]');
    if (!b) return;
    rememberThemePair();
    state.theme = b.getAttribute('data-theme-opt');
    applyTheme();
  });

  /* ================= 正文字号快捷调节（底部状态条 A− / A+，点数值恢复默认） ================= */
  var LS_FS = STORAGE_KEYS.editorFontSize;
  var FS_MIN = 12, FS_MAX = 28, FS_STEP = 0.5, FS_DEFAULT = 17.5;
  var editorFs = null;
  try {
    var savedFs = parseFloat(localStorage.getItem(LS_FS));
    if (isFinite(savedFs) && savedFs >= FS_MIN && savedFs <= FS_MAX) editorFs = Math.round(savedFs * 2) / 2;
  } catch (e) {}
  function formatFs(v) { return String(Math.round(v * 10) / 10); }
  function currentFs() {
    if (editorFs !== null) return editorFs;
    var raw = parseFloat(getComputedStyle(prose).fontSize);
    return isFinite(raw) ? Math.round(raw * 10) / 10 : FS_DEFAULT;
  }
  function applyFs() {
    if (editorFs !== null) document.documentElement.style.setProperty('--editor-fs', formatFs(editorFs) + 'px');
    else document.documentElement.style.removeProperty('--editor-fs');
    var cur = currentFs();
    if (fsVal) fsVal.textContent = formatFs(cur);
    if (fsDec) fsDec.disabled = editorFs !== null && editorFs <= FS_MIN;
    if (fsInc) fsInc.disabled = editorFs !== null && editorFs >= FS_MAX;
  }
  function setFs(v) {
    editorFs = Math.min(FS_MAX, Math.max(FS_MIN, Math.round(v * 2) / 2));
    try { localStorage.setItem(LS_FS, formatFs(editorFs)); } catch (e) {}
    applyFs();
  }
  function resetFs() {
    editorFs = null;
    try { localStorage.removeItem(LS_FS); } catch (e) {}
    applyFs();
    toast('正文字号已恢复默认（' + formatFs(currentFs()) + '）');
  }
  function cycleFsPreset() {
    var presets = [15, 16.5, 17.5, 19, 21, 23];
    var cur = currentFs();
    var next = presets[0];
    for (var i = 0; i < presets.length; i++) { if (presets[i] > cur + 0.01) { next = presets[i]; break; } }
    setFs(next);
    toast('正文字号 ' + formatFs(currentFs()));
  }
  if (fsDec) fsDec.addEventListener('click', function () { setFs(currentFs() - FS_STEP); });
  if (fsInc) fsInc.addEventListener('click', function () { setFs(currentFs() + FS_STEP); });
  if (fsVal) fsVal.addEventListener('click', resetFs);

  function openSettings() {
    if (!settingsModal.hidden) return;
    settingsModal.hidden = false;
    syncBodyScrollLock();
    syncSwitches();
    applyTheme();
    renderLogUi();
    pushLayer('settings', function () { closeSettings(true); });
    updateGhostPill();
  }
  function closeSettings(fromPop) {
    if (settingsModal.hidden) return;
    settingsModal.hidden = true;
    syncBodyScrollLock();
    if (!fromPop) closeLayer('settings');
    updateGhostPill();
  }
  $('#settingsBtn').addEventListener('click', openSettings);
  if (sbModel) sbModel.addEventListener('click', openSettings);

  $$('[data-close]').forEach(function (el) {
    el.addEventListener('click', function () {
      var which = el.getAttribute('data-close');
      if (which === 'export') closeExport();
      if (which === 'settings') closeSettings();
      if (which === 'trash') closeTrash();
      if (which === 'log') closeLog();
    });
  });

  /* ================= 全局键盘 ================= */
  document.addEventListener('keydown', function (e) {
    var mod = e.metaKey || e.ctrlKey;

    if (e.key === 'Escape') {
      // Esc 唯一权威：layerStack.closeTop()（按 prio 关最高层，不是 LIFO —— 见 services/layer-stack.ts 表）
      // 原来这 11 条 if 链已删；各层在打开时各自 pushHistory / pushGuard 登记回来。
      layerStack.closeTop();
      return;
    }

    // 文风卡面板（data-mode='style'）里方向键/Enter/Tab 交还浏览器原生行为
    if (drawer.classList.contains('open') && drawer.dataset.mode !== 'style') {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveCand(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); moveCand(-1); return; }
      if (e.key === 'Enter') { e.preventDefault(); applyCandidate(); return; }
      if (e.key === 'Tab') { e.preventDefault(); moveCand(e.shiftKey ? -1 : 1); return; }
    }

    if (mod && e.key === '\\') {
      e.preventDefault();
      if (drawer.classList.contains('open')) { closeDrawer(); return; }
      if (savedSel && !selToolbar.hidden) { openDrawer('改写'); return; }
      toast('先选中一句，再按 ⌘\\ 或点工具条');
      return;
    }
    if (mod && e.shiftKey && (e.key === 'd' || e.key === 'D')) { e.preventDefault(); if (dream) closeDream(); else openDream(); return; }
    if (mod && (e.key === 'e' || e.key === 'E')) { e.preventDefault(); if (exportModal.hidden) openExport(); else closeExport(); return; }
    if (mod && e.key === 'Enter') {
      if (dream) { e.preventDefault(); mergeDream(); return; }
      if (!exportModal.hidden || !settingsModal.hidden) return;
      if (!e.shiftKey) {
        if (ghost && ghost.state === 'ready') { e.preventDefault(); acceptGhost(); return; }
        if (ghost) { e.preventDefault(); return; }
        if (document.activeElement === prose) {
          var cpara = caretPara();
          if (cpara) {
            e.preventDefault();
            var cat = caretOffsetIn(cpara);
            startGhostFlow(cpara, cat == null ? paraText(cpara).length : cat);
            return;
          }
        }
      }
      return;
    }
    if (mod && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
      var ae = document.activeElement;
      var inField = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA');
      if (inField) return;
      if (!dreamLayer.hidden) return;
      e.preventDefault();
      undo();
      return;
    }
  });

  $('#docTitle').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); prose.focus(); }
  });

  /* ================= 手机壳层绑定 ================= */
  var mMenuBtn = $('#mMenuBtn'), mDreamBtn = $('#mDreamBtn'), mMoreBtn = $('#mMoreBtn');
  if (mMenuBtn) mMenuBtn.addEventListener('click', function () { if (sidebar.classList.contains('open')) closeSide(); else openSide(); });
  if (mDreamBtn) mDreamBtn.addEventListener('click', openDream);
  if (mMoreBtn) mMoreBtn.addEventListener('click', function () {
    showSheet({
      title: '更多',
      items: [
        { label: '导出', sub: 'TXT / Markdown · 排版设置', onPick: function () { openExport(); } },
        { label: '设置', sub: '主题与导出默认值', onPick: function () { openSettings(); } },
        { label: '切换明暗', sub: '现在是' + themeInfo(state.theme).name + '，点一下换到' + (themeInfo(state.theme).mode === 'dark' ? '明色' : '暗色'), onPick: function () { toggleTheme(); } },
        { label: '字号 · ' + formatFs(currentFs()), sub: '点按切换正文字号（也可用底部 A− / A+）', onPick: function () { cycleFsPreset(); } },
        { label: '手势提示', onPick: function () { toast('点段落 → ✦ 续写；选中文字 → 底部改写；梦境里切 tab 看暂存稿'); } }
      ]
    });
  });
  if (mTitle) mTitle.addEventListener('click', function () {
    try { editorPane.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) {}
    docTitle.focus();
    try { docTitle.select(); } catch (e) {}
  });
  sideScrim.addEventListener('click', function () { closeSide(); });
  drawerScrim.addEventListener('click', function () { closeDrawer(); });
  scrim.addEventListener('click', function () { if (drawer.classList.contains('open')) closeDrawer(); });
  actionScrim.addEventListener('click', function () { hideSheet(); });
  actionCancel.addEventListener('click', function () { hideSheet(); });
  bindTap(drawerApplyBtn, function () { applyCandidate(); });
  $('#drawerClose').addEventListener('click', function () { closeDrawer(); });
  // 文风卡面板的事件委托（一个 click 监听；[data-style-act] / [data-style-layer]）
  if (stylePanel) bindStylePanel(stylePanel, {
    onClose: function () { closeStylePanel(); },
    onWriteFirst: function () {
      var el = stylePanelAnchorEl;
      closeStylePanel();
      hideToolbar();
      try { prose.focus(); } catch (e) {}
      if (el && el.isConnected) placeCaretEnd(el);
    },
    onRetry: function () {
      if (!stylePanelState) return;
      stylePanelState = stylePanelLoading(stylePanelState);
      if (stylePanel) renderStylePanel(stylePanel, stylePanelState);
      loadStyleCard();
    },
    onSwitchLayer: function (layer) {
      if (!stylePanelState) return;
      stylePanelState = Object.assign({}, stylePanelState, { layer: layer === 'tune' ? 'tune' : 'mine' });
      if (stylePanel) renderStylePanel(stylePanel, stylePanelState);
    },
  });

  /* 候选 sheet：拖 grabber 下拉关闭 */
  var dragS = null;
  drawerGrabber.addEventListener('touchstart', function (e) {
    if (!isMobile() || !drawer.classList.contains('open') || drawer.dataset.mode === 'style') return;
    var t = e.touches[0]; if (!t) return;
    dragS = { y: t.clientY, t: Date.now(), dy: 0 };
    drawer.classList.add('dragging');
    drawer.style.transform = 'translateY(0px)';
  }, { passive: true });
  drawerGrabber.addEventListener('touchmove', function (e) {
    if (!dragS) return;
    var t = e.touches[0]; if (!t) return;
    dragS.dy = Math.max(0, t.clientY - dragS.y);
    drawer.style.transform = 'translateY(' + dragS.dy + 'px)';
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
  function endDrawerDrag() {
    if (!dragS) return;
    var dy = dragS.dy, dt = Math.max(1, Date.now() - dragS.t), v = dy / dt;
    dragS = null;
    drawer.classList.remove('dragging');
    drawer.style.transform = '';
    if (dy > 80 || v > 0.6) closeDrawer();
  }
  drawerGrabber.addEventListener('touchend', endDrawerDrag);
  drawerGrabber.addEventListener('touchcancel', endDrawerDrag);

  /* 视口 / 软键盘事件 */
  if (vv) {
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', function () { if (isMobile()) scheduleFloatingUpdate(); });
  }
  window.addEventListener('orientationchange', function () { setTimeout(syncViewport, 120); });
  window.addEventListener('focusin', function (e) {
    if (!isMobile()) return;
    if (e.target === prose) {
      var p = caretPara();
      if (p) {
        requestAnimationFrame(function () { try { p.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (err) {} });
        setTimeout(function () {
          var p2 = caretPara() || p;
          if (p2 && p2.isConnected) { try { p2.scrollIntoView({ block: 'center' }); } catch (err) {} }
          syncViewport();
        }, 320);
      }
    }
    setTimeout(syncViewport, 300);
  });
  window.addEventListener('focusout', function () { if (isMobile()) setTimeout(syncViewport, 120); });

  /* ================= 启动 ================= */
  document.addEventListener('mousedown', function (e) {
    if (selToolbar.hidden) return;
    if (e.target.closest('#selToolbar')) return;
    if (e.target.closest('#prose')) return;
    hideToolbar();
  });
  editorPane.addEventListener('scroll', function () { if (!selToolbar.hidden) updateToolbar(); scheduleFloatingUpdate(); });
  window.addEventListener('resize', function () {
    hideToolbar();
    if (isMobile()) { if (selTimer) { clearTimeout(selTimer); selTimer = null; } }
    syncViewport();
    scheduleFloatingUpdate();
    applyFs();
  });

  /* ================= 梦境原文栏收起（大屏：原文在左，可收起，让暂存稿居中占满） ================= */
  var dreamGrid = $('#dreamGrid'), originToggle = $('#originToggle'), originReopen = $('#originReopen');
  var LS_ORIGIN = STORAGE_KEYS.originCollapsed;
  var originCollapsed = false;
  try { originCollapsed = localStorage.getItem(LS_ORIGIN) === '1'; } catch (e) {}
  function applyOriginCollapsed(v) {
    originCollapsed = !!v;
    if (dreamGrid) dreamGrid.classList.toggle('origin-collapsed', originCollapsed);
    if (originReopen) originReopen.hidden = !originCollapsed;
    if (originToggle) {
      originToggle.setAttribute('aria-expanded', originCollapsed ? 'false' : 'true');
      originToggle.textContent = originCollapsed ? '展开' : '收起';
      originToggle.title = originCollapsed ? '展开原文' : '收起原文';
    }
  }
  if (dreamGrid) {
    applyOriginCollapsed(originCollapsed);
    if (originToggle) originToggle.addEventListener('click', function () {
      applyOriginCollapsed(true);
      try { localStorage.setItem(LS_ORIGIN, '1'); } catch (e) {}
    });
    if (originReopen) originReopen.addEventListener('click', function () {
      applyOriginCollapsed(false);
      try { localStorage.setItem(LS_ORIGIN, '0'); } catch (e) {}
    });
  }

  /* ================= 桌面侧栏收起（≥1024） ================= */
  var sideToggle = $('#sideToggle'), LS_SIDE = STORAGE_KEYS.sidebarCollapsed;
  var sideCollapsed = false;
  try { sideCollapsed = localStorage.getItem(LS_SIDE) === '1'; } catch (e) {}
  function applySideCollapsed(v) {
    sideCollapsed = !!v;
    workbench.classList.toggle('side-collapsed', sideCollapsed);
    if (sideToggle) {
      sideToggle.setAttribute('aria-expanded', sideCollapsed ? 'false' : 'true');
      sideToggle.setAttribute('aria-label', sideCollapsed ? '展开章节列表' : '收起章节列表');
      sideToggle.title = sideCollapsed ? '展开章节列表' : '收起章节列表（让正文区更大）';
    }
  }
  if (sideToggle) {
    applySideCollapsed(sideCollapsed);
    sideToggle.addEventListener('click', function () {
      applySideCollapsed(!sideCollapsed);
      try { localStorage.setItem(LS_SIDE, sideCollapsed ? '1' : '0'); } catch (e) {}
    });
  }


  /* ================= 书架层（多书管理，接入 worksStore） =================
   * 这一层复用编辑器既有函数（renderDocList/renderEditor/toast 等），
   * state.docs/activeId/trash 始终是「当前书」镜像，committed 到 store 的是同一份内容。 */
  var shelfLayer = $('#shelfLayer'), shelfGrid = $('#shelfGrid'), shelfListEl = $('#shelfList');
  var shelfEmpty = $('#shelfEmpty'), shelfCount = $('#shelfCount'), shelfSortSel = $('#shelfSort');
  var shelfViewSeg = $('#shelfViewSeg'), cardMenu = $('#cardMenu'), cardMenuPin = $('#cardMenuPin');
  var btnBookPick = $('#btnBookPick'), bookPickName = $('#bookPickName');
  var pickerMenu = $('#pickerMenu'), pickerList = $('#pickerList'), pickerMore = $('#pickerMore');
  var inputDlg = $('#inputDlg'), inputDlgTitle = $('#inputDlgTitle'), inputDlgDesc = $('#inputDlgDesc');
  var inputDlgField = $('#inputDlgField'), inputDlgOk = $('#inputDlgOk');
  var confirmDlg = $('#confirmDlg'), confirmDlgTitle = $('#confirmDlgTitle'), confirmDlgDesc = $('#confirmDlgDesc');
  var confirmDlgOk = $('#confirmDlgOk');
  var btnShelfTrash = $('#btnShelfTrash'), shelfTrashCount = $('#shelfTrashCount');
  var trashDlg = $('#trashDlg'), shelfTrashList = $('#shelfTrashList'), shelfTrashEmpty = $('#shelfTrashEmpty');
  var sbShelfStats = $('#sbShelfStats'), sbShelfTrashMeta = $('#sbShelfTrashMeta');
  var sbVersion = $('#sbVersion'), sbUpdate = $('#sbUpdate'), verDot = $('#verDot'), verText = $('#verText');
  var sbUpdateText = $('#sbUpdateText');
  var updateDlg = $('#updateDlg'), updateDlgDesc = $('#updateDlgDesc'), updateMeta = $('#updateMeta');
  var btnUpdateNow = $('#btnUpdateNow');

  function shelfEl(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function curBook() {
    for (var i = 0; i < books.length; i++) if (books[i].id === currentBookId) return books[i];
    return null;
  }
  function bookById(id) {
    for (var i = 0; i < books.length; i++) if (books[i].id === id) return books[i];
    return null;
  }
  function bookWords(b) {
    // 元数据里有权威字数（桌面端只预载当前书正文，其余书靠 store 的 charCount）时优先用它；
    // 当前书编辑后 b.docs 是实时镜像，重新计算保证即时反映。
    if (b.id === currentBookId && b.docs && b.docs.length) {
      var n = 0;
      b.docs.forEach(function (d) {
        (d.paras || []).forEach(function (p) { n += Array.from(String(p.text || '').replace(/\s/g, '')).length; });
      });
      return n;
    }
    if (typeof b.charCount === 'number') return b.charCount;
    var m = 0;
    (b.docs || []).forEach(function (d) {
      (d.paras || []).forEach(function (p) { m += Array.from(String(p.text || '').replace(/\s/g, '')).length; });
    });
    return m;
  }
  function activeChapterOf(b) {
    for (var i = 0; i < (b.docs || []).length; i++) if (b.docs[i].id === b.activeDocId) return b.docs[i];
    return b.docs && b.docs[0];
  }
  function sortedBooks() {
    var arr = books.slice();
    if (shelfSort === 'name') arr.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh'); });
    else if (shelfSort === 'words') arr.sort(function (a, b) { return bookWords(b) - bookWords(a); });
    else arr.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    return arr.sort(function (a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0); });
  }
  function relTime(ts) {
    var d = Math.floor((Date.now() - (ts || 0)) / 86400000);
    if (d <= 0) return '今天';
    if (d === 1) return '昨天';
    if (d < 7) return d + ' 天前';
    if (d < 30) return Math.floor(d / 7) + ' 周前';
    var dt = new Date(ts);
    return (dt.getMonth() + 1) + ' 月 ' + dt.getDate() + ' 日';
  }
  function hashStr(s) {
    var h = 0; s = String(s);
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  }
  var COVERS = [
    { l: ['#e7dfcf', '#8a8171', '#5f5849'], d: ['#2a3038', '#3f4854', '#c9d1d9'] },
    { l: ['#dce7e2', '#547268', '#42615a'], d: ['#22302e', '#39514b', '#bfd6d0'] },
    { l: ['#eae0dc', '#9c7b73', '#6f564f'], d: ['#2f2725', '#4e3f3b', '#d6c3bd'] },
    { l: ['#e4e2e9', '#767389', '#575470'], d: ['#2a2833', '#45425a', '#cdc9dd'] },
    { l: ['#e3e6dd', '#7e8a6c', '#5d6a4c'], d: ['#272e24', '#3f4b38', '#c5d2b6'] },
    { l: ['#ece7d9', '#8d8663', '#66603f'], d: ['#2e2b22', '#4a4636', '#d3cdb4'] }
  ];
  function coverStyle(seed) {
    var p = COVERS[hashStr(seed) % COVERS.length];
    return '--cv-bg-l:' + p.l[0] + ';--cv-spine-l:' + p.l[1] + ';--cv-ink-l:' + p.l[2] +
      ';--cv-bg-d:' + p.d[0] + ';--cv-spine-d:' + p.d[1] + ';--cv-ink-d:' + p.d[2];
  }
  function initialOf(name) {
    var s = String(name || '').trim();
    return s ? Array.from(s)[0] : '书';
  }
  function newBookId() { return 'b-' + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36); }

  /* ---- store 同步（异步；内存 books 同步操作，失败不打断写作） ---- */
  function snapshotOfBook(b) {
    return { docs: b.docs, activeId: b.activeDocId, exportOpts: state.exportOpts, trash: b.trash || [] };
  }
  function queueShelfSave() {
    if (shelfSaveTimer) { clearTimeout(shelfSaveTimer); shelfSaveTimer = null; }
    shelfSaveTimer = setTimeout(function () {
      shelfSaveTimer = null;
      var b = curBook();
      if (!b || !shelfBootstrapped) return;
      worksStore.saveWorkspace(snapshotOfBook(b)).catch(function (e) {
        recordError('shelf.save', e);
      });
    }, 350);
  }
  function flushCurrentBookSync() {
    if (shelfSaveTimer) { clearTimeout(shelfSaveTimer); shelfSaveTimer = null; }
    var b = curBook();
    if (!b) return Promise.resolve();
    if (activeDoc()) syncActiveFromDom();
    b.docs = state.docs; b.trash = state.trash; b.activeDocId = state.activeId;
    b.chapterCount = b.docs.length;
    b.charCount = bookWords(b);
    b.updatedAt = Date.now();
    if (!shelfBootstrapped) return Promise.resolve();
    return worksStore.saveWorkspace(snapshotOfBook(b)).catch(function (e) { recordError('shelf.flush', e); });
  }

  /* ---- 书架渲染（全部 textContent，不拼 innerHTML） ---- */
  function renderShelfStatus() {
    var chapters = 0, chars = 0;
    books.forEach(function (b) {
      chapters += (b.id === currentBookId && b.docs && b.docs.length) ? b.docs.length : (typeof b.chapterCount === 'number' ? b.chapterCount : (b.docs || []).length);
      chars += bookWords(b);
    });
    if (sbShelfStats) sbShelfStats.textContent = books.length + ' 本 · ' + chapters + ' 章 · ' + chars.toLocaleString() + ' 字';
    if (shelfTrashCount) {
      shelfTrashCount.textContent = String(trashCount());
      shelfTrashCount.classList.toggle('is-on', trashCount() > 0);
    }
    if (sbShelfTrashMeta) sbShelfTrashMeta.textContent = '回收站 ' + trashCount() + ' 本';
  }
  function trashCount() { return worksStore ? shelfTrash.length : 0; }
  var shelfTrash = []; // {id,name,deletedAt,chapterCount}

  function renderShelf() {
    var arr = sortedBooks();
    if (shelfCount) shelfCount.textContent = '共 ' + arr.length + ' 本';
    renderShelfStatus();
    var empty = arr.length === 0;
    if (shelfEmpty) shelfEmpty.hidden = !empty;
    if (shelfGrid) shelfGrid.hidden = empty || shelfView !== 'grid';
    if (shelfListEl) shelfListEl.hidden = empty || shelfView !== 'list';
    if (shelfViewSeg) $$('#shelfViewSeg button').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-view') === shelfView ? 'true' : 'false');
    });
    if (shelfSortSel) shelfSortSel.value = shelfSort;

    if (shelfGrid) {
      shelfGrid.textContent = '';
      arr.forEach(function (b) {
        var card = shelfEl('article', 'book' + (b.pinned ? ' pinned' : ''));
        card.style.cssText = coverStyle(b.id);
        var hit = shelfEl('button', 'hit');
        hit.type = 'button';
        hit.setAttribute('aria-label', '打开《' + b.name + '》');
        hit.addEventListener('click', function () { openBook(b.id); });
        card.appendChild(hit);
        var cv = shelfEl('div', 'cv');
        ['spine', 'curve', 'hi', 'paper'].forEach(function (c) { cv.appendChild(shelfEl('i', c)); });
        cv.appendChild(shelfEl('i', 'ribbon'));
        var wm = shelfEl('div', 'wm', initialOf(b.name));
        wm.setAttribute('aria-hidden', 'true');
        cv.appendChild(wm);
        cv.appendChild(shelfEl('div', 'rule'));
        cv.appendChild(shelfEl('div', 'ct', b.name));
        var more = shelfEl('button', 'more', '⋯');
        more.type = 'button';
        more.setAttribute('aria-label', '《' + b.name + '》的更多操作');
        more.setAttribute('aria-haspopup', 'menu');
        more.addEventListener('click', function (e) { e.stopPropagation(); openCardMenu(b.id, more); });
        cv.appendChild(more);
        card.appendChild(cv);
        var meta = shelfEl('div', 'meta');
        meta.appendChild(shelfEl('div', 't', b.name));
        var ch = activeChapterOf(b);
        var chLabel = ch ? ch.title : ((b.chapterCount || 0) > 0 ? (b.chapterCount + ' 章') : '还没有章节');
        meta.appendChild(shelfEl('div', 'ch', chLabel));
        var sub = shelfEl('div', 'sub');
        sub.appendChild(shelfEl('span', null, bookWords(b).toLocaleString() + ' 字'));
        sub.appendChild(shelfEl('i', 'dotsep'));
        sub.appendChild(shelfEl('span', null, relTime(b.updatedAt)));
        meta.appendChild(sub);
        card.appendChild(meta);
        shelfGrid.appendChild(card);
      });
    }
    if (shelfListEl) {
      shelfListEl.textContent = '';
      arr.forEach(function (b) {
        var row = shelfEl('div', 'list-row' + (b.pinned ? ' pinned' : ''));
        row.style.cssText = coverStyle(b.id);
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.setAttribute('aria-label', '打开《' + b.name + '》');
        row.appendChild(shelfEl('i', 'list-swatch'));
        var info = shelfEl('div', 'list-info');
        info.appendChild(shelfEl('div', 'list-title', b.name));
        var ch = activeChapterOf(b);
        info.appendChild(shelfEl('div', 'list-sub', (ch ? ch.title : '还没有章节') + ' · ' + bookWords(b).toLocaleString() + ' 字 · ' + relTime(b.updatedAt) + (b.pinned ? ' · 已置顶' : '')));
        row.appendChild(info);
        var ops = shelfEl('div', 'list-ops');
        var mkOp = function (label, op, danger) {
          var btn = shelfEl('button', 'icon-btn' + (danger ? ' is-danger' : ''), label);
          btn.type = 'button';
          btn.addEventListener('click', function (e) { e.stopPropagation(); doBookOp(op, b.id); });
          return btn;
        };
        ops.appendChild(mkOp('✎', 'rename'));
        ops.appendChild(mkOp(b.pinned ? '★' : '☆', 'pin'));
        ops.appendChild(mkOp('✕', 'delete', true));
        row.appendChild(ops);
        row.addEventListener('click', function (e) { if (!e.target.closest('.list-ops')) openBook(b.id); });
        row.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBook(b.id); } });
        shelfListEl.appendChild(row);
      });
    }
    renderPicker();
    renderBookLabel();
  }

  function renderBookLabel() {
    if (bookPickName) bookPickName.textContent = curBook() ? curBook().name : '还没有作品';
  }
  function renderPicker() {
    if (!pickerList) return;
    pickerList.textContent = '';
    var arr = sortedBooks();
    if (!arr.length) { pickerList.appendChild(shelfEl('div', 'picker-item', '书架还是空的')); return; }
    arr.forEach(function (b) {
      var isCur = b.id === currentBookId;
      var item = shelfEl('button', 'picker-item' + (isCur ? ' is-cur' : ''));
      item.type = 'button';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', isCur ? 'true' : 'false');
      var nm = shelfEl('div', 'pi-name', b.name);
      if (isCur) nm.appendChild(shelfEl('span', 'pi-cur', '当前'));
      item.appendChild(nm);
      var ch = activeChapterOf(b);
      item.appendChild(shelfEl('div', 'pi-meta', (b.pinned ? '★ ' : '') + (ch ? ch.title : '还没有章节') + ' · ' + relTime(b.updatedAt)));
      if (!isCur) item.addEventListener('click', function () { hidePicker(); openBook(b.id); });
      pickerList.appendChild(item);
    });
  }
  function showPicker() { renderPicker(); if (pickerMenu) pickerMenu.hidden = false; if (btnBookPick) btnBookPick.setAttribute('aria-expanded', 'true'); }
  function hidePicker() { if (!pickerMenu || pickerMenu.hidden) return; pickerMenu.hidden = true; if (btnBookPick) btnBookPick.setAttribute('aria-expanded', 'false'); }

  /* ---- 层切换（token 防定时器竞态） ---- */
  var layerToken = 0;
  function showShelfLayer() {
    if (viewLayer === 'shelf') return;
    flushCurrentBookSync();
    viewLayer = 'shelf';
    var t = ++layerToken;
    hidePicker(); closeCardMenu(); closeSide();
    document.body.classList.add('shelf-open');
    if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'false');
    renderShelf();
    setTimeout(function () { if (t === layerToken && viewLayer === 'shelf') renderShelf(); }, 180);
  }
  function showEditorLayer() {
    if (viewLayer === 'editor') { renderEditor(); renderBookLabel(); return; }
    viewLayer = 'editor';
    var t = ++layerToken;
    closeCardMenu();
    document.body.classList.remove('shelf-open');
    if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'true');
    setTimeout(function () {
      if (t !== layerToken || viewLayer !== 'editor') return;
      renderDocList(); renderEditor(); renderBookLabel(); updateStatusBar();
    }, 180);
  }

  /* ---- 切书（异步加载目标书正文，镜像进 state） ---- */
  function openBook(id) {
    var b = bookById(id);
    if (!b) return;
    if (id === currentBookId) {
      state.docs = b.docs; state.activeId = b.activeDocId || (b.docs[0] ? b.docs[0].id : '');
      state.trash = b.trash || [];
      renderDocList(); renderEditor(); renderBookLabel(); updateStatusBar();
      showEditorLayer();
      return;
    }
    flushCurrentBookSync().then(function () {
      if (dream) closeDream();
      return worksStore.openWork(id);
    }).then(function (snap) {
      currentBookId = id;
      // 用 store 返回的真实正文填充内存书对象（桌面端只预载了当前书，其余书必须在这里读取）。
      if (snap && snap.docs && snap.docs.length) {
        b.docs = snap.docs;
        b.trash = snap.trash || [];
        b.activeDocId = snap.activeId;
      }
      state.docs = b.docs;                 // 引用镜像：后续编辑直接落到这本书
      state.trash = b.trash || [];
      state.activeId = b.activeDocId || (b.docs[0] ? b.docs[0].id : '');
      if (!b.docs.length) {
        var fresh = { id: uid('d'), title: '第 1 章 无题', paras: [{ id: uid('p'), text: '', ai: false }] };
        b.docs.push(fresh); state.activeId = fresh.id; b.activeDocId = fresh.id;
      }
      undoStack.clear();
      hideToolbar(); closeDrawer(); removeGhost();
      b.updatedAt = Date.now();
      renderDocList(); renderEditor(); renderBookLabel(); updateStatusBar();
      showEditorLayer();
      toast('已切到《' + b.name + '》');
    }).catch(function (e) { recordError('shelf.open', e); toast('切换作品失败，请重试'); });
  }

  /* ---- 卡片菜单 / 操作 ---- */
  var cardMenuBookId = null;
  function openCardMenu(id, anchor) {
    var b = bookById(id); if (!b) return;
    cardMenuBookId = id;
    if (cardMenuPin) cardMenuPin.textContent = b.pinned ? '☆ 取消置顶' : '☆ 固定置顶';
    if (!cardMenu) return;
    cardMenu.hidden = false;
    var r = anchor.getBoundingClientRect();
    var w = 158, h = cardMenu.offsetHeight || 132;
    var left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    var top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    cardMenu.style.left = left + 'px'; cardMenu.style.top = top + 'px';
  }
  function closeCardMenu() { if (cardMenu) cardMenu.hidden = true; cardMenuBookId = null; }
  function doBookOp(op, id) {
    var b = bookById(id); if (!b) return;
    if (op === 'pin') {
      b.pinned = !b.pinned; b.updatedAt = Date.now();
      worksStore.pinWork(id, b.pinned).catch(function (e) { recordError('shelf.pin', e); });
      renderShelf(); toast(b.pinned ? '已固定《' + b.name + '》' : '已取消固定');
      return;
    }
    if (op === 'rename') {
      openInputDlg('重命名作品', '给《' + b.name + '》换个名字。', b.name, function (val) {
        b.name = val; b.updatedAt = Date.now();
        worksStore.renameWork(id, val).catch(function (e) { recordError('shelf.rename', e); });
        renderShelf(); if (id === currentBookId) { renderBookLabel(); updateStatusBar(); }
        toast('已重命名为《' + val + '》');
      });
      return;
    }
    if (op === 'delete') confirmDeleteBook(b);
  }

  function confirmDeleteBook(b) {
    var isCur = b.id === currentBookId;
    var desc = isCur
      ? '《' + b.name + '》正在编辑中。删除后它会移入回收站（连同 ' + b.docs.length + ' 章），随时可以恢复。'
      : '《' + b.name + '》有 ' + b.docs.length + ' 章，删除后移入回收站，随时可以恢复。';
    openConfirmDlg('把《' + b.name + '》移入回收站？', desc, function () {
      var idx = books.indexOf(b);
      if (idx < 0) return;
      books.splice(idx, 1);
      var snap = snapshotOfBook(b);
      shelfTrash.push({ id: b.id, name: b.name, deletedAt: Date.now(), chapterCount: b.docs.length, snapshot: snap });
      worksStore.deleteWork(b.id).catch(function (e) { recordError('shelf.delete', e); });
      if (isCur) {
        var rest = sortedBooks();
        if (rest.length) {
          var nx = rest[0];
          currentBookId = nx.id;
          state.docs = nx.docs; state.trash = nx.trash || [];
          state.activeId = nx.activeDocId || (nx.docs[0] ? nx.docs[0].id : '');
          undoStack.clear();
          // 留在书架：只把「当前书」切到下一本，不跳出书架
          if (viewLayer === 'editor') {
            document.body.classList.remove('shelf-open');
            if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'true');
            renderDocList(); renderEditor();
          }
        } else {
          currentBookId = ''; state.docs = []; state.activeId = ''; state.trash = [];
          viewLayer = 'shelf';
          document.body.classList.add('shelf-open');
          if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'false');
        }
      }
      renderShelf(); renderBookLabel(); renderShelfStatus();
      toast('已把《' + b.name + '》移入回收站', '撤销', function () { restoreBook(b.id); });
    });
  }

  /* ---- 作品回收站 ---- */
  function renderTrashList() {
    if (!shelfTrashList) return;
    var list = shelfTrash.slice().sort(function (a, b) { return b.deletedAt - a.deletedAt; });
    shelfTrashList.textContent = '';
    if (shelfTrashEmpty) shelfTrashEmpty.hidden = list.length > 0;
    list.forEach(function (t) {
      var li = shelfEl('li', 'trash-item');
      var sw = shelfEl('i', 'trash-swatch');
      sw.style.cssText = coverStyle(t.id); sw.style.background = 'var(--cv-spine)';
      li.appendChild(sw);
      var info = shelfEl('div', 'trash-info');
      info.appendChild(shelfEl('div', 'trash-title', t.name));
      var d = new Date(t.deletedAt);
      var stamp = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      info.appendChild(shelfEl('div', 'trash-sub', t.chapterCount + ' 章 · 删除于 ' + stamp));
      li.appendChild(info);
      var ops = shelfEl('div', 'trash-ops');
      var rb = shelfEl('button', '', '恢复'); rb.type = 'button';
      rb.addEventListener('click', function () { restoreBook(t.id); });
      var db = shelfEl('button', 'is-danger', '彻底删除'); db.type = 'button';
      db.addEventListener('click', function () { purgeTrashEntry(t.id); });
      ops.appendChild(rb); ops.appendChild(db);
      li.appendChild(ops);
      shelfTrashList.appendChild(li);
    });
  }
  function restoreBook(bookId) {
    var i = -1;
    for (var k = 0; k < shelfTrash.length; k++) if (shelfTrash[k].id === bookId) i = k;
    if (i < 0) return;
    var entry = shelfTrash.splice(i, 1)[0];
    var nid = newBookId();
    worksStore.restoreWork(bookId, nid).then(function (rid) {
      var b = {
        id: rid, name: entry.name, pinned: false, updatedAt: Date.now(),
        docs: entry.snapshot.docs, activeDocId: entry.snapshot.activeId, trash: entry.snapshot.trash,
        chapterCount: entry.snapshot.docs.length, charCount: bookWords({ docs: entry.snapshot.docs })
      };
      books.push(b);
      renderShelf(); renderShelfStatus(); renderTrashList(); renderBookLabel();
      toast('已恢复《' + b.name + '》');
    }).catch(function (e) { recordError('shelf.restore', e); });
  }
  function purgeTrashEntry(bookId) {
    var entry = null;
    for (var k = 0; k < shelfTrash.length; k++) if (shelfTrash[k].id === bookId) entry = shelfTrash[k];
    if (!entry) return;
    openConfirmDlg('彻底删除《' + entry.name + '》？', '这本书和它的 ' + entry.chapterCount + ' 章会被永久丢弃，无法恢复。', function () {
      shelfTrash = shelfTrash.filter(function (t) { return t.id !== bookId; });
      worksStore.purgeWork(bookId).catch(function (e) { recordError('shelf.purge', e); });
      renderShelf(); renderShelfStatus(); renderTrashList();
      toast('已彻底删除《' + entry.name + '》');
    });
  }
  function emptyTrash() {
    if (!shelfTrash.length) { toast('回收站已经是空的'); return; }
    var n = shelfTrash.length;
    openConfirmDlg('清空回收站？', '回收站里的 ' + n + ' 本书会被永久丢弃，无法恢复。', function () {
      shelfTrash = [];
      worksStore.emptyWorkTrash().catch(function (e) { recordError('shelf.empty', e); });
      renderShelf(); renderShelfStatus(); renderTrashList();
      toast('回收站已清空');
    });
  }
  function openTrashDlg() { renderTrashList(); if (trashDlg) trashDlg.hidden = false; }

  /* ---- 新建作品 ---- */
  function createBook(name) {
    var id = newBookId();
    var seed = { docs: [{ id: id + '-d1', title: '第 1 章', paras: [{ id: id + '-p1', text: '', ai: false }] }], activeId: id + '-d1', exportOpts: state.exportOpts, trash: [] };
    worksStore.createWork(id, String(name || '未命名作品').trim() || '未命名作品').then(function () {
      var b = {
        id: id, name: String(name || '未命名作品').trim() || '未命名作品', pinned: false, updatedAt: Date.now(),
        docs: seed.docs, activeDocId: seed.activeId, trash: [], chapterCount: 1, charCount: 0
      };
      books.push(b);
      renderShelf();
      flushCurrentBookSync().then(function () { openBook(id); });
    }).catch(function (e) { recordError('shelf.create', e); toast('新建作品失败，请重试'); });
  }
  function askNewBook() {
    openInputDlg('新建作品', '起个名字，创建后直接进入创作台。', '未命名作品', function (val) { createBook(val); });
  }

  /* ---- 通用弹层 ---- */
  var inputDlgCb = null, confirmDlgCb = null;
  function openInputDlg(title, desc, value, cb) {
    if (!inputDlg) return;
    if (inputDlgTitle) inputDlgTitle.textContent = title;
    if (inputDlgDesc) inputDlgDesc.textContent = desc;
    if (inputDlgField) inputDlgField.value = value || '';
    inputDlgCb = cb;
    inputDlg.hidden = false;
    setTimeout(function () { try { inputDlgField.focus(); inputDlgField.select(); } catch (e) {} }, 30);
  }
  function closeInputDlg() { if (inputDlg) inputDlg.hidden = true; inputDlgCb = null; }
  function commitInputDlg() {
    var v = (inputDlgField && inputDlgField.value || '').trim();
    if (!v) { try { inputDlgField.focus(); } catch (e) {} return; }
    var cb = inputDlgCb; closeInputDlg(); if (cb) cb(v);
  }
  /* 确认框也走 kit/DialogHost（与 #exportModal 同一套「hidden → 焦点」动作），
   * 但**不给 layer**：现网 Esc 落不到 confirmDlg（链里没有它），双跑期不新增 Esc 行为。 */
  var confirmDlgCtrl = confirmDlg
    ? dialogHost.register({
        id: 'confirm',
        root: confirmDlg,
        onOpen: function () { setTimeout(function () { try { confirmDlgOk.focus(); } catch (e) {} }, 30); },
      })
    : null;
  function openConfirmDlg(title, desc, cb) {
    if (!confirmDlgCtrl) return;
    if (confirmDlgTitle) confirmDlgTitle.textContent = title;
    if (confirmDlgDesc) confirmDlgDesc.textContent = desc;
    confirmDlgCb = cb;
    confirmDlgCtrl.open();
  }
  function closeConfirmDlg() { if (confirmDlgCtrl) confirmDlgCtrl.close(); confirmDlgCb = null; }

  /* ---- 版本 / 更新（真实自动更新：tauri-plugin-updater，见 shell/app-updater.ts） ---- */
  var updater = createUpdater({ onChange: paintUpdate });
  var updateView = null;
  /** 把更新状态映射到状态条 + 弹层（updater 每次状态变化都会调过来）。 */
  function paintUpdate(state) {
    updateView = describeState(state);
    if (verText) verText.textContent = updateView.versionText;
    if (verDot) verDot.classList.toggle('is-new', updateView.dotNew);
    if (sbUpdateText) sbUpdateText.textContent = updateView.statusText;
    if (sbUpdate) {
      sbUpdate.classList.toggle('is-busy', updateView.statusBusy);
      sbUpdate.title = updateView.statusTitle;
    }
    if (sbVersion) sbVersion.title = updateView.statusTitle;
    if (updateDlg && !updateDlg.hidden) renderUpdateDlg();
  }
  function renderUpdateDlg() {
    if (!updateView) return;
    if (updateDlgDesc) updateDlgDesc.textContent = updateView.desc;
    if (updateMeta) {
      updateMeta.textContent = '';
      updateView.meta.forEach(function (r) {
        var row = shelfEl('div', '', r[0] + '：' + r[1]);
        updateMeta.appendChild(row);
      });
      if (updateView.notes) {
        var notes = shelfEl('div', 'update-notes');
        var notesTitle = shelfEl('b', '', '更新内容');
        notes.appendChild(notesTitle);
        // release notes 来自 GitHub（外部文本）：按纯文本逐行渲染，绝不拼 HTML。
        updateView.notes.split(/\r?\n/).forEach(function (line) {
          notes.appendChild(shelfEl('div', 'update-notes-line', line));
        });
        updateMeta.appendChild(notes);
      }
    }
    if (btnUpdateNow) {
      btnUpdateNow.textContent = updateView.primaryLabel;
      btnUpdateNow.disabled = !updateView.primaryEnabled;
    }
    var later = $('#btnUpdateLater');
    if (later) later.textContent = updateView.secondaryLabel;
  }
  function openUpdateDlg() {
    if (!updateDlg) return;
    renderUpdateDlg();
    updateDlg.hidden = false;
    if (btnUpdateNow) { try { btnUpdateNow.focus(); } catch (e) {} }
  }
  function closeUpdateDlg() { if (updateDlg) updateDlg.hidden = true; }
  function paintVersion() { paintUpdate(updater.state); }

  /** 状态条 / 版本号点击：检查更新（失败也会落到 error 状态，界面给出「检查失败，点此重试」）。 */
  function checkUpdate() {
    if (!updateDlg) return;
    if (updateView && (updateView.statusBusy || updateView.primaryAction === 'none')) {
      // 下载 / 安装中：只把弹层翻出来看进度，不重复发起
      openUpdateDlg();
      return;
    }
    openUpdateDlg();
    Promise.resolve(updater.check()).then(function (state) {
      if (state.kind === 'up-to-date') toast('已是最新版本');
      else if (state.kind === 'available') toast('发现新版本 v' + state.version);
      else if (state.kind === 'error') toast('检查更新失败，点击「重试」再试一次');
      else if (state.kind === 'unsupported') toast('网页版不支持自动更新');
    });
  }

  /** 弹层主按钮：按状态决定 检查 / 安装 / 关闭（安装含下载进度与自动重启）。 */
  function applyUpdate() {
    var action = updateView ? updateView.primaryAction : 'close';
    if (action === 'check') {
      Promise.resolve(updater.check()).then(function (state) {
        if (state.kind === 'error') toast('检查更新失败，点击「重试」再试一次');
      });
      return;
    }
    if (action === 'install') {
      Promise.resolve(updater.install()).then(function (state) {
        if (state.kind === 'error') toast('更新失败：' + state.message);
      });
      return;
    }
    closeUpdateDlg();
  }

  /* ---- 启动：从 store 加载书单与当前书，灌进 state 镜像 ---- */
  function bootShelf() {
    return worksStore.listWorks().then(function (list) {
      return worksStore.currentWorkId().then(function (cid) {
        if (!list.length) {
          // 首次启动：把当前种子文档包装成第一本书
          var id = cid || 'default';
          b0 = {
            id: id, name: '我的第一本书', pinned: false, updatedAt: Date.now(),
            docs: state.docs, activeDocId: state.activeId, trash: state.trash,
            chapterCount: state.docs.length, charCount: bookWords({ docs: state.docs })
          };
          return worksStore.createWork(id, b0.name).then(function () {
            return worksStore.saveWorkspace({ docs: state.docs, activeId: state.activeId, exportOpts: state.exportOpts, trash: state.trash });
          }).then(function () {
            books = [b0]; currentBookId = id;
          });
        }
        // 有多本书：从内存 WorkMeta 重建 books 缓存，再加载当前书正文
        var want = null;
        for (var i = 0; i < list.length; i++) if (list[i].id === cid) want = list[i];
        if (!want) want = list.slice().sort(function (a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0); })[0];
        books = list.map(function (w) {
          return { id: w.id, name: w.name, pinned: w.pinned, updatedAt: w.updatedAt,
            chapterCount: w.chapterCount, charCount: w.charCount, docs: [], activeDocId: '', trash: [] };
        });
        currentBookId = want.id;
        // 先保存编辑器里可能存在的默认种子（避免覆盖），再加载目标书
        return worksStore.openWork(want.id).then(function (snap) {
          var b = bookById(want.id);
          if (snap && snap.docs && snap.docs.length) {
            b.docs = snap.docs; b.activeDocId = snap.activeId; b.trash = snap.trash || [];
            state.docs = snap.docs; state.activeId = snap.activeId; state.trash = snap.trash || [];
          } else {
            b.docs = state.docs; b.activeDocId = state.activeId; b.trash = state.trash;
            worksStore.saveWorkspace(snapshotOfBook(b)).catch(function () {});
          }
          // 其余书正文按需加载（打开时经 openWork 再取），这里保留 store 的字数/章数元数据即可。
        });
      });
    }).then(function () {
      return worksStore.listWorkTrash().then(function (tr) {
        shelfTrash = tr.map(function (t) { return { id: t.id, name: t.name, deletedAt: t.deletedAt, chapterCount: t.chapterCount }; });
      }).catch(function () { shelfTrash = []; });
    }).then(function () {
      shelfBootstrapped = true;
      if (!currentBookId) {
        viewLayer = 'shelf';
        document.body.classList.add('shelf-open');
        if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'false');
      } else {
        viewLayer = 'editor';
        document.body.classList.remove('shelf-open');
        if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'true');
      }
      renderDocList(); renderEditor(); renderShelf(); updateStatusBar();
      paintVersion();
    }).catch(function (e) {
      recordError('shelf.boot', e);
      shelfBootstrapped = false; // 引导失败：退回单书模式，编辑器照常用种子文档
    });
  }
  var b0 = null;

  /* ---- 书架事件绑定 ---- */
  if ($('#btnShelf')) $('#btnShelf').addEventListener('click', function () { if (viewLayer === 'shelf') showEditorLayer(); else showShelfLayer(); });
  if (btnBookPick) btnBookPick.addEventListener('click', function (e) { e.stopPropagation(); if (pickerMenu.hidden) showPicker(); else hidePicker(); });
  if (pickerMore) pickerMore.addEventListener('click', function () { hidePicker(); showShelfLayer(); });
  document.addEventListener('click', function (e) {
    if (pickerMenu && !pickerMenu.hidden && !pickerMenu.contains(e.target) && !btnBookPick.contains(e.target)) hidePicker();
    if (cardMenu && !cardMenu.hidden && !cardMenu.contains(e.target) && !e.target.closest('.cv .more')) closeCardMenu();
  });
  if ($('#btnNewBook')) $('#btnNewBook').addEventListener('click', askNewBook);
  if ($('#btnNewBookEmpty')) $('#btnNewBookEmpty').addEventListener('click', askNewBook);
  if (shelfSortSel) shelfSortSel.addEventListener('change', function () { shelfSort = shelfSortSel.value; renderShelf(); });
  if (shelfViewSeg) shelfViewSeg.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-view]'); if (!btn) return;
    shelfView = btn.getAttribute('data-view'); renderShelf();
  });
  if (btnShelfTrash) btnShelfTrash.addEventListener('click', openTrashDlg);
  if ($('#trashDlgClose')) $('#trashDlgClose').addEventListener('click', function () { trashDlg.hidden = true; });
  if ($('#btnTrashDone')) $('#btnTrashDone').addEventListener('click', function () { trashDlg.hidden = true; });
  if ($('#btnTrashEmptyAll')) $('#btnTrashEmptyAll').addEventListener('click', emptyTrash);
  if (sbUpdate) sbUpdate.addEventListener('click', checkUpdate);
  if (sbVersion) sbVersion.addEventListener('click', checkUpdate);
  if ($('#updateDlgClose')) $('#updateDlgClose').addEventListener('click', function () { updateDlg.hidden = true; });
  if ($('#btnUpdateLater')) $('#btnUpdateLater').addEventListener('click', function () { updateDlg.hidden = true; });
  if (btnUpdateNow) btnUpdateNow.addEventListener('click', applyUpdate);
  document.querySelectorAll('.dlg-backdrop[data-dlg="trash"]').forEach(function (b) { b.addEventListener('click', function () { trashDlg.hidden = true; }); });
  document.querySelectorAll('.dlg-backdrop[data-dlg="update"]').forEach(function (b) { b.addEventListener('click', function () { updateDlg.hidden = true; }); });
  if (cardMenu) cardMenu.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]'); if (!btn || !cardMenuBookId) return;
    var act = btn.getAttribute('data-act'), id = cardMenuBookId;
    closeCardMenu(); doBookOp(act, id);
  });
  if (inputDlgOk) inputDlgOk.addEventListener('click', commitInputDlg);
  if (inputDlgField) inputDlgField.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); commitInputDlg(); }
    if (e.key === 'Escape') { e.preventDefault(); closeInputDlg(); }
  });
  if (confirmDlgOk) confirmDlgOk.addEventListener('click', function () { var cb = confirmDlgCb; closeConfirmDlg(); if (cb) cb(); });
  $$('[data-dlg]').forEach(function (n) {
    n.addEventListener('click', function () {
      if (n.getAttribute('data-dlg') === 'input') closeInputDlg();
      if (n.getAttribute('data-dlg') === 'confirm') closeConfirmDlg();
    });
  });
  window.addEventListener('resize', closeCardMenu);

  initModelSettings({ onChange: updateModelIndicator });
  // 版本号来自运行中的应用（浏览器回落构建期版本）；不阻塞首屏，失败也只是状态条显示 v0.0.0。
  void updater.init();
  applyFs();
  updateModelIndicator();
  syncViewport();
  applyTheme();
  renderDocList();
  renderEditor();
  renderTrashUi();
  renderLogUi();
  syncSwitches();
  bootShelf();
  persistNow();
  setInterval(persistNow, 800);
  window.addEventListener('beforeunload', persistNow);
})();
