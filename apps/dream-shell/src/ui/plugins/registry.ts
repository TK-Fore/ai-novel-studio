/**
 * 内置插件清单（E7，产品《里程碑与插件规则》§3.1）。
 *
 * 默认开：梦境模式 / 文风卡·反 AI 味规则 / 导出（TXT·Markdown）/ 主题·排版（纯外观，锁始终开）。
 * 默认关：自动导演（LangGraph）/ 拆书·RAG 检索·外部模型适配器。
 * 本轮不做插件市场：先做内置清单 + 本地目录；内置插件只许禁用、不许卸载。
 */

import type { PluginManifest } from './manifest';

export const PLUGIN_IDS = {
  dream: 'plugin-dream',
  styleCard: 'plugin-style-card',
  export: 'plugin-export',
  themeLayout: 'plugin-theme-layout',
  autoDirector: 'plugin-auto-director',
  ragTools: 'plugin-rag-tools',
} as const;

export const BUILTIN_PLUGIN_MANIFESTS: readonly PluginManifest[] = [
  {
    id: PLUGIN_IDS.dream,
    name: '推演模式',
    summary: '把下一步写成几个选项，你选哪条路；只改暂存稿，点「确定合并」才动正文。',
    permissions: ['ui', 'llm'],
    defaultEnabled: true,
    builtin: true,
  },
  {
    id: PLUGIN_IDS.styleCard,
    name: '文风卡 / 反 AI 味规则',
    summary: '从你的真实段落和每次选择里攒出你的口吻规则，续写时照着来。',
    permissions: ['ui'],
    defaultEnabled: true,
    builtin: true,
  },
  {
    id: PLUGIN_IDS.export,
    name: '导出（TXT / Markdown）',
    summary: '把当前章节按排版设置导出成 TXT 或 Markdown。',
    permissions: ['ui', 'fs:book'],
    defaultEnabled: true,
    builtin: true,
  },
  {
    id: PLUGIN_IDS.themeLayout,
    name: '主题 / 排版',
    summary: '五套配色、正文字号与导出排版；纯外观，始终开启。',
    permissions: ['ui'],
    defaultEnabled: true,
    locked: true,
    builtin: true,
  },
  {
    id: PLUGIN_IDS.autoDirector,
    name: '自动导演',
    summary: '（预留）用 LangGraph 替你推演下一步走向，会花模型额度。',
    permissions: ['ui', 'llm'],
    defaultEnabled: false,
    builtin: true,
  },
  {
    id: PLUGIN_IDS.ragTools,
    name: '拆书 / RAG 检索 / 外部模型适配器',
    summary: '（预留）接入外部检索与自定义模型服务。',
    permissions: ['net', 'fs:book'],
    defaultEnabled: false,
    builtin: true,
  },
];
