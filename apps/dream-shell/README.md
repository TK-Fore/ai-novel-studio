# @novel/dream-shell

AI 小说工坊的 Web 外壳：**写稿**（一段一行）+ **梦境（抉择）** 双模式创作工作台。

- 入口：`index.html` + `src/main.js` → `src/shell/app.js`、`src/shell/model-settings.ts`、`src/shell/shell.css`
- 总览、快捷键、路线图见仓库根 [README](../../README.md)

## 开发

```bash
npm run dev:dream      # http://127.0.0.1:5173（热更新；底部「开发预览」条可切 PC / 手机 390×844 / 平板 820×1180）
npm run dev:dream:lan  # 监听 0.0.0.0，手机/平板用局域网 IP 真机预览
npm run preview:dream  # 预览生产构建（先 build:dream，http://127.0.0.1:4173）
npm run build:dream    # 产物在 apps/dream-shell/dist（相对路径资源，可部署到任意子路径）
```

### 开发预览条（仅 dev 模式）

- 手机 / 平板模式 = 同源 iframe 按 390×844 / 820×1180 真实视口启动应用，CSS 媒体查询按该宽度生效；设备存 `sessionStorage['ai-novel-studio:dev-preview:device']`，浮条收起状态存 `...:dev-preview:collapsed`。
- 只给框内 `<html>` 设 `--tap: 44px` 近似触摸目标；`(pointer: coarse)` / `(hover: none)` 无法伪造，真机触控请用 `dev:dream:lan`。
- `src/shell/dev-preview.ts` 只在 `import.meta.env.DEV` 下由 `main.js` 动态载入，生产构建被摇掉；单测见 `src/__tests__/dev-preview.test.ts`。

## 目录

| 路径 | 说明 |
|---|---|
| `src/shell/shell.css` | 双主题语义 token、四档断点与全部组件样式 |
| `src/shell/dev-preview.ts` | 仅 dev 的设备预览（底部切换条 + 手机/平板同源 iframe 外框），生产构建不包含 |
| `src/shell/app.js` | 编辑器、主动续写（ghost）、工具条、梦境暂存稿、导出、字号调节、移动端壳层、本地持久化 |
| `src/shell/model-settings.ts` | 设置里的「当前模型 / 模型提供商」：聚合模型下拉、提供商表单、密钥（桌面端系统钥匙串 / 网页端会话内存）、真实模型适配器 |
| `src/document/` | 段落行模型与软折行工具（纯函数，带单测） |
| `src/provider-store.ts`、`model-picker.ts`、`theme.ts` | 模型提供商配置、聚合模型选择、主题（带单测） |
| `src/db.ts` | 原生 IndexedDB 读写（providers 白名单，密钥不入库） |
| `src/App.tsx`、`src/components/` | 早期内核联调界面，**v0.1 入口未加载**（模型设置能力已由 `src/shell/model-settings.ts` 接回新壳）；供 v0.2 接入故事内核时复用 |
| `demo.ts`、`fixture.ts` | `npm run dream` 的命令行端到端演示 |
| `public/` | 截图等静态资源 |

## 本地数据（v0.1 外壳）

- `localStorage['ai-novel-studio:workspace']` — `{ docs, activeId, exportOpts }`
- `localStorage['ai-novel-studio:theme']` — `graphite` | `charcoal` | `contrast` | `paper` | `day`
- `localStorage['ai-novel-studio:editor-font-size']` — 正文字号（px，缺省跟随断点默认值）
- `localStorage['ai-novel-studio:sidebar-collapsed']` / `ai-novel-studio:origin-collapsed` — 侧栏 / 梦境原文收起状态
- `localStorage['dream-shell.providers']` — 模型提供商配置（**不含密钥**）
- `localStorage['dream-shell.model-selection']` — 当前模型选择（离线模板或 `{ providerId, modelId }`）

不联网、不上传；清除浏览器站点数据即清空。

## 早期内核联调界面（保留，未挂载）

这套 React 三栏界面（`App.tsx` + `components/`）已完成与 `@novel/kernel`、`@novel/dream-core` 的真实联调，v0.2 会把它接到新外壳上：

- **点选即生效**：点一张卡写进世界（`precheck → commit`），硬冲突才出裁决卡
- **自定义模型提供商（BYOK）**：设置里选「当前模型」聚合下拉，或添加自定义提供商
  - 提供商配置存 `localStorage['dream-shell.providers']`，当前选择存 `localStorage['dream-shell.model-selection']`
  - `ProviderConfig` 永远没有密钥字段；该早期界面仅把 **API 密钥存在本次会话内存**（当前外壳见上：桌面端存系统钥匙串、网页端会话内存），只进请求头，不进 URL / body / 日志 / 错误文案
  - 表单：Provider ID（小写字母开头，≤32 位，全库唯一）/ 显示名称 / API 地址 / 协议 / API 密钥（`type=password`，永不回显）/ 模型目录（可自动拉取或手填）
- **三协议适配**（`packages/dream-core/src/provider-adapters.ts`）

  | 协议 | 生成端点 | 密钥位置 | 目录端点 |
  |---|---|---|---|
  | `openai-chat` | `POST {base}/chat/completions` | `Authorization: Bearer` | `GET {root}/models` |
  | `anthropic-messages` | `POST {base}/messages` | `x-api-key` + `anthropic-version` | `GET {root}/models` |
  | `gemini` | `POST {base}/models/{id}:streamGenerateContent?alt=sse` | `x-goog-api-key`（不进 URL） | `GET {base}/models` |

- **密钥边界**：浏览器绝不从构建期环境变量注入密钥（Vite 默认只暴露 `VITE_` 前缀）；选择的提供商缺密钥 / 缺模型 ID 时明确提示「当前以离线模板运行」，不假装是 AI。浏览器直连密钥仅适合本地演示，生产应走服务端代理。

## 验收命令

```bash
npm run typecheck               # TS 类型检查（根 + Shell 独立 tsconfig）
npm run build                   # tsc 构建
npm test                        # 全部单测（470）
npm run dream                   # 梦境无 key 完整一轮
npm run build:dream             # 浏览器外壳生产构建
node scripts/scan-secrets.mjs   # 构建产物与跟踪文件密钥扫描
```
