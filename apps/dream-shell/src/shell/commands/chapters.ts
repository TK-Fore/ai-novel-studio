/**
 * commands/chapters.ts（Phase 3）：章节文件树 + 手机壳层（章节抽屉 / 底部 sheet）（原 app.js 384–547 段）。
 *
 * 形态：createChaptersCommands(ctx, deps) → 工厂闭包。
 * - 章节 CRUD：renderDocList / switchDoc / deleteDoc / openDocActions（删除 = 移入回收站，syncTrashStore / restoreTrash
 *   仍由 app.js 持（回收站弹层与滚动锁共用 trashDlg），经 deps 回调）。
 * - 手机壳层：openSide / closeSide（layerStack 历史层 'side'）；sheet（sheetHost/sheetDlg layer:'sheet'，
 *   内容真源 sheet-store，showSheet 推快照 → sheetDlg.open() → updateGhostPill() 重算遮挡）。
 * - 落笔写文档走 ctx.doc（setActiveDoc/addDoc/replaceDocs），跨模块调用只经 ctx.commands.<域>.<fn>()。
 * 静态断言字面（e2-blocked showSheet→openDocActions 切片、e6-f7 pickSheetItem 70ms 节拍、e2-layer-stack pushLayer('side'）保持原样。
 */
import { setSheet, getSheet } from '../../ui/features/sheet/sheet-store';
import { createReactDialogHost } from '../../ui/kit/react';
import { layerStack } from '../../ui/services/layer-stack';
import { moveDocToTrash } from '../trash';
import { toast } from '../../ui/features/feedback/toast-bridge';

export interface ChaptersDeps {
  state: { docs: any[]; activeId: string; trash?: any[] };
  sidebar: any;
  sideScrim: any;
  docListEl: any;
  docTitle: any;
  editorPane: any;
  undoStack: any;
  pushLayer(name: string, closeFn: () => void): void;
  closeLayer(name: string): void;
  syncTrashStore(): void;
  restoreTrash(id: any): void;
  host: { setLastAccept(v: any): void };
}

export function createChaptersCommands(ctx: any, deps: ChaptersDeps) {
  const { state, sidebar, sideScrim, docListEl, docTitle, editorPane, undoStack, pushLayer, closeLayer, host } = deps;
  const commands = () => ctx.commands as any;

  /* ================= 手机壳层：章节抽屉 / 底部 sheet ================= */
  function openSide() {
    if (sidebar.classList.contains('open')) return;
    sidebar.classList.add('open');
    sideScrim.classList.add('show');
    commands().ghost.updateGhostPill();
    pushLayer('side', function () { closeSide(true); });
  }
  function closeSide(fromPop?: any) {
    if (!sidebar.classList.contains('open')) return;
    sidebar.classList.remove('open');
    sideScrim.classList.remove('show');
    if (!fromPop) closeLayer('side');
    commands().ghost.updateGhostPill();
  }
  /* ---- 底部操作 sheet（F7：#3 迁 kit/Sheet + HostedDialog，岛见 ui/features/sheet/SheetIsland.tsx）----
   * 开合真源 = sheetHost（createReactDialogHost(layerStack) → layer:'sheet'，prio 100）；
   * 内容真源 = sheet-store（showSheet 推快照 → 岛渲染）。Esc 走 layerStack.closeTop()（escClosable=false
   * → cancel + allowPropagation，document 唯一权威）；backdrop / 取消 走原语 Close → host.close。
   * 点条目：actions.pick(index) 在这里「关 sheet → 70ms 后执行旧 onPick」（节拍不变）。
   * updateGhostPill：sheet 是 blockedFor 8 项之一，开合后由 onOpenChange(api 时也可能) 重算。 */
  var sheetHost = createReactDialogHost(layerStack);
  var sheetDlg = sheetHost.register({
    id: 'sheet',
    layer: 'sheet',
    // 形参名避开 'onOpenChange: function (open, reason)' —— e2-kit 静态断言用该串定位 export 那段
    onOpenChange: function (open: any) {
      void open;
      commands().ghost.updateGhostPill();
    },
  });
  function showSheet(opts: any) {
    setSheet({ title: opts.title || '', items: opts.items || [] });
    sheetDlg.open(); // 已开 → 不重推栈、不重复通知；内容快照已替换（旧 already 分支等价）
    // sheet 也是 blockedFor 的 8 项之一：开合都要重算，否则 pill 是否让位取决于「之后有没有别的重算」
    commands().ghost.updateGhostPill();
  }
  /** fromPop=true 表示「外部（layerStack.closeTop）已经摘了栈」——只关，不再回摘。 */
  function hideSheet(fromPop?: any) {
    if (!sheetDlg.isOpen()) return;
    if (fromPop) { sheetDlg.closeFromLayer(); return; }
    sheetDlg.close();
  }
  function pickSheetItem(index: any) {
    var snap = getSheet();
    var it: any = snap.items[index];
    hideSheet();
    if (it && it.onPick) setTimeout(function () { it.onPick(); }, 70);
  }
  function openDocActions(id: any) {
    var d = ctx.doc.getDoc(id); if (!d) return;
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
    var docs = ctx.doc.getDocs();
    var activeId = ctx.doc.getActiveId();
    docListEl.innerHTML = '';
    docs.forEach(function (d: any) {
      var li = document.createElement('li');
      li.className = 'doc-item';
      li.dataset.docId = d.id;
      li.setAttribute('aria-current', d.id === activeId ? 'true' : 'false');
      var open = document.createElement('button');
      open.type = 'button'; open.className = 'doc-open';
      var g = document.createElement('span'); g.className = 'doc-glyph'; g.setAttribute('aria-hidden', 'true');
      var label = document.createElement('span'); label.className = 'doc-label'; label.textContent = d.title || '无题';
      var cnt = document.createElement('span'); cnt.className = 'doc-count';
      cnt.textContent = d.paras.filter(function (p: any) { return p.text.trim() !== ''; }).length + ' 段';
      open.appendChild(g); open.appendChild(label); open.appendChild(cnt);
      open.addEventListener('click', function () { switchDoc(d.id); });
      var del = document.createElement('button');
      del.type = 'button'; del.className = 'doc-del'; del.setAttribute('aria-label', '删除 ' + d.title); del.textContent = '×';
      del.addEventListener('click', function (e: any) { e.stopPropagation(); deleteDoc(d.id); });
      var more = document.createElement('button');
      more.type = 'button'; more.className = 'doc-more'; more.setAttribute('aria-label', '更多操作 ' + (d.title || ''));
      more.textContent = '⋯';
      more.addEventListener('click', function (e: any) { e.stopPropagation(); openDocActions(d.id); });
      li.appendChild(open); li.appendChild(more); li.appendChild(del);
      docListEl.appendChild(li);
    });
  }
  function switchDoc(id: any) {
    if (id === ctx.doc.getActiveId()) return;
    if (commands().dream.isOpen()) commands().dream.closeDream(); // 章节切换：取消在途梦境请求，避免旧结果写进新文档
    commands().editor.syncActiveFromDom();
    ctx.doc.setActiveDoc(id);
    undoStack.clear();
    commands().editor.hideToolbar(); commands().drawer.closeDrawer(); closeSide(); commands().ghost.removeGhost(); host.setLastAccept(null);
    renderDocList();
    commands().editor.renderEditor();
  }
  function deleteDoc(id: any) {
    var docs = ctx.doc.getDocs();
    if (docs.length <= 1) { toast('至少得留一章'); return; }
    var idx = docs.findIndex(function (d: any) { return d.id === id; });
    if (idx < 0) return;
    if (commands().dream.isOpen() && ctx.doc.getActiveId() === id) commands().dream.closeDream(); // 别把梦境结果写进已删除的章节
    commands().editor.syncActiveFromDom();
    // 不真正丢弃：移入回收站（可恢复 / 可撤销），只有回收站里的「彻底删除」才永久删除
    var moved = moveDocToTrash(docs as any, state.trash || [], id, Date.now());
    if (!moved.entry) return;
    state.trash = moved.trash;
    if (ctx.doc.getActiveId() === id) {
      var keep = moved.docs[Math.max(0, idx - 1)];
      ctx.doc.replaceDocs(moved.docs, keep ? keep.id : '');
      undoStack.clear();
      commands().editor.renderEditor();
    } else {
      ctx.doc.replaceDocs(moved.docs, ctx.doc.getActiveId());
    }
    renderDocList();
    deps.syncTrashStore();
    var entryId = moved.entry.id;
    toast('已移入回收站', '撤销', function () { deps.restoreTrash(entryId); });
  }

  return {
    openSide, closeSide,
    sheetHost, sheetDlg, showSheet, hideSheet, pickSheetItem,
    openDocActions, renderDocList, switchDoc, deleteDoc,
  };
}
