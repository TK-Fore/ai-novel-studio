/**
 * ⚙ 设置模态 —— 当前模型 / 模型提供商 / 外观 / 来源标记 / 关于。
 * 顶栏保留 ☀/☾ 快捷切换与「模板」或「提供商 · 模型」小标签，让当前是不是真 AI 始终可见。
 *
 * 无障碍：role=dialog + aria-modal + aria-labelledby；Esc / 点 backdrop / × 关闭；
 * 关闭后焦点回到 ⚙；面板内部滚动，明暗两主题走同一套语义 token。
 */

import type { JSX } from 'react';
import { useEffect, useRef } from 'react';
import type { ProviderConfig } from '@novel/dream-core';
import { SourceBadge } from './SourceBadge.js';
import { ModelSettings } from './ModelSettings.js';
import { nextTheme, type Theme } from '../theme.js';
import type { EffectiveModel, ModelSelection } from '../provider-store.js';

interface Props {
  providers: ProviderConfig[];
  selection: ModelSelection;
  secrets: Record<string, string>;
  effective: EffectiveModel;
  onModelStateChange: (providers: ProviderConfig[], selection: ModelSelection, secrets: Record<string, string>) => void;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  /** 受控开关：App 可在「密钥缺失」横幅里直接把设置打开到当前模型区块 */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const THEME_OPTIONS: ReadonlyArray<{ value: Theme; label: string }> = [
  { value: 'dark', label: '暗色' },
  { value: 'light', label: '明色' },
];

export function SettingsMenu({
  providers, selection, secrets, effective, onModelStateChange, theme, onThemeChange, open, onOpenChange,
}: Props): JSX.Element {
  const gearRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);

  const close = (): void => {
    onOpenChange(false);
    window.setTimeout(() => gearRef.current?.focus(), 0);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    };
    document.addEventListener('keydown', onKey);
    window.setTimeout(() => panelRef.current?.querySelector<HTMLElement>('.modal-close')?.focus(), 0);
    return () => document.removeEventListener('keydown', onKey);
    // close 只依赖 refs，避免每次渲染重挂监听
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const modelTag = effective.kind === 'provider'
    ? `${effective.provider.name} · ${effective.modelId}`
    : '模板';

  return (
    <div className="settings">
      <span
        className={`mode-tag ${effective.kind === 'provider' ? 'mode-tag-ai' : ''}`}
        title={effective.kind === 'provider' ? `当前模型：${modelTag}（AI 生成）` : '离线模板提案 · 非 AI 生成'}
      >{modelTag}</span>
      <button
        type="button"
        className="gear theme-toggle"
        aria-label={theme === 'dark' ? '切换到明色主题' : '切换到暗色主题'}
        title={theme === 'dark' ? '切换到明色主题' : '切换到暗色主题'}
        onClick={() => onThemeChange(nextTheme(theme))}
      >
        <span aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
      </button>
      <button
        ref={gearRef}
        type="button"
        className="gear"
        aria-label="设置"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
      >
        ⚙
      </button>

      {open && (
        <div
          className="modal-backdrop" ref={backdropRef}
          onMouseDown={(e) => { if (e.target === backdropRef.current) close(); }}
        >
          <div
            className="modal-panel" ref={panelRef}
            role="dialog" aria-modal="true" aria-labelledby="settings-title"
          >
            <div className="modal-head">
              <h2 id="settings-title">设置</h2>
              <button type="button" className="modal-close btn-icon" aria-label="关闭设置" onClick={close}>×</button>
            </div>

            <div className="modal-body">
              <ModelSettings
                providers={providers}
                selection={selection}
                secrets={secrets}
                effective={effective}
                onModelStateChange={onModelStateChange}
              />

              <section className="settings-section" aria-labelledby="appearance-title">
                <h3 className="section-title" id="appearance-title">外观</h3>
                <div className="segmented" role="group" aria-labelledby="appearance-title">
                  {THEME_OPTIONS.map((opt) => (
                    <button
                      key={opt.value} type="button" aria-pressed={theme === opt.value}
                      onClick={() => onThemeChange(opt.value)}
                    >{opt.label}</button>
                  ))}
                </div>
              </section>

              <section className="settings-section" aria-labelledby="legend-title">
                <h3 className="section-title" id="legend-title">来源标记</h3>
                <div className="legend">
                  <span><SourceBadge origin="ai" /> AI 提案</span>
                  <span><SourceBadge origin="template" /> 模板提案 · 非 AI 生成</span>
                  <span><SourceBadge origin="user" /> 你的决定</span>
                  <span><SourceBadge origin="kernel" /> 已写入世界的确定性事实</span>
                  <span className="legend-hard"><span aria-hidden="true">⛔</span> 硬冲突</span>
                </div>
              </section>

              <section className="settings-section" aria-labelledby="about-title">
                <h3 className="section-title" id="about-title">关于</h3>
                <p className="settings-about">模型提供商配置保存在本机浏览器；API 密钥只存本次会话内存，刷新页面需重新填写。</p>
                <p className="settings-about">世界事实由确定性内核校验；提案不等于写入，点选才会落库。</p>
                <p className="settings-about">选了就落库、改不了；想反悔只能在选之前换一批。</p>
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
