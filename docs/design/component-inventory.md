# 组件清单 · Component Inventory

> **这份文件是 PR 门禁的输入**，不是文档装饰：新增组件必须先在表里出现（或改表），
> 「状态」列从 `待办` 走到 `已迁` 才算完成。来源：《设计系统基线 + 组件采用策略》§2（v2 实名版）。
>
> - 目标原语 = **Base UI 1.10**（`@base-ui/react`）。**只有 `src/ui/kit/react/primitives.ts` 可以 import 它**，
>   feature 只许**相对路径** import kit/react barrel（如 `import { X } from '../../kit/react'`；
>   仓库只有 4 个 `@novel/*` 别名，`@/` 不存在 —— 早期写法已纠偏）。
>   ESLint `no-restricted-imports` 卡 `@base-ui*` / `radix-*` / `vaul`（primitives.ts 仅豁免 Base UI 一组）。
> - 「行为要求」列**不随库变** —— 换库不改它；回归按它验，不按视觉验。
> - ★ = 与 v1 候选列有差异（见《设计系统基线》§7 差异条）。
> - **计数：18 项 = 11 项走 kit 封的 Base UI 原语 + 7 项自建**（`#1 #5 #7 #15 #16 #17 #18` 自建）。
>   其中 `#2` 候选抽屉是**双态**（≥1240 纯 `<aside>` 布局列，不挂 Dialog；<1240 才挂 Dialog），
>   仍计入「走原语」的 11 项（因为它在窄屏确实用原语，且必须有 Dialog 的那套行为）。
> - **状态**：`待办` = 还在手写旧实现；`迁移中` = 双跑（旧 class 保留 + 新 kit 件上线）；`已迁` = 旧实现已删。
>   E2 时点**全部为 `待办`**（E2 只落样式地基，不换组件）。
> - **负责人**：开发侧统一 `程简之`（`novel-developer`）；设计侧评审 `沈悦目`（`review-designer`）。
>   拆到具体人的时候改这一列，别改别的。
> - 配套（非组件但常被各 feature 重写，全局只许一份）：
>   **焦点环** `--focus-ring: 2px solid var(--brand)` + `outline-offset: 2px`（现网 `:focus-visible` 一份，组件段不许再写）；
>   **kbd 键帽** `<kbd>` 全局一份。

## 表

| # | 组件 | 现状类名 / 位置 | 目标原语（实名 · Base UI 1.10） | 关键状态 / 可访问性 | 手机变体 | 状态 | 负责人 |
|---|---|---|---|---|---|---|---|
| 1 | **书架卡片** | `.book` + `.hit / .cv / .meta / .more`（`--book-col` 实测 **148px**；≤767 → 128px、≤360 → 108px） | **自建** `<BookCard>`（纯展示）；卡上 `.more` 触发器 → `kit/Menu`（Base UI Menu） | 无 hover 也读全信息；`.more` `aria-haspopup="menu"` | 列 128（≤360 → 108）、gap 20/14 | 待办 | 程简之 |
| 2 | **候选抽屉** | `#drawer`（`.drawer` / `.drawer-scrim`）、`.cand`、`#drawerGrabber` | ★ **桌面 ≥1240：普通 `<aside>` 布局列**（不用 Dialog、无 `aria-modal`、不圈焦点、不加 `inert`）；**<1240 才挂 `Base UI Dialog`**（浮层 / 手机 sheet 两态共用） | 三栏 → 浮层 → sheet 三态；`data-active`、`↑↓ / Enter / Tab` | sheet 62dvh + 底「采纳这一版」（Base UI Dialog + 自写 62dvh + 抓杆） | 待办 | 程简之 |
| 3 | **底部 sheet** | `.action-sheet`（`#actionSheet`，z90）、`#drawer` 手机态、`#mDock`（隐藏态） | ★ **`Base UI Dialog` + 自写 62dvh + 自写抓杆**（`kit/Sheet` 封之 = Dialog 的**预设**，不是独立原语）；**不引 vaul**（README 自标 unmaintained） | 抓杆拖动（`--vvh` 上限）、`overscroll-contain`、Esc 关最上（M4 栈序）、焦点圈定 | 唯一形态 | 待办 | 程简之 |
| 4 | **选区工具条** | `#selToolbar`（`role=toolbar`）；手机贴键盘 56px | **`Base UI Popover`（非模态 `modal={false}`）+ 自写定位 / 间距**（`kit/Popover`） | 不抢焦点、4 键、`anchor` 交 `services/anchor` | 贴键盘上沿横滑、键 ≥44 | 待办 | 程简之 |
| 5 | **ghost pill** | `#ghostPill` > `.gp-main` + `.gp-more`（另有 `.ghost-bar`：采纳 / 换一版 / 忽略） | **自建**（两 `<button>` 一胶囊；**不换原语** —— 它是编辑器内文本锚点件，不是通用控件） | `aria-expanded` / `aria-haspopup`；pending 虚线 + `aria-busy`；`blockedFor()` 单一真源（E2 口径） | 不显示（走 fab + dock） | 待办 | 程简之 |
| 6 | **▾ 菜单** | `#xMore`（`.x-more`，`role=menu`，z32，3 项 `data-xmore`） | **`Base UI Menu`**（`kit/Menu`，`MenuHost` 接 `services/layer-stack`） | 初始焦点首项、`↑↓` 循环、`Esc` 回焦 `.gp-more`、点外关闭；`data-xmore` 三项不变 | 不显示（走 dock ▸） | 待办 | 程简之 |
| 7 | **手机 dock** | `#mDock`（`.m-dock`，`data-state` 3 态，`--dockh` 48px） | **自建** `<MobileDock>`（`role=group`；即便库里有 Toolbar 也不采用 —— dock 要算 `--kb` 与 3 态，自建更短） | `role=group`、键 ≥44、`--kb` 计算、不抢焦点 | 唯一形态 | 待办 | 程简之 |
| 8 | **弹层 ×4**（导出 / 设置 / 回收站 / 日志） | `#exportModal` `#settingsModal` `#trashModal` `#logModal`（`.modal` + `.modal-panel` 940 / 580，z80；容器查询宿主 = `.modal-panel`） | **`Base UI Dialog`**（`kit/Dialog` + `DialogHost`）**+ 自建 `.modal-panel` 布局**（面板壳仍是我们的 CSS） | `aria-modal` / `aria-labelledby` / 焦点圈定 / Esc（M4 栈序）/ backdrop 关（`Dialog.Backdrop`） | 全屏 `--vvh`、头 52 | 待办（**F2 裁定分摊**：F2 不动任何弹层壳，`#settingsModal` 壳 + `model-settings` 内容迁移留 **F12**（排 F11 后或阶段 3）；F2 只迁设置面板内的控件本体；导出壳 F3、回收站+日志壳 F4）。**F3 进度：导出壳已迁**（`ui/features/export/ExportIsland.tsx` 用 `HostedDialog` + `Dialog.Portal/Backdrop/Viewport/Popup`；`#exportModal` 节点连同 `.switch`/`.opt-row` 事件委托已删，index.html 换 `<div id="reactExport" hidden></div>` 挂载点；`exportDlg` 是 `createReactDialogHost(layerStack)` 注册的 `layer: 'export'`；`.modal .modal-panel` 面板皮仍在 `shell.css` 我们手里）。**F4 进度：回收站 + 错误日志壳已迁**（`ui/features/trash/TrashIsland.tsx` + `ui/features/log/LogIsland.tsx`，同一 `HostedDialog` 样板 + `escClosable={false}`；`#trashModal` / `#logModal` 节点连同旧 `renderTrashUi` / `renderLogUi` / `data-close` 的 trash/log 分支已删，index.html 换 `#reactTrash` / `#reactLog` 挂载点；`trashDlg` / `logDlg` 各由 `createReactDialogHost(layerStack)` 注册 `layer: 'trash'` / `'log'`；api 侧只剩 `syncTrashStore()` / `syncLogStore()` 推快照 + 注入 actions；Esc 唯一权威仍是 layerStack.closeTop()（trash 90 > log 80 > export 70））。余 1 个壳：settings → F12 | 程简之 |
| 9 | **toast** | `#toast`（`role=status`，z100，`#ghostLive` 另置 `aria-live=polite`） | ★ **`Base UI Toast`**（`kit/react/Toast` + `features/feedback/FeedbackIsland` 岛挂载 `#reactToast`；`toast-bridge` 命令式 manager，app.js 同名薄壳 import） | 不抢焦点；动作 5.2s / 无 2.6s；**同时只 1 条**（Provider `limit=1` 钉死，超限旧条 `data-limited` → kit.css `display:none`）；**`#ghostLive` 保留独立播报**：ghost 状态走 `#ghostLive`、操作结果走 toast，**不重复播报**。**显式技术债**：旧 `mountToast` 保留为常量源 + 保护件契约目标，`#toast` 节点永 hidden 不参与渲染（app.js 已无直接写 `#toast/#toastMsg/#toastAct` 的代码）；阶段 3 统一裁定是否清掉手写 `toast.ts` + `#toast` 节点（届时 e2-kit 那 10 条行为测试一并迁 React 行为断言）。**桥侧排队回放（F1b）**：manager 是纯事件总线（Provider 挂载时才订阅），旧 `mountToast` 是同步 DOM 服务 —— 桥侧挂载前排队 + 岛内哨兵在订阅就绪后按序回放（卸载期间也排队，重挂载即回放），启动期 toast 不丢，能力与旧实现等价 | 底 `--kb + --sbh + --dockh` | 已迁 | 程简之 |
| 10 | **tooltip** | 现为原生 `title=`（`#themeBtn` 等）。**随触发器所属 feature 分摊迁移**：F2 → themeBtn/sbTheme/fsDec/fsVal/fsInc；F8 → originToggle/originReopen/sideToggle；F9 → sbUpdate/sbVersion/btnShelf/btnShelfTrash/sbExport/proto-chip/sb-saved；F10 → sbDoc/sbAi/sbModel/ghostPillMain；F7/F11 → btnBookPick 等剩余。各 feature 把自己的触发器 React 化后直接用标准 `Tooltip.Trigger`，一次到位直切（**不是双跑**：迁移前原生 title 是唯一实现）；整行状态等最后一个触发器迁完再翻「已迁」，期间各 commit 在本备注记进度。**进度 F2：5/20 已迁**（themeBtn/sbTheme/fsDec/fsVal/fsInc，`ui/features/settings/SettingsIsland.tsx` 的 TipButton；5 处原生 title 全消失：index.html 20→15 个 `title=`、app.js `setAttribute('title')` 5→3 剩 sbDoc/sbAi/ghostPillMain） | **`Base UI Tooltip`**（`kit/react/Tooltip`，`delay=400` 显式写 Provider；三级优先级 Trigger.delay > group.delay > OPEN_DELAY=600） | 仅 `hover:hover`（门控调用方做）、首个 400ms（组内相邻即时开 0ms 为原语固有，偏差 6 已接受）、`focus` 可触发、hover 仅 mouse（pen/touch 不触发）；不承载**唯一**信息；**`aria-describedby` 原语 1.10.0 其实不给**（TooltipTrigger/Popup 源码无 aria 关联，Base UI 口径是「trigger 的 aria-label 承担无障碍名」）→ 由调用侧在 Trigger 上写 `aria-describedby={open ? tipId(id) : undefined}`、Popup 加 `id` + `role="tooltip"`（F2 的 TipButton 已做，保旧 title 的描述语义；**后续 feature 迁触发器沿用同一写法**）。**同样：`Tooltip.Trigger` 的 `disabled` prop 只关 tooltip 交互、不落 button 的 disabled 属性** → 要经 `render={<button type="button" disabled={...} />}` 传（否则边界按钮仍可点，能力回退；F2 已踩）。**不做外部 DOM 适配器**（裁定实证：原语无此官方 API —— TooltipHandle 只连 detached **React** Trigger、triggerId 只服务受控 open、Trigger render 返回 null 会断 triggerElementRef；handler 全链路读 `event.nativeEvent`（TooltipTrigger.mjs:159 / useFocus.mjs:95 / useDismiss.mjs:125,141 / useClick.mjs:74,88），裸监听器第一个 mouseover 即 TypeError；合成事件 shim 缺 width/height/pressure/detail/buttons/isTrusted/movementX/Y 会静默破坏读屏虚拟点击识别，且 `isVirtualPointerEvent` 在 jsdom 下短路 return false → 行为测试无法覆盖，属假绿） | 不出现 | 待办 | 程简之 |
| 11 | **菜单（上下文）** | `#cardMenu`（`role=menu`，3 项）、`#pickerMenu` + `#pickerList`（**现为 `role=listbox`**，非 menu） | **`Base UI Menu`**（复用 `kit/Menu`，**同 #6 一个 Host**；**不是 ContextMenu** —— 两处都是「点 ⋯ 弹出」的锚定菜单，不是右键菜单） | 同 #6；含开关项用 `Menu.CheckboxItem` / `RadioItem`（`aria-checked` 由原语给）；`#pickerMenu` 由 listbox 改 Menu 时保留 `#pickerMore` 出口 | 底 sheet 项列表 | 待办 | 程简之 |
| 12 | **对话框**（输入 / 确认） | `#inputDlg` `#confirmDlg`（`.dlg` + `.dlg-panel`，z130）；另 `#trashDlg` `#updateDlg` 也是 `.dlg` 壳（E6 合并进本行） | **`Base UI AlertDialog`**（`kit/AlertDialog`） | 危险字 `--hard`；Enter 提交 / Esc 取消；焦点回触发点；**无 backdrop 关**（必须显式选一个） | 同 #8 | 待办 | 程简之 |
| 13 | **tabs / 分段** | `#dreamTabs`（`role=tablist` + 3 个 `role=tab` + `aria-selected`；**现无 `role=tabpanel`、无 `aria-controls`、无 roving tabindex**）；`.seg` **3 处**（`#shelfViewSeg` / `#stagedDiffSeg` / `#exFmtSeg`，`role=group` + 子按钮手写 `aria-pressed`）；另有 `#themeGrid`（`.theme-grid`，第 4 个 `aria-pressed` 组：5 个 `.theme-card`） | ★ **`Base UI Tabs`**（`#dreamTabs` 面板切换，`role=tablist` 不变）；**`Base UI ToggleGroup`**（`.seg` 互斥单选 + `#themeGrid` 一并） | `#dreamTabs` 补 `role=tabpanel` + `aria-controls`（原语代管 roving tabindex、`aria-selected`）；`.seg` / `#themeGrid` 走 `ToggleGroup` 后**不再手写 `aria-pressed`**（原语代管；**选中态配色走 `--brand` 系，不许 `--ai/--ai-soft`** —— W11 裁决，`--ai` 属来源色，不是「选中」） | 横滑、吸顶 | 待办（**F2 进度：`#themeGrid` 5 张 `.theme-card` 已迁 ToggleGroup**（`ui/features/settings/SettingsIsland.tsx`，`role=group` + 卡上 `aria-pressed` 由原语代管；W11 由 `kit.css` 的 `.ui-toggle[data-pressed]` 走 `--brand` 保证）。**F3 进度：`#exFmtSeg` 已迁 ToggleGroup**（`ExportIsland.tsx`，`role=group` + `aria-label="导出格式"`，两个 `Toggle` 配 `data-fmt="txt/md"`，`aria-pressed` 原语代管 + roving tabindex；选中态配色由 `shell.css` 的 `#exFmtSeg .ui-toggle[data-pressed]` 走 `--brand`）；余 `#dreamTabs` 与 `#shelfViewSeg` / `#stagedDiffSeg` 等 **F8**） | 程简之 |
| 14 | **开关** | `.switch[role=switch][aria-checked]`（38×22，6 处：导出 3 + 设置 3）→ **F3 后 6 处全是 `SwitchRow` 的 `.ui-switch`（Base UI Switch）**，手写 `.switch` 已清零 | **`Base UI Switch`**（`kit/Switch`；`Thumb` 由原语给，皮仍是 `.ui-switch` 38×22） | 有 `aria-label`（或 `aria-labelledby`）；`disabled` 与冲突态并存（见文风卡 `StylePanelState`） | 40 → 44 命中区 | 已迁（**F2 迁设置侧 3 个**；**F3 迁导出侧 3 个** —— `ExportIsland.tsx` 的 `EXPORT_OPT_ROWS.map(SwitchRow)`，`ariaLabel` 逐字「首行缩进 2 字符 / 段与段之间空一行 / 忽略空段」，DOM 实测 `role="switch"` + `aria-checked` + `aria-label` 由原语代管；`shell.css` 的 `.switch` 桌面 4 条 + 手机 3 条已删（仅留一行注释说明去向）；grep 全仓（除注释）`.switch` 手写皮 0 处；38×22 皮 + 44×44 coarse 命中区由 `kit.css` 一份保证） | 程简之 |
| 15 | **开关行** | `.opt-row`（`.t` 标题 + `.d` 说明；**6 处**：导出 3 + 设置 3，另 `app.js` 一处 `$$('.opt-row')` 事件委托 —— **F3 已删**） | **自建**（`SwitchRow` 薄封装；**`src/ui/kit/react/SwitchRow.tsx` 是 kit 第 7 件自建展示件，勿漏**） | 整行可点？**否** —— 只开关本体可点（防误触改正文设置）；`aria-labelledby` 指 `.t`（给了 `ariaLabel` 时走 `aria-label`） | 行高 48（手机 `min-height: 64px`） | 已迁（**F2 迁设置侧 3 行**；**F3 迁导出侧 3 行** —— `ExportIsland.tsx` 的 `EXPORT_OPT_ROWS` 走同一个 `SwitchRow`（导出自己那份 `.t` / `.d` 文案逐字旧 index.html，与设置侧不同）；app.js 的 `.opt-row` 整行点按委托 + `#exportModal .opt-row` 选择器全删；`shell.css` 手机块 `#exportModal .opt-row{cursor:pointer}` 换成 `.opt-row { min-height: 64px; padding: 14px 16px; }`；6 行统一**整行不可点**，只开关本体可点，命中区 44×44 由 `kit.css` 一条 `coarse` 规则保证） | 程简之 |
| 16 | **输入框 / 搜索** | `#msModelId`、`.ms-input`（另 `#msPicker` 原生 `<select>`）、`.dlg-field`（`#inputDlgField`） | **自建** `Input`（样式）；`#msPicker` 保原生 `<select>`（§3.1 准则 4：够用就不上原语） | 有 label（可视觉隐藏）；**手机 16px**（防 iOS 放大）；`aria-invalid` | 高 44 | 待办 | 程简之 |
| 17 | **空状态** | `.shelf-empty`（+ `.shelf-empty-art` + `.shelf-empty-acts`）、`.trash-empty`（2 处：`#shelfTrashEmpty` / `#trashEmpty`）、`.log-empty`（`#logEmpty`） | **自建** `EmptyState` | 1 行主文 + 1 行说明 + ≤2 动作；**不做插画位**（`.shelf-empty-art` 是唯一存量异常，迁移时删） | 同上，居中 | 待办（**F4 进度：`#trashEmpty` / `#logEmpty` 已迁 `EmptyState`**（`TrashIsland.tsx` / `LogIsland.tsx`，`.ui-empty.trash-empty` / `.ui-empty.log-empty` 由 shell.css 适配回旧观感 —— 只提权重不改 kit.css；无插画位）；余 `#shelfTrashEmpty` 属 **F9**、`.shelf-empty` 归 F9） | 程简之 |
| 18 | **进度条（已攒 N/8）** | 文风卡空状态（新，E3 落地）、`.sb-fs` 无 | **自建** `Meter` | `role=progressbar` + `aria-valuenow/max`；**非进度条不得借用它** | 同 | 待办 | 程简之 |

## kit 侧文件对照（`src/ui/kit/react/`，唯一允许 import `@base-ui/react` 的是其中的 `primitives.ts`）

- **原语薄封装 9 件**：`Dialog.tsx` `AlertDialog.tsx` `Menu.tsx` `Popover.tsx` `Tabs.tsx` `ToggleGroup.tsx`（含 `Toggle`）`Switch.tsx` `Toast.tsx` `Tooltip.tsx`
- **1 个预设**：`Sheet.tsx`（Dialog 的预设封装：62dvh + 自写抓杆 + `overscroll-contain`；**不是独立原语**，不引 vaul）
- **2 个 Host**：`DialogHost.tsx`（Dialog / AlertDialog 的 `open/close` ↔ `services/layer-stack` push/close）、`MenuHost.tsx`（`#xMore` / `#cardMenu` / `#pickerMenu` 共用一份）
  - **React 样板（F3 导出弹层）**：host 在命令式侧建 —— `const exportHost = createReactDialogHost(layerStack)`，
    `const exportDlg = exportHost.register({ id: 'export', layer: 'export', onOpenChange })`，
    再把 host 传给岛：`mountExport(container, { host: exportHost })`；岛内
    `<HostedDialog host={host} id="export" escClosable={false}>` 包 `Dialog.Portal > Dialog.Backdrop + Dialog.Viewport > Dialog.Popup`。
    开合真源 = `host.store`（命令式开着 `exportDlg.open()/close()/closeFromLayer()`，Esc/返回键经 `layerStack.closeTop()` 关 → reason `'layer'`）。
    **Esc 单一权威**：`escClosable={false}` 让原语在 `reason === 'escape-key'` 时 `details.cancel(); details.allowPropagation();`（不关、不 preventDefault、不 stopPropagation），事件冒泡回 document 由 `layerStack.closeTop()` 按 M4 顺序表关**栈顶**（否则 trash(90)+export(70) 同开会被原语连关两层）。手写 `createDialogHost` 一字不动，继续服务 `confirmDlg`（F5 才迁）。
  - **渲染属性实测（1.10.0）**：`role="dialog"` 与 `aria-labelledby`（指 `Dialog.Title` 的 id）原语给；**`aria-modal` 原语不给** → 调用侧在 `Dialog.Popup` 显式写 `aria-modal="true"`；backdrop 是 `role="presentation"` + `aria-hidden="true"`；焦点打开圈进弹层、关闭归还触发点。
- **自建展示件 7 件**：`Button.tsx` `IconButton.tsx` `SwitchRow.tsx` `Field.tsx` `EmptyState.tsx` `Meter.tsx` `Kbd.tsx`（`SwitchRow` 的 `ariaLabel?: string` 可选 prop 在 F2 加：给则 `aria-label`，不给回落 `aria-labelledby` 指 `.t`）
- **`primitives.ts`**：唯一允许 import `@base-ui/react` 处，re-export **10 条子路径** —— 9 个命名空间原语（dialog/alert-dialog/menu/popover/tabs/toggle-group/switch/toast/tooltip）+ `toggle` 子路径的 `Toggle`。**1.10.0 实测 `ToggleGroup` 与 `Toggle` 各为单组件（非命名空间）**，早期「9 件原语」按命名空间计，子路径实为 10 条。
- **配套**：`class-names.ts`（`mergeClass` 双重载：string 进 string 出；Base UI className 回调形态进同形态出，回调容 undefined）、`index.ts`（barrel，feature 唯一入口，带入 `kit.css`；primitives 不外溢）。

> **注意计数**：18 组件 = 11 走原语（`#2` 双态计入）+ 7 自建（`#1 #5 #7 #15 #16 #17 #18`）。
> kit/react 文件 = 9 原语封装 + 1 预设 + 2 Host + 7 自建展示件 + `primitives.ts` + `class-names.ts` + `index.ts`（barrel）。
> 早期版本写成「12/6」是把 `#2` 双态算错、把 `#15` 漏掉，且漏了 `SwitchRow`；以本表为准。
> 手写 kit 六件（`button.ts` `dialog.ts` `dom.ts` `focus.ts` `menu.ts` `toast.ts`）是 E2 保护件，仍在上层 `src/ui/kit/`，不删不改（`toast.ts` 的去留见 #9 技术债备注）。

## PR 三问（提 PR 时自查，CI 也能查）

1. **新组件是否在表内？** 不在 → 先改本表（加行 + 状态 `待办` + 负责人）。
2. **是否 import kit？** 只许**相对路径** import kit/react barrel（如 `from '../../kit/react'`）；feature 直接 `import '@base-ui/react'` 一律拒（`@/` 别名不存在）。
3. **CSS 段是否放对？** 组件样式归 `kit/kit.css`；feature 的 CSS 只做排版布局，**不许重定义 `.ui-*` 内部**（例：`.ui-btn { border-radius: 3px }` 属违规）。

## 相关文件

| 文件 | 作用 |
|---|---|
| `apps/dream-shell/src/ui/tokens.css` | 全仓唯一颜色 / 档位来源（L2 语义 22 值 × 5 主题 + 档位登记 + `--paper-*` 纸面）；档位**只登记不替换** |
| `apps/dream-shell/src/shell/shell.css` | 组件段。顶部只一行 `@import '../ui/tokens.css';`；**组件段不许出现裸 hex**（要颜色就取 `tokens.css` 变量） |
| `docs/design/component-inventory.md`（本文件） | 18 项组件表 = PR 门禁输入；`.gitignore` 里对 `docs/` 的唯一窄例外 |
