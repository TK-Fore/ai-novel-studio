# AI 小说工坊 · ai-novel-studio

> **v0.1.0 · 初版** — 双模式创作工作台：写稿（一段一行）+ 梦境（抉择）。

**在线体验**：<https://tk-fore.github.io/ai-novel-studio/>

![桌面端 · 写稿模式](./apps/dream-shell/public/desktop.png)

<p align="center">
  <img src="./apps/dream-shell/public/mobile.png" alt="移动端 · 写稿模式" width="300" />
</p>

---

## 这是什么

一篇小说在两个模式之间切换：

- **写稿模式**：光标就在正文里，一段一行。行尾换行只是软折行，只有主动按 `Enter` 才开新段；导出时才按段加首行缩进。
- **梦境（抉择）模式**：不是弹窗，也不改正文。左侧是**暂存稿**，中间是只读原文，右侧给出几条走向；你点选、再点「确定合并」，正文才会变。选错了丢弃即可，正文一个字都没动过。

v0.1 把此前反复打磨的全交互设计稿落成了可构建、可运行、可部署的正式应用外壳，并把 AI 续写从「偷偷自动补全」改成**主动动作**：光标停在段内时，段尾出现 `✦ 续写`，点击或按 `⌘↵` 才发出请求，随后原地流式出现幽灵文本，可取消；完成后给「采纳 / 换一版 / 忽略」。

## v0.1 已实现

**写稿**

- 段落式编辑（一段一行 / `Enter` 开新段），章节目录、新建 / 改名 / 删除章节，撤销（`⌘Z`）
- 段尾主动续写：`✦ 续写` 胶囊或 `⌘↵` → 思考中可取消 → 逐字流式 ghost → `Tab` 采纳 / `⇧Tab` 换一版 / `Esc` 忽略
- 选中文字工具条：改写 / 扩写 / 精简 / 续写（`⌘\` 也可发起），候选抽屉可用方向键挑选
- 正文里 AI 写入的段落带紫色段号与来源标识，状态栏实时显示「AI N 段 · x%」

**梦境（抉择）**

- 三栏：暂存稿（全文 / diff）｜只读原文｜选项卡（A / B / C + 自由输入）
- 选项只写进暂存稿；「确定合并」才改正文，合并即开新的一步历史记录

**导出**

- `TXT` / `Markdown`，所见即所得预览：首行缩进 2 字符（全角空格）、段间空一行、忽略空段；可复制 / 下载

**壳层**

- 暗色 / 明色双主题，首屏内联预置，无闪白；全部颜色走语义 token
- 响应式四档：L ≥1240 / M 1024–1239 / S 768–1023 / XS ≤767
- 移动端：章节抽屉（拖拽关闭）、底部续写 dock、键盘弹起视口适配、系统返回逐层关闭浮层
- 本地自动保存（`localStorage`）：作品、当前章节、导出设置、主题；不联网、不上传，清除站点数据即清空

**工程**

- TypeScript 严格模式类型检查、19 个测试文件 / 317 条用例、Vite 生产构建、密钥扫描门禁（CI）
- `packages/kernel`：H1–H7 硬约束故事内核；`packages/dream-core`：提案编排与三协议模型适配器（OpenAI Chat Completions / Anthropic Messages / Google Gemini）

## 本地运行

要求 Node ≥ 20。

```bash
npm install

npm run dev:dream      # 开发：http://127.0.0.1:5173
npm run build:dream    # 生产构建 → apps/dream-shell/dist
npm run typecheck      # 类型检查
npm test               # 317 条用例
```

其他入口：

```bash
npm run dream          # 命令行演一遍内核 + 梦境编排
npm run demo           # 内核事件回放
```

## 快捷键

| 按键 | 作用 |
|---|---|
| `Enter` | 开新段（行尾换行不是新段） |
| `⌘↵` | 段内：续写这一段 / 采纳 ghost；梦境中：确定合并 |
| `Tab` / `⇧Tab` | ghost 就绪时：采纳 / 换一版 |
| `Esc` | 忽略 ghost / 收起工具条 / 逐层关闭浮层 |
| `⌘\` | 对选中文字发起改写（打开候选抽屉） |
| `⌘Z` | 撤销（正文里，非输入框） |
| `⌘E` | 导出面板 |
| `⌘⇧D` | 进入 / 离开梦境 |

## 仓库结构

```
ai-novel-kernel/
├─ apps/
│  ├─ dream-shell/          # Web 应用（Vite）
│  │  ├─ index.html         # 应用外壳 DOM
│  │  ├─ src/main.js        # 入口：样式 + shell
│  │  ├─ src/shell/
│  │  │  ├─ shell.css       # 双主题语义 token、四档断点、组件样式
│  │  │  └─ app.js          # 写稿 / 续写 / 梦境 / 导出 / 移动端壳层
│  │  ├─ src/document/      # 段落行模型与软折行工具（带单测）
│  │  ├─ src/provider-store.ts, model-picker.ts, theme.ts …  # 模型配置与主题（带单测）
│  │  ├─ src/App.tsx, components/    # 早期内核联调界面（保留，v0.1 入口未加载）
│  │  └─ public/            # 截图等静态资源
│  └─ debug-shell/          # 内核事件回放
├─ packages/
│  ├─ kernel/               # 确定性故事内核（H1–H7 硬约束）
│  ├─ dream-core/           # 梦境编排 / 上下文装配 / 模型适配器
│  └─ contracts/            # 领域契约与事件类型
├─ scripts/scan-secrets.mjs # 构建产物与跟踪文件密钥扫描
└─ .github/workflows/       # ci.yml（校验）· deploy-pages.yml（在线体验）
```

## v0.1 的边界

- 写稿里的「续写 / 改写 / 扩写 / 精简」与梦境三张选项卡，目前由**内置脚本**驱动（按段落内容返回候选），用于把交互、排版、导出与移动端体验先走通；界面上不会把它伪装成模型实时输出。
- 真实的 BYOK 模型调用（DeepSeek 等三协议适配器）与故事圣经/一致性内核已在本仓库的 `packages/dream-core`、`packages/kernel` 中就绪并有测试覆盖，接线进新外壳排在 v0.2。
- 数据只保存在当前浏览器，尚未做多端同步与导入。

## 路线图

- **v0.2**：把 `dream-core` 的模型适配器接进写稿续写与梦境提案（BYOK，密钥仅存会话内存）；Markdown / docx 导入导出
- **v0.3**：故事圣经（人物 / 设定 / 伏笔）与一致性提示接入梦境与正文
- **v0.4**：IndexedDB 工作区与版本历史

## License

[MIT](./LICENSE)
