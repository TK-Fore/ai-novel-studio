#!/usr/bin/env node
/**
 * 生成 docs/design/code-map.facts.md —— 「从源码自动抽出的事实」，不靠人/模型记忆。
 *
 * 为什么：改码前反复读同一段源码是最贵的浪费（上下文一压缩就丢）。事实只有两种可信来源：
 * ① 跑命令现场抽（本脚本）；② 测试断言。本文件把「岛上谁、挂哪、层序、关键函数行号、
 * DOM 锚点」一次性落盘，改码前读它（< 200 行）就够，不必翻 app.js。
 *
 * 用法：npm run map:facts    （F 落地 / app.js 大改后跑一次）
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const SRC = join(ROOT, 'apps/dream-shell/src');
const FEAT = join(SRC, 'ui/features');
const OUT = join(ROOT, 'docs/design/code-map.facts.md');

const rel = (p) => relative(ROOT, p);

function readSafe(p) {
  try { return readFileSync(p, 'utf8'); } catch { return ''; }
}

/* ---- 1. LAYER_PRIORITY（唯一真源：services/layer-stack.ts） ---- */
function layerPriority() {
  const t = readSafe(join(SRC, 'ui/services/layer-stack.ts'));
  const m = t.match(/export const LAYER_PRIORITY\s*=\s*\{([\s\S]*?)\}/);
  if (!m) return [];
  return [...m[1].matchAll(/(\w+)\s*:\s*(\d+)/g)].map(([, name, prio]) => ({ name, prio: Number(prio) }));
}

/* ---- 2. 岛清单（features/* 目录下的 Island.tsx / store.ts） ---- */
function islands() {
  const rows = [];
  for (const dir of readdirSync(FEAT).sort()) {
    const d = join(FEAT, dir);
    if (!statSync(d).isDirectory()) continue;
    const files = readdirSync(d).sort();
    const island = files.find((f) => /Island\.tsx$/.test(f));
    const store = files.find((f) => /store\.ts$/.test(f));
    if (!island) continue;
    const it = readSafe(join(d, island));
    const st = store ? readSafe(join(d, store)) : '';
    const mounts = [...it.matchAll(/export function (mount\w+)\s*\(/g)].map((x) => x[1]);
    // 快照字段：export interface XxxSnapshot { ... }
    let fields = [];
    const sm = st.match(/export interface \w*Snapshot\s*\{([\s\S]*?)\n\}/);
    if (sm) {
      fields = [...sm[1].matchAll(/^\s{2}(\w+)\??:/gm)].map((x) => x[1]);
    }
    const layerNames = [...new Set([...it.matchAll(/layer:\s*'(\w+)'/g)].map((x) => x[1]))];
    rows.push({ dir, files, island, store, mounts, fields, layerNames });
  }
  return rows;
}

/* ---- 3. index.html 挂载点 / 占位 ---- */
function htmlAnchors() {
  const h = readSafe(join(ROOT, 'apps/dream-shell/index.html'));
  const mounts = [...h.matchAll(/id="(react\w+)"/g)].map((x) => x[1]);
  const slots = [...h.matchAll(/id="(slot\w+)"/g)].map((x) => x[1]);
  return { mounts, slots };
}

/* ---- 4. shell 关键函数行号索引（app.js + commands/*.ts，函数声明，非调用） ---- */
const APP = join(SRC, 'shell/app.js');
const CMD_DIR = join(SRC, 'shell/commands');

/** Phase 1 起命令逻辑拆在 shell/commands/*.ts；可读性优化后 app.js 只留启动顺序，注册表在 shell/registry.js。 */
function shellFiles() {
  const out = [];
  const push = (abs, label) => {
    const t = readSafe(abs);
    if (t) out.push({ file: label, lines: t.split('\n'), text: t });
  };
  push(APP, 'app.js');
  push(join(SRC, 'shell/registry.js'), 'registry.js');
  if (existsSync(CMD_DIR)) {
    for (const f of readdirSync(CMD_DIR).sort()) {
      if (/\.ts$/.test(f)) push(join(CMD_DIR, f), `commands/${f}`);
    }
  }
  return out;
}

const SHELL = shellFiles();

function appIndex() {
  const fns = [];
  const reg = [];
  let total = 0;
  // 只看含这些关键字的函数名，避免 200 行噪声
  const KEY = /^(updateToolbar|hideToolbar|doSelAct|clearSelection|updateGhostPill|updateMobileBar|removeGhost|armGhostGuard|openXMore|closeXMore|updateStatusBar|updateModelIndicator|currentBlocked|showSheet|hideSheet|pickSheetItem|openSettings|closeSettings|renderDocList|renderEditor|renderShelf|bootShelf|syncStats|syncActiveFromDom|renderCands|openDrawer|closeDrawer|applyCandidate|applyContPlan|startGhostFlow|cancelGhost|cycleGhost|dismissGhost|acceptGhost|placeCaretBeforeGhost|mount|onGhostMain|onGhostMoreDown|onGhostMoreClick|onGhostBar|pillVisible|pillMoreEl|hidePill|pushLayer|closeLayer|persistNow|renderTrash|renderLog|syncTrashStore|syncLogStore)/;
  for (const src of SHELL) {
    total += src.lines.length;
    for (let i = 0; i < src.lines.length; i++) {
      const line = src.lines[i];
      const m = line.match(/^ {2}function (\w+)\(/);
      if (m && KEY.test(m[1])) fns.push({ name: m[1], line: `${src.file}:${i + 1}` });
      // 注册表索引（可读性优化 #1）：各岛 mount 行 + 各域命令注册行 —— 看「某功能挂在哪」先看这里，不翻 app.js
      if (src.file === 'registry.js') {
        const mm = line.match(/^\s*mount([A-Z]\w*)\(document\.getElementById\('(react\w+)'\)/);
        if (mm) reg.push({ name: `mount${mm[1]} → #${mm[2]}`, line: `${src.file}:${i + 1}` });
        const cc = line.match(/ctx\.commands\.(\w+) = (create\w+)\(/);
        if (cc) reg.push({ name: `ctx.commands.${cc[1]} = ${cc[2]}`, line: `${src.file}:${i + 1}` });
      }
    }
  }
  return { lines: total, fns, reg };
}

/* ---- 5. 测试文件清单 ---- */
function testFiles() {
  const dir = join(SRC, '__tests__');
  const out = [];
  for (const f of readdirSync(dir).sort()) {
    if (!/\.test\.(ts|tsx)$/.test(f)) continue;
    const t = readSafe(join(dir, f));
    out.push({ file: f, its: (t.match(/\bit\(/g) ?? []).length });
  }
  return out;
}

/* ---- 6. 顶层 var/function 重名扫描（e2-kit 断言会抓；app.js + commands 分文件扫） ---- */
function appTopNames() {
  let total = 0;
  for (const src of SHELL) {
    const names = new Map();
    src.lines.forEach((l, i) => {
      const m = l.match(/^ {2}(?:var|function)\s+(\w+)/);
      if (m) names.set(m[1], [...(names.get(m[1]) ?? []), i + 1]);
    });
    total += names.size;
  }
  return total;
}

/* ============================ 输出 ============================ */
const lp = layerPriority();
const isl = islands();
const { mounts, slots } = htmlAnchors();
const ai = appIndex();
const tests = testFiles();

const L = [];
L.push('# 代码地图 · 自动事实（由 `npm run map:facts` 生成，勿手改）');
L.push('');
L.push(`> 生成时间：${new Date().toISOString().slice(0, 16).replace('T', ' ')} ｜ 读法：改某个 feature 前先看对应行，` +
  '**不要为确认「现在长什么样」去翻 app.js**（要动 app.js 时只用下面的行号锚点 grep）。');
L.push('');
L.push('## 固化结论（不用再查；改动它们反而要跑门禁）');
L.push('');
L.push('1. **层序**：见下表；`xmore 110 > cardMenu 105 > picker 104 > sheet 100 > trash 90 > log 80 > export 70 > settings 60 > cand 50 > side 40 > ghost 30 > sel 20 > dream 10`；Esc 唯一权威 `document keydown → layerStack.closeTop()`（`e2-layer-stack` 钉死 3 行）。');
L.push('2. **Esc 不吞**：Popover/Menu/Dialog 一律 `escClosable={false}` → `details.cancel(); details.allowPropagation(); return;`；回调 reason 只有 `api`/`layer` 两种，`layer` 才回焦/清选区。');
L.push('3. **岛模式**：feature 只 `import { ... } from \'../../kit/react\'`（+ `../../store`、`../../services/*`）；`@base-ui/*` 只在 `primitives.ts`；`flushSync` 从 `react-dom` import（不是 `react-dom/client`）。');
L.push('4. **岛挂在 #reactXxx 隐藏 mount 里**；需要回原位置用 `createPortal(..., document.getElementById(\'slotXxx\'))`，占位是 `.rd-slot{display:contents}`。');
L.push('5. **真源不搬家**：业务/状态在命令模块（`shell/commands/*.ts`）+ 组合根 `app.js` 的 `state`；岛只收快照（`setXxx(...)`）+ 回注 `actions`；**新功能在 `shell/registry.js` 的 `COMMAND_ROWS`/`ISLAND_ROWS` 各加一行**（图/挂/actions 都在这张表，见 `docs/design/code-map.md` §7）；`createStore` 引用相等不通知，selector 只返回原语/稳定引用。');
L.push('6. **静态断言别撞**：`e2-kit` 用 `code.indexOf(\'onOpenChange: function (open, reason)\')` 定位 export/trash/log 三处 → 新注册的 onOpenChange **不要**用 `reason` 当形参名；`e2-blocked` 钉 `var blocked = currentBlocked();` 恰 2 处、`\\\\bblocked\\\\s*=` 恰 2 处（正则 `\\bblocked\\s*=`）。');
L.push('7. **F10 后的现状**：`#selToolbar`/`#ghostPill`/`#ghostBar`/`#sbDoc`/`#sbAi`/`#sbModel` 静态节点已删，归 `features/editor`（`#reactEditor`）；index.html 只剩 `btnBookPick` 一个 `title=`（F11 收）。');
L.push('8. **测试样板**：DOM 测试首行 `// @vitest-environment jsdom` + `installDomStubs()`；RTL 不自动 cleanup（afterEach 自己调）；Base UI Popover `modal=false` 点外是 `intentional`（`pointerDown`+`mouseUp` 同元素）；tooltip 用 `vi.useFakeTimers()` + `stubHover()` + `TOOLTIP_DELAY_MS`。');
L.push('9. **门禁只在改完跑一次**：目标单测 → 受影响 e2/e6 → `npx vitest run` → `npm run typecheck` → `npm run build:dream` → `node scripts/check-arch.mjs` → `node scripts/check-test-baseline.mjs`。');
L.push('10. **禁改**：`src/main.tsx` / `src/App.tsx` / `src/theme.ts` / `src/styles.css` / `src/styles-workbench.css`；不许 `npm install`；`stash@{0}=wip-cont-p1` 不动；commit/push 必须用户点头。');
L.push('');
L.push('## 层序（LAYER_PRIORITY，唯一真源 `ui/services/layer-stack.ts`）');
L.push('');
L.push('| 层 | prio |');
L.push('|---|---|');
for (const { name, prio } of lp.sort((a, b) => b.prio - a.prio)) L.push(`| ${name} | ${prio} |`);
L.push('');
L.push('## 岛清单（`apps/dream-shell/src/ui/features/`）');
L.push('');
L.push('| feature | 文件 | 挂载函数 | 层 | 快照字段 |');
L.push('|---|---|---|---|---|');
for (const r of isl) {
  L.push(`| ${r.dir} | ${r.files.join(' ')} | ${r.mounts.join(' ') || '—'} | ${r.layerNames.join(' ') || '—'} | ${r.fields.join(' ') || '—'} |`);
}
L.push('');
L.push('## index.html 锚点');
L.push('');
L.push('- 挂载点 `#react*`：' + (mounts.join(' ') || '—'));
L.push('- portal 占位 `.rd-slot#slot*`：' + (slots.join(' ') || '—'));
L.push('');
L.push('## shell 关键函数行号（app.js + registry.js + commands/*.ts 共 ' + ai.lines + ' 行，' + ai.fns.length + ' 个关键函数；`文件:行`）');
L.push('');
L.push('| 函数 | 行 |');
L.push('|---|---|');
for (const f of ai.fns) L.push(`| \`${f.name}\` | ${f.line} |`);
L.push('');
L.push('## 注册表索引（`shell/registry.js`：岛挂载 + 命令注册，每功能一行）');
L.push('');
L.push('| 行 | 位置 |');
L.push('|---|---|');
for (const r of ai.reg) L.push(`| \`${r.name}\` | ${r.line} |`);
L.push('');
L.push('## 测试文件（' + tests.length + ' 文件 / 约 ' + tests.reduce((s, t) => s + t.its, 0) + ' 个 it）');
L.push('');
L.push('| 文件 | it 数 |');
L.push('|---|---|');
for (const t of tests) L.push(`| ${t.file} | ${t.its} |`);
L.push('');

writeFileSync(OUT, L.join('\n'), 'utf8');
console.log(`map:facts ✓ → ${rel(OUT)}（${L.length} 行；岛 ${isl.length} / 层 ${lp.length} / 关键函数 ${ai.fns.length} / 测试 ${tests.length} 文件）`);
