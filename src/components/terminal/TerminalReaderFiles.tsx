import { Fragment, useContext, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT, type TranslationKey } from "../../lib/i18n";
import { basename, dirname, isAbsolute, normalizePath, relativePathWithin, resolvePath } from "../../lib/paths";
import { formatBytes } from "../../lib/formatBytes";
import { openErrorText } from "../../lib/openExternal";
import { useWindowsStore } from "../../stores/windows";
import { internalViewerFor, type FileEntry, type InternalViewer } from "../../lib/viewers/fileUtils";
import { FileViewerPane } from "../embed/FileViewerPane";
import { TexPdfHostContext, type TexPdfHost } from "../embed/fileViewer/texPdfHost";
import { useEditorJumpStore } from "../../stores/viewers/editorJump";
import { SIGN_IN_CARD_CLASS } from "./TerminalSignInCard";
import { UntestedTag } from "../common/UntestedTag";
import { registerReaderInside, useSteeringInside } from "../../lib/agents/readerSteering";
import { largestScroller, scrollBox } from "../../lib/shortcuts/documentScroll";
import { decide, effectiveCursor, rowsOf } from "../../lib/terminal/readerFilesSteer";
import { ArrowUpRightIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, LinkIcon } from "../common/icons/Icon";
import { copyText } from "../../lib/terminal/copyText";
import { startFilePointerDrag, warmDragIcon } from "../files/fileTreeDrag";
import { PLATFORM } from "../../lib/window/dragPlatform";
import { FileDropContext } from "../files/fileDropContext";
import { setLinkDragData } from "../../lib/terminal/linkDrag";
import type { ChatLink } from "../../../mobile-web/src/terminal/chatLinks";
import type { RunningShell, TranscriptEntry } from "../../../mobile-web/src/api";
import { stepKind } from "../../../mobile-web/src/terminal/workSteps";
import { chatMoment, chatTime } from "../../../mobile-web/src/terminal/chatTimes";
import { shellRowsOf } from "../../../mobile-web/src/terminal/shellGroups";
import { filterShellActGroups, shellActGroupsOf, shellActsOf, type ShellAct, type ShellActGroup, type ShellActKind, type ShellActRow } from "../../../mobile-web/src/terminal/shellTrace";

/** How a file came into the conversation, the phone's Files groups
 * (`SentFilesIndex`) without its Changed one (that is the Diffs tab): the
 * agent sent it (a project-outbox file — a desktop send only names the
 * project file, so it lands in `named`), an answer names it, or a prompt of
 * yours carried it (an inbox attachment or a path you named). */
export type ReaderFileFrom = "agent" | "named" | "you";

/** The most the conversation did with a file, for the overview's coloured
 * groups: a finished edit changed it, a finished read read it; anything else
 * (a prompt, an answer, a shell line naming it) only mentions it. */
export type ReaderFileUse = "changed" | "read" | "mentioned";

/** What a transcript entry does to the files it names: a finished edit step
 * changes them, a finished read step reads them; null for anything else (a
 * prompt, an answer, a shell or search step, a call still running or failed),
 * which only mentions them. */
export function entryFileUse(entry: Pick<TranscriptEntry, "kind" | "role" | "error" | "running">): Exclude<ReaderFileUse, "mentioned"> | null {
  if (entry.kind !== "step" || entry.error || entry.running) return null;
  const kind = stepKind(entry.role ?? "");
  return kind === "edit" ? "changed" : kind === "read" ? "read" : null;
}

/** What the shell commands did to the files they name, by full path: one a
 *  command wrote (`sed -i`, `>`, `cp` onto it, …) changed, one it printed
 *  (`cat`, `sed -n`, `head`) read — an agent that edits through its shell
 *  changes files no edit step names. Folders are left out. */
export function shellFileUses(shells: readonly Pick<RunningShell, "command">[], projectDir: string): Map<string, Exclude<ReaderFileUse, "mentioned">> {
  const uses = new Map<string, Exclude<ReaderFileUse, "mentioned">>();
  for (const shell of shells) {
    for (const act of shellActsOf(shell.command)) {
      if ((act.kind !== "edit" && act.kind !== "read") || act.dir) continue;
      const path = shellActPath(act, projectDir);
      if (!path) continue;
      if (act.kind === "edit") uses.set(path, "changed");
      else if (!uses.has(path)) uses.set(path, "read");
    }
  }
  return uses;
}

/** A file the conversation on screen names: a resolved path link, a picture
 * or PDF an answer shows, a file the phone sent into the inbox. */
export interface ReaderFile {
  entry: FileEntry;
  /** Its path as the list shows it (relative to the tab's folder). */
  label: string;
  from: ReaderFileFrom;
  /** Absent: mentioned. */
  use?: ReaderFileUse;
}

/** The list's groups in drawing order, the agent's own work first (the
 * phone's order): heading and hint keys are the phone's. */
export const READER_FILE_GROUPS = [
  ["agent", "mobile.sentIndex.out", "mobile.sentIndex.outHint"],
  ["named", "mobile.sentIndex.named", "mobile.sentIndex.namedHint"],
  ["you", "mobile.sentIndex.in", "mobile.sentIndex.inHint"],
] as const;

/** `files` in group order, each group keeping its own order (newest first):
 *  the order the view draws and steering walks. */
export function groupReaderFiles(files: readonly ReaderFile[]): ReaderFile[] {
  return READER_FILE_GROUPS.flatMap(([from]) => files.filter((file) => file.from === from));
}

/** The list's entry for `path`, or one made from the path alone (a PDF a
 *  build just wrote, a source the conversation never named). */
function entryFor(files: readonly ReaderFile[], path: string): FileEntry {
  const known = files.find((file) => file.entry.path === path)?.entry;
  if (known) return known;
  const name = basename(path);
  return { name, path, is_dir: false, size: 0, extension: /\.[^./\\]+$/u.exec(name)?.[0].toLowerCase() ?? null, mime: null };
}

const NO_LINKS: readonly ChatLink[] = [];
const NO_SHELLS: readonly RunningShell[] = [];

export { shellGroupsOf, shellProgramOf, shellRowsOf, type ShellGroup, type ShellRow } from "../../../mobile-web/src/terminal/shellGroups";

/** The shell rows the list draws, in order: each kind's header row, then its
 *  acts while it is open. */
export function visibleShellKeys(groups: readonly ShellActGroup[], open: ReadonlySet<string>): { key: string }[] {
  return groups.flatMap((group) => [{ key: group.key }, ...(open.has(group.key) ? group.rows.map((row) => ({ key: row.key })) : [])]);
}

/** The file an act names, as a path the viewer can open: an absolute one as
 *  it is, a relative one under the `cd` the command made, else under the
 *  tab's folder. Null for an act that names no file, or with nothing to
 *  resolve a relative one against. */
export function shellActPath(act: ShellAct, projectDir: string): string | null {
  if (!act.path) return null;
  if (isAbsolute(act.target)) return normalizePath(act.target);
  const base = act.cwd ? (isAbsolute(act.cwd) ? act.cwd : projectDir ? resolvePath(projectDir, act.cwd) : "") : projectDir;
  return base ? resolvePath(base, act.target) : null;
}

/** Each act kind's header, in `SHELL_ACT_KINDS` order. */
const SHELL_KIND_LABEL: Record<ShellActKind, TranslationKey> = {
  read: "terminal.readerFiles.shellKind.read",
  search: "terminal.readerFiles.shellKind.search",
  run: "terminal.readerFiles.shellKind.run",
  edit: "terminal.readerFiles.shellKind.edit",
  git: "terminal.readerFiles.shellKind.git",
  other: "terminal.readerFiles.shellKind.other",
};
const SHELL_VERB_LABEL: Record<NonNullable<ShellAct["verb"]>, TranslationKey> = {
  write: "terminal.readerFiles.shellVerb.write",
  append: "terminal.readerFiles.shellVerb.append",
  edit: "terminal.readerFiles.shellVerb.edit",
  remove: "terminal.readerFiles.shellVerb.remove",
  move: "terminal.readerFiles.shellVerb.move",
  copy: "terminal.readerFiles.shellVerb.copy",
  mkdir: "terminal.readerFiles.shellVerb.mkdir",
  touch: "terminal.readerFiles.shellVerb.touch",
  chmod: "terminal.readerFiles.shellVerb.chmod",
  link: "terminal.readerFiles.shellVerb.link",
};
/** How many of a folded kind's newest targets its header previews. */
const SHELL_PREVIEW = 3;
/** Characters of a link's path and query a row shows before its middle goes. */
const LINK_REST_MAX = 56;

/** `text` cut to `max` characters by dropping its middle, so a path keeps its
 *  start (what it is) and its end (which one). */
function middle(text: string, max: number): string {
  if (text.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`;
}

/**
 * The Reader's Files tab, beside Chat and Diffs: the files the conversation
 * names (`TerminalReaderView`'s list, newest first) and the picked one in its
 * in-app viewer — the same `FileViewerPane` a viewer tab hosts — so a click in
 * the chat shows a file here instead of opening a tab. ↗ (Ctrl+click: a new
 * subwindow) still opens it as a tab. The Diffs tab's classes, one layout.
 *
 * Under the files, the web links the conversation names (`links`: exactly the
 * ones the Chat makes clickable). A link is open-only: a click hands its
 * address to `onOpenLink`, the Chat's own ask-then-open path. It is never
 * fetched, previewed or drawn as an `<a href>`, so nothing leaves the machine
 * before the user confirms.
 *
 * At the bottom of the column, every shell command the conversation ran (`shells`, newest
 * first: the transcript's `shellsRun`), running or done, read as a trace
 * (`shellActGroupsOf`): the files it opened, what it searched for, the scripts
 * and tools it ran, the files it changed, its git calls, the rest. Each kind
 * is a folded row (its count, its newest targets) a click opens, so they never
 * outweigh the files; the search field over them keeps the acts whose target,
 * command or description holds every word, every kind opened. A click on a
 * file it opened shows that file in the viewer half (at the lines it read);
 * any other act shows its whole command there, with the agent's description,
 * a Copy button and the files the command named. Nothing runs a command.
 *
 * Under keyboard steering (`steerId`, Inside this view) the files, the links
 * and the commands (a folded group as its one row; `v`/`o` fold it) are one walkable list with a cursor of its own
 * (`readerFilesSteer`): `o` opens the row, `v` shows the file or command here,
 * ←/→ scroll the viewer. Moving the cursor opens nothing.
 *
 * A file row drags like a file-tree row (`startFilePointerDrag`): onto a tab
 * bar or pane it opens as a tab, out of the window it is copied into the app
 * under the cursor. Never moved. A link row drags its address (a browser,
 * a mail, a text box take it); nothing opens it but the click's ask.
 */
export function TerminalReaderFiles({ tabKey, files, links = NO_LINKS, shells = NO_SHELLS, picked, projectId, projectDir = "", hostFiles = false, disabled, visible, scopeNote, use24h, onPick, onOpenTab, onOpenLink, steerId, onClose }: {
  /** The agent tab hosting this Reader. Each picked file keeps its scroll/zoom
   *  under `<tab>#<path>` (the tab's `texPanes`, the TeX workspace's sub-pane
   *  slot), so leaving to Chat or another tab and coming back reopens the
   *  PDF where the reader left it instead of at page 1. */
  tabKey?: string;
  files: readonly ReaderFile[];
  /** The links the conversation names; drawn only with `onOpenLink`. */
  links?: readonly ChatLink[];
  /** The shell commands the conversation ran, newest first. */
  shells?: readonly RunningShell[];
  /** The file in the viewer; it stays there when another chat's list lacks it. */
  picked: FileEntry | null;
  projectId: string | null;
  /** The folder a dragged file's tab is opened in. */
  projectDir?: string;
  /** The paths are a remote host's: a drag stays in the app. */
  hostFiles?: boolean;
  disabled?: ReadonlySet<InternalViewer>;
  visible: boolean;
  /** Whose files these are, when not the session's own chat (a subagent's, an earlier chat's). */
  scopeNote?: string;
  use24h?: boolean;
  onPick: (entry: FileEntry) => void;
  onOpenTab: (entry: FileEntry, newSubwindow: boolean) => void;
  /** Open a link's address: the Chat's confirmation first, then the browser. */
  onOpenLink?: (url: string) => void;
  /** The pane's id, for keyboard steering's Inside target (`readerSteering`). */
  steerId?: string;
  onClose: () => void;
}) {
  const t = useT();
  const linkRows = onOpenLink ? links : NO_LINKS;
  const shellRows = useMemo(() => shellRowsOf(shells), [shells]);
  // The commands read as a trace, one folded row per kind of act until
  // opened, so a long run of `rg`/`sed` does not bury the files.
  const actGroups = useMemo(() => shellActGroupsOf(shellRows), [shellRows]);
  const actByKey = useMemo(() => new Map(actGroups.flatMap((group) => group.rows.map((row) => [row.key, row] as const))), [actGroups]);
  const [shellQuery, setShellQuery] = useState("");
  const shellGroups = useMemo(() => filterShellActGroups(actGroups, shellQuery), [actGroups, shellQuery]);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  // A search opens every kind it found something in.
  const searching = shellQuery.trim() !== "";
  const openShown = useMemo(() => searching ? new Set(shellGroups.map((group) => group.key)) : openGroups, [searching, shellGroups, openGroups]);
  const toggleGroup = (key: string) => {
    if (searching) return;
    setOpenGroups((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };
  // The act whose command the viewer half shows, by row key; a file picked
  // after it takes the half back. One whose row is gone shows the file again.
  const [shellShown, setShellShown] = useState<string | null>(null);
  const shownAct = shellShown === null ? null : actByKey.get(shellShown) ?? null;
  const shownShell = shownAct?.row.shell ?? null;
  const file = shownShell ? null : picked;
  const viewer = file ? internalViewerFor(file, disabled) : null;
  const pick = (entry: FileEntry) => {
    setShellShown(null);
    onPick(entry);
  };
  /** `path` in the viewer half when a viewer here shows it (at `line` in a
   *  text or TeX one); false when none does. */
  const showPath = (path: string, line?: number): boolean => {
    const entry = entryFor(files, path);
    const shows = internalViewerFor(entry, disabled);
    if (!shows) return false;
    pick(entry);
    // Waits in the store for the editor this pick mounts (or the one shown).
    if (line && line > 1 && (shows === "text" || shows === "tex")) useEditorJumpStore.getState().applyJump(path, line, 0);
    return true;
  };
  /** A click on an act: a file it opened in the viewer half, else its command. */
  const showAct = (key: string) => {
    const found = actByKey.get(key);
    if (!found) return;
    const path = found.act.kind === "read" ? shellActPath(found.act, projectDir) : null;
    if (path && showPath(path, found.act.lines?.from)) return;
    setShellShown(key);
  };
  const steering = useSteeringInside(steerId);
  // Inside a popout, the drop goes through its controller (null in the main window).
  const fileDrop = useContext(FileDropContext);
  // When a drag last ended: the click its release fires on the row is swallowed.
  const dragClickGuard = useRef(0);
  // The OS drag-out's icon, ready before a drag needs it (Windows / macOS).
  useEffect(() => {
    if (PLATFORM !== "linux" && !hostFiles) void warmDragIcon();
  }, [hostFiles]);
  // Grouped here so the drawn order and the steering walk are one order.
  const grouped = groupReaderFiles(files);
  const rows = rowsOf(grouped, linkRows, visibleShellKeys(shellGroups, openShown));
  // The shown file's place in the list, for the header's ‹ n / N › steps
  // (-1: a file another chat's list lacks, or a command shown).
  const fileAt = file ? grouped.findIndex((row) => row.entry.path === file.path) : -1;
  // The cursor is a key (path / URL), so rows arriving above it do not move it;
  // one whose row vanished snaps back to the start (the shown file's row).
  const [cursorSet, setCursorSet] = useState<string | null>(null);
  const cursor = effectiveCursor(rows, cursorSet, picked?.path);
  const bodyRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef({ files, rows, cursor, disabled, onPick: pick, onOpenTab, onOpenLink, toggleGroup, showAct });
  liveRef.current = { files, rows, cursor, disabled, onPick: pick, onOpenTab, onOpenLink, toggleGroup, showAct };
  // TeX ⇄ PDF in this one pane (`texPdfHost`): a build, a forward search or
  // Open PDF shows the PDF here, a reverse click or an error row the source at
  // its line. A file no viewer here shows answers false, so it opens as a tab.
  const texPdfHost = useMemo<TexPdfHost>(() => {
    const show = (path: string) => {
      const now = liveRef.current;
      const entry = entryFor(now.files, path);
      if (!internalViewerFor(entry, now.disabled)) return false;
      now.onPick(entry);
      return true;
    };
    return {
      showPdf: show,
      showSource(input, line, column, phrase) {
        if (!show(input)) return false;
        // Waits in the store for the editor this pick mounts (or the one shown).
        useEditorJumpStore.getState().applyJump(input, line, column, phrase);
        return true;
      },
    };
  }, []);

  useEffect(() => {
    if (!steerId || !visible) return;
    return registerReaderInside(steerId, {
      view: "files",
      key(action, e) {
        if (action === "work" || action === "agentPrompt") return "pass";
        if (action !== "up" && action !== "down" && action !== "left" && action !== "right" && action !== "viewOpen" && action !== "viewOpenAlt") {
          return "handled";
        }
        const now = liveRef.current;
        const result = decide(now.rows, now.cursor, action, { shift: e.shiftKey, repeat: e.repeat });
        if (result.cursor !== undefined) {
          // Written through so a second press before the re-render steps on.
          liveRef.current = { ...now, cursor: result.cursor };
          setCursorSet(result.cursor);
        }
        const path = result.row?.key;
        const target = now.files.find((f) => f.entry.path === path)?.entry;
        switch (result.effect) {
          case "out":
            return "leave";
          case "scroll": {
            const box = viewerRef.current ? largestScroller(viewerRef.current) : null;
            if (box && result.pages) scrollBox(box, result.pages);
            break;
          }
          case "show":
            if (target) now.onPick(target);
            break;
          case "showShell":
            // On a group's header row, v / o fold it open or shut.
            if (result.row?.key.startsWith("shellgroup:")) now.toggleGroup(result.row.key);
            else if (result.row) now.showAct(result.row.key);
            break;
          case "openTab":
          case "openTabNew":
            // A file with no in-app viewer has no ↗ button either.
            if (target && internalViewerFor(target, now.disabled)) now.onOpenTab(target, result.effect === "openTabNew");
            break;
          case "openLink":
            if (result.row) now.onOpenLink?.(result.row.key);
            break;
        }
        return "handled";
      },
    });
  }, [steerId, visible]);

  // Keep the cursor's row on screen (nothing else happens when it moves).
  useEffect(() => {
    if (!steering || cursor === null) return;
    const row = Array.from(bodyRef.current?.querySelectorAll<HTMLElement>("[data-steer-row]") ?? [])
      .find((el) => el.dataset.steerRow === cursor);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [steering, cursor]);
  return (
    <aside className={`terminal-changes terminal-changes-tab terminal-files ${SIGN_IN_CARD_CLASS}`} aria-label={t("terminal.readerFiles.title")} tabIndex={-1}>
      <header className="terminal-changes-head">
        <strong>{t("terminal.readerFiles.title")}</strong>
        <UntestedTag id="terminal.reader.files" />
        {(files.length > 0 || linkRows.length > 0) && <UntestedTag id="terminal.reader.fileDrag" />}
        {(viewer === "tex" || viewer === "pdf") &&<UntestedTag id="terminal.reader.texPdf" />}
        {file && <small className="terminal-changes-path" title={file.path}>{file.name}</small>}
        {file && viewer && (
          <button type="button" className="terminal-changes-close terminal-files-open"
            onClick={(event) => onOpenTab(file, event.ctrlKey || event.metaKey)}
            title={t("terminal.readerFiles.openTab")} aria-label={t("terminal.readerFiles.openTab")}>
            <ArrowUpRightIcon />
          </button>
        )}
        <button type="button" className="terminal-changes-close" onClick={onClose} title={t("terminal.readerFiles.close")} aria-label={t("terminal.readerFiles.close")}>
          <CloseIcon />
        </button>
      </header>
      {scopeNote && <small className="terminal-changes-scope" title={scopeNote}>{scopeNote}</small>}
      <div className="terminal-changes-body" ref={bodyRef}>
        {(files.length > 0 || linkRows.length > 0 || shellRows.length > 0) && (
          <div className="terminal-changes-files">
            {READER_FILE_GROUPS.map(([from, heading, hint]) => {
              const group = grouped.filter((file) => file.from === from);
              if (group.length === 0) return null;
              const title = t(heading, { count: group.length });
              return <Fragment key={from}>
              <div className="terminal-files-heading" title={t(hint)}>
                {title}
                {from === grouped[0]?.from && <UntestedTag id="terminal.reader.fileGroups" />}
              </div>
              <div className="terminal-files-group" role="listbox" aria-label={title}>
                {group.map((row) => {
                  const active = file?.path === row.entry.path;
                  const here = steering && cursor === row.entry.path;
                  return (
                    <button type="button" role="option" key={row.entry.path} aria-selected={active}
                      className={[active && "active", here && "steer-cursor"].filter(Boolean).join(" ") || undefined}
                      aria-current={here || undefined} data-steer-row={row.entry.path}
                      title={`${row.entry.path}\n${t("terminal.readerFiles.dragHint")}`}
                      onPointerDown={(event) => startFilePointerDrag(event, row.entry, { projectId, projectDir, disabled, host: hostFiles, fileDrop, dragClickGuard })}
                      onClick={(event) => {
                        if (Date.now() - dragClickGuard.current < 400) return;
                        if (event.ctrlKey || event.metaKey) onOpenTab(row.entry, true);
                        else pick(row.entry);
                      }}>
                      <span className="terminal-changes-path"><strong>{row.label}</strong></span>
                    </button>
                  );
                })}
              </div>
              </Fragment>;
            })}
            {linkRows.length > 0 && onOpenLink && <>
              <div className="terminal-files-heading">
                {t("terminal.readerFiles.linksHeading")}
                <UntestedTag id="terminal.reader.links" />
              </div>
              <div className="terminal-files-group" role="listbox" aria-label={t("terminal.readerFiles.linksList")}>
                {linkRows.map((link) => {
                  const moment = chatMoment(link.at);
                  const who = t(link.from === "you" ? "terminal.readerFiles.linkFromYou" : "terminal.readerFiles.linkFromAgent");
                  const here = steering && cursor === link.url;
                  return (
                    <button type="button" role="option" key={link.url} aria-selected={false}
                      className={here ? "terminal-files-link steer-cursor" : "terminal-files-link"}
                      aria-current={here || undefined} data-steer-row={link.url} title={`${link.url}\n${t("terminal.readerFiles.linkOpen")}\n${t("terminal.readerFiles.linkDragHint")}`}
                      draggable onDragStart={(event) => setLinkDragData(event.dataTransfer, link.url)}
                      onClick={() => onOpenLink(link.url)}>
                      <span className="terminal-files-link-main">
                        <LinkIcon />
                        <strong>{link.host}</strong>
                        {link.rest && <span className="terminal-files-link-rest">{middle(link.rest, LINK_REST_MAX)}</span>}
                      </span>
                      <small className="terminal-files-link-meta">
                        {link.label && <span className="terminal-files-link-label">{link.label}</span>}
                        <span>{moment ? `${who} · ${chatTime(moment, use24h)}` : who}</span>
                      </small>
                    </button>
                  );
                })}
              </div>
            </>}
            {shellRows.length > 0 && <>
              <div className="terminal-files-heading terminal-files-shells-heading">
                {t("terminal.readerFiles.shellsHeading", { count: shellRows.length })}
                <UntestedTag id="terminal.reader.shellsRun" />
                <UntestedTag id="terminal.reader.shellGroups" />
                <UntestedTag id="terminal.reader.shellSearch" />
              </div>
              <input type="search" className="terminal-files-shell-search" value={shellQuery}
                placeholder={t("terminal.readerFiles.shellSearch")} aria-label={t("terminal.readerFiles.shellSearch")}
                onChange={(event) => setShellQuery(event.target.value)}
                onKeyDown={(event) => {
                  // Esc empties the field before it closes anything.
                  if (event.key === "Escape" && shellQuery) {
                    event.stopPropagation();
                    setShellQuery("");
                  }
                }} />
              {shellGroups.length === 0 && <small className="terminal-files-shell-none">{t("terminal.readerFiles.shellNoMatch")}</small>}
              <div className="terminal-files-group terminal-files-shells" role="listbox" aria-label={t("terminal.readerFiles.shellsList")}>
                {shellGroups.map((group) => {
                  const open = openShown.has(group.key);
                  // A folded group stands for its shown command.
                  const holdsShown = !!shownShell && group.rows.some((row) => row.key === shellShown);
                  const here = steering && cursor === group.key;
                  const moment = chatMoment(group.rows[0].row.shell.at);
                  const label = t(SHELL_KIND_LABEL[group.kind]);
                  const preview = [...new Set(group.rows.map(({ act }) => actLabel(act, projectDir)))].slice(0, SHELL_PREVIEW).join(", ");
                  return <Fragment key={group.key}>
                    <button type="button" role="option" aria-selected={!open && holdsShown} aria-expanded={open}
                      className={["terminal-files-shell-group", open && "open", !open && holdsShown && "active", here && "steer-cursor"].filter(Boolean).join(" ")}
                      aria-current={here || undefined} data-steer-row={group.key}
                      title={t(open ? "terminal.readerFiles.shellKindHide" : "terminal.readerFiles.shellKindShow", { count: group.rows.length, kind: label })}
                      onClick={() => toggleGroup(group.key)}>
                      <ChevronRightIcon className="terminal-files-shell-chevron" />
                      <span className="terminal-files-shell-kind">{label}</span>
                      <small className="terminal-files-shell-count">{group.rows.length}</small>
                      {!open && <span className="terminal-files-shell-preview">{preview}</span>}
                      {moment && <small className="terminal-files-shell-time">{chatTime(moment, use24h)}</small>}
                    </button>
                    {open && group.rows.map((row) => {
                      const path = row.act.kind === "read" ? shellActPath(row.act, projectDir) : null;
                      const active = (shellShown === row.key && !!shownShell) || (!shownShell && !!path && !!file && file.path === path);
                      const here = steering && cursor === row.key;
                      return <ShellActButton key={row.key} row={row} projectDir={projectDir} opensFile={!!path} active={active}
                        here={here} use24h={use24h} onShow={() => showAct(row.key)} />;
                    })}
                  </Fragment>;
                })}
              </div>
            </>}
          </div>
        )}
        <div className="terminal-files-viewer" ref={viewerRef}>
          {fileAt >= 0 && grouped.length > 1 && <>
            {fileAt > 0 && (
              <button type="button" className="terminal-files-step terminal-files-step-prev"
                onClick={() => pick(grouped[fileAt - 1].entry)}
                title={t("terminal.readerFiles.prevFile")} aria-label={t("terminal.readerFiles.prevFile")}>
                <ChevronLeftIcon />
              </button>
            )}
            {fileAt < grouped.length - 1 && (
              <button type="button" className="terminal-files-step terminal-files-step-next"
                onClick={() => pick(grouped[fileAt + 1].entry)}
                title={t("terminal.readerFiles.nextFile")} aria-label={t("terminal.readerFiles.nextFile")}>
                <ChevronRightIcon />
              </button>
            )}
            <small className="terminal-files-step-count">
              {t("terminal.readerFiles.fileStep", { at: fileAt + 1, count: grouped.length })}
              <UntestedTag id="terminal.reader.fileStep" />
            </small>
          </>}
          {shownShell ? (
            <ShellCommand shell={shownShell} use24h={use24h} projectDir={projectDir}
              onShowFile={(path, line) => { showPath(path, line); }}
              canShow={(path) => !!internalViewerFor(entryFor(files, path), disabled)} />
          ) : !file ? (
            <div className="terminal-reader-empty">{t(files.length ? "terminal.readerFiles.pick"
              : linkRows.length ? "terminal.readerFiles.onlyLinks"
                : shellRows.length ? "terminal.readerFiles.onlyShells" : "terminal.readerFiles.empty")}</div>
          ) : viewer ? (
            <TexPdfHostContext.Provider value={texPdfHost}>
              <FileViewerPane key={file.path} viewer={viewer} path={file.path} projectId={projectId} visible={visible}
                tabKey={tabKey ? `${tabKey}#${file.path}` : undefined} />
            </TexPdfHostContext.Provider>
          ) : (
            <ViewlessFile key={file.path} entry={file} projectId={projectId} />
          )}
        </div>
      </div>
    </aside>
  );
}

/** What an act row names: a file under the tab's folder by its relative
 *  path, anything else as the command had it. */
function actLabel(act: ShellAct, projectDir: string): string {
  const path = act.kind === "read" || act.kind === "edit" || act.kind === "run" ? shellActPath(act, projectDir) : null;
  return (path && projectDir && relativePathWithin(projectDir, path)) || act.target;
}

/** The detail under an act: the lines read, where a search looked, a tool's
 *  arguments, what happened to a changed file. */
function useActDetail(): (act: ShellAct) => string | null {
  const t = useT();
  return (act) => {
    if (act.dir && act.kind === "read") return t("terminal.readerFiles.shellFolder");
    if (act.last) return t("terminal.readerFiles.shellLast", { count: act.last });
    if (act.lines) {
      const { from, to } = act.lines;
      if (to === 0) return t("terminal.readerFiles.shellLinesFrom", { from });
      if (to === from) return t("terminal.readerFiles.shellLine", { line: from });
      return t("terminal.readerFiles.shellLines", { from, to: to ?? from });
    }
    if (act.kind === "search" && act.more) return t("terminal.readerFiles.shellIn", { where: act.more });
    if (act.kind === "edit" && act.verb) {
      const verb = t(SHELL_VERB_LABEL[act.verb]);
      return act.more ? t("terminal.readerFiles.shellFrom", { verb, from: act.more }) : verb;
    }
    if (act.kind === "run" && act.more) return act.more;
    return null;
  };
}

/** One act of a command under its kind's header: what it opened, searched,
 *  ran or changed, then the detail, the agent's words and the time. */
function ShellActButton({ row: { key, act, row }, projectDir, opensFile, active, here, use24h, onShow }: {
  row: ShellActRow;
  projectDir: string;
  /** A click shows the file it opened rather than its command. */
  opensFile: boolean;
  active: boolean;
  here: boolean;
  use24h?: boolean;
  onShow: () => void;
}) {
  const t = useT();
  const detail = useActDetail()(act);
  const { shell } = row;
  const moment = chatMoment(shell.at);
  const firstLine = shell.command.split("\n", 1)[0];
  const describe = act.kind === "run" || act.kind === "git" || act.kind === "other";
  return (
    <button type="button" role="option" aria-selected={active}
      className={["terminal-files-link", "terminal-files-shell-member", active && "active", here && "steer-cursor"].filter(Boolean).join(" ")}
      aria-current={here || undefined} data-steer-row={key}
      title={`${t(opensFile ? "terminal.readerFiles.shellShowFile" : "terminal.readerFiles.shellShow")}\n$ ${firstLine}${shell.description ? `\n${shell.description}` : ""}`}
      onClick={onShow}>
      <span className="terminal-files-link-main">
        <span className="terminal-files-shell-line">{actLabel(act, projectDir)}</span>
      </span>
      {(detail || (describe && shell.description) || moment || shell.background) && (
        <small className="terminal-files-link-meta">
          {detail && <span className={act.kind === "run" ? "terminal-files-shell-args" : undefined}>{detail}</span>}
          {describe && shell.description && <span className="terminal-files-link-label">{shell.description}</span>}
          {shell.background && <span>{t("terminal.readerFiles.shellBackground")}</span>}
          {moment && <span>{chatTime(moment, use24h)}</span>}
        </small>
      )}
    </button>
  );
}

/** A shell command picked in the list, whole: the agent's few words on it,
 *  when it ran, the command line itself with a Copy button, and the files it
 *  named (read, changed or run), each shown in the viewer half on a click.
 *  Shown only — nothing here runs it. */
function ShellCommand({ shell, use24h, projectDir, onShowFile, canShow }: {
  shell: RunningShell;
  use24h?: boolean;
  projectDir: string;
  onShowFile: (path: string, line?: number) => void;
  canShow: (path: string) => boolean;
}) {
  const t = useT();
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  const moment = chatMoment(shell.at);
  // Each file once, in the order the command names them; a removed one too
  // (the viewer then says it is gone).
  const named = new Map<string, { label: string; line?: number }>();
  for (const act of shellActsOf(shell.command)) {
    if (act.kind !== "read" && act.kind !== "edit" && act.kind !== "run") continue;
    const path = shellActPath(act, projectDir);
    if (path && !named.has(path) && canShow(path)) named.set(path, { label: actLabel(act, projectDir), line: act.lines?.from });
  }
  return (
    <div className="terminal-files-shell">
      <div className="terminal-files-shell-head">
        <span className="terminal-reader-shell-mark" aria-hidden="true">$</span>
        <strong>{shell.description || t("terminal.readerFiles.shellTitle")}</strong>
        {moment && <small>{chatTime(moment, use24h)}</small>}
        {shell.background && <small>{t("terminal.readerFiles.shellBackground")}</small>}
        <button type="button" className="terminal-reader-earlier"
          onClick={() => { void copyText(shell.command).then(() => setCopied("done"), () => setCopied("failed")); }}>
          {t(copied === "done" ? "terminal.readerFiles.shellCopied" : "terminal.readerFiles.shellCopy")}
        </button>
      </div>
      <pre className="terminal-reader-question-context terminal-reader-shell-command">{shell.command}{shell.cut && "…"}</pre>
      {shell.cut && <small>{t("terminal.readerFiles.shellCut")}</small>}
      {copied === "failed" && <small role="alert">{t("terminal.readerFiles.shellCopyFailed")}</small>}
      {named.size > 0 && (
        <div className="terminal-files-shell-files" role="group" aria-label={t("terminal.readerFiles.shellFiles")}>
          <small>{t("terminal.readerFiles.shellFiles")}</small>
          {[...named].map(([path, { label, line }]) => (
            <button type="button" key={path} className="terminal-reader-earlier" title={path} onClick={() => onShowFile(path, line)}>
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A file no in-app viewer shows (a .blend the agent was asked to send): its
 *  name, folder and size, and the two ways out of the app the user picks —
 *  its own app (asked first, launchers refused: `openFile`) or the folder in
 *  the OS file manager. Never opened on the chat click alone. */
function ViewlessFile({ entry, projectId }: { entry: FileEntry; projectId: string | null }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const folder = dirname(entry.path);
  const fail = (path: string) => (err: unknown) => setError(openErrorText(err, path));
  return (
    <div className="terminal-reader-empty terminal-files-viewless">
      <UntestedTag id="terminal.reader.viewlessFiles" />
      <strong title={entry.path}>{entry.name}</strong>
      <small title={folder}>{folder} · {formatBytes(entry.size)}</small>
      <p>{t("terminal.readerFiles.noViewer")}</p>
      <div className="terminal-files-viewless-actions">
        <button type="button" className="terminal-reader-earlier"
          onClick={() => { setError(null); void useWindowsStore.getState().openFile(entry.path, undefined, projectId, "reader_files").catch(fail(entry.path)); }}>
          {t("terminal.readerFiles.openOutside")}
        </button>
        <button type="button" className="terminal-reader-earlier"
          onClick={() => { setError(null); void invoke("open_in_file_manager", { path: folder }).catch(fail(folder)); }}>
          {t("terminal.readerFiles.showFolder")}
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
