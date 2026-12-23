/**
 * kit/EmptyState（#17 空状态，自建）。
 *
 * 1 行主文 + 1 行说明 + ≤2 动作（动作由 children 给，调用方自律 ≤2）。
 * **不做插画位**：.shelf-empty-art 是唯一存量异常，迁移时删，本件不提供。
 */

import type { ReactNode } from 'react';
import { mergeClass } from './class-names';

export interface EmptyStateProps {
  title: ReactNode;
  desc?: ReactNode;
  /** 动作按钮（≤2 个）。 */
  children?: ReactNode;
  className?: string;
}

export function EmptyState({ title, desc, children, className }: EmptyStateProps) {
  return (
    <div className={mergeClass('ui-empty', className)}>
      <h2>{title}</h2>
      {desc !== undefined ? <p>{desc}</p> : null}
      {children !== undefined ? <div className="ui-empty-acts">{children}</div> : null}
    </div>
  );
}