/**
 * F12 门面：设置里的「当前模型 / 模型提供商」逻辑已迁到
 * `ui/features/settings/model-store.ts`（状态 + 纯逻辑）与 `ModelSettingsPanel.tsx`（React 面板）。
 *
 * 本文件只保留 app.js 仍在用的三个导出（getModelSummary / getActiveAdapter / initModelSettings），
 * 行为与旧 shell/model-settings.ts 一字不差。
 */

export {
  getActiveAdapter,
  getModelSummary,
  hasSessionKey,
  initModelSettings,
  type ModelSettingsOptions,
  type ModelSummary,
} from '../ui/features/settings/model-store.js';
