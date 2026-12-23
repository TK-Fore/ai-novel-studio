# AI 小说工坊 · ai-novel-studio

> **双模式创作工作台** — 写稿（一段一行）+ 梦境（抉择）；网页版在线体验 + Electron 桌面 App（本地 SQLite 库）。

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

## 已实现

**写稿**

- 段落式编辑（一段一行 / `Enter` 开新段），章节目录、新建 / 改名 / 删除章节，撤销（`⌘Z`）
- **编辑区尽量大**：正文栏不设最大宽度，铺满编辑面板，左右留白随视口弹性伸缩；≥1024 时顶栏 `☰` 可收起 / 展开章节栏（收起后正文占满整窗，状态本地记住）
- 段尾主动续写：`✦ 续写` 胶囊或 `⌘↵` → 思考中可取消 → 逐字流式 ghost → `Tab` 采纳 / `⇧Tab` 换一版 / `Esc` 忽略
- 选中文字工具条：改写 / 扩写 / 精简 / 续写（`⌘\` 也可发起），候选抽屉可用方向键挑选
- 正文里 AI 写入的段落带紫色段号与来源标识，状态栏实时显示「AI N 段 · x%」
- **正文字号快捷调节**：底部状态条 `A− / 17.5 / A+`，0.5 步进（12–28px），点数值恢复当前断点默认字号；选择存 `localStorage`，移动端「更多 → 字号」也可切换

**梦境（抉择）**

- 大屏三栏：**原文（左，次级底色，可一键收起）｜暂存稿（居中，占满主区，编辑区底色）｜梦境选项卡（右）**；原文收起后暂存稿独占左侧全部宽度，状态记在 `localStorage`
- 暂存稿支持全文 / diff 两种视图；选项卡 A / B / C + 自由输入
- **选项卡与叙述可接真实模型**：配置了模型即「进场现场生成」——每一步的叙述与 A / B / C 三个走向由模型按当前正文与已选历史即时产出，叙述逐字流式显示，步骤标注「· AI 生成」；未配置或调用失败自动退回内置脚本步骤并标注「· 离线模板」，toast 说明原因（越权字段一律收敛为安全的「追加段落」，不会引用不存在的段落）
- 选项只写进暂存稿；「确定合并」才改正文，合并即开新的一步历史记录；关闭梦境 / 切换章节会取消在途模型请求，迟到结果不会污染其它章节

**导出**

- `TXT` / `Markdown`，所见即所得预览：首行缩进 2 字符（全角空格）、段间空一行、忽略空段；可复制 / 下载

**壳层**

- **五套主题可配置**（⚙ → 主题，带色板卡片）：暗色「石墨靛」（默认）/「中性炭」/「高对比」，明色「暖纸」（默认）/「素白」；对话框、移动端「更多 → 设置」同一入口；顶栏 ☀/☾ 在最近一套暗色与最近一套明色间一键切换，状态条显示当前主题名；首屏内联预置无闪白，选择存 `localStorage`
- 全部颜色走语义 token，每套主题都按 WCAG 核算过对比度（见 `apps/dream-shell/src/shell/shell.css` 顶部 token 表）
- **模型选择**（⚙ → 当前模型 / 模型提供商）：恢复 BYOK 配置——聚合下拉列出全部提供商的全部模型（含「手动输入模型 ID」），内置 DeepSeek 预设，可添加 / 编辑 / 删除自定义提供商（OpenAI Chat Completions / Anthropic Messages / Google Gemini 三协议，可自动拉取模型目录）；状态栏实时显示当前模型（离线模板 / 缺密钥警示 / 真 AI 生效）
- **本机 Ollama 双通道**：新增第四种协议「本机 Ollama（无需密钥）」，填 loopback 地址（默认 `http://127.0.0.1:11434`）即可自动拉取已装模型目录——只列出可对话模型（自动过滤 `nomic-embed-text` 这类纯嵌入模型），走原生 `/api/chat` 流式通道；思考链的 `thinking` 字段被丢弃、绝不混入正文；梦境步骤自动加 `format:'json'` 保证结构化输出。思考模型（如 `deepseek-r1:1.5b`）若预算过小只产出思考链，会明确提示改用 `llama3.2` 或调高最大输出
- 配置了提供商 + 模型后，写稿的「续写 / 改写 / 扩写 / 精简」走真实模型（流式 ghost 与候选抽屉）；外部模型需 API 密钥，本机 Ollama 免密钥；未配置或调用失败时自动退回内置脚本并在 toast 说明原因；**外部 API 密钥在桌面 App 经系统级加密存储（macOS 钥匙串 / Windows DPAPI），网页版只存本次会话内存**，不写 localStorage / SQLite、不回显
- 响应式四档：L ≥1240 / M 1024–1239 / S 768–1023 / XS ≤767
- 移动端：章节抽屉（拖拽关闭）、底部续写 dock、键盘弹起视口适配、系统返回逐层关闭浮层
- 本地自动保存（`localStorage`）：作品、当前章节、导出设置、主题、字号、模型提供商与当前模型选择（不含密钥）；不联网、不上传，清除站点数据即清空

**桌面 App（Electron）**

- 桌面壳在仓库根目录 `electron/`（TypeScript，esbuild 打包成 `main.cjs` / `preload.cjs`），窗口加载同一套前端界面，UI 无需重写
- **自带数据管理**：作品 / 章节 / 段落 / 模型提供商配置 / 当前模型选择存入本地 SQLite 库 `workspace.sqlite3`（better-sqlite3；macOS 位于 `~/Library/Application Support/ai-novel-studio/`）；`workspace:save` 单事务整树保存，启动以 SQLite 为权威来源
- **双通道模型在桌面内都可用**：桌面网络请求走主进程 `net.fetch` 代理（`window.novel.http.fetch` 返回真 `Response`，响应体经 `MessageChannel` 按块转发，NDJSON / SSE 逐块到达），绕开渲染进程的 CORS 限制——本机 Ollama 与外部 BYOK 模型都能在 App 内直接拉取模型并流式生成
- **强隔离与安全边界**：页面经特权协议 `app://novel/` 加载，每个响应都带 CSP（内联脚本用 sha256 白名单，不放开 `unsafe-inline`）；`contextIsolation` / `sandbox` 全开，`nodeIntegration` 关闭；`window.novel` 由 preload 用 `contextBridge.executeInMainWorld` 在主世界装配，只暴露白名单方法，`ipcRenderer` / `require` / `process` 一律不出现在页面；主窗口拦截跨源导航与新窗口
- 密钥不写 SQLite / localStorage——桌面端经 `safeStorage` 加密后落 `userData/secrets/<providerId>.bin`（0600；macOS 钥匙串 / Windows DPAPI 托管密钥；Linux 无 gnome-keyring / kwallet 而退化成 `basic_text` 时**拒绝落盘**，只用会话内存）；网页版仅会话内存；密钥不回显、不进错误日志，可在提供商编辑表单「清除已保存密钥」
- 渲染层做纵深校验：providerId 必须匹配 `^[a-z][a-z0-9_-]{0,31}$`，密钥上限 4096 字符，非法输入在渲染侧就被拒绝，不会发出 IPC（主进程再校验一次，不信任渲染层）
- 桌面数据层与网页共用 `WorkspacePort` 接口（`src/data/`）：`ElectronWorkspaceStore`（SQLite）与 `LocalStorageStore`（网页）按 `isElectronRuntime()` 自动选择，可无缝切换
- **CI 打包**：GitHub Actions 工作流 `.github/workflows/desktop-build.yml`（Desktop Build）在 `ubuntu-22.04` / `windows-latest` / `macos-latest` 三平台矩阵上用 electron-builder 构建**未签名**产物（`.AppImage` / `.exe`(NSIS) / `.dmg` + `.zip`）并上传为构建产物（含 `SHA256SUMS.txt`），上传前运行密钥扫描；手动触发或推送 main / `v*` 标签时运行；不发布 Release、不依赖任何 secrets。未签名 artifact 仅内部测试——公开仓库中登录用户可下载，勿用于生产（macOS 首次打开需右键→打开，或 `xattr -dr com.apple.quarantine '/Applications/AI 小说工坊.app'`）

**工程**

- TypeScript 严格模式类型检查（根 / `apps/dream-shell` / `electron` 三个工程）、46 个测试文件 / 497+ 条用例（含 Electron 主进程与 db 层）、Vite 生产构建、密钥扫描门禁（CI 与桌面打包上传前）
- `packages/kernel`：H1–H7 硬约束故事内核；`packages/dream-core`：提案编排与四通道模型适配器（OpenAI Chat Completions / Anthropic Messages / Google Gemini / 本机 Ollama）

## 本地运行

要求 Node ≥ 22.14（Electron 主进程构建与 better-sqlite3 prebuilds 依赖）。

```bash
npm install

npm run dev:dream      # 网页开发：http://127.0.0.1:5173（热更新 + 底部「开发预览」设备切换条）
npm run dev:dream:lan  # 同上，监听 0.0.0.0：手机/平板用局域网 IP 真机预览（终端打印 Network 地址）
npm run preview:dream  # 预览生产构建 → http://127.0.0.1:4173（需先 build:dream；无开发预览条）
npm run build:dream    # 网页生产构建 → apps/dream-shell/dist
npm run typecheck      # 类型检查（根 + apps/dream-shell + electron）
npm test               # 全量用例（含 Electron 主进程测试）
```

### 开发预览（仅 dev 模式，不进打包产物）

日常打磨交互只跑 `npm run dev:dream`，不用反复打包：

- **PC 模式**：页面底部（状态条上方）有一条「开发预览」浮条：`PC` / `手机 390×844` / `平板 820×1180` / `收起`。可收起成 `◐` 小圆钮，刷新后保持（`sessionStorage['ai-novel-studio:dev-preview:collapsed']`）。
- **手机 / 平板模式**：页面切成一个设备外框，应用本体在**同源 iframe** 里以 390×844 或 820×1180 的真实视口启动 → CSS 媒体查询（767 / 1023 / 1239 断点）按该宽度真实生效，不是把桌面布局挤窄。窗口放不下时设备框会等比缩放适配（最小 0.25）；`刷新框内` 只重载 iframe。当前设备存于 `sessionStorage['ai-novel-studio:dev-preview:device']`（`pc` | `phone` | `tablet`）。
- **边界**：`(pointer: coarse)` / `(hover: none)` 无法在桌面浏览器里伪造，只给框内 `<html>` 设了 `--tap: 44px` 近似触摸目标；真正的触控/悬停手感请用 `npm run dev:dream:lan` 在真机打开，或 Chrome DevTools 设备模式。桌面窗口（`npm run dev:electron`）不挂浮条（窗口最小宽度 980）。
- **打包不受影响**：`dev-preview` 模块只在 `import.meta.env.DEV` 时被 `main.js` 动态 `import()`；`build:dream` / `build:electron` / Release 产物里经 rollup 常量折叠 + 死代码消除后**完全不包含**它（`dist/assets/*.js` 搜不到 `dev-preview` / `dp-pill`）。
- **数据口径**：浏览器 dev 模式读写的是浏览器 `localStorage['ai-novel-studio:workspace']`，与桌面 App 的 SQLite 库不互通；要看桌面真实数据用 `npm run dev:electron`。

建议节奏：功能与交互迭代全部在 `dev:dream` / `dev:dream:lan`（必要时 `dev:electron`）完成；一个比较大的迭代收尾或要发给别人试用时，再 `npm run build:dream` 或打 `v*` 标签走 Release。

桌面 App（Electron；`better-sqlite3` 自带 prebuilds，无需 Rust / node-gyp 工具链）：

```bash
npm run dev:electron      # 构建主进程（esbuild → electron/dist/*.cjs）并打开桌面窗口
                          # 需要热更新时：另开终端跑 npm run dev:dream，
                          # 再用 ELECTRON_DEV_URL=http://127.0.0.1:5173 npm run dev:electron
npm run build:dream       # 前端产物 → apps/dream-shell/dist（app://novel 协议托管的目录）
npm run build:electron    # 主进程 / preload 产物 → electron/dist/main.cjs、preload.cjs
npx electron-builder --config electron-builder.config.cjs --publish never
                          # 打当前平台安装包 → dist-electron/
```

冒烟 / 隔离运行可用环境变量：`NOVEL_USER_DATA=<目录>`（把 userData 指到临时目录，不污染真实数据）、`ELECTRON_DEV_URL=<地址>`（窗口加载 Vite dev server 并切换宽松 CSP）。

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
│  │  ├─ src/main.js        # 入口：样式 + shell（按 window.novel 判定桌面/网页）
│  │  ├─ src/shell/
│  │  │  ├─ shell.css       # 五套主题 token、四档断点、组件样式
│  │  │  └─ app.js          # 写稿 / 续写 / 梦境 / 导出 / 移动端壳层
│  │  ├─ src/data/          # 数据层：WorkspacePort / LocalStorageStore / ElectronWorkspaceStore / SecretVaultPort / runtime-env
│  │  ├─ src/document/      # 段落行模型与软折行工具（带单测）
│  │  ├─ src/provider-store.ts, model-picker.ts, theme.ts …  # 模型配置与主题（带单测）
│  │  ├─ src/App.tsx, components/    # 早期内核联调界面（保留，v0.1 入口未加载）
│  │  └─ public/            # 截图等静态资源
│  └─ debug-shell/          # 内核事件回放
├─ electron/                # Electron 桌面壳（TypeScript）
│  ├─ main.ts               # 单实例锁、窗口、app:// 协议托管、CSP、导航拦截
│  ├─ preload.ts            # 私有白名单桥 + 主世界装配 window.novel
│  ├─ protocol.ts           # 特权 scheme、CSP 策略（生产 / dev 两版）
│  ├─ db/                   # SQLite schema 与访问层（better-sqlite3）
│  ├─ secrets.ts            # safeStorage 密钥落盘（Linux basic_text 拒绝）
│  ├─ http.ts               # net.fetch 代理 + MessageChannel 分块流式
│  ├─ updater.ts            # latest.json 版本比较与下载页跳转
│  └─ ipc/                  # workspace / secrets / http / updater 四组 handler
├─ packages/
│  ├─ kernel/               # 确定性故事内核（H1–H7 硬约束）
│  ├─ dream-core/           # 梦境编排 / 上下文装配 / 模型适配器
│  └─ contracts/            # 领域契约与事件类型
├─ scripts/
│  ├─ build-electron.mjs    # esbuild：electron/*.ts → electron/dist/*.cjs
│  ├─ scan-secrets.mjs      # 构建产物与跟踪文件密钥扫描
│  └─ check-*.mjs           # 架构约束与测试基线门禁
├─ electron-builder.config.cjs  # 三平台打包配置（dmg+zip / nsis / AppImage）
└─ .github/workflows/       # ci.yml · deploy-pages.yml · desktop-build.yml · release.yml
```

## 当前边界

- 写稿里的「续写 / 改写 / 扩写 / 精简」与梦境的叙述 / 选项卡：配置了提供商 + 模型即走真实模型——外部模型走 BYOK（需 API 密钥），本机 Ollama 免密钥；未配置或调用失败时退回**内置脚本**，并在 toast 里明确说明「已退回离线模板」，不伪装成模型实时输出。
- 梦境的模型接入只生成**叙述与选项卡**，复用现有 effects → 暂存稿 → 确定合并链路；尚未接入 `dream-core` 的 `DreamMachine` / 故事内核（世界事实、硬冲突校验）。
- 桌面 App（Electron）已可本地构建运行：作品与模型配置存本地 SQLite；本机 Ollama 与外部模型经主进程网络代理可用；API 密钥经 `safeStorage` 加密持久化（跨重启保留）；GitHub Actions 在三平台矩阵上自动打包未签名测试产物（见 `desktop-build.yml`）。未签名 artifact 仅内部测试，公开仓库登录用户可下载，勿用于生产。
- **更新与签名**：tag（`v*`）触发 `release.yml`——三平台构建后统一发布 GitHub Release（`.dmg` / `.zip` / `.exe` / `.AppImage` + `SHA256SUMS.txt`）并生成 `latest.json`（`{version, notes, url, sha256, pub_date}`）。应用内「检查更新」比对 `latest.json` 版本，有新版时**打开下载页由用户手动安装**（不做后台静默替换），完成后提示重启。产物**未签名、未公证**：macOS 首次安装仍需绕过 Gatekeeper（系统设置→隐私与安全性→「仍要打开」，或 `xattr -dr com.apple.quarantine '/Applications/AI 小说工坊.app'`），Windows 会弹 SmartScreen（选「更多信息 → 仍要运行」）。应用锁按个人使用场景暂不纳入范围。
- 网页版（GitHub Pages）仍是纯前端体验版：数据存 `localStorage`，直连 Ollama 受 CORS 限制（仅本地 dev 源可用），用于在线试用与跨端预览。
- 网络与排障：桌面 App 的模型请求走 Electron 主进程网络栈（`net.fetch`），遵循 Chromium 的代理设置与系统代理（可用 `--no-proxy-server` 或环境变量调整）；渲染进程不直接发跨源请求，因此不再受浏览器 CORS 与失效代理拦截。运行期错误（模型调用、本地保存、全局未捕获异常）会记录到「设置 → 错误日志」：对已知密钥形态自动脱敏（Bearer / Basic 头、`sk-`、`api_key` 参数、URL userinfo 等，**非穷举**），日志仍可能包含请求 URL 与本机堆栈路径；只存本机 `localStorage`，保留最近 100 条 / 7 天，可复制全部或随时清空。

## 路线图

- **v0.2 已完成**：① 本地模型双通道（本机 Ollama + 外部 BYOK）② 数据层接口与迁移（WorkspacePort / SQLite）③ 桌面壳（SQLite 本地库 / 主进程网络代理绕开 CORS）④ API 密钥系统级加密持久化 ⑤ 桌面版 CI 打包（三平台未签名测试产物）⑥ 发布流程（tag 触发 `release.yml`：GitHub Release + `latest.json`）
- **v0.2.x 已完成**：⑦ 桌面壳由 Tauri 2 迁移到 Electron（`electron/` 主进程 + `window.novel` 白名单桥 + better-sqlite3 + safeStorage + electron-builder 三平台矩阵），Tauri 侧 `src-tauri/` 与 `@tauri-apps/*` 依赖已移除
- **暂缓**：应用锁、代码签名与公证（当前未签名发布，首次安装需绕过 Gatekeeper / SmartScreen）、应用内静默自动更新（当前为下载页手动安装）
- **v0.3**：把 `dream-core` 内核（世界事实 / 硬冲突）接入梦境决策；故事圣经（人物 / 设定 / 伏笔）与一致性提示
- **v0.4**：Markdown / docx 双向导入导出、版本历史、多端同步

## License

[MIT](./LICENSE)
