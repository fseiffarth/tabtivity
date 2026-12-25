import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { Terminal } from "@xterm/xterm";
import { WebLinksAddon } from "@xterm/addon-web-links";
import type { useT } from "../../lib/i18n";
import { splitPtyId } from "../../stores/activity";
import { ROOT_SCOPE } from "../../lib/terminal/ptyId";
import { findWrappedUrls } from "../../lib/terminal/terminalUrls";
import { openPathLink, revealInSidePanel, sidePanelRevealOf } from "../../lib/terminal/pathLinks";
import { registerPathLinkProvider } from "../../lib/terminal/pathLinkProvider";
import type { usePathLinkContext } from "../../lib/terminal/usePathLinkContext";
import { relativePathWithin } from "../../lib/paths";
import { hintPictureOf, type PathLinkHover } from "./PathLinkHint";
import type { TerminalDisposables } from "./terminalViewLife";

/** How far above a hovered row a hard-wrapped URL may have started. */
const WRAPPED_URL_LOOKBACK_ROWS = 40;
/** How long a click on a link waits before opening it: a second click in that
 *  time makes it a double-click, which copies the link instead. */
const LINK_OPEN_DELAY_MS = 300;

/** The links of a terminal pane: web addresses, wrapped ones, file paths.
 *
 *  A click on a link opens it once the double-click window has passed; a
 *  double-click copies it instead (see `onMouseDownCapture`, which takes the
 *  second press away from xterm and from the agent pane's paste). xterm
 *  activates a link on each release, so the double-click's second release
 *  (`detail` 2) is ignored here. The hovered link is tracked because the
 *  second press has to know it is on one before xterm sees it. Opening
 *  always asks first (`openExternalUrl`). */
export function createTerminalLinks({ id, projectId, cwd, openLinkRef, pathLinkContextRef, tRef, setPathHover }: {
  id: string;
  projectId: string | null;
  cwd: string;
  openLinkRef: MutableRefObject<(url: string) => Promise<void>>;
  pathLinkContextRef: MutableRefObject<ReturnType<typeof usePathLinkContext>>;
  tRef: MutableRefObject<ReturnType<typeof useT>>;
  setPathHover: Dispatch<SetStateAction<PathLinkHover | null>>;
}) {
  let hoveredLink: string | null = null;
  let linkOpenTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelLinkOpen = () => {
    if (linkOpenTimer) clearTimeout(linkOpenTimer);
    linkOpenTimer = null;
  };
  const activateLink = (event: MouseEvent, url: string) => {
    if (event.detail > 1) return;
    cancelLinkOpen();
    linkOpenTimer = setTimeout(() => {
      linkOpenTimer = null;
      void openLinkRef.current(url).catch(() => {});
    }, LINK_OPEN_DELAY_MS);
  };
  const linkHover = {
    hover: (_e: MouseEvent, url: string) => {
      hoveredLink = url;
    },
    leave: () => {
      hoveredLink = null;
    },
  };
  /** Register the providers on a terminal, once it is built. */
  const registerLinks = (term: Terminal, termDisposables: TerminalDisposables) => {
    const links = new WebLinksAddon(activateLink, linkHover);
    // A URL an agent CLI cut across rows with hard newlines (a sign-in link,
    // above all) is one link on every row it covers, opened whole. Registered
    // before the web-links addon because the first provider with a link at the
    // cell wins. It also recognizes single-row internal navigation URLs.
    termDisposables.push(term.registerLinkProvider({
      provideLinks(row, reply) {
        const buf = term.buffer.active;
        const y = row - 1;
        const hits = findWrappedUrls((n) => buf.getLine(n), term.cols, y - WRAPPED_URL_LOOKBACK_ROWS, y).filter(
          (u) => u.start.y <= y && u.end.y >= y,
        );
        if (!hits.length) return reply(undefined);
        reply(
          hits.map((u) => ({
            range: { start: { x: u.start.x + 1, y: u.start.y + 1 }, end: { x: u.end.x, y: u.end.y + 1 } },
            text: u.url,
            activate: activateLink,
            hover: (e: MouseEvent) => linkHover.hover(e, u.url),
            leave: linkHover.leave,
          })),
        );
      },
    }));
    // A file path the program printed opens the file's tab, on the same click
    // (after the double-click window) — no question first, since it only ever
    // opens an in-app viewer of a file inside the tab's folder or project; a
    // double-click copies it, like a URL. Ctrl (⌘) + click shows it in the
    // side panel's file tree — where that panel cannot (a popout, a path
    // outside the project), in a new subwindow.
    termDisposables.push(registerPathLinkProvider(term, () => pathLinkContextRef.current, {
      activate: (event, entry, at) => {
        if (event.detail > 1) return;
        cancelLinkOpen();
        setPathHover(null);
        const newSubwindow = event.ctrlKey || event.metaKey;
        linkOpenTimer = setTimeout(() => {
          linkOpenTimer = null;
          const ctx = pathLinkContextRef.current;
          const owner = splitPtyId(id);
          const linkScope = owner?.scope ?? ROOT_SCOPE;
          if (newSubwindow && revealInSidePanel(entry, { scope: linkScope, projectId, projectDir: ctx.projectDir })) return;
          openPathLink(entry, at, {
            scope: linkScope, projectId, projectDir: ctx.projectDir, cwd, disabled: ctx.disabled,
            t: tRef.current, newSubwindow, fromTab: owner?.key,
          });
        }, LINK_OPEN_DELAY_MS);
      },
      hover: (event, entry, at, text) => {
        hoveredLink = text;
        const ctx = pathLinkContextRef.current;
        const name = relativePathWithin(ctx.projectDir || cwd, entry.path) || entry.path;
        const sidePanel = sidePanelRevealOf(entry, { scope: splitPtyId(id)?.scope ?? ROOT_SCOPE, projectId, projectDir: ctx.projectDir }) !== null;
        // A local project routes the picture's read; elsewhere it is a plain local read.
        const picture = hintPictureOf(entry, ctx.projectDir ? projectId ?? null : null);
        setPathHover({ left: event.clientX, top: event.clientY - 4, name, line: at.line, isDir: entry.is_dir, sidePanel, picture });
      },
      leave: () => {
        hoveredLink = null;
        setPathHover(null);
      },
    }));
    // OSC 8 hyperlinks (a link whose text is not its URL) take the same path;
    // xterm's own handler would ask with a native box and `window.open` it.
    term.options.linkHandler = { activate: activateLink, hover: linkHover.hover, leave: linkHover.leave };
    term.loadAddon(links);
  };
  return { registerLinks, cancelLinkOpen, hoveredLinkNow: () => hoveredLink };
}
