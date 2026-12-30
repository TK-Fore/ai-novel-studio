/**
 * F12：设置弹层（#settingsModal 壳 + 面板装配）。
 *
 * 壳：HostedDialog(host, id='settings', escClosable=false) → Dialog.Portal > Dialog.Backdrop(.modal-backdrop)
 *     + Dialog.Viewport(.modal) > Dialog.Popup(.modal-panel, aria-modal="true")。
 * 段：当前模型 / 模型提供商 / 主题 / 导出排版 / 错误日志 / 插件 / 世界设定（可选）/ 关于。
 *     每段一个文件（ProviderSection 最大，因为它含列表 + 添加/编辑表单）。
 * 全部旧 id/类名/文案逐字保留；输入框一律走 kit/Field（label 必备、手机 16px、aria-invalid）。
 * 开合真源 = host.store（app.js 的 settingsHost/settingsDlg）；Esc 唯一权威仍是 layerStack.closeTop()。
 */

import { createRoot, type Root } from 'react-dom/client';
import { Dialog, HostedDialog, type ReactDialogHost } from '../../kit/react';
import { WorldEventSection } from '../world/WorldEventSection';
import { CurrentModelSection } from './CurrentModelSection';
import { ProviderSection } from './ProviderSection';
import { PluginSection } from './PluginSection';
import { AboutSection, ExportSection, LogSection, ThemeSection } from './SimpleSections';
import type { SettingsActions } from './types';

export type { SettingsActions } from './types';

/* ================= 面板本体（只做壳 + 分段装配，业务在各 Section 里） ================= */

export function SettingsDialog({ host, actions }: { host: ReactDialogHost; actions: SettingsActions }) {
  return (
    <HostedDialog host={host} id="settings" escClosable={false}>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Viewport className="modal">
          <Dialog.Popup id="settingsPanel" className="modal-panel" aria-modal="true">
            <header className="modal-head">
              <Dialog.Title id="settingsTitle">设置</Dialog.Title>
              <span className="grow" />
              <Dialog.Close type="button" className="icon-btn" aria-label="关闭设置">
                ×
              </Dialog.Close>
            </header>
            <div className="modal-body">
              <CurrentModelSection />
              <ProviderSection />
              <ThemeSection />
              <ExportSection />
              <LogSection actions={actions} />
              <PluginSection actions={actions} />
              {actions.addWorldEvent ? (
                <WorldEventSection actions={{ addEvent: actions.addWorldEvent, refresh: actions.refreshWorld }} />
              ) : null}
              <AboutSection />
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </HostedDialog>
  );
}

/** app.js 启动时调一次；容器缺失退化 no-op。 */
export function mountSettingsDialog(container: HTMLElement | null, deps: { host: ReactDialogHost; actions: SettingsActions }): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<SettingsDialog host={deps.host} actions={deps.actions} />);
  return root;
}
