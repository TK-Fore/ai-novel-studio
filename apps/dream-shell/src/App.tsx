/**
 * 梦境模式 · 精简版 Shell（React 18）。
 * 新循环：点一张卡 = 写进世界 = 马上接下一段（1 次点击 / 轮）。
 * 只经 DreamMachine（纯逻辑层）→ KernelFacade 写世界；UI 不直连内核内部。
 *
 * 底线保留：四色来源可辨（变轻不消失）、世界事实可查（摘要行点开）、
 * 硬冲突必须裁决（唯一红 + 图标文字）、模板模式绝不假装是 AI / 不假装听懂。
 *
 * 模型状态单一事实源：(providers, selection, secrets) → effective → ModelAdapter。
 * providers/selection 存本机浏览器；secrets 仅本次会话内存，永不落盘。
 */

import type { JSX } from 'react';
import {
  useCallback, useEffect, useRef, useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import { createKernel } from '@novel/kernel';
import {
  DreamMachine,
  MockAdapter,
  createModelAdapter,
  extractPartialNarration,
  isScriptExhausted,
  type ModelAdapter,
  type Origin,
  type Proposal,
  type BlockedState,
  type ProviderConfig,
} from '@novel/dream-core';
import type { ResolutionOption, WorldSnapshotAt } from '@novel/contracts';
import { ENTITIES, MOCK_SCRIPT, ORIGIN, SCOPE, TONE } from './fixture.js';
import { SourceBadge } from './components/SourceBadge.js';
import { ChoiceCard } from './components/ChoiceCard.js';
import { ConflictCard, OPTION_LABEL } from './components/ConflictCard.js';
import { WorldFacts } from './components/WorldFacts.js';
import { SettingsMenu } from './components/SettingsMenu.js';
import { applyTheme, resolveInitialTheme, storeTheme, type Theme } from './theme.js';
import {
  explainOfflineFallback,
  loadProviders,
  loadSelection,
  resolveEffectiveModel,
  saveProviders,
  saveSelection,
  type EffectiveModel,
  type ModelSelection,
} from './provider-store.js';
import { NovelDB } from './db.js';
import {
  createDocument,
  toPlainText,
  type DocumentKind,
  type NovelDocument,
  type Paragraph,
} from './document/DocModel.js';
import { FileTree } from './components/FileTree.js';
import { DocumentEditor } from './components/DocumentEditor.js';
import './styles-workbench.css';

/** 文档/偏好持久化单例；无 indexedDB 时内部方法安全降级（见 db.ts）。 */
const documentDb = new NovelDB();

type UiPhase =
  | 'intro'
  | 'proposing'
  | 'deciding'
  | 'committing'
  | 'next_proposing'
  | 'paused'
  | 'blocked'
  | 'exhausted'
  | 'error';

type Line = { id: string; who: 'dm' | 'user' | 'system'; origin: Origin; text: string };

const uid = (() => { let n = 0; return () => `line-${++n}`; })();
const isAbort = (err: unknown): boolean => err instanceof Error && err.name === 'AbortError';

/**
 * 密钥只由用户在设置面板手填，仅存本次会话内存。
 * 安全裁决：绝不再从构建期环境变量 / import.meta.env 注入密钥——那会把密钥烘进前端 bundle。
 * Node 侧 demo 仍可用 DEEPSEEK_API_KEY 环境变量（那是命令行进程，不进浏览器产物）；浏览器不走这条。
 */
function initialSecrets(): Record<string, string> {
  return {};
}

export function App(): JSX.Element {
  const kernel = useMemoKernel();
  const machineRef = useRef<DreamMachine | null>(null);

  /** 统一获取 machine；传入 adapter 时重建（沿用同一 kernel 世界状态）。 */
  const M = useCallback((adapter?: ModelAdapter): DreamMachine => {
    if (!machineRef.current || adapter) {
      machineRef.current = new DreamMachine({
        kernel,
        adapter: adapter ?? new MockAdapter(MOCK_SCRIPT),
        scope: SCOPE,
        at: 14, // 与 fixture 事件最大 storyTime 对齐：世界事实快照覆盖已写下全部事实
      });
    }
    return machineRef.current;
  }, [kernel]);

  const initial = M();

  const [ui, setUi] = useState<UiPhase>('intro');
  const [started, setStarted] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [blocked, setBlocked] = useState<BlockedState | null>(null);
  const [snapshot, setSnapshot] = useState<WorldSnapshotAt>(initial.snapshot);
  const [eventCount, setEventCount] = useState(0);
  const [streaming, setStreaming] = useState('');
  const [freeText, setFreeText] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // 模型状态：providers + selection 持久化；secrets 只在本组件会话内存
  const [providers, setProviders] = useState<ProviderConfig[]>(() => loadProviders());
  const [selection, setSelection] = useState<ModelSelection>(() => loadSelection());
  const [secrets, setSecrets] = useState<Record<string, string>>(initialSecrets);

  const effective = resolveEffectiveModel(selection, providers, secrets);
  const effectiveKind = effective.kind;
  /** 选了提供商/模型却仍在跑离线模板时的醒目横幅（最常见：刷新/热更新后内存密钥被清空） */
  const offlineFallback = explainOfflineFallback(selection, providers, secrets);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // ---- 三栏工作台状态（与梦境逻辑解耦：中栏编辑不自动写入世界，W2 才做联动）----
  const [docs, setDocs] = useState<NovelDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarDrawerOpen, setSidebarDrawerOpen] = useState(false);
  const [copilotDrawerOpen, setCopilotDrawerOpen] = useState(false);
  const [sidebarW, setSidebarW] = useState(260);
  const [copilotW, setCopilotW] = useState(380);
  const workbenchRef = useRef<HTMLElement>(null);
  const saveDocTimer = useRef<number | null>(null);
  const dragRef = useRef<{ side: 'sidebar' | 'copilot'; startX: number; startW: number } | null>(null);
  const activeDoc = docs.find((d) => d.id === activeDocId) ?? null;

  // 主题：默认暗色；首屏由 index.html 内联脚本先定，这里保持 React 状态与 <html data-theme> 同步
  const [theme, setTheme] = useState<Theme>(() => resolveInitialTheme());
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);
  const changeTheme = useCallback((next: Theme) => {
    setTheme(next);
    storeTheme(next);
  }, []);

  const guideRef = useRef<HTMLParagraphElement>(null);
  const freeInputRef = useRef<HTMLInputElement>(null);
  /** 「交给 AI」后，等输入框真正渲染出来再聚焦（从 intro 自动进入梦境 / 生成中切回 deciding）。 */
  const pendingFocusFreeInput = useRef(false);
  const toastTimer = useRef<number | null>(null);
  const lockRef = useRef(false);

  /** 由 EffectiveModel 构造适配器；配置非法时的构造异常交由调用方处理。 */
  const resolveAdapterFor = useCallback((eff: EffectiveModel): ModelAdapter => {
    if (eff.kind === 'mock') return new MockAdapter(MOCK_SCRIPT);
    return createModelAdapter({
      providerName: eff.provider.name,
      baseUrl: eff.provider.baseUrl,
      protocol: eff.provider.protocol,
      modelId: eff.modelId,
      apiKey: eff.apiKey,
    });
  }, []);

  const resolveAdapter = useCallback((): ModelAdapter => resolveAdapterFor(effective), [effective, resolveAdapterFor]);

  /**
   * provider 增删改 / 密钥变更 / selection 变更的唯一入口：
   * 更新三个 state、持久化 providers+selection、清掉已不存在 provider 的 secret、
   * 用新适配器重建机器，并按原 applyMode 的做法重置本次会话 UI（世界事实留在内核）。
   */
  const applyModelState = useCallback((
    nextProviders: ProviderConfig[],
    nextSelection: ModelSelection,
    nextSecrets: Record<string, string>,
  ) => {
    M().cancel();
    const ids = new Set(nextProviders.map((p) => p.id));
    const cleaned = Object.fromEntries(
      Object.entries(nextSecrets).filter(([id]) => ids.has(id) && typeof nextSecrets[id] === 'string'),
    );
    setProviders(nextProviders);
    setSelection(nextSelection);
    setSecrets(cleaned);
    saveProviders(nextProviders);
    saveSelection(nextSelection);

    const nextEffective = resolveEffectiveModel(nextSelection, nextProviders, cleaned);
    let adapter: ModelAdapter;
    let adapterWarning: string | null = null;
    try {
      adapter = resolveAdapterFor(nextEffective);
    } catch (err) {
      // 绝不静默回落：适配器构造失败必须让用户看见「已退回离线模板」，否则会误以为在跑真 AI。
      adapter = new MockAdapter(MOCK_SCRIPT);
      const detail = err instanceof Error ? err.message : String(err);
      adapterWarning = `所选模型初始化失败，已退回离线模板（非 AI 生成）：${detail}`;
    }
    M(adapter);
    setLines([]); setProposal(null); setBlocked(null); setUi('intro');
    setStreaming(''); setNotice(adapterWarning); setErrorMsg(null); setStarted(false);
    setSnapshot(kernel.world.snapshotAt({ ...SCOPE, at: 14 }));
    setEventCount(kernel.world.view().events.length);
  }, [M, kernel, resolveAdapterFor]);

  const append = useCallback((who: Line['who'], origin: Origin, text: string) => {
    setLines((prev) => [...prev, { id: uid(), who, origin, text }]);
  }, []);

  const syncWorld = useCallback((m: DreamMachine) => {
    setSnapshot(m.snapshot);
    setEventCount(kernel.world.view().events.length);
  }, [kernel]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2000);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
  }, []);

  const fail = useCallback((err: unknown) => {
    setErrorMsg(err instanceof Error ? err.message : String(err));
    setUi('error');
  }, []);

  /** 新提案到达：落状态 + 记录 DM 叙事（来源在提案抬头说一次）。 */
  const announceProposal = useCallback((p: Proposal) => {
    setProposal(p);
    append('dm', p.origin, p.narration);
    setUi('deciding');
  }, [append]);

  // ---- 提案（自动下一轮 / 换一批 / 恢复）----
  const runPropose = useCallback(async (opts: { clear: boolean }) => {
    const m = M();
    if (opts.clear) setProposal(null);
    setUi('next_proposing');
    setStreaming('');
    m.onToken = (d) => setStreaming((s) => s + d);
    try {
      const p = await m.propose();
      syncWorld(m);
      announceProposal(p);
    } catch (err) {
      if (isScriptExhausted(err)) setUi('exhausted');
      else if (isAbort(err)) setUi(opts.clear ? 'paused' : 'deciding');
      else fail(err);
    } finally {
      setStreaming('');
    }
  }, [M, syncWorld, announceProposal, fail]);

  const startDream = useCallback(async () => {
    if (lockRef.current) return;
    lockRef.current = true;
    setErrorMsg(null); setNotice(null); setStreaming('');
    setUi('proposing');
    let m: DreamMachine;
    try {
      m = M(resolveAdapter());
    } catch (err) {
      fail(err);
      lockRef.current = false;
      return;
    }
    m.onToken = (d) => setStreaming((s) => s + d);
    try {
      const p = await m.startTone(TONE, ENTITIES, ORIGIN);
      syncWorld(m);
      setStarted(true);
      append('system', 'kernel', '基调定好了，开始做梦。');
      announceProposal(p);
    } catch (err) {
      if (!isAbort(err)) fail(err);
    } finally {
      setStreaming('');
      lockRef.current = false;
    }
  }, [M, resolveAdapter, syncWorld, append, announceProposal, fail]);

  /** 点卡即生效：previewChoice → commitPreview 连续跑；ok 直接自动下一轮，冲突才打断。 */
  const onChoose = useCallback(async (choiceId: string) => {
    if (ui !== 'deciding' || lockRef.current) return;
    lockRef.current = true;
    const m = M();
    const card = proposal?.choices.find((c) => c.id === choiceId);
    setNotice(null); setErrorMsg(null);
    setUi('committing');
    try {
      m.previewChoice(choiceId);
      const result = await m.commitPreview();
      syncWorld(m);
      if (result.ok) {
        const first = card?.consequences[0];
        showToast(first ? `✓ 已写入：${first}` : '✓ 已写入世界');
        append('user', 'user', `我选「${card?.title ?? choiceId}」。`);
        setBlocked(null);
        await runPropose({ clear: true });
        return;
      }
      setBlocked(m.blocked);
      setUi('blocked');
    } catch (err) {
      if (!isAbort(err)) fail(err);
    } finally {
      lockRef.current = false;
    }
  }, [ui, M, proposal, syncWorld, showToast, append, runPropose, fail]);

  /** 裁决：resolveBlock → 自动 commitPreview 重检；通过则 toast + 自动下一轮。 */
  const onResolve = useCallback(async (kind: ResolutionOption['kind']) => {
    if (ui !== 'blocked' || lockRef.current) return;
    lockRef.current = true;
    const m = M();
    setErrorMsg(null);
    setUi('committing');
    try {
      m.resolveBlock(kind, { newValue: 'linche' });
      const result = await m.commitPreview();
      syncWorld(m);
      if (result.ok) {
        showToast('✓ 已写入：改法生效，接着往下走');
        append('user', 'user', `裁决：${OPTION_LABEL[kind] ?? kind}。`);
        setBlocked(null);
        await runPropose({ clear: true });
        return;
      }
      setBlocked(m.blocked);
      setUi('blocked');
    } catch (err) {
      if (!isAbort(err)) fail(err);
    } finally {
      lockRef.current = false;
    }
  }, [ui, M, syncWorld, showToast, append, runPropose, fail]);

  const onAbandon = useCallback(() => {
    setBlocked(null);
    setNotice(null);
    setUi('deciding');
  }, []);

  /** 换一批提案（不写世界、不消耗已落库事实）。 */
  const onRefreshBatch = useCallback(async () => {
    if (ui !== 'deciding' || lockRef.current) return;
    lockRef.current = true;
    setNotice(null); setErrorMsg(null);
    setUi('proposing');
    setStreaming('');
    const m = M();
    m.onToken = (d) => setStreaming((s) => s + d);
    try {
      const p = await m.propose();
      syncWorld(m);
      announceProposal(p);
    } catch (err) {
      if (isScriptExhausted(err)) setUi('exhausted');
      else if (isAbort(err)) setUi('deciding');
      else fail(err);
    } finally {
      setStreaming('');
      lockRef.current = false;
    }
  }, [ui, M, syncWorld, announceProposal, fail]);

  /** 自由输入：回车直送。真 AI → 生成新提案；模板 → 诚实降级为笔记（不调 propose、不推进脚本、不写世界）。 */
  const onFreeInput = useCallback(async () => {
    const text = freeText.trim();
    if (!text || ui !== 'deciding' || lockRef.current) return;
    if (text.length > 200) {
      setNotice('说短一点，像一句话');
      return;
    }
    setNotice(null); setErrorMsg(null); setFreeText('');

    if (effectiveKind === 'mock') {
      append('user', 'user', text);
      append('system', 'kernel', '模板模式还没学会读自由输入，这句先记成笔记，不算数也不写进世界。');
      setNotice('请从上面的走向里选一个继续。');
      return;
    }

    lockRef.current = true;
    setUi('proposing');
    setStreaming('');
    const m = M();
    m.onToken = (d) => setStreaming((s) => s + d);
    append('user', 'user', text);
    try {
      const p = await m.freeInput(text, proposal ?? undefined);
      syncWorld(m);
      announceProposal(p);
    } catch (err) {
      if (isAbort(err)) setUi(proposal ? 'deciding' : 'paused');
      else fail(err);
    } finally {
      setStreaming('');
      lockRef.current = false;
    }
  }, [freeText, ui, effectiveKind, M, proposal, syncWorld, append, announceProposal, fail]);

  /** 取消当前生成（实际状态由挂起请求的 AbortError 分支收敛）。 */
  const onCancel = useCallback(() => {
    M().cancel();
  }, [M]);

  /** paused：继续进度（无缓存提案时重新拉一轮）。 */
  const onContinue = useCallback(() => {
    if (lockRef.current) return;
    void runPropose({ clear: false });
  }, [runPropose]);

  const onRetry = useCallback(() => {
    setErrorMsg(null);
    if (started) void runPropose({ clear: false });
    else void startDream();
  }, [started, runPropose, startDream]);

  // ---- 工作台：挂载时载入文档与布局偏好；空库则建第一章 ----
  useEffect(() => {
    let alive = true;
    void (async () => {
      await documentDb.open();
      const prefs = await documentDb.loadPrefs();
      if (!alive) return;
      if (prefs) {
        if (typeof prefs.sidebarW === 'number') setSidebarW(prefs.sidebarW);
        if (typeof prefs.copilotW === 'number') setCopilotW(prefs.copilotW);
        if (typeof prefs.sidebarCollapsed === 'boolean') setSidebarCollapsed(prefs.sidebarCollapsed);
      }
      const loaded = await documentDb.listDocuments();
      if (!alive) return;
      if (loaded.length > 0) {
        setDocs(loaded);
        setActiveDocId((prev) => prev && loaded.some((d) => d.id === prev) ? prev : (loaded[0]?.id ?? null));
      } else {
        const first = createDocument({ title: '第 1 章 无题', kind: 'chapter', order: 0 });
        setDocs([first]);
        setActiveDocId(first.id);
        await documentDb.putDocument(first);
      }
    })();
    return () => {
      alive = false;
      if (saveDocTimer.current !== null) window.clearTimeout(saveDocTimer.current);
    };
  }, []);

  /** 文档变更：即时更新内存，300ms 防抖落库（IndexedDB 无 indexedDB 时静默）。 */
  const onDocChange = useCallback((next: NovelDocument) => {
    setDocs((prev) => prev.map((d) => d.id === next.id ? next : d));
    if (saveDocTimer.current !== null) window.clearTimeout(saveDocTimer.current);
    saveDocTimer.current = window.setTimeout(() => {
      void documentDb.putDocument(next);
      saveDocTimer.current = null;
    }, 300);
  }, []);

  const onCreateDoc = useCallback((kind: DocumentKind) => {
    const next = createDocument({
      title: kind === 'chapter' ? `第 ${docs.length + 1} 章 无题` : '无题',
      kind,
      order: docs.length,
    });
    setDocs((prev) => [...prev, next]);
    setActiveDocId(next.id);
    void documentDb.putDocument(next);
  }, [docs.length]);

  const onDeleteDoc = useCallback((id: string) => {
    setDocs((prev) => prev.filter((d) => d.id !== id));
    setActiveDocId((prev) => prev === id ? null : prev);
    void documentDb.deleteDocument(id);
  }, []);

  /**
   * 把 AI / 模板叙事作为「待接受草稿」写进正文。
   *
   * 关键：段落 text 留空、正文真正内容挂在 draft.text —— 正文在用户点「采纳」之前一个字都不变。
   * 绝不在这里直接覆盖任何已有段落，也不自动采纳。
   */
  const onWriteToDoc = useCallback((text: string, origin: 'ai' | 'template') => {
    if (!activeDoc || !text.trim()) return;
    const stamp = Date.now().toString(36);
    const para: Paragraph = {
      id: `para-draft-${stamp}`,
      text: '',
      source: 'user',
      draft: {
        id: `draft-${stamp}`,
        text,
        origin,
        createdAt: new Date().toISOString(),
        status: 'pending',
      },
    };
    onDocChange({
      ...activeDoc,
      paragraphs: [...activeDoc.paragraphs, para],
      updatedAt: new Date().toISOString(),
    });
    showToast('已作为待接受草稿写入正文，可在中栏采纳或放弃');
  }, [activeDoc, onDocChange, showToast]);

  /**
   * 中栏选中文本 → 右栏输入框：只预填，不自动发送、不触发 propose。
   *
   * 注意：输入框只在 deciding 阶段存在，且位于右栏滚动区底部。只写 state 会让用户
   * 看不出任何变化（intro 阶段甚至根本没有输入框），所以这里必须给出即时的可见反馈：
   * - intro（还没进梦境）：直接进入梦境；提案到达后输入框出现，预填文字还在，用户按回车即可发出；
   * - 其他生成中阶段：等回到 deciding 时由下面的 effect 聚焦并滚动到可见；
   * - deciding：立即聚焦并滚到输入框。
   */
  const onSelectionToAI = useCallback((text: string) => {
    // 右栏是单行 <input>：跨段选中的换行会被浏览器吞掉，这里显式把段间换行并成空格，
    // 避免两段文字在输入框里悄悄粘成一句（预览里仍能看出是两段）。
    const picked = text.trim().replace(/\s*\n+\s*/g, ' ');
    if (!picked) return;
    setFreeText(picked);
    pendingFocusFreeInput.current = true;
    showToast('已把选中内容放进右侧 AI 输入框，可补充后回车发送');
    if (ui === 'intro') {
      // 梦境未开始：带着这段文字进入梦境，提案到达后 effect 会自动聚焦输入框
      void startDream();
      return;
    }
    if (ui === 'deciding') {
      pendingFocusFreeInput.current = false;
      const el = freeInputRef.current;
      el?.focus();
      el?.scrollIntoView({ block: 'nearest' });
      setNotice('已把选中内容放进输入框，可补充想法后回车发送');
    }
  }, [ui, startDream, showToast]);

  /** 导出当前文档：纯前端 Blob 下载，不经过任何服务端。 */
  const onExportDoc = useCallback((fmt: 'txt' | 'md') => {
    if (!activeDoc) return;
    const body = fmt === 'txt'
      ? toPlainText(activeDoc)
      : `# ${activeDoc.title}\n\n${activeDoc.paragraphs.map((p) => p.text).join('\n\n')}`;
    const blob = new Blob([body], { type: fmt === 'txt' ? 'text/plain;charset=utf-8' : 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeDoc.title || '未命名'}.${fmt}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${fmt.toUpperCase()}`);
  }, [activeDoc, showToast]);

  /** 快捷键：Cmd/Ctrl+B 切左栏折叠；Cmd/Ctrl+I 切右栏抽屉；Esc 关闭所有抽屉。 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === 'b' || e.key === 'B')) {
        e.preventDefault();
        setSidebarCollapsed((v) => {
          const next = !v;
          void documentDb.savePrefs({ sidebarCollapsed: next });
          return next;
        });
      } else if (mod && (e.key === 'i' || e.key === 'I')) {
        e.preventDefault();
        setCopilotDrawerOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setCopilotDrawerOpen(false);
        setSidebarDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** 拖拽 gutter：mousemove 只改 CSS 变量（不触发 React 重渲染），mouseup 落库宽度。 */
  const onGutterDown = useCallback((side: 'sidebar' | 'copilot') => (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startW = side === 'sidebar' ? sidebarW : copilotW;
    dragRef.current = { side, startX: e.clientX, startW };
    const min = side === 'sidebar' ? 180 : 280;
    const max = side === 'sidebar' ? 420 : 560;
    const onMove = (ev: globalThis.MouseEvent): void => {
      const d = dragRef.current;
      if (!d) return;
      // 右栏向左拖 = 变宽，故取反
      const delta = d.side === 'sidebar' ? (ev.clientX - d.startX) : (d.startX - ev.clientX);
      const next = Math.max(min, Math.min(max, d.startW + delta));
      workbenchRef.current?.style.setProperty(
        d.side === 'sidebar' ? '--sidebar-w' : '--copilot-w', `${next}px`,
      );
    };
    const onUp = (): void => {
      const d = dragRef.current;
      dragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (!d) return;
      const cssVar = d.side === 'sidebar' ? '--sidebar-w' : '--copilot-w';
      const raw = workbenchRef.current?.style.getPropertyValue(cssVar) ?? '';
      const finalW = Number.parseInt(raw, 10);
      if (!Number.isNaN(finalW)) {
        if (d.side === 'sidebar') setSidebarW(finalW);
        else setCopilotW(finalW);
        void documentDb.savePrefs(d.side === 'sidebar' ? { sidebarW: finalW } : { copilotW: finalW });
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [sidebarW, copilotW]);

  // 新提案到达时：若有「交给 AI」预填待聚焦则聚焦输入框并滚到可见；否则把焦点移到引导句（无障碍）
  useEffect(() => {
    if (ui !== 'deciding') return;
    if (pendingFocusFreeInput.current) {
      pendingFocusFreeInput.current = false;
      const el = freeInputRef.current;
      if (el) {
        el.focus();
        el.scrollIntoView({ block: 'nearest' });
        return;
      }
    }
    guideRef.current?.focus();
  }, [ui, proposal]);

  const showWorkspace = ui !== 'intro';
  const cardsVisible = Boolean(proposal) && (ui === 'deciding' || ui === 'committing');
  const blockDisabled = ui === 'committing';
  const modelTag = effective.kind === 'provider'
    ? `${effective.provider.name} · ${effective.modelId}`
    : '';
  // 流式阶段只展示 narration 正文前缀（原始 JSON 片段不给人看）
  const streamNarration = streaming ? extractPartialNarration(streaming) : '';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M20.4 14.6A8.6 8.6 0 1 1 9.4 3.6a7 7 0 0 0 11 11Z" fill="currentColor" />
          </svg>
          <span>AI 小说工坊</span>
          <span className="brand-sub">创作台</span>
        </div>
        {activeDoc && (
          <div className="export-group">
            <button type="button" className="btn btn-quiet export-btn" onClick={() => onExportDoc('txt')}>导出 TXT</button>
            <button type="button" className="btn btn-quiet export-btn" onClick={() => onExportDoc('md')}>导出 MD</button>
          </div>
        )}
        <SettingsMenu
          providers={providers}
          selection={selection}
          secrets={secrets}
          effective={effective}
          onModelStateChange={applyModelState}
          theme={theme}
          onThemeChange={changeTheme}
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
        />
      </header>

      <main
        ref={workbenchRef}
        className={`workbench${copilotDrawerOpen || sidebarDrawerOpen ? ' drawer-open' : ''}`}
        data-sidebar-collapsed={sidebarCollapsed ? 'true' : undefined}
        style={{ '--sidebar-w': `${sidebarW}px`, '--copilot-w': `${copilotW}px` } as CSSProperties}
      >
        <aside className={`workbench-sidebar workbench-drawer${sidebarDrawerOpen ? ' open' : ''}`} aria-label="作品文件树">
          <FileTree
            docs={docs}
            activeId={activeDocId}
            onOpen={setActiveDocId}
            onCreate={onCreateDoc}
            onDelete={onDeleteDoc}
            collapsed={sidebarCollapsed}
          />
        </aside>

        <section className="workbench-editor" aria-label="正文编辑">
          <DocumentEditor
            doc={activeDoc}
            onChange={onDocChange}
            onSelectionToAI={onSelectionToAI}
          />
        </section>

        <aside className={`workbench-copilot workbench-drawer${copilotDrawerOpen ? ' open' : ''}`} id="copilot" aria-label="AI 对话副驾">
          <div className="stage">
        {offlineFallback && (
          <div className={`model-banner model-banner-${offlineFallback.kind}`} id="model-banner" role="alert">
            <span className="model-banner-icon" aria-hidden="true">⚠</span>
            <span className="model-banner-text">{offlineFallback.text}</span>
            <button type="button" className="btn btn-quiet model-banner-cta" onClick={() => setSettingsOpen(true)}>
              {offlineFallback.cta}
            </button>
          </div>
        )}

        {!showWorkspace ? (
          <section className="intro">
            <h1>先定个调，然后就开始做梦</h1>
            <p className="intro-lead">下面每一轮我抛几个走向，你点一个，就写定一件事，然后接着往下走。</p>
            <div className="tone-card">
              <SourceBadge origin="kernel" />
              <span>{TONE.genre} · {TONE.theme} · {TONE.protagonist}</span>
            </div>
            <button type="button" className="primary" onClick={() => void startDream()}>
              进入梦境 ▸
            </button>
            <p className="intro-note">默认离线模板，不用联网；想接真 AI：右上角 ⚙ → 当前模型，可选内置 DeepSeek 或添加自定义提供商（OpenAI / Anthropic / Gemini 兼容接口）。</p>
          </section>
        ) : (
          <>
            <WorldFacts snapshot={snapshot} count={eventCount} />

            <div className="dialogue" aria-live="polite">
              {lines.map((l) => (
                <div className={`line line-${l.who}`} key={l.id}>
                  <SourceBadge origin={l.origin} />
                  <span className="line-text">{l.text}</span>
                </div>
              ))}
              {streaming && (
                <div className="line line-dm streaming">
                  <SourceBadge origin={effectiveKind === 'provider' ? 'ai' : 'template'} />
                  <span className="line-text">{streamNarration || '…'}<span className="caret" aria-hidden="true">▍</span></span>
                </div>
              )}
            </div>

            {ui === 'blocked' && blocked ? (
              <ConflictCard conflicts={blocked.conflicts} onResolve={onResolve} onAbandon={onAbandon} />
            ) : (
              <>
                <GuideLine ui={ui} guideRef={guideRef} errorMsg={errorMsg} eventCount={eventCount} />

                {cardsVisible && proposal && (
                  <>
                    <div className="proposal-source">
                      <SourceBadge origin={proposal.origin} />{' '}
                      {proposal.origin === 'template' ? '模板提案 · 非 AI 生成' : `AI 提案${modelTag ? ` · ${modelTag}` : ''}`}
                    </div>
                    <div className="choices">
                      {proposal.choices.map((c) => (
                        <ChoiceCard key={c.id} card={c} onChoose={(id) => void onChoose(id)} disabled={blockDisabled} />
                      ))}
                    </div>

                    {/* 写入正文是独立动作：只落「待接受草稿」，与点选卡片写世界完全解耦 */}
                    <div className="write-to-doc">
                      <button
                        type="button"
                        className="btn btn-quiet write-to-doc-btn"
                        disabled={!activeDoc || blockDisabled || !proposal.narration.trim()}
                        onClick={() => onWriteToDoc(proposal.narration, proposal.origin)}
                      >
                        ✎ 把这段叙事写进正文
                      </button>
                      <p className="write-to-doc-hint">
                        {activeDoc
                          ? '只作为待接受草稿追加，不覆盖你已写的字；到中栏点「采纳」才真正生效。'
                          : '左侧先新建一章，才能写入正文。'}
                      </p>
                    </div>
                  </>
                )}

                {ui === 'deciding' && (
                  <>
                    <div className="free-input">
                      <input
                        ref={freeInputRef}
                        value={freeText}
                        onChange={(e) => setFreeText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') { e.preventDefault(); void onFreeInput(); }
                        }}
                        placeholder={effectiveKind === 'mock'
                          ? '模板模式：先在上面选一个走向'
                          : '或直接说你想怎么走，回车发送'}
                        aria-label="自由输入"
                      />
                      <button type="button" className="send" onClick={() => void onFreeInput()} disabled={!freeText.trim()}>
                        发送
                      </button>
                    </div>
                    {notice && <p className="notice" role="status">{notice}</p>}
                    {proposal && (
                      <button type="button" className="link" onClick={() => void onRefreshBatch()}>
                        都不合意？换一批提案 ▸
                      </button>
                    )}
                  </>
                )}

                {ui === 'next_proposing' && (
                  <button type="button" className="link cancel-link" onClick={onCancel}>取消</button>
                )}

                {ui === 'paused' && (
                  <button type="button" className="primary" onClick={onContinue}>继续 ▸</button>
                )}

                {ui === 'error' && (
                  <button type="button" className="primary" onClick={onRetry}>再试一次</button>
                )}

                {ui === 'exhausted' && (
                  <button type="button" className="primary" onClick={() => window.location.reload()}>重新开始</button>
                )}
              </>
            )}
          </>
        )}
          </div>{/* /stage */}
        </aside>{/* /copilot */}

        {/* 两条可拖拽分隔手柄：绝对定位，不占 grid 列；拖拽只改 CSS 变量 */}
        <div
          className="gutter gutter-sidebar" role="separator" aria-orientation="vertical"
          aria-label="拖动调整文件树宽度" onMouseDown={onGutterDown('sidebar')}
        />
        <div
          className="gutter gutter-copilot" role="separator" aria-orientation="vertical"
          aria-label="拖动调整 AI 副驾宽度" onMouseDown={onGutterDown('copilot')}
        />

        {(sidebarDrawerOpen || copilotDrawerOpen) && (
          <button
            type="button" className="workbench-backdrop" aria-label="关闭抽屉"
            onClick={() => { setSidebarDrawerOpen(false); setCopilotDrawerOpen(false); }}
          />
        )}

        <button
          type="button" className="copilot-fab" aria-label="打开 AI 对话"
          onClick={() => setCopilotDrawerOpen(true)}
        >✦ AI</button>
        <button
          type="button" className="sidebar-fab" aria-label="打开作品文件树"
          onClick={() => setSidebarDrawerOpen(true)}
        >☰</button>
      </main>

      {toast && (
        <div className="toast" role="status" aria-live="polite">{toast}</div>
      )}
    </div>
  );
}

interface GuideProps {
  ui: UiPhase;
  guideRef: RefObject<HTMLParagraphElement | null>;
  errorMsg: string | null;
  eventCount: number;
}

/** 每个状态固定一句大白话引导（不含术语）。 */
function GuideLine({ ui, guideRef, errorMsg, eventCount }: GuideProps): JSX.Element | null {
  const text = (() => {
    switch (ui) {
      case 'proposing': return '梦境正在展开…';
      case 'deciding': return '看中哪条就走它——点一下，就写进世界，马上接下一段。';
      case 'committing': return '正在写进世界…';
      case 'next_proposing': return '已经写下了 ✓ 正在想下一步…';
      case 'paused': return '已暂停，想接着走就点「继续」。';
      case 'exhausted': return `这段梦境先到这儿，已经写下 ${eventCount} 件事。`;
      case 'error': return `这一步没想出来（${errorMsg ?? '未知原因'}）。`;
      default: return null;
    }
  })();

  if (text === null) return null;
  return (
    <p className={`guide guide-${ui}`} ref={guideRef} tabIndex={-1}>
      {text}
    </p>
  );
}

/** createKernel 在组件生命周期内只建一次。 */
function useMemoKernel() {
  const ref = useRef<ReturnType<typeof createKernel> | null>(null);
  if (!ref.current) ref.current = createKernel();
  return ref.current;
}
