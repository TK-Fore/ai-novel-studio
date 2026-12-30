/** 设置弹窗 · 当前模型段（模型下拉 #msPicker + 手填 #msModelId + 状态行 #msStatus）。 */
import { useSyncExternalStore } from 'react';
import { Field } from '../../kit/react';
import {
  commitModelId,
  getModelSettingsSnapshot,
  pickModelValue,
  setModelDraft,
  subscribeModelSettings,
} from './model-store';

export function CurrentModelSection() {
  const snap = useSyncExternalStore(subscribeModelSettings, getModelSettingsSnapshot);
  const picker = snap.picker;
  const manual = picker.manualProvider;
  const focusModelId = (): void => {
    window.setTimeout(() => {
      const el = document.getElementById('msModelId') as HTMLInputElement | null;
      if (el) el.focus();
    }, 0);
  };
  return (
    <section className="set-section" aria-labelledby="msCurrentTitle">
      <h3 id="msCurrentTitle">当前模型</h3>
      <div className="ms-field">
        <label className="ms-label" htmlFor="msPicker">
          模型
        </label>
        <select
          id="msPicker"
          className="ms-input"
          value={picker.currentValue}
          onChange={(e) => {
            const r = pickModelValue(e.target.value);
            if (r.focusModelId) focusModelId();
          }}
        >
          {picker.topOptions.map((o) => (
            <option key={o.value} value={o.value} disabled={o.kind === 'invalid'}>
              {o.label}
            </option>
          ))}
          {picker.groups.map((g) => (
            <optgroup key={g.providerId} label={g.label}>
              {g.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      <div className="ms-field" id="msManualField" hidden={!manual}>
        <div className="ms-field-col">
          <Field
            id="msModelId"
            label="模型 ID"
            list="msModelList"
            placeholder="模型 ID（可从目录选，也可直接输入）"
            autoComplete="off"
            spellCheck={false}
            value={snap.modelDraft}
            onChange={(e) => setModelDraft(e.target.value)}
            onBlur={() => commitModelId()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitModelId();
              }
            }}
          />
        </div>
        <datalist id="msModelList">
          {snap.manualModels.map((m) => (
            <option key={m.id} value={m.id} label={m.label} />
          ))}
        </datalist>
        <p className="ms-hint">目录外的模型 ID 也可以直接输入并发送；上方「模型」下拉已列出全部提供商的所有模型。</p>
      </div>
      <p className={'ms-status' + (snap.statusClass ? ' ' + snap.statusClass : '')} id="msStatus" role="status">
        {snap.statusText}
      </p>
    </section>
  );
}
