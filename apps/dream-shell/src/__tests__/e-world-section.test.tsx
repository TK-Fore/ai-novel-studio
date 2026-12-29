// @vitest-environment jsdom
/**
 * 设置弹窗「世界设定」段（最小录入入口）：行为测试。
 *
 * 覆盖：
 *  - 设置弹窗传了 addWorldEvent 才渲染该段（不传不影响既有六段 / 测试）；
 *  - 表单 6 字段 → 提交调用 actions.addWorldEvent(draft) → 成功清空三格、失败显示错误；
 *  - 快照（事件数 / tick / 六类计数 / 最近事件）订阅渲染；
 *  - 静态接线：app.js 建 repo、挂 commands/world、设置弹窗 actions 回注；不新增 layerStack 层。
 */
import { readFileSync } from 'node:fs';
import { shellSources } from './e2-source';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, installDomStubs, renderWithServices, screen, waitFor } from '../ui/test-utils';
import { createLayerStack } from '../ui/services/layer-stack';
import { createReactDialogHost } from '../ui/kit/react';
import { SettingsDialog, type SettingsActions } from '../ui/features/settings/SettingsModal';
import { getWorldUi, resetWorldUi, setWorldUi } from '../ui/features/world/world-store';

installDomStubs();

const APP_JS = shellSources();
const SOURCE = readFileSync('apps/dream-shell/src/ui/features/world/WorldEventSection.tsx', 'utf8');
const WORLD_TS = readFileSync('apps/dream-shell/src/shell/commands/world.ts', 'utf8');

function setup(actions: Partial<SettingsActions> = {}) {
  const stack = createLayerStack({ history: null });
  const host = createReactDialogHost(stack);
  const handle = host.register({ id: 'settings', layer: 'settings' });
  const acts: SettingsActions = { openLog: vi.fn(), ...actions };
  const utils = renderWithServices(<SettingsDialog host={host} actions={acts} />);
  return { stack, host, handle, acts, ...utils };
}

beforeEach(() => {
  resetWorldUi();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  resetWorldUi();
  vi.restoreAllMocks();
});

describe('设置弹窗 ·「世界设定」段', () => {
  it('未传 addWorldEvent 时不渲染该段（既有六段不受影响）', async () => {
    const { handle } = setup();
    act(() => handle.open());
    await screen.findByText('设置');
    expect(document.getElementById('worldEventSection')).toBeNull();
  });

  it('传了 addWorldEvent → 出现该段 + 6 个字段 + 初始空态', async () => {
    const { handle } = setup({ addWorldEvent: vi.fn() });
    act(() => handle.open());
    await screen.findByText('世界设定');
    expect(document.getElementById('worldEventSection')).not.toBeNull();
    expect(screen.getByText('世界设定')).toBeTruthy();
    for (const id of ['weEntityId', 'weEntityType', 'weAttribute', 'weValue', 'weStoryTime', 'weType', 'weSubmit']) {
      expect(document.getElementById(id)).not.toBeNull();
    }
    expect(screen.getByText('还没有世界事件。录入第一条（例如 人物 linche 的 name = 林澈 @ tick 1）。')).toBeTruthy();
    expect(document.getElementById('worldEventCount')!.textContent).toBe('0 条事件 · 此刻 tick 0');
  });

  it('填表提交 → addWorldEvent(draft) 收到 6 字段；成功后清空实体 ID/属性/值', async () => {
    const addWorldEvent = vi.fn(async (_draft: import('@novel/usecase').WorldEventDraft) => ({ ok: true }));
    const { handle } = setup({ addWorldEvent });
    act(() => handle.open());
    await screen.findByText('世界设定');
    fireEvent.change(document.getElementById('weEntityId')!, { target: { value: 'linche' } });
    fireEvent.change(document.getElementById('weEntityType')!, { target: { value: 'item' } });
    fireEvent.change(document.getElementById('weAttribute')!, { target: { value: 'name' } });
    fireEvent.change(document.getElementById('weValue')!, { target: { value: '林澈' } });
    fireEvent.change(document.getElementById('weStoryTime')!, { target: { value: '3' } });
    fireEvent.change(document.getElementById('weType')!, { target: { value: 'move' } });
    act(() => {
      fireEvent.click(document.getElementById('weSubmit')!);
    });
    await waitFor(() => expect(addWorldEvent).toHaveBeenCalledTimes(1));
    expect(addWorldEvent.mock.calls[0]![0]).toEqual({
      entityId: 'linche',
      entityType: 'item',
      attribute: 'name',
      value: '林澈',
      storyTime: '3',
      type: 'move',
    });
    await waitFor(() => expect((document.getElementById('weEntityId') as HTMLInputElement).value).toBe(''));
    expect((document.getElementById('weValue') as HTMLInputElement).value).toBe('');
  });

  it('addWorldEvent 返回 ok:false → 错误文案显示、不清空输入', async () => {
    const addWorldEvent = vi.fn(async () => ({ ok: false, message: '实体 ID 不能为空（例如 linche / key / lab）' }));
    const { handle } = setup({ addWorldEvent });
    act(() => handle.open());
    await screen.findByText('世界设定');
    fireEvent.change(document.getElementById('weEntityId')!, { target: { value: 'x' } });
    act(() => {
      fireEvent.click(document.getElementById('weSubmit')!);
    });
    const err = document.getElementById('worldEventErr')!;
    await waitFor(() => expect(err.textContent).toContain('实体 ID 不能为空'));
    expect(err.hidden).toBe(false);
    expect((document.getElementById('weEntityId') as HTMLInputElement).value).toBe('x');
  });

  it('快照驱动 UI：事件数 / tick / 六类计数 / 最近事件（最多 5 条、倒序）', async () => {
    const { handle } = setup({ addWorldEvent: vi.fn() });
    act(() => handle.open());
    await screen.findByText('世界设定');
    const ev = (i: number) => ({
      id: `e${i}`, projectId: 'book-1', branchId: 'main', timelineId: 'T1', storyTime: i, type: 'state_set',
      entityId: `linche`, entityType: 'character' as const, attribute: 'name', value: `林澈${i}`,
      valid: { from: i, to: null }, causeEventIds: [], requires: [], source: 'user', contentHash: `h${i}`, recordedAt: '',
    });
    act(() => {
      setWorldUi({
        scope: { projectId: 'book-1', branchId: 'main', timelineId: 'T1' },
        events: [ev(1), ev(2), ev(3), ev(4), ev(5), ev(6)],
        tick: 6,
        counts: { characters: 2, items: 1, locations: 0, factions: 0, plots: 0, rules: 1 },
        error: '',
      });
    });
    await waitFor(() => expect(document.getElementById('worldEventCount')!.textContent).toBe('6 条事件 · 此刻 tick 6'));
    const rows = Array.from(document.querySelectorAll('#worldEventList li'));
    expect(rows.length).toBe(5);
    expect(rows[0]!.textContent).toContain('tick 6');
    expect(document.querySelector('#worldCounts li[data-count-key="characters"]')!.textContent).toContain('2');
    expect(document.querySelector('#worldCounts li[data-count-key="items"]')!.textContent).toContain('1');
    expect(document.querySelector('#worldCounts li[data-count-key="rules"]')!.textContent).toContain('1');
  });

  it('刷新按钮 → actions.refresh 被调（未给 refresh 则不渲染该按钮）', async () => {
    const refreshWorld = vi.fn();
    const first = setup({ addWorldEvent: vi.fn(), refreshWorld });
    act(() => first.handle.open());
    await screen.findByText('世界设定');
    act(() => {
      fireEvent.click(document.getElementById('weRefresh')!);
    });
    expect(refreshWorld).toHaveBeenCalledTimes(1);
    cleanup();
    document.body.innerHTML = '';
    const second = setup({ addWorldEvent: vi.fn() });
    act(() => second.handle.open());
    await screen.findByText('世界设定');
    expect(document.getElementById('weRefresh')).toBeNull();
  });

  it('快照 error 也显示在错误行（命令层读失败时）', async () => {
    const { handle } = setup({ addWorldEvent: vi.fn() });
    act(() => handle.open());
    await screen.findByText('世界设定');
    act(() => {
      setWorldUi({ error: '读取世界事件失败（存储不可用）' });
    });
    await waitFor(() => expect(document.getElementById('worldEventErr')!.textContent).toContain('读取世界事件失败'));
  });
});

describe('静态接线（世界设定数据源）', () => {
  it('app.js：建 repo → 挂 commands.world → 设置弹窗 actions 回注（addWorldEvent/refreshWorld）', () => {
    expect(APP_JS).toContain("import { createLocalWorldEventRepo } from '../data/world-event-store.ts';");
    expect(APP_JS).toContain('var worldRepo = createLocalWorldEventRepo();');
    expect(APP_JS).toContain('ctx.commands.world = createWorldCommands(ctx, {');
    expect(APP_JS).toContain('addWorldEvent: function (draft) { return ctx.commands.world.addEvent(draft); },');
    expect(APP_JS).toContain('refreshWorld: function () { return ctx.commands.world.refresh(); },');
    // 键名只在 data/ 里出现，app.js 不写裸串
    expect(APP_JS).not.toContain('ai-novel-studio:world-events-v1');
  });

  it('不新增 Esc 层：layer-stack 仍是 13 层（M4 契约），世界段挂在设置弹窗里', () => {
    expect(APP_JS).not.toContain("layer: 'world'");
    const ls = readFileSync('apps/dream-shell/src/ui/services/layer-stack.ts', 'utf8');
    expect(ls).not.toContain("world");
  });

  it('岛侧不碰存储/不 import shell（只发 actions）；commands/world 是工厂闭包、无顶层 var、不 import 兄弟命令', () => {
    expect(SOURCE).not.toContain('world-event-store');
    expect(SOURCE).not.toContain('localStorage');
    expect(SOURCE).not.toContain('/commands/');
    expect(WORLD_TS).toContain('export function createWorldCommands(ctx: any, deps: WorldDeps)');
    expect(WORLD_TS).not.toMatch(/^var\s/m);
    expect(WORLD_TS).not.toContain("from './");
    expect(WORLD_TS).toContain('snapshotFromEvents(');
  });

  it('openSettings 会刷新世界段快照（world.refresh）', () => {
    expect(APP_JS).toContain('if (commands().world && commands().world.refresh) void commands().world.refresh();');
  });
});
