/**
 * 文风卡面板的薄 DOM 层（只建元素、写文本，**绝不拼 HTML 字符串**）。
 *
 * 输入是 `state.ts` 的纯状态（`StylePanelState`）；本文件不持有状态、不读全局、不发请求。
 * 所有用户/模型文本一律 `textContent`；章节名、规则文案、样例句都可能带尖括号。
 * （本目录里「拼 HTML 字符串」的出现次数必须为 0，由 e3-continuation.test.ts 机器把守。）
 *
 * DOM 约定（bind.ts 的事件委托就认这几个 data-*）：
 *   [data-style-act]   动作按钮：close / write / guide / retry
 *   [data-style-layer] 两个 tab：tune / mine
 * 样式类名统一 `style-panel*` 前缀（见 shell.css 的 features/continuation 段）。
 *
 * 注意：本文件在 `apps/dream-shell/src/ui/**` 下，受 check-arch `ui-boundary` 约束 ——
 * 不碰接口/模型侧的标识符。
 */
import {
  STYLE_COPY,
  isStyleEmpty,
  styleProgress,
  styleReadoutRows,
  styleRuleRows,
  styleTabs,
  type StylePanelState,
} from './state.js';

function mk<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(cls: string, text: string): HTMLButtonElement {
  const b = mk('button', cls, text);
  b.type = 'button';
  return b;
}

function actButton(cls: string, text: string, act: string): HTMLButtonElement {
  const b = button(cls, text);
  b.dataset.styleAct = act;
  return b;
}

function headEl(state: StylePanelState): HTMLElement {
  const head = mk('div', 'style-panel-head');
  head.appendChild(mk('span', 'style-panel-title', STYLE_COPY.title));

  const tabs = mk('div', 'style-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', STYLE_COPY.title);
  for (const t of styleTabs(state)) {
    const tab = button('style-tab', t.label);
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', t.ariaSelected);
    tab.dataset.styleLayer = t.layer;
    tab.dataset.active = t.active ? 'true' : 'false';
    if (t.active) tab.classList.add('is-active');
    tabs.appendChild(tab);
  }
  head.appendChild(tabs);

  const close = actButton('icon-btn style-panel-close', '×', 'close');
  close.setAttribute('aria-label', '关闭');
  head.appendChild(close);
  return head;
}

function loadingEl(): HTMLElement {
  const box = mk('div', 'style-loading');
  box.setAttribute('role', 'status');
  box.appendChild(mk('span', 'style-spinner'));
  box.appendChild(mk('span', 'style-loading-text', STYLE_COPY.loadingText));
  return box;
}

function errorEl(state: StylePanelState): HTMLElement {
  const box = mk('div', 'style-error');
  box.setAttribute('role', 'alert');
  box.appendChild(mk('span', 'style-error-text', STYLE_COPY.errorText));
  box.appendChild(actButton('btn style-cta', STYLE_COPY.errorRetry, 'retry'));
  // 保留 layer 兜底：error 态也必须能点 tab 切回（数据在，不隐藏）
  void state;
  return box;
}

function guideEl(): HTMLElement {
  const box = mk('div', 'style-guide');
  box.hidden = true;
  for (const line of STYLE_COPY.guideLines) box.appendChild(mk('div', 'style-guide-line', line));
  return box;
}

function emptyEl(state: StylePanelState): HTMLElement {
  const box = mk('div', 'style-empty');
  box.appendChild(mk('div', 'style-empty-title', STYLE_COPY.emptyTitle));
  box.appendChild(mk('p', 'style-empty-body', STYLE_COPY.emptyBody));

  const prog = styleProgress(state);
  const meterWrap = mk('div', 'style-meter-wrap');
  meterWrap.appendChild(mk('span', 'style-meter-text', prog.text));
  const meter = mk('div', 'style-meter');
  meter.setAttribute('role', 'progressbar');
  meter.setAttribute('aria-valuemin', '0');
  meter.setAttribute('aria-valuemax', String(prog.total));
  meter.setAttribute('aria-valuenow', String(prog.n));
  meter.dataset.pct = String(prog.pct);
  const fill = mk('i', 'style-meter-fill');
  fill.style.width = prog.pct + '%';
  meter.appendChild(fill);
  meterWrap.appendChild(meter);
  box.appendChild(meterWrap);

  const acts = mk('div', 'style-empty-acts');
  acts.appendChild(actButton('btn style-cta', STYLE_COPY.ctaWrite, 'write'));
  const guideBtn = actButton('btn-ghost style-cta-quiet', STYLE_COPY.ctaGuide, 'guide');
  guideBtn.setAttribute('aria-expanded', 'false');
  acts.appendChild(guideBtn);
  box.appendChild(acts);
  box.appendChild(guideEl());
  return box;
}

function cardEl(card: NonNullable<StylePanelState['card']>): HTMLElement {
  const box = mk('div', 'style-card');
  box.appendChild(mk('p', 'style-card-line', STYLE_COPY.cardLine(card.paraCount, card.choiceCount)));
  box.appendChild(mk('p', 'style-note', STYLE_COPY.readOnlyNote));

  const rows = styleReadoutRows(card);
  if (rows.length) {
    const sec = mk('section', 'style-section style-readout');
    sec.appendChild(mk('h4', 'style-section-title', STYLE_COPY.readoutTitle));
    for (const r of rows) {
      const row = mk('div', 'style-readout-row');
      row.appendChild(mk('span', 'style-readout-label', r.label));
      row.appendChild(mk('span', 'style-readout-value', r.value));
      sec.appendChild(row);
    }
    box.appendChild(sec);
  }

  const contrast = Array.isArray(card.contrast) ? card.contrast : [];
  if (contrast.length) {
    const sec = mk('section', 'style-section style-contrast');
    sec.appendChild(mk('h4', 'style-section-title', STYLE_COPY.contrastTitle));
    for (const item of contrast) {
      const row = mk('div', 'style-contrast-row');
      row.appendChild(mk('span', 'style-contrast-metric', String(item.metric ?? '')));
      const pair = mk('span', 'style-contrast-pair');
      pair.appendChild(mk('b', 'style-contrast-mine', `你 ${String(item.mine ?? '')}`));
      pair.appendChild(mk('span', 'style-contrast-vs', ' / '));
      pair.appendChild(mk('span', 'style-contrast-ai', `AI ${String(item.ai ?? '')}`));
      row.appendChild(pair);
      if (item.hint) row.appendChild(mk('span', 'style-contrast-hint', String(item.hint)));
      sec.appendChild(row);
    }
    box.appendChild(sec);
  }

  if (card.sample) {
    const sec = mk('section', 'style-section style-sample');
    sec.appendChild(mk('h4', 'style-section-title', STYLE_COPY.sampleTitle));
    sec.appendChild(mk('p', 'style-sample-text', String(card.sample.text ?? '')));
    sec.appendChild(mk('span', 'style-sample-where', `${String(card.sample.chapter ?? '')} · 第 ${String(card.sample.para ?? '')} 段`));
    box.appendChild(sec);
  }

  const ruleRows = styleRuleRows(card);
  if (ruleRows.length) {
    const sec = mk('section', 'style-section style-rules');
    sec.appendChild(mk('h4', 'style-section-title', STYLE_COPY.rulesTitle));
    const ul = mk('ul', 'style-rule-list');
    for (const r of ruleRows) {
      const li = mk('li', 'style-rule');
      const kind = r.symbol === '⊘' ? 'is-ban' : r.symbol === '!' ? 'is-risk' : 'is-boost';
      li.classList.add(kind);
      li.dataset.ruleId = r.id;
      li.dataset.enabled = r.enabled ? 'true' : 'false';
      li.appendChild(mk('span', 'style-rule-sym', r.symbol));
      li.appendChild(mk('span', 'style-rule-text', r.text));
      ul.appendChild(li);
    }
    sec.appendChild(ul);
    box.appendChild(sec);
  }
  return box;
}

function bodyEl(state: StylePanelState): HTMLElement {
  const body = mk('div', 'style-panel-body');
  if (state.layer === 'tune') {
    body.appendChild(mk('p', 'style-note style-tune-note', STYLE_COPY.tuneNote));
    return body;
  }
  if (state.cardStatus === 'loading') {
    body.appendChild(loadingEl());
    return body;
  }
  if (state.cardStatus === 'error') {
    body.appendChild(errorEl(state));
    return body;
  }
  if (isStyleEmpty(state)) {
    body.appendChild(emptyEl(state));
    return body;
  }
  body.appendChild(cardEl(state.card as NonNullable<StylePanelState['card']>));
  return body;
}

/** 把整块面板内容重建进 host（清空再建；state 变了就整体重渲染，避免半新半旧）。 */
export function renderStylePanel(host: HTMLElement, state: StylePanelState): void {
  if (!host) return;
  host.textContent = '';
  const inner = mk('div', 'style-panel-inner');
  inner.setAttribute('role', 'dialog');
  inner.setAttribute('aria-label', STYLE_COPY.title);
  inner.dataset.layer = state.layer;
  inner.appendChild(headEl(state));
  inner.appendChild(bodyEl(state));
  host.appendChild(inner);
}