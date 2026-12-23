/**
 * F4 错误日志 · 「复制全部」动作（命令式 .ts，直接读传入文本 + 走 toast 桥）。
 *
 * 逐字照旧 app.js 的 logCopyBtn click 处理器：
 *  - 文本为空 → 什么都不做（旧 `if (!text) return;`）；
 *  - 有 navigator.clipboard.writeText → 写并分别 toast「已复制错误日志」/「复制失败，请手动选择文本」；
 *  - 没有该 API → 直接 toast「复制失败，请手动选择文本」。
 *
 * 文本自身（getErrorLogText）与「清空」的确认 sheet 仍留在 app.js —— 这里是纯动作，便于 jsdom 测 3 路文案。
 */
import { toast } from '../feedback/toast-bridge';

/** 返回是否真的尝试了复制（空文本返回 false）。 */
export function copyLogText(text: string): boolean {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(
      () => {
        toast('已复制错误日志');
      },
      () => {
        toast('复制失败，请手动选择文本');
      },
    );
    return true;
  }
  toast('复制失败，请手动选择文本');
  return true;
}