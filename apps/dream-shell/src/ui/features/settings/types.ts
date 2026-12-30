/** 设置弹窗的对外动作类型（各 section 共用；SettingsModal 再导出）。 */
import type { WorldEventDraft } from '../world/WorldEventSection';

export interface SettingsActions {
  /** 点「查看日志」 */
  openLog(): void;
  /** E7 插件开关：首次启用会先弹权限说明（宿主返回 needsConfirm → 弹窗确认后 confirmed:true 再来） */
  setPluginEnabled?(id: string, enabled: boolean, opts?: { confirmed?: boolean }): void;
  /** E7 卸载第三方插件（仅可卸插件显示入口） */
  uninstallPlugin?(id: string): void;
  /** 世界设定（WorldEvent 数据源）：最小录入入口 → commands/world.ts */
  addWorldEvent?(draft: WorldEventDraft): Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string };
  refreshWorld?(): void;
}
