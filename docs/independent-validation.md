# 内核独立验证报告（fresh eyes / Task #16）

- 验证人：novel-qa-engineer（严过关）
- 性质：**独立于实现编写者与既有 golden cases**，从契约与源码重新构造测试，寻找 H1–H7 基线之外的缺陷。
- 独立性保证：
  - 未 import、未复用 `packages/kernel/src/__tests__/golden-cases.ts` 的 `E()`/`BASE`。
  - 自造数据使用不同的 projectId=`iv-proj`、branchId=`iv-main`、timelineId=`iv-line-1`、实体名 `iv-*`、`contentHash=iv-h-*`，以及不同的 storyTime 取值，避免与既有 64 条用例重合。
  - 仅**新增**测试文件 `packages/kernel/src/__tests__/independent-validation.test.ts`（20 条）与本报告；**未修改**任何 `packages/contracts`、`packages/kernel` 实现源码，未改 golden-cases.ts 及已有测试，未 git commit。

---

## 1. 环境与命令（真实输出）

Node vitest v2.1.9，项目根 `/Users/qone/WorkBuddy/2026-12-15-09-13-39/ai-novel-kernel`。

| 命令 | 结果 | 真实输出摘要 |
|---|---|---|
| `npm run build` | PASS (exit=0) | `tsc -p tsconfig.json` 无输出错误 |
| `npm run typecheck` | PASS (exit=0) | `tsc -p tsconfig.json --noEmit` 无输出错误 |
| `npm test`（验证前基线） | PASS (exit=0) | Test Files 3 passed (3)；Tests **64 passed (64)**（birth-requires 5 + engine 6 + h1-h7-golden 53） |
| `npx vitest run .../independent-validation.test.ts` | PASS (exit=0) | Test Files 1 passed (1)；Tests **20 passed (20)** |
| `npm test`（加入独立测试后） | PASS (exit=0) | Test Files 4 passed (4)；Tests **84 passed (84)** |

> 说明：工程师报告的"64 条全绿"与我的实测基线一致；新增独立测试后为 84 条。

---

## 2. 源码审阅（fresh eyes，判定是否"为过测试而写死"）

逐行阅读 `hard-constraint-engine.ts` / `world-state-engine.ts` / `unit-of-work.ts` / `domain-event-bus.ts` / 契约类型，结论：

| 观察点 | 判定 |
|---|---|
| H1/H6 用 `groupKey=branch\|timeline\|entity\|attribute` 分组、两两 `overlaps` 半开区间 | 真实实现，非写死；`valueEq` 在重叠判定之后过滤等值，逻辑自洽 |
| H1 同刻 DUP 优先级（201 行 `storyTime` 相等且 hash 不等 → DUP，else → OVERLAP） | 与裁决 #1 一致，且为分支互斥，不会叠加 |
| H2 终止态检测（228–247 行） | 按 `storyTime` 排序、非 `recordedAt`；通用 `isTerminal(false\|'destroyed')`，覆盖非 alive 属性（C3 已实测通过），非针对单条用例写死 |
| H5-age（249–268 行）仅 `attribute==='age'` | 与裁决 #2 一致 |
| H5-birth（271–301 行）双路径：`selfRef` + `reqRef`，且 `touchesProposed` 允许一侧为提案 | 本轮修复到位；覆盖"历史 requires 已写入、本次补 birth"（A4 实测通过） |
| H3 `valueAt`（94–113 行）alive 未覆盖默认 true | 裁决 #3 的实现；**这是 C1 缺口的根因**，详见 §4 |
| H4/H7 cause（330–354 行）：cause 不存在→H7，存在但不早于→H4（含相等） | 与裁决 #3 一致，B9 实测区分正确 |
| H7 作用域隔离（`hasEntity`/`hasTimeline` 按 scope key） | 真实实现；C5 证实作用域不一致会触发 H7（调用方责任） |
| commit 事务原子性（171–195 行，冲突时不进 transaction） | 真实实现；B6 用 snapshotAt 证实好事件也未落库 |
| 幂等 dedupe（88–99 行按 contentHash/id） | 真实实现；B7 证实 bus.size 不增 |
| 事件总线 since 回放（domain-event-bus 31–40 行） | 真实实现；B8 证实只回放 since 之后 |

**总体**：未发现"为过测试写死常量/特判实体 id"的迹象，H1–H7 判定均为通用算法。

---

## 3. 逐项验证结论（实测观测值）

| 编号 | 验证项 | 期望 | 实测观测 | 结论 |
|---|---|---|---|---|
| A1 | 跨实体 requires 引用未出生实体（**本轮修复的漏报**） | H5 | `ok=false codes=[H5_TIME_MONOTONICITY]`，evidence=[iv-birth-20, iv-obs-5] | **PASS** |
| A2 | 先出生@0 后引用@10 | 放行 | `ok=true codes=[]` | PASS |
| A3 | requires 不存在的非 alive 属性 eq true | H3，且非 H7 | `ok=false codes=[H3_PRECONDITION]` | PASS |
| A4 | 历史 requires 先写入、后补 birth | 补 birth 时 H5 | first `ok=true` / second `codes=[H5_TIME_MONOTONICITY]` | PASS |
| A5 | 跨 branch 的 birth 不干扰本分支 | 放行 | `ok=true codes=[]` | PASS |
| B1 | 半开区间端点相接 [0,10)/[10,20) | 放行 | `ok=true codes=[]` | PASS |
| B2 | 同刻不同 hash（值不同） | 仅 DUP | `ok=false codes=[H1_DUPLICATE_AT]` | PASS |
| B3 | owner 重叠 | 仅 H6 | `ok=false codes=[H6_UNIQUENESS]` | PASS |
| B4 | 跨 branch 同名实体 | 放行 | `ok=true codes=[]` | PASS |
| B5 | 跨 timeline 同名实体 | 放行 | `ok=true codes=[]` | PASS |
| B6 | 批次原子性（snapshotAt 佐证） | 好事件不落库 | `ok=false`；goodAt15=0, badClashAt15=0 | PASS |
| B7 | 幂等重复提交 | ok:true 且 bus.size 不增 | r1/r2 均 ok=true；sizeAfter1=sizeAfter2=1 | PASS |
| B8 | 事件总线 since 回放 | 仅回放 since 之后 | seen=[iv-d2, iv-d3] | PASS |
| B9 | cause 悬空 / 因果倒置区分 | H7 + H4 | `codes=[H7_DANGLING_REF, H4_CAUSAL_INVERSION]` | PASS |
| C1 | **无 birth 实体被 requires alive eq true 引用** | 待判断 | `ok=true codes=[]`（放行） | **CONCERN（见 §4）** |
| C2 | 同刻同值不同 hash | 观察 | `ok=true codes=[]`（放行） | CONCERN（见 §4） |
| C3 | progress=destroyed 后恢复 | H2 | `ok=false codes=[H2_ILLEGAL_TRANSITION]` | PASS |
| C4 | precheck 与 commit 一致（R9） | code 一致 | pre=commit=`[H1_OVERLAP]` | PASS |
| C5 | 作用域不一致（注册 line-1、用 line-9） | H7（调用方责任） | `codes=[H7_DANGLING_REF]` | PASS |
| C6 | 跨 timeline 的 birth 不干扰 requires | 放行 | `ok=true codes=[]` | PASS |

---

## 4. 缺陷清单与研判

### 4.1 【本轮已修复缺陷 · 独立复验通过】出生前跨实体 requires 引用漏报

- **原缺陷**：`H5-birth` 仅按事件自身 `entityId` 分组，覆盖不到 `requires` 跨实体引用；配合 alive 默认 true，出生前引用被静默放行（原实测 `ok=true / codes=[]`）。
- **修复**：`hard-constraint-engine.ts` 271–301 行改为同时检查 `selfRef` 与 `reqRef` 两条引用路径，并覆盖"历史 requires 已写入、本次补 birth"。
- **独立复验**：A1（跨实体，entityId 不同）+ A4（历史补 birth）+ A5/A6（作用域隔离）均通过，evidence 指向正确。
- **结论**：修复有效，予以确认。

### 4.2 【CONCERN-1 · 需 team-lead 裁决】无 birth 实体被 alive 前置引用会放行

- **最小复现**（C1，自造数据）：
  ```ts
  kernel 注册实体 observer、ancient（ancient 无任何 birth 事件）
  commit: [{ id:'iv-anc-5', storyTime:5, entityId:'observer',
              requires:[{entityId:'ancient', attribute:'alive', op:'eq', value:true}] }]
  实测: ok=true, codes=[]
  ```
- **根因**：`valueAt` 对未覆盖时点的 `alive` 返回默认 true（108–109 行，A-H3-4 裁决）；H5-birth 只对存在 `type==='birth'` 的事件生效，无 birth 则不触发。二者叠加导致"未出生/无出生概念"的实体被当作"一直活着"。
- **影响面**：凡"角色卡未声明出生事件，却被早期事件以 alive eq true 前置引用"的场景，守门员静默放行。
- **我的判断（明确）**：**这是裁决 #3（alive 默认 true）的设计必然推论，不是实现 bug**——A4 裁决明确要求"死亡前一刻仍活着"，引擎无法区分"未声明出生"与"早已出生"；且契约并未强制实体必须有 birth 事件，物品/地点/势力等本就无出生语义。若一刀切拦截，会误杀大量合法的"初始即存在"实体。**但它是一个真实语义缺口**：把"没有任何出生声明"等同于"永远活着"，会让设定不完整的稿件通过校验。建议处理二选一：
  1. 维持当前契约，但**在产品层/设定卡 UI 明确要求 character 声明 birth**，缺失时给 `softWarnings`（ignorable），不进硬拦截；
  2. 若要硬拦截，需先扩展契约（如新增 `EntityLifecycle` 必填 birth 或 rules 开关 `requireBirthForAliveRef`），属 stable 契约变更，需走 semver MINOR + 灰度。
  - **不建议**直接改 H5-birth 无条件拦截——会破坏 A-H3-4 与 C1 之外的合法场景，且超出本轮契约范围。

### 4.3 【CONCERN-2 · 低优先级，观察项】同刻同值不同 hash 不报 H1_DUPLICATE_AT

- **最小复现**（C2）：
  ```ts
  同一实体 blade，storyTime=21，两条 value='same'、contentHash 不同
  实测: ok=true, codes=[]
  ```
- **根因**：H1 循环 183 行 `if (valueEq(a.value,b.value)) continue` 在 DUP 判定之前跳过；仅当值不等时才进入 DUP/OVERLAP 分支。
- **影响面**：上游以不同 hash 重复推送同一同刻事实时不告警；但值一致、不产生世界观矛盾，安全风险低。
- **判断**：语义上"同刻重复断言只因值相同就放过"不够自洽，但与"值相等不构成多值冲突"的既定取舍一致，且去重本就有 contentHash 幂等机制兜底。**不阻断上线**；若追求严格，可在 H1 循环内对"同刻+同 hash 不等"无条件报 DUP（需同步修订基线 C-H1-3 口径）。列为观察项。

---

## 5. 用例统计

| 分组 | 用例数 | 通过 | CONCERN |
|---|---:|---:|---:|
| A 规格确认（出生时序 + alive 默认） | 5 | 5 | 0 |
| B 边界探针 | 9 | 9 | 0 |
| C 缺口探测 | 6 | 6 | 2（C1、C2，均为观测到预期行为后提出的语义关切） |
| **合计** | **20** | **20** | **2** |

> 注：C1/C2 的测试本身"通过"（因为断言的是当前实现的真实行为）；CONCERN 是对该行为是否应改变的研判，不是测试失败。

---

## 6. 总体裁决

**PASS_WITH_CONCERNS（可交付试用，附带 2 项待裁决关切）**

- H1–H7 在本次独立验证的全部 20 条自造用例上表现正确、无漏报无误报（针对规格内场景）；本轮修复的"出生前跨实体 requires 漏报"经独立复验确认已闭合。
- 环境门禁 build / typecheck / test（84 条）全绿。
- 未发现实现层"写死用例/硬编码 id"的作弊痕迹，判定逻辑为通用算法。
- 附带 2 项**非阻断**关切：CONCERN-1（无 birth 实体 alive 默认放行，属裁决必然推论，建议 soft warning 或契约增强）、CONCERN-2（同刻同值不同 hash 不报 DUP，观察项）。二者均不影响本轮交付用户在"H1–H7 拦明显矛盾且不误报"的核心承诺，建议记入 backlog 由 team-lead 裁决是否纳入后续迭代。

交付物：
- 测试文件：`packages/kernel/src/__tests__/independent-validation.test.ts`（20 条，自造数据，未复用 golden-cases）
- 报告：`docs/independent-validation.md`（本文件）

未修改任何实现文件（packages/contracts、packages/kernel 源码均未改动），未改动已有测试，未执行 git 操作。

---

## 7. 主理人裁决（毕成章，复核后表态）

主理人已亲自复核验收链：`npm run build` / `npm run typecheck` 通过，`npm test` **84 passed (84)**，与本报告一致。两项关切裁决如下：

### CONCERN-1：维持当前实现，不硬拦；引导下沉到 Shell 设定层

**裁决：不改内核。** 理由：
1. 内核的确定性承诺范围是 L0–L3（结构/时序/状态机/枚举），**不包含"设定完整性"**——那是 L4 语义层，用硬约束兜它会越界，违背诚实边界。
2. 一刀切要求 birth 会误杀大量合法场景：物品/地点/势力/规则本无出生语义，开场即存在的角色也不需要出生事件。A-H3-4「死亡前一刻仍活着」正是建立在"未覆盖即存续"的合理领域语义上。
3. `MutationResult.softWarnings` 通道现成，但生成属于 Shell 设定层的责任：在设定卡 UI 对 character 类型做「建议声明出身」的软引导（ignorable），不进内核硬拦截。此项已并入 Shell 设计方案的设定卡引导规则。
4. 若未来仍需可配置的强约束，走契约扩展：新增 experimental 的 `ConstraintRules.requireBirthForAliveRef` 开关，semver MINOR + CDC + 灰度，**不进 stable MVP 默认行为**。

结论：这是设计取舍，不是缺陷；记入 backlog 的"语义完整性"议题，当前不阻断交付。

### CONCERN-2：维持当前实现；澄清基线口径

**裁决：不改内核。** 理由：
1. 值相等即不构成多值冲突，符合既定取舍；同刻同值不同 hash 不产生任何世界观矛盾。
2. contentHash 幂等机制已兜底重复推送，上游若用不同 hash 推同一事实，是上游幂等键设计问题，不该由内核用硬冲突惩罚用户。
3. 需在 QA 基线 `H1-H7-golden-cases.md` 的 H1 口径处澄清一句：「同刻 + 值不同 + hash 不同 → DUP；同刻 + 值相同 → 放行（幂等兜底）」，避免后续实现者误解为漏报。这是文档口径澄清，不是行为变更。

结论：观察项保留，非缺陷，当前不阻断交付。

### 总体

**接受 PASS_WITH_CONCERNS**，两项关切均判定为"设计取舍 + 文档/产品层引导"，不触发代码改动、不触发契约变更。Task #16 关闭。
