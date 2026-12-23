/**
 * F3 导出弹层 · 下载 / 复制两个动作（命令式 .ts，直接读 export-store 快照 + opts-bridge）。
 *
 * 语义逐字照旧 app.js 的两个 click 处理器（F3 从 app.js 整段搬来）：
 *  - 下载：Blob 的 type 按格式（md = text/markdown;charset=utf-8，txt = text/plain;charset=utf-8），
 *    a.download = 文件名 → append/click/remove → revokeObjectURL → toast('已下载 ' + name)；
 *  - 复制：有 navigator.clipboard.writeText 就写并分别 toast「已复制导出文本」/「复制失败，展开…」；
 *    没有该 API 则 toast「这个环境不支持自动复制，展开「看导出的原始文本」手动复制」。
 */
import { toast } from '../feedback/toast-bridge';
import { getOptsSnapshot, parseOptsSnapshot } from '../settings/opts-bridge';
import { baseName, buildExportText, getFormat, getSource } from './export-store';

/** 当前快照的导出文本 + 文件名（下载/复制共用；不缓存，每次现算）。 */
function snapshotExport(): { text: string; name: string; fmt: 'txt' | 'md' } {
  const fmt = getFormat();
  const src = getSource();
  const opts = parseOptsSnapshot(getOptsSnapshot());
  return { text: buildExportText(fmt, src.title, src.paras, opts), name: baseName(src.title, fmt), fmt };
}

export function downloadExport(): void {
  const { text, name, fmt } = snapshotExport();
  const blob = new Blob([text], { type: fmt === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast('已下载 ' + name);
}

export function copyExport(): void {
  const { text } = snapshotExport();
  const nav = typeof navigator === 'undefined' ? null : navigator;
  const clip = nav && nav.clipboard && typeof nav.clipboard.writeText === 'function' ? nav.clipboard : null;
  if (!clip) {
    toast('这个环境不支持自动复制，展开「看导出的原始文本」手动复制');
    return;
  }
  clip.writeText(text).then(
    () => toast('已复制导出文本'),
    () => toast('复制失败，展开「看导出的原始文本」手动复制'),
  );
}