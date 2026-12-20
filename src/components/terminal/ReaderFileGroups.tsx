import { Fragment, useState, type MouseEvent, type PointerEvent } from "react";
import { useT } from "../../lib/i18n";
import { storageKey } from "../../lib/brand";
import { basename } from "../../lib/paths";
import type { EditedFile } from "../../../mobile-web/src/terminal/workSteps";
import { FileIcon } from "../common/icons/FileIcon";
import { ChevronDownIcon, ChevronRightIcon } from "../common/icons/Icon";
import type { ReaderFile, ReaderFileUse } from "./TerminalReaderFiles";

/** A Files group: what the chat did with a file, Created for a file one of
 *  its edits made new. */
export type FileGroup = "created" | ReaderFileUse;

/** The Files groups in drawing order, the strongest first: a file shows once,
 *  in the group of the most the chat did with it. */
export const FILE_GROUPS = [
  ["created", "terminal.reader.overviewCreated"],
  ["changed", "terminal.reader.overviewChanged"],
  ["read", "terminal.reader.overviewRead"],
  ["mentioned", "terminal.reader.overviewMentioned"],
] as const;

/** A file the chat's edits changed, as the groups get it: `full` is the path
 *  its row in `files` has, where it has one. */
export interface OverviewDiff extends EditedFile {
  full?: string;
}

/** One row of a Files group: a file of the list, a diff, or both. */
export interface FileRow {
  key: string;
  name: string;
  ext: string | null;
  title: string;
  file?: ReaderFile;
  diff?: OverviewDiff;
}

/** The Files list cut into its groups. Every diff is a Created row where the
 *  chat made the file, else a Changed one, the list's own file joined to it;
 *  the list's other files go to the group of their `use`, mentioned where it
 *  says nothing. Each group keeps its own order: the diffs the last edited
 *  first, then the list's newest first. */
export function overviewFileGroups(files: readonly ReaderFile[], diffs: readonly OverviewDiff[]): Record<FileGroup, FileRow[]> {
  const byPath = new Map(files.map((file) => [file.entry.path, file]));
  const groups: Record<FileGroup, FileRow[]> = { created: [], changed: [], read: [], mentioned: [] };
  const taken = new Set<string>();
  for (const diff of diffs) {
    const full = diff.full ?? diff.path;
    const file = byPath.get(full);
    const name = file?.entry.name ?? basename(diff.path);
    taken.add(full);
    groups[diff.created ? "created" : "changed"].push({ key: full, name, ext: /\.[^./\\]+$/u.exec(name)?.[0].toLowerCase() ?? null, title: file?.label ?? diff.path, file, diff });
  }
  for (const file of files) {
    if (taken.has(file.entry.path)) continue;
    groups[file.use ?? "mentioned"].push({ key: file.entry.path, name: file.entry.name, ext: file.entry.extension, title: file.label, file });
  }
  return groups;
}

/** The list's files in the drawn order (groups strongest first, each its own
 *  order), the rows only a diff stands for left out: what the Data tab's
 *  ‹ › steps and steering walk. */
export function groupedFiles(groups: Record<FileGroup, FileRow[]>, folded?: ReadonlySet<FileGroup>): ReaderFile[] {
  return FILE_GROUPS.flatMap(([use]) => (folded?.has(use) ? [] : groups[use].flatMap((row) => (row.file ? [row.file] : []))));
}

/** The Files groups folded shut, one choice for the Chat's overview and the
 *  Data tab: a click on a group's heading folds it or opens it, and the
 *  choice outlives the pane. */
const FOLDED_GROUPS_KEY = storageKey("readerOverviewFolded");

function readFoldedGroups(): ReadonlySet<FileGroup> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(FOLDED_GROUPS_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? FILE_GROUPS.map(([use]) => use).filter((use) => saved.includes(use)) : []);
  } catch {
    return new Set();
  }
}

export function useFoldedFileGroups(): [ReadonlySet<FileGroup>, (use: FileGroup) => void] {
  const [folded, setFolded] = useState(readFoldedGroups);
  const fold = (use: FileGroup) => setFolded((was) => {
    const next = new Set(was);
    if (!next.delete(use)) next.add(use);
    try {
      localStorage.setItem(FOLDED_GROUPS_KEY, JSON.stringify([...next]));
    } catch {
      // Unsaved, it still folds for this pane.
    }
    return next;
  });
  return [folded, fold];
}

/**
 * The files a conversation named, in coloured groups — created and changed
 * (the name opening the file, the lines Diffs there), read, only mentioned —
 * each folding from its heading. One drawing for the Chat's overview and the
 * Data tab's column, so both read the same.
 */
export function ReaderFileGroups({ groups, folded, onFold, limits, activePath, cursor, onFile, onDiff, fileTitle, onFilePointerDown }: {
  groups: Record<FileGroup, FileRow[]>;
  folded: ReadonlySet<FileGroup>;
  onFold: (use: FileGroup) => void;
  /** How many rows each group shows before its Show all; absent: every row. */
  limits?: Record<FileGroup, number>;
  /** The file the viewer beside shows. */
  activePath?: string | null;
  /** Keyboard steering's cursor (a file's path). */
  cursor?: string | null;
  onFile: (file: ReaderFile, event: MouseEvent) => void;
  onDiff: (path: string) => void;
  /** A file row's tooltip; absent: its label. */
  fileTitle?: (file: ReaderFile) => string;
  onFilePointerDown?: (event: PointerEvent<HTMLButtonElement>, file: ReaderFile) => void;
}) {
  const t = useT();
  const [all, setAll] = useState<ReadonlySet<FileGroup>>(() => new Set());
  return (
    <div className="reader-file-groups">
      {FILE_GROUPS.map(([use, title]) => {
        const group = groups[use];
        if (!group.length) return null;
        const open = !folded.has(use);
        const limit = limits && !all.has(use) ? limits[use] : group.length;
        const shown = open ? group.slice(0, limit) : [];
        const hidden = group.length - shown.length;
        return (
          <div key={use} className={`reader-overview-group ${use}`} role="group" aria-label={t(title)}>
            <h4>
              <button type="button" aria-expanded={open} title={t(open ? "terminal.reader.overviewFold" : "terminal.reader.overviewUnfold")} onClick={() => onFold(use)}>
                {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                <i aria-hidden="true" />{t(title)}<small>{group.length}</small>
              </button>
            </h4>
            {shown.map((row) => {
              const { diff, file } = row;
              const lines = diff && <><span className="added">+{diff.added}</span> <span className="removed">−{diff.removed}</span></>;
              const active = !!file && file.entry.path === activePath;
              const here = !!file && file.entry.path === cursor;
              // The name opens the file; its lines open Diffs at it. A diff
              // whose file the list lacks (gone, outside) opens Diffs.
              const name = (
                <button type="button" className={["reader-overview-row", active && "active", here && "steer-cursor"].filter(Boolean).join(" ")}
                  title={file && fileTitle ? fileTitle(file) : row.title}
                  aria-current={active || undefined} data-steer-row={file?.entry.path}
                  onPointerDown={file && onFilePointerDown ? (event) => onFilePointerDown(event, file) : undefined}
                  onClick={(event) => {
                    if (file) onFile(file, event);
                    else if (diff) onDiff(diff.path);
                  }}>
                  <FileIcon ext={row.ext} name={row.name} size={15} />
                  <span className="reader-overview-text">{row.name}</span>
                  {diff && !file && <small className="reader-overview-lines">{lines}</small>}
                </button>
              );
              if (!diff || !file) return <Fragment key={row.key}>{name}</Fragment>;
              return (
                <div key={row.key} className="reader-overview-split">
                  {name}
                  <button type="button" className="reader-overview-lines" title={t("terminal.reader.overviewDiff")}
                    aria-label={`${t("terminal.reader.overviewDiff")} · ${row.name}`} onClick={() => onDiff(diff.path)}>
                    {lines}
                  </button>
                </div>
              );
            })}
            {open && hidden > 0 && (
              <button type="button" className="reader-overview-row more" onClick={() => setAll((was) => new Set(was).add(use))}>
                {t("mobile.chatOverview.showAll", { count: group.length })}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
