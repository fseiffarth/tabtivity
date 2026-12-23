import { useCallback, useContext, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type DragEvent as ReactDragEvent, type RefObject } from "react";
import { useT } from "../../lib/i18n";
import { readerRequest } from "../../lib/agents/agentReader";
import type { TabEntry } from "../../stores/tabs";
import { sentPaths } from "./readerEvents";
import { shellFileUses } from "./TerminalReaderFiles";
import { startFilePointerDrag } from "../files/fileTreeDrag";
import { FileDropContext } from "../files/fileDropContext";
import { setLinkDragData } from "../../lib/terminal/linkDrag";
import { useEditorJumpStore } from "../../stores/viewers/editorJump";
import { hintPictureOf, type PathLinkHover } from "./PathLinkHint";
import { PATH_LINK_ATTR, isLinkable, openPathLink, resolvePathCandidates, revealInSidePanel, sidePanelRevealOf, unknownPaths } from "../../lib/terminal/pathLinks";
import { usePathLinkContext } from "../../lib/terminal/usePathLinkContext";
import { relativePathWithin } from "../../lib/paths";
import { internalViewerFor, type FileEntry } from "../../lib/viewers/fileUtils";
import { ARTIFACT_ATTR, chatLinkUrl } from "../../../mobile-web/src/terminal/answerMarkdown";
import { parseAppLink } from "../../lib/navigation/appLinks";
import type { RunningShell } from "../../../mobile-web/src/api";

export const NO_SHELLS: readonly RunningShell[] = [];

/** The chat's links: file paths looked up once each (`learnPaths`, `ReaderTurn`'s
 * `PathLinksContext`), web links and Antigravity plans, with the one click,
 * key, drag and hover handler set the message list carries; and the file the
 * Data tab shows. */
export function useReaderPathLinks({ scope, tabKey, tabRef, cwd, tabDir, projectId, localOnly, remoteHost, onShowFiles, onOpenUrl }: {
  scope: string;
  tabKey: string;
  tabRef: RefObject<TabEntry | undefined>;
  cwd: string | undefined;
  /** The folder the agent runs in. */
  tabDir: string;
  projectId: string | null;
  localOnly: boolean;
  /** The host the tab runs on, whose files the links name. */
  remoteHost: string | null;
  onShowFiles?: () => void;
  onOpenUrl?: (url: string) => void;
}) {
  const t = useT();
  const pathContext = usePathLinkContext(projectId, tabDir, localOnly);
  const pathContextRef = useRef(pathContext);
  pathContextRef.current = pathContext;
  const [pathLinks, setPathLinks] = useState<ReadonlyMap<string, FileEntry | null>>(() => new Map());
  const pathLinksRef = useRef(pathLinks);
  const [pathHover, setPathHover] = useState<PathLinkHover | null>(null);
  const [artifact, setArtifact] = useState<{ target: string; request: Record<string, unknown> } | null>(null);
  /** The file the Files tab shows: the last one clicked in the chat or picked there. */
  const [filePicked, setFilePicked] = useState<FileEntry | null>(null);
  /** Show a file in the Files tab, at the line a link named. */
  const showInFiles = (entry: FileEntry, at: { line?: number; column?: number } = {}) => {
    setFilePicked(entry);
    onShowFiles?.();
    if (at.line) useEditorJumpStore.getState().requestJump(entry.path, at.line, at.column ?? 0);
  };
  const filesTabRef = useRef(!!onShowFiles);
  filesTabRef.current = !!onShowFiles;
  const shellBaseRef = useRef("");
  shellBaseRef.current = tabDir || pathContext.projectDir;
  // The files the shell commands wrote or printed are learnt too, by full
  // path: the Files list counts them though no message names them.
  const learnPaths = useCallback(async (entries: readonly { text: string }[], shells: readonly RunningShell[] = NO_SHELLS) => {
    const known = pathLinksRef.current;
    const ask = new Set(unknownPaths(entries.map((entry) => entry.text), known));
    for (const path of shellFileUses(shells, shellBaseRef.current).keys()) if (!known.has(path)) ask.add(path);
    for (const path of sentPaths(shells, shellBaseRef.current)) if (!known.has(path)) ask.add(path);
    if (!ask.size) return;
    const ctx = pathContextRef.current;
    const found = ctx.bases.length ? await resolvePathCandidates(ctx.bases, [...ask]) : new Map<string, FileEntry>();
    const next = new Map(pathLinksRef.current);
    for (const path of ask) {
      const entry = found.get(path);
      // A file no in-app viewer shows (a .blend, a .step) is still a link
      // while the Files tab is offered: a click shows it there, where it can be
      // opened outside the app on the user's word — `tabtivity-send` points the
      // desktop at any project file. Without that tab it stays plain text.
      const shown = entry && (isLinkable(entry, ctx.projectDir, ctx.disabled) || (filesTabRef.current && !entry.is_dir));
      next.set(path, shown ? entry : null);
    }
    pathLinksRef.current = next;
    setPathLinks(next);
  }, []);
  const pathLinkAt = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<HTMLElement>(`[${PATH_LINK_ATTR}]`) : null;
  // Ctrl (⌘) + click or Enter opens the file in a new subwindow.
  const openPathAt = (el: HTMLElement, newSubwindow: boolean) => {
    const entry = pathLinksRef.current.get(el.getAttribute(PATH_LINK_ATTR) ?? "");
    if (!entry) return;
    const ctx = pathContextRef.current;
    setPathHover(null);
    const at = { line: Number(el.dataset.line) || undefined, column: Number(el.dataset.column) || undefined };
    // Ctrl+click shows it in the side panel's file tree where that panel can.
    // Otherwise a file opens in the Files tab; a folder, or Ctrl+click, still
    // as a tab — except a file no in-app viewer shows, which has no tab to open.
    if (newSubwindow && revealInSidePanel(entry, { scope, projectId, projectDir: ctx.projectDir })) return;
    if (onShowFiles && !entry.is_dir && (!newSubwindow || !internalViewerFor(entry, ctx.disabled))) {
      showInFiles(entry, at);
      return;
    }
    openPathLink(entry, at, { scope, projectId, projectDir: ctx.projectDir, cwd: tabDir, disabled: ctx.disabled, t, newSubwindow, fromTab: tabKey });
  };
  // A web link (`dressWebLink`) never opens straight away: `onOpenUrl` asks
  // first, naming the address, as a link the terminal printed does.
  const openWebAt = (target: EventTarget | null): boolean => {
    const app = onOpenUrl && target instanceof Element ? target.closest<HTMLElement>(".md-link[data-app-link]") : null;
    const appUrl = app?.getAttribute("data-app-link");
    if (appUrl && parseAppLink(appUrl)) {
      setPathHover(null);
      onOpenUrl?.(appUrl);
      return true;
    }
    const el = onOpenUrl && target instanceof Element ? target.closest<HTMLElement>(".web-link[data-href]") : null;
    const url = el ? chatLinkUrl(el.getAttribute("data-href")) : null;
    if (!url) return false;
    setPathHover(null);
    onOpenUrl?.(url);
    return true;
  };
  // A link to a plan the Antigravity chat wrote (`data-artifact`) opens its
  // text in a read-only dialog; the backend reads only this tab's own chat's
  // folder (`ReaderArtifactDialog`).
  const openArtifactAt = (target: EventTarget | null): boolean => {
    const name = target instanceof Element ? target.closest(`[${ARTIFACT_ATTR}]`)?.getAttribute(ARTIFACT_ATTR) : null;
    const current = tabRef.current;
    if (!name || !current) return false;
    setPathHover(null);
    setArtifact({ target: name, request: readerRequest(scope, current, cwd, undefined, 0) ?? {} });
    return true;
  };
  // Inside a popout, a dragged file link's drop goes through its controller.
  const fileDrop = useContext(FileDropContext);
  // When a file link's drag last ended: the click its release fires is swallowed.
  const dragClickGuard = useRef(0);
  // A file link drags like a Data row (`startFilePointerDrag`): onto a tab
  // bar or pane as a tab, out of the window as a copy into another app.
  const onPathPointerDown = (event: ReactPointerEvent) => {
    const el = pathLinkAt(event.target);
    const entry = el ? pathLinksRef.current.get(el.getAttribute(PATH_LINK_ATTR) ?? "") : null;
    if (!entry) return;
    const ctx = pathContextRef.current;
    startFilePointerDrag(event, entry, {
      projectId, projectDir: ctx.projectDir || tabDir, disabled: ctx.disabled, host: !!remoteHost, fileDrop, dragClickGuard,
    });
  };
  const webLinkAt = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<HTMLElement>(".web-link[data-href]") : null;
  // A web link drags its address out (HTML5: a browser, a mail, a text box);
  // `draggable` is set on the first hover, the chat's markup has none.
  const onPathDragStart = (event: ReactDragEvent) => {
    const url = chatLinkUrl(webLinkAt(event.target)?.getAttribute("data-href"));
    if (!url) return;
    setPathHover(null);
    setLinkDragData(event.dataTransfer, url);
  };
  const onPathClick = (event: ReactMouseEvent) => {
    if (Date.now() - dragClickGuard.current < 400) {
      event.preventDefault();
      return;
    }
    if (openWebAt(event.target) || openArtifactAt(event.target)) {
      event.preventDefault();
      return;
    }
    const el = pathLinkAt(event.target);
    if (!el) return;
    event.preventDefault();
    openPathAt(el, event.ctrlKey || event.metaKey);
  };
  const onPathKey = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (openWebAt(event.target) || openArtifactAt(event.target))) {
      event.preventDefault();
      return;
    }
    const el = event.key === "Enter" ? pathLinkAt(event.target) : null;
    if (!el) return;
    event.preventDefault();
    openPathAt(el, event.ctrlKey || event.metaKey);
  };
  const onPathOver = (event: ReactMouseEvent) => {
    const web = webLinkAt(event.target);
    if (web && !web.draggable && chatLinkUrl(web.getAttribute("data-href"))) web.draggable = true;
    const el = pathLinkAt(event.target);
    const entry = el ? pathLinksRef.current.get(el.getAttribute(PATH_LINK_ATTR) ?? "") : null;
    if (!el || !entry) return;
    const rect = el.getBoundingClientRect();
    setPathHover({
      left: rect.left,
      top: rect.top,
      name: relativePathWithin(pathContextRef.current.projectDir || tabDir, entry.path) || entry.path,
      line: Number(el.dataset.line) || undefined,
      isDir: entry.is_dir,
      viewless: !entry.is_dir && !internalViewerFor(entry, pathContextRef.current.disabled),
      sidePanel: sidePanelRevealOf(entry, { scope, projectId, projectDir: pathContextRef.current.projectDir }) !== null,
      picture: hintPictureOf(entry, pathContextRef.current.projectDir ? projectId ?? null : null),
    });
  };
  const onPathOut = (event: ReactMouseEvent) => {
    const el = pathLinkAt(event.target);
    if (el && pathLinkAt(event.relatedTarget) !== el) setPathHover(null);
  };
  const openInboxRef = useRef<(entry: FileEntry) => void>(() => undefined);
  openInboxRef.current = (entry) => {
    if (onShowFiles && !entry.is_dir) {
      showInFiles(entry);
      return;
    }
    openFileAsTab(entry, false);
  };
  /** A file as its viewer tab (Files' ↗, Ctrl+click: a new subwindow). */
  const openFileAsTab = (entry: FileEntry, newSubwindow: boolean) => {
    const ctx = pathContextRef.current;
    openPathLink(entry, {}, { scope, projectId, projectDir: ctx.projectDir, cwd: tabDir, disabled: ctx.disabled, t, newSubwindow, fromTab: tabKey });
  };
  const openInboxEntry = useCallback((entry: FileEntry) => openInboxRef.current(entry), []);
  return {
    pathContext, pathLinks, learnPaths, pathHover, setPathHover, artifact, setArtifact, filePicked, setFilePicked,
    openFileAsTab, openInboxEntry,
    onPathClick, onPathPointerDown, onPathDragStart, onPathKey, onPathOver, onPathOut,
  };
}
