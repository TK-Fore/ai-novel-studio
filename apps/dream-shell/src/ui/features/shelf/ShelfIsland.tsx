/**
 * F9 书架岛（#1 书架卡片 / #11 卡片菜单 + 作品切换菜单 / #17 空态 / #10 tooltip 7 触发器）。
 *
 * 挂载：index.html 的 `#reactShelf`（在 `.shelf-inner` 内，display:contents）—— app.js 启动时 mountShelf 一次。
 *  - 书架主体（空态 / `#shelfGrid` / `#shelfList`）直接渲染在挂载点内；
 *  - 顶栏与两条状态条上的 F9 触发器/动态文字用 createPortal 落回 `.rd-slot` 占位
 *    （#slotProtoChip / #slotBtnShelf / #slotBookPickName / #slotShelfCount / #slotBtnShelfTrash /
 *      #slotShelfStats / #slotShelfSaved / #slotShelfTrashMeta / #slotSbVersion / #slotSbUpdate /
 *      #slotStatSaved / #slotSbExport / #slotSbProto），DOM 位置/id/class 照旧 → 布局与媒体查询不变。
 * 真源仍在 app.js：books / shelfSort / shelfView / currentBookId / shelfTrash / 更新状态 / 导出选项；
 * 点击经 actions 回注 app.js，app.js 改真源后再推 shelf-store 快照。
 *
 * 菜单（#cardMenu / #pickerMenu）口径同 #6（XMoreIsland）：
 *  - HostedMenu 受控（host.store），HostedMenu id="cardMenu" / "picker"，layer 由 app.js 注册为守卫层
 *    （createReactMenuHost(layerStack)，prio 105 / 104，不占浏览器历史）；
 *  - 锚定：Menu.Positioner 的 anchor getter（卡片 ⋯ 按钮 / #btnBookPick）；modal={false}；
 *  - Esc：escClosable={false} → 否决原语关闭且不吞事件，document 的 layerStack.closeTop() 唯一权威；
 *  - 点外 / 点条目：原语 closeOnPressOutside / closeOnClick 关；
 *  - #pickerMenu 由旧 listbox 改 Menu：Menu.RadioGroup + Menu.RadioItem（aria-checked 原语给），
 *    仍保留「书架…（看全部作品）」（#pickerMore）出口。
 */

import { createPortal, flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import {
  useRef,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { EmptyState, HostedMenu, Menu, TipButton, TipSpan, TOOLTIP_DELAY_MS, Tooltip, type ReactMenuHost } from '../../kit/react';
import { coverVars } from './cover';
import { useShelf } from './shelf-store';
import { useStore } from '../../store';

export type ShelfBookOp = 'rename' | 'pin' | 'delete';

export interface ShelfActions {
  /** 顶栏书架按钮：当前在书架层 → 回编辑器，否则进书架层（旧 btnShelf click）。 */
  toggleShelf(): void;
  /** 打开某本书（卡片点击 / 列表行 / picker 选中）。 */
  openBook(id: string): void;
  /** 新建作品（旧 askNewBook）。 */
  newBook(): void;
  /** 打开书架回收站（旧 openShelfTrashDlg）。 */
  openShelfTrash(): void;
  /** 检查更新（sbVersion / sbUpdate 点击）。 */
  checkUpdate(): void;
  /** 打开导出弹层（sbExport 点击）。 */
  openExport(): void;
  /** 卡片 ⋯：打开卡片菜单（id = 对应书）。 */
  cardMenuOpen(id: string): void;
  /** 卡片 ⋯ 再点一次（已开时）：只关不重开。 */
  cardMenuClose(): void;
  /** 卡片菜单项点击（关菜单后 doBookOp）。 */
  cardMenuPick(op: ShelfBookOp, id: string): void;
  /** 列表行 ⋯ 操作按钮（✎ / ★☆ / ✕）→ 直接 doBookOp。 */
  bookOp(op: ShelfBookOp, id: string): void;
  /** picker 选中另一本书（关菜单后 openBook）。 */
  pickBook(id: string): void;
  /** picker 底部出口：关菜单后去书架层。 */
  pickerMore(): void;
}

function slot(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

const SHELF_ICON = (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="5" height="16" rx="1" />
    <rect x="9.5" y="4" width="5" height="16" rx="1" />
    <path d="M16.5 5.2l4 1-3.2 12.6-4-1z" />
  </svg>
);

const TRASH_ICON = (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="ic-t">
    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
    <path d="M10 11v5M14 11v5" />
  </svg>
);

export function ShelfIsland({
  host,
  actions,
  pickerToggle,
  pickerMark,
}: {
  host: ReactMenuHost;
  actions: ShelfActions;
  /** F11：顶栏作品按钮 #btnBookPick（#10 tooltip 最后一个触发器）—— 挂到 #reactShelf 内 portal 到 #slotBookPick。
   *  pickerToggle = 点击开合（app.js 旧 pointerdown/click 逻辑搬来）；aria-expanded 订 host.store 的 picker 开合。 */
  pickerToggle?: () => void;
  pickerMark?: () => void;
}) {
  const pickOpen = useStore(host.store, (s) => s.open.picker === true);
  const cards = useShelf((s) => s.cards);
  const picker = useShelf((s) => s.picker);
  const empty = useShelf((s) => s.empty);
  const curName = useShelf((s) => s.curName);
  const curBookId = useShelf((s) => s.curBookId);
  const countText = useShelf((s) => s.countText);
  const shelfView = useShelf((s) => s.shelfView);
  const trashCount = useShelf((s) => s.trashCount);
  const statsText = useShelf((s) => s.statsText);
  const trashMeta = useShelf((s) => s.trashMeta);
  const exportText = useShelf((s) => s.exportText);
  const versionText = useShelf((s) => s.versionText);
  const dotNew = useShelf((s) => s.dotNew);
  const statusText = useShelf((s) => s.statusText);
  const statusTitle = useShelf((s) => s.statusTitle);
  const statusBusy = useShelf((s) => s.statusBusy);
  const cardMenuBookId = useShelf((s) => s.cardMenuBookId);
  const cardMenuPinned = useShelf((s) => s.cardMenuPinned);

  /* 卡片菜单锚点：被点 .more 按钮（Positioner anchor） */
  const cardAnchorRef = useRef<HTMLElement | null>(null);
  const moreDownRef = useRef<'toggle' | 'open' | null>(null);
  const firstCardItemRef = useRef<HTMLDivElement>(null);
  const firstPickerRef = useRef<HTMLElement>(null);
  const pickerMoreRef = useRef<HTMLDivElement>(null);

  const onMorePointerDown = (e: ReactPointerEvent<HTMLButtonElement>): void => {
    moreDownRef.current = cardMenuBookId !== null && cardAnchorRef.current === e.currentTarget ? 'toggle' : 'open';
  };
  const onMoreClick = (e: ReactMouseEvent<HTMLButtonElement>, id: string): void => {
    e.stopPropagation();
    const mode = moreDownRef.current;
    moreDownRef.current = null;
    if (mode === 'toggle') {
      actions.cardMenuClose();
      return;
    }
    cardAnchorRef.current = e.currentTarget;
    actions.cardMenuOpen(id);
  };

  const protoSlot = slot('slotProtoChip');
  const shelfBtnSlot = slot('slotBtnShelf');
  const bookPickSlot = slot('slotBookPick');
  const shelfCountSlot = slot('slotShelfCount');
  const trashBtnSlot = slot('slotBtnShelfTrash');
  const statsSlot = slot('slotShelfStats');
  const savedSlot = slot('slotShelfSaved');
  const trashMetaSlot = slot('slotShelfTrashMeta');
  const versionSlot = slot('slotSbVersion');
  const updateSlot = slot('slotSbUpdate');
  const statSavedSlot = slot('slotStatSaved');
  const exportSlot = slot('slotSbExport');
  const sbProtoSlot = slot('slotSbProto');

  return (
    <Tooltip.Provider delay={TOOLTIP_DELAY_MS}>
      {/* ---------- 顶栏 ---------- */}
      {protoSlot
        ? createPortal(
            <TipSpan id="protoChip" className="proto-chip" tip="v0.1 初版">
              v0.1
            </TipSpan>,
            protoSlot,
          )
        : null}
      {shelfBtnSlot
        ? createPortal(
            <TipButton
              id="btnShelf"
              className="shelf-btn"
              ariaLabel="书架"
              tip="返回书架（看全部作品）"
              onClick={() => actions.toggleShelf()}
            >
              {SHELF_ICON}
              <span className="lbl">书架</span>
            </TipButton>,
            shelfBtnSlot,
          )
        : null}
      {bookPickSlot
        ? createPortal(
            <TipButton
              id="btnBookPick"
              className="book-pick"
              aria-haspopup="menu"
              aria-expanded={pickOpen ? 'true' : 'false'}
              tip="切换作品（也可直接去书架）"
              onPointerDown={() => {
                if (pickerMark) pickerMark();
              }}
              onClick={() => {
                if (pickerToggle) pickerToggle();
              }}
            >
              <span className="nm" id="bookPickName">
                {curName}
              </span>
              <span className="caret" aria-hidden="true">
                ▾
              </span>
            </TipButton>,
            bookPickSlot,
          )
        : null}

      {/* ---------- 书架工具栏 ---------- */}
      {shelfCountSlot ? createPortal(<strong id="shelfCount">{countText}</strong>, shelfCountSlot) : null}
      {trashBtnSlot
        ? createPortal(
            <TipButton
              id="btnShelfTrash"
              className="shelf-trash"
              aria-haspopup="dialog"
              tip="回收站：已删除的作品可恢复"
              onClick={() => actions.openShelfTrash()}
            >
              {TRASH_ICON}
              回收站
              <span className={'trash-badge' + (trashCount > 0 ? ' is-on' : '')} id="shelfTrashCount">
                {String(trashCount)}
              </span>
            </TipButton>,
            trashBtnSlot,
          )
        : null}

      {/* ---------- 书架状态条 ---------- */}
      {statsSlot ? createPortal(<span className="sb-item" id="sbShelfStats">{statsText}</span>, statsSlot) : null}
      {savedSlot
        ? createPortal(
            <TipSpan id="shelfSaved" className="sb-item sb-saved" tip="所有作品自动保存在本机">
              <i className="sb-dot" />
              已自动保存
            </TipSpan>,
            savedSlot,
          )
        : null}
      {trashMetaSlot ? createPortal(<span className="sb-item" id="sbShelfTrashMeta">{trashMeta}</span>, trashMetaSlot) : null}
      {versionSlot
        ? createPortal(
            <TipButton id="sbVersion" className="sb-item" tip={statusTitle} onClick={() => actions.checkUpdate()}>
              <i className={'ver-dot' + (dotNew ? ' is-new' : '')} id="verDot" />
              <span id="verText">{versionText}</span>
            </TipButton>,
            versionSlot,
          )
        : null}
      {updateSlot
        ? createPortal(
            <TipButton
              id="sbUpdate"
              className={'sb-item' + (statusBusy ? ' is-busy' : '')}
              tip={statusTitle}
              onClick={() => actions.checkUpdate()}
            >
              <span id="sbUpdateText">{statusText}</span>
            </TipButton>,
            updateSlot,
          )
        : null}

      {/* ---------- 编辑器状态条（F9 归属部分） ---------- */}
      {statSavedSlot
        ? createPortal(
            <TipSpan
              id="statSaved"
              className="sb-item sb-saved"
              tip="作品与设置自动保存在本机浏览器（localStorage），不联网、不上传"
            >
              <i className="sb-dot" />
              已自动保存
            </TipSpan>,
            statSavedSlot,
          )
        : null}
      {exportSlot
        ? createPortal(
            <TipButton
              id="sbExport"
              className="sb-item"
              tip="导出格式与排版设置（⌘E）"
              onClick={() => actions.openExport()}
            >
              {exportText}
            </TipButton>,
            exportSlot,
          )
        : null}
      {sbProtoSlot
        ? createPortal(
            <TipSpan id="sbProto" className="sb-item sb-proto" tip="v0.1 初版">
              v0.1
            </TipSpan>,
            sbProtoSlot,
          )
        : null}

      {/* ---------- 书架主体（#reactShelf 在 .shelf-inner 内，直接拼在挂载点里） ---------- */}
      {empty ? (
        <EmptyState
          className="shelf-empty"
          title="书架还空着"
          desc="写下第一本作品的第一章。所有内容都存在本机，随时回来续写。"
        >
          <button type="button" className="shelf-new" id="btnNewBookEmpty" onClick={() => actions.newBook()}>
            新建第一本作品
          </button>
        </EmptyState>
      ) : null}

      <div className="shelf-grid" id="shelfGrid" hidden={empty || shelfView !== 'grid'}>
        {cards.map((card) => (
          <article
            key={card.id}
            className={'book' + (card.pinned ? ' pinned' : '')}
            style={coverVars(card.id) as CSSProperties}
            data-book-id={card.id}
          >
            <button type="button" className="hit" aria-label={'打开《' + card.name + '》'} onClick={() => actions.openBook(card.id)} />
            <div className="cv">
              <i className="spine" />
              <i className="curve" />
              <i className="hi" />
              <i className="paper" />
              <i className="ribbon" />
              <div className="wm" aria-hidden="true">
                {card.initial}
              </div>
              <div className="rule" />
              <div className="ct">{card.name}</div>
              <button
                type="button"
                className="more"
                aria-label={'《' + card.name + '》的更多操作'}
                aria-haspopup="menu"
                onPointerDown={onMorePointerDown}
                onClick={(e) => onMoreClick(e, card.id)}
              >
                ⋯
              </button>
            </div>
            <div className="meta">
              <div className="t">{card.name}</div>
              <div className="ch">{card.chLabel}</div>
              <div className="sub">
                <span>{card.wordsText}</span>
                <i className="dotsep" />
                <span>{card.timeText}</span>
              </div>
            </div>
          </article>
        ))}
      </div>

      <div className="shelf-list" id="shelfList" hidden={empty || shelfView !== 'list'}>
        {cards.map((card) => (
          <div
            key={card.id}
            className={'list-row' + (card.pinned ? ' pinned' : '')}
            style={coverVars(card.id) as CSSProperties}
            tabIndex={0}
            role="button"
            aria-label={'打开《' + card.name + '》'}
            data-book-id={card.id}
            onClick={(e: ReactMouseEvent<HTMLDivElement>) => {
              if (!(e.target as HTMLElement).closest('.list-ops')) actions.openBook(card.id);
            }}
            onKeyDown={(e: ReactKeyboardEvent<HTMLDivElement>) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                actions.openBook(card.id);
              }
            }}
          >
            <i className="list-swatch" />
            <div className="list-info">
              <div className="list-title">{card.name}</div>
              <div className="list-sub">{card.listSub}</div>
            </div>
            <div className="list-ops">
              <button
                type="button"
                className="icon-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.bookOp('rename', card.id);
                }}
              >
                ✎
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.bookOp('pin', card.id);
                }}
              >
                {card.pinned ? '★' : '☆'}
              </button>
              <button
                type="button"
                className="icon-btn is-danger"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.bookOp('delete', card.id);
                }}
              >
                ✕
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* ---------- #11 卡片菜单（Base UI Menu，HostedMenu 受控；layer:'cardMenu'） ---------- */}
      <HostedMenu host={host} id="cardMenu" modal={false} escClosable={false}>
        <Menu.Portal>
          <Menu.Positioner
            className="card-menu-positioner"
            anchor={() => cardAnchorRef.current}
            side="bottom"
            align="start"
            sideOffset={6}
          >
            <Menu.Popup className="card-menu" aria-label="作品操作" finalFocus={false} initialFocus={firstCardItemRef}>
              <Menu.Item
                ref={firstCardItemRef}
                className="card-menu-item"
                data-act="rename"
                onClick={() => actions.cardMenuPick('rename', cardMenuBookId ?? '')}
              >
                ✎ 重命名
              </Menu.Item>
              <Menu.Item
                className="card-menu-item"
                data-act="pin"
                id="cardMenuPin"
                onClick={() => actions.cardMenuPick('pin', cardMenuBookId ?? '')}
              >
                {cardMenuPinned ? '☆ 取消置顶' : '☆ 固定置顶'}
              </Menu.Item>
              <Menu.Item
                className="card-menu-item is-danger"
                data-act="delete"
                onClick={() => actions.cardMenuPick('delete', cardMenuBookId ?? '')}
              >
                ✕ 删除
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </HostedMenu>

      {/* ---------- #11 作品切换菜单（由旧 listbox 改 Base UI Menu；layer:'picker'） ---------- */}
      <HostedMenu host={host} id="picker" modal={false} escClosable={false}>
        <Menu.Portal>
          <Menu.Positioner
            className="picker-positioner"
            anchor={() => document.getElementById('btnBookPick')}
            side="bottom"
            align="start"
            sideOffset={6}
          >
            <Menu.Popup
              className="picker"
              aria-label="作品列表"
              finalFocus={false}
              initialFocus={() => firstPickerRef.current ?? pickerMoreRef.current}
            >
              <div className="picker-list">
                {picker.length === 0 ? (
                  <div className="picker-empty">书架还是空的</div>
                ) : (
                  <Menu.RadioGroup
                    value={curBookId}
                    onValueChange={(value) => {
                      if (typeof value === 'string') actions.pickBook(value);
                    }}
                  >
                    {picker.map((it, i) => {
                      const isCur = it.id === curBookId;
                      return (
                        <Menu.RadioItem
                          key={it.id}
                          value={it.id}
                          data-book-id={it.id}
                          ref={
                            i === 0
                              ? (el) => {
                                  firstPickerRef.current = el;
                                }
                              : undefined
                          }
                          className={'ui-menu-item picker-item' + (isCur ? ' is-cur' : '')}
                        >
                          <div className="pi-name">
                            {it.name}
                            {isCur ? <span className="pi-cur">当前</span> : null}
                          </div>
                          <div className="pi-meta">{it.meta}</div>
                        </Menu.RadioItem>
                      );
                    })}
                  </Menu.RadioGroup>
                )}
              </div>
              <div className="picker-foot">
                <Menu.Item
                  ref={pickerMoreRef}
                  id="pickerMore"
                  className="picker-more"
                  onClick={() => actions.pickerMore()}
                >
                  书架…（看全部作品）
                </Menu.Item>
              </div>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </HostedMenu>
    </Tooltip.Provider>
  );
}

/** app.js 启动时调一次（flushSync）；容器缺失退化 no-op。 */
export function mountShelf(
  container: HTMLElement | null,
  deps: { host: ReactMenuHost; actions: ShelfActions; pickerToggle?: () => void; pickerMark?: () => void },
): Root | null {
  if (!container) return null;
  const root = createRoot(container);
  flushSync(() =>
    root.render(
      <ShelfIsland
        host={deps.host}
        actions={deps.actions}
        pickerToggle={deps.pickerToggle}
        pickerMark={deps.pickerMark}
      />,
    ),
  );
  return root;
}
