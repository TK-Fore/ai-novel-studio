/**
 * commands/shelf.ts（Phase 4）：书架层（多书管理，接入 worksStore）——原 app.js 142–151 + 985–1377 + 1536–1541 段。
 *
 * 形态：createShelfCommands(ctx, deps) → 工厂闭包。
 * - 真源 books / currentBookId / viewLayer / shelfView / shelfSort / shelfBootstrapped / shelfTrash 全在本模块；
 *   state.docs/activeId/trash 仍是「当前书」镜像（经 ctx.doc 写、state 读）。
 * - 菜单层 shelfHost/shelfCardMenu/shelfPicker（MenuHost 守卫层，不占历史）；mountShelf 调用留在 app.js 装配层。
 * - 跨模块调用只经 ctx.commands.<域>.<fn>()（editor / chapters / dream / ghost / system）。
 * 静态断言字面（e6-f9：shelfHost 注册 / cardMenuBookId / pickerMark / pickerToggle / versionText: view.versionText 等）保持原样。
 */
import { createWorkspaceStore } from '../../data/electron-store';
import { createReactMenuHost } from '../../ui/kit/react';
import { layerStack } from '../../ui/services/layer-stack';
import { setShelf } from '../../ui/features/shelf/shelf-store';
import { setChrome } from '../../ui/features/chrome/chrome-store';
import { setShelfTrashAlert } from '../../ui/features/alerts/alert-store';
import { toast } from '../../ui/features/feedback/toast-bridge';
import { recordError } from '../error-log';
import { moveDocToTrash } from '../trash';

export interface ShelfDeps {
  state: any;
  uid(prefix?: string): string;
  undoStack: any;
  activeDoc(): any;
}

export function createShelfCommands(ctx: any, deps: ShelfDeps) {
  const { state, uid, undoStack, activeDoc } = deps;
  const commands = () => ctx.commands as any;
  const $ = (s: string, r?: any): any => (r || document).querySelector(s);

  /* ================= 多书 / 书架状态 =================
   * state.docs / state.activeId / state.trash 仍是「当前书」的镜像，
   * books[] 为内存缓存，异步镜像到 store（桌面 SQLite / 浏览器 localStorage）。 */
  var worksStore: any = createWorkspaceStore();
  var books: any[] = [];           // 每项：{id,name,pinned,updatedAt,chapterCount,charCount,docs,activeDocId,trash}
  var currentBookId = '';
  var viewLayer = 'editor';        // 'editor' | 'shelf'
  var shelfView = 'grid', shelfSort = 'updated';
  var shelfBootstrapped = false;   // 启动引导是否完成（未完成前 persistNow 只写编辑器，不回写书）
  var shelfSaveTimer: any = null;

  /* ================= 书架层（多书管理，接入 worksStore） ================= */
  var shelfLayer = $('#shelfLayer'), shelfSortSel = $('#shelfSort');
  var btnBookPick = $('#btnBookPick');

  /* F9 菜单层（#cardMenu / #pickerMenu → Base UI Menu + MenuHost 守卫层，不占浏览器历史）：
   * 开合真源 = shelfHost.store；Esc 走 layerStack.closeTop()（escClosable=false，prio 105 / 104）；
   * 点外 / 点条目由原语关（reason='api'）。 */
  var shelfHost = createReactMenuHost(layerStack);
  var shelfCardMenu = shelfHost.register({
    id: 'cardMenu',
    layer: 'cardMenu',
    onOpenChange: function (open: boolean) {
      if (!open) setShelf({ cardMenuBookId: null, cardMenuPinned: false });
    },
  });
  var shelfPicker = shelfHost.register({
    id: 'picker',
    layer: 'picker',
    onOpenChange: function (open: boolean, from: any) {
      if (btnBookPick) btnBookPick.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (!open && from === 'layer' && btnBookPick) { try { btnBookPick.focus(); } catch (e) {} }
    },
  });
  function closeShelfMenus() {
    if (shelfCardMenu.isOpen()) shelfCardMenu.close();
    if (shelfPicker.isOpen()) shelfPicker.close();
  }
  function curBook() {
    for (var i = 0; i < books.length; i++) if (books[i].id === currentBookId) return books[i];
    return null;
  }
  function bookById(id: any) {
    for (var i = 0; i < books.length; i++) if (books[i].id === id) return books[i];
    return null;
  }
  function bookWords(b: any) {
    // 元数据里有权威字数（桌面端只预载当前书正文，其余书靠 store 的 charCount）时优先用它；
    // 当前书编辑后 b.docs 是实时镜像，重新计算保证即时反映。
    if (b.id === currentBookId && b.docs && b.docs.length) {
      var n = 0;
      b.docs.forEach(function (d: any) {
        (d.paras || []).forEach(function (p: any) { n += Array.from(String(p.text || '').replace(/\s/g, '')).length; });
      });
      return n;
    }
    if (typeof b.charCount === 'number') return b.charCount;
    var m = 0;
    (b.docs || []).forEach(function (d: any) {
      (d.paras || []).forEach(function (p: any) { m += Array.from(String(p.text || '').replace(/\s/g, '')).length; });
    });
    return m;
  }
  function activeChapterOf(b: any) {
    for (var i = 0; i < (b.docs || []).length; i++) if (b.docs[i].id === b.activeDocId) return b.docs[i];
    return b.docs && b.docs[0];
  }
  function sortedBooks() {
    var arr = books.slice();
    if (shelfSort === 'name') arr.sort(function (a: any, b: any) { return String(a.name).localeCompare(String(b.name), 'zh'); });
    else if (shelfSort === 'words') arr.sort(function (a: any, b: any) { return bookWords(b) - bookWords(a); });
    else arr.sort(function (a: any, b: any) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    return arr.sort(function (a: any, b: any) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0); });
  }
  function relTime(ts: any) {
    var d = Math.floor((Date.now() - (ts || 0)) / 86400000);
    if (d <= 0) return '今天';
    if (d === 1) return '昨天';
    if (d < 7) return d + ' 天前';
    if (d < 30) return Math.floor(d / 7) + ' 周前';
    var dt = new Date(ts);
    return (dt.getMonth() + 1) + ' 月 ' + dt.getDate() + ' 日';
  }
  function initialOf(name: any) {
    var s = String(name || '').trim();
    return s ? Array.from(s)[0] : '书';
  }
  function newBookId() { return 'b-' + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36); }

  /* ---- store 同步（异步；内存 books 同步操作，失败不打断写作） ---- */
  function snapshotOfBook(b: any) {
    var snap: any = { docs: b.docs, activeId: b.activeDocId, exportOpts: state.exportOpts, trash: b.trash || [] };
    var bid = b.activeBranchId || state.activeBranchId || 'main';
    if (bid && bid !== 'main') snap.activeBranchId = bid;
    return snap;
  }
  function queueShelfSave() {
    if (shelfSaveTimer) { clearTimeout(shelfSaveTimer); shelfSaveTimer = null; }
    shelfSaveTimer = setTimeout(function () {
      shelfSaveTimer = null;
      var b = curBook();
      if (!b || !shelfBootstrapped) return;
      worksStore.saveWorkspace(snapshotOfBook(b)).catch(function (e: any) {
        recordError('shelf.save', e);
      });
    }, 350);
  }
  /**
   * 落盘当前书（清防抖 timer + 立刻写 store）。
   * 返回 Promise<boolean>：true = 已写成功（或无需写），false = 写失败（切枝前 flush 据此中止切枝，FR-01 规则 3）。
   */
  function flushCurrentBookSync() {
    if (shelfSaveTimer) { clearTimeout(shelfSaveTimer); shelfSaveTimer = null; }
    var b = curBook();
    if (!b) return Promise.resolve(true);
    if (activeDoc()) commands().editor.syncActiveFromDom();
    b.docs = state.docs; b.trash = state.trash; b.activeDocId = state.activeId;
    b.activeBranchId = state.activeBranchId || b.activeBranchId || 'main';
    b.chapterCount = b.docs.length;
    b.charCount = bookWords(b);
    b.updatedAt = Date.now();
    if (!shelfBootstrapped) return Promise.resolve(true);
    return worksStore.saveWorkspace(snapshotOfBook(b)).then(function () { return true; }).catch(function (e: any) {
      recordError('shelf.flush', e);
      return false;
    });
  }

  /* ---- v3 分枝（FR-01 切枝换正文 / FR-02 分岔）：工作集整套换成目标枝 ---- */

  /** 空枝（没有章节）：清空编辑器 DOM（renderEditor 对无 activeDoc 直接 return，旧正文会残留在 DOM 里）。 */
  function clearEditorDom() {
    try {
      var t = $('#docTitle');
      if (t) t.value = '';
      var p = $('#prose');
      if (p) p.innerHTML = '';
    } catch (e) { /* DOM 不在（无头测试）：忽略 */ }
  }

  /**
   * 把「某枝快照」装进内存书 + 编辑器（切枝 / 分岔完成共用）：
   * docs / activeId / activeBranchId 一起换；撤销栈清空（FR-01 规则 3）；章节列表、编辑器、状态栏重绘。
   * snap 为 null = 空枝（docs 置空）。返回 false 表示 bookId 不在内存书单里。
   */
  function applyBranchDocs(bookId: any, branchId: any, snap: any) {
    var b = bookById(bookId);
    if (!b) return false;
    var docs = snap && Array.isArray(snap.docs) ? snap.docs : [];
    var activeId = snap && typeof snap.activeId === 'string' ? snap.activeId : '';
    if (docs.length && !docs.some(function (d: any) { return d.id === activeId; })) activeId = docs[0].id;
    b.docs = docs;
    b.activeDocId = activeId;
    b.activeBranchId = branchId || (snap && snap.activeBranchId) || 'main';
    if (snap && Array.isArray(snap.trash)) b.trash = snap.trash;
    b.chapterCount = b.docs.length;
    b.charCount = bookWords(b);
    b.updatedAt = Date.now();
    if (bookId === currentBookId) {
      state.activeBranchId = b.activeBranchId;
      if (docs.length) ctx.doc.replaceDocs(docs, activeId);
      else ctx.doc.replaceDocs([], '');
      if (snap && Array.isArray(snap.trash)) state.trash = snap.trash;
      undoStack.clear();
      commands().editor.hideToolbar(); commands().drawer.closeDrawer(); commands().ghost.removeGhost();
      commands().chapters.renderDocList();
      commands().editor.renderEditor();
      if (!docs.length) clearEditorDom();
      commands().editor.updateStatusBar();
      renderBookLabel();
      // FR-03：切枝 / 分岔换正文后同步「未绑定节点」与黄点（不弹窗打断切枝 toast 的由判定层控制）
      if (commands().bindNode && typeof commands().bindNode.onChapterSaved === 'function') {
        void Promise.resolve(commands().bindNode.onChapterSaved()).catch(function () { /* noop */ });
      }
    }
    return true;
  }

  /**
   * 切枝（FR-01）：先强制 flush 当前章（失败 → 中止，不切）→ store 切枝 → 工作集换成目标枝。
   * 返回 `{ ok, reason?, snap? }`：reason='flush-failed'（保存失败，未切换）/ 'switch-failed' / 'unsupported'；snap=null 表示空枝。
   */
  function switchBranch(bookId: any, branchId: any) {
    if (typeof worksStore.switchBranch !== 'function') return Promise.resolve({ ok: false, reason: 'unsupported' });
    return flushCurrentBookSync().then(function (okFlush: any) {
      if (okFlush === false) return { ok: false, reason: 'flush-failed' };
      return worksStore.switchBranch(bookId, branchId).then(function (snap: any) {
        if (!applyBranchDocs(bookId, branchId, snap)) return { ok: false, reason: 'no-book' };
        return { ok: true, snap: snap === undefined ? null : snap };
      });
    }).catch(function (e: any) {
      recordError('shelf.switchBranch', e);
      return { ok: false, reason: 'switch-failed' };
    });
  }

  /**
   * 分岔提交（FR-02）：先 flush 当前章 → store 单事务写（新枝 + 复制节点 + 复制章节 + 新枝设为当前）
   * → 把 plan.chapters（新枝章节）装进工作集（当前章 = 最后一章）。
   * 返回 `{ ok, reason? }`。
   */
  function forkBranch(plan: any) {
    if (typeof worksStore.forkBranch !== 'function') return Promise.resolve({ ok: false, reason: 'unsupported' });
    if (!plan || !plan.branch || !plan.branch.id) return Promise.resolve({ ok: false, reason: 'bad-args' });
    return flushCurrentBookSync().then(function (okFlush: any) {
      if (okFlush === false) return { ok: false, reason: 'flush-failed' };
      return worksStore.forkBranch(plan).then(function (r: any) {
        if (!r || !r.ok) return { ok: false, reason: (r && r.code) || 'fork-failed' };
        var chapters = Array.isArray(plan.chapters) ? plan.chapters : [];
        var activeId = chapters.length ? chapters[chapters.length - 1].id : '';
        applyBranchDocs(plan.workId, plan.branch.id, { docs: chapters, activeId: activeId, activeBranchId: plan.branch.id });
        return { ok: true };
      });
    }).catch(function (e: any) {
      recordError('shelf.forkBranch', e);
      return { ok: false, reason: 'fork-failed' };
    });
  }

  /**
   * 读某枝章节（不切当前枝；worldtree 分岔时读母枝章节用）：
   * 当前枝直接用 state.docs（含未落盘的最新编辑）；其它枝走 store.loadBranch。
   */
  function loadBranchDocs(bookId: any, branchId: any) {
    var b = bookById(bookId);
    var curBranch = (b && b.activeBranchId) || state.activeBranchId || 'main';
    if (bookId === currentBookId && branchId === curBranch) return Promise.resolve((state.docs || []).slice());
    if (typeof worksStore.loadBranch !== 'function') return Promise.resolve([]);
    return worksStore.loadBranch(bookId, branchId).then(function (snap: any) {
      return snap && Array.isArray(snap.docs) ? snap.docs : [];
    }).catch(function () { return []; });
  }

  /** 统计一组章节的正文净字数（与 bookWords 同口径：去空白字符）。 */
  function docsWordCount(docs: any[]): number {
    var n = 0;
    (docs || []).forEach(function (d: any) {
      (d && Array.isArray(d.paras) ? d.paras : []).forEach(function (p: any) {
        n += Array.from(String((p && p.text) || '').replace(/\s/g, '')).length;
      });
    });
    return n;
  }

  /**
   * 删枝（FR-01 规则 4 / D2）：把该枝全部章节移入全书共享回收站（可恢复）并立即落盘，
   * 清掉浏览器端该枝缓存；节点与分枝本身仍不可恢复。
   */
  async function trashBranchDocs(bookId: any, branchId: any, docs: any[]): Promise<{ ok: boolean; count: number; words: number }> {
    const list = Array.isArray(docs) ? docs.slice() : [];
    const words = docsWordCount(list);
    if (!list.length) return { ok: true, count: 0, words: 0 };
    if (!(await flushCurrentBookSync())) return { ok: false, count: 0, words: 0 };
    let remain = list.slice();
    let trash = (state.trash || []).slice();
    for (var i = 0; i < list.length; i++) {
      const moved = moveDocToTrash(remain as any, trash as any, list[i].id, Date.now());
      if (!moved.entry) return { ok: false, count: 0, words: 0 };
      remain = moved.docs;
      trash = moved.trash;
    }
    state.trash = trash;
    const b = bookById(bookId);
    if (b) b.trash = trash;
    if (!(await flushCurrentBookSync())) return { ok: false, count: 0, words: 0 };
    if (typeof worksStore.dropBranchCache === 'function') {
      await worksStore.dropBranchCache(String(bookId), String(branchId));
    }
    if (commands().system && typeof commands().system.syncTrashStore === 'function') {
      commands().system.syncTrashStore();
    }
    return { ok: true, count: list.length, words: words };
  }

  /* ---- 书架渲染（F9：只算视图模型推快照，DOM 由 ShelfIsland 渲染） ---- */
  function renderShelfStatus() {
    var chapters = 0, chars = 0;
    books.forEach(function (b: any) {
      chapters += (b.id === currentBookId && b.docs && b.docs.length) ? b.docs.length : (typeof b.chapterCount === 'number' ? b.chapterCount : (b.docs || []).length);
      chars += bookWords(b);
    });
    var n = trashCount();
    setShelf({
      statsText: books.length + ' 本 · ' + chapters + ' 章 · ' + chars.toLocaleString() + ' 字',
      trashCount: n,
      trashMeta: '回收站 ' + n + ' 本',
    });
  }
  function trashCount() { return worksStore ? shelfTrash.length : 0; }
  var shelfTrash: any[] = []; // {id,name,deletedAt,chapterCount}

  /** 某本书在书架卡片/列表/picker 里的共用文案（旧 renderShelf / renderPicker 内联公式逐字搬出）。 */
  function cardOf(b: any) {
    var ch = activeChapterOf(b);
    var words = bookWords(b).toLocaleString();
    var time = relTime(b.updatedAt);
    return {
      id: b.id,
      name: b.name,
      pinned: !!b.pinned,
      initial: initialOf(b.name),
      chLabel: ch ? ch.title : ((b.chapterCount || 0) > 0 ? (b.chapterCount + ' 章') : '还没有章节'),
      wordsText: words + ' 字',
      timeText: time,
      listSub: (ch ? ch.title : '还没有章节') + ' · ' + words + ' 字 · ' + time + (b.pinned ? ' · 已置顶' : ''),
      pickerMeta: (b.pinned ? '★ ' : '') + (ch ? ch.title : '还没有章节') + ' · ' + time,
    };
  }

  function renderShelf() {
    var arr = sortedBooks();
    renderShelfStatus();
    if (shelfSortSel) shelfSortSel.value = shelfSort;
    var cards: any[] = [], picker: any[] = [];
    arr.forEach(function (b: any) {
      var c = cardOf(b);
      cards.push({
        id: c.id, name: c.name, pinned: c.pinned, initial: c.initial,
        chLabel: c.chLabel, wordsText: c.wordsText, timeText: c.timeText, listSub: c.listSub,
      });
      picker.push({ id: b.id, name: b.name, isCur: b.id === currentBookId, meta: c.pickerMeta });
    });
    setShelf({
      cards: cards,
      picker: picker,
      empty: arr.length === 0,
      curName: curBook() ? curBook().name : '还没有作品',
      curBookId: currentBookId,
      countText: '共 ' + arr.length + ' 本',
      shelfView: shelfView === 'list' ? 'list' : 'grid',
    });
  }

  function renderBookLabel() {
    setShelf({ curName: curBook() ? curBook().name : '还没有作品' });
  }

  /* ---- 层切换（token 防定时器竞态） ---- */
  var layerToken = 0;
  function showShelfLayer() {
    if (viewLayer === 'shelf') return;
    flushCurrentBookSync();
    viewLayer = 'shelf';
    var t = ++layerToken;
    closeShelfMenus(); commands().chapters.closeSide();
    if (document.body.classList.contains('overview-open')) { document.body.classList.remove('overview-open'); setChrome({ activeView: 'editor' }); }
    if (document.body.classList.contains('worldtree-open')) { document.body.classList.remove('worldtree-open'); setChrome({ activeView: 'editor' }); }
    if (document.body.classList.contains('map-open')) { document.body.classList.remove('map-open'); if (commands().map && commands().map.reset) commands().map.reset(); }
    if (document.body.classList.contains('outline-open')) { document.body.classList.remove('outline-open'); setChrome({ activeView: 'editor' }); if (commands().outline && commands().outline.reset) commands().outline.reset(); }
    document.body.classList.add('shelf-open');
    if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'false');
    renderShelf();
    setTimeout(function () { if (t === layerToken && viewLayer === 'shelf') renderShelf(); }, 180);
  }
  function showEditorLayer() {
    if (viewLayer === 'editor') { commands().editor.renderEditor(); renderBookLabel(); return; }
    viewLayer = 'editor';
    var t = ++layerToken;
    closeShelfMenus();
    document.body.classList.remove('shelf-open');
    if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'true');
    setTimeout(function () {
      if (t !== layerToken || viewLayer !== 'editor') return;
      commands().chapters.renderDocList(); commands().editor.renderEditor(); renderBookLabel(); commands().editor.updateStatusBar();
    }, 180);
  }

  /* ---- 切书（异步加载目标书正文，镜像进 state） ---- */
  function openBook(id: any) {
    var b = bookById(id);
    if (!b) return;
    if (id === currentBookId) {
      ctx.doc.replaceDocs(b.docs, b.activeDocId || (b.docs[0] ? b.docs[0].id : ''));
      if (!b.docs.length) clearEditorDom();
      state.trash = b.trash || [];
      state.activeBranchId = b.activeBranchId || 'main';
      commands().chapters.renderDocList(); commands().editor.renderEditor(); renderBookLabel(); commands().editor.updateStatusBar();
      showEditorLayer();
      return;
    }
    flushCurrentBookSync().then(function () {
      if (commands().dream.isOpen()) commands().dream.closeDream();
      return worksStore.openWork(id);
    }).then(function (snap: any) {
      currentBookId = id;
      // v3：读取目标书的当前分枝（非主线才显式有 activeBranchId）；snap 存在但 docs 为空 = 空枝，不补「第 1 章」
      b.activeBranchId = (snap && typeof snap.activeBranchId === 'string' && snap.activeBranchId) || 'main';
      if (snap && Array.isArray(snap.docs)) {
        b.docs = snap.docs;
        b.trash = snap.trash || [];
        b.activeDocId = snap.activeId || '';
      }
      var bookActive = b.activeDocId || (b.docs[0] ? b.docs[0].id : '');
      if (!b.docs.length && !snap) {
        var fresh = { id: uid('d'), title: '第 1 章 无题', paras: [{ id: uid('p'), text: '', ai: false }] };
        b.docs.push(fresh); bookActive = fresh.id; b.activeDocId = fresh.id;
      }
      if (b.docs.length && !b.docs.some(function (d: any) { return d.id === bookActive; })) {
        bookActive = b.docs[0].id;
        b.activeDocId = bookActive;
      }
      state.activeBranchId = b.activeBranchId;
      ctx.doc.replaceDocs(b.docs, bookActive); // 引用镜像：后续编辑直接落到这本书
      state.trash = b.trash || [];
      if (!b.docs.length) clearEditorDom();
      undoStack.clear();
      commands().editor.hideToolbar(); commands().drawer.closeDrawer(); commands().ghost.removeGhost();
      b.updatedAt = Date.now();
      commands().chapters.renderDocList(); commands().editor.renderEditor(); renderBookLabel(); commands().editor.updateStatusBar();
      showEditorLayer();
      toast('已切到《' + b.name + '》');
    }).catch(function (e: any) { recordError('shelf.open', e); toast('切换作品失败，请重试'); });
  }

  /* ---- 卡片菜单 / 操作（F9：菜单本体与锚定在 ShelfIsland；这里只推快照 + 开合句柄） ---- */
  function openCardMenu(id: any) {
    var b = bookById(id); if (!b) return;
    setShelf({ cardMenuBookId: id, cardMenuPinned: !!b.pinned });
    shelfCardMenu.open();
  }
  function closeCardMenu() { if (shelfCardMenu.isOpen()) shelfCardMenu.close(); }
  function doBookOp(op: any, id: any) {
    var b = bookById(id); if (!b) return;
    if (op === 'pin') {
      b.pinned = !b.pinned; b.updatedAt = Date.now();
      worksStore.pinWork(id, b.pinned).catch(function (e: any) { recordError('shelf.pin', e); });
      renderShelf(); toast(b.pinned ? '已固定《' + b.name + '》' : '已取消固定');
      return;
    }
    if (op === 'rename') {
      commands().system.openInputDlg('重命名作品', '给《' + b.name + '》换个名字。', b.name, function (val: any) {
        b.name = val; b.updatedAt = Date.now();
        worksStore.renameWork(id, val).catch(function (e: any) { recordError('shelf.rename', e); });
        renderShelf(); if (id === currentBookId) { renderBookLabel(); commands().editor.updateStatusBar(); }
        toast('已重命名为《' + val + '》');
      });
      return;
    }
    if (op === 'delete') confirmDeleteBook(b);
  }

  function confirmDeleteBook(b: any) {
    var isCur = b.id === currentBookId;
    var desc = isCur
      ? '《' + b.name + '》正在编辑中。删除后它会移入回收站（连同 ' + b.docs.length + ' 章），随时可以恢复。'
      : '《' + b.name + '》有 ' + b.docs.length + ' 章，删除后移入回收站，随时可以恢复。';
    commands().system.openConfirmDlg('把《' + b.name + '》移入回收站？', desc, function () {
      var idx = books.indexOf(b);
      if (idx < 0) return;
      books.splice(idx, 1);
      var snap = snapshotOfBook(b);
      shelfTrash.push({ id: b.id, name: b.name, deletedAt: Date.now(), chapterCount: b.docs.length, snapshot: snap });
      worksStore.deleteWork(b.id).catch(function (e: any) { recordError('shelf.delete', e); });
      if (isCur) {
        var rest = sortedBooks();
        if (rest.length) {
          var nx = rest[0];
          currentBookId = nx.id;
          state.trash = nx.trash || [];
          ctx.doc.replaceDocs(nx.docs, nx.activeDocId || (nx.docs[0] ? nx.docs[0].id : ''));
          undoStack.clear();
          // 留在书架：只把「当前书」切到下一本，不跳出书架
          if (viewLayer === 'editor') {
            document.body.classList.remove('shelf-open');
            if (shelfLayer) shelfLayer.setAttribute('aria-hidden', 'true');
            commands().chapters.renderDocList(); commands().editor.renderEditor();
          }
        } else {
          currentBookId = ''; ctx.doc.replaceDocs([], ''); state.trash = [];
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
  /** 快照推给 alerts 岛（按 deletedAt 降序）。旧 renderTrashList 手写 DOM 的剩余职责。 */
  function syncShelfTrashStore() {
    setShelfTrashAlert(shelfTrash.slice().sort(function (a: any, b: any) { return b.deletedAt - a.deletedAt; }));
  }
  function restoreBook(bookId: any) {
    var i = -1;
    for (var k = 0; k < shelfTrash.length; k++) if (shelfTrash[k].id === bookId) i = k;
    if (i < 0) return;
    var entry = shelfTrash.splice(i, 1)[0];
    var nid = newBookId();
    worksStore.restoreWork(bookId, nid).then(function (rid: any) {
      var b = {
        id: rid, name: entry.name, pinned: false, updatedAt: Date.now(),
        docs: entry.snapshot.docs, activeDocId: entry.snapshot.activeId, trash: entry.snapshot.trash,
        activeBranchId: entry.snapshot.activeBranchId || 'main',
        chapterCount: entry.snapshot.docs.length, charCount: bookWords({ docs: entry.snapshot.docs })
      };
      books.push(b);
      renderShelf(); renderShelfStatus(); syncShelfTrashStore(); renderBookLabel();
      toast('已恢复《' + b.name + '》');
    }).catch(function (e: any) { recordError('shelf.restore', e); });
  }
  function purgeShelfTrash(bookId: any) {
    var entry: any = null;
    for (var k = 0; k < shelfTrash.length; k++) if (shelfTrash[k].id === bookId) entry = shelfTrash[k];
    if (!entry) return;
    commands().system.openConfirmDlg('彻底删除《' + entry.name + '》？', '这本书和它的 ' + entry.chapterCount + ' 章会被永久丢弃，无法恢复。', function () {
      shelfTrash = shelfTrash.filter(function (t: any) { return t.id !== bookId; });
      worksStore.purgeWork(bookId).catch(function (e: any) { recordError('shelf.purge', e); });
      renderShelf(); renderShelfStatus(); syncShelfTrashStore();
      toast('已彻底删除《' + entry.name + '》');
    });
  }
  function emptyShelfTrash() {
    if (!shelfTrash.length) { toast('回收站已经是空的'); return; }
    var n = shelfTrash.length;
    commands().system.openConfirmDlg('清空回收站？', '回收站里的 ' + n + ' 本书会被永久丢弃，无法恢复。', function () {
      shelfTrash = [];
      worksStore.emptyWorkTrash().catch(function (e: any) { recordError('shelf.empty', e); });
      renderShelf(); renderShelfStatus(); syncShelfTrashStore();
      toast('回收站已清空');
    });
  }
  function openShelfTrashDlg() { syncShelfTrashStore(); commands().system.openShelfTrashDlg(); }

  /* ---- 新建作品 ---- */
  function createBook(name: any) {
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
    }).catch(function (e: any) { recordError('shelf.create', e); toast('新建作品失败，请重试'); });
  }
  function askNewBook() {
    commands().system.openInputDlg('新建作品', '起个名字，创建后直接进入创作台。', '未命名作品', function (val: any) { createBook(val); });
  }

  /* ---- 启动：从 store 加载书单与当前书，灌进 state 镜像 ---- */
  function bootShelf() {
    return worksStore.listWorks().then(function (list: any[]) {
      return worksStore.currentWorkId().then(function (cid: any) {
        if (!list.length) {
          // 首次启动：把当前种子文档包装成第一本书
          var id = cid || 'default';
          b0 = {
            id: id, name: '我的第一本书', pinned: false, updatedAt: Date.now(),
            docs: state.docs, activeDocId: state.activeId, trash: state.trash,
            activeBranchId: state.activeBranchId || 'main',
            chapterCount: state.docs.length, charCount: bookWords({ docs: state.docs })
          };
          return worksStore.createWork(id, b0.name).then(function () {
            return worksStore.saveWorkspace({ docs: state.docs, activeId: state.activeId, exportOpts: state.exportOpts, trash: state.trash });
          }).then(function () {
            books = [b0]; currentBookId = id;
          });
        }
        // 有多本书：从内存 WorkMeta 重建 books 缓存，再加载当前书正文
        var want: any = null;
        for (var i = 0; i < list.length; i++) if (list[i].id === cid) want = list[i];
        if (!want) want = list.slice().sort(function (a: any, b: any) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0); })[0];
        books = list.map(function (w: any) {
          return { id: w.id, name: w.name, pinned: w.pinned, updatedAt: w.updatedAt,
            chapterCount: w.chapterCount, charCount: w.charCount, docs: [], activeDocId: '', trash: [] };
        });
        currentBookId = want.id;
        // 先保存编辑器里可能存在的默认种子（避免覆盖），再加载目标书
        return worksStore.openWork(want.id).then(function (snap: any) {
          var b = bookById(want.id);
          if (snap && Array.isArray(snap.docs)) {
            // v3：snap 带当前分枝（非主线才显式有 activeBranchId）；docs 为空 = 停在该书的空枝上
            b.activeBranchId = (typeof snap.activeBranchId === 'string' && snap.activeBranchId) || 'main';
            b.docs = snap.docs; b.activeDocId = snap.activeId || (snap.docs[0] ? snap.docs[0].id : ''); b.trash = snap.trash || [];
            state.activeBranchId = b.activeBranchId;
            ctx.doc.replaceDocs(b.docs, b.activeDocId); state.trash = b.trash;
            if (!b.docs.length) clearEditorDom();
          } else {
            b.activeBranchId = state.activeBranchId || 'main';
            b.docs = state.docs; b.activeDocId = state.activeId; b.trash = state.trash;
            worksStore.saveWorkspace(snapshotOfBook(b)).catch(function () {});
          }
          // 其余书正文按需加载（打开时经 openWork 再取），这里保留 store 的字数/章数元数据即可。
        });
      });
    }).then(function () {
      return worksStore.listWorkTrash().then(function (tr: any[]) {
        shelfTrash = tr.map(function (t: any) { return { id: t.id, name: t.name, deletedAt: t.deletedAt, chapterCount: t.chapterCount }; });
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
      commands().chapters.renderDocList(); commands().editor.renderEditor(); renderShelf(); commands().editor.updateStatusBar();
      commands().system.paintVersion();
    }).catch(function (e: any) {
      recordError('shelf.boot', e);
      shelfBootstrapped = false; // 引导失败：退回单书模式，编辑器照常用种子文档
    });
  }
  var b0: any = null;

  /* ---- 事件绑定：F9 #btnNewBook / #shelfSort / 卡片与菜单条目归 ShelfIsland ---- */
  var pickerDown = false;
  if ($('#btnNewBook')) $('#btnNewBook').addEventListener('click', askNewBook);
  if (shelfSortSel) shelfSortSel.addEventListener('change', function () { shelfSort = shelfSortSel.value; renderShelf(); });

  /* ---- 岛 actions 回注的小函数（app.js 的 mountShelf 转调这里） ---- */
  function toggleShelf() { if (viewLayer === 'shelf') showEditorLayer(); else showShelfLayer(); }
  function pickBook(id: any) { if (shelfPicker.isOpen()) shelfPicker.close(); openBook(id); }
  function pickerMore() { if (shelfPicker.isOpen()) shelfPicker.close(); showShelfLayer(); }
  function pickerMark() { pickerDown = shelfPicker.isOpen(); }
  function pickerToggle() {
    if (pickerDown) { pickerDown = false; if (shelfPicker.isOpen()) shelfPicker.close(); return; }
    if (shelfPicker.isOpen()) { shelfPicker.close(); return; }
    renderShelf();
    shelfPicker.open();
  }
  function setShelfView(view: any) {
    shelfView = view;
    setChrome({ shelfView: shelfView as 'grid' | 'list' });
    renderShelf();
  }

  return {
    shelfHost, shelfCardMenu, shelfPicker,
    closeShelfMenus, curBook, bookById, bookWords, activeChapterOf, sortedBooks, relTime, initialOf, newBookId,
    snapshotOfBook, queueShelfSave, flushCurrentBookSync, renderShelfStatus, trashCount, cardOf, renderShelf,
    renderBookLabel, showShelfLayer, showEditorLayer, openBook, openCardMenu, closeCardMenu, doBookOp,
    confirmDeleteBook, syncShelfTrashStore, restoreBook, purgeShelfTrash, emptyShelfTrash, openShelfTrashDlg,
    createBook, askNewBook, bootShelf, toggleShelf, pickBook, pickerMore, pickerMark, pickerToggle, setShelfView,
    switchBranch, forkBranch, loadBranchDocs, applyBranchDocs, trashBranchDocs, docsWordCount,
    getCurrentBookId(): string { return currentBookId; },
    isBootstrapped(): boolean { return shelfBootstrapped; },
  };
}
