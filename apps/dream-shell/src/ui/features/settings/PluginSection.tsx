/** 设置弹窗 · 插件段（E7：插件卡片列表 + 开关 + 卸载）。 */
import { Switch } from '../../kit/react';
import { DISABLED_NOTE, usePluginHost, type PluginVM } from '../../plugins/host';
import { PERMISSION_BADGE, PERMISSION_COPY, PERMISSION_ORDER, type PluginPermission } from '../../plugins/manifest';
import type { SettingsActions } from './types';

function permBadgesOf(vm: PluginVM): PluginPermission[] {
  return PERMISSION_ORDER.filter((p) => vm.permissions.includes(p));
}

function PluginCard({ vm, setEnabled, uninstall }: {
  vm: PluginVM;
  setEnabled?: (id: string, enabled: boolean, opts?: { confirmed?: boolean }) => void;
  uninstall?: (id: string) => void;
}) {
  const disabled = !vm.enabled;
  return (
    <li className="plg-card" data-plugin-id={vm.id} data-enabled={vm.enabled ? 'true' : 'false'}>
      <div className="plg-head">
        <div className="plg-main">
          <div className="plg-name">
            {vm.name}
            {vm.locked ? <span className="plg-lock">· 纯外观</span> : null}
          </div>
          <p className="plg-summary">{vm.summary}</p>
          <div className="plg-badges">
            {permBadgesOf(vm).map((p) => (
              <span key={p} className="plg-badge" title={PERMISSION_COPY[p]}>
                {PERMISSION_BADGE[p]}
              </span>
            ))}
          </div>
          <div className={disabled ? 'plg-status is-off' : 'plg-status'}>{disabled ? DISABLED_NOTE : vm.statusText}</div>
        </div>
        <Switch.Root
          checked={vm.enabled}
          disabled={vm.locked === true}
          aria-label={`启用 ${vm.name}`}
          onCheckedChange={(checked: boolean) => setEnabled?.(vm.id, checked, { confirmed: false })}
        >
          <Switch.Thumb />
        </Switch.Root>
      </div>
      {vm.canUninstall && uninstall ? (
        <div className="plg-acts">
          <button type="button" className="ms-btn is-danger plg-uninstall" onClick={() => uninstall(vm.id)}>
            卸载
          </button>
        </div>
      ) : null}
    </li>
  );
}

export function PluginSection({ actions }: { actions: SettingsActions }) {
  const pluginSnap = usePluginHost();
  return (
    <section className="set-section" aria-labelledby="pluginsTitle">
      <div className="ms-sec-head">
        <h3 id="pluginsTitle">插件</h3>
        <span className="ms-count" id="pluginsCount">
          {pluginSnap.items.filter((p) => p.enabled).length} / {pluginSnap.items.length} 已启用
        </span>
      </div>
      <p className="ms-hint">
        关掉某个插件，它的入口会消失、数据保留，随时可以在这里再打开；内置插件只可关闭，不可卸载。
      </p>
      <ul className="plg-list" id="pluginsList">
        {pluginSnap.items.map((vm) => (
          <PluginCard key={vm.id} vm={vm} setEnabled={actions.setPluginEnabled} uninstall={actions.uninstallPlugin} />
        ))}
      </ul>
    </section>
  );
}
