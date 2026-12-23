/**
 * 冲突卡（极简） —— 只留「发生了什么 + 怎么改」。
 * 标题引导句 + 一行人话 message + 裁决按钮；code / evidence 收进「详情」折叠。
 * 红是唯一表示硬冲突的强色，但仍带 ⛔ 图标与文字，不靠颜色单独表达。
 */

import type { JSX } from 'react';
import { useEffect, useRef } from 'react';
import type { HardConflict, ResolutionOption } from '@novel/contracts';

export const OPTION_LABEL: Record<ResolutionOption['kind'], string> = {
  change_time: '改时间',
  change_location: '改地点',
  change_state: '改状态',
  parallel_world: '标为平行世界',
};

interface Props {
  conflicts: HardConflict[];
  onResolve: (kind: ResolutionOption['kind']) => void;
  onAbandon: () => void;
}

export function ConflictCard({ conflicts, onResolve, onAbandon }: Props): JSX.Element {
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titleRef.current?.focus();
  }, [conflicts]);

  return (
    <section className="conflict-card" role="alert" aria-labelledby="conflict-title">
      <h2 id="conflict-title" tabIndex={-1} ref={titleRef} className="conflict-title">
        <span aria-hidden="true">⛔</span> 这一步和已经写下的事对不上，选一种改法就能继续。
      </h2>
      {conflicts.map((c, i) => (
        <div className="conflict-item" key={i}>
          <p className="conflict-message">{c.message}</p>
          <div className="conflict-options">
            {c.resolutionOptions.map((o) => (
              <button type="button" key={o.kind} onClick={() => onResolve(o.kind)}>
                {o.label || OPTION_LABEL[o.kind]}
              </button>
            ))}
          </div>
          <details className="conflict-details">
            <summary>详情</summary>
            <div className="conflict-detail-body">
              <div>冲突码：{c.code}</div>
              <div>
                定位：{c.evidence.entityId ?? '-'}
                {c.evidence.attribute ? `.${c.evidence.attribute}` : ''} · 事件 [{c.evidence.eventIds.join(', ')}]
              </div>
            </div>
          </details>
        </div>
      ))}
      <button type="button" className="link conflict-abandon" onClick={onAbandon}>
        放弃这次选择
      </button>
    </section>
  );
}
