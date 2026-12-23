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
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SwitchRow, Toggle, ToggleGroup, TOOLTIP_DELAY_MS, Tooltip } from '../../kit/react';
import { getTheme, setTheme, subscribeTheme, THEME_LIST, THEME_SWATCH, themeInfo, toggleTheme } from './theme-store';
import { currentFs, FS_STEP, getFsSnapshot, resetFs, setFs, subscribeFs } from './font-size';
import { getOptsSnapshot, parseOptsSnapshot, setExportOpt, subscribeOpts, type ExportOptKey } from './opts-bridge';

/** portal 落点 id（index.html 里的占位节点；app.js 不再碰这些节点）。 */
export const SLOT_IDS = {
  themeBtn: 'slotThemeBtn',
  sbTheme: 'slotSbTheme',
  fsDec: 'slotFsDec',
  fsVal: 'slotFsVal',
  fsInc: 'slotFsInc',
  themeGrid: 'slotThemeGrid',
  settingsOpts: 'slotSettingsOpts',
} as const;

function slot(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

/** `hover:hover` 门控：手机（无 hover）不渲染 tooltip（原语 hover 只认 mouse，见 kit/Tooltip 注释）。 */
function useHoverCapable(): boolean {
  const read = (): boolean =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(hover: hover)').matches
      : true;
  const [ok, setOk] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mql = window.matchMedia('(hover: hover)');
    const on = (): void => setOk(mql.matches);
    mql.addEventListener?.('change', on);
    return () => mql.removeEventListener?.('change', on);
  }, []);
  return ok;
}

interface TipButtonProps {
  id: string;
  className: string;
  /** 给则写 aria-label；不给则无障碍名来自按钮文字（如 sbTheme 的「石墨靛」，与旧实现一致）。 */
  ariaLabel?: string;
  tip: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}

/** tooltip 内容节点的 id：触发器 aria-describedby 指向它（旧原生 title 的描述语义，换成显式 ARIA 关联）。 */
function tipId(id: string): string {
  return `${id}-tip`;
}

/**
 * 一个标准 Tooltip 触发器：Root > Trigger(真按钮) + Portal > Positioner > Popup。
 * 触发器本体就是那个按钮（id/class/aria-label/disabled 全照原样），不额外包壳。
 * `hover:hover` 不成立时退化成裸按钮（不挂 Tooltip —— 手机不出现）。
 *
 * ⚠ 两处原语不给、由本组件补的等价物（实测 Base UI 1.10.0）：
 *  1) `Tooltip.Trigger` 的 `disabled` prop **只关 tooltip 交互、不给 button 加 disabled 属性**
 *     （TooltipTrigger.mjs 里 `disabled` 只进 `useHoverTriggerInteraction`/`data-*`）→
 *     要经 `render` prop 把真 `<button disabled>` 传下去，否则字号上下限按钮还能点（能力回退）。
 *  2) 原语 Tooltip 不给 trigger 写 `aria-describedby`、popup 也不带 `role="tooltip"`/id
 *     （Base UI 口径：tooltip 只作视觉补充，无障碍名走 trigger 的 aria-label）→
 *     我们补上 `aria-describedby={tipId(id)}` + popup `id={tipId(id)} role="tooltip"`，
 *     把旧原生 `title` 的描述语义保住（title 删了不能连描述也没了）。
 */
function TipButton({ id, className, ariaLabel, tip, disabled, onClick, children }: TipButtonProps) {
  const hoverCapable = useHoverCapable();
  const [open, setOpen] = useState(false);
  if (!hoverCapable) {
    return (
      <button type="button" id={id} className={className} aria-label={ariaLabel} disabled={disabled} onClick={onClick}>
        {children}
      </button>
    );
  }
  /* 注：render 传的就是那个真 <button>（原语默认元素也是 button，这里只是把 disabled 落到 DOM 上），
   * 不额外包壳 —— id/class/aria-label/aria-describedby 都在真按钮上。
   * aria-describedby 只在 popup 真的在 DOM 里时才挂（不悬空引用；popup 关闭即卸载）。 */
  return (
    <Tooltip.Root onOpenChange={setOpen}>
      <Tooltip.Trigger
        id={id}
        className={className}
        aria-label={ariaLabel}
        aria-describedby={open ? tipId(id) : undefined}
        onClick={onClick}
        closeOnClick
        render={<button type="button" disabled={disabled} />}
      >
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner side="top" sideOffset={6}>
          <Tooltip.Popup id={tipId(id)} role="tooltip">
            {tip}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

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

/** 设置 → 主题：ToggleGroup 互斥单选（aria-pressed 由原语代管，不再手写）。 */
function ThemeGridSlot() {
  const target = slot(SLOT_IDS.themeGrid);
  const theme = useSyncExternalStore(subscribeTheme, getTheme);
  if (!target) return null;
  return createPortal(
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
    </ToggleGroup>,
    target,
  );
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

/** 设置 → 导出排版：3 个 SwitchRow（`.ui-switch`，只开关本体可点；无障碍名走 aria-label 原样）。 */
function SettingsOptsSlot() {
  const target = slot(SLOT_IDS.settingsOpts);
  const snap = useSyncExternalStore(subscribeOpts, getOptsSnapshot);
  const opts = parseOptsSnapshot(snap);
  if (!target) return null;
  return createPortal(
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
    </>,
    target,
  );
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

/** app.js 启动时调一次；容器缺失退化 no-op。 */
export function mountSettings(container: HTMLElement | null): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  root.render(<SettingsIsland />);
  return root;
}