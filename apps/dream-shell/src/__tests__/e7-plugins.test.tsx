// @vitest-environment jsdom
/**
 * E7 插件宿主测试（产品《里程碑与插件规则》§3.1–3.4）：
 *  - 内置清单默认态（开 4 / 关 2；主题·排版 locked）、状态持久化、首次启用权限说明（needsConfirm）、
 *    禁用保留数据、第三方 install→enable→disable→uninstall、blocker 聚合与撤销；
 *  - 权限文案四句原文 + 底句；
 *  - 设置 → 插件 卡片（名字/一句话作用/权限徽章 title/开关/已禁用 · 启用可恢复/locked 置灰/第三方才可卸载）；
 *  - 门控：禁用梦境 → #btnDream/#mDreamBtn hidden、openDream 早退；禁用导出 → 入口 hidden、openExport 早退；
 *    禁用文风卡 → openStylePanel 早退；⌘⇧D 在禁用时不打开梦境；
 *  - 记账：梦境每次选择写一条 kind='pick'（同锚点同 30s 桶幂等，重复写只 1 条）。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactDialogHost } from '../ui/kit/react';
import { createPersist, type StorageLike } from '../ui/services/persist';
import { createLocalStyleCardRepo, STYLE_STORAGE_KEYS } from '../data/style-card-store';
import { recordChoice } from '../shell/continuation';
import {
  createPluginHost,
  PLUGIN_STATE_KEY,
  DISABLED_NOTE,
  pluginHost,
  type PluginHost,
} from '../ui/plugins/host';
import { PLUGIN_IDS, BUILTIN_PLUGIN_MANIFESTS } from '../ui/plugins/registry';
import {
  PERMISSION_COPY,
  PERMISSION_BADGE,
  PLUGIN_PROMPT_FOOT,
  permissionPromptText,
  type PluginManifest,
  type PluginPermission,
} from '../ui/plugins/manifest';
import { definePlugin } from '../ui/plugins/context';
import { SettingsDialog, type SettingsActions } from '../ui/features/settings/SettingsModal';
import { createPluginsCommands } from '../shell/commands/plugins';
import { shellSources } from './e2-source';

installDomStubs();

const APP_JS = shellSources();
const SHELL_CSS = readFileSync('apps/dream-shell/src/shell/shell.css', 'utf8');
const DREAM_TS = readFileSync('apps/dream-shell/src/shell/commands/dream.ts', 'utf8');
const SESSION_TS = readFileSync('apps/dream-shell/src/shell/session.ts', 'utf8');
const SYSTEM_TS = readFileSync('apps/dream-shell/src/shell/commands/system.ts', 'utf8');

function memStorage(): StorageLike & { data: Record<string, string> } {
  return {
    data: {} as Record<string, string>,
    getItem(k: string) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k]! : null; },
    setItem(k: string, v: string) { this.data[k] = v; },
    removeItem(k: string) { delete this.data[k]; },
  };
}

function isolatedHost(storage = memStorage()): { host: PluginHost; storage: ReturnType<typeof memStorage> } {
  return { host: createPluginHost({ persist: createPersist(storage) }), storage };
}

/** 把全局单例的默认开插件恢复为启用（测试之间互不污染）。 */
function resetSingleton(): void {
  for (const id of [PLUGIN_IDS.dream, PLUGIN_IDS.styleCard, PLUGIN_IDS.export]) {
    pluginHost.setEnabled(id, true, { confirmed: true });
  }
  pluginHost.setEnabled(PLUGIN_IDS.autoDirector, false);
  pluginHost.setEnabled(PLUGIN_IDS.ragTools, false);
}

beforeEach(() => {
  localStorage.clear();
  resetSingleton();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  resetSingleton();
  vi.restoreAllMocks();
});

/* ============================ 权限文案 ============================ */

describe('E7 · 权限文案（产品定稿逐字）', () => {
  it('四句原文一字不改；徽章是短词；底句固定', () => {
    expect(PERMISSION_COPY).toEqual({
      net: '它会联网：你的文字可能会被发到这个插件指定的服务',
      llm: '它会花你的模型额度：用它时会计入你配置的模型调用',
      'fs:book': '它能读写你的书稿：包括你没打开的那几本',
      ui: '它会在界面上加自己的按钮和面板',
    });
    expect(PERMISSION_BADGE).toEqual({ net: '联网', llm: '模型额度', 'fs:book': '书稿', ui: '界面' });
    expect(PLUGIN_PROMPT_FOOT).toBe('你随时可以在 设置 → 插件 里关掉它');
  });

  it('permissionPromptText：一句一栏 + 末行底句', () => {
    const m = BUILTIN_PLUGIN_MANIFESTS.find((x) => x.id === PLUGIN_IDS.dream)!;
    const text = permissionPromptText(m);
    const lines = text.split('\n');
    expect(lines[lines.length - 1]).toBe(PLUGIN_PROMPT_FOOT);
    for (const p of m.permissions) expect(lines).toContain(PERMISSION_COPY[p as PluginPermission]);
  });
});

/* ============================ 宿主：内置清单 / 持久化 / locked / needsConfirm ============================ */

describe('E7 · 插件宿主（内置清单默认态）', () => {
  it('6 张内置卡：默认开 4（含 locked 主题·排版）/ 默认关 2（自动导演 + 拆书/RAG/外部模型）', () => {
    const { host } = isolatedHost();
    const items = host.list();
    expect(items.map((x) => x.id)).toEqual([
      PLUGIN_IDS.dream,
      PLUGIN_IDS.styleCard,
      PLUGIN_IDS.export,
      PLUGIN_IDS.themeLayout,
      PLUGIN_IDS.autoDirector,
      PLUGIN_IDS.ragTools,
    ]);
    const on = items.filter((x) => x.enabled).map((x) => x.id);
    expect(on).toEqual([PLUGIN_IDS.dream, PLUGIN_IDS.styleCard, PLUGIN_IDS.export, PLUGIN_IDS.themeLayout]);
    const off = items.filter((x) => !x.enabled).map((x) => x.id);
    expect(off).toEqual([PLUGIN_IDS.autoDirector, PLUGIN_IDS.ragTools]);
    // 内置插件只许禁用、不许卸载
    for (const x of items) expect(x.canUninstall).toBe(false);
    // locked：主题·排版始终开
    const tl = items.find((x) => x.id === PLUGIN_IDS.themeLayout)!;
    expect(tl.locked).toBe(true);
    expect(host.setEnabled(PLUGIN_IDS.themeLayout, false)).toEqual({
      ok: false,
      reason: 'locked',
      manifest: expect.objectContaining({ id: PLUGIN_IDS.themeLayout }),
    });
    expect(host.isEnabled(PLUGIN_IDS.themeLayout)).toBe(true);
  });

  it('禁用梦境：isEnabled=false、落盘 {enabled, prompted}；新宿主读回仍是禁用（数据保留）', () => {
    const storage = memStorage();
    const a = createPluginHost({ persist: createPersist(storage) });
    expect(a.setEnabled(PLUGIN_IDS.dream, false)).toEqual({ ok: true, manifest: expect.anything() });
    expect(a.isEnabled(PLUGIN_IDS.dream)).toBe(false);
    const stored = JSON.parse(storage.data[PLUGIN_STATE_KEY]!);
    expect(stored.enabled[PLUGIN_IDS.dream]).toBe(false);
    expect(Array.isArray(stored.prompted)).toBe(true);
    // 重启（新宿主同一存储）→ 仍是禁用
    const b = createPluginHost({ persist: createPersist(storage) });
    expect(b.isEnabled(PLUGIN_IDS.dream)).toBe(false);
    // 再启用即恢复
    expect(b.setEnabled(PLUGIN_IDS.dream, true)).toEqual({ ok: true, manifest: expect.anything() });
    expect(b.isEnabled(PLUGIN_IDS.dream)).toBe(true);
  });

  it('首次启用需权限说明：未 confirmed → needsConfirm 且不启用不落盘；confirmed 后启用；之后再关再开不再弹', () => {
    const { host, storage } = isolatedHost();
    expect(host.needsPrompt(PLUGIN_IDS.autoDirector)).toBe(true);
    const r = host.setEnabled(PLUGIN_IDS.autoDirector, true);
    expect(r.ok).toBe(false);
    expect(r.needsConfirm).toBe(true);
    expect(r.reason).toBe('needs-confirm');
    expect(host.isEnabled(PLUGIN_IDS.autoDirector)).toBe(false);
    expect(storage.data[PLUGIN_STATE_KEY]).toBeUndefined();

    const r2 = host.setEnabled(PLUGIN_IDS.autoDirector, true, { confirmed: true });
    expect(r2.ok).toBe(true);
    expect(host.isEnabled(PLUGIN_IDS.autoDirector)).toBe(true);
    expect(host.needsPrompt(PLUGIN_IDS.autoDirector)).toBe(false);

    // 关掉再开：已告知过 → 不再 needsConfirm
    host.setEnabled(PLUGIN_IDS.autoDirector, false);
    expect(host.setEnabled(PLUGIN_IDS.autoDirector, true).ok).toBe(true);
    expect(host.isEnabled(PLUGIN_IDS.autoDirector)).toBe(true);
  });

  it('订阅：setEnabled 发布新快照；statusText 禁用时为「已禁用 · 启用可恢复」', () => {
    const { host } = isolatedHost();
    let n = 0;
    const off = host.subscribe(() => { n += 1; });
    host.setEnabled(PLUGIN_IDS.styleCard, false);
    expect(n).toBeGreaterThan(0);
    const item = host.getSnapshot().items.find((x) => x.id === PLUGIN_IDS.styleCard)!;
    expect(item.enabled).toBe(false);
    expect(item.statusText).toBe(DISABLED_NOTE);
    expect(DISABLED_NOTE).toBe('已禁用 · 启用可恢复');
    off();
  });
});

/* ============================ 宿主：第三方插件生命周期 + blocker 聚合 ============================ */

describe('E7 · 第三方插件：install→enable→disable→uninstall 全 Disposable', () => {
  const manifest: PluginManifest = {
    id: 'plugin-third-party',
    name: '示例第三方',
    summary: '测试用第三方插件',
    permissions: ['ui'],
    defaultEnabled: false,
  };

  it('启用跑 setup / 注册 blocker 并入 isBlocked；禁用跑 dispose / 撤 blocker / 保留状态；卸载删注册表与状态', () => {
    const { host, storage } = isolatedHost();
    let disposed = 0;
    let blocking = false;
    const def = definePlugin(manifest, (ctx) => {
      ctx.registerBlocker(() => blocking);
      return () => {
        disposed += 1;
      };
    });
    expect(host.register(def)).toBe(true);
    expect(host.register(def)).toBe(false); // 同 id 重复 → false
    expect(host.isRegistered(manifest.id)).toBe(true);
    expect(host.isEnabled(manifest.id)).toBe(false);
    expect(host.isBlocked()).toBe(false);

    // 启用（首次需确认）
    expect(host.setEnabled(manifest.id, true).needsConfirm).toBe(true);
    expect(host.setEnabled(manifest.id, true, { confirmed: true }).ok).toBe(true);
    expect(host.isEnabled(manifest.id)).toBe(true);
    blocking = true;
    expect(host.isBlocked()).toBe(true);

    // 禁用：dispose 跑一次、blocker 撤、状态保留（enabled=false）
    expect(host.setEnabled(manifest.id, false).ok).toBe(true);
    expect(disposed).toBe(1);
    expect(host.isBlocked()).toBe(false);
    expect(host.isRegistered(manifest.id)).toBe(true);
    expect(host.isEnabled(manifest.id)).toBe(false);
    expect(JSON.parse(storage.data[PLUGIN_STATE_KEY]!).enabled[manifest.id]).toBe(false);

    // 卸载：注册表无、状态键无、canUninstall 才允许
    expect(host.setEnabled(manifest.id, true, { confirmed: true }).ok).toBe(true);
    blocking = true;
    expect(host.uninstall(manifest.id)).toEqual({ ok: true });
    expect(host.isRegistered(manifest.id)).toBe(false);
    expect(host.isBlocked()).toBe(false);
    expect(JSON.parse(storage.data[PLUGIN_STATE_KEY]!).enabled[manifest.id]).toBeUndefined();
    expect(JSON.parse(storage.data[PLUGIN_STATE_KEY]!).prompted).not.toContain(manifest.id);
  });

  it('内置插件不可卸载（reason=builtin）', () => {
    const { host } = isolatedHost();
    expect(host.uninstall(PLUGIN_IDS.dream)).toEqual({ ok: false, reason: 'builtin' });
    expect(host.isRegistered(PLUGIN_IDS.dream)).toBe(true);
  });
});

/* ============================ 设置 → 插件 卡片 ============================ */

describe('E7 · 设置 → 插件（唯一管理入口）', () => {
  function setup(actions: Partial<SettingsActions> = {}) {
    const stack = createLayerStack({ history: null });
    const host = createReactDialogHost(stack);
    const handle = host.register({ id: 'settings', layer: 'settings' });
    const acts: SettingsActions = { openLog: vi.fn(), ...actions };
    const utils = renderWithServices(<SettingsDialog host={host} actions={acts} />);
    act(() => handle.open());
    return { stack, host, handle, acts, ...utils };
  }

  it('出现「插件」段 + 6 张卡：名字 / 一句话作用 / 权限徽章 title=完整句 / 开关 / 状态行', async () => {
    const { acts } = setup({ setPluginEnabled: vi.fn() });
    await screen.findByText('插件');
    expect(document.getElementById('pluginsTitle')!.textContent).toBe('插件');
    const cards = Array.from(document.querySelectorAll('#pluginsList .plg-card'));
    expect(cards.length).toBe(6);
    for (const c of cards) {
      expect(c.querySelector('.plg-name')!.textContent!.length).toBeGreaterThan(0);
      expect(c.querySelector('.plg-summary')!.textContent!.length).toBeGreaterThan(5);
      expect(c.querySelector('.plg-badges .plg-badge')).not.toBeNull();
      expect(c.querySelector('.ui-switch')).not.toBeNull();
      expect(c.querySelector('.plg-status')).not.toBeNull();
    }
    // 徽章 title = 权限完整句
    const dreamCard = document.querySelector(`.plg-card[data-plugin-id="${PLUGIN_IDS.dream}"]`)!;
    const badges = Array.from(dreamCard.querySelectorAll('.plg-badge'));
    expect(badges.map((b) => b.getAttribute('title'))).toEqual([
      PERMISSION_COPY.ui,
      PERMISSION_COPY.llm,
    ]);
    expect(badges.map((b) => b.textContent)).toEqual(['界面', '模型额度']);
    // 内置插件没有卸载按钮
    expect(document.querySelectorAll('#pluginsList .plg-uninstall').length).toBe(0);

    // 点默认开销 → setPluginEnabled(id, false, {confirmed:false})
    const sw = dreamCard.querySelector('.ui-switch')!;
    expect(sw.getAttribute('aria-checked')).toBe('true');
    act(() => {
      fireEvent.click(sw);
    });
    expect(acts.setPluginEnabled).toHaveBeenCalledWith(PLUGIN_IDS.dream, false, { confirmed: false });
  });

  it('禁用态卡片标「已禁用 · 启用可恢复」；locked 的开关置灰', async () => {
    act(() => {
      pluginHost.setEnabled(PLUGIN_IDS.dream, false);
    });
    const { acts } = setup({ setPluginEnabled: vi.fn() });
    await screen.findByText('插件');
    const dreamCard = document.querySelector(`.plg-card[data-plugin-id="${PLUGIN_IDS.dream}"]`)!;
    expect(dreamCard.getAttribute('data-enabled')).toBe('false');
    expect(dreamCard.querySelector('.plg-status')!.textContent).toBe(DISABLED_NOTE);
    expect(dreamCard.querySelector('.ui-switch')!.getAttribute('aria-checked')).toBe('false');
    expect(acts.setPluginEnabled).toBeDefined();

    const tl = document.querySelector(`.plg-card[data-plugin-id="${PLUGIN_IDS.themeLayout}"]`)!;
    const tlSw = tl.querySelector('.ui-switch')!;
    expect(tlSw.getAttribute('aria-disabled')).toBe('true');
    expect(tlSw.hasAttribute('data-disabled')).toBe(true);
    expect(tl.getAttribute('data-enabled')).toBe('true');
  });
});

/* ============================ 门控：禁用 = 入口消失 / 行为早退 / 无残留 ============================ */

describe('E7 · 门控（禁用后入口消失、行为早退；再启用即恢复）', () => {
  function mountEntryButtons(): void {
    for (const [id, tag] of [
      ['btnDream', 'button'],
      ['mDreamBtn', 'button'],
      ['btnExport', 'button'],
      ['btnExportM', 'button'],
    ] as Array<[string, string]>) {
      const el = document.createElement(tag);
      el.id = id;
      document.body.appendChild(el);
    }
  }

  it('createPluginsCommands：开关变化即同步 #btnDream/#mDreamBtn/#btnExport/#btnExportM 的 hidden', () => {
    mountEntryButtons();
    const ctx: any = { commands: {} };
    const p = createPluginsCommands(ctx, {});
    const el = (id: string) => document.getElementById(id)!;
    expect(el('btnDream').hidden).toBe(false);
    expect(el('mDreamBtn').hidden).toBe(false);
    expect(el('btnExport').hidden).toBe(false);
    expect(el('btnExportM').hidden).toBe(false);

    act(() => {
      pluginHost.setEnabled(PLUGIN_IDS.dream, false);
    });
    expect(el('btnDream').hidden).toBe(true);
    expect(el('mDreamBtn').hidden).toBe(true);
    expect(el('btnExport').hidden).toBe(false);

    act(() => {
      pluginHost.setEnabled(PLUGIN_IDS.export, false);
    });
    expect(el('btnExport').hidden).toBe(true);
    expect(el('btnExportM').hidden).toBe(true);

    // 再启用即恢复
    act(() => {
      pluginHost.setEnabled(PLUGIN_IDS.dream, true, { confirmed: true });
      pluginHost.setEnabled(PLUGIN_IDS.export, true, { confirmed: true });
    });
    expect(el('btnDream').hidden).toBe(false);
    expect(el('btnExport').hidden).toBe(false);
    expect(p.isEnabled(PLUGIN_IDS.dream)).toBe(true);
  });

  it('禁用梦境时若开着 → closeDream（在途取消）；且 openDream 早退不打开', () => {
    const closed = vi.fn();
    const ctx: any = {
      commands: {
        dream: { isOpen: () => true, closeDream: closed },
        ghost: { updateGhostPill: vi.fn() },
      },
    };
    createPluginsCommands(ctx, {});
    act(() => {
      pluginHost.setEnabled(PLUGIN_IDS.dream, false);
    });
    expect(closed).toHaveBeenCalledTimes(1);

    // setEnabled 门面：启用流程走 openConfirmDlg（首次）后 confirmed 再落地
    const opened: Array<{ title: string; desc: string; cb: () => void }> = [];
    ctx.commands.system = {
      openConfirmDlg: (title: string, desc: string, cb: () => void) => opened.push({ title, desc, cb }),
    };
    const p = createPluginsCommands(ctx, {});
    const r = p.setEnabled(PLUGIN_IDS.ragTools, true);
    expect(r.needsConfirm).toBe(true);
    expect(opened.length).toBe(1);
    expect(opened[0]!.title).toContain('拆书');
    expect(opened[0]!.desc).toContain(PLUGIN_PROMPT_FOOT);
    expect(opened[0]!.desc).toContain(PERMISSION_COPY.net);
    expect(pluginHost.isEnabled(PLUGIN_IDS.ragTools)).toBe(false);
    opened[0]!.cb();
    expect(pluginHost.isEnabled(PLUGIN_IDS.ragTools)).toBe(true);
    // 卸载内置：拒绝
    expect(p.uninstall(PLUGIN_IDS.dream)).toEqual({ ok: false, reason: 'builtin' });
  });

  it('禁用时若有未保存状态先确认：梦境未合并步骤 > 0 → 弹确认；取消/确认语义；无未保存态直接关', () => {
    mountEntryButtons();
    let dreamOpen = true;
    let history = [{ title: '第 1 步' }, { title: '第 2 步' }];
    let closed = 0;
    const confirms: Array<{ title: string; desc: string; cb: () => void }> = [];
    const ctx: any = {
      commands: {
        dream: {
          isOpen: () => dreamOpen,
          getDream: () => (dreamOpen ? { history } : null),
          closeDream: () => { closed += 1; dreamOpen = false; },
        },
        ghost: { updateGhostPill: vi.fn() },
        system: { openConfirmDlg: (title: string, desc: string, cb: () => void) => confirms.push({ title, desc, cb }) },
      },
    };
    const p = createPluginsCommands(ctx, {});
    // 有 2 步未合并：不直接关，先弹确认
    const r = p.setEnabled(PLUGIN_IDS.dream, false);
    expect(r.needsConfirm).toBe(true);
    expect(confirms.length).toBe(1);
    expect(confirms[0]!.title).toBe('关闭「梦境模式」？');
    expect(confirms[0]!.desc).toContain('2 步还没合并');
    expect(confirms[0]!.desc).toContain('正文一个字不动');
    expect(dreamOpen).toBe(true);
    expect(pluginHost.isEnabled(PLUGIN_IDS.dream)).toBe(true);
    // 确认后才真的关
    confirms[0]!.cb();
    expect(dreamOpen).toBe(false);
    expect(closed).toBe(1);
    expect(pluginHost.isEnabled(PLUGIN_IDS.dream)).toBe(false);
    expect(document.getElementById('btnDream')!.hidden).toBe(true);

    // 再启用恢复；这次「开着但一步没选」→ 仍需确认（提示文案换一句，不承诺保留步骤）
    pluginHost.setEnabled(PLUGIN_IDS.dream, true, { confirmed: true });
    dreamOpen = true;
    history = [];
    const r2 = p.setEnabled(PLUGIN_IDS.dream, false);
    expect(r2.needsConfirm).toBe(true);
    expect(confirms.length).toBe(2);
    expect(confirms[1]!.desc).toContain('没选完');
    confirms[1]!.cb();
    expect(pluginHost.isEnabled(PLUGIN_IDS.dream)).toBe(false);

    // 梦境没开（无未保存态）→ 直接关，不弹确认
    pluginHost.setEnabled(PLUGIN_IDS.dream, true, { confirmed: true });
    dreamOpen = false;
    const before = confirms.length;
    expect(p.setEnabled(PLUGIN_IDS.dream, false).ok).toBe(true);
    expect(confirms.length).toBe(before);
    expect(pluginHost.isEnabled(PLUGIN_IDS.dream)).toBe(false);
  });

  it('静态门控点：openDream / openExport / openStylePanel 首部按插件开关早退；⌘⇧D 检查 isEnabled(plugin-dream)', () => {
    expect(DREAM_TS).toMatch(/function openDream\(\): void \{[\s\S]{0,200}plugins[\s\S]{0,120}PLUGIN_IDS\.dream/);
    expect(SYSTEM_TS).toMatch(/function openExport\(\) \{[\s\S]{0,200}plugin-export/);
    const drawerTs = readFileSync('apps/dream-shell/src/shell/commands/continuation-drawer.ts', 'utf8');
    expect(drawerTs).toMatch(/function openStylePanel\([\s\S]{0,200}plugin-style-card/);
    expect(SESSION_TS).toContain("isEnabled('plugin-dream')");
    // 点击入口的接线仍保留（入口消失靠 hidden，不删监听）
    expect(DREAM_TS).toContain("$('#btnDream').addEventListener('click', openDream);");
    expect(SESSION_TS).toContain("mDreamBtn.addEventListener('click'");
    expect(APP_JS).toContain('ctx.commands.plugins = createPluginsCommands(ctx, commandsDeps);');
  });

  it('shell.css 的 [hidden] 覆盖规则在（顶栏/手机/梦境界面本身是 inline-flex + !important）', () => {
    expect(SHELL_CSS).toContain('.dream-entry[hidden]');
    expect(SHELL_CSS).toContain('.m-only[hidden]');
    expect(SHELL_CSS).toContain('.top-btn[hidden]');
  });
});

/* ============================ 记账：每次梦境选择都记账（幂等） ============================ */

describe('E7 · 梦境选择记账（kind=pick，幂等）', () => {
  it('recordChoice（kind=pick）重复写同锚点同时间桶 → 只 1 条；不同步 → 新事件', async () => {
    const st = memStorage();
    const repo = createLocalStyleCardRepo({ getBookId: () => 'local', getSamples: () => [], storage: st });
    const input = {
      kind: 'pick' as const,
      workId: 'book-1',
      anchorRef: { docId: 'd1', paraId: 'dream', at: 2 },
      createdAt: 1_700_000_000_000,
      meta: { source: 'dream', label: '顺着写' },
    };
    expect((await recordChoice(input, { styleCard: repo })).ok).toBe(true);
    expect((await recordChoice(input, { styleCard: repo })).ok).toBe(true);
    const stored = JSON.parse(st.data[STYLE_STORAGE_KEYS.choices] ?? '[]');
    expect(stored.length).toBe(1);
    expect(stored[0].kind).toBe('pick');
    expect(stored[0].meta).toEqual({ source: 'dream', label: '顺着写' });

    // 下一步（at 不同）→ 新事件
    await recordChoice({ ...input, anchorRef: { docId: 'd1', paraId: 'dream', at: 3 } }, { styleCard: repo });
    expect(JSON.parse(st.data[STYLE_STORAGE_KEYS.choices] ?? '[]').length).toBe(2);
  });

  it('dream.ts：chooseOption 与 submitIdea 都调 noteDreamChoice → recordChoice，kind=pick', () => {
    expect(DREAM_TS).toContain('recordChoice(');
    expect(DREAM_TS).toContain("kind: 'pick'");
    expect(DREAM_TS).toContain('noteDreamChoice(stepAt');
    expect((DREAM_TS.match(/noteDreamChoice\(stepAt/g) ?? []).length).toBe(2);
  });
});
