# 更新日志

## 未发布

- 桌面版 CI 打包（v0.2 收尾）：
  - 新增 `.github/workflows/desktop-build.yml`（Desktop Build）：在 `macos-latest` 上自动构建未签名的 macOS 桌面产物——`workflow_dispatch`、push 到 `main`（路径过滤：`apps/dream-shell/**`、`packages/**`、`package.json`、`package-lock.json`、`tsconfig*.json`、本工作流）与 `v*` 标签触发；`permissions: contents: read`，显式 `DEEPSEEK_API_KEY: ""`，不引用任何仓库 secrets；`concurrency` 按 ref 取消旧构建
  - 步骤：checkout → 记录 runner 架构（`uname -m`）→ Node 20（npm 缓存）→ Rust stable → `Swatinem/rust-cache@v2`（缓存 `apps/dream-shell/src-tauri/target`）→ `npm ci` → `npm run build:app -- --bundles app`（主产物，未签名时 Tauri 静默跳过签名）→ `npm run build:app -- --bundles dmg`（可选，`continue-on-error`）→ 收集产物
  - 上传 `actions/upload-artifact@v4`（14 天）：`ai-novel-studio-macos-<arch>-unsigned.app.zip`（`ditto` 保留可执行权限）、`ai-novel-studio-macos-<arch>-unsigned.dmg`（可选产物：`--bundles dmg` 步骤 `continue-on-error`，失败只出 `app.zip`）与 `SHA256SUMS.txt`；job summary 说明「未签名 / 未公证，仅供内部测试」及首次打开右键→打开或 `xattr` 去除隔离属性的方法；不创建 Release、不做自动更新与签名公证
  - CI 门禁补齐：`ci.yml` 新增并行 `rust-tests` job（`macos-latest`，Rust stable + `rust-cache`，`cargo test --manifest-path apps/dream-shell/src-tauri/Cargo.toml`）；`desktop-build.yml` 在上传产物前执行 `node scripts/scan-secrets.mjs` 扫描构建产物与跟踪文件
- API 密钥系统钥匙串持久化（桌面 App）：
  - Rust：新增 `src-tauri/src/secrets.rs`，基于 `keyring` 3.6.3（`apple-native` / `windows-native`）封装系统钥匙串（macOS Keychain / Windows 凭据管理器）：服务名 `com.ainovelstudio.desktop`、账户 `provider:<providerId>`；`KeyringBackend` trait 隔离原生与单测内存实现（`cargo test` 不触碰真实钥匙串）；空白 providerId / 密钥直接拒绝，`NoEntry` 读取视为未保存、删除幂等；错误统一为「系统钥匙串访问失败（动作）：原因」且不包含密钥文本。`lib.rs` 注册四个命令：`secret_set` 传 `{providerId, secret}`，`secret_get` / `secret_has` / `secret_delete` 传 `{providerId}`；providerId 格式（`^[a-z][a-z0-9_-]{0,31}$`）与密钥长度（非空、≤ 4096 字符）在 Rust 侧再校验一次（IPC 纵深），新增 Rust 11 条密钥串单测（共 23 条全绿）
  - 前端：新增 `src/data/keyring-vault.ts`（`KeyringVault` 实现 `SecretVaultPort`，经 `invoke` 调上述命令：`secret_set` 传 `{ providerId, secret }`，其余传 `{ providerId }`；失败包装为不含密钥的安全错误，底层文案意外带出密钥时先脱敏）、`src/data/secret-sync.ts`（水合版本号 / 保存钥匙串动作判定 / 按 providerId 串行队列纯逻辑）；`secret-vault.ts` 新增 `createSecretVault()`（桌面 Tauri → `KeyringVault`，浏览器 → `MemoryVault`）与 `isPersistentVault()`；`model-settings.ts` 改经 vault 读写密钥：启动时异步水合已保存密钥（不阻塞渲染；读取失败写入 `secret.vault` 错误日志并退回会话内存）、保存时仅在填写新密钥时写入（编辑留空沿用已保存 / 会话密钥，绝不用空值覆盖）、本机 Ollama 保存不写钥匙串（从其它协议改过来时删除旧条目）、删除提供商同步删除钥匙串条目；桌面端编辑表单提示「已保存在系统钥匙串（留空保持不变）」并提供「清除已保存密钥」（两击确认、3 秒窗口，不弹 confirm，同时清除会话缓存与钥匙串）；提供商行区分「已保存在系统钥匙串」/「密钥已填（仅本次会话）」/「未填密钥」，写入 / 删除失败在设置里显示可见提示（仅记录 `provider=<id>`，不含密钥）并降级为会话内存；写入失败文案明确「新密钥未能写入系统钥匙串，仅保存在本次会话内存（刷新期间有效）；钥匙串中可能仍保留此前保存的旧密钥」
  - 安全加固（复核）：水合结果带 providerId 版本号（保存 / 清除 / 删除 / 改协议即 bump，版本已变的过期结果丢弃，不覆盖会话新状态）、钥匙串写操作按 providerId 入队串行（防慢授权弹窗下「先保存后清除」乱序完成）、协议改成本机 Ollama 保存时删除旧钥匙串条目；章节标题渲染改 `createElement + textContent`，去掉两处 `innerHTML` 汇点（候选抽屉带入文案、梦境带入 chip）；Rust 侧 providerId 格式与密钥长度校验（非法 / 超长拒绝且错误不含密钥）
  - 密钥不回显、不写 localStorage / SQLite / 错误日志；浏览器版与静态网页仍为会话内存（密钥仅存本次会话、刷新需重填）；同步修正相关提示文案（`provider-store` 离线回退说明、`dream-core` 地址凭据提示）
  - 测试：新增 `apps/dream-shell/src/__tests__/keyring-vault.test.ts`（13 例）与 `secret-sync.test.ts`（14 例），全量 27 文件 / 432 用例通过
- 桌面网络与错误日志（v0.2 第五波收尾）：
  - 本机模型请求绕过失效环境代理：`tauri-plugin-http` 的 reqwest 默认读取 `http_proxy` / `https_proxy`，终端里若 export 了不可用的代理（如 `127.0.0.1:7897` 并未监听），发往 `127.0.0.1:18900` 的本机请求也会被丢给死代理 → `Connection refused`，界面只看到通用文案 `error sending request for url (...)`。新增 `src/data/desktop-fetch-proxy.ts`（纯逻辑、无 `@tauri-apps/*` 依赖）：对 loopback 目标显式传 `proxy: { all: { url, noProxy: '127.0.0.1,localhost,::1,[::1],127.0.0.0/8' } }`，reqwest 不再探测环境 / 系统代理、loopback 一律直连；非 loopback 目标不注入，仍走系统 / 环境代理；调用方自带 `proxy` 时不覆盖。`getDesktopFetch()` 对每个请求套用该策略，浏览器下仍返回 `undefined`；「获取可用模型」失败且文案属于「请求没到服务」时，错误提示追加自查建议（服务是否启动 / 端口 / 终端 `http_proxy`）
  - 错误日志：新增 `src/shell/error-log.ts`（脱敏 / 裁剪 / 去重 / 格式化的纯函数 + localStorage 运行时单例，缺存储时退化为纯内存）。捕获点：`model.fetch`（设置里获取可用模型）、`model.generate`（候选抽屉 / ghost 补全 / 梦境）、`persist.local`（localStorage 落盘失败）、`desktop.bootstrap`（桌面启动引导失败）、`window`（全局 error / unhandledrejection）；`AbortError`（用户主动取消）不入库。写入前对**已知密钥形态**自动脱敏（`Bearer` / `Authorization: Basic` 认证头、`sk-` 长串、`api_key / apiKey` 键值与 JSON 值、URL 的 `key / token / api_key` 参数与 `user:pass@` userinfo）——模式化兜底、非穷举，日志仍可能包含请求 URL 与本机堆栈路径；仅存本机 `localStorage`、保留最近 100 条 / 7 天，同 scope + 文案 60s 内去重，消息 500 / 详情 2000 字符上限；设置 → 错误日志 可查看（`createElement` + `textContent` 渲染，不用 innerHTML）、复制全部、二次确认清空（同时移除 localStorage 键）
  - 测试：新增 `apps/dream-shell/src/__tests__/desktop-fetch-proxy.test.ts`（13 例）与 `error-log.test.ts`（29 例），全量 25 文件 / 405 用例通过
- 正文栏取消最大宽度限制，铺满编辑区；左右留白随视口弹性伸缩（约 3vw，上限 64px）
- 桌面端（≥1024）顶栏新增 `☰`：收起 / 展开章节栏，正文区可占满整窗；收起状态存 `localStorage`
- 宽屏正文字号：≥1600 为 18px
- 暗色主题可读性：提亮次级文字（`--ink-soft` #98a0b0→#aab2c2、`--ink-faint` #7c8291→#8f97a8，对比度约 6.7→8.3 / 4.6→6.0）；梦境原文栏压暗 0.62→0.88；写稿 ghost 0.62→0.82
- 梦境模式不再遮挡底部状态条（`dream-layer` 底部让出 `--sbh`，移动端同步，键盘弹起时不残留空隙）
- 小说文本不再弱化展示：梦境原文栏 / 暂存稿 / 选项描述 / 写稿 ghost 与「续写」胶囊统一用主文字色与不透明；diff 删除段改用删除线 + 淡红底区分
- 暗色主题换用「石墨靛 Graphite Indigo」配色：四级表面阶梯 bg→panel→editor→raised 由 1.06/1.04/1.08 提到 1.12/1.14/1.18，边线 `--line` 对 panel 由 1.27 提到 1.55；文字 ink/soft/faint 对 editor 为 13.15 / 9.0 / 5.99；强调色同步提亮（brand #7fd8c9 · ai #bcaef8 · warn #e9af62 · hard #f5866f）
- 明色主题补足对比度：`--ink-soft` #6d6a61→#514e45、`--ink-faint` #78756b→#6d6960、`--warn` #b0701a→#8d5a0c、`--line` #e7e2d6→#ded7c6
- 多主题：新增 5 套可配置主题（暗：石墨靛／中性炭／高对比；明：暖纸／素白），设置弹窗改为主题色板卡片；☀/☾ 在最近一套暗色与明色间切换；旧偏好 `dark`/`light` 自动迁移为 graphite/paper
- 梦境大屏布局：原文移到左侧（280px，panel 底色，可收起，状态持久化），暂存稿居中为主区（1fr，editor 底色，正文 15px），梦境选项卡居右 400px；收起后暂存稿占满左侧全部宽度
- 恢复模型选择模块：设置弹窗重新接入「当前模型 / 模型提供商」（聚合模型下拉、手动模型 ID、DeepSeek 预设、自定义提供商增删改、三协议、拉取模型目录、字段校验与凭据警告）；沿用 `provider-store.ts` / `model-picker.ts` / `@novel/dream-core` 与旧存储键，老配置直接出现
- 写稿续写（ghost）与改写 / 扩写 / 精简接入真实模型（BYOK，流式输出，可在生成中取消）；未配置密钥或调用失败时自动退回离线模板并提示；API 密钥只存会话内存；状态栏新增当前模型指示（点击打开设置）
- 底部状态条新增正文字号快捷调节 `A− / 字号值 / A+`（12–28px，0.5 步进，点数值恢复默认，本地持久化）；移动端「更多」菜单增加字号切换
- 样式巡检与修复：主题卡片桌面 5 列一行、移动端末张占满整行，消除 3+2 / 2+2+1 的缺口；模型设置区块在五套主题与四档断点下统一 token 样式；清理旧主题分段控件与设置 `.seg` 残留样式；状态条移动端紧凑排版不溢出
- 梦境接入 BYOK 真实模型（v0.2 第一波）：进场即由模型现场生成每一步的叙述与 A / B / C 选项卡，叙述逐字流式显示；步骤标注「· AI 生成」，脚本回退标注「· 离线模板」；模型越权的 `replace` / `remove` 收敛为安全的追加段落，避免空引用；解析失败 / 调用失败 toast 说明原因并回退脚本步骤；关闭梦境与切换章节时通过递增序号 + `adapter.cancel()` 取消在途请求，拦截迟到响应；本波只生成叙述与选项卡，不接故事内核（世界事实 / 硬冲突）
- 本机 Ollama 双通道（v0.2 第二波）：新增第四条模型协议「本机 Ollama（无需密钥）」，填 loopback 地址即自动拉取已装模型目录（过滤纯嵌入模型），走原生 `/api/chat` NDJSON 流式通道；思考链的 `thinking` 字段丢弃、不混入正文；梦境请求自动加 `format:'json'` 保证结构化输出；思考模型预算过小只产出思考链时抛明确错误（提示换 llama3.2 或调高最大输出），不再静默返回空串。与既有三协议 BYOK 并列，写稿与梦境调用链不变；新增 13 条单测（20 文件 / 331 用例全绿）
- 数据层接口与迁移（v0.2 第三波）：新增 `WorkspacePort` 接口与 `LocalStorageStore`（沿用全部 9 个历史存储键，行为与 v0.1 一致）、`buildLegacySnapshot/applyLegacySnapshot` 纯函数（供 SQLite 迁移归档）、`SecretVaultPort` + `MemoryVault`（密钥仅会话内存）；新增 12 条单测（21 文件 / 343 用例全绿）
- Tauri 2 桌面 App 与 SQLite 本地库（v0.2 第四波）：`apps/dream-shell/src-tauri/` 桌面壳（Rust，identifier `com.ainovelstudio.desktop`，最小权限 capabilities + CSP）；rusqlite（bundled）本地 SQLite 库 `workspace.sqlite3` 存作品 / 章节 / 段落 / 模型提供商配置 / 当前模型选择 / 迁移归档，`workspace_save` 单事务整树保存，启动以 SQLite 为权威来源，首次启动自动迁移并归档浏览器旧数据；TS 侧 `TauriWorkspaceStore` 实现同一 `WorkspacePort`，`main.js` 启动引导 + `persistNow` 异步落库；桌面网络请求走 `plugin-http`（Rust 网络栈、支持流式响应体）绕开 CORS，Ollama 与外部 BYOK 模型在 App 内均可用；新增 Rust 8 条单测，`cargo test` 全绿

- 修复重启后新建章节时两章同时被选中：id 序号计数器每次启动从 0 开始，已有的 `d1` / `d2`（以及首次启动的默认示例章节）未同步进计数器，新建章节再次拿到 `d1` 与第一章撞 id（`activeId='d1'` 两项同时高亮，且编辑器实际读写第一章）。新增 `shell/id-seq.ts`（`createIdSeq` / `healDocumentIds`）：加载存档（浏览器 localStorage 与桌面 SQLite 共用路径）及首次启动默认文档均先把已有章节 / 段落 id 的序号吸收进分配器，再把旧存档里已重复或为空的 id 自动重分配，并对悬空的 `activeId` 兜底回退首章；新增 10 条 id-seq 单测
- 章节回收站：删除章节改为移入回收站（可随时恢复），不再直接销毁；侧栏底部新增「回收站（数量）」入口与弹窗，列出标题、移入时间、段数，支持恢复（按删除前位置插回并切换到该章）与彻底删除；仅回收站内「彻底删除 / 清空回收站」并二次确认后才真正删除；删除后 toast 提供「撤销」。数据模型新增 `WorkspaceSnapshot.trash`（`deletedAt` / `origIndex`），浏览器 localStorage 与桌面 SQLite 双侧持久化；SQLite schema 升至 v2，新增 `trash_chapters` / `trash_paragraphs` 表（`CREATE TABLE IF NOT EXISTS`，旧库打开自动升级，旧快照缺 `trash` 字段按空处理）；`deleteDoc` 等纯逻辑抽到 `shell/trash.ts`（8 条单测），Rust 新增 4 条单测（含带回收站往返、旧 JSON 兼容、v1 老库升级）。另将操作确认条 `action-sheet` 的层级提到弹窗之上（`z-index` 90），保证回收站弹窗内的彻底删除 / 清空确认可正常点击
- 模型设置：新增自定义模型提供商时，输入 Provider ID 会自动同步到「显示名称」；手动修改过显示名称后不再被后续 ID 输入覆盖（编辑已有提供商时视为已手动命名）

## v0.1.0 — 2026-12-17

初版发布：把「双模式创作工作台」落地为可构建、可部署的 Web 外壳。

### 新增

- **写稿模式**：段落式编辑（一段一行，`Enter` 开新段）；章节目录与新建 / 改名 / 删除；撤销（`⌘Z`）
- **主动续写**：段尾 `✦ 续写` 胶囊或 `⌘↵` 发起，思考中可取消，逐字流式 ghost，完成后 `Tab` 采纳 / `⇧Tab` 换一版 / `Esc` 忽略
- **选中工具条**：改写 / 扩写 / 精简 / 续写，候选抽屉（方向键 + 回车）
- **梦境（抉择）模式**：暂存稿 / 只读原文 / 选项卡三栏，选项只进暂存稿，「确定合并」才动正文；`diff` 查看
- **导出**：TXT / Markdown，首行缩进两字符、段间空一行、忽略空段，所见即所得预览，复制与下载
- **壳层**：暗 / 明双主题（首屏无闪白）；L / M / S / XS 四档响应式；移动端章节抽屉、续写 dock、软键盘视口适配、返回栈逐层关闭浮层
- **本地持久化**：作品、当前章节、导出设置与主题保存在 `localStorage`
- 仓库工程化：根 README、LICENSE（MIT）、CHANGELOG、GitHub Actions（CI + Pages 在线体验）、应用截图

### 已有（随仓库一同发布）

- `packages/kernel`：H1–H7 硬约束故事内核；`packages/dream-core`：梦境状态机、上下文装配与三协议模型适配器
- 19 个测试文件 / 317 条用例；TS 严格类型检查；密钥扫描门禁

### 已知边界

- 写稿里的续写 / 改写 / 扩写 / 精简与梦境选项卡当前由内置脚本驱动，用于走通交互、排版与移动端体验
- 真实 BYOK 模型调用与故事圣经 / 一致性内核将在 v0.2 接入新外壳
