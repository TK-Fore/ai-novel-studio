/**
 * 插件清单与权限文案（E7）。
 *
 * 口径来自《产品_里程碑与插件规则》§3.3：权限文案说人话、一句话一栏、不吓人；
 * 四句原文一字不改（测试按此打表），弹窗底句也固定。
 * 徽章只放短词（卡片上常驻），完整句走 title / 首次启用弹窗。
 */

export type PluginPermission = 'net' | 'llm' | 'fs:book' | 'ui';

/** 权限完整文案（逐字照产品定稿）。 */
export const PERMISSION_COPY: Record<PluginPermission, string> = {
  net: '它会联网：你的文字可能会被发到这个插件指定的服务',
  llm: '它会花你的模型额度：用它时会计入你配置的模型调用',
  'fs:book': '它能读写你的书稿：包括你没打开的那几本',
  ui: '它会在界面上加自己的按钮和面板',
};

/** 权限徽章短词（卡片常驻；完整句在 title 与首次启用弹窗里）。 */
export const PERMISSION_BADGE: Record<PluginPermission, string> = {
  net: '联网',
  llm: '模型额度',
  'fs:book': '书稿',
  ui: '界面',
};

/** 权限展示顺序（界面/模型额度/书稿/联网，与 §3.3 表顺序一致）。 */
export const PERMISSION_ORDER: readonly PluginPermission[] = ['ui', 'llm', 'fs:book', 'net'];

/** 首次启用弹窗底句（产品原文）。 */
export const PLUGIN_PROMPT_FOOT = '你随时可以在 设置 → 插件 里关掉它';

/** 内置 / 第三方共用的一份清单描述。 */
export interface PluginManifest {
  id: string;
  /** 插件名（卡片标题） */
  name: string;
  /** 一句话作用 */
  summary: string;
  /** 声明的权限 */
  permissions: readonly PluginPermission[];
  /** 未显式开关过时的默认态（产品 §3.1 表） */
  defaultEnabled: boolean;
  /** true = 始终开启（纯外观，关掉无意义）：开关置灰、宿主拒绝禁用 */
  locked?: boolean;
  /** true = 内置插件：只许禁用、不许卸载 */
  builtin?: boolean;
}

/** 首次启用权限弹窗的正文：一句话一栏 + 底句。 */
export function permissionPromptText(manifest: PluginManifest): string {
  const lines = manifest.permissions.map((p) => PERMISSION_COPY[p]);
  lines.push(PLUGIN_PROMPT_FOOT);
  return lines.join('\n');
}
