# 梦境式 AI DM · 端到端原型

把「梦境模式」从设计文档做成**可试用**的端到端原型：定基调 → AI/模板提案 → **点选即生效** → 内核 precheck → commit → 自动接下一轮；硬冲突才打断并给极简裁决卡。

> 交互已按设计师《UX-REVISION.md》做**精简改版**：点一张卡 = 写进世界 = 马上接下一段（1 次点击/轮）；删预览确认页与「继续梦境」按钮；信息降噪（⚙ 收模型、世界事实折叠摘要、来源微标识）；每步一句大白话引导；自由输入按模式分流（模板诚实记笔记、不假装听懂）。

- 世界事实主干来自确定性内核 `@novel/kernel`（H1–H7 硬校验），**内核与契约零改动**。
- 梦境编排逻辑在纯函数层 `@novel/dream-core`（ModelAdapter / ContextAssembler / DreamMachine），可单测。
- 浏览器 Shell 用 React 18 + Vite，只经公开门面消费能力。

## 一、无 key 试用（默认，离线可跑）

不需要任何 API key，不需要网络。走 `MockAdapter`，按内置脚本逐轮吐出**模板提案**——界面与输出都会明确标注「模板提案 · 非 AI 生成」。

### 1. 命令行跑完整一轮（推荐先跑这个）

```bash
cd ai-novel-kernel
npm install
npm run dream
```

会依次演示：定基调 → 提案 → 选卡 → 预览 → precheck/commit → 快照 → 自由输入 → 硬冲突 Blocked + resolutionOptions → 裁决 → 重检再提交。全程打印世界事实常驻区。

### 2. 浏览器可点击界面

```bash
npm run dev:dream
# 打开 http://127.0.0.1:5173
```

点「进入梦境 ▸」即可。默认就是离线模板模式：

- **点一张卡 → 立即写进世界**（toast「✓ 已写入：{后果}」）→ 自动接下一轮（显示「已经写下了 ✓ 正在想下一步…」+ 轻「取消」）；
- **硬冲突才打断**：出现极简冲突卡（`role="alert"`）→ 点一个裁决按钮即自动重检、通过后自动下一轮；
- **世界事实**折叠为一行摘要「◆ 世界事实 · 已写下 N 件事 ▸」，点开可查六组完整事实；
- **明 / 暗双主题，默认暗色**：右上角 ☀/☾ 一键切换，⚙ 设置模态「外观」里也有分段选择；选择存 `localStorage['dream-shell.theme']`，首屏由 `index.html` 内联脚本预置避免闪白；全部颜色走语义 token（`src/styles.css` 的 `:root` 暗色兜底 + `[data-theme='light']` 覆盖）；
- **当前模型 / 模型提供商 / 图例 / 关于**收进右上角 ⚙ 设置模态；⚙ 旁保留极小「模板」或「提供商 · 模型」标签，当前跑什么一眼可见；
- 模板脚本走完 → 「这段梦境先到这儿，已经写下 N 件事。」（可重新开始）。

## 二、自定义模型提供商（真跑 AI 提案）

右上角 **⚙ → 当前模型** 用聚合模型下拉选任意提供商的任意模型（选模型自动带出对应提供商），**⚙ → 模型提供商 → ＋ 添加自定义模型提供商** 填表单。内置一个 **DeepSeek** 预设（`https://api.deepseek.com/v1`，OpenAI Chat Completions 协议，`deepseek-chat` / `deepseek-reasoner`），可编辑、可删除；删光后刷新不会让预设复活。

### 表单字段

| 字段 | 说明 |
|---|---|
| Provider ID | 小写字母开头，只含小写字母/数字/`-`/`_`，最长 32 位；全库唯一，编辑时只读 |
| 显示名称 | 1–40 字，用于顶栏标签与错误文案前缀 |
| API 地址 | `http(s)` 完整地址，自动去掉末尾 `/`；若已包含 `/chat/completions` 或 `/messages` 则原样作为端点 |
| API 协议 | OpenAI Chat Completions / Anthropic Messages / Google Gemini |
| API 密钥 | `type=password`，**永不回显已有值**；编辑时留空表示沿用本次会话内存里的密钥 |
| 模型目录 | 可「获取可用模型」自动拉取，也可「＋ 添加模型」手动填；可为空（目录外 ID 仍可直接发送） |

### 三协议请求构造（`packages/dream-core/src/provider-adapters.ts`）

| 协议 | 生成端点 | 密钥位置 | 目录端点 | SSE 增量解析 |
|---|---|---|---|---|
| `openai-chat` | `POST {base}/chat/completions` | `Authorization: Bearer` | `GET {root}/models` → `data[].id` | `choices[0].delta.content` |
| `anthropic-messages` | `POST {base}/messages` | `x-api-key` + `anthropic-version: 2023-06-01` | `GET {root}/models` → `data[].{id,display_name}` | `content_block_delta.delta.text` |
| `gemini` | `POST {base}/models/{modelId}:streamGenerateContent?alt=sse` | `x-goog-api-key`（**不进 URL**） | `GET {base}/models?pageSize=1000` → `models[].{name,displayName}` | `candidates[0].content.parts[].text` |

Anthropic 会把多条 system 合并为顶层 `system`（`\n\n` 拼接）、其余消息映射为 `assistant|user`，首条不是 `user` 时前置 `继续`；Gemini 使用 `systemInstruction` 与 `contents`（`model|user`）。三协议统一走 `fetch` 流式 + `AbortController` 取消，增量逐字显示；HTTP 401/403/404/429/5xx 有人话错误文案，**任何文案都不含密钥**。

### 获取可用模型与目录外 ID

表单「获取可用模型」先校验 API 地址与密钥（内联报错、不发请求），成功后拉到的模型排在前、原有但不在结果里的模型保留，提示「已获取 N 个模型」；接口返回 0 个提示「接口未返回模型，可手动添加模型 ID」。Gemini 会过滤掉 `supportedGenerationMethods` 不含 `generateContent` 的项。

「当前模型」是**单一聚合模型下拉**（`<select id="model-picker">`）：按提供商分组（`optgroup`）列出**全部提供商的全部模型**（即使某提供商目录为空也会出现并带「✎ 手动输入模型 ID…」），选任意模型自动切换对应提供商 + 模型，不再受当前提供商限制。选中「✎ 手动输入模型 ID…」：若已在该提供商则聚焦输入框（保留当前值）；若换到别的提供商则把 `modelId` 置空并聚焦输入框（不预填第一个模型），此时即出现模型 ID 输入框（`<input list>` + `<datalist>`，**datalist 仅作输入辅助**——完整模型列表始终由上方聚合「模型」下拉提供；留空时 datalist 才会给出全部候选），也可直接输入任意目录外模型 ID，失焦或回车即生效。

保存提供商（添加或编辑）时对当前选择的处理（`nextSelectionAfterProviderSave`）：若当前已选中该提供商且 `modelId` 非空（**含目录外 ID**），原样保留；`modelId` 为空才补目录里第一个模型；当前选的是其他提供商则不受影响；当前是离线模板时，仅「新增」提供商会自动选中它，「编辑」已有提供商不会把用户从离线模板拉走（典型场景：无密钥时选了目录外 `custom-model-x`，编辑填密钥保存后仍生效 `custom-model-x`，不会被覆盖成目录第一个模型）。

### 配置与密钥的边界

- 提供商配置存 `localStorage['dream-shell.providers']`，当前选择存 `localStorage['dream-shell.model-selection']`；`ProviderConfig` 里**永远没有密钥字段**，序列化文本不含任何密钥字样。
- API 密钥只存 **本次会话内存**（`App` 的 `secrets`），刷新页面需重新填；只进请求头，不进 URL / body / 日志 / 错误文案。
- 密钥**只能**在设置的「API 密钥」输入框手填，仅存本次会话内存；刷新需重填。浏览器**绝不**从构建期环境变量注入密钥（`vite.config.ts` 只用默认 `VITE_` 前缀，`DEEPSEEK_*` 不会进前端 bundle）。Node 侧 `npm run dream` 演示脚本仍可用 `DEEPSEEK_API_KEY` 环境变量，但那是命令行进程，与浏览器产物无关。
- 状态行是「当前到底跑什么」的唯一说明：选中提供商但缺密钥 / 缺模型 ID / 提供商已删除，都会明确提示「当前以离线模板运行」及原因，绝不假装是 AI。
- **退化横幅**（`explainOfflineFallback`）：只要选了提供商/模型却仍落到离线模板（最常见：刷新页面或 Vite 热更新把只存内存的密钥清空了），主区顶部常驻 `⚠` 横幅说明原因（「已选 X · 模型，但还没填 API 密钥…现在跑的是离线模板」）并带「去填密钥」按钮直接打开设置——避免用户以为在用真 AI、却一直看到固定模板剧本。

### AI 模式不再机械（提示词、上下文与展示）

以前接上真模型仍显得机械，有五个实打实的原因，都已修掉并有回归测试：

1. **历史里只有内部 id**：点卡后以前写进历史的是 `我选择「c1」。`，下一轮 AI 根本看不到用户选了什么，只能原地打转。现在 `Preview` 记录 `choiceTitle/choiceNarration`，历史写 `我选「先取钥匙」：林澈摘下钥匙…`（`dream-machine.ts`）。
2. **没有实体名录**：提示只给状态快照（`linche.location=...`），AI 不知道实体名与能用的 id，轻则正文冒 id、重则自造 entityId 触发 H7。现在 `startTone` 记下实体名录（id / 类型 / 人话名称，夹具 `ENTITIES` 带 label），上下文含【已登记实体 · events 只能用这些 entityId】，并明确禁止在正文里写 id。
3. **提示词只要求「一句播报」**：现在要求 `narration` 是 2–4 句真正的小说正文（承接上一轮画面、有感官细节与潜台词、遵守人称文风）、每轮必须推进、不用游戏播报腔与套话；选项是真正取舍（title ≤ 8 字），`consequences` 用自然中文说清会发生什么（禁止 `key=value`）；并给出 attribute / storyTime / valid / 唯一 id 的 events 规则，减少被内核拦截。
4. **流式阶段直接显示原始 JSON**（`{"narration":"…`）：现在 `extractPartialNarration` 从半截 JSON 里提前抽出 narration 前缀，流式只逐字显示小说正文，不再给人看机器格式。
5. **密钥被清空却无提示**（见上方「退化横幅」）。

浏览器直连第三方模型会暴露请求来源，BYOK 适合本地/原型演示；生产应改为后端网关代理 + 服务端保管密钥（与本原型解耦，属于后续工程项）。安全细节以安全工程师方案为准。

## 三、四色来源协议（任何状态不只靠颜色）

| 来源 | 视觉（精简后为微标识，淡色 + 图标文字） | 微标识 | 全称（提案抬头 / title） |
|---|---|---|---|
| AI 提案 | 紫色虚线卡边 | ✦ AI | AI 提案 |
| 模板提案 | 灰色虚线卡边 | ▤ 模板 | 模板提案 · 非 AI 生成（每轮抬头说一次） |
| 用户决定 | 墨青淡字 | ✓ 你 | 你的决定 |
| 内核事实 | 中性墨色 | ◆ 世界 | 已写入世界的确定性事实 |
| 硬冲突 | 红色（唯一强色） | ⛔ 标题 + 按钮 | 冲突码/证据收进折叠「详情」 |

软提示（性格/文风）不阻断、可忽略；红色只用于确定性硬冲突。

## 三·补、自由输入（按模式分流）

- **回车直送**（Enter 提交，无中间确认）；
- **BYOK**：`freeInput(text, fallback)` → 生成新提案（流式）；
- **模板模式**：**不调 propose、不推进脚本、不写世界**——只记成一条笔记，并诚实提示「模板模式还没学会读自由输入，这句先记成笔记，不算数也不写进世界。」+「请从上面的走向里选一个继续。」当前卡片保持可点。

## 四、目录与关键代码

```
apps/dream-shell/
  demo.ts                       # npm run dream 的无 key e2e 演示
  fixture.ts                    # 默认梦境场景 + 模板提案脚本
  src/App.tsx                   # 梦境对话台（状态机 UI 编排 + applyModelState 单一入口）
  src/provider-store.ts         # providers / selection 持久化 + resolveEffectiveModel
  src/model-picker.ts           # 聚合模型选择器纯函数（按提供商分组列全部模型 + 手动输入项）
  src/components/
    ChoiceCard.tsx              # 点选即生效卡片
    ConflictCard.tsx            # 极简冲突卡 + 裁决
    WorldFacts.tsx              # 世界事实折叠摘要
    SourceBadge.tsx             # 四色来源微标识
    SettingsMenu.tsx            # ⚙ 设置模态（外观 / 来源标记 / 关于）
    ModelSettings.tsx           # 当前模型 + 模型提供商卡片列表
    ProviderForm.tsx            # 添加/编辑提供商表单 + 获取可用模型
  src/theme.ts                  # 明/暗主题偏好（默认暗色、localStorage 持久化、applyTheme）
  src/__tests__/
    theme.test.ts               # 主题默认值/持久化/容错
    provider-store.test.ts      # 存储容错、往返无密钥、effective 五分支
    model-picker.test.ts        # 聚合选择器：全部模型/编码解码/目录外 custom/manual/25 模型
    provider-save-selection.test.ts  # 保存提供商后选中策略：保留目录外 modelId / 补首个模型 / 不劫持
  src/styles.css                # 双主题语义 token（含 --backdrop）+ 四色协议 + 模态/表单
packages/dream-core/
  src/providers.ts              # 提供商纯类型 + 校验 + 列表纯函数（零 DOM）
  src/provider-adapters.ts      # createModelAdapter / fetchProviderModels（三协议）
  src/sse.ts                    # OpenAI / Anthropic / Gemini 三个 DeltaParser
  src/mock-adapter.ts           # 离线脚本，耗尽抛 ScriptExhausted（默认不循环）
  src/deepseek-adapter.ts       # 原 BYOK 适配器（本轮未改动）
  src/context-assembler.ts      # 纯函数上下文组装
  src/proposal.ts               # 提案解析 + EventSeed → ProposedEvent
  src/dream-machine.ts          # 梦境状态机（precheck/commit/Blocked/裁决）
  src/__tests__/
    providers.test.ts           # 校验/upsert/parse 容错与三条裁决
    provider-adapters.test.ts   # 三协议请求构造、SSE、取消、错误映射、目录解析
    adapters.test.ts            # 原有 SSE / Mock / DeepSeek 单测
```

## 五、验收命令

```bash
npm run typecheck   # TS 全量类型检查（根 + Shell 独立 tsconfig）
npm run build       # tsc 构建
npm test            # 全部单测（217 + AI 体验修复 12，当前 229）
npm run demo        # 原内核调试壳（不回退）
npm run dream       # 梦境无 key 完整一轮
npm run build:dream # 浏览器 Shell 生产构建
```

## 六、已知边界 / 待验证决策点

- **平行世界裁决**：当前 `parallel_world` 只把裁决意图写回后果预告，真正 fork 分支依赖版本 DAG（P1 实验能力），本原型不伪造分支已创建。
- **正文成稿 / provenance / 导出 IR**：属待建服务，本原型聚焦「能对话、能出结构化正文事实」，不含长篇正文排版与合规导出。
- **浏览器直连密钥**：仅适合本地演示；生产须后端代理。安全细节以安全工程师方案为准，本原型不擅自定论。
- **自由输入**：BYOK 路径下自由输入会重新请求模型提案；模板路径下只记成笔记、不推进脚本（不真正理解自由文本语义，诚实降级）。
- **回退不可撤销**：点选即落库（append-only），不提供「撤销已写事实」；想反悔只能在选之前「换一批」。
