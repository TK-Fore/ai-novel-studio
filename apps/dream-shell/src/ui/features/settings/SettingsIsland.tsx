/**
 * F2 设置 / 主题 / 正文字号岛（单 root 多 portal）。
 *
 * 挂载：index.html 的 `#reactSettings`（隐藏挂载点），app.js 启动时 mountSettings 一次。
 * 节点去向（全走 createPortal，保持 DOM 原位 → 选择器/布局/媒体查询都不变）：
 *  - `#slotThemeBtn`  → 顶栏 ☀/☾（#themeBtn）
 *  - `#slotSbTheme`   → 状态条主题名（#sbTheme）
 *  - `#slotFsDec` / `#slotFsVal` / `#slotFsInc` → 状态条 A− / 数值 / A+
 *  - `#slotThemeGrid` → 设置 → 主题（ToggleGroup，5 张卡；W11 选中态走 --brand 系）
 *  - `#slotSettingsOpts` → 设置 → 导出排版（3 个 SwitchRow，`.ui-switch`）
 *
 * tooltip（#10 首批 5 触发器）：全部用标准 `Tooltip.Trigger`，共用一个
 * `Tooltip.Provider delay=TOOLTIP_DELAY_MS(400)`（组内相邻即时开是原语固有，偏差 6 已接受）。
 * 原生 `title` 一律不写 —— React 节点不再有 title 属性（旧 index.html 与 app.js 的动态
 * setAttribute('title') 都已删），文案走 Tooltip content。
 * 手机不出现：`hover:hover` 门控在调用方（useHoverCapable），原语只对 mouse hover 生效。
 */

import { createPortal } from 'react-dom';
import { useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SwitchRow, TipButton, Toggle, ToggleGroup, TOOLTIP_DELAY_MS, Tooltip } from '../../kit/react';
import { getTheme, setTheme, subscribeTheme, THEME_LIST, THEME_SWATCH, themeInfo, toggleTheme } from './theme-store';
import { currentFs, FS_STEP, getFsSnapshot, resetFs, setFs, subscribeFs } from './font-size';
import { getOptsSnapshot, parseOptsSnapshot, setExportOpt, subscribeOpts, type ExportOptKey } from './opts-bridge';

/** portal 落点 id（index.html 里的占位节点；app.js 不再碰这些节点）。
 * F12：#slotThemeGrid / #slotSettingsOpts 已随设置面板迁进 SettingsModal.tsx 内联渲染，不再 portal。 */
export const SLOT_IDS = {
  themeBtn: 'slotThemeBtn',
  sbTheme: 'slotSbTheme',
  fsDec: 'slotFsDec',
  fsVal: 'slotFsVal',
  fsInc: 'slotFsInc',
} as const;

function slot(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

/* F8：TipButton / useHoverCapable / tipId 已提为 kit/TipButton（梦境界/壳层共用，口径一字未改）。 */

/** 顶栏 ☀ / ☾：文字、aria-label、tooltip 文案都由当前主题派生（旧 app.js:2920–2923 逐字）。 */
function ThemeBtnSlot() {
  const target = slot(SLOT_IDS.themeBtn);
  const theme = useSyncExternalStore(subscribeTheme, getTheme);
  if (!target) return null;
  const info = themeInfo(theme);
  return createPortal(
    <TipButton
      id="themeBtn"
      className="icon-btn"
      ariaLabel={`切换主题（当前：${info.name}）`}
      tip={`当前：${info.name} · 点击切换到${info.mode === 'dark' ? '明色' : '暗色'}`}
      onClick={toggleTheme}
    >
      {info.mode === 'dark' ? '☀' : '☾'}
    </TipButton>,
    target,
  );
}

/** 状态条主题名（点一下也是切换明暗）。 */
function SbThemeSlot() {
  const target = slot(SLOT_IDS.sbTheme);
  const theme = useSyncExternalStore(subscribeTheme, getTheme);
  if (!target) return null;
  const info = themeInfo(theme);
  return createPortal(
    <TipButton
      id="sbTheme"
      className="sb-item"
      tip={`切换主题（当前：${info.name}）`}
      onClick={toggleTheme}
    >
      {info.name}
    </TipButton>,
    target,
  );
}

/** 状态条 A− / 数值 / A+（点数值恢复默认）；disabled 边界来自字号桥的快照。 */
function FsSlots() {
  const snap = useSyncExternalStore(subscribeFs, getFsSnapshot);
  const decT = slot(SLOT_IDS.fsDec);
  const valT = slot(SLOT_IDS.fsVal);
  const incT = slot(SLOT_IDS.fsInc);
  return (
    <>
      {decT
        ? createPortal(
            <TipButton
              id="fsDec"
              className="sb-item sb-fs-btn"
              ariaLabel="减小正文字号"
              tip="减小字号"
              disabled={!snap.canDec}
              onClick={() => setFs(currentFs() - FS_STEP)}
            >
              A−
            </TipButton>,
            decT,
          )
        : null}
      {valT
        ? createPortal(
            <TipButton
              id="fsVal"
              className="sb-item sb-fs-val"
              ariaLabel="恢复默认字号"
              tip="点击恢复默认字号"
              onClick={() => resetFs()}
            >
              {snap.value}
            </TipButton>,
            valT,
          )
        : null}
      {incT
        ? createPortal(
            <TipButton
              id="fsInc"
              className="sb-item sb-fs-btn"
              ariaLabel="增大正文字号"
              tip="增大字号"
              disabled={!snap.canInc}
              onClick={() => setFs(currentFs() + FS_STEP)}
            >
              A+
            </TipButton>,
            incT,
          )
        : null}
    </>
  );
}

/** 设置 → 主题：ToggleGroup 互斥单选（aria-pressed 由原语代管，不再手写）。
 * inline：F12 起设置面板本体在 SettingsDialog 里（无 .rd-slot 占位）→ 直接原地渲染。 */
function ThemeGridSlot({ inline = false }: { inline?: boolean }) {
  const target = inline ? null : slot('slotThemeGrid');
  const theme = useSyncExternalStore(subscribeTheme, getTheme);
  const grid = (
    <ToggleGroup
      id="themeGrid"
      className="theme-grid"
      aria-label="主题"
      value={[theme]}
      onValueChange={(next) => {
        const pick = next[0];
        if (pick) setTheme(pick);
      }}
    >
      {THEME_LIST.map((t) => (
        <Toggle key={t.id} value={t.id} className="theme-card" data-theme-opt={t.id}>
          <span className="tc-swatch" aria-hidden="true">
            {THEME_SWATCH[t.id]!.map((c) => (
              <i key={c} style={{ background: c }} />
            ))}
          </span>
          <span className="tc-name">{t.name}</span>
          <span className="tc-desc">{t.desc}</span>
        </Toggle>
      ))}
    </ToggleGroup>
  );
  if (target) return createPortal(grid, target);
  return inline ? grid : null;
}

const OPT_ROWS: ReadonlyArray<{ key: ExportOptKey; title: string; desc: string }> = [
  {
    key: 'indent',
    title: '首行缩进 2 字符',
    desc: '导出时每段开头直接写入两个全角空格；连按 Enter 留下的空段（没有字的段）导出时忽略',
  },
  { key: 'blank', title: '段与段之间空一行', desc: '导出文本里两段之间多留一个空行' },
  { key: 'skipEmpty', title: '忽略空段', desc: '连按 Enter 留下的空段导出时跳过；关掉则写成空行' },
];

/** 设置 → 导出排版：3 个 SwitchRow（`.ui-switch`，只开关本体可点；无障碍名走 aria-label 原样）。
 * inline：F12 起设置面板本体在 SettingsDialog 里（无 .rd-slot 占位）→ 直接原地渲染。 */
function SettingsOptsSlot({ inline = false }: { inline?: boolean }) {
  const target = inline ? null : slot('slotSettingsOpts');
  const snap = useSyncExternalStore(subscribeOpts, getOptsSnapshot);
  const opts = parseOptsSnapshot(snap);
  const rows = (
    <>
      {OPT_ROWS.map((row) => (
        <SwitchRow
          key={row.key}
          title={row.title}
          desc={row.desc}
          ariaLabel={row.title}
          checked={opts[row.key]}
          onCheckedChange={(v) => setExportOpt(row.key, v)}
        />
      ))}
    </>
  );
  if (target) return createPortal(rows, target);
  return inline ? rows : null;
}

export function SettingsIsland() {
  return (
    <Tooltip.Provider delay={TOOLTIP_DELAY_MS}>
      <ThemeBtnSlot />
      <SbThemeSlot />
      <FsSlots />
      <ThemeGridSlot />
      <SettingsOptsSlot />
    </Tooltip.Provider>
  );
}

/** F12：设置面板（SettingsDialog）内联渲染主题卡与导出排版开关（无 .rd-slot 占位时原地渲染）。 */
export function ThemeGridInline() {
  return <ThemeGridSlot inline />;
}
export function SettingsOptsInline() {
  return <SettingsOptsSlot inline />;
}

/** app.js 启动时调一次；容器缺失退化 no-op。 */
export function mountSettings(container: HTMLElement | null): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<SettingsIsland />);
  return root;
}