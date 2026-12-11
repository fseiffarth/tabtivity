import { DotIcon } from "../common/icons/Icon";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { UntestedTag } from "../common/UntestedTag";
import { MenuShortcut } from "../common/MenuShortcut";
import type { ChordDescriptor, ShortcutAction } from "../../lib/shortcuts/shortcuts";
import { isUntested, type UntestedId } from "../../lib/untested";
import { useT } from "../../lib/i18n";
import { WarningIcon } from "../common/icons/Icon";

/** One pickable row in the add-tab menu. */
export interface AddMenuEntry {
  /** React key — unique within the entry's group. */
  key: string;
  label: string;
  /** Dot glyph in front of the label (defaults to a drawn dot). A shared line icon
   *  where the glyph would be an emoji-capable symbol (☁ ⚠): a font fallback
   *  hands those to the colour-emoji font, which ignores `color`. */
  dot?: ReactNode;
  /** Dot color (a TAB_ACCENT value or any CSS color). */
  color: string;
  disabled?: boolean;
  /** The pill's id in the untested register (`lib/untested`): renders the
   *  shared `<UntestedTag />` after the label (and gives the button the
   *  `untested` class, so label and tag lay out in a row). A menu entry cannot
   *  carry a ReactNode label — the search box filters on `label` as a string — so
   *  the tag is an id here rather than markup at the call site. */
  untested?: UntestedId;
  /** A sentence about a risk in picking this entry, shown as a `⚠` after the
   *  label with the sentence as its tooltip. A caution, never a block: the row
   *  stays pickable, which is the difference between this and `disabled`. Like
   *  `untested` it is a flag rather than markup, for that field's reason — the
   *  search box filters on `label` as a string, so a label cannot be a node. */
  caution?: string;
  /** The row's keyboard twin, shown muted at the row's end (`MenuShortcut`). */
  shortcut?: ShortcutAction | ChordDescriptor;
  /** A short fact shown muted at the row's end, as a shortcut is (a local
   *  model's tested speed). Not searched: the label alone is. */
  meta?: string;
  /** A fly-out list opened by this row rather than an immediate tab choice.
   *  An open fly-out follows this list as it changes (rows read on opening
   *  fill in; a runtime group's agents). */
  moreEntries?: AddMenuEntry[];
  /** The fly-out's heading (defaults to the row's label). */
  moreTitle?: string;
  /** Called when this row's `moreEntries` fly-out opens: read what it lists. */
  onOpenMore?: () => void;
  /** On a fly-out entry: a sentence under the row, always shown — why a
   *  disabled row is withheld (a runtime group's agent that cannot drive the
   *  model). */
  note?: string;
  /** Where else this row can start: a ▾ button at the row's right end opens
   *  these as a fly-out (a remote project's machines for an agent row), while
   *  the row itself keeps its one-click default. */
  machineEntries?: AddMenuEntry[];
  /** The ▾ button's tooltip and the machine fly-out's heading. */
  machineTitle?: string;
  /** On an entry of a `machineEntries` list: a typed search also lists this
   *  entry on its own (flat, in its row's group), matched on its full `label`
   *  ("Claude in api") — a box member is found by typing its name without
   *  opening the ▾. Off for a remote project's machine names ("Local"). */
  searchable?: boolean;
  /** On a fly-out entry: picking it changes the menu rather than opening a tab
   *  (the local-model group's model list), so the "+" menu stays open and only
   *  the fly-out closes, focus back on its row. */
  keepsMenu?: boolean;
  onPick: () => void;
}

/** The line above the search box naming where a plain pick starts (a box's
 *  "New tab in api"): a mark in the member's (round) or box's (square) colour. */
export interface AddMenuHeading {
  text: string;
  color: string;
  /** The whole box rather than one member: a rounded square, not a dot. */
  box?: boolean;
  untested?: UntestedId;
}

/** A fly-out beside the menu: its heading, rows and the control it hangs off. */
interface Flyout {
  label: string;
  entries: AddMenuEntry[];
  anchor: DOMRect;
  trigger: HTMLButtonElement;
  /** `<group id>/<row key>` of the row it opened from: its rows are read from
   *  that row's current `moreEntries` at each render. */
  source?: string;
}

function escapeFlyout(e: KeyboardEvent<HTMLDivElement>, flyout: Flyout, close: () => void) {
  if (e.key !== "Escape") return;
  e.preventDefault();
  e.stopPropagation();
  close();
  flyout.trigger.focus();
}

/** Place a fly-out against its anchor, flipping to the left when there is no
 *  room on the right, and clamped into the window vertically. */
function flyoutPos(anchor: DOMRect, el: HTMLElement): { left: number; top: number } {
  const rect = el.getBoundingClientRect();
  const margin = 8;
  let left = anchor.right + 4;
  if (left + rect.width > window.innerWidth - margin) {
    left = Math.max(margin, anchor.left - 4 - rect.width);
  }
  const top = Math.max(margin, Math.min(anchor.top, window.innerHeight - margin - rect.height));
  return { left, top };
}

/** How long the pointer rests on a row with machines before its list opens,
 *  and how long a hover-opened list outlives the pointer leaving it. */
const HOVER_OPEN_MS = 150;
const HOVER_CLOSE_MS = 250;

/** One labelled section of the add-tab menu. */
export interface AddMenuGroup {
  label: string;
  /** Unique key of the group when two may share a label (two runtimes of one
   *  kind); defaults to `label`. */
  id?: string;
  /** The untested register id of a pill after the group's title. */
  untested?: UntestedId;
  entries: AddMenuEntry[];
  /** Entries shown while the search box is empty. A query always searches the
   *  full `entries` list, which lets a dense section keep only its quick picks
   *  in the compact menu without making the rest unreachable. */
  compactEntries?: AddMenuEntry[];
  /** Label for an idle-only disclosure row that opens the unlisted entries in a
   *  neighbouring fly-out, leaving this compact menu unchanged. */
  moreLabel?: string;
  /** Non-pickable explainer rendered when the group has no entries (only while
   *  the search box is empty — a hint is not a search result). */
  hint?: string;
  /** Show `hint` under the entries too: the group's rows are none of them tab
   *  choices (the local-model group's lone "Model: …" row). */
  hintBeside?: boolean;
  /** The untested pill on the group's label (its id in `lib/untested`). */
  untested?: UntestedId;
}

/** A group's key: its `id`, else its label. */
const groupId = (g: Pick<AddMenuGroup, "id" | "label">) => g.id ?? g.label;

/** One row of a fly-out: no cursor of its own, a click picks it. */
function flyoutRow(e: AddMenuEntry, onPick: () => void = e.onPick) {
  const row = (
    <button
      key={e.key}
      className={`tab-new-menu-item${isUntested(e.untested) ? " untested" : ""}`}
      disabled={e.disabled}
      title={e.note}
      onClick={onPick}
    >
      <span className="tab-new-menu-dot" style={{ color: e.color }}>
        {e.dot ?? <DotIcon />}
      </span>
      {e.label}
      {e.caution && (
        <span className="tab-new-menu-caution" title={e.caution} aria-label={e.caution}>
          <WarningIcon />
        </span>
      )}
      {e.untested && <UntestedTag id={e.untested} />}
      {e.meta && <span className="menu-shortcut">{e.meta}</span>}
    </button>
  );
  return e.note ? withNote(e, row) : row;
}

/** A row and its `note` line under it (the "Open with" fly-out's shape). */
function withNote(e: AddMenuEntry, row: ReactNode) {
  return (
    <Fragment key={e.key}>
      {row}
      <div className="tab-new-menu-hint">{e.note}</div>
    </Fragment>
  );
}

/**
 * The searchable body of the "+" add-tab menu, shared by the main-window
 * `TabBar` and the detached popout's `NewTabMenu` so both filter identically.
 * The search box is auto-focused, so "click + and type" filters immediately;
 * a query narrows entries by label (a group-label match keeps its whole
 * group, so "files" surfaces both file panes), and Escape clears the query
 * before it closes the menu.
 *
 * ↑/↓ walk the results and Enter picks the highlighted one. There is exactly
 * ONE cursor, and the pointer moves it too: the keyboard highlight and the
 * hover highlight are the same row, so arrowing after a hover continues from
 * where the pointer left off instead of from a second, invisible position.
 * That is also why the pointer half is bound to `pointermove` and not
 * `pointerenter` — a keyboard move that scrolls a row under a *stationary*
 * pointer fires enter events, which would drag the cursor back and make ↓
 * appear to stick.
 */
export function AddTabMenuList({ groups, heading }: { groups: AddMenuGroup[]; heading?: AddMenuHeading }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [moreMenu, setMoreMenu] = useState<Flyout | null>(null);
  const [morePos, setMorePos] = useState<{ left: number; top: number } | null>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreTriggerRefs = useRef(new Map<string, HTMLButtonElement>());
  // A row's machine list (its ▾): a fly-out of its own, so one opened from a
  // row inside "More agents…" leaves that list standing beside it. `hover`:
  // the pointer resting on the row opened it, so it leaves focus in the
  // search box and closes again when the pointer moves off both.
  const [machineMenu, setMachineMenu] = useState<(Flyout & { key: string; hover?: boolean }) | null>(null);
  const [machinePos, setMachinePos] = useState<{ left: number; top: number } | null>(null);
  const machineMenuRef = useRef<HTMLDivElement>(null);
  const caretRefs = useRef(new Map<string, HTMLButtonElement>());
  // One pending hover open/close at a time: the delay lets a pointer sweep
  // across rows (or cut diagonally into the fly-out) without the list
  // flickering between agents.
  const hoverTimer = useRef<number | undefined>(undefined);
  const clearHover = () => window.clearTimeout(hoverTimer.current);
  useEffect(() => clearHover, []);
  const q = query.trim().toLowerCase();

  // Fly-out triggers are keyed `<group>/<row key>`: a group can hold more than
  // one (Agents has "More agents…" and "Cloud session").
  const openMoreMenu = (
    label: string,
    entries: AddMenuEntry[],
    anchor?: HTMLButtonElement | null,
    from?: { group: AddMenuGroup; entry: AddMenuEntry },
  ) => {
    if (!anchor) return;
    clearHover();
    setMorePos(null);
    setMachineMenu(null);
    setMoreMenu({
      label,
      entries,
      anchor: anchor.getBoundingClientRect(),
      trigger: anchor,
      source: from ? `${groupId(from.group)}/${from.entry.key}` : undefined,
    });
    from?.entry.onOpenMore?.();
  };
  // An open fly-out's rows: its row's current `moreEntries`, so rows read on
  // opening fill in under it; the list it opened with once that row is gone.
  const moreRows = (flyout: Flyout): AddMenuEntry[] => {
    if (!flyout.source) return flyout.entries;
    for (const g of groups) {
      for (const e of [...g.entries, ...(g.compactEntries ?? [])]) {
        if (`${groupId(g)}/${e.key}` === flyout.source && e.moreEntries) return e.moreEntries;
      }
    }
    return flyout.entries;
  };
  const openMachineMenu = (entry: AddMenuEntry, anchor?: HTMLButtonElement | null, hover = false) => {
    clearHover();
    if (!anchor || !entry.machineEntries) return;
    // The flyouts are DOM siblings. More is the parent only when its own
    // caret opened this picker.
    if (!hover && !moreMenuRef.current?.contains(anchor)) setMoreMenu(null);
    setMachinePos(null);
    setMachineMenu({
      key: entry.key,
      label: entry.machineTitle ?? entry.label,
      entries: entry.machineEntries,
      anchor: anchor.getBoundingClientRect(),
      trigger: anchor,
      hover,
    });
  };
  // Resting on a row with machines opens its list; leaving it (for anything
  // but the list) closes a list the hover opened. A clicked list stays.
  const hoverMachines = (entry: AddMenuEntry) => {
    clearHover();
    if (entry.disabled || machineMenu?.key === entry.key) return;
    hoverTimer.current = window.setTimeout(
      () => openMachineMenu(entry, caretRefs.current.get(entry.key), true),
      HOVER_OPEN_MS,
    );
  };
  const leaveMachines = () => {
    clearHover();
    if (!machineMenu?.hover) return;
    hoverTimer.current = window.setTimeout(
      () => setMachineMenu((m) => (m?.hover ? null : m)),
      HOVER_CLOSE_MS,
    );
  };

  const visible: AddMenuGroup[] = q
    ? groups
        .map((g) => ({
          label: g.label,
          id: g.id,
          untested: g.untested,
          hint: undefined,
          hintBeside: false,
          entries: g.label.toLowerCase().includes(q)
            ? g.entries
            : g.entries.flatMap((e) => [
                ...(e.label.toLowerCase().includes(q) ? [e] : []),
                // A row's `searchable` fly-out entries are results of their own.
                ...(e.machineEntries ?? []).filter(
                  (m) => m.searchable && m.label.toLowerCase().includes(q),
                ),
              ]),
        }))
        .filter((g) => g.entries.length > 0)
    : groups.map((g) => {
        const compact = g.compactEntries ?? g.entries;
        const compactKeys = new Set(compact.map((entry) => entry.key));
        // The management row remains in the parent menu. The fly-out is only
        // the agents that compact mode deliberately did not list.
        const moreEntries = g.entries.filter(
          (entry) => !compactKeys.has(entry.key) && entry.key !== "__add_custom_agent__",
        );
        const hasMore = !!g.moreLabel && moreEntries.length > 0;
        return {
          ...g,
          entries: hasMore
            ? [
                ...compact,
                {
                  key: "__more__",
                  label: g.moreLabel!,
                  dot: "…",
                  color: "var(--text-muted)",
                  moreTitle: g.label,
                  moreEntries,
                  onPick: () => openMoreMenu(g.label, moreEntries, moreTriggerRefs.current.get(`${groupId(g)}/__more__`)),
                },
              ]
            : compact,
        };
      });

  // A typed search is a new route to all entries; a stale adjacent menu would
  // only obscure its results, so it closes as soon as the query changes.
  useEffect(() => {
    clearHover();
    setMoreMenu(null);
    setMachineMenu(null);
  }, [q]);

  // The menu is as wide as its longest label, so a query that filtered that
  // row out narrowed the whole menu, search box included, under the cursor.
  // Grow-only: the widest it has been while open becomes its min-width.
  const searchRef = useRef<HTMLInputElement>(null);
  const widestRef = useRef(0);
  useLayoutEffect(() => {
    const menu = searchRef.current?.parentElement;
    if (!menu) return;
    const width = menu.getBoundingClientRect().width;
    if (width <= widestRef.current) return;
    widestRef.current = width;
    menu.style.minWidth = `${width}px`;
  }, [q]);

  // Place the fly-out against its More row, flipping to the left when the
  // compact parent sits against the right edge of the viewport.
  useLayoutEffect(() => {
    if (!moreMenu || !moreMenuRef.current) return;
    setMorePos(flyoutPos(moreMenu.anchor, moreMenuRef.current));
    moreMenuRef.current.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [moreMenu]);
  // Rows that fill in under an open fly-out change its height: place it again.
  const moreList = moreMenu ? moreRows(moreMenu) : null;
  const moreShape = moreList?.map((e) => `${e.key}:${e.disabled ? 1 : 0}:${e.note ?? ""}`).join("|");
  useLayoutEffect(() => {
    if (!moreMenu || !moreMenuRef.current) return;
    const next = flyoutPos(moreMenu.anchor, moreMenuRef.current);
    setMorePos((pos) => (pos && pos.left === next.left && pos.top === next.top ? pos : next));
    // Opening found nothing to focus yet (every row was a disabled "Checking…"):
    // the first row that can be picked takes focus once it arrives, unless the
    // user has moved on.
    const at = document.activeElement;
    if (at === moreMenu.trigger || at === searchRef.current) {
      moreMenuRef.current.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    }
    // `moreMenu` itself is the effect above's: this one follows the rows only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moreShape]);
  useLayoutEffect(() => {
    if (!machineMenu || !machineMenuRef.current) return;
    setMachinePos(flyoutPos(machineMenu.anchor, machineMenuRef.current));
    if (machineMenu.hover) return;
    machineMenuRef.current.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [machineMenu]);

  // A row with a machine list sits in a split: the row (its default start) and
  // a ▾ beside it that opens the list. Two sibling buttons, never one nested in
  // the other. Hovering either half opens the list too.
  const withMachines = (e: AddMenuEntry, row: ReactNode) => {
    if (!e.machineEntries) return row;
    const title = e.machineTitle ?? e.label;
    return (
      <div
        key={e.key}
        className="tab-new-menu-split"
        onPointerEnter={() => hoverMachines(e)}
        onPointerLeave={leaveMachines}
      >
        {row}
        <button
          ref={(node) => {
            if (node) caretRefs.current.set(e.key, node);
            else caretRefs.current.delete(e.key);
          }}
          className={`tab-new-menu-item tab-new-menu-split-caret${machineMenu?.key === e.key ? " open" : ""}`}
          disabled={e.disabled}
          title={title}
          aria-label={title}
          aria-haspopup="menu"
          onClick={(event) => openMachineMenu(e, event.currentTarget)}
        >
          ▾
        </button>
      </div>
    );
  };

  // The pickable rows in render order — what ↑/↓ walk. Disabled entries are
  // skipped rather than stepped over, so the cursor never lands somewhere
  // Enter would do nothing from.
  const pickable = useMemo(
    () => visible.flatMap((g) => g.entries).filter((e) => !e.disabled),
    [visible],
  );

  // The cursor position, plus whether the user has moved it themselves. With a
  // live query row 0 is highlighted from the start (Enter picks the best match,
  // as it always did); with an empty query nothing is highlighted until an
  // arrow key or the pointer says so, so opening the menu doesn't preselect.
  const [cursor, setCursor] = useState(0);
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    setCursor(0);
    setMoved(false);
  }, [q]);

  // Clamp rather than store-and-fix: the entry list shrinks under us when a
  // probe resolves (installed agents, local drivers), and a stale index would
  // otherwise point past the end for a frame.
  const idx = pickable.length ? Math.min(cursor, pickable.length - 1) : -1;
  const active = (q || moved) && idx >= 0 ? pickable[idx] : undefined;

  // Keep the highlighted row on screen while arrowing through a long list.
  const activeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (active) activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const step = (delta: number) => {
    if (!pickable.length) return;
    const live = Boolean(q) || moved; // is a row highlighted right now?
    setCursor((c) =>
      live
        // Wrap at both ends: this menu is short enough that the last entry is
        // quicker to reach with one ↑ than with a dozen ↓.
        ? (Math.min(c, pickable.length - 1) + delta + pickable.length) % pickable.length
        // Nothing highlighted yet: ↓ enters at the top, ↑ at the bottom.
        : delta > 0 ? 0 : pickable.length - 1,
    );
    setMoved(true);
  };

  return (
    <>
      {heading && (
        <div className="tab-new-menu-target">
          <span
            className={`tab-member-mark${heading.box ? " box" : ""}`}
            style={{ background: heading.color }}
            aria-hidden="true"
          />
          <span className="tab-new-menu-target-text">{heading.text}</span>
          {heading.untested && <UntestedTag id={heading.untested} />}
        </div>
      )}
      <input
        ref={searchRef}
        className="tab-new-menu-search"
        type="text"
        placeholder={t("newTabMenu.searchPlaceholder")}
        value={query}
        autoFocus
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            step(1);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            step(-1);
          } else if (e.key === "Home" && (q || moved)) {
            e.preventDefault();
            setMoved(true);
            setCursor(0);
          } else if (e.key === "End" && (q || moved)) {
            e.preventDefault();
            setMoved(true);
            setCursor(Math.max(0, pickable.length - 1));
          } else if (
            e.key === "ArrowRight" &&
            active?.machineEntries &&
            e.currentTarget.selectionStart === query.length
          ) {
            // → at the end of the query opens the highlighted row's machines.
            e.preventDefault();
            openMachineMenu(active, caretRefs.current.get(active.key));
          } else if (e.key === "Enter" && active) {
            e.preventDefault();
            if (active.moreEntries) {
              const group = visible.find((g) => g.entries.includes(active));
              openMoreMenu(
                active.moreTitle ?? active.label,
                active.moreEntries,
                group && moreTriggerRefs.current.get(`${groupId(group)}/${active.key}`),
                group && { group, entry: active },
              );
            } else active.onPick();
          } else if (e.key === "Escape" && query) {
            // First Escape clears the query; only an empty-query Escape is
            // allowed to bubble on to the menu's document-level close handler.
            e.stopPropagation();
            setQuery("");
          }
        }}
      />
      {/* The search box stays pinned; only the entries scroll once the list
          outgrows the window (unified `.menu-scroll-region` shape). */}
      <div className="menu-scroll-region">
      {visible.length === 0 && <div className="tab-new-menu-hint">{t("newTabMenu.noMatches")}</div>}
      {visible.map((g) => (
        <Fragment key={groupId(g)}>
          <div className="tab-new-menu-group-label">
            {g.label}
            {g.untested && <UntestedTag id={g.untested} />}
          </div>
          {g.entries.map((e) => withMachines(e,
            <button
              key={e.key}
              ref={(node) => {
                if (e === active) activeRef.current = node;
                if (e.moreEntries && node) moreTriggerRefs.current.set(`${groupId(g)}/${e.key}`, node);
              }}
              className={`tab-new-menu-item${e === active ? " enter-target" : ""}${
                isUntested(e.untested) ? " untested" : ""
              }`}
              disabled={e.disabled}
              onClick={(event) =>
                e.moreEntries
                  ? openMoreMenu(e.moreTitle ?? e.label, e.moreEntries, event.currentTarget, { group: g, entry: e })
                  : e.onPick()
              }
              // The pointer owns the same cursor the keys do. Guarded on an
              // actual change so a mouse resting on a row doesn't re-render
              // the menu on every move event.
              onPointerMove={() => {
                if (e.disabled || e === active) return;
                const at = pickable.indexOf(e);
                if (at < 0) return;
                setMoved(true);
                setCursor(at);
              }}
            >
              <span className="tab-new-menu-dot" style={{ color: e.color }}>
                {e.dot ?? <DotIcon />}
              </span>
              {e.label}
              {e.caution && (
                <span className="tab-new-menu-caution" title={e.caution} aria-label={e.caution}>
                  <WarningIcon />
                </span>
              )}
              {e.untested && <UntestedTag id={e.untested} />}
              {e.shortcut && <MenuShortcut chord={e.shortcut} />}
              {e.meta && !e.shortcut && <span className="menu-shortcut">{e.meta}</span>}
            </button>,
          ))}
          {(g.entries.length === 0 || g.hintBeside) && g.hint && (
            <div className="tab-new-menu-hint">{g.hint}</div>
          )}
        </Fragment>
      ))}
      </div>
      {moreMenu && (
        <div
          ref={moreMenuRef}
          className="tab-new-menu tab-new-menu-more"
          data-steer-add-tab-submenu=""
          onKeyDown={(e) => escapeFlyout(e, moreMenu, () => {
            clearHover();
            setMachineMenu(null);
            setMoreMenu(null);
          })}
          style={{
            position: "fixed",
            left: morePos?.left ?? -10000,
            top: morePos?.top ?? -10000,
          }}
        >
          <div className="tab-new-menu-group-label">{moreMenu.label}</div>
          <div className="menu-scroll-region">
            {(moreList ?? moreMenu.entries).map((e) => withMachines(e, flyoutRow(e, () => {
              e.onPick();
              if (!e.keepsMenu) return;
              clearHover();
              setMachineMenu(null);
              setMoreMenu(null);
              moreMenu.trigger?.focus();
            })))}
          </div>
        </div>
      )}
      {machineMenu && (
        <div
          ref={machineMenuRef}
          className="tab-new-menu tab-new-menu-more"
          data-steer-add-tab-submenu={machineMenu.hover ? "hover" : ""}
          onKeyDown={(e) => escapeFlyout(e, machineMenu, () => {
            clearHover();
            setMachineMenu(null);
          })}
          style={{
            position: "fixed",
            left: machinePos?.left ?? -10000,
            top: machinePos?.top ?? -10000,
          }}
          onPointerEnter={clearHover}
          onPointerLeave={leaveMachines}
        >
          <div className="tab-new-menu-group-label">{machineMenu.label}</div>
          <div className="menu-scroll-region">
            {machineMenu.entries.map((e) => flyoutRow(e))}
          </div>
        </div>
      )}
    </>
  );
}
