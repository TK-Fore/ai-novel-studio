# AI 小说工坊 · ai-novel-studio

> **v0.1.0 · 双模式创作工作台** — 写稿（一段一行）+ 梦境（抉择）；网页版在线体验 + Tauri 2 桌面 App（本地 SQLite 库）。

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
- 配置了提供商 + 模型后，写稿的「续写 / 改写 / 扩写 / 精简」走真实模型（流式 ghost 与候选抽屉）；外部模型需 API 密钥，本机 Ollama 免密钥；未配置或调用失败时自动退回内置脚本并在 toast 说明原因；**外部 API 密钥在桌面 App 存入系统钥匙串（macOS 钥匙串 / Windows 凭据管理器），网页版只存本次会话内存**，不写 localStorage / SQLite、不回显
- 响应式四档：L ≥1240 / M 1024–1239 / S 768–1023 / XS ≤767
- 移动端：章节抽屉（拖拽关闭）、底部续写 dock、键盘弹起视口适配、系统返回逐层关闭浮层
- 本地自动保存（`localStorage`）：作品、当前章节、导出设置、主题、字号、模型提供商与当前模型选择（不含密钥）；不联网、不上传，清除站点数据即清空

**桌面 App（Tauri 2）**

- 桌面壳在 `apps/dream-shell/src-tauri/`（Rust），窗口加载同一套前端界面，UI 无需重写
- **自带数据管理**：作品 / 章节 / 段落 / 模型提供商配置 / 当前模型选择存入本地 SQLite 库 `workspace.sqlite3`（macOS 位于 `~/Library/Application Support/com.ainovelstudio.desktop/`）；`workspace_save` 单事务整树保存，启动以 SQLite 为权威来源；首次启动会把浏览器版 `localStorage` 里的旧作品一次性迁移进库并归档原始快照
- **双通道模型在桌面内都可用**：桌面网络请求走 Rust 侧 `plugin-http`（支持流式响应体），绕开 WebView 的 CORS 限制——本机 Ollama 与外部 BYOK 模型都能在 App 内直接拉取模型并流式生成；CSP 仅放行本机模型地址（`127.0.0.1` / `localhost`）与 HTTPS
- 权限最小化：capabilities 只授予核心 API 与受作用域约束的 HTTP；密钥不写 SQLite / localStorage——桌面端存入系统钥匙串（服务 `com.ainovelstudio.desktop`，账户 `provider:<providerId>`），网页版仅会话内存；密钥不回显、不进错误日志，（桌面端）可在提供商编辑表单「清除已保存密钥」或在系统钥匙串中手动删除
- 桌面数据层与网页共用 `WorkspacePort` 接口（`src/data/`）：`TauriWorkspaceStore`（SQLite）与 `LocalStorageStore`（网页）可无缝切换
- **CI 打包**：GitHub Actions 工作流 `.github/workflows/desktop-build.yml`（Desktop Build）在 `macos-latest` 上自动构建**未签名**的 `.app` / `.dmg` 并上传为构建产物（含 `SHA256SUMS.txt` 与首次打开说明），上传前运行密钥扫描；手动触发或推送 main / `v*` 标签时运行；不发布 Release、不依赖任何 secrets；`.dmg` 为可选产物（`continue-on-error`，失败不阻断，至少产出 `.app.zip`）；签名、公证与自动更新暂缓，artifact 未签名仅内部测试——公开仓库中登录用户可下载，勿用于生产（首次打开需右键→打开，或 `xattr -dr com.apple.quarantine '/Applications/AI 小说工坊.app'`）

**工程**

- TypeScript 严格模式类型检查、30 个测试文件 / 470 条用例、Rust `cargo test` 23 条（CI 独立 job）、Vite 生产构建、密钥扫描门禁（CI 与桌面打包上传前）
- `packages/kernel`：H1–H7 硬约束故事内核；`packages/dream-core`：提案编排与四通道模型适配器（OpenAI Chat Completions / Anthropic Messages / Google Gemini / 本机 Ollama）

## 本地运行

要求 Node ≥ 20。

```bash
npm install

npm run dev:dream      # 网页开发：http://127.0.0.1:5173（热更新 + 底部「开发预览」设备切换条）
npm run dev:dream:lan  # 同上，监听 0.0.0.0：手机/平板用局域网 IP 真机预览（终端打印 Network 地址）
npm run preview:dream  # 预览生产构建 → http://127.0.0.1:4173（需先 build:dream；无开发预览条）
npm run build:dream    # 网页生产构建 → apps/dream-shell/dist
npm run typecheck      # 类型检查
npm test               # 470 条用例
```

### 开发预览（仅 dev 模式，不进打包产物）

日常打磨交互只跑 `npm run dev:dream`，不用反复打包：

- **PC 模式**：页面底部（状态条上方）有一条「开发预览」浮条：`PC` / `手机 390×844` / `平板 820×1180` / `收起`。可收起成 `◐` 小圆钮，刷新后保持（`sessionStorage['ai-novel-studio:dev-preview:collapsed']`）。
- **手机 / 平板模式**：页面切成一个设备外框，应用本体在**同源 iframe** 里以 390×844 或 820×1180 的真实视口启动 → CSS 媒体查询（767 / 1023 / 1239 断点）按该宽度真实生效，不是把桌面布局挤窄。窗口放不下时设备框会等比缩放适配（最小 0.25）；`刷新框内` 只重载 iframe。当前设备存于 `sessionStorage['ai-novel-studio:dev-preview:device']`（`pc` | `phone` | `tablet`）。
- **边界**：`(pointer: coarse)` / `(hover: none)` 无法在桌面浏览器里伪造，只给框内 `<html>` 设了 `--tap: 44px` 近似触摸目标；真正的触控/悬停手感请用 `npm run dev:dream:lan` 在真机打开，或 Chrome DevTools 设备模式。`npm run dev:app`（Tauri 桌面窗口）不挂浮条（窗口最小宽度 980）。
- **打包不受影响**：`dev-preview` 模块只在 `import.meta.env.DEV` 时被 `main.js` 动态 `import()`；`build:dream` / `build:app` / Release 产物里经 rollup 常量折叠 + 死代码消除后**完全不包含**它（`dist/assets/*.js` 搜不到 `dev-preview` / `dp-pill`）。
- **数据口径**：浏览器 dev 模式读写的是浏览器 `localStorage['ai-novel-studio:workspace']`，与桌面 App 的 SQLite 库不互通；要看桌面真实数据用 `npm run dev:app`。

建议节奏：功能与交互迭代全部在 `dev:dream` / `dev:dream:lan`（必要时 `dev:app`）完成；一个比较大的迭代收尾或要发给别人试用时，再 `npm run build:dream` 或打 `v*` 标签走 Release。

桌面 App（Tauri 2，需 Rust 工具链；首次编译较久）：

```bash
npm run dev:app        # 桌面开发窗口（先起 Vite，再开 Tauri 窗口）
npm run build:app      # 构建桌面应用 → apps/dream-shell/src-tauri/target/release/
cd apps/dream-shell/src-tauri && cargo test   # Rust 测试（23 条：SQLite 12 + 系统钥匙串 11）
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
│  │  │  ├─ shell.css       # 五套主题 token、四档断点、组件样式
│  │  │  └─ app.js          # 写稿 / 续写 / 梦境 / 导出 / 移动端壳层
│  │  ├─ src/data/          # 数据层：WorkspacePort / LocalStorageStore / TauriWorkspaceStore / SecretVaultPort
│  │  ├─ src-tauri/         # Tauri 2 桌面壳（Rust）：SQLite 数据层（rusqlite）、命令、capabilities/CSP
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

## 当前边界

- 写稿里的「续写 / 改写 / 扩写 / 精简」与梦境的叙述 / 选项卡：配置了提供商 + 模型即走真实模型——外部模型走 BYOK（需 API 密钥），本机 Ollama 免密钥；未配置或调用失败时退回**内置脚本**，并在 toast 里明确说明「已退回离线模板」，不伪装成模型实时输出。
- 梦境的模型接入只生成**叙述与选项卡**，复用现有 effects → 暂存稿 → 确定合并链路；尚未接入 `dream-core` 的 `DreamMachine` / 故事内核（世界事实、硬冲突校验）。
- 桌面 App（Tauri 2）已可本地构建运行：作品与模型配置存本地 SQLite；本机 Ollama 与外部模型经 Rust 侧网络通道可用；API 密钥持久化到系统钥匙串（跨重启保留）；GitHub Actions 可自动打包未签名的 macOS `.app` / `.dmg` 测试产物（见 `desktop-build.yml`；`.dmg` 为可选产物，失败不阻断，至少产出 `.app.zip`；未签名 artifact 仅内部测试，公开仓库登录用户可下载，勿用于生产）。
- **自动更新与签名**：tag（`v*`）触发 `release.yml` 发布签名版本——用 Tauri updater + minisign 签名实现自动更新（客户端通过 `tauri.conf.json` 内的公钥校验），代码签名采用**自签名证书**（`scripts/macos-signing-cert.sh` 生成；身份锚定证书而非 cdhash，保证钥匙串授权跨版本稳定、更新后不再反复弹密码框）。未做 Apple 公证，**首次安装仍需绕过 Gatekeeper**：系统设置→隐私与安全性→「仍要打开」，或执行 `xattr -dr com.apple.quarantine '/Applications/AI 小说工坊.app'`。应用锁按个人使用场景暂不纳入范围。
- 网页版（GitHub Pages）仍是纯前端体验版：数据存 `localStorage`，直连 Ollama 受 CORS 限制（仅本地 dev 源可用），用于在线试用与跨端预览。
- 网络与排障：桌面 App 里发往本机（`127.0.0.1` / `localhost` / `::1`）的模型请求已显式绕过系统与环境代理（`noProxy`），不再被终端里失效的代理拦住；远程模型请求仍走系统 / 环境代理——如遇远程请求失败，请检查终端 `http_proxy` / `https_proxy`。运行期错误（模型调用、本地保存、全局未捕获异常）会记录到「设置 → 错误日志」：对已知密钥形态自动脱敏（Bearer / Basic 头、`sk-`、`api_key` 参数、URL userinfo 等，**非穷举**），日志仍可能包含请求 URL 与本机堆栈路径；只存本机 `localStorage`，保留最近 100 条 / 7 天，可复制全部或随时清空。

## 路线图

- **v0.2 已完成**：① 本地模型双通道（本机 Ollama + 外部 BYOK）② 数据层接口与迁移（WorkspacePort / SQLite）③ Tauri 2 桌面壳（SQLite 本地库 / plugin-http 绕开 CORS）④ API 密钥系统钥匙串持久化 ⑤ 桌面版 CI 打包（未签名测试产物）⑥ 签名发布与自动更新（tag 触发 `release.yml`：自签名证书 + updater minisign 产物 + GitHub Release + `latest.json`）
- **暂缓（不在 v0.2）**：应用锁、Apple 公证（自签名发布已支持，首次安装需绕过 Gatekeeper）
- **v0.3**：把 `dream-core` 内核（世界事实 / 硬冲突）接入梦境决策；故事圣经（人物 / 设定 / 伏笔）与一致性提示
- **v0.4**：Markdown / docx 双向导入导出、版本历史、多端同步

## License

[MIT](./LICENSE)
