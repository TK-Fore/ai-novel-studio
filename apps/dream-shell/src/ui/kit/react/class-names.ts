/**
 * className 合并：Base UI 的 className 收 string 或 (state) => string | undefined，
 * 薄封装要在**不丢 state 回调**的前提下把 kit 基类拼进去。
 *
 * 两个重载：
 *  - 纯字符串进 → 字符串出（给普通 HTML 元素：button/div/kbd 的 className 只收 string）；
 *  - Base UI 形态进 → 同形态出（回调保留，返回值容许 undefined）。
 */

export type ClassNameProp<S> = string | ((state: S) => string | undefined);

export function mergeClass(base: string, className?: string): string;
export function mergeClass<S>(base: string, className?: ClassNameProp<S>): ClassNameProp<S>;
export function mergeClass<S = unknown>(base: string, className?: ClassNameProp<S>): ClassNameProp<S> {
  if (className === undefined) return base;
  if (typeof className === 'function') {
    return (state: S) => `${base} ${className(state) ?? ''}`.trim();
  }
  return `${base} ${className}`.trim();
}