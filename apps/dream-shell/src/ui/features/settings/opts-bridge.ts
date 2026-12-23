/**
 * F2 导出排版开关桥（命令式岛，.ts 非 JSX）。
 *
 * `state.exportOpts` 的权威 F2 仍留 app.js（导出文案 / 持久化 / 书架快照都在用），
 * 本桥只做三件事：
 *  1) 让 React 的 3 个 SwitchRow（设置面板）读写同一个对象（不再有第二份状态）；
 *  2) 变更后回调 app.js 的刷新链（updateStatusBar）；
 *  3) 给 useSyncExternalStore 一个**稳定的原始值快照**（三位 0/1 串，不是新对象）。
 *
 * F3 起导出面板的 3 个开关也是 React 的 SwitchRow（走本桥的 setExportOpt），
 * 全仓库已没有命令式 `.switch` 写这个对象；refreshExportOpts 只为兼容保留。
 */
export type ExportOpts = { indent: boolean; blank: boolean; skipEmpty: boolean };
export type ExportOptKey = keyof ExportOpts;

let opts: ExportOpts = { indent: true, blank: true, skipEmpty: true };
let onChanged: (() => void) | null = null;
const listeners = new Set<() => void>();

function snapshotOf(o: ExportOpts): string {
  return `${o.indent ? 1 : 0}${o.blank ? 1 : 0}${o.skipEmpty ? 1 : 0}`;
}

let snap = snapshotOf(opts);

function notify(): void {
  const next = snapshotOf(opts);
  if (next !== snap) snap = next;
  listeners.forEach((l) => l());
}

/** app.js 启动时调：把 state.exportOpts 的对象引用接进来（同一对象，不是拷贝）。 */
export function bindExportOpts(target: ExportOpts, changed?: (() => void) | null): void {
  opts = target;
  onChanged = changed ?? null;
  notify();
}

/** 读快照（getSnapshot）：返回三位串，值不变时保持同一个原始值。 */
export function getOptsSnapshot(): string {
  return snap;
}

export function subscribeOpts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 解析快照 → 三个布尔。 */
export function parseOptsSnapshot(s: string): ExportOpts {
  return { indent: s[0] === '1', blank: s[1] === '1', skipEmpty: s[2] === '1' };
}

/** React 侧写：改同一个对象 → 通知 React 订阅者 → 回调 app.js 的刷新链。 */
export function setExportOpt(key: ExportOptKey, value: boolean): void {
  if (opts[key] === value) return;
  opts[key] = value;
  notify();
  onChanged?.();
}

/**
 * 给「绕过 setExportOpt 直接改同一对象」的命令式代码留的口子：
 * 重算快照并在变了时通知 React 订阅者 —— 否则 6 个 SwitchRow 会显示旧值。
 * F3 起已无调用方（导出面板也走 setExportOpt），保留供后续迁移兜底。
 */
export function refreshExportOpts(): void {
  notify();
}
