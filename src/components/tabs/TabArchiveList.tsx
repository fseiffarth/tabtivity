import { useMemo, useState, type ReactElement } from "react";
import { useT } from "../../lib/i18n";
import { AGENT_ITEMS, TAB_ACCENT } from "../../lib/tabs/newTabItems";
import { DialogShell, useDialogs } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";
import { SidePanelViewTitle } from "../files/SidePanelViewTitle";
import {
  CalendarIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  GlobeIcon,
  HourglassIcon,
  PageIcon,
  RestoreIcon,
  SearchIcon,
  SparkleIcon,
  TerminalIcon,
  TrashIcon,
  WindowIcon,
  type IconProps,
} from "../common/icons/Icon";
import {
  deleteArchivedTabs,
  restoreArchivedTab,
  useTabArchive,
  type ArchivedTab,
} from "../../stores/tabArchive";
import type { TabKind } from "../../stores/tabs";
import { tabKindLabelKey } from "./TabHoverCard";

/** The agent's CLI for an agent tab: the word an agent row says it is. */
function agentOf(entry: ArchivedTab): string | null {
  const kind = entry.tab.kind;
  if (kind !== "agent" && kind !== "local_agent") return null;
  return AGENT_ITEMS.find((item) => item.cmd === entry.tab.cmd)?.label ?? entry.tab.cmd;
}

/** One glyph per kind of tab, in that kind's tab-bar colour. */
const KIND_ICON: Partial<Record<TabKind, (p: IconProps) => ReactElement>> = {
  agent: SparkleIcon,
  local_agent: SparkleIcon,
  shell: TerminalIcon,
  files: FolderIcon,
  projectfiles: FolderIcon,
  embed: PageIcon,
  browser: GlobeIcon,
  calendar: CalendarIcon,
  promptchart: HourglassIcon,
};

/** The day groups of the Archive view, newest first. */
export type ArchiveGroup = "today" | "week" | "older";
const ARCHIVE_GROUPS: ArchiveGroup[] = ["today", "week", "older"];
const GROUP_LABEL = {
  today: "tabArchive.groupToday",
  week: "tabArchive.groupWeek",
  older: "tabArchive.groupOlder",
} as const;
const WEEK_MS = 7 * 24 * 3600 * 1000;

/** Today (the same calendar day), This week (the last seven days) or Older. */
export function archiveGroupOf(ms: number, now: number = Date.now()): ArchiveGroup {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  if (ms >= day.getTime()) return "today";
  return ms >= now - WEEK_MS ? "week" : "older";
}

/** When a tab was archived, as much as its group needs: the time today, the
 *  weekday and time this week, the date after that. */
function archivedWhen(ms: number, group: ArchiveGroup): string {
  const opts: Intl.DateTimeFormatOptions =
    group === "today"
      ? { hour: "2-digit", minute: "2-digit" }
      : group === "week"
        ? { weekday: "short", hour: "2-digit", minute: "2-digit" }
        : { year: "numeric", month: "2-digit", day: "2-digit" };
  return new Date(ms).toLocaleString(undefined, opts);
}

/**
 * A scope's archived tabs (`stores/tabArchive`): a title row (the view's name
 * and count, a search icon that opens the filter field, Delete all), then the
 * rows grouped Today / This week / Older (Older folded), newest first. A row is
 * its kind icon, name over "kind · time", and a Restore and a Delete icon: the
 * first opens the tab again, the second deletes it for good after asking.
 * Shown by the side panel's Archive view and, untitled (the dialog has its
 * own), the + menu's Archived tabs dialog; `onRestored` lets the dialog close
 * after a restore.
 */
export function TabArchiveList({ scope, onRestored, titled = true }: {
  scope: string;
  onRestored?: () => void;
  /** The view's title row; the dialog, which has its own title, turns it off. */
  titled?: boolean;
}) {
  const t = useT();
  const { confirmAction } = useDialogs();
  const entries = useTabArchive(scope);
  const [filter, setFilter] = useState("");
  const [filterOpen, setFilterOpen] = useState(!titled);
  /** Folds the user changed; a group not in here follows its default. */
  const [folds, setFolds] = useState<Partial<Record<ArchiveGroup, boolean>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter((e) =>
      [e.tab.label, e.tab.cmd, e.tab.embedPath ?? "", e.tab.cwd].some((s) => s.toLowerCase().includes(needle)),
    );
  }, [entries, filter]);

  const grouped = useMemo(() => {
    const now = Date.now();
    const out: Record<ArchiveGroup, ArchivedTab[]> = { today: [], week: [], older: [] };
    for (const e of shown) out[archiveGroupOf(e.archivedAt, now)].push(e);
    return out;
  }, [shown]);
  const filled = ARCHIVE_GROUPS.filter((g) => grouped[g].length > 0);
  // Older starts folded, unless it is all there is or a filter is looking for something.
  const groupOpen = (g: ArchiveGroup) =>
    folds[g] ?? (g !== "older" || filled.length === 1 || filter.trim() !== "");

  const restore = async (entry: ArchivedTab) => {
    setBusy(entry.id);
    try {
      await restoreArchivedTab(scope, entry.id);
      onRestored?.();
    } catch (e) {
      console.warn("tab archive: restore failed", e);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (entries: readonly ArchivedTab[]) => {
    if (entries.length === 0) return;
    const ok = await confirmAction({
      title: t("tabArchive.deleteTitle"),
      body:
        entries.length === 1
          ? t("tabArchive.deleteOneBody", { label: entries[0].tab.label })
          : t("tabArchive.deleteManyBody", { count: entries.length }),
      confirmLabel: t("common.delete"),
      danger: true,
    });
    if (!ok) return;
    await deleteArchivedTabs(scope, entries.map((e) => e.id)).catch((e) => console.warn("tab archive: delete failed", e));
  };

  const bulkDelete = shown.length > 1 && (titled ? (
    <button
      type="button"
      className="toolbar-btn toolbar-btn--sm toolbar-btn--icon is-danger"
      title={t("tabArchive.deleteShownTitle")}
      aria-label={t("tabArchive.deleteShown", { count: shown.length })}
      onClick={() => void remove(shown)}
    >
      <TrashIcon />
    </button>
  ) : (
    <button
      type="button"
      className="btn-quiet is-danger"
      title={t("tabArchive.deleteShownTitle")}
      onClick={() => void remove(shown)}
    >
      {t("tabArchive.deleteShown", { count: shown.length })}
    </button>
  ));

  return (
    <div className="tab-archive-list">
      {titled && (
        <div className="sp-toolbar tab-archive-title-row">
          <SidePanelViewTitle view="archive" count={entries.length} />
          <UntestedTag id="tabArchive.list" />
          <div className="sp-toolbar-end">
            <button
              type="button"
              className={`toolbar-btn toolbar-btn--sm toolbar-btn--icon${filterOpen ? " active" : ""}`}
              aria-pressed={filterOpen}
              title={t("tabArchive.filterPlaceholder")}
              aria-label={t("tabArchive.filterPlaceholder")}
              onClick={() => setFilterOpen((open) => !open)}
            >
              <SearchIcon />
            </button>
            {bulkDelete}
          </div>
        </div>
      )}
      {filterOpen && (
        <div className="sp-toolbar tab-archive-head menu-form">
          <input
            type="search"
            value={filter}
            autoFocus={titled}
            placeholder={t("tabArchive.filterPlaceholder")}
            aria-label={t("tabArchive.filterPlaceholder")}
            onChange={(e) => setFilter(e.target.value)}
          />
          {!titled && <UntestedTag id="tabArchive.list" />}
          {!titled && bulkDelete}
        </div>
      )}
      {shown.length === 0 ? (
        <p className="sp-note">{t(entries.length === 0 ? "tabArchive.empty" : "tabArchive.noMatch")}</p>
      ) : (
        <div role="list">
          {filled.map((group) => {
            const open = groupOpen(group);
            return (
              <div key={group} className="tab-archive-group" data-group={group}>
                <button
                  type="button"
                  className="sp-head tab-archive-group-head"
                  aria-expanded={open}
                  onClick={() => setFolds((all) => ({ ...all, [group]: !open }))}
                >
                  {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
                  <span>{t(GROUP_LABEL[group])}</span>
                  <span className="sp-head-end">{grouped[group].length}</span>
                </button>
                {open && grouped[group].map((entry) => {
                  const kind: TabKind = entry.tab.kind ?? "shell";
                  const Icon = KIND_ICON[kind] ?? WindowIcon;
                  const word = agentOf(entry) ?? t(tabKindLabelKey(entry.tab));
                  return (
                    <div key={entry.id} role="listitem" className="sp-row sp-row--plain sp-row--two tab-archive-row" data-testid="tab-archive-row">
                      <span className="sp-row-main">
                        <span className="tab-archive-icon" style={{ color: TAB_ACCENT[kind] ?? "var(--text-secondary)" }}>
                          <Icon />
                        </span>
                        <span className="sp-row-text">
                          <span className="sp-row-name">{entry.tab.label}</span>
                          <span className="sp-row-sub">
                            <span data-testid="tab-archive-kind">{word}</span>
                            {" · "}
                            <span data-testid="tab-archive-time">{archivedWhen(entry.archivedAt, group)}</span>
                          </span>
                        </span>
                      </span>
                      <span className="sp-row-meta">
                        <button
                          type="button"
                          className="btn-quiet tab-archive-restore"
                          title={t("tabArchive.restoreTitle", { label: entry.tab.label })}
                          aria-label={t("tabArchive.restoreTitle", { label: entry.tab.label })}
                          disabled={busy !== null}
                          onClick={() => void restore(entry)}
                        >
                          <RestoreIcon />
                        </button>
                        <button
                          type="button"
                          className="btn-quiet is-danger tab-archive-delete"
                          title={t("tabArchive.deleteOneTitle")}
                          aria-label={t("tabArchive.deleteOneAria", { label: entry.tab.label })}
                          disabled={busy !== null}
                          onClick={() => void remove([entry])}
                        >
                          <TrashIcon />
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The + menu's Archived tabs: the list in a dialog that closes on a restore. */
export function TabArchiveDialog({ scope, onClose }: { scope: string; onClose: () => void }) {
  const t = useT();
  return (
    <DialogShell frame="project-dialog" className="tab-archive-dialog" scroll title={t("tabArchive.title")} onDismiss={onClose}>
      <div className="project-dialog-path">{t("tabArchive.desc")}</div>
      <TabArchiveList scope={scope} onRestored={onClose} titled={false} />
    </DialogShell>
  );
}
