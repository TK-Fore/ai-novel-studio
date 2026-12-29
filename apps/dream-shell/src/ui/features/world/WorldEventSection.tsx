/**
 * 设置弹窗 ·「世界设定」段（最小录入入口；2026-12-29 拍板的数据源落地）。
 *
 * 形态：只吃 `WorldUiSnapshot` 快照、发 `actions.addEvent(draft)` / `actions.refresh()`（回注 commands/world.ts）；
 * 不碰存储 / 不 import shell。挂在设置弹窗（`settings` 层）里 → **不新增 Esc 层**（不碰 LAYER_PRIORITY 13 层）。
 *
 * 表单 6 个字段 = 实体 ID / 实体类型 / 属性 / 值 / 故事时间 tick / 事件类型；
 * 提交后命令层依次 buildProposedEvent → normalizeWorldEvent → WorldEventRepo.append → 刷新快照。
 */
import { useState, useSyncExternalStore } from 'react';
import type { WorldEventDraft } from '@novel/usecase';
import { ENTITY_TYPES, WORLD_EVENT_TYPES } from '@novel/usecase';
import { Field } from '../../kit/react';
import { getWorldUi, subscribeWorldUi, type WorldCounts } from './world-store';

export type { WorldEventDraft };

export interface WorldSectionActions {
  addEvent(draft: WorldEventDraft): Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string };
  refresh?(): void;
}

const ENTITY_LABELS: Record<string, string> = {
  character: '人物',
  item: '物品',
  location: '地点',
  faction: '势力',
  plot: '情节',
  rule: '规则',
};

const COUNT_ROWS: ReadonlyArray<{ key: keyof WorldCounts; label: string }> = [
  { key: 'characters', label: '人物' },
  { key: 'items', label: '物品' },
  { key: 'locations', label: '地点' },
  { key: 'factions', label: '势力' },
  { key: 'plots', label: '情节' },
  { key: 'rules', label: '规则' },
];

const EMPTY_DRAFT: WorldEventDraft = {
  entityId: '',
  entityType: 'character',
  attribute: '',
  value: '',
  storyTime: '0',
  type: 'state_set',
};

export function WorldEventSection({ actions }: { actions: WorldSectionActions }) {
  const snap = useSyncExternalStore(subscribeWorldUi, getWorldUi);
  const [draft, setDraft] = useState<WorldEventDraft>(EMPTY_DRAFT);
  const [err, setErr] = useState('');

  const patch = (key: keyof WorldEventDraft, value: string): void => {
    setErr('');
    setDraft((d) => ({ ...d, [key]: value }));
  };

  const onSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setErr('');
    const r = await actions.addEvent(draft);
    if (!r.ok) {
      setErr(r.message ?? '保存失败');
      return;
    }
    setDraft((d) => ({ ...d, entityId: '', attribute: '', value: '' }));
  };

  const recent = snap.events.slice(-5).reverse();

  return (
    <section className="set-section" aria-labelledby="worldTitle" id="worldEventSection">
      <div className="ms-sec-head">
        <h3 id="worldTitle">世界设定</h3>
        <span className="ms-count" id="worldEventCount">
          {snap.events.length} 条事件 · 此刻 tick {snap.tick}
        </span>
      </div>
      <p className="ms-hint">
        录入一条「世界事件」（谁 的 什么属性 在 哪个时刻 是什么值），快照就从这些事件里算出来：当前书「
        {snap.scope.projectId || 'local'}」的分支 {snap.scope.branchId} / 时间线 {snap.scope.timelineId}。
      </p>

      <form className="ms-form" id="worldEventForm" onSubmit={(e) => void onSubmit(e)}>
        <div className="ms-form-grid">
          <div className="ms-field">
            <Field
              id="weEntityId"
              name="entityId"
              label="实体 ID"
              placeholder="linche"
              autoComplete="off"
              value={draft.entityId}
              onChange={(e) => patch('entityId', e.target.value)}
            />
          </div>
          <div className="ms-field">
            <label className="ms-label" htmlFor="weEntityType">
              实体类型
            </label>
            <select
              id="weEntityType"
              name="entityType"
              className="ms-input"
              value={draft.entityType}
              onChange={(e) => patch('entityType', e.target.value)}
            >
              {ENTITY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ENTITY_LABELS[t] ?? t}（{t}）
                </option>
              ))}
            </select>
          </div>
          <div className="ms-field">
            <Field
              id="weAttribute"
              name="attribute"
              label="属性"
              placeholder="name / alive / owner / rel.linche"
              autoComplete="off"
              value={draft.attribute}
              onChange={(e) => patch('attribute', e.target.value)}
            />
          </div>
          <div className="ms-field">
            <Field
              id="weValue"
              name="value"
              label="值"
              placeholder="林澈"
              autoComplete="off"
              value={draft.value}
              onChange={(e) => patch('value', e.target.value)}
            />
          </div>
          <div className="ms-field">
            <Field
              id="weStoryTime"
              name="storyTime"
              label="故事时间 tick"
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              value={String(draft.storyTime)}
              onChange={(e) => patch('storyTime', e.target.value)}
            />
          </div>
          <div className="ms-field">
            <label className="ms-label" htmlFor="weType">
              事件类型
            </label>
            <select id="weType" name="type" className="ms-input" value={draft.type} onChange={(e) => patch('type', e.target.value)}>
              {WORLD_EVENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p className="ms-err" id="worldEventErr" role="alert" hidden={!err && !snap.error}>
          {err || snap.error}
        </p>
        <div className="ms-form-actions">
          <button type="submit" className="ms-btn is-primary" id="weSubmit">
            保存这条事件
          </button>
          {actions.refresh ? (
            <button type="button" className="ms-btn" id="weRefresh" onClick={() => actions.refresh?.()}>
              刷新
            </button>
          ) : null}
        </div>
      </form>

      <div className="ms-sec-head" style={{ marginTop: 12 }}>
        <h4 style={{ margin: 0, fontSize: 11.5, fontWeight: 600, color: 'var(--ink-soft)' }}>此刻快照（按实体去重）</h4>
      </div>
      <ul className="ms-provider-list" id="worldCounts">
        {COUNT_ROWS.map((r) => (
          <li key={r.key} data-count-key={r.key}>
            <span>{r.label}</span>
            <span className="ms-count">{snap.counts[r.key]}</span>
          </li>
        ))}
      </ul>

      <div className="ms-sec-head" style={{ marginTop: 12 }}>
        <h4 style={{ margin: 0, fontSize: 11.5, fontWeight: 600, color: 'var(--ink-soft)' }}>最近事件</h4>
      </div>
      <ul className="ms-provider-list" id="worldEventList">
        {recent.length === 0 ? (
          <li className="ms-empty">还没有世界事件。录入第一条（例如 人物 linche 的 name = 林澈 @ tick 1）。</li>
        ) : (
          recent.map((e) => (
            <li key={e.id} data-event-id={e.id}>
              <span>
                tick {e.storyTime} · {e.entityType}:{e.entityId}.{e.attribute} = {typeof e.value === 'string' ? e.value : JSON.stringify(e.value)}
              </span>
              <span className="ms-count">{e.type}</span>
            </li>
          ))
        )}
      </ul>
    </section>
  );
}
