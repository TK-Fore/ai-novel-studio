/**
 * F2 正文字号桥（命令式岛，.ts 非 JSX）。
 *
 * 从 app.js「正文字号快捷调节」整段搬来（A− / A+ / 点数值恢复默认），语义逐条保住：
 *  - FS_MIN 12 / FS_MAX 28 / FS_STEP 0.5 / FS_DEFAULT 17.5；
 *  - `editorFs === null` = 「没手动设过」→ 当前值读 `getComputedStyle(prose).fontSize`
 *    （这就是 `--editor-fs` 不写时的回落语义；读不到有限数才用 FS_DEFAULT）；
 *  - 写过 `--editor-fs` 就是显式值；恢复默认 = 去掉该变量 + 删 localStorage 键；
 *  - 记忆键只认 STORAGE_KEYS.editorFontSize；写值按 0.5 步长取整、按 1 位小数格式化。
 *
 * React 侧（FsControls）用 useSyncExternalStore 读 getFsSnapshot()；命令式侧
 * （app.js 的 resize / boot / 手机动作表）照旧调 applyFs / currentFs / cycleFsPreset。
 */
import { STORAGE_KEYS } from '../../services/persist';
import { toast } from '../feedback/toast-bridge';

export const FS_MIN = 12;
export const FS_MAX = 28;
export const FS_STEP = 0.5;
export const FS_DEFAULT = 17.5;
/** 手机「字号」动作循环的档位（与旧 cycleFsPreset 的 presets 逐字一致）。 */
export const FS_PRESETS: readonly number[] = [15, 16.5, 17.5, 19, 21, 23];

let editorFs: number | null = null;
let proseEl: HTMLElement | null = null;

/** 正文容器：字号「没手动设过」时从它的 computed font-size 读当前值（app.js 启动时注入）。 */
export function setFsProse(el: HTMLElement | null): void {
  proseEl = el;
}

function prose(): HTMLElement | null {
  return proseEl ?? (typeof document === 'undefined' ? null : document.getElementById('prose'));
}

export function formatFs(v: number): string {
  return String(Math.round(v * 10) / 10);
}

/** 当前字号：显式值优先，否则读正文的 computed font-size，再不行回落 FS_DEFAULT。 */
export function currentFs(): number {
  if (editorFs !== null) return editorFs;
  const el = prose();
  if (typeof getComputedStyle === 'function' && el) {
    const raw = parseFloat(getComputedStyle(el).fontSize);
    return isFinite(raw) ? Math.round(raw * 10) / 10 : FS_DEFAULT;
  }
  return FS_DEFAULT;
}

export interface FsSnapshot {
  /** 显示在 A− / A+ 之间的数值文本（1 位小数）。 */
  value: string;
  canDec: boolean;
  canInc: boolean;
}

let snap: FsSnapshot = { value: formatFs(FS_DEFAULT), canDec: true, canInc: true };
const listeners = new Set<() => void>();

/** React 的 getSnapshot：只有值变化时才换引用（useSyncExternalStore 要求稳定）。 */
export function getFsSnapshot(): FsSnapshot {
  return snap;
}

export function subscribeFs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 把当前字号落到 DOM（--editor-fs）与快照（按钮文案 / disabled 边界）。 */
export function applyFs(): void {
  if (typeof document !== 'undefined') {
    if (editorFs !== null) document.documentElement.style.setProperty('--editor-fs', formatFs(editorFs) + 'px');
    else document.documentElement.style.removeProperty('--editor-fs');
  }
  const cur = currentFs();
  const next: FsSnapshot = {
    value: formatFs(cur),
    canDec: !(editorFs !== null && editorFs <= FS_MIN),
    canInc: !(editorFs !== null && editorFs >= FS_MAX),
  };
  if (next.value !== snap.value || next.canDec !== snap.canDec || next.canInc !== snap.canInc) {
    snap = next;
  }
  listeners.forEach((l) => l());
}

/** 启动时调一次：读回 localStorage 的字号（clamp 到 0.5 步长）并 apply。 */
export function initFs(): void {
  editorFs = null;
  try {
    const saved = parseFloat(localStorage.getItem(STORAGE_KEYS.editorFontSize) || '');
    if (isFinite(saved) && saved >= FS_MIN && saved <= FS_MAX) editorFs = Math.round(saved * 2) / 2;
  } catch {
    /* 读不到 → 继续用 null（跟随 computed font-size） */
  }
  applyFs();
}

/** 设字号：夹到 [FS_MIN, FS_MAX] 并吸到 0.5 步长，写 localStorage 后 apply。 */
export function setFs(v: number): void {
  editorFs = Math.min(FS_MAX, Math.max(FS_MIN, Math.round(v * 2) / 2));
  try {
    localStorage.setItem(STORAGE_KEYS.editorFontSize, formatFs(editorFs));
  } catch {
    /* 写不进就只在本次会话生效（与旧实现一致） */
  }
  applyFs();
}

/** 点数值：恢复默认（去掉显式值 → 去掉 --editor-fs → 删键）并提示。 */
export function resetFs(): void {
  editorFs = null;
  try {
    localStorage.removeItem(STORAGE_KEYS.editorFontSize);
  } catch {
    /* 删不掉也不影响当前会话 */
  }
  applyFs();
  toast('正文字号已恢复默认（' + formatFs(currentFs()) + '）');
}

/** 手机「字号」动作：在预设档位里跳到比当前大的下一档（没有更大就回第一档）并提示。 */
export function cycleFsPreset(): void {
  const cur = currentFs();
  let next = FS_PRESETS[0]!;
  for (const p of FS_PRESETS) {
    if (p > cur + 0.01) {
      next = p;
      break;
    }
  }
  setFs(next);
  toast('正文字号 ' + formatFs(currentFs()));
}
