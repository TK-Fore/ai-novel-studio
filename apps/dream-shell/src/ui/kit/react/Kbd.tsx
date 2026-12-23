/**
 * kit/Kbd（键帽，自建）。全局 <kbd> 样式一份（shell.css），本件不另写皮，
 * 只保证语义标签统一入口。
 */

import type { ReactNode } from 'react';
import { mergeClass } from './class-names';

export interface KbdProps {
  children?: ReactNode;
  className?: string;
}

export function Kbd({ children, className }: KbdProps) {
  return <kbd className={mergeClass('ui-kbd', className)}>{children}</kbd>;
}