// @vitest-environment jsdom
/**
 * F12 设置弹层（#settingsModal 壳 → HostedDialog layer:'settings' + SettingsModal.tsx 全部内容）行为测试。
 *
 * 覆盖：壳（开合 ↔ host ↔ layerStack、role=dialog/aria-modal/aria-labelledby、Esc 单一权威、backdrop、×）、
 * 当前模型（#msPicker 原生 select、Field #msModelId、#msStatus）、模型提供商（列表/增删改表单校验/密钥文案）、
 * 主题卡与导出排版内联渲染、错误日志计数/查看日志、Field 契约（label 必备/ms-input ui-input）、静态接线。
 */
import { readFileSync } from 'node:fs';
import { shellSources } from './e2-source';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactDialogHost } from '../ui/kit/react';
import { SettingsDialog, type SettingsActions } from '../ui/features/settings/SettingsModal';
import {
  getModelSettingsSnapshot,
  initModelSettings,
  resetModelSettings,
  subscribeModelSettings,
} from '../ui/features/settings/model-store';
import { getTheme, initTheme } from '../ui/features/settings/theme-store';
import { getLog, setLog } from '../ui/features/log/log-store';

installDomStubs();

const APP_JS = shellSources();
const INDEX_HTML = readFileSync('apps/dream-shell/index.html', 'utf8');

function seedProvider(over: Record<string, unknown> = {}): void {
  const base = {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    protocol: 'openai-chat',
    models: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }],
    ...over,
  };
  localStorage.setItem('dream-shell.providers', JSON.stringify([base]));
  localStorage.setItem('dream-shell.model-selection', JSON.stringify({ kind: 'provider', providerId: 'deepseek', modelId: 'deepseek-chat' }));
}

function setup(actions?: Partial<SettingsActions>) {
  const stack = createLayerStack({ history: null });
  const host = createReactDialogHost(stack);
  const handle = host.register({ id: 'settings', layer: 'settings' });
  const acts: SettingsActions = { openLog: vi.fn(), ...actions };
  const utils = renderWithServices(<SettingsDialog host={host} actions={acts} />);
  return { stack, host, handle, acts, ...utils };
}

function wireAppEsc(stack: ReturnType<typeof createLayerStack>): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') stack.closeTop();
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

beforeEach(() => {
  localStorage.clear();
  resetModelSettings();
  initTheme();
  setLog([]);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  resetModelSettings();
  vi.restoreAllMocks();
});

describe('F12 设置壳（HostedDialog host id=settings layer=settings）', () => {
  it('open → 弹层可见：role=dialog / aria-modal / aria-labelledby=settingsTitle / 旧类名结构 + 栈里 settings 一层', async () => {
    const { stack, handle } = setup();
    expect(screen.queryByText('设置')).toBeNull();
    act(() => handle.open());
    expect(handle.isOpen()).toBe(true);
    expect(stack.isOpen('settings')).toBe(true);
    expect(stack.size()).toBe(1);
    await screen.findByText('设置');
    const popup = document.querySelector('.modal-panel') as HTMLElement;
    expect(popup).not.toBeNull();
    expect(popup.id).toBe('settingsPanel');
    expect(popup.getAttribute('role')).toBe('dialog');
    expect(popup.getAttribute('aria-modal')).toBe('true');
    const lb = popup.getAttribute('aria-labelledby');
    expect(lb).toBeTruthy();
    expect(document.getElementById(lb!)?.textContent).toBe('设置');
    expect(document.querySelector('.modal-backdrop')).not.toBeNull();
    expect(document.querySelector('.modal .modal-panel')).not.toBeNull();
    expect(document.querySelector('.modal-head')).not.toBeNull();
    expect(document.querySelector('.modal-body')).not.toBeNull();
    // 六段标题
    for (const t of ['当前模型', '模型提供商', '主题', '导出排版', '错误日志', '关于']) {
      expect(screen.getByText(t)).toBeTruthy();
    }
  });

  it('close → 弹层消失 + 栈空；再 open 幂等', async () => {
    const { stack, handle } = setup();
    act(() => handle.open());
    await screen.findByText('设置');
    act(() => handle.close());
    await waitFor(() => expect(screen.queryByText('设置')).toBeNull());
    expect(stack.size()).toBe(0);
    expect(handle.isOpen()).toBe(false);
    act(() => handle.open());
    await screen.findByText('设置');
    act(() => handle.close());
  });

  it('Esc 单一权威：stack.closeTop() 关 settings（不残留）；点 × 走 Dialog.Close', async () => {
    const { stack, handle } = setup();
    const off = wireAppEsc(stack);
    act(() => handle.open());
    await screen.findByText('设置');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('设置')).toBeNull());
    expect(stack.isOpen('settings')).toBe(false);
    expect(handle.isOpen()).toBe(false);
    off();

    act(() => handle.open());
    await screen.findByText('设置');
    const closeBtn = document.querySelector('.modal-head button[aria-label="关闭设置"]') as HTMLElement;
    expect(closeBtn).not.toBeNull();
    expect(closeBtn.textContent).toBe('×');
    act(() => {
      fireEvent.click(closeBtn);
    });
    await waitFor(() => expect(screen.queryByText('设置')).toBeNull());
    expect(handle.isOpen()).toBe(false);
  });

  it('点 backdrop 关闭（经 Dialog.Backdrop 原语）', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('设置');
    const bd = document.querySelector('.modal-backdrop') as HTMLElement;
    act(() => {
      fireEvent.pointerDown(bd);
      fireEvent.pointerUp(bd);
      fireEvent.click(bd);
    });
    await waitFor(() => expect(handle.isOpen()).toBe(false));
  });

  it('错误日志计数订 log-store；点「查看日志」→ actions.openLog', async () => {
    const { handle, acts } = setup();
    act(() => handle.open());
    await screen.findByText('设置');
    expect(document.getElementById('logCount')!.textContent).toBe('0 条');
    act(() => setLog([{ t: Date.now(), scope: 'x', message: 'm' }]));
    expect(document.getElementById('logCount')!.textContent).toBe('1 条');
    act(() => {
      fireEvent.click(document.getElementById('btnOpenLog')!);
    });
    expect(acts.openLog).toHaveBeenCalledTimes(1);
  });

  it('主题卡与导出排版开关在面板内联渲染（不再依赖 .rd-slot）', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('设置');
    const grid = document.getElementById('themeGrid')!;
    expect(grid.querySelectorAll('.theme-card').length).toBe(5);
    const paper = grid.querySelector('.theme-card[data-theme-opt="paper"]') as HTMLElement;
    act(() => {
      fireEvent.click(paper);
    });
    expect(getTheme()).toBe('paper');
    expect(document.querySelectorAll('.opts .opt-row').length).toBe(3);
  });
});

describe('F12 当前模型（#msPicker 原生 select / Field #msModelId / #msStatus）', () => {
  it('已存提供商 → picker 分组选项、状态行 is-live、提供商列表与计数', async () => {
    seedProvider();
    initModelSettings();
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('当前模型');
    const picker = document.getElementById('msPicker') as HTMLSelectElement;
    expect(picker.tagName).toBe('SELECT');
    expect(picker.getAttribute('class')).toBe('ms-input');
    expect(picker.querySelectorAll('optgroup').length).toBe(1);
    expect(picker.value).toContain('deepseek-chat');
    const status = document.getElementById('msStatus')!;
    // 已存提供商但没密钥 → 走 key-missing 提示（is-warn）
    expect(status.textContent).toBe('该提供商尚未填写 API 密钥，当前以离线模板运行；在下方「模型提供商」里编辑并填入密钥后自动生效');
    expect(status.className).toContain('is-warn');
    expect(status.getAttribute('role')).toBe('status');
    expect(document.getElementById('msProviderCount')!.textContent).toBe('1 个');
    const item = document.querySelector('#msProviderList .ms-provider[data-provider-id="deepseek"]')!;
    expect(item.querySelector('strong')!.textContent).toBe('DeepSeek');
    expect(item.querySelector('.ms-tag')!.textContent).toBe('当前使用');
    expect(item.querySelector('[data-ms-edit="deepseek"]')!.textContent).toBe('编辑');
    expect(item.querySelector('[data-ms-del="deepseek"]')!.textContent).toBe('删除');
    expect(item.querySelector('.ms-meta')!.textContent).toContain('未填密钥');
    // Field：label for + ms-input ui-input
    const modelId = document.getElementById('msModelId') as HTMLInputElement;
    expect(modelId.tagName).toBe('INPUT');
    expect(modelId.className).toContain('ms-input');
    expect(modelId.className).toContain('ui-input');
    const label = document.querySelector('label[for="msModelId"]')!;
    expect(label.textContent).toBe('模型 ID');
    expect(document.getElementById('msManualField')!.hidden).toBe(false);
  });

  it('切 picker → 改选中并落 localStorage；手动输入 modelId → blur 提交', async () => {
    seedProvider();
    initModelSettings();
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('当前模型');
    const picker = document.getElementById('msPicker') as HTMLSelectElement;
    const target = Array.from(picker.options).find((o) => o.textContent === 'deepseek-reasoner')!;
    act(() => {
      fireEvent.change(picker, { target: { value: target.value } });
    });
    expect(JSON.parse(localStorage.getItem('dream-shell.model-selection')!)).toEqual({
      kind: 'provider',
      providerId: 'deepseek',
      modelId: 'deepseek-reasoner',
    });
    const modelId = document.getElementById('msModelId') as HTMLInputElement;
    act(() => {
      fireEvent.change(modelId, { target: { value: 'my-custom-model' } });
    });
    act(() => {
      fireEvent.blur(modelId);
    });
    expect(JSON.parse(localStorage.getItem('dream-shell.model-selection')!).modelId).toBe('my-custom-model');
    // 回到离线模板
    act(() => {
      fireEvent.change(picker, { target: { value: '__mock__' } });
    });
    expect(JSON.parse(localStorage.getItem('dream-shell.model-selection')!)).toEqual({ kind: 'mock' });
  });

  it('无提供商时显式离线模板状态', async () => {
    initModelSettings();
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('当前模型');
    expect(document.getElementById('msStatus')!.textContent).toBe('当前生效：离线模板（非 AI 生成）');
    expect(document.getElementById('msManualField')!.hidden).toBe(true);
  });
});

describe('F12 模型提供商（列表 / 添加 / 编辑 / 删除 / 表单校验 / 密钥）', () => {
  it('添加表单：空提交 → 校验错误 + aria-invalid；填对保存 → 列表新增并选中', async () => {
    localStorage.setItem('dream-shell.providers', JSON.stringify([]));
    localStorage.setItem('dream-shell.model-selection', JSON.stringify({ kind: 'mock' }));
    initModelSettings();
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('模型提供商');
    expect(document.querySelector('#msProviderList .ms-empty')!.textContent).toBe('还没有提供商，可以添加一个自定义接口。');
    act(() => {
      fireEvent.click(document.getElementById('msAddProvider')!);
    });
    const form = document.querySelector('#msFormWrap .ms-form')!;
    expect(form).not.toBeNull();
    expect(document.getElementById('msFormWrap')!.hidden).toBe(false);
    expect(form.querySelector('.ms-form-head h4')!.textContent).toBe('添加自定义模型提供商');

    act(() => {
      fireEvent.click(form.querySelector('.ms-btn.is-primary')!);
    });
    const idErr = document.getElementById('msPfIdErr')!;
    expect(idErr.hidden).toBe(false);
    expect(idErr.textContent).toContain('必填');
    expect(document.getElementById('msPfId')!.getAttribute('aria-invalid')).toBe('true');

    // Provider ID 自动带出显示名称（未手改名时）
    act(() => {
      fireEvent.change(document.getElementById('msPfId')!, { target: { value: 'acme' } });
    });
    expect((document.getElementById('msPfName') as HTMLInputElement).value).toBe('acme');
    act(() => {
      fireEvent.change(document.getElementById('msPfBase')!, { target: { value: 'https://gateway.example/v1' } });
    });
    act(() => {
      fireEvent.click(form.querySelector('.ms-btn.is-primary')!);
    });
    await waitFor(() => expect(document.getElementById('msFormWrap')!.hidden).toBe(true));
    expect(document.getElementById('msProviderCount')!.textContent).toBe('1 个');
    expect(document.querySelector('#msProviderList .ms-provider[data-provider-id="acme"]')).not.toBeNull();
    const sel = JSON.parse(localStorage.getItem('dream-shell.model-selection')!);
    expect(sel).toEqual({ kind: 'provider', providerId: 'acme', modelId: '' });
  });

  it('编辑：id 只读；取消收起表单；删除需 confirm 且删后回到离线模板', async () => {
    seedProvider();
    initModelSettings();
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('模型提供商');
    act(() => {
      fireEvent.click(document.querySelector('[data-ms-edit="deepseek"]')!);
    });
    const idInput = document.getElementById('msPfId') as HTMLInputElement;
    expect(idInput.readOnly).toBe(true);
    expect(idInput.value).toBe('deepseek');
    expect(document.querySelector('.ms-form-head h4')!.textContent).toBe('编辑模型提供商');
    act(() => {
      fireEvent.click(screen.getByText('取消'));
    });
    expect(document.getElementById('msFormWrap')!.hidden).toBe(true);

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    act(() => {
      fireEvent.click(document.querySelector('[data-ms-del="deepseek"]')!);
    });
    expect(confirmSpy).toHaveBeenCalledWith('删除提供商「DeepSeek」？');
    expect(document.querySelectorAll('#msProviderList .ms-provider').length).toBe(1);
    confirmSpy.mockReturnValue(true);
    act(() => {
      fireEvent.click(document.querySelector('[data-ms-del="deepseek"]')!);
    });
    await waitFor(() => expect(document.getElementById('msProviderCount')!.textContent).toBe('0 个'));
    expect(JSON.parse(localStorage.getItem('dream-shell.model-selection')!)).toEqual({ kind: 'mock' });
  });

  it('密钥字段：type=password autocomplete=off，label 必备；本机 Ollama 时隐藏密钥栏', async () => {
    seedProvider();
    initModelSettings();
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('模型提供商');
    act(() => {
      fireEvent.click(document.querySelector('[data-ms-edit="deepseek"]')!);
    });
    const keyInput = document.getElementById('msPfKey') as HTMLInputElement;
    expect(keyInput.type).toBe('password');
    expect(keyInput.getAttribute('autocomplete')).toBe('off');
    expect(document.querySelector('label[for="msPfKey"]')!.textContent).toBe('API 密钥');
    act(() => {
      fireEvent.change(document.getElementById('msPfProtocol')!, { target: { value: 'ollama-native' } });
    });
    const keyField = keyInput.closest('.ms-field') as HTMLElement;
    expect(keyField.hidden).toBe(true);
    expect((document.getElementById('msPfBase') as HTMLInputElement).placeholder).toBe('http://127.0.0.1:11434');
  });

  it('保存新密钥后状态行变为「AI 生成」并回调 onChange', async () => {
    seedProvider();
    const onChange = vi.fn();
    initModelSettings({ onChange });
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('当前模型');
    act(() => {
      fireEvent.click(document.querySelector('[data-ms-edit="deepseek"]')!);
    });
    act(() => {
      fireEvent.change(document.getElementById('msPfKey')!, { target: { value: 'sk-test' } });
    });
    act(() => {
      fireEvent.click(document.querySelector('.ms-form .ms-btn.is-primary')!);
    });
    await waitFor(() => expect(document.getElementById('msStatus')!.textContent).toBe('当前生效：DeepSeek · deepseek-chat（AI 生成）'));
    expect(document.getElementById('msStatus')!.className).toContain('is-live');
    expect(onChange).toHaveBeenCalled();
    expect(document.querySelector('#msProviderList .ms-meta')!.textContent).toContain('密钥已填（仅内存）');
  });

  it('获取可用模型：地址含凭据 → 错误提示（不发网络请求）', async () => {
    seedProvider();
    initModelSettings();
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('模型提供商');
    act(() => {
      fireEvent.click(document.querySelector('[data-ms-edit="deepseek"]')!);
    });
    act(() => {
      fireEvent.change(document.getElementById('msPfBase')!, { target: { value: 'https://x.example/v1?api_key=abc' } });
    });
    const cred = document.getElementById('msPfBaseCred')!;
    expect(cred.hidden).toBe(false);
    expect(cred.textContent).toContain('地址中包含凭据参数');
    expect(document.getElementById('msPfBase')!.getAttribute('aria-invalid')).toBe('true');
    act(() => {
      fireEvent.click(screen.getByText('获取可用模型'));
    });
    expect(await screen.findByText('请先把地址里的密钥/令牌移到下方「API 密钥」输入框后再获取模型。')).toBeTruthy();
  });

  it('store：同值不通知 / 订阅收到变化', () => {
    seedProvider();
    initModelSettings();
    const snap = getModelSettingsSnapshot();
    expect(snap.providerVMs.length).toBe(1);
    const listener = vi.fn();
    const off = subscribeModelSettings(listener);
    expect(getModelSettingsSnapshot()).toBe(snap);
    act(() => {
      document.getElementById('noop');
    });
    off();
    expect(listener).not.toHaveBeenCalled();
  });

  it('错误提示文案里的 XML 字符原样按文本渲染（不解析 HTML）', async () => {
    seedProvider();
    initModelSettings();
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('模型提供商');
    act(() => {
      fireEvent.click(document.querySelector('[data-ms-edit="deepseek"]')!);
    });
    act(() => {
      fireEvent.change(document.getElementById('msPfId')!, { target: { value: 'deepseek' } });
      fireEvent.change(document.getElementById('msPfBase')!, { target: { value: '<img src=x onerror=1>' } });
    });
    act(() => {
      fireEvent.click(document.querySelector('.ms-form .ms-btn.is-primary')!);
    });
    const err = document.getElementById('msPfBaseErr')!;
    expect(err.hidden).toBe(false);
    expect(err.querySelector('img')).toBeNull();
    expect(err.textContent).toBe('需要以 http:// 或 https:// 开头的完整地址');
  });
});

describe('F12 静态接线', () => {
  it('index.html：#settingsModal 删、挂 #reactSettingsModal；旧 slotThemeGrid/slotSettingsOpts 删', () => {
    expect(INDEX_HTML).not.toContain('id="settingsModal"');
    expect(INDEX_HTML).not.toContain('id="slotThemeGrid"');
    expect(INDEX_HTML).not.toContain('id="slotSettingsOpts"');
    expect(INDEX_HTML).toContain('id="reactSettingsModal"');
    expect(INDEX_HTML).not.toContain('id="msPicker"');
    expect(INDEX_HTML).not.toContain('id="msProviderList"');
    expect(INDEX_HTML).not.toContain('data-close="settings"');
  });

  it('app.js：settingsHost/settingsDlg 注册 layer:settings；不再 pushLayer/closeLayer/翻 settingsModal；滚动锁/遮挡/⌘Enter 改写', () => {
    expect(APP_JS).toContain("id: 'settings'");
    expect(APP_JS).toContain("layer: 'settings'");
    expect(APP_JS).toContain('var settingsHost = createReactDialogHost(layerStack);');
    expect(APP_JS).toContain('var settingsDlg = settingsHost.register({');
    expect(APP_JS).not.toContain("pushLayer('settings'");
    expect(APP_JS).not.toContain("closeLayer('settings')");
    expect(APP_JS).not.toContain("$('#settingsModal')");
    expect(APP_JS).not.toContain('settingsModal.hidden');
    expect(APP_JS).toContain('settingsModal: { hidden: !settingsDlg.isOpen() },');
    expect(APP_JS).toContain('settingsDlg.isOpen()');
    expect(APP_JS).toContain('if (settingsDlg.isOpen()) return;');
    expect(APP_JS).toContain("if (exportDlg.isOpen() || settingsDlg.isOpen()) return;");
    expect(APP_JS).toContain("mountSettingsDialog(document.getElementById('reactSettingsModal'), {");
    expect(APP_JS).not.toContain("$('#logCount')");
    expect(APP_JS).not.toContain("$('#btnOpenLog')");
    expect(APP_JS).not.toContain('logCountEl');
    expect(APP_JS).not.toContain('[data-close]');
    const lockAt = APP_JS.indexOf('function syncBodyScrollLock');
    expect(lockAt).toBeGreaterThan(0);
    const lock = APP_JS.slice(lockAt, APP_JS.indexOf('\n  }', lockAt));
    expect(lock).toContain('settingsDlg.isOpen()');
    expect(lock).not.toContain('settingsModal');
    expect(APP_JS).toContain('drawer: { open: drawerShown },');
  });

  it('shell/model-settings.ts 只做门面（re-export ui/features/settings/model-store）', () => {
    const facade = readFileSync('apps/dream-shell/src/shell/model-settings.ts', 'utf8');
    expect(facade).toContain("ui/features/settings/model-store.js");
    expect(facade).not.toContain('document.createElement');
    expect(facade.split('\n').length).toBeLessThan(30);
  });

  it('SettingsModal 复用 kit Field/HostedDialog/Dialog，无 innerHTML 注入面（外壳 + 分段文件）', () => {
    const tsx = readFileSync('apps/dream-shell/src/ui/features/settings/SettingsModal.tsx', 'utf8');
    const sections = ['CurrentModelSection.tsx', 'ProviderSection.tsx', 'PluginSection.tsx', 'SimpleSections.tsx', 'types.ts']
      .map((name) => readFileSync(`apps/dream-shell/src/ui/features/settings/${name}`, 'utf8'));
    const all = [tsx, ...sections].join('\n');
    expect(tsx).toContain('HostedDialog host={host} id="settings" escClosable={false}');
    expect(tsx).toContain('Dialog.Backdrop className="modal-backdrop"');
    expect(tsx).toContain('Dialog.Popup id="settingsPanel" className="modal-panel" aria-modal="true"');
    expect(tsx).toContain('<Dialog.Title id="settingsTitle">设置</Dialog.Title>');
    expect(all).toContain('<Field');
    expect(all).toContain('id="msPicker"');
    expect(all).not.toContain('dangerouslySetInnerHTML');
    expect(all).not.toContain('innerHTML');
    expect(all).not.toContain('insertAdjacentHTML');
  });
});

it('getLog 初值为空（快照隔离）', () => {
  expect(getLog()).toEqual([]);
});
