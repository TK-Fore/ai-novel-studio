/**
 * ChoiceCard —— 点选即生效（不再有第二个确认页）。
 * 卡上只留：标题 + 一句画面 + 「选了会写入：」后果预告（人话优先）。
 * 每卡来源微标识去掉，继承提案级抬头（提案抬头说一次来源）。
 */

import type { JSX } from 'react';
import type { ChoiceCard as ChoiceCardType } from '@novel/dream-core';

interface Props {
  card: ChoiceCardType;
  disabled?: boolean;
  onChoose: (choiceId: string) => void;
}

export function ChoiceCard({ card, disabled, onChoose }: Props): JSX.Element {
  return (
    <button
      type="button"
      className={`choice-card ${card.origin === 'template' ? 'choice-template' : 'choice-ai'}`}
      disabled={disabled}
      onClick={() => onChoose(card.id)}
    >
      <span className="choice-title">{card.title}</span>
      <span className="choice-narration">{card.narration}</span>
      <span className="choice-impact">
        <span className="impact-label">选了会写入：</span>
        {card.consequences.map((c, i) => (
          <span className="impact-item" key={i}>{c}</span>
        ))}
      </span>
    </button>
  );
}
