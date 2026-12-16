# 自定义模型提供商基建 · 独立验证报告（fresh eyes）

- 验证人：novel-qa-engineer（严过关）
- 目的：对刚交付的「多协议适配器 + 设置 UI」做独立证明/推翻，供交付前质量裁决。
- 独立性：不 import、不复用实现者新增的 `providers.test.ts` / `provider-adapters.test.ts` / `provider-store.test.ts` 的 fixture 与断言角度；全部探针自造数据（哨兵密钥 `IV-SECRET-TOKEN-9f3a7c` / `IV-STATE-KEY-77aa11`、`IV-Gateway`、`iv-*` 实体）。
- 交付物（仅新增，未改任何实现文件）：
  - `packages/dream-core/src/__tests__/independent-provider-validation.test.ts`（17 条）
  - `apps/dream-shell/src/__tests__/independent-state-validation.test.ts`（11 条）
  - `docs/provider-independent-validation.md`（本文件）
- 未修改 `packages/contracts`、`packages/kernel`、任何实现源码；无 git 仓库故未 commit。

---

## 1. 环境与命令（真实输出）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | **PASS (exit=0)**（`tsc -p tsconfig.json --noEmit && tsc -p apps/dream-shell/tsconfig.json --noEmit`） |
| `npm test`（验证前基线） | **PASS**：Test Files 11 passed (11)，Tests **164 passed (164)** |
| `npm test`（加入 28 条独立探针后） | **PASS**：Test Files 13 passed (13)，Tests **192 passed (192)** |
| `npx vitest run <两个独立文件>` | **PASS**：2 files / **28 tests** |

> 更正说明：我第一版探针自身有 4 处错误（vitest `toThrow` 不支持函数谓词、假 reader 永不 resolve、SSE 拼接少一个 `}`）及 1 处 TS2638 类型错误，均已修正后重跑。**这些是我探针的问题，不计入实现缺陷**；最终 typecheck 与 192 tests 全绿，未破坏现有门禁。

---

## 2. 逐项验证结论

### 2.1 密钥边界（最高优先级）

| 探针 | 观测 | 判定 |
|---|---|---|
| IV-1.1 三协议 × 6 个 HTTP 状态（401/403/404/429/500/418）：URL+body+错误文案扫描 | 全部不含哨兵密钥；密钥仅出现在 header | PASS |
| IV-1.2 fetch 网络异常 message 含密钥 | `IV-Gateway 网络请求失败：connect to *** failed`（三协议一致），已脱敏 | PASS |
| **IV-1.3 流读取异常 message 含密钥** | **`stream reset by peer, bearer IV-SECRET-TOKEN-9f3a7c`，含密钥 = true** | **FAIL（真实缺陷，见 §3.1）** |
| IV-1.4 fetchProviderModels 各失败路径（401/403/404/429/503、坏 JSON、带密钥网络异常）× 三协议 | 全部不含密钥 | PASS |
| IV-1.5 构造异常（空 key / 空 modelId / 非法 baseUrl） | `请先填写 API 密钥` / `请先选择或输入模型 ID` / `API 地址不合法…`，无密钥 | PASS |
| IV-1.6 cancel 路径 | 收敛为 `AbortError`，文案 `aborted` 无密钥 | PASS |
| IV-1.7 ProviderConfig 结构 | 键恰为 `baseUrl/id/models/name/protocol`，**无 apiKey 字段**（结构性保证） | PASS |
| IV-S2.1~S2.4 localStorage | 仅写 `dream-shell.providers` / `dream-shell.model-selection` 两键；序列化文本无密钥、无 `apikey` 字样；密钥只在内存 `secrets` | PASS |
| 全局静态扫描 | 实现文件**零 console 日志语句**；`provider-adapters.ts` 无 `?key=`/密钥进 body 的拼接 | PASS |

**结论**：除流读取异常路径外，密钥边界（含持久化、文案、URL、body、构造/取消/目录拉取各路径）达标。

### 2.2 三协议请求构造 vs 官方格式（已 WebSearch 查证）

| 协议 | 核验项 | 观测 | 判定 |
|---|---|---|---|
| OpenAI | `Authorization: Bearer`、`/chat/completions`、`messages` 含 system、`stream:true`、`max_tokens` | 逐字段匹配 | PASS |
| Anthropic | `x-api-key`、`anthropic-version: 2023-06-01`、`anthropic-dangerous-direct-browser-access: true`、**顶层 system**（非 messages 内）、**首条 user**、`max_tokens` 必填、`content_block_delta`/`text_delta` SSE | 逐字段匹配官方；首条为 assistant 时自动补 `{role:'user',content:'继续'}`，符合官方"首条必须 user / 交替轮次" | PASS |
| Gemini | `x-goog-api-key` **不进 URL**、`systemInstruction:{parts:[{text}]}`、`contents` role 仅 `user`\|`model`、`:streamGenerateContent?alt=sse`、`maxOutputTokens` | 逐字段匹配官方；`models/` 前缀正确剥离 | PASS |
| 目录拉取 | Gemini `/models?pageSize=1000` + header 认证；Anthropic `/models` 带三头；OpenAI `/models` | URL 均不含密钥 | PASS |
| SSE 三解析器 | OpenAI `choices[0].delta.content`、Anthropic `content_block_delta.text_delta`、Gemini `candidates[0].content.parts[].text`；跨 chunk 半行、非法 JSON、`[DONE]` 容错 | 协议内自洽 | PASS |

> 查证依据：Anthropic 官方/参考文档（x-api-key、anthropic-version、顶层 system、首条 user、max_tokens 必填、typed SSE 事件）；Google 官方 REST 参考（x-goog-api-key 与 ?key= 二选一、systemInstruction.parts、role 仅 user/model、maxOutputTokens、alt=sse 的 GenerateContentResponse 结构）；OpenAI Chat Completions 通用格式。**未发现与官方协议不符之处。**

### 2.3 状态一致性

| 探针 | 观测 | 判定 |
|---|---|---|
| IV-S1.A~E `resolveEffectiveModel` 五分支 ↔ `effectiveStatus` 状态行 | 显式 mock / provider 缺失 / modelId 空 / 密钥空 / provider 生效，逐一对应："离线模板（非 AI 生成）" / "所选提供商已不存在" / "请选择或输入模型 ID" / "尚未填写 API 密钥" / "当前生效：IV 提供商 · iv-m（AI 生成）"；状态行均不含密钥 | PASS |
| 顶栏标签派生 | `effective.kind==='provider'` 才显示模型名，否则"模板"（`SettingsMenu` 56-58 与 `App` 396-398 同口径） | PASS |
| proposal-source / 自由输入分支 | `proposal.origin` 决定提案抬头；`effectiveKind==='mock'` 决定自由输入记笔记 vs 真生成，均与 effective 同派生 | PASS |
| 目录外 modelId | 不校验目录即生效，状态行与 effective 一致 | PASS |
| 改配置后下次提案用新适配器 | `applyModelState` 经 `M(adapter)` 重建 DreamMachine（新 adapter）；`startDream` 用 `M(resolveAdapter())`，`resolveAdapter` 依赖 `[effective]`；`effective` 由 (selection, providers, secrets) 每次渲染重算 → 单一事实源成立 | PASS（源码推演 + 状态链核对） |

> 实现者测试完全未覆盖导出纯函数 `effectiveStatus`（grep 确认仅 ModelSettings.tsx 定义与引用），本次为新增覆盖。

### 2.4 容错与 append-only

| 探针 | 观测 | 判定 |
|---|---|---|
| parseProviderList | null / 空串 / 坏 JSON / 非数组 → `[deepseek]`；合法空数组 / 全非法项 → `[]`（删光后刷新不复活预设） | PASS |
| upsertProvider 编辑不存在 id | 返回 `errors.id`，不悄悄变新增，原数组不变 | PASS |
| 删光后 serial→parse 往返 | 仍 `[]`；selection 指向已删 provider 时 `resolveEffectiveModel` 回落 mock、状态行提示"已不存在" | PASS |
| normalizeProviderBaseUrl 对抗输入 | 去尾斜杠、`ftp://`/`javascript:` 拒绝 | PASS |
| **零改动核验（mtime/SHA）** | kernel/contracts 全部 `13:14~13:51`；`deepseek-adapter.ts` `15:45:32`；本轮新基建文件 `16:44~17:05`（providers 16:44、provider-adapters 16:47、sse 16:44、provider-store 16:49、App 16:51、ModelSettings 17:05…）。**改动窗口内 kernel/contracts/deepseek-adapter 的 mtime 均早于窗口起点**，无改动。SHA256 已记录（见下） | PASS（见 §4 局限） |

关键 SHA256（本轮未变）：
```
2837a2c91cf1bac82a6b8a2a053193c8b1f2b318e6d947ede8a34369beb96e5d  packages/dream-core/src/deepseek-adapter.ts
0ab6938671ae460027434379a0c5568a0dc3da9f4627db21c95e73eb2bdeff06  packages/kernel/src/hard-constraint-engine.ts
1c453cf6f8e0857d80d0efa07869a9218091d68918c8c6b08766eec51eefe13f  packages/contracts/src/core.ts
```

### 2.5 无障碍与明暗主题（静态独立佐证，区别于主理人 CDP 点击）

| 项 | 观测 | 判定 |
|---|---|---|
| 模态关闭与焦点 | `SettingsMenu` 39-54：Esc / backdrop `onMouseDown` / × → `close()` → `setTimeout(() => gearRef.current?.focus(), 0)`；打开时聚焦 `.modal-close` | PASS（源码） |
| 无障碍属性 | `role=dialog` + `aria-modal` + `aria-labelledby`；`aria-haspopup=dialog` + `aria-expanded`；ProviderForm 各控件 `aria-invalid` + `role=alert` 错误提示 + `aria-describedby`；`focusFirstError` 自动聚焦首个错误字段 | PASS（源码） |
| 明暗 token | 暗/明各 **23 个**语义 token，**键集合完全对称**（缺 0 / 多 0）；`:root` 兜底暗色，`color-scheme` 同步 | PASS |
| 表单控件对比度（WCAG AA 正文需 ≥4.5） | 正文 dark **12.81** / light **13.93**；次要文字 6.70 / 5.24；焦点环 7.98 / 6.04 | PASS |

---

## 3. 发现清单（文件:行号 + 复现 + 严重度）

### 3.1【真实 bug · 中危】流读取异常路径未脱敏，密钥可能回显到 UI

- **位置**：`packages/dream-core/src/provider-adapters.ts:255-268`（`reader.read()` 的 `try/finally` 无 catch，异常直接上抛）；对照同文件 `:43-47` `redactKey` 与 `:243-247` fetch 层已脱敏、以及 `:4-5` 的安全约定「绝不进任何错误文案或日志」。
- **复现**（IV-1.3，自造数据）：
  ```ts
  const reader = { read: async () => { throw new Error(`stream reset by peer, bearer ${SECRET}`); }, releaseLock(){} };
  const adapter = createModelAdapter(TARGET, { fetchImpl: captureFetch([], { reader }) });
  await adapter.generate(REQ);
  // 实测抛出 message = "stream reset by peer, bearer IV-SECRET-TOKEN-9f3a7c"
  ```
- **影响链**：`generate` 抛出的 Error → `App.tsx:190-193 fail()` → `setErrorMsg(err.message)` → `GuideLine` `case 'error'`（App.tsx:540）渲染 `这一步没想出来（${errorMsg}）`，**密钥明文显示在引导句上**；该文案还可能被用户复制/截图。
- **可达性**：真实浏览器 `fetch` 的流中断通常抛通用网络错误（不含密钥），故不是必现；但 BYOK 面向"中转站 / 自部署服务"（ProviderForm.tsx:131），第三方/网关可能在错误 message 里回显请求头或 URL；且 `createModelAdapter` 的 `opts.fetchImpl` 允许注入任意实现（测试/未来桌面壳适配层），异常 message 不可控。实现者自己的注释已把"任何第三方 fetch 抛出的 message"列为脱敏承诺范围，此处**承诺未覆盖全路径**。
- **与实现者测试的关系**：`provider-adapters.test.ts:255` 只测了 fetch 层网络异常脱敏，`:211-236` 的取消/错误组未覆盖 `reader.read()` 抛错；故 164 全绿未发现此缺口。
- **建议修复（交裁决，我未改）**：在 `:266 finally` 之前加 `catch (err)`：若为 Abort → `abortError()`；否则 `throw new Error(`${target.providerName} 生成流中断：${redactKey(raw, apiKey)}`)`。需要注意保持 `reader.releaseLock()` 仍在 finally 中执行。
- **严重度**：中（P2）。密钥边界是产品的硬承诺与用户信任底线，但需特定第三方错误回显才触发。

### 3.2【设计取舍建议 · 低】`applyModelState` 的 MockAdapter 兜底可能掩盖构造错误

- **位置**：`apps/dream-shell/src/App.tsx:159-163`（`try { resolveAdapterFor } catch { new MockAdapter }`）。
- **分析**：当前数据流下**不可达**——`parseProviderList`/`upsertProvider` 都经 `validateProvider` 保证 baseUrl 合法；`resolveEffectiveModel` 保证 kind=provider 时 modelId/apiKey 非空；`createModelAdapter` 的其余校验不再抛错。因此不会掩盖现有配置错误。
- **潜在风险**：若未来 `createModelAdapter` 增加新的构造校验，catch 会静默回落 MockAdapter，而 `effective.kind` 仍为 `provider`，顶栏标签/状态行继续显示"AI 生成"，实际跑模板——**与"模板模式绝不假装是 AI"底线冲突**。
- **建议**：catch 时同步把 selection 回落 `{kind:'mock'}` 并 `setErrorMsg`/notice 提示，或至少记录可观测信号；当前可不改，记为后续约束。
- **严重度**：低（设计取舍，非当前 bug）。

### 3.3【设计取舍建议 · 低】Anthropic 补位 user 消息内容为固定"继续"

- **位置**：`provider-adapters.ts:162-164`。
- **分析**：为满足官方"首条必须 user"补 `{role:'user',content:'继续'}`，格式合法；但当上游消息全为 assistant 时，会注入一段并非用户本意的文本，属语义副作用（对梦境 DM 的上下文组装影响轻微）。
- **建议**：可考虑用空白占位或显式标记来源，但不影响协议正确性。

### 3.4【观测 · 非缺陷】`normalizeProviderBaseUrl` 保留 query 串

- `IV-3.4`：`https://x.example/v1?key=SECRET` 原样通过（返回带 query 的 baseUrl）。若用户把密钥写进 API 地址，会以 query 形式进入请求 URL 与 localStorage。
- **判定**：这是**用户误填**，不属于"apiKey 从内存泄漏"路径（apiKey 字段本身仍在 header）；但产品提示可加强（表单 `API 地址` 字段校验可拒绝带 `key=`/`?` 的地址）。属加固建议，非 bug。

---

## 4. 局限说明

- 项目**无 git 仓库**，无法用 SHA 与"改动前基线"做严格 diff；零改动结论基于 **mtime 窗口论证**（本轮文件 16:44 起，kernel/contracts/deepseek-adapter 均 ≤15:45）+ 当前 SHA 记录，供后续比对。
- 状态一致性中"改配置后下一次提案确用新适配器"为**源码推演 + 状态派生链核对**（`M(adapter)` / `resolveAdapter` 依赖 `[effective]`），未做 React 组件级渲染实测；主理人已独立复核无头 Chrome 25 PASS/0 FAIL，互为补充。
- 协议格式判定基于公开官方文档查证（WebSearch deep 两次），非对真实 API 的联网调用；BYOK 端到端连通性不属本轮范围。

---

## 5. 总体裁决

**PASS_WITH_CONCERNS**

- 实现者自报 164 tests 全绿、主理人 typecheck/164/build:dream/CDP 25 PASS 均**独立复现成立**；我新增 28 条独立探针后 192 全绿、typecheck 通过，未破坏现有门禁。
- 三协议请求构造与官方格式逐字段自洽；密钥边界在持久化、URL、body、构造/取消/HTTP/目录拉取各路径达标；状态一致性（含实现者未覆盖的 `effectiveStatus`）、容错、append-only、主题与无障碍均通过独立佐证。
- **唯一真实缺陷**：`provider-adapters.ts:255-268` 流读取异常路径未脱敏（§3.1，中危 P2），会违反文件自身的安全约定并可能把密钥回显到 UI。这是"164 全绿"未覆盖的盲区，也是本次 fresh-eyes 的独立发现。
- 其余 3 条为设计取舍/加固建议，不阻断交付。

---

## 6. 给主理人的裁决建议

1. **交付前修 §3.1**（建议 P2 必修）：为 `reader.read()` 增加 catch + `redactKey`，并保持 `reader.releaseLock()` 在 finally；补一条对应回归测试。改动局限于 `provider-adapters.ts`，风险低，可消除密钥边界的最后盲区。
2. **可接受 PASS_WITH_CONCERNS 交付**：若判定"第三方错误回显密钥"在当前 BYOK 目标（可信网关）下概率极低，可先交付并把 §3.1 记为已知风险 + 下迭代修复；但建议在交付说明中明示，避免"密钥绝不进错误文案"被理解为已完全覆盖。
3. **把 §3.2 写进约束**：未来给 `createModelAdapter` 增加构造校验时，同步处理 `applyModelState` 的 catch 回落（selection 回落 mock 或给出 notice），守住"模板不假装 AI"底线。
4. **质量流程建议**：把"错误路径的密钥扫描"做成协议无关的参数化探针（本次 IV-1.1/IV-1.4 的形式，覆盖三协议 × 状态码 × 异常来源 × 流读取），纳入 CI，防止后续新增协议/端点时再次出现脱敏盲区。

---

## 7. 主理人裁决（2026-12-15 17:5x）

| 项 | 裁决 | 理由 |
|---|---|---|
| §3.1 流读取异常未脱敏（P2 真实缺陷） | **必修，不以「已知风险」交付** | 文件头已把「绝不进任何错误文案或日志」写成硬承诺；BYOK 面向中转站/自部署，第三方错误 message 不可控，且明文会经 `fail()` 渲染到引导句。已派实现者加 `catch + redactKey`（Abort 收敛为 AbortError、`releaseLock` 留 finally）并补 2 条回归测试。 |
| §3.2 `applyModelState` catch 回落 MockAdapter | **维持现状，写进架构约束** | 当前数据流不可达（validateProvider / resolveEffectiveModel 已保证 baseUrl、modelId、apiKey 合法），不会掩盖现有配置错误；但未来若给 `createModelAdapter` 增加构造校验，必须同步回落 selection 或给 notice，否则顶栏会显示「AI 生成」而实跑模板，违反「模板绝不假装是 AI」。 |
| §3.3 Anthropic 首条补位 `{role:'user',content:'继续'}` | **接受，不改** | `assembleContext` 的 system 消息被抽走后首条必为 user，该分支仅在调用方构造异常时触发，属防御性兜底，语义副作用轻微。 |
| §3.4 `normalizeProviderBaseUrl` 保留 query | **列为后续加固（非本轮）** | 属用户误填，不改变「apiKey 只进 header」的内存边界；表单可加「地址不应含 `?`/`key=`」提示，优先级低于 §3.1。 |
| 建议 4 错误路径密钥扫描纳入 CI | **采纳为工程治理范围** | 参数化探针（三协议 × 状态码 × 异常来源 × 流读取）是防回归的有效门禁；本轮先保留 QA 的两组独立测试文件作为基线，纳入后续双 CI/CD 落地。 |

结论维持 **PASS_WITH_CONCERNS → 修复 §3.1 并复验后收口为 PASS**。

### 7.1 修复与复验结果（2026-12-16 09:45，已收口）

- **修复**：`packages/dream-core/src/provider-adapters.ts:266-273` 在流读取循环增加 `catch (err)`——Abort/`signal.aborted` 仍收敛为 `abortError()`（「生成已取消」），其余经 `redactKey(raw, apiKey)` 后包装为 `${providerName} 生成流中断：…`；`reader.releaseLock()` 仍只在 `finally` 执行。其余路径未改。
- **回归测试**：`packages/dream-core/src/__tests__/provider-adapters.test.ts` 新增 2 条（① reader.read() 抛含密钥错误 → 文案含「生成流中断」/`***`、不含密钥、releaseLock 调用 1 次；② reader.read() 抛 AbortError → 收敛「生成已取消」、不被包装）。
- **主理人复验**：`npm run typecheck` ✓；`npm test` **13 files / 194 tests 全绿**（原 192 + 新增 2）；`npm run build:dream` ✓（61 modules）；QA 的 IV-1.3 探针现输出 `IV-Gateway 生成流中断：stream reset by peer, bearer *** | 含密钥 = false`。
- **主理人独立脚本**（不依赖项目测试文件，直接走 `createModelAdapter`）：4 条路径 PASS —— 流读取异常脱敏 + `releaseLock` 执行、`onToken` 回调异常同样脱敏、正常 SSE 聚合「你好，世界」、HTTP 401 仅映射状态无密钥。
- **最终结论：PASS**。§3.1 真实缺陷已闭合；§3.2 回落约束、§3.4 地址 query 加固与 CI 参数化密钥探针保留为后续工程治理项，不阻断本次交付。
