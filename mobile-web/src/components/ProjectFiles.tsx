import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FolderIcon } from "../../../src/components/common/icons/Icon";
import { useT } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { installFocusSwipe } from "../terminal/focusSwipe";
import { FilesLibrary } from "./FilesLibrary";
import { TabSearchBox } from "./TabSearch";
import type { FilesSide, TabHit } from "../api";
import { readFilesSide, rememberFilesSide } from "../filesPlace";
import type { MarkupNewTab, MarkupTarget } from "./OutboxViewer";
import { useBackLayer } from "../backStack";

export { FileGlyph, asViewerFile } from "./FilesLibrary";

/**
 * The project's drawer from the right edge: the project screen opens it on a
 * right→left swipe or its header's ☰, and a left→right swipe over it (or a
 * tap beside it) puts it away. It holds the project's menu (`menu`: 🖼 the
 * agent's files, ⎇ Git) and, while the desktop's "Project files on the phone"
 * switch is on (`browse`), a **Files** row that opens the full-screen
 * library (`FilesLibrary`, #31bo); ‹ Back at the library's root comes back
 * here.
 *
 * With no menu of its own (a tab's Focus view) the drawer would hold Files
 * alone, so the library opens straight away and closing it closes both; the
 * project screen's 🔍 (`search`) goes straight to it too, with its search box
 * in focus. While only the desktop's switch keeps the files away (`filesOff`)
 * the drawer says so.
 *
 * A remote project's library may have two sides (`here`, `host`): with both,
 * it opens on the one it was last put away on (`readFilesSide`), and its
 * root's switch moves between them.
 */
export function ProjectFiles({ projectId, label, onClose, markup, showTab, linked, markups, menu, browse = true, search = false, onTab, filesOff = false, here = true, host = false, hostLabel, docked = false }: {
  projectId: string;
  /** The project's name, the drawer's heading and the library root's title. */
  label: string;
  onClose: () => void;
  /** Passed on to the library: an agent tab's offers **Mark up** on its PDFs
   * and pictures; the project screen's passes none (it has no chat). */
  markup?: Omit<MarkupTarget, "projectId" | "place" | "folder" | "refresh">;
  /** With no `markup`, Mark up's Submit opens a new agent tab, and the
   * view's Open tab button shows it through this (`MarkupNewTab`). */
  showTab?: MarkupNewTab["show"];
  /** The agent tab a file's card sends its marks to (`MarkupNewTab`). */
  linked?: MarkupNewTab["linked"];
  /** The project's open markups (`MarkupsSheet`): a row above Files, its
   * count, how many wait on the reader, and what opens the sheet. */
  markups?: { count: number; waiting: number; open: () => void };
  /** The project screen's own rows (＋ New tab, the agent's files, Git),
   * above the Files row; the drawer is then headed by the project's name. */
  menu?: ReactNode;
  /** False while the desktop's "Project files on the phone" switch is off:
   * the drawer holds `menu` alone, with no Files row. */
  browse?: boolean;
  /** Straight to the library, its search box in focus; with no library to
   * open, the drawer holds a box for the project's tabs instead. */
  search?: boolean;
  /** The search finds the project's tabs too, and this opens one. */
  onTab?: (tab: TabHit) => void;
  /** `browse` is false because of the desktop's switch: the drawer says so. */
  filesOff?: boolean;
  /** This computer's folder is there to browse (a remote project's mirror
   * may not be yet). */
  here?: boolean;
  /** The remote project's tree on its host is there too (`host_files`). */
  host?: boolean;
  /** What the root's switch calls the remote side (`host_label`). */
  hostLabel?: string;
  /** Standing as a pane beside the chat (a landscape tablet): the chat behind
   * stays usable, so the library is no modal dialog. */
  docked?: boolean;
}) {
  const t = useT();
  const both = here && host;
  const [side, setSide] = useState<FilesSide>(() => both ? readFilesSide(projectId) : host && !here ? "host" : "here");
  const pickSide = useCallback((next: FilesSide) => {
    rememberFilesSide(projectId, next);
    setSide(next);
  }, [projectId]);
  const direct = ((!menu && !markups) || search) && browse;
  const [library, setLibrary] = useState(direct);
  const closeLibrary = useCallback(() => setLibrary(false), []);
  const drawer = useRef<HTMLElement | null>(null);
  const libraryShown = library && browse;
  // The library takes Back while it is up (`FilesLibrary`).
  useBackLayer(onClose, !libraryShown);

  useEffect(() => {
    if (libraryShown) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [libraryShown, onClose]);

  useEffect(() => {
    // Remounted with the drawer after the library closed, hence `libraryShown`.
    const host = drawer.current;
    if (libraryShown || !host) return;
    return installFocusSwipe(host, { onSwipeRight: onClose, onSwipeLeft: () => {} });
  }, [libraryShown, onClose]);

  if (libraryShown) {
    return <FilesLibrary key={side} projectId={projectId} label={label} onClose={direct ? onClose : closeLibrary}
      markup={markup} showTab={showTab} linked={linked} side={side} onSide={both ? pickSide : undefined} hostLabel={hostLabel} focusSearch={search} onTab={onTab} docked={docked} />;
  }

  return <div className="sheet-backdrop files-drawer-backdrop" role="presentation" onClick={onClose}>
    <section ref={drawer} className="option-sheet project-files" role="dialog" aria-modal="true" aria-label={menu ? label : t("mobile.files.title")} onClick={(event) => event.stopPropagation()}>
      <header>
        <button className="files-close" onClick={onClose} aria-label={t("mobile.files.close")}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
        <h2>{menu ? label : t("mobile.files.title")}</h2>
        <span className="files-close" aria-hidden="true" />
      </header>
      {search && !browse && onTab && <TabSearchBox projectId={projectId} onOpen={onTab} />}
      {menu}
      {filesOff && <p className="sheet-note">{t("mobile.project.filesOff")}{isUntested("mobile.project.filesOff") && <> <span className="untested">{t("mobile.newTab.untested")}</span></>}</p>}
      {markups && <div className="option-list drawer-menu">
        <button className="drawer-markups" onClick={markups.open}>
          <span aria-hidden="true" className="project-menu-icon">✎</span>
          <span><strong>{t("mobile.markups.drawer")}</strong>{markups.waiting > 0 && <small>{t("mobile.markups.drawerWaiting", { count: markups.waiting })}</small>}{isUntested("mobile.markup.nav") && <span className="untested">{t("mobile.newTab.untested")}</span>}</span>
          <small className="project-menu-count">{markups.count}</small>
        </button>
      </div>}
      {browse && <div className="option-list drawer-menu">
        <button className="drawer-files" onClick={() => setLibrary(true)} aria-label={t("mobile.files.library.open")}>
          <span aria-hidden="true" className="project-menu-icon"><FolderIcon /></span>
          <span><strong>{t("mobile.files.title")}</strong>{isUntested("mobile.files.browse") && <span className="untested">{t("mobile.newTab.untested")}</span>}</span>
          <svg className="files-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </button>
      </div>}
    </section>
  </div>;
}
