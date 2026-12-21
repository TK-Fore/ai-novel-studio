import { describe, expect, it } from 'vitest';
import {
  buildVersion,
  bytesLabel,
  createUpdater,
  describeState,
  progressPercent,
  type DownloadEventLike,
  type UpdateHandleLike,
  type UpdateState,
  type UpdaterDeps,
} from '../shell/app-updater.js';

/** 假更新句柄：按脚本触发下载事件，便于断言进度与重启调用。 */
function fakeUpdate(version: string, opts: {
  body?: string;
  events?: DownloadEventLike[];
  failDownload?: string;
  onClose?: () => void;
} = {}): UpdateHandleLike & { closed: boolean; installs: number } {
  const handle = {
    version,
    body: opts.body,
    closed: false,
    installs: 0,
    async close() {
      handle.closed = true;
      opts.onClose?.();
    },
    async downloadAndInstall(onEvent?: (e: DownloadEventLike) => void) {
      handle.installs += 1;
      for (const e of opts.events ?? []) onEvent?.(e);
      if (opts.failDownload) throw new Error(opts.failDownload);
    },
  };
  return handle;
}

function collect() {
  const seen: UpdateState[] = [];
  return { seen, onChange: (s: UpdateState) => seen.push(s) };
}

describe('app-updater · 版本号与格式化工具', () => {
  it('buildVersion 在无构建期注入时回落到 0.0.0（不抛错）', () => {
    expect(buildVersion()).toBe('0.0.0');
  });

  it('progressPercent：有总长算百分比并夹在 0–100，未知总长返回 null', () => {
    expect(progressPercent(50, 200)).toBe(25);
    expect(progressPercent(200, 200)).toBe(100);
    expect(progressPercent(400, 200)).toBe(100);
    expect(progressPercent(-5, 200)).toBeNull();
    expect(progressPercent(50, null)).toBeNull();
    expect(progressPercent(50, 0)).toBeNull();
    expect(progressPercent(50, Number.NaN)).toBeNull();
  });

  it('bytesLabel 给 B / KB / MB 且异常值兜到 0 B', () => {
    expect(bytesLabel(0)).toBe('0 B');
    expect(bytesLabel(-1)).toBe('0 B');
    expect(bytesLabel(Number.NaN)).toBe('0 B');
    expect(bytesLabel(512)).toBe('512 B');
    expect(bytesLabel(1536)).toBe('1.5 KB');
    expect(bytesLabel(5 * 1024 * 1024)).toBe('5 MB');
  });
});

describe('app-updater · describeState（状态 → 视图纯映射）', () => {
  const base = { currentVersion: '0.2.0' };

  it('idle：主按钮是「立即检查」，副按钮「稍后」', () => {
    const v = describeState({ kind: 'idle', ...base });
    expect(v.versionText).toBe('v0.2.0');
    expect(v.dotNew).toBe(false);
    expect(v.statusText).toBe('检查更新');
    expect(v.primaryLabel).toBe('立即检查');
    expect(v.primaryAction).toBe('check');
    expect(v.primaryEnabled).toBe(true);
    expect(v.secondaryLabel).toBe('稍后');
    expect(v.meta).toContainEqual(['当前版本', 'v0.2.0']);
  });

  it('unsupported：明说网页版不支持自动更新，主按钮只是关闭', () => {
    const v = describeState({ kind: 'unsupported', ...base });
    expect(v.desc).toContain('网页版不支持自动更新');
    expect(v.meta).toContainEqual(['运行环境', '浏览器（无桌面更新通道）']);
    expect(v.primaryAction).toBe('close');
    expect(v.statusBusy).toBe(false);
  });

  it('checking：文案「检查中…」且按钮禁用、忙碌', () => {
    const v = describeState({ kind: 'checking', ...base });
    expect(v.statusText).toBe('检查中…');
    expect(v.statusBusy).toBe(true);
    expect(v.primaryEnabled).toBe(false);
    expect(v.primaryAction).toBe('none');
  });

  it('up-to-date：显示已是最新版本，两个版本号一致', () => {
    const v = describeState({ kind: 'up-to-date', ...base });
    expect(v.statusText).toBe('检查更新');
    expect(v.desc).toContain('已是最新版本');
    expect(v.meta).toContainEqual(['最新版本', 'v0.2.0']);
    expect(v.dotNew).toBe(false);
  });

  it('available：亮圆点、显示真实版本与 release notes、主按钮立即更新', () => {
    const v = describeState({
      kind: 'available',
      ...base,
      version: '0.3.0',
      body: '### 新增\n- 书架多书支持',
    });
    expect(v.dotNew).toBe(true);
    expect(v.statusText).toBe('有新版本');
    expect(v.statusTitle).toContain('v0.3.0');
    expect(v.desc).toContain('v0.3.0');
    expect(v.notes).toBe('### 新增\n- 书架多书支持');
    expect(v.primaryLabel).toBe('立即更新');
    expect(v.primaryAction).toBe('install');
  });

  it('downloading：有总长显示百分比，未知总长显示已下载字节', () => {
    const withTotal = describeState({
      kind: 'downloading', ...base, version: '0.3.0', received: 3 * 1024 * 1024, total: 6 * 1024 * 1024,
    });
    expect(withTotal.statusText).toBe('下载 50%');
    expect(withTotal.primaryLabel).toBe('下载中 50%');
    expect(withTotal.primaryEnabled).toBe(false);
    expect(withTotal.statusBusy).toBe(true);
    expect(withTotal.dotNew).toBe(true);

    const noTotal = describeState({
      kind: 'downloading', ...base, version: '0.3.0', received: 2048, total: null,
    });
    expect(noTotal.statusText).toBe('下载中…');
    expect(noTotal.desc).toContain('2 KB');
  });

  it('installing / installed：不再接受点击，安装完提示重启', () => {
    const installing = describeState({ kind: 'installing', ...base, version: '0.3.0' });
    expect(installing.statusText).toBe('安装中…');
    expect(installing.primaryEnabled).toBe(false);
    expect(installing.primaryAction).toBe('none');

    const installed = describeState({ kind: 'installed', ...base, version: '0.3.0' });
    expect(installed.statusText).toBe('已更新');
    expect(installed.desc).toContain('重启');
    expect(installed.primaryAction).toBe('close');
  });

  it('error：检查失败给「重试」并回到 check，install 失败也给「重试」但重试安装', () => {
    const checkErr = describeState({ kind: 'error', ...base, stage: 'check', message: 'timeout' });
    expect(checkErr.statusText).toBe('检查失败');
    expect(checkErr.statusTitle).toContain('重试');
    expect(checkErr.primaryLabel).toBe('重试');
    expect(checkErr.primaryAction).toBe('check');
    expect(checkErr.primaryEnabled).toBe(true);
    expect(checkErr.meta).toContainEqual(['错误信息', 'timeout']);
    expect(checkErr.statusBusy).toBe(false);

    const installErr = describeState({ kind: 'error', ...base, stage: 'install', message: '签名校验失败' });
    expect(installErr.statusTitle).toContain('重试下载');
    expect(installErr.primaryAction).toBe('install');
    expect(installErr.meta).toContainEqual(['失败环节', '下载 / 安装']);
  });

  it('版本号缺失时不显示「vundefined」', () => {
    const v = describeState({ kind: 'idle', currentVersion: '' });
    expect(v.versionText).toBe('v—');
    expect(v.meta).toContainEqual(['当前版本', 'v—']);
  });
});

describe('app-updater · createUpdater 流程', () => {
  /** 桌面环境默认依赖（按需覆盖）。 */
  const desktopDeps = (overrides: Partial<UpdaterDeps> = {}): Partial<UpdaterDeps> => ({
    isDesktop: () => true,
    getVersion: async () => '0.2.0',
    check: async () => null,
    relaunch: async () => undefined,
    ...overrides,
  });

  it('浏览器环境 init → unsupported，且 check 不会再发请求', async () => {
    let checks = 0;
    const updater = createUpdater({
      deps: {
        isDesktop: () => false,
        getVersion: async () => '0.2.0',
        check: async () => {
          checks += 1;
          return null;
        },
      },
    });
    expect(await updater.init()).toEqual({ kind: 'unsupported', currentVersion: '0.2.0' });
    expect((await updater.check()).kind).toBe('unsupported');
    expect(checks).toBe(0);
    const view = describeState(updater.state);
    expect(view.desc).toContain('网页版不支持自动更新');
  });

  it('getVersion 失败时回落构建期版本，不让 init 抛错', async () => {
    const updater = createUpdater({
      deps: {
        isDesktop: () => true,
        getVersion: async () => {
          throw new Error('no tauri');
        },
        check: async () => null,
      },
    });
    const state = await updater.init();
    expect(state.kind).toBe('idle');
    expect(state.currentVersion).toBe(buildVersion());
  });

  it('无更新 → up-to-date；有更新 → available（带 body / version）', async () => {
    const none = createUpdater({ deps: desktopDeps() });
    expect((await none.check()).kind).toBe('up-to-date');

    const handle = fakeUpdate('0.3.0', { body: '  修复若干问题  ' });
    const some = createUpdater({ deps: desktopDeps({ check: async () => handle }) });
    const state = await some.check();
    expect(state).toEqual({ kind: 'available', currentVersion: '0.2.0', version: '0.3.0', body: '修复若干问题' });
  });

  it('check 失败 → error(stage=check)，消息截断到 300 字且不抛错', async () => {
    const updater = createUpdater({
      deps: desktopDeps({
        check: async () => {
          throw new Error('x'.repeat(500));
        },
      }),
      checkTimeoutMs: 1234,
    });
    const state = await updater.check();
    expect(state.kind).toBe('error');
    if (state.kind !== 'error') return;
    expect(state.stage).toBe('check');
    expect(state.message.length).toBeLessThanOrEqual(301);
    expect(describeState(state).primaryAction).toBe('check');
  });

  it('check 把超时传给插件（死代理下能尽快失败）', async () => {
    const seen: number[] = [];
    const updater = createUpdater({
      deps: {
        isDesktop: () => true,
        getVersion: async () => '0.2.0',
        check: async (opts) => {
          seen.push(opts.timeout);
          return null;
        },
      },
      checkTimeoutMs: 9999,
    });
    await updater.check();
    expect(seen).toEqual([9999]);
  });

  it('install：Started/Progress/Finished 驱动进度，最后 relaunch 一次', async () => {
    const handle = fakeUpdate('0.3.0', {
      events: [
        { event: 'Started', data: { contentLength: 1000 } },
        { event: 'Progress', data: { chunkLength: 250 } },
        { event: 'Progress', data: { chunkLength: 250 } },
        { event: 'Finished' },
      ],
    });
    let relaunches = 0;
    const { seen, onChange } = collect();
    const updater = createUpdater({
      deps: { ...desktopDeps({ check: async () => handle }), relaunch: async () => { relaunches += 1; } },
      onChange,
    });
    await updater.check();
    const final = await updater.install();

    expect(final.kind).toBe('installed');
    expect(handle.installs).toBe(1);
    expect(relaunches).toBe(1);
    const downloading = seen.filter((s) => s.kind === 'downloading');
    expect(downloading.length).toBeGreaterThanOrEqual(3);
    expect(downloading[downloading.length - 1]).toEqual({
      kind: 'downloading', currentVersion: '0.2.0', version: '0.3.0', received: 500, total: 1000,
    });
    expect(seen.some((s) => s.kind === 'installing')).toBe(true);
  });

  it('install 失败 → error(stage=install)，不调 relaunch，且保留句柄以便重试', async () => {
    const handle = fakeUpdate('0.3.0', { failDownload: '签名校验失败' });
    let relaunches = 0;
    const updater = createUpdater({
      deps: { ...desktopDeps({ check: async () => handle }), relaunch: async () => { relaunches += 1; } },
    });
    await updater.check();
    const state = await updater.install();
    expect(state).toEqual({ kind: 'error', currentVersion: '0.2.0', stage: 'install', message: '签名校验失败' });
    expect(relaunches).toBe(0);
    // 重试仍是安装（而不是重新检查）
    await updater.install();
    expect(handle.installs).toBe(2);
  });

  it('安装成功但 relaunch 失败 → error 提示手动重启', async () => {
    const handle = fakeUpdate('0.3.0');
    const updater = createUpdater({
      deps: {
        ...desktopDeps({ check: async () => handle }),
        relaunch: async () => {
          throw new Error('process 插件不可用');
        },
      },
    });
    await updater.check();
    const state = await updater.install();
    expect(state.kind).toBe('error');
    if (state.kind !== 'error') return;
    expect(state.message).toContain('更新已安装，但重启失败');
    expect(state.message).toContain('手动退出后重新打开');
  });

  it('没有待安装句柄时 install() 退化为一次检查（弹层「重试」路径）', async () => {
    let checks = 0;
    const updater = createUpdater({
      deps: desktopDeps({
        check: async () => {
          checks += 1;
          return null;
        },
      }),
    });
    const state = await updater.install();
    expect(checks).toBe(1);
    expect(state.kind).toBe('up-to-date');
  });

  it('重复 check 会释放上一次的更新句柄（避免 Rust 侧资源泄漏）', async () => {
    const first = fakeUpdate('0.3.0');
    const second = fakeUpdate('0.4.0');
    let round = 0;
    const updater = createUpdater({
      deps: desktopDeps({
        check: async () => {
          round += 1;
          return round === 1 ? first : second;
        },
      }),
    });
    await updater.check();
    const state = await updater.check();
    expect(first.closed).toBe(true);
    expect(state.kind).toBe('available');
    if (state.kind === 'available') expect(state.version).toBe('0.4.0');
  });

  it('忙碌期间重复点击 check / install 直接返回当前状态，不重复发请求', async () => {
    let checks = 0;
    let release: (value: UpdateHandleLike | null) => void = () => undefined;
    const updater = createUpdater({
      deps: desktopDeps({
        check: () => {
          checks += 1;
          return new Promise<UpdateHandleLike | null>((res) => {
            release = res;
          });
        },
      }),
    });
    const running = updater.check();
    expect(updater.state.kind).toBe('checking');
    // 让 init() 的微任务跑完，插件请求真正发出
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(checks).toBe(1);
    const second = await updater.check();
    expect(second.kind).toBe('checking');
    expect(checks).toBe(1);
    release(null);
    expect((await running).kind).toBe('up-to-date');
    expect(checks).toBe(1);
  });
});
