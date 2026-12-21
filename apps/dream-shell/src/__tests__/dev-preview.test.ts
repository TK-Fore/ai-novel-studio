import { describe, it, expect } from 'vitest';
import {
  computeFrameScale,
  FRAME_DEVICES,
  frameDeviceOf,
  normalizeDevice,
  resolvePreviewRole,
} from '../shell/dev-preview.js';

describe('dev-preview / 设备规格', () => {
  it('手机视口 390×844、平板视口 820×1180', () => {
    expect(frameDeviceOf('phone')).toMatchObject({ width: 390, height: 844 });
    expect(frameDeviceOf('tablet')).toMatchObject({ width: 820, height: 1180 });
    expect(FRAME_DEVICES.map((d) => d.id)).toEqual(['phone', 'tablet']);
  });

  it('pc 没有外框规格；未知输入归一到 pc', () => {
    expect(frameDeviceOf('pc')).toBeNull();
    expect(normalizeDevice('phone')).toBe('phone');
    expect(normalizeDevice('tablet')).toBe('tablet');
    expect(normalizeDevice('pc')).toBe('pc');
    expect(normalizeDevice(null)).toBe('pc');
    expect(normalizeDevice('nonsense')).toBe('pc');
  });
});

describe('dev-preview / computeFrameScale', () => {
  it('视口够大时不缩放（手机 390×844 放进 1440×900 窗口）', () => {
    expect(computeFrameScale({ width: 390, height: 844 }, { width: 1440, height: 900 })).toBe(1);
  });

  it('视口不够大时按较紧的一轴等比缩小（留出 margin）', () => {
    // 可用 352×652 → 宽 352/390=0.9026，高 652/844=0.7725 → 取 0.7725，三位小数 0.773（容差 1e-3）
    const s = computeFrameScale({ width: 390, height: 844 }, { width: 400, height: 700 }, 24);
    expect(s).toBeCloseTo(652 / 844, 2);
    expect(s).toBeLessThan(1);
  });

  it('平板高 1180 在 900 高窗口里会被缩到 < 1', () => {
    const s = computeFrameScale({ width: 820, height: 1180 }, { width: 1440, height: 900 }, 24);
    expect(s).toBeCloseTo(852 / 1180, 2);
  });

  it('尺寸为 0 / 负值时退回 1，不产生 NaN', () => {
    expect(computeFrameScale({ width: 390, height: 844 }, { width: 0, height: 0 })).toBe(1);
    expect(computeFrameScale({ width: 0, height: 844 }, { width: 800, height: 600 })).toBe(1);
  });

  it('下限 0.25：极小视口也不会缩到看不见', () => {
    expect(computeFrameScale({ width: 390, height: 844 }, { width: 100, height: 100 }, 24)).toBe(0.25);
  });
});

describe('dev-preview / resolvePreviewRole', () => {
  const base = { dev: true, inIframe: false, tauri: false, device: 'pc' as const };

  it('非 dev、Tauri 窗口、iframe 内一律 plain（不挂任何开发 UI）', () => {
    expect(resolvePreviewRole({ ...base, dev: false })).toBe('plain');
    expect(resolvePreviewRole({ ...base, tauri: true })).toBe('plain');
    expect(resolvePreviewRole({ ...base, inIframe: true })).toBe('plain');
  });

  it('dev + pc → bar（应用本体 + 底部切换条）', () => {
    expect(resolvePreviewRole(base)).toBe('bar');
  });

  it('dev + 手机 / 平板 → host（只渲染设备外框，应用在 iframe 里启动）', () => {
    expect(resolvePreviewRole({ ...base, device: 'phone' })).toBe('host');
    expect(resolvePreviewRole({ ...base, device: 'tablet' })).toBe('host');
  });
});
