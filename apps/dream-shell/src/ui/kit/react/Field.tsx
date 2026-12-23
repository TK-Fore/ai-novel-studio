/**
 * kit/Field（#16 输入框，自建样式件）。
 *
 * label 必备（可视觉隐藏 sr-only）；手机 16px 防 iOS 聚焦放大（kit.css）；
 * aria-invalid 由 invalid 给。#msPicker 那类原生 <select> 够用就不上原语，
 * 不在本件范围。className 落在行容器上；input 固定 .ms-input + .ui-input。
 */

import { useId, type InputHTMLAttributes } from 'react';
import { mergeClass } from './class-names';

export interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  /** 视觉隐藏 label（仍读屏可读）。 */
  hideLabel?: boolean;
  invalid?: boolean;
}

export function Field({ label, hideLabel = false, invalid = false, id, className, ...rest }: FieldProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <div className={mergeClass('ui-field', className)}>
      <label className={hideLabel ? 'ui-field-label sr-only' : 'ui-field-label'} htmlFor={inputId}>
        {label}
      </label>
      <input {...rest} id={inputId} className="ms-input ui-input" aria-invalid={invalid || undefined} />
    </div>
  );
}