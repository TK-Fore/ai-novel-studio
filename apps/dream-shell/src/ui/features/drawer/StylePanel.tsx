/**
 * F11 文风卡面板（React 版；旧 continuation/view.ts + bind.ts 命令式 DOM 已删）。
 *
 * - 输入是 continuation/state.ts 的纯状态（StylePanelState）；本组件只排版 + 把点击交回 actions；
 * - #18 进度条走 kit/Meter（role=progressbar / aria-valuenow/min/max / .ui-meter），不再手搓 .style-meter；
 * - S5a：规则卡每条一个 Switch（role=switch，只改草稿 draft，不写盘）；dirty 时出「待生效」条
 *   （--warn 语义）+ 右上「恢复上次」+ 底部「重新写」主色 / 「先不用」；「重新写」由命令层写盘并重开 ghost；
 * - DOM 契约保留：.style-panel / .style-panel-inner[role=dialog] / .style-tabs[role=tablist] /
 *   .style-tab[role=tab][data-style-layer][aria-selected][data-active] /
 *   [data-style-act] close|write|guide|retry|reset|apply|dismiss；
 * - 用户/模型文本一律 React 文本节点（不注入 HTML）。
 */

import { useState } from 'react';
import { Meter, Switch } from '../../kit/react';
import {
  STYLE_COPY,
  isStyleEmpty,
  styleProgress,
  styleReadoutRows,
  styleRuleRows,
  styleTabs,
  type StyleLayer,
  type StylePanelState,
} from '../continuation/state';

export interface StylePanelActions {
  close(): void;
  writeFirst(): void;
  retry(): void;
  switchLayer(layer: StyleLayer): void;
  /** S5a：拨一条规则开关（只改草稿）。 */
  toggleRule(ruleId: string, enabled: boolean): void;
  /** S5a：「重新写」= 落盘草稿 + 关面板 + 以同一 (el, at) 重开续写。 */
  applyDraft(): void;
  /** S5a：「恢复上次」= 草稿回到 applied（不碰正文）。 */
  resetDraft(): void;
  /** S5a：「先不用」= 丢弃草稿并关面板（同 dirty 关闭）。 */
  dismissDraft(): void;
}

function Head({ state, actions }: { state: StylePanelState; actions: StylePanelActions }) {
  const tabs = styleTabs(state);
  return (
    <div className="style-panel-head">
      <span className="style-panel-title">{STYLE_COPY.title}</span>
      <div className="style-tabs" role="tablist" aria-label={STYLE_COPY.title}>
        {tabs.map((t) => (
          <button
            key={t.layer}
            type="button"
            role="tab"
            className={'style-tab' + (t.active ? ' is-active' : '')}
            aria-selected={t.ariaSelected}
            data-style-layer={t.layer}
            data-active={t.active ? 'true' : 'false'}
            onClick={() => actions.switchLayer(t.layer)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {state.dirty ? (
        <button
          type="button"
          className="btn-ghost style-reset-btn"
          data-style-act="reset"
          onClick={() => actions.resetDraft()}
        >
          {STYLE_COPY.resetBtn}
        </button>
      ) : null}
      <button
        type="button"
        className="icon-btn style-panel-close"
        data-style-act="close"
        aria-label="关闭"
        onClick={() => actions.close()}
      >
        ×
      </button>
    </div>
  );
}

function Loading() {
  return (
    <div className="style-loading" role="status">
      <span className="style-spinner" />
      <span className="style-loading-text">{STYLE_COPY.loadingText}</span>
    </div>
  );
}

function ErrorBox({ actions }: { actions: StylePanelActions }) {
  return (
    <div className="style-error" role="alert">
      <span className="style-error-text">{STYLE_COPY.errorText}</span>
      <button type="button" className="btn style-cta" data-style-act="retry" onClick={() => actions.retry()}>
        {STYLE_COPY.errorRetry}
      </button>
    </div>
  );
}

function Empty({ state, actions }: { state: StylePanelState; actions: StylePanelActions }) {
  const [guideOpen, setGuideOpen] = useState(false);
  const prog = styleProgress(state);
  return (
    <div className="style-empty">
      <div className="style-empty-title">{STYLE_COPY.emptyTitle}</div>
      <p className="style-empty-body">{STYLE_COPY.emptyBody}</p>
      <div className="style-meter-wrap">
        <span className="style-meter-text">{prog.text}</span>
        <Meter value={prog.n} max={prog.total} label="已攒文风卡" />
      </div>
      <div className="style-empty-acts">
        <button type="button" className="btn style-cta" data-style-act="write" onClick={() => actions.writeFirst()}>
          {STYLE_COPY.ctaWrite}
        </button>
        <button
          type="button"
          className="btn-ghost style-cta-quiet"
          data-style-act="guide"
          aria-expanded={guideOpen ? 'true' : 'false'}
          onClick={() => setGuideOpen((v) => !v)}
        >
          {STYLE_COPY.ctaGuide}
        </button>
      </div>
      <div className="style-guide" hidden={!guideOpen}>
        {STYLE_COPY.guideLines.map((line, i) => (
          <div key={i} className="style-guide-line">
            {line}
          </div>
        ))}
      </div>
    </div>
  );
}

function Card({ state, actions }: { state: StylePanelState; actions: StylePanelActions }) {
  const card = state.card;
  if (!card) return null;
  const rows = styleReadoutRows(card);
  const contrast = Array.isArray(card.contrast) ? card.contrast : [];
  const ruleRows = styleRuleRows(card, state.draft);
  const applying = state.status === 'applying';
  return (
    <div className="style-card">
      <p className="style-card-line">{STYLE_COPY.cardLine(card.paraCount, card.choiceCount)}</p>
      <p className="style-note style-honest">{STYLE_COPY.readOnlyNote}</p>
      {rows.length ? (
        <section className="style-section style-readout">
          <h4 className="style-section-title">{STYLE_COPY.readoutTitle}</h4>
          {rows.map((r, i) => (
            <div key={i} className="style-readout-row">
              <span className="style-readout-label">{r.label}</span>
              <span className="style-readout-value">{r.value}</span>
            </div>
          ))}
        </section>
      ) : null}
      {contrast.length ? (
        <section className="style-section style-contrast">
          <h4 className="style-section-title">{STYLE_COPY.contrastTitle}</h4>
          {contrast.map((item, i) => (
            <div key={i} className="style-contrast-row">
              <span className="style-contrast-metric">{String(item.metric ?? '')}</span>
              <span className="style-contrast-pair">
                <b className="style-contrast-mine">{`你 ${String(item.mine ?? '')}`}</b>
                <span className="style-contrast-vs"> / </span>
                <span className="style-contrast-ai">{`AI ${String(item.ai ?? '')}`}</span>
              </span>
              {item.hint ? <span className="style-contrast-hint">{String(item.hint)}</span> : null}
            </div>
          ))}
        </section>
      ) : null}
      {card.sample ? (
        <section className="style-section style-sample">
          <h4 className="style-section-title">{STYLE_COPY.sampleTitle}</h4>
          <p className="style-sample-text">{String(card.sample.text ?? '')}</p>
          <span className="style-sample-where">{`${String(card.sample.chapter ?? '')} · 第 ${String(card.sample.para ?? '')} 段`}</span>
        </section>
      ) : null}
      {ruleRows.length ? (
        <section className="style-section style-rules">
          <h4 className="style-section-title style-rules-head">
            <span>{STYLE_COPY.rulesTitle}</span>
            <span className="style-rules-count">{STYLE_COPY.ruleCount(ruleRows.length)}</span>
          </h4>
          <ul className="style-rule-list">
            {ruleRows.map((r) => (
              <li
                key={r.id}
                className={'style-rule ' + (r.symbol === '⊘' ? 'is-ban' : r.symbol === '!' ? 'is-risk' : 'is-boost')}
                data-rule-id={r.id}
                data-enabled={r.enabled ? 'true' : 'false'}
              >
                <span className="style-rule-sym">{r.symbol}</span>
                <span className="style-rule-text">{r.text}</span>
                <Switch.Root
                  className="style-rule-switch"
                  checked={r.enabled}
                  disabled={applying}
                  aria-label={STYLE_COPY.ruleSwitchLabel(r.text)}
                  onCheckedChange={(checked: boolean) => actions.toggleRule(r.id, checked)}
                >
                  <Switch.Thumb />
                </Switch.Root>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="style-panel-foot">
        {state.dirty ? (
          <div className="style-pending" role="status" data-style-pending="true">
            <span className="style-pending-badge">{STYLE_COPY.pendingLabel}</span>
            <span className="style-pending-text">{STYLE_COPY.pendingHint}</span>
          </div>
        ) : null}
        {applying ? <p className="style-note style-applying">{STYLE_COPY.applyingText}</p> : null}
        <div className="style-panel-acts">
          <button
            type="button"
            className={'btn style-apply-btn' + (state.dirty ? ' is-primary' : ' is-quiet')}
            data-style-act="apply"
            data-pending={state.dirty ? 'true' : 'false'}
            disabled={applying}
            onClick={() => actions.applyDraft()}
          >
            {STYLE_COPY.applyBtn}
          </button>
          {state.dirty ? (
            <button
              type="button"
              className="btn-ghost style-dismiss-btn"
              data-style-act="dismiss"
              disabled={applying}
              onClick={() => actions.dismissDraft()}
            >
              {STYLE_COPY.dismissBtn}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function StylePanel({ state, actions }: { state: StylePanelState; actions: StylePanelActions }) {
  let body;
  if (state.layer === 'tune') {
    body = <p className="style-note style-tune-note">{STYLE_COPY.tuneNote}</p>;
  } else if (state.cardStatus === 'loading') {
    body = <Loading />;
  } else if (state.cardStatus === 'error') {
    body = <ErrorBox actions={actions} />;
  } else if (isStyleEmpty(state)) {
    body = <Empty state={state} actions={actions} />;
  } else {
    body = <Card state={state} actions={actions} />;
  }
  return (
    <div className="style-panel" id="stylePanel">
      <div
        className="style-panel-inner"
        role="dialog"
        aria-label={STYLE_COPY.title}
        data-layer={state.layer}
      >
        <Head state={state} actions={actions} />
        <div className="style-panel-body">{body}</div>
      </div>
    </div>
  );
}
