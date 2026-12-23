/**
 * 世界事实 —— 默认收起为一行摘要，点开可查六组完整事实（snapshotAt(T)）。
 * 底线：折叠不等于藏起来——摘要行始终可见；展开即全量可查。
 */

import type { JSX } from 'react';
import { useState } from 'react';
import type { EntityState, WorldSnapshotAt } from '@novel/contracts';
import { describeStates } from '@novel/dream-core';

interface Props {
  snapshot: WorldSnapshotAt;
  /** 已写入世界的事件数（append-only 计数） */
  count: number;
}

const GROUPS: Array<[string, keyof WorldSnapshotAt]> = [
  ['角色', 'characters'],
  ['物品', 'items'],
  ['地点', 'locations'],
  ['势力', 'factions'],
  ['规则', 'rules'],
  ['剧情', 'activePlots'],
];

export function WorldFacts({ snapshot, count }: Props): JSX.Element {
  const [open, setOpen] = useState(false);
  const states = (key: keyof WorldSnapshotAt): EntityState[] => snapshot[key] as EntityState[];
  const empty = GROUPS.every(([, key]) => states(key).length === 0);

  return (
    <section className={`world-facts ${open ? 'open' : ''}`}>
      <button
        type="button"
        className="facts-summary"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">◆</span> 世界事实 · {count > 0 ? `已写下 ${count} 件事` : '目前还没写下任何事'}{' '}
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="facts-body">
          {GROUPS.map(([label, key]) => {
            const list = states(key);
            if (list.length === 0) return null;
            return (
              <div className="fact-group" key={key}>
                <span className="fact-label">{label}</span>
                <span className="fact-value">{describeStates(list)}</span>
              </div>
            );
          })}
          {empty && <p className="facts-empty">目前还没有已落库事实。</p>}
        </div>
      )}
    </section>
  );
}
