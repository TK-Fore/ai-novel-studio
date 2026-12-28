/**
 * commands/dream.ts（Phase 2）：梦境（= 抉择模式）状态机（原 app.js 585–983 段）。
 *
 * 形态：createDreamCommands(ctx, deps) → 工厂闭包。
 * - 真源 dream / 暂存稿 blocks / 步骤生成全在本模块；岛回调（setTab/setView/merge/discard）由 app.js 转调本模块。
 * - 跨模块调用只经 ctx.commands.<域>.<fn>()（editor / ghost / drawer / chapters），不互 import。
 * - 壳层 DOM：#dreamLayer 是 index.html 静态节点；#dreamBody/#stagedBody/#originBody 由 DreamIsland 渲染，
 *   在调用时懒捕获（装配时 mountDream 还没跑，拿不到这些节点）。
 * - 落笔：mergeDream 走 ctx.doc.tx('mergeDream', …)（一条 ⌘Z 可退回）。
 * 静态断言字面（e6-f8-dream-tabs 528–541：renderStaged → renderOrigin 含 setDream({；renderOrigin → renderDream 含
 * setDream({ originCount:）与 e2-layer-stack（pushLayer('dream' / closeLayer('dream') 成对）保持原样。
 */
import { getActiveAdapter } from '../model-settings';
import { recordError } from '../error-log';
import { DREAM_STEPS_D1, genericSteps } from '../seed-data';
import { scriptStepAt, dreamRequest, dreamStreamPreview, parseDreamStep } from '../dream-logic';
import { toast } from '../../ui/features/feedback/toast-bridge';
import { setDream } from '../../ui/features/dream/dream-store';
import { recordChoice } from '../continuation';
import { PLUGIN_IDS } from '../../ui/plugins/registry';

export interface DreamDeps {
  activeDoc(): { id: string; title: string; paras: any[] } | null;
  docById(id: string): { id: string; title: string; paras: any[] } | null;
  isMobile(): boolean;
  uid(prefix?: string): string;
  textLen(s: string): number;
  syncBodyScrollLock(): void;
  pushLayer(name: string, closeFn: () => void): void;
  closeLayer(name: string): void;
  showSheet(opts: any): void;
  currentBookId?(): string;
  styleRepo?: any;
}

export function createDreamCommands(ctx: any, deps: DreamDeps) {
  const { activeDoc, docById, isMobile, uid, textLen, syncBodyScrollLock, pushLayer, closeLayer, showSheet } = deps;
  const commands = () => ctx.commands as any;
  const $ = (s: string, r?: any): any => (r || document).querySelector(s);

  /* ================= 梦境（= 抉择模式） ================= */
  var dream: any = null;
  var dreamLayer: any = null;
  var dreamBody: any = null;
  var stagedBody: any = null;
  var originBody: any = null;
  var dreamTitleEl: any = null;
  var dreamMBMeta: any = null;
  var dreamMMerge: any = null;

  /** 懒捕获梦境 DOM（#dreamBody/#stagedBody/#originBody 在 mountDream 之后才存在）。 */
  function captureDreamDom(): void {
    dreamLayer = $('#dreamLayer');
    dreamBody = $('#dreamBody');
    stagedBody = $('#stagedBody');
    originBody = $('#originBody');
    dreamTitleEl = $('#dreamDocTitle');
    dreamMBMeta = $('#dreamMBMeta');
    dreamMMerge = $('#dreamMMerge');
  }

  /* ---- 梦境步骤：真实模型生成（只生成叙述 + 选项，不碰内核/世界事实）---- */

  /** 一次模型调用 = 一步。返回 step；离线返回 null；过期/取消返回 undefined（调用方必须原样忽略）。 */
  function generateDreamStep(seedTexts: any, idea: any, history: any) {
    var adapter = getActiveAdapter();
    if (!adapter || !dream) return Promise.resolve(null);
    var seq = ++dream.genSeq;
    dream.adapter = adapter;
    var full = '';
    captureDreamDom();
    return adapter.generate(dreamRequest(seedTexts, idea, history) as any, {
      onToken: function (delta: any) {
        if (!dream || dream.genSeq !== seq) return;
        full += String(delta || '');
        var el = $('.step-narr.is-streaming', dreamBody);
        if (el) el.textContent = dreamStreamPreview(full);
      }
    }).then(function (text: any) {
      if (!dream || dream.genSeq !== seq) return undefined;
      var step = parseDreamStep(String(text || full));
      if (!step) throw new Error('模型返回的梦境步骤无法解析');
      return step;
    }).catch(function (err: any) {
      if (!dream || dream.genSeq !== seq || (err && err.name === 'AbortError')) return undefined;
      recordError('model.generate', err, 'dream');
      toast('模型调用失败，已退回离线模板：' + commands().drawer.shortErr(err));
      return null;
    });
  }
  function finishDreamStep(step: any): void {
    if (!dream) return;
    dream.steps[dream.stepIdx] = step;
    dream.busy = false;
    dream.adapter = null;
    renderDream();
  }
  /** 推进一步：live 模式现场生成，脚本模式保留 520ms 的节奏。 */
  function dreamAdvance(idea: any): void {
    if (!dream) return;
    if (dream.stepIdx >= dream.maxSteps) { dream.busy = false; renderDream(); return; }
    dream.busy = true;
    if (dream.aiMode === 'live') {
      renderDream(); // thinking + 流式中转的 .step-narr + AI 来源标记
      var seed = visibleBlocks().map(function (b: any) { return b.text; });
      generateDreamStep(seed, idea || '', dream.history).then(function (step: any) {
        if (!dream || step === undefined) return;
        finishDreamStep(step || scriptStepAt(dream.docId, dream.stepIdx));
      });
      return;
    }
    renderDream();
    var seq = dream.genSeq;
    setTimeout(function () {
      if (!dream || dream.genSeq !== seq) return;
      finishDreamStep(scriptStepAt(dream.docId, dream.stepIdx));
    }, 520);
  }

  function openDream(): void {
    if (ctx.commands.plugins && !ctx.commands.plugins.isEnabled(PLUGIN_IDS.dream)) return;
    captureDreamDom();
    commands().editor.syncActiveFromDom();
    var doc = activeDoc();
    if (!doc) return;
    var paras = doc.paras.filter(function (p: any) { return p.text.trim() !== ''; });
    if (!paras.length) { toast('先写两句，再进梦境'); return; }
    commands().ghost.removeGhost(); commands().drawer.closeDrawer(); commands().editor.clearSelection(); commands().editor.hideToolbar();
    var adapter = getActiveAdapter();
    var live = !!adapter;
    // live：步骤留空，由模型现场生成；离线：沿用原来的脚本步骤（每步标注来源）
    var steps = live ? [] : (doc.id === 'd1' ? DREAM_STEPS_D1 : genericSteps()).map(function (s: any) {
      return Object.assign({}, s, { src: 'script' });
    });
    dream = {
      docId: doc.id,
      steps: steps,
      stepIdx: 0,
      history: [],
      blocks: paras.map(function (p: any) { return { bid: uid('b'), srcId: p.id, text: p.text, kind: 'orig', ai: !!p.ai }; }),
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
    dreamLayer.hidden = false;
    // F8：tab/view 推给梦境岛（#dreamLayer[data-tab] 由岛的 effect 写）；计数 / meta 由 render* 推
    setDream({ tab: 'steps', view: 'full', stepMeta: '', stagedCount: 0, stagedDelta: 0, steps: 0, mergeDisabled: true });
    document.documentElement.setAttribute('data-dream', '1');
    syncBodyScrollLock();
    renderStaged();
    renderOrigin();
    pushLayer('dream', function () { closeDream(true); });
    commands().ghost.updateGhostPill();
    if (live) dreamAdvance(''); // 有真实模型：进场就现场生成第一步
    else renderDream();          // 离线脚本：第一步立刻可见，保持原体验
  }
  function closeDream(fromPop?: any): void {
    if (!dream) return;
    // 让在途请求彻底失效：序号 +1 后迟到的 then/catch/onToken 全部直接返回，不弹 toast
    dream.genSeq += 1;
    if (dream.adapter) {
      try { dream.adapter.cancel(); } catch (e) {}
      dream.adapter = null;
    }
    dream = null;
    captureDreamDom();
    dreamLayer.hidden = true;
    document.documentElement.removeAttribute('data-dream');
    syncBodyScrollLock();
    if (!fromPop) closeLayer('dream');
    commands().ghost.updateGhostPill();
  }
  function discardDream(): void {
    closeDream();
    toast('已丢弃暂存稿 · 原文没变');
  }

  function effectHint(effects: any[]): string {
    return effects.map(function (e: any) {
      if (e.type === 'add') return '追加 ' + e.texts.length + ' 段';
      if (e.type === 'replace') return '改写 1 段';
      if (e.type === 'replaceLast') return '改写末段';
      if (e.type === 'remove') return '删除 1 段';
      return '';
    }).join(' · ');
  }
  function visibleBlocks(): any[] {
    return dream.blocks.filter(function (b: any) { return b.kind !== 'removed'; });
  }
  function addedChars(): number {
    var n = 0;
    dream.blocks.forEach(function (b: any) { if (b.kind === 'added') n += textLen(b.text); });
    return n;
  }

  function applyEffects(effects: any[]): void {
    effects.forEach(function (e: any) {
      if (e.type === 'add') {
        e.texts.forEach(function (t: any) {
          dream.blocks.push({ bid: uid('b'), srcId: null, text: t, kind: 'added', ai: true });
        });
      } else if (e.type === 'replace') {
        var i = dream.blocks.findIndex(function (b: any) { return b.kind === 'orig' && b.srcId === e.srcId; });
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
        var j = dream.blocks.findIndex(function (b: any) { return b.kind === 'orig' && b.srcId === e.srcId; });
        if (j >= 0) dream.blocks[j].kind = 'removed';
      }
    });
  }

  function renderStaged() {
    captureDreamDom();
    if (!dream) return;
    stagedBody.innerHTML = '';
    dream.blocks.forEach(function (b: any) {
      var row = document.createElement('div');
      row.className = 'sb k-' + b.kind;
      var mark = document.createElement('span'); mark.className = 'sb-mark';
      mark.textContent = b.kind === 'added' ? '+' : (b.kind === 'removed' ? '−' : '');
      var text = document.createElement('span'); text.className = 'sb-text'; text.textContent = b.text;
      row.appendChild(mark); row.appendChild(text);
      stagedBody.appendChild(row);
    });
    var vis = visibleBlocks();
    var delta = addedChars();
    var mergeDisabled = dream.history.length === 0 || dream.busy;
    if (dreamMBMeta) dreamMBMeta.textContent = dream.history.length + ' 步 · 暂存稿 +' + delta + ' 字';
    if (dreamMMerge) dreamMMerge.disabled = mergeDisabled;
    // F8：#stagedDiffSeg 的 aria-pressed / staged-body.diff / 计数 / 两条 meta / 合并禁用态 / 暂存稿 tab 计数都归梦境岛（快照驱动）
    setDream({
      view: dream.view,
      stagedCount: vis.length,
      stagedDelta: delta,
      steps: dream.history.length,
      mergeDisabled: mergeDisabled
    });
  }

  function renderOrigin() {
    captureDreamDom();
    if (!dream) return;
    var doc = docById(dream.docId);
    originBody.innerHTML = '';
    var ps = doc ? doc.paras.filter(function (p: any) { return p.text.trim() !== ''; }) : [];
    ps.forEach(function (p: any) {
      var el = document.createElement('p'); el.className = 'ob'; el.textContent = p.text;
      originBody.appendChild(el);
    });
    setDream({ originCount: ps.length });
  }

  function renderDream() {
    captureDreamDom();
    if (!dream) return;
    dreamBody.innerHTML = '';

    // 章节标题来自用户输入：chip 一律 createElement + textContent，不拼 innerHTML（防注入）。
    var chipTitleText = (docById(dream.docId) || {}).title || '';
    var chipOrigCount = dream.blocks.filter(function (b: any) { return b.kind === 'orig'; }).length;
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
      dream.history.forEach(function (h: any, i: number) {
        var li = document.createElement('li');
        li.innerHTML = '第 ' + (i + 1) + ' 步 · <b></b>';
        (li.querySelector('b') as any).textContent = h.title;
        rail.appendChild(li);
      });
      dreamBody.appendChild(rail);
    }

    var total = dream.aiMode === 'live' ? dream.maxSteps : dream.steps.length;
    setDream({ stepMeta: dream.stepIdx >= total ? '已完成' : '第 ' + (dream.stepIdx + 1) + ' 步 / 共 ' + total + ' 步' });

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
    step.options.forEach(function (opt: any, i: number) {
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
      mt.addEventListener('keydown', function (e: any) {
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
      ta.addEventListener('keydown', function (e: any) {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submitIdea(ta.value); }
      });
    }
    renderStaged();
    dreamBody.scrollTop = dreamBody.scrollHeight;
  }

  /**
   * 梦境选择记账（E7）：每次选择都写一条 ChoiceEvent（kind='pick'），走与续写同一套
   * deriveChoiceId 幂等（同锚点同 30s 桶派生同 id → 重复写 no-op）；失败不打扰交互。
   */
  function noteDreamChoice(at: number, label: string): void {
    if (!dream) return;
    var repo = deps.styleRepo;
    if (!repo) return;
    var workId = (deps.currentBookId && deps.currentBookId()) || 'local';
    var docId = dream.docId || '';
    try {
      recordChoice(
        {
          kind: 'pick',
          workId: workId,
          anchorRef: { docId: docId, paraId: 'dream', at: Math.max(0, Math.floor(Number(at) || 0)) },
          meta: { source: 'dream', label: String(label || '').slice(0, 40) }
        },
        { styleCard: repo }
      ).catch(function () {});
    } catch (e) {}
  }

  function chooseOption(opt: any): void {
    if (!dream || dream.busy) return;
    var stepAt = dream.stepIdx;
    applyEffects(opt.effects);
    dream.history.push({ title: opt.title });
    dream.stepIdx += 1;
    noteDreamChoice(stepAt, opt && opt.title ? opt.title : '');
    stagedBody.scrollTop = stagedBody.scrollHeight;
    dreamAdvance('');
  }
  function submitIdea(raw: any): void {
    if (!dream || dream.busy) return;
    var idea = (raw || '').trim();
    if (!idea) { toast('先写一句你的想法'); return; }
    var text = /[。！？…」』）)]$/.test(idea) ? idea : idea + '。';
    var stepAt = dream.stepIdx;
    dream.blocks.push({ bid: uid('b'), srcId: null, text: text, kind: 'added', ai: true });
    dream.history.push({ title: '你的想法：' + (idea.length > 14 ? idea.slice(0, 14) + '…' : idea) });
    dream.stepIdx += 1;
    noteDreamChoice(stepAt, idea);
    stagedBody.scrollTop = stagedBody.scrollHeight;
    dreamAdvance(idea);
  }

  function mergeDream(): void {
    if (!dream || dream.busy) return;
    if (!dream.history.length) { toast('还没有可合并的步骤'); return; }
    var stepsN = dream.history.length;
    var doc = docById(dream.docId);
    if (!doc) return;
    var docId = doc.id;
    ctx.doc.tx('mergeDream', function () {
      ctx.doc.setParas(docId, visibleBlocks().map(function (b: any) {
        return { id: b.srcId || uid('p'), text: b.text, ai: b.kind === 'added' ? true : !!b.ai };
      }));
      if (ctx.doc.getActiveId() !== docId) {
        ctx.doc.setActiveDoc(docId);
        commands().chapters.renderDocList();
      } else {
        commands().chapters.renderDocList();
      }
      commands().editor.renderEditor();
      closeDream();
    }, { docId: docId });
    toast('已合并 ' + stepsN + ' 步到正文 · 一条 ⌘Z 可退回', '撤销', commands().editor.undo);
  }

  function requestCloseDream(): void {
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

  /* ---- 梦境岛 actions 回注（F8：setTab / setView / merge / discard；app.js 转调这里） ---- */
  function setTab(tab: string): void {
    if (!dream) return;
    dream.tab = tab;
    setDream({ tab: tab as any });
    renderStaged();
  }
  function setView(view: string): void {
    if (!dream) return;
    dream.view = view;
    renderStaged();
  }

  $('#dreamExit').addEventListener('click', function () { closeDream(); });
  var dreamBack = $('#dreamBack');
  if (dreamBack) dreamBack.addEventListener('click', requestCloseDream);
  var dreamMMergeEl = $('#dreamMMerge');
  if (dreamMMergeEl) dreamMMergeEl.addEventListener('click', function () { mergeDream(); });
  var dreamMDiscardEl = $('#dreamMDiscard');
  if (dreamMDiscardEl) dreamMDiscardEl.addEventListener('click', function () { discardDream(); });
  // F8：#dreamMerge / #dreamDiscard 归梦境岛（onClick → actions.merge/discard）；#dreamTabs / #stagedDiffSeg 同样由岛接管。
  $('#btnDream').addEventListener('click', openDream);

  return {
    generateDreamStep, finishDreamStep, dreamAdvance, openDream, closeDream, discardDream,
    effectHint, visibleBlocks, addedChars, applyEffects, renderStaged, renderOrigin, renderDream,
    chooseOption, submitIdea, mergeDream, requestCloseDream, setTab, setView,
    captureDreamDom,
    getDream(): any { return dream; },
    isOpen(): boolean { return !!dream; },
  };
}
