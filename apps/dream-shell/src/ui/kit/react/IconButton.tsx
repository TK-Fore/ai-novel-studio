/**
 * kit/IconButton（React 自建展示件）：纯图标按钮，无障碍名**必填**。
 * 双跑：沿用现网 .icon-btn 皮；变体默认 quiet（透明底）。
 */

import { Button, type ButtonProps } from './Button';
import { mergeClass } from './class-names';

export interface IconButtonProps extends ButtonProps {
  /** 纯图标按钮必须给无障碍名。 */
  ariaLabel: string;
}

export function IconButton({ ariaLabel, variant = 'quiet', className, ...rest }: IconButtonProps) {
  return <Button {...rest} variant={variant} className={mergeClass('icon-btn', className)} aria-label={ariaLabel} />;
}