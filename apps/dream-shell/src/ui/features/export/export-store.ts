/**
 * F3 导出弹层 · 状态桥 + 纯逻辑（命令式 .ts，非 JSX —— 静态断言可用 blankComments 读文本）。
 *
 * 搬的是 app.js 导出段里那三坨（旧 renderExport / exportParas / buildExportText）：
 *  1) 格式（txt | md）：`getFormat / setFormat / subscribeFormat`，快照是原始值（string），
 *     值不变不通知 —— 直接喂给 useSyncExternalStore；
 *  2) 源快照：`setExportSource({ title, paras })` —— **paras 是 skipEmpty 过滤之前**的
 *     段落数组（空段归一为 ''，与旧 allParas 口径逐字一致）；app.js 每次 openExport 推一份；
 *  3) 派生：`previewOf(fmt, src, opts)` 一口气算旧 renderExport 的所有产物（段落数组、
 *     文件名、sheetMeta、原文、warnMd、下载文案、exMeta）—— 文案**逐字等价**，别顺手润色。
 *
 * 排版三开关（indent / blank / skipEmpty）不在这里立真源：权威仍是 app.js 的
 * state.exportOpts，由 opts-bridge.ts 接同一个对象引用 + 三位快照；这里只把 opts 当参数收。
 */
import type { ExportOpts } from '../settings/opts-bridge';

export type ExportFormat = 'txt' | 'md';

export interface ExportSource {
  title: string;
  /** skipEmpty 过滤**之前**的段落：trim 后为空的段归一成 ''（空段）。 */
  paras: string[];
}

/** 缩进用的两个全角空格（导出文本与 Markdown 标题前的固定前缀）。 */
export const INDENT = '\u3000\u3000';
/** 预览空态文案（旧 renderExport 逐字）。 */
export const EMPTY_TEXT = '正文还是空的，先在左边写两句。';
/** Markdown 关掉「段间空行」时的黄条文案（旧 renderExport 逐字）。 */
export const WARN_MD = 'Markdown 靠空行分段：关掉「段间空行」后，预览里两段会连成一段，导出到 Markdown 渲染器里也会如此。';

/* ================= 格式 ================= */

let format: ExportFormat = 'txt';
const fmtListeners = new Set<() => void>();

export function getFormat(): ExportFormat {
  return format;
}

/** 只认 txt / md；同值不通知（useSyncExternalStore 的快照稳定契约）。 */
export function setFormat(next: ExportFormat): void {
  if (next !== 'txt' && next !== 'md') return;
  if (next === format) return;
  format = next;
  for (const l of [...fmtListeners]) l();
}

export function subscribeFormat(listener: () => void): () => void {
  fmtListeners.add(listener);
  return () => {
    fmtListeners.delete(listener);
  };
}

/* ================= 源快照 ================= */

let source: ExportSource = { title: '', paras: [] };
const srcListeners = new Set<() => void>();

/** 返回的引用只在 setExportSource 真有变化时换（useSyncExternalStore 比对用）。 */
export function getSource(): ExportSource {
  return source;
}

function sameSource(a: ExportSource, b: ExportSource): boolean {
  if (a === b) return true;
  if (a.title !== b.title) return false;
  if (a.paras.length !== b.paras.length) return false;
  for (let i = 0; i < a.paras.length; i++) {
    if (a.paras[i] !== b.paras[i]) return false;
  }
  return true;
}

export function setExportSource(next: ExportSource): void {
  if (sameSource(source, next)) return;
  source = { title: next.title, paras: next.paras.slice() };
  for (const l of [...srcListeners]) l();
}

export function subscribeSource(listener: () => void): () => void {
  srcListeners.add(listener);
  return () => {
    srcListeners.delete(listener);
  };
}

/* ================= 纯逻辑（旧 app.js 逐字搬） ================= */

/** skipEmpty 过滤：旧 exportParas 的语义（空串 '' 才算空段）。 */
export function exportParas(paras: string[], o: ExportOpts): string[] {
  return o.skipEmpty ? paras.filter((t) => t !== '') : paras.slice();
}

/** 文件基名：缺标题回落「未命名」，按格式给后缀。 */
export function baseName(title: string, fmt: ExportFormat): string {
  return ((title || '').trim() || '未命名') + (fmt === 'md' ? '.md' : '.txt');
}

/** Markdown 一级标题（预览 md-h 与导出文本共用同一句）。 */
export function mdHeading(title: string): string {
  return '# ' + ((title || '').trim() || '未命名');
}

/**
 * 导出正文（旧 buildExportText 逐字）：
 *  - 缩进只加在非空段前（空段保持空行）；
 *  - 段间分隔：blank ? '\n\n' : '\n'；
 *  - md 前置 `# 标题\n\n`，结尾补一个 '\n'；txt 直接 body + '\n'。
 */
export function buildExportText(fmt: ExportFormat, title: string, paras: string[], o: ExportOpts): string {
  const ps = exportParas(paras, o);
  const body = ps.map((p) => (o.indent && p !== '' ? INDENT : '') + p).join(o.blank ? '\n\n' : '\n');
  if (fmt === 'md') return mdHeading(title) + '\n\n' + body + '\n';
  return body + '\n';
}

export interface ExportPreview {
  /** 过滤后的段落（预览与文本共用）。 */
  ps: string[];
  /** 源里空段个数（sheetMeta 括号里的数字、以及「有没有空段」的判据）。 */
  emptyN: number;
  /** 过滤后一段不剩 → 预览出空态文案。 */
  empty: boolean;
  /** 文件名（exFileName / 下载名 / exMeta 后缀）。 */
  base: string;
  /** 「3 段 · 缩进开 · 空行开 · 空段忽略（1）」。 */
  sheetMeta: string;
  /** 「看导出的原始文本」里的原文。 */
  raw: string;
  /** Markdown 且关了段间空行 → 出黄条。 */
  warnMd: boolean;
  /** 下载按钮文案。 */
  downloadLabel: string;
  /** 底栏 meta。 */
  meta: string;
}

/** 旧 renderExport 的全部派生值，一次算完（React 直接渲染，不再有命令式 DOM 写）。 */
export function previewOf(fmt: ExportFormat, src: ExportSource, o: ExportOpts): ExportPreview {
  const emptyN = src.paras.filter((t) => t === '').length;
  const ps = exportParas(src.paras, o);
  const base = baseName(src.title, fmt);
  return {
    ps,
    emptyN,
    empty: ps.length === 0,
    base,
    sheetMeta:
      ps.length +
      ' 段 · 缩进' +
      (o.indent ? '开' : '关') +
      ' · 空行' +
      (o.blank ? '开' : '关') +
      ' · 空段' +
      (o.skipEmpty ? '忽略' : '保留') +
      (emptyN ? '（' + emptyN + '）' : ''),
    raw: buildExportText(fmt, src.title, src.paras, o),
    warnMd: fmt === 'md' && !o.blank,
    downloadLabel: fmt === 'md' ? '下载 MD' : '下载 TXT',
    meta: '导出的内容就是上面预览 · ' + base,
  };
}
