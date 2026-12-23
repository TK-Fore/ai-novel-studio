/**
 * kit/Button（React 自建展示件，#1 等）。
 *
 * 双跑：类名直接复用手写 kit/button.ts 的 buttonClass（现网 .btn / .btn-ghost /
 * .btn-quiet + is-danger），样式一丝不变；手写件原地不动。
 * 变体只有 3 个，不许 feature 私加。
 */

import type { ButtonHTMLAttributes } from 'react';
import { buttonClass, type ButtonVariant } from '../button';
import { mergeClass } from './class-names';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  /** 危险操作（现网 is-danger 修饰）。 */
  danger?: boolean;
}

export function Button({ variant = 'primary', danger = false, className, type, ...rest }: ButtonProps) {
  return <button {...rest} type={type ?? 'button'} className={mergeClass(buttonClass(variant, danger), className)} />;
}