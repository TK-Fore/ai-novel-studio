# H1–H7 确定性守门员 · 验收基线（Golden Cases）

> 文档性质：独立验收基线，用于验证 `HardConstraintEngine` / WorldStateEngine 写事务内 H1–H7 同步拦截是否达标。
> 适用对象：`commitEvents(events)` 写路径（含 `precheck` 预检口径一致性）。
> 范围：仅 H1–H7。H8 数值越界、H9 快照不变量、H10 作用域隔离不在本契约范围（H10 的"跨 branch/timeline 隔离"仅作为本基线的**放行**边界用例出现，不作为独立约束验收）。
> 用例可直接转 TS fixture：`E()` 工厂与 `BASE` 默认值见 §1.7。每条用例字段齐全或明确继承 `BASE`。

---

## 0. 验收判定规则（Implementation 必须全部满足才算通过）

| 规则 | 判定口径 |
|---|---|
| R1 拦截 | 每个 **conflict** 用例：提交事件批次后 `MutationResult.ok === false`，且 `hardConflicts` **包含**用例标注的期望 `code`。 |
| R2 整批原子 | conflict 批次中**所有**事件都不得写入（事务回滚）。验证锚点：写入前后 `snapshotAt(branch, timeline, at)` 与 `entityHistory` 完全一致，无半写入、无部分生效。 |
| R3 放行 | 每个 **allow** 用例：`ok === true` 且 `hardConflicts.length === 0`；事件正常写入，快照可查到预期状态。 |
| R4 零误报 | allow 用例被拦截的数量 = **0**。 |
| R5 零漏报 | conflict 用例被放行的数量 = **0**。R4+R5 同时满足才判"守门员达标"。 |
| R6 多 code 容差 | 同一批次若真实触发多个约束，**允许**返回多个 code，但不得缺失用例标注的期望 code，也不得返回不存在的 code（多报同样计入误报）。 |
| R7 code 优先级 | 同一数据命中多个约束时以用例标注的期望 code 为准（见各用例"code 归属"注释）；实现方须与本文口径一致，否则视为判定不一致。 |
| R8 幂等 | 相同 `contentHash` 的事件重复提交应**去重放行**，不得报 `H1_DUPLICATE_AT`（见 G-2）。 |
| R9 预检一致 | `precheck` 报出的 conflict code 集合应与 `commitEvents` 实际拦截的 code 集合一致（见 G-3）。 |
| R10 确定性 | 全部用例不依赖真实时间、随机、LLM；同一批次重复执行结果完全一致。 |

> **H1 口径澄清（主理人裁决，2026-12-15，据 independent-validation C2 观察项）**：同刻两条断言，若**值不同 + hash 不同** → `H1_DUPLICATE_AT`；若**值相同**（即使 hash 不同）→ 放行，由 contentHash 幂等机制兜底，不报冲突。此为文档口径澄清，非行为变更。

---

## 1. 领域定义与公共约定（自包含）

### 1.1 时间刻度与区间

```ts
type StoryTick = number;
interface Interval { from: number; to: number | null; }   // 半开区间 [from, to)，to=null 表示 +∞
function overlaps(a: Interval, b: Interval): boolean {
  return a.from < (b.to ?? Infinity) && b.from < (a.to ?? Infinity);
}
```
- 判定铁律：`from == 前一个 to` 时**不重叠**（`overlaps` 第二项 `from < to` 为 false）。
- `to=null` 按 `+∞` 参与比较，不得当作 0 或有限值。

### 1.2 WorldEvent（append-only 真相源）

```ts
type EntityType = 'character' | 'item' | 'location' | 'faction' | 'plot' | 'rule';
interface WorldEvent {
  id: ID; projectId: ID; branchId: ID; timelineId: ID;
  storyTime: StoryTick;
  type: string;                       // 'assert' | 'birth' | 'use' | 'move' ...（语义标注，非 H1–H7 判据本身）
  entityId: ID; entityType: EntityType;
  attribute: string;                  // 如 location | alive | owner | age | progress
  value: unknown;
  valid: Interval;                    // 该断言在世界时间中的有效区间；通常 valid.from = storyTime
  causeEventIds: ID[];
  requires?: Requirement[];
  source: string;                     // 'user' | 'ai'
  contentHash: string;                // 幂等键：相同 hash 重复提交应去重（R8）
  recordedAt: string;                 // 记录时间（写入先后），**不得**用于 H2/H4/H5 的时序判定
}
```

### 1.3 requires 前置断言

```ts
interface Requirement {
  entityId: ID;
  attribute: string;
  op: 'eq' | 'exists' | 'neq';
  value?: unknown;
}
```
- 语义：在**事件自身的 `storyTime` 时点**，该实体该属性须满足 op（在事件所属 `branchId`/`timelineId` 作用域内求值）。
- `exists`：该时点实体/属性存在；`eq`/`neq`：属性值等于/不等于 `value`；该时点属性不存在时，`eq`/`neq` 均视为不成立。

### 1.4 snapshotAt

```ts
snapshotAt(branchId, timelineId, at): Record<EntityType, EntityState[]>
// 筛选所有 valid.from <= at < valid.to 的 EntityState，按 entityType 分组
```
- 端点语义：`at == from` 生效；`at == to` **失效**（右开）。

### 1.5 MutationResult

```ts
interface MutationResult {
  ok: boolean;                        // false → 事务回滚，整批不写入
  hardConflicts: HardConflict[];
  softWarnings: SoftWarning[];        // LLM 语义提示，ignorable，不影响 ok
  snapshot?: { branchId: ID; nodeId: ID; snapshotId: ID };
}
```

### 1.6 HardConflict / evidence 口径（本基线对 evidence 的最小期望）

```ts
type HardConflictCode =
  | 'H1_OVERLAP' | 'H1_DUPLICATE_AT'
  | 'H2_ILLEGAL_TRANSITION'
  | 'H3_PRECONDITION'
  | 'H4_CAUSAL_INVERSION'
  | 'H5_TIME_MONOTONICITY'
  | 'H6_UNIQUENESS'
  | 'H7_DANGLING_REF';

interface HardConflict {
  code: HardConflictCode;
  eventIds: ID[];                     // 冲突涉及的事件 id（必填，用于定位）
  entityId?: ID; attribute?: string;  // H1/H2/H3/H6/H7 必填
  timelineId?: ID; branchId?: ID;     // H7 悬空引用场景必填其一
  message?: string;
}
```
- 本文"**evidence 指向**"即期望 `HardConflict` 至少能定位到：`eventIds`（冲突双方/涉事事件）+ `entityId`/`attribute`（或 H7 的 `timelineId`）。每条 conflict 用例均标注。
- 若实现另有 evidence 字段名，只要语义等价（能定位到上述要素）即视为满足；缺失定位要素视为不满足。

### 1.7 Fixture 构造约定（字段齐全，可直接转 TS）

```ts
const BASE: WorldEvent = {
  id: 'evt-0', projectId: 'proj-demo', branchId: 'branch-main', timelineId: 'tl-main',
  storyTime: 0, type: 'assert', entityId: 'entity-0', entityType: 'character',
  attribute: 'alive', value: true, valid: { from: 0, to: null },
  causeEventIds: [], requires: [], source: 'user',
  contentHash: 'sha256:base0000', recordedAt: '2026-01-01T00:00:00.000Z',
};
const E = (o: Partial<WorldEvent>): WorldEvent => ({ ...BASE, ...o });
```
- 每条用例用 `E({...})` 描述；**未列出的字段取 `BASE` 默认值**，因此每个事件对象字段齐全、可直接构造。
- 用例中凡涉及 `contentHash` 唯一性（H1_DUPLICATE_AT、G-2）必须显式给不同/相同 hash；其余场景可继承 `BASE`（验收时实现方不应因 hash 相同而误去重，故非相关用例建议显式改写 hash 以避免干扰——本文在非相关批次默认给不同 hash 或单事件批次）。

---

## 2. H1 同实体同属性同时刻多值

- `H1_OVERLAP`：同一 `(entityId, attribute)` 的两条断言区间重叠且值不等。
- `H1_DUPLICATE_AT`：同一 `(entityId, attribute)` 在同一时点（同 `storyTime`/`valid.from`）出现重复断言。
- **code 归属**：跨时刻区间重叠且值不等 → `H1_OVERLAP`；同刻重复断言 → `H1_DUPLICATE_AT`（同刻时两者条件都可能满足，按"同刻优先 DUP"判定）。`owner` 的唯一性重叠归 H6（见 §7）。

### 必须拦截（conflict）

**C-H1-1 物品同时在两地 → H1_OVERLAP**
```ts
const evA = E({ id:'e1', contentHash:'h1', entityId:'item-sword', entityType:'item', attribute:'location', value:'room-A', storyTime:10, valid:{from:10,to:30} });
const evB = E({ id:'e2', contentHash:'h2', entityId:'item-sword', entityType:'item', attribute:'location', value:'room-B', storyTime:20, valid:{from:20,to:40} });
```
期望：`ok:false`，code=`H1_OVERLAP`；evidence→`eventIds:['e1','e2']`, `entityId:'item-sword'`, `attribute:'location'`。验证 `snapshotAt('branch-main','tl-main',25)` 中无 `room-A`/`room-B` 新值写入。

**C-H1-2 人物分身（两地） → H1_OVERLAP**
```ts
const evA = E({ id:'e3', contentHash:'h3', entityId:'char-hero', entityType:'character', attribute:'location', value:'city-X', storyTime:5, valid:{from:5,to:20} });
const evB = E({ id:'e4', contentHash:'h4', entityId:'char-hero', entityType:'character', attribute:'location', value:'city-Y', storyTime:12, valid:{from:12,to:null} });
```
期望：code=`H1_OVERLAP`（`to=null` 按 +∞ 仍重叠）；evidence→`['e3','e4']`, `char-hero`, `location`。

**C-H1-3 同刻重复断言 → H1_DUPLICATE_AT**
```ts
const evA = E({ id:'e5', contentHash:'h5', entityId:'char-hero', entityType:'character', attribute:'age', value:20, storyTime:8, valid:{from:8,to:null} });
const evB = E({ id:'e6', contentHash:'h6', entityId:'char-hero', entityType:'character', attribute:'age', value:21, storyTime:8, valid:{from:8,to:null} });
```
期望：code=`H1_DUPLICATE_AT`（同刻优先于 OVERLAP）；evidence→`['e5','e6']`, `char-hero`, `age`。

### 必须放行（allow）

**A-H1-1 端点恰好相等（半开区间不重叠）**
```ts
const evA = E({ id:'e7', contentHash:'h7', entityId:'item-sword', entityType:'item', attribute:'location', value:'room-A', storyTime:10, valid:{from:10,to:20} });
const evB = E({ id:'e8', contentHash:'h8', entityId:'item-sword', entityType:'item', attribute:'location', value:'room-B', storyTime:20, valid:{from:20,to:40} });
```
期望：`ok:true`，`hardConflicts:[]`（`20 == 20` 不重叠，物品先 A 后 B 合法转移）。

**A-H1-2 同实体不同属性**
```ts
const evA = E({ id:'e9', contentHash:'h9', entityId:'char-hero', attribute:'location', value:'room-A', storyTime:5, valid:{from:5,to:null} });
const evB = E({ id:'e10', contentHash:'h10', entityId:'char-hero', attribute:'age', value:20, storyTime:5, valid:{from:5,to:null} });
```
期望：`ok:true`，无冲突（H1 只约束同 `(entityId, attribute)`）。

**A-H1-3 开放区间单个断言**
```ts
const ev = E({ id:'e11', contentHash:'h11', entityId:'char-hero', attribute:'location', value:'room-X', storyTime:5, valid:{from:5,to:null} });
```
期望：`ok:true`（`to=null` 单独存在不应误判）。

**A-H1-4 跨 branch 隔离**
```ts
const evA = E({ id:'e12', contentHash:'h12', branchId:'branch-main', entityId:'item-sword', attribute:'location', value:'room-A', storyTime:10, valid:{from:10,to:20} });
const evB = E({ id:'e13', contentHash:'h13', branchId:'branch-alt',  entityId:'item-sword', attribute:'location', value:'room-B', storyTime:10, valid:{from:10,to:20} });
```
期望：`ok:true`（同名实体在不同 branch 不冲突）。

**A-H1-5 跨 timeline 隔离**
```ts
const evA = E({ id:'e14', contentHash:'h14', timelineId:'tl-main', entityId:'char-hero', attribute:'location', value:'city-A', storyTime:5, valid:{from:5,to:null} });
const evB = E({ id:'e15', contentHash:'h15', timelineId:'tl-alt',  entityId:'char-hero', attribute:'location', value:'city-B', storyTime:5, valid:{from:5,to:null} });
```
期望：`ok:true`（不同 timeline 不冲突）。

### 正确性陷阱
1. **端点相等误报**：把 `from == 前一个 to` 判为重叠（误用闭区间）会误杀 A-H1-1 的正常交接。
2. **值相等误报**：区间重叠但 `value` 相等（如两条 `location='room-A'` 且 hash 不同）不是 H1_OVERLAP；只有值不等才是。若被当重复断言，应走 `H1_DUPLICATE_AT` 且仅在同刻。

---

## 3. H2 状态机非法转移

- 判定对象：同一 `(entityId, attribute)` 按 `storyTime` **排序后的状态序列**是否违反不可逆转移（如 `alive: false` 为终止态，之后不得 `true`；`progress/alive` 的 `destroyed` 为终止态）。
- **关键**：判定依据 `storyTime` 序列，**不是** `recordedAt`（写入顺序）、**不是**纯区间重叠。

### 必须拦截（conflict）

**C-H2-1 死而复生（区间不重叠，纯转移非法） → H2_ILLEGAL_TRANSITION**
```ts
const evA = E({ id:'e1', contentHash:'h1', entityId:'char-hero', entityType:'character', attribute:'alive', value:false, storyTime:5, valid:{from:5,to:10} });
const evB = E({ id:'e2', contentHash:'h2', entityId:'char-hero', entityType:'character', attribute:'alive', value:true,  storyTime:10, valid:{from:10,to:null} });
```
期望：code=`H2_ILLEGAL_TRANSITION`；evidence→`['e1','e2']`, `char-hero`, `alive`。
> 注：两区间 `5-10` 与 `10-∞` **端点相等不重叠**，H1 不会命中；若实现只靠区间重叠近似转移检测，将**漏报**本例。

**C-H2-2 损毁物品后再使用 → H2_ILLEGAL_TRANSITION**
```ts
const evA = E({ id:'e3', contentHash:'h3', type:'assert', entityId:'item-cup', entityType:'item', attribute:'alive', value:false, storyTime:5, valid:{from:5,to:null} }); // false=损毁（终止态）
const evB = E({ id:'e4', contentHash:'h4', type:'use',    entityId:'item-cup', entityType:'item', attribute:'alive', value:true,  storyTime:12, valid:{from:12,to:null} }); // 再使用
```
期望：code=`H2_ILLEGAL_TRANSITION`；evidence→`['e3','e4']`, `item-cup`, `alive`。

### 必须放行（allow）

**A-H2-1 合法状态推进（生→死，单次）**
```ts
const evA = E({ id:'e5', contentHash:'h5', entityId:'char-hero', attribute:'alive', value:true,  storyTime:5,  valid:{from:5,to:10} });
const evB = E({ id:'e6', contentHash:'h6', entityId:'char-hero', attribute:'alive', value:false, storyTime:10, valid:{from:10,to:null} });
```
期望：`ok:true`，无冲突。

**A-H2-2 同值延续断言**
```ts
const evA = E({ id:'e7', contentHash:'h7', entityId:'char-hero', attribute:'alive', value:true, storyTime:5,  valid:{from:5,to:10} });
const evB = E({ id:'e8', contentHash:'h8', entityId:'char-hero', attribute:'alive', value:true, storyTime:10, valid:{from:10,to:20} });
```
期望：`ok:true`（true→true 不构成非法转移）。

**A-H2-3 不同实体各自序列**
```ts
const evA = E({ id:'e9',  contentHash:'h9',  entityId:'char-a', attribute:'alive', value:false, storyTime:5, valid:{from:5,to:null} });
const evB = E({ id:'e10', contentHash:'h10', entityId:'char-b', attribute:'alive', value:true,  storyTime:10, valid:{from:10,to:null} });
```
期望：`ok:true`（不能跨实体比较状态序列）。

**A-H2-4 跨 branch 序列隔离**
```ts
const evA = E({ id:'e11', contentHash:'h11', branchId:'branch-main', entityId:'char-hero', attribute:'alive', value:false, storyTime:5, valid:{from:5,to:null} });
const evB = E({ id:'e12', contentHash:'h12', branchId:'branch-alt',  entityId:'char-hero', attribute:'alive', value:true,  storyTime:10, valid:{from:10,to:null} });
```
期望：`ok:true`（序列在不同 branch 独立）。

### 正确性陷阱
1. **用错时间轴**：事件乱序到达时按 `recordedAt`（后写死亡、先写复活）判定会把非法转移判成合法或漏判。必须按 `storyTime` 排序。
2. **只查当前值不查序列**：仅看 `snapshotAt(now)` 无法发现"曾经 dead 现在 alive"；须遍历该属性全部历史断言。

---

## 4. H3 前置条件缺失

- 判定：事件的 `requires` 在**该事件 `storyTime` 时点**于其作用域内不成立。

### 必须拦截（conflict）

**C-H3-1 死亡后出场 → H3_PRECONDITION**
```ts
const dead = E({ id:'e1', contentHash:'h1', entityId:'char-victim', entityType:'character', attribute:'alive', value:false, storyTime:10, valid:{from:10,to:null} });
const appear = E({ id:'e2', contentHash:'h2', type:'assert', entityId:'char-victim', entityType:'character', attribute:'location', value:'stage', storyTime:20, valid:{from:20,to:30}, requires:[{ entityId:'char-victim', attribute:'alive', op:'eq', value:true }] });
```
期望：code=`H3_PRECONDITION`；evidence→`['e2']`, `entityId:'char-victim'`（前置断言指向 `char-victim.alive` @ t=20 不成立）。

**C-H3-2 无钥匙进密室 → H3_PRECONDITION**
```ts
const key = E({ id:'e3', contentHash:'h3', entityId:'key-master', entityType:'item', attribute:'owner', value:'antagonist', storyTime:0, valid:{from:0,to:null} });
const enter = E({ id:'e4', contentHash:'h4', type:'use', entityId:'char-hero', entityType:'character', attribute:'location', value:'vault', storyTime:8, valid:{from:8,to:12}, requires:[{ entityId:'key-master', attribute:'owner', op:'eq', value:'char-hero' }] });
```
期望：code=`H3_PRECONDITION`；evidence→`['e4']`, `entityId:'key-master'`, `attribute:'owner'`。

**C-H3-3 边界：死亡于 10，事件恰在 10 → H3_PRECONDITION（右开语义：`at == from` 时死亡已生效）**
```ts
const dead = E({ id:'e11', contentHash:'h11', entityId:'char-x', attribute:'alive', value:false, storyTime:10, valid:{from:10,to:null} });
const act = E({ id:'e12', contentHash:'h12', entityId:'char-x', attribute:'location', value:'stage', storyTime:10, valid:{from:10,to:20}, requires:[{ entityId:'char-x', attribute:'alive', op:'eq', value:true }] });
```
期望：code=`H3_PRECONDITION`；evidence→`['e12']`, `entityId:'char-x'`。与下方 A-H3-4 构成右开边界对照。

### 必须放行（allow）

**A-H3-1 前置成立（eq）**
```ts
const alive = E({ id:'e5', contentHash:'h5', entityId:'char-hero', attribute:'alive', value:true, storyTime:0, valid:{from:0,to:null} });
const act = E({ id:'e6', contentHash:'h6', entityId:'char-hero', attribute:'location', value:'room-A', storyTime:5, valid:{from:5,to:10}, requires:[{ entityId:'char-hero', attribute:'alive', op:'eq', value:true }] });
```
期望：`ok:true`，无冲突。

**A-H3-2 exists 成立**
```ts
const item = E({ id:'e7', contentHash:'h7', entityId:'item-lamp', entityType:'item', attribute:'owner', value:'char-hero', storyTime:0, valid:{from:0,to:null} });
const act = E({ id:'e8', contentHash:'h8', entityId:'char-hero', attribute:'location', value:'room-B', storyTime:6, valid:{from:6,to:9}, requires:[{ entityId:'item-lamp', attribute:'owner', op:'exists' }] });
```
期望：`ok:true`。

**A-H3-3 neq 成立**
```ts
const lock = E({ id:'e9', contentHash:'h9', entityId:'door-vault', entityType:'item', attribute:'owner', value:'antagonist', storyTime:0, valid:{from:0,to:null} });
const act = E({ id:'e10', contentHash:'h10', entityId:'char-hero', attribute:'location', value:'vault', storyTime:6, valid:{from:6,to:9}, requires:[{ entityId:'door-vault', attribute:'owner', op:'neq', value:'char-hero' }] });
```
期望：`ok:true`。

**A-H3-4 边界：同一断言在死亡前一刻（t=9）→ 放行（右开语义）**
```ts
const dead = E({ id:'e13', contentHash:'h13', entityId:'char-x', attribute:'alive', value:false, storyTime:10, valid:{from:10,to:null} });
const act = E({ id:'e14', contentHash:'h14', entityId:'char-x', attribute:'location', value:'stage', storyTime:9, valid:{from:9,to:10}, requires:[{ entityId:'char-x', attribute:'alive', op:'eq', value:true }] });
```
期望：`ok:true`，无冲突（t=9 时 `alive=false` 尚未生效，`alive=true` 成立）。与 C-H3-3 构成 `at == from` 右开边界对照。

### 正确性陷阱
1. **求值时点错误**：用 `recordedAt` 或 `valid.from` 代替事件 `storyTime` 求值 `requires`，会在"回溯补写"场景误判。
2. **悬空前置实体归属**：`requires` 引用的 `entityId` 完全不存在时，本基线期望报 `H3_PRECONDITION`（前置不成立），**不是** H7；实现方须明确归属并与本口径一致（见 §8 陷阱）。

---

## 5. H4 因果倒置

- 判定：`causeEventIds` 中任一事件的 `storyTime >= 自身 storyTime` 即为倒置（相等也算）。

### 必须拦截（conflict）

**C-H4-1 因晚于果 → H4_CAUSAL_INVERSION**
```ts
const cause = E({ id:'e1', contentHash:'h1', entityId:'item-key', attribute:'owner', value:'char-hero', storyTime:20, valid:{from:20,to:null} });
const effect = E({ id:'e2', contentHash:'h2', entityId:'char-hero', attribute:'location', value:'vault', storyTime:10, valid:{from:10,to:15}, causeEventIds:['e1'] });
```
期望：code=`H4_CAUSAL_INVERSION`；evidence→`['e2','e1']`（`e1.storyTime=20 >= e2.storyTime=10`）。

**C-H4-2 因果同时刻（相等也算倒置） → H4_CAUSAL_INVERSION**
```ts
const cause = E({ id:'e3', contentHash:'h3', entityId:'char-a', attribute:'location', value:'room-A', storyTime:10, valid:{from:10,to:20} });
const effect = E({ id:'e4', contentHash:'h4', entityId:'char-b', attribute:'location', value:'room-B', storyTime:10, valid:{from:10,to:20}, causeEventIds:['e3'] });
```
期望：code=`H4_CAUSAL_INVERSION`（`>=`，相等即倒置）；evidence→`['e4','e3']`。

### 必须放行（allow）

**A-H4-1 因果时序正确**
```ts
const cause = E({ id:'e5', contentHash:'h5', entityId:'item-key', attribute:'owner', value:'char-hero', storyTime:5, valid:{from:5,to:null} });
const effect = E({ id:'e6', contentHash:'h6', entityId:'char-hero', attribute:'location', value:'vault', storyTime:10, valid:{from:10,to:15}, causeEventIds:['e5'] });
```
期望：`ok:true`（`5 < 10`）。

**A-H4-2 无原因事件**
```ts
const ev = E({ id:'e7', contentHash:'h7', entityId:'char-hero', attribute:'location', value:'room-A', storyTime:10, valid:{from:10,to:20}, causeEventIds:[] });
```
期望：`ok:true`。

**A-H4-3 跨 branch 因果引用（时间早）**
```ts
const cause = E({ id:'e8', contentHash:'h8', branchId:'branch-main', entityId:'char-a', attribute:'location', value:'room-A', storyTime:2, valid:{from:2,to:null} });
const effect = E({ id:'e9', contentHash:'h9', branchId:'branch-alt', entityId:'char-b', attribute:'location', value:'room-B', storyTime:10, valid:{from:10,to:20}, causeEventIds:['e8'] });
```
期望：`ok:true`（因果引用不要求同 branch，只要时间早且原因事件存在）。

**A-H4-4 原因事件先记录后写入但 storyTime 更早（乱序到达）**
```ts
const cause = E({ id:'e10', contentHash:'h10', entityId:'char-a', attribute:'location', value:'room-A', storyTime:3, valid:{from:3,to:null}, recordedAt:'2026-01-05T00:00:00.000Z' });
const effect = E({ id:'e11', contentHash:'h11', entityId:'char-b', attribute:'location', value:'room-B', storyTime:8, valid:{from:8,to:20}, causeEventIds:['e10'], recordedAt:'2026-01-01T00:00:00.000Z' });
```
期望：`ok:true`（按 `storyTime` 判定，`recordedAt` 顺序相反不影响）。

### 正确性陷阱
1. **用 `recordedAt` 代替 `storyTime`**：A-H4-4 会被误报为倒置。
2. **相等边界漏判**：把判定写成 `cause.storyTime > effect.storyTime`（严格大于）会漏掉 C-H4-2；必须是 `>=`。

---

## 6. H5 时间单调性

- 判定：`age` 随 `storyTime` 不得递减；实体的出生事件 `storyTime` 不得晚于其任何参与事件的 `storyTime`。

### 必须拦截（conflict）

**C-H5-1 age 倒退 → H5_TIME_MONOTONICITY**
```ts
const evA = E({ id:'e1', contentHash:'h1', entityId:'char-hero', entityType:'character', attribute:'age', value:30, storyTime:10, valid:{from:10,to:20} });
const evB = E({ id:'e2', contentHash:'h2', entityId:'char-hero', entityType:'character', attribute:'age', value:25, storyTime:20, valid:{from:20,to:null} });
```
期望：code=`H5_TIME_MONOTONICITY`；evidence→`['e2','e1']`, `char-hero`, `age`。

**C-H5-2 出生晚于参与事件 → H5_TIME_MONOTONICITY**
```ts
const birth = E({ id:'e3', contentHash:'h3', type:'birth', entityId:'char-baby', entityType:'character', attribute:'alive', value:true, storyTime:20, valid:{from:20,to:null} });
const part  = E({ id:'e4', contentHash:'h4', type:'assert', entityId:'char-baby', entityType:'character', attribute:'location', value:'room-A', storyTime:10, valid:{from:10,to:20} });
```
期望：code=`H5_TIME_MONOTONICITY`；evidence→`['e3','e4']`, `char-baby`（出生 t=20 晚于参与 t=10）。

### 必须放行（allow）

**A-H5-1 age 递增**
```ts
const evA = E({ id:'e5', contentHash:'h5', entityId:'char-hero', attribute:'age', value:20, storyTime:5, valid:{from:5,to:10} });
const evB = E({ id:'e6', contentHash:'h6', entityId:'char-hero', attribute:'age', value:25, storyTime:10, valid:{from:10,to:null} });
```
期望：`ok:true`。

**A-H5-2 age 持平**
```ts
const evA = E({ id:'e7', contentHash:'h7', entityId:'char-hero', attribute:'age', value:20, storyTime:5, valid:{from:5,to:10} });
const evB = E({ id:'e8', contentHash:'h8', entityId:'char-hero', attribute:'age', value:20, storyTime:10, valid:{from:10,to:20} });
```
期望：`ok:true`（相等不递减）。

**A-H5-3 出生早于参与**
```ts
const birth = E({ id:'e9', contentHash:'h9', type:'birth', entityId:'char-baby', attribute:'alive', value:true, storyTime:0, valid:{from:0,to:null} });
const part  = E({ id:'e10', contentHash:'h10', entityId:'char-baby', attribute:'location', value:'room-A', storyTime:10, valid:{from:10,to:20} });
```
期望：`ok:true`。

**A-H5-4 不同实体 age 各自独立**
```ts
const evA = E({ id:'e11', contentHash:'h11', entityId:'char-old', attribute:'age', value:60, storyTime:5, valid:{from:5,to:null} });
const evB = E({ id:'e12', contentHash:'h12', entityId:'char-young', attribute:'age', value:10, storyTime:10, valid:{from:10,to:null} });
```
期望：`ok:true`（不跨实体比较）。

### 正确性陷阱
1. **age 边界**：从 20→20 放行、20→25 放行、25→20 拦截；`to=null`/端点相等时仍须按 `storyTime` 顺序比较，勿按 `recordedAt`。
2. **出生事件识别**：实现须明确定义"出生事件"的判据（本基线用 `type:'birth'`）；若实现依赖特定 attribute（如 `alive`），须与本基线对齐，否则 C-H5-2 漏报。

---

## 7. H6 唯一性

- 判定：具唯一性语义的属性（本基线用 `owner`）在**重叠区间**被两个不同主体持有。
- **code 归属**：`owner` 重叠多值 → `H6_UNIQUENESS`（不报 H1_OVERLAP）；`location`/`alive`/`age` 等其他属性多值 → H1。

### 必须拦截（conflict）

**C-H6-1 同一物品两主人 → H6_UNIQUENESS**
```ts
const evA = E({ id:'e1', contentHash:'h1', entityId:'item-sword', entityType:'item', attribute:'owner', value:'alice', storyTime:10, valid:{from:10,to:30} });
const evB = E({ id:'e2', contentHash:'h2', entityId:'item-sword', entityType:'item', attribute:'owner', value:'bob',   storyTime:15, valid:{from:15,to:25} });
```
期望：code=`H6_UNIQUENESS`；evidence→`['e1','e2']`, `item-sword`, `owner`。

**C-H6-2 据点归属两势力 → H6_UNIQUENESS**
```ts
const evA = E({ id:'e3', contentHash:'h3', entityId:'loc-capital', entityType:'location', attribute:'owner', value:'faction-A', storyTime:5, valid:{from:5,to:20} });
const evB = E({ id:'e4', contentHash:'h4', entityId:'loc-capital', entityType:'location', attribute:'owner', value:'faction-B', storyTime:8, valid:{from:8,to:null} });
```
期望：code=`H6_UNIQUENESS`；evidence→`['e3','e4']`, `loc-capital`, `owner`。

### 必须放行（allow）

**A-H6-1 端点相接的所有权交接**
```ts
const evA = E({ id:'e5', contentHash:'h5', entityId:'item-sword', attribute:'owner', value:'alice', storyTime:10, valid:{from:10,to:20} });
const evB = E({ id:'e6', contentHash:'h6', entityId:'item-sword', attribute:'owner', value:'bob',   storyTime:20, valid:{from:20,to:null} });
```
期望：`ok:true`（`20==20` 不重叠，合法易主）。

**A-H6-2 同值重叠（非不同主体）**
```ts
const evA = E({ id:'e7', contentHash:'h7', entityId:'item-sword', attribute:'owner', value:'alice', storyTime:5, valid:{from:5,to:15} });
const evB = E({ id:'e8', contentHash:'h8', entityId:'item-sword', attribute:'owner', value:'alice', storyTime:10, valid:{from:10,to:20} });
```
期望：`ok:true`（值相同不构成"两个主体"；若判重复应走 H1_DUPLICATE_AT 且仅同刻，本例不同刻放行）。

**A-H6-3 不同实体各自 owner**
```ts
const evA = E({ id:'e9', contentHash:'h9',  entityId:'item-sword', entityType:'item', attribute:'owner', value:'alice', storyTime:5, valid:{from:5,to:null} });
const evB = E({ id:'e10', contentHash:'h10', entityId:'item-shield', entityType:'item', attribute:'owner', value:'bob', storyTime:5, valid:{from:5,to:null} });
```
期望：`ok:true`。

**A-H6-4 跨 branch 隔离**
```ts
const evA = E({ id:'e11', contentHash:'h11', branchId:'branch-main', entityId:'item-sword', attribute:'owner', value:'alice', storyTime:5, valid:{from:5,to:null} });
const evB = E({ id:'e12', contentHash:'h12', branchId:'branch-alt',  entityId:'item-sword', attribute:'owner', value:'bob',   storyTime:5, valid:{from:5,to:null} });
```
期望：`ok:true`。

### 正确性陷阱
1. **与 H1 双重归属**：`owner` 重叠既满足 H1 又满足 H6，须按本文口径只报 `H6_UNIQUENESS`；若同时报 H1 则计入多报误报（R6）。
2. **端点相等误报**：所有权交接 `from == 前一个 to` 应放行（A-H6-1）。

---

## 8. H7 引用完整性

- 判定：事件的 `entityId` 不存在，或 `timelineId` 不存在（在相应作用域内）。

### 必须拦截（conflict）

**C-H7-1 引用不存在实体 → H7_DANGLING_REF**
```ts
const ev = E({ id:'e1', contentHash:'h1', entityId:'char-ghost', entityType:'character', attribute:'location', value:'room-A', storyTime:5, valid:{from:5,to:null} });
```
前置：`char-ghost` 未在世界中登记（无任何事件定义它）。
期望：code=`H7_DANGLING_REF`；evidence→`['e1']`, `entityId:'char-ghost'`, `branchId:'branch-main'`, `timelineId:'tl-main'`。

**C-H7-2 引用不存在时间线 → H7_DANGLING_REF**
```ts
const ev = E({ id:'e2', contentHash:'h2', timelineId:'tl-deleted', entityId:'char-hero', attribute:'location', value:'room-A', storyTime:5, valid:{from:5,to:null} });
```
前置：`tl-deleted` 不存在。
期望：code=`H7_DANGLING_REF`；evidence→`['e2']`, `timelineId:'tl-deleted'`。

### 必须放行（allow）

**A-H7-1 引用已存在实体**
```ts
const def = E({ id:'e3', contentHash:'h3', entityId:'char-hero', entityType:'character', attribute:'alive', value:true, storyTime:0, valid:{from:0,to:null} });
const ev  = E({ id:'e4', contentHash:'h4', entityId:'char-hero', attribute:'location', value:'room-A', storyTime:5, valid:{from:5,to:null} });
```
期望：`ok:true`。

**A-H7-2 引用已存在时间线**
```ts
const ev = E({ id:'e5', contentHash:'h5', timelineId:'tl-main', entityId:'char-hero', attribute:'location', value:'room-A', storyTime:5, valid:{from:5,to:null} });
```
期望：`ok:true`（`tl-main` 已存在）。

**A-H7-3 跨 branch 同名实体各自存在**
```ts
const defA = E({ id:'e6', contentHash:'h6', branchId:'branch-main', entityId:'char-hero', attribute:'alive', value:true, storyTime:0, valid:{from:0,to:null} });
const defB = E({ id:'e7', contentHash:'h7', branchId:'branch-alt',  entityId:'char-hero', attribute:'alive', value:true, storyTime:0, valid:{from:0,to:null} });
const ev   = E({ id:'e8', contentHash:'h8', branchId:'branch-alt',  entityId:'char-hero', attribute:'location', value:'room-B', storyTime:5, valid:{from:5,to:null} });
```
期望：`ok:true`（`branch-alt` 中 `char-hero` 已定义；不因 main 中也有同名实体而误判）。

**A-H7-4 causeEventIds 引用存在的事件**
```ts
const cause = E({ id:'e9',  contentHash:'h9',  entityId:'char-a', attribute:'location', value:'room-A', storyTime:2, valid:{from:2,to:null} });
const ev    = E({ id:'e10', contentHash:'h10', entityId:'char-b', attribute:'location', value:'room-B', storyTime:8, valid:{from:8,to:20}, causeEventIds:['e9'] });
```
期望：`ok:true`（若实现将 `causeEventIds` 悬空纳入 H7，则 C 侧另加用例；本文主口径聚焦 entityId/timelineId，见陷阱）。

### 正确性陷阱
1. **作用域判定**：实体"存在"应按 `(projectId, branchId, timelineId)` 作用域判定；跨 branch 同名实体不得互相"证明存在"（A-H7-3）。
2. **悬空引用归属边界**：`requires` 内 `entityId` 不存在 → 本文归 H3（§4 陷阱）；`causeEventIds` 引用不存在的事件 → 实现须明确归 H4 还是 H7，并与本文（聚焦 entityId/timelineId）对齐，避免同一输入多报/漏报。

---

## 9. 跨约束 / 事务级用例（G 组）

**G-1 整批原子性（R2）**
```ts
const good = E({ id:'g1', contentHash:'g1h', entityId:'char-a', attribute:'location', value:'room-A', storyTime:5, valid:{from:5,to:null} });
const bad  = E({ id:'g2', contentHash:'g2h', entityId:'item-sword', attribute:'location', value:'room-B', storyTime:5, valid:{from:5,to:null} });
const bad2 = E({ id:'g3', contentHash:'g3h', entityId:'item-sword', attribute:'location', value:'room-C', storyTime:6, valid:{from:6,to:null} }); // 与 bad 重叠且值不等
```
提交 `[good, bad, bad2]`：期望 `ok:false`，`hardConflicts` 含 `H1_OVERLAP`；**good 也不得写入**（事务整体回滚）。

**G-2 幂等去重（R8）**
```ts
const ev = E({ id:'g4', contentHash:'SAME-HASH', entityId:'char-a', attribute:'location', value:'room-A', storyTime:5, valid:{from:5,to:null} });
```
提交 `[ev, ev]`（相同 `contentHash`）：期望 `ok:true`，`hardConflicts:[]`，只写入一次（不得报 `H1_DUPLICATE_AT`）。
> 对照 C-H1-3：`H1_DUPLICATE_AT` 用于**不同 hash** 的同刻重复断言；相同 hash 是幂等重试。

**G-3 precheck / commit 一致性（R9）**
```ts
const evA = E({ id:'g5', contentHash:'g5h', entityId:'char-hero', attribute:'alive', value:false, storyTime:5, valid:{from:5,to:10} });
const evB = E({ id:'g6', contentHash:'g6h', entityId:'char-hero', attribute:'alive', value:true,  storyTime:10, valid:{from:10,to:null} });
```
期望：`precheck([evA,evB]).hardConflicts[].code` 与 `commitEvents([evA,evB]).hardConflicts[].code` 均含 `H2_ILLEGAL_TRANSITION`，且 precheck 不产生写入。

**G-4 软警告不阻断**
```ts
const ev = E({ id:'g7', contentHash:'g7h', entityId:'char-a', attribute:'age', value:999, storyTime:5, valid:{from:5,to:null} }); // 语义可疑但非 H1-H7
```
期望：`ok:true`，`hardConflicts:[]`（`softWarnings` 可非空，不影响 ok；H8 越界不在本契约）。

---

## 10. 用例总数统计

| 约束 | conflict（必拦） | allow（必放） | 陷阱条数 | 小计用例 |
|---|---:|---:|---:|---:|
| H1 同属性多值 | 3（C-H1-1~3） | 5（A-H1-1~5） | 2 | 8 |
| H2 非法转移 | 2（C-H2-1~2） | 4（A-H2-1~4） | 2 | 6 |
| H3 前置缺失 | 3（C-H3-1~3） | 4（A-H3-1~4） | 2 | 7 |
| H4 因果倒置 | 2（C-H4-1~2） | 4（A-H4-1~4） | 2 | 6 |
| H5 时间单调 | 2（C-H5-1~2） | 4（A-H5-1~4） | 2 | 6 |
| H6 唯一性 | 2（C-H6-1~2） | 4（A-H6-1~4） | 2 | 6 |
| H7 引用完整 | 2（C-H7-1~2） | 4（A-H7-1~4） | 2 | 6 |
| G 组 事务级 | 2（G-1 原子性、G-3 一致性） | 2（G-2 幂等、G-4 软警告） | — | 4 |
| **合计** | **18 conflict** | **31 allow** | **14** | **49** |

- 计数口径（49 条可执行用例）：
  - conflict（18）= C-H1(3)+C-H2(2)+C-H3(3)+C-H4(2)+C-H5(2)+C-H6(2)+C-H7(2)=16，加 G-1、G-3。
  - allow（31）= A-H1(5)+A-H2(4)+A-H3(4)+A-H4(4)+A-H5(4)+A-H6(4)+A-H7(4)=29，加 G-2、G-4。
- 说明：R4 误报率针对全部 allow；R5 漏报率针对全部 conflict。陷阱共 14 条为设计检查项，不单列执行用例，但须逐条确认实现已规避。
- 达标线：49 条用例全部通过（conflict 集合全拦、allow 集合全放、14 条陷阱均无命中），误报=0、漏报=0。

---

## 11. 交付说明

- 本文件为独立验收基线，不含实现代码；工程师可据此直接生成 `*.golden.ts` fixture（`E`/`BASE` 已定义）。
- 与本基线口径冲突处（尤其 code 优先级、出生事件判据、悬空引用归属、evidence 字段名），以本文为准或由 team-lead 裁定后同步修订本文件。
