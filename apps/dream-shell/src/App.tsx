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

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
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

  // 新提案到达时把焦点移到引导句（无障碍：读屏用户知道进入下一轮）
  useEffect(() => {
    if (ui === 'deciding') guideRef.current?.focus();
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
        <div className="brand">🌙 梦境式 AI DM</div>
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

      <main className="stage">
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
                  </>
                )}

                {ui === 'deciding' && (
                  <>
                    <div className="free-input">
                      <input
                        value={freeText}
                        onChange={(e) => setFreeText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') { e.preventDefault(); void onFreeInput(); }
                        }}
                        placeholder={effectiveKind === 'mock'
                          ? '（模板模式暂不支持自由理解，可先记成笔记）'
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
      </main>

      {toast && (
        <div className="toast" role="status" aria-live="polite">{toast}</div>
      )}
    </div>
  );
}

interface GuideProps {
  ui: UiPhase;
  guideRef: RefObject<HTMLParagraphElement>;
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
