/**
 * F10 编辑器核心（#4 选区工具条 / #5 ghost pill + bar / #10 状态条 tooltip）· 状态桥（命令式 .ts）。
 *
 * 真源仍在 app.js：选区 savedSel / 工具条开合 selDlg（layer:'sel' 守卫层）/ ghost 流程 /
 * updateStatusBar / updateModelIndicator。本文件只存一份扁平快照 + 订阅（全部原语字段，
 * createStore 引用相等快捷不误触发）。岛渲染后经 actions.reposition 回注通知 app.js 重新定位。
 */

import { createStore, useStore } from '../../store';

export interface EditorSnapshot {
  /* 状态条（#10：sbDoc/sbAi → TipSpan，sbModel → TipButton） */
  docTitle: string;
  /** FR-03：已启用世界树且当前章未绑定节点时，状态栏显示「未绑定节点」。 */
  bindWarn: boolean;
  aiText: string;
  aiOn: boolean;
  aiTip: string;
  modelText: string;
  modelTone: 'live' | 'warn' | '';
  modelTip: string;
  /* 选区工具条锚点（选区 range 的视口矩形；Popover 的 VirtualElement 由这几个数派生） */
  selL: number;
  selT: number;
  selR: number;
  selB: number;
  /* ghost pill / bar（#5：自建展示件，不换原语） */
  ghostHidden: boolean;
  ghostBarHidden: boolean;
  ghostPending: boolean;
  ghostSlow: boolean;
  ghostShowMore: boolean;
  ghostExpanded: boolean;
  ghostText: string;
  ghostTip: string;
  /* ghost 定位锚点（app.js endRectOf 的视口矩形；岛在 useLayoutEffect 里 placeAfter 落 fixed 坐标） */
  ghostL: number;
  ghostT: number;
  ghostR: number;
  ghostB: number;
  ghostBarL: number;
  ghostBarT: number;
  ghostBarR: number;
  ghostBarB: number;
}

export const EDITOR_INITIAL: EditorSnapshot = {
  docTitle: '第 1 章 雨夜',
  bindWarn: false,
  aiText: '✦ 暂无 AI 写入',
  aiOn: false,
  aiTip: '正文里还没有 AI 写入的内容',
  modelText: '离线模板',
  modelTone: '',
  modelTip: '当前模型（点击打开设置）',
  selL: 0,
  selT: 0,
  selR: 0,
  selB: 0,
  ghostHidden: true,
  ghostBarHidden: true,
  ghostPending: false,
  ghostSlow: false,
  ghostShowMore: false,
  ghostExpanded: false,
  ghostText: '续写',
  ghostTip: '让 AI 接着这一段写下去（⌘↵）',
  ghostL: 0,
  ghostT: 0,
  ghostR: 0,
  ghostB: 0,
  ghostBarL: 0,
  ghostBarT: 0,
  ghostBarR: 0,
  ghostBarB: 0,
};

const store = createStore<EditorSnapshot>(EDITOR_INITIAL);

export function getEditor(): EditorSnapshot {
  return store.getState();
}

export function subscribeEditor(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function setEditor(patch: Partial<EditorSnapshot>): void {
  store.setState(patch);
}

export function resetEditor(): void {
  store.setState({ ...EDITOR_INITIAL });
}

export function useEditor<T>(selector: (state: EditorSnapshot) => T): T {
  return useStore(store, selector);
}