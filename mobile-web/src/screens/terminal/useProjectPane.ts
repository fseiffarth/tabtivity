// What stands beside the phone's chat on a tablet: the pane (an agent's
// overview or the project's files), the rail of the project's tabs, and what
// the project's detail says about both.
// Setters the screen passes on are stable, so where `exhaustive-deps` cannot
// tell, the rule is disabled at the site.
import { type OverviewMode } from "../../components/ChatOverview";
import {
  RAIL_WIDE_QUERY, railLayout, railOffered, rememberedRailTabs, rememberRailTabs, sameRailTabs,
} from "../../chatRail";
import { useVisiblePoll } from "../../visiblePoll";
import { useCallback, useEffect, useRef, useState } from "react";
import { getProjectDetail, PROJECT_DETAIL_POLL, type TabRow } from "../../api";
import { readFlag, readOverviewPane, writeFlag, type TerminalViewChoice } from "../../prefs";
import { PHONE_LANDSCAPE_QUERY, useTier } from "../../useTier";
import { useMediaQuery } from "../../useMediaQuery";
import { useFilesFull } from "../../components/FilesFull";
import { cachedWheelData } from "../../wheel/wheelCache";

/** How often a chat without the tablet's tabs rail rereads the project detail,
 * for its own tab's label: a rename since opening reaches the header. */
const TAB_LABEL_POLL = 15_000;
export function useProjectPane({ tab, project, bare, openTab, listed = false }: {
  tab: TabRow;
  project: string | undefined;
  bare: boolean;
  openTab?: (tab: TabRow) => void;
  /** Home's list can stand beside the chat: no rail of the tabs as well. */
  listed?: boolean;
}) {
  /** The project's name while the desktop's "Project files on the phone"
   * switch is on for it (`detail.files`) — null while off, or unknown. */
  const [filesLabel, setFilesLabel] = useState<string | null>(null);
  /** Which sides the drawer's library has (`detail.files`, `detail.host_files`). */
  const [filesSides, setFilesSides] = useState<{ here: boolean; host: boolean; hostLabel?: string }>({ here: true, host: false });
  /** The desktop's "Desktop pictures on the phone" switch is off
   * (`detail.desktop_images === false`): the ＋ sheet drops its Desktop tile.
   * Unknown or an older desktop keeps it, and the routes' own refusal says why. */
  const [desktopImagesOff, setDesktopImagesOff] = useState(false);
  /** The files drawer, the project screen's own, opened here by a right→left
   * swipe over the output. */
  /** The tablet tier (`useTier`): a tablet's header carries the model and the
   * queue, and the landscape one docks the files beside the chat. The screen
   * itself never branches on it, so a turn of the iPad changes attributes and
   * a few header buttons, not the tree the socket, draft and scroll live in. */
  const tier = useTier();
  const tablet = tier !== "phone";
  const splitTier = tier === "split";
  /** A phone on its side: the Chat view reads at the whole width with the
   * composer docked on the right (style.css); here only for its untested pill. */
  const phoneLandscape = useMediaQuery(PHONE_LANDSCAPE_QUERY);
  const splitRef = useRef(splitTier);
  splitRef.current = splitTier;
  /** The project's name, for the tablet header's line over the tab's. */
  const [projectName, setProjectName] = useState<string | null>(null);
  /** The name in the head, from the wheel's list until the project answers. */
  const headProject = projectName ?? cachedWheelData()?.rows.find((row) => row.id === project)?.label ?? null;
  /** An agent tab of a project (not Tabby's chat) has the session overview
   * in the pane beside a landscape chat, which switches to the files library;
   * any other tab's pane is the library alone. */
  const overviewPane = tab.kind === "agent" && !!project && !bare;
  /** The pane on the right of a landscape tablet's chat (`ChatOverview`),
   * open or closed as this device left it (`chatOverviewPane`); a shell's
   * opens with its library, but not at full screen, over the shell. */
  const filesFull = useFilesFull();
  const filesFullRef = useRef(filesFull);
  filesFullRef.current = filesFull;
  const [paneOpen, setPaneOpen] = useState(() => splitTier && readOverviewPane() && (overviewPane || !filesFull));
  /** The project's files (`ProjectFiles`): in landscape the library in that
   * pane, anywhere else the drawer over the chat, opened and closed as ever. */
  const [filesOpen, setFilesOpen] = useState(() => splitTier && !overviewPane && paneOpen);
  const filesOpenRef = useRef(filesOpen);
  filesOpenRef.current = filesOpen;
  /** The library's own close: in an agent's pane, back to the overview; a
   * shell's pane closes with it, and stays closed. */
  const closeFiles = useCallback(() => {
    setFilesOpen(false);
    if (splitRef.current && !overviewPane) {
      setPaneOpen(false);
      writeFlag("chatOverviewPane", false);
    }
  }, [overviewPane]);
  /** The header's pane button. Closing puts the library away with it. */
  const togglePane = () => {
    const next = !paneOpen;
    setPaneOpen(next);
    writeFlag("chatOverviewPane", next);
    setFilesOpen(next && !overviewPane);
  };
  /** The overview's Project files (and a swipe over the output). */
  const openFiles = useCallback(() => {
    setFilesOpen(true);
    if (splitRef.current) setPaneOpen(true);
  }, []);
  // A turn of the screen brings the pane back as this device left it in
  // landscape (a drawer already open stays, as the library in it) and puts
  // the files away elsewhere, where they would be a full-screen drawer over
  // the chat — unless a file or a markup view is open in them (or tucked away
  // from them): that stays, as the drawer. Neither writes the preference.
  const tierSeen = useRef(tier);
  useEffect(() => {
    if (tierSeen.current === tier) return;
    const was = tierSeen.current;
    tierSeen.current = tier;
    if (tier === "split") {
      const open = (readOverviewPane() && (overviewPane || !filesFullRef.current)) || filesOpenRef.current;
      setPaneOpen(open);
      if (!overviewPane) setFilesOpen(open);
    } else if (was === "split" && !document.querySelector(".markup-host.away, .markup-host .outbox-viewer")) setFilesOpen(false);
  }, [tier, overviewPane]);
  /** The project's tabs, for the rail beside a landscape tablet's chat and
   * the strip under a portrait one's header (`ChatTabsRail`): read with the
   * project's detail below, and while the rail is on screen at the project
   * screen's cadence. The last list of the project stands in until then. */
  const [railTabs, setRailTabs] = useState<readonly TabRow[] | null>(() => rememberedRailTabs(project));
  /** The tab's label as the desktop names it now. `tab` is the row this
   *  screen opened with, so a rename since — the agent's own `tab_rename`, the
   *  desktop's, the phone's — showed only after leaving and coming back. Taken
   *  from fresh reads alone: the remembered rail list can be older than `tab`. */
  const [tabLabel, setTabLabel] = useState(tab.label);
  const takeRailTabs = useCallback((tabs: readonly TabRow[] | undefined) => {
    if (!project || !Array.isArray(tabs)) return;
    const label = tabs.find((row) => row.id === tab.id)?.label?.trim();
    if (label) setTabLabel(label);
    rememberRailTabs(project, tabs);
    setRailTabs((current) => sameRailTabs(current, tabs) ? current : tabs);
  }, [project, tab.id]);
  /** The rail folded to its tiles: the stored preference (`chatRailFolded`),
   * and under 1120 px always, without writing the preference. */
  const [railFoldPref, setRailFoldPref] = useState(() => readFlag("chatRailFolded"));
  const railFoldRef = useRef(railFoldPref);
  railFoldRef.current = railFoldPref;
  const toggleRailFold = useCallback(() => {
    const next = !railFoldRef.current;
    writeFlag("chatRailFolded", next);
    setRailFoldPref(next);
  }, []);
  const railForced = !useMediaQuery(RAIL_WIDE_QUERY);
  const railShown = tablet && !listed && !!openTab && railOffered(project, railTabs);
  const openTabRef = useRef(openTab);
  openTabRef.current = openTab;
  const openRailTab = useCallback((row: TabRow) => openTabRef.current?.(row), []);
  return {
    filesLabel, setFilesLabel, filesSides, setFilesSides, desktopImagesOff, setDesktopImagesOff, tier,
    tablet, splitTier, phoneLandscape, projectName, setProjectName, headProject, overviewPane, filesFull, paneOpen,
    filesOpen, setFilesOpen, closeFiles, togglePane, openFiles, railTabs, tabLabel, takeRailTabs,
    railFoldPref, toggleRailFold, railForced, railShown, openRailTab,
  };
}

/** Reads the project's detail: whether its files are offered, its name, and
 * the rail's tabs. */
export function useProjectDetail({
  project, takeRailTabs, railShown, setFilesLabel, setFilesSides, setProjectName, setDesktopImagesOff,
}: { project: string | undefined } & Pick<ReturnType<typeof useProjectPane>,
  "takeRailTabs" | "railShown" | "setFilesLabel" | "setFilesSides" | "setProjectName" | "setDesktopImagesOff">) {
  useEffect(() => {
    if (!project) return;
    // Read on opening and on coming back to the page, not polled: the drawer
    // itself says so when the switch went off in between.
    const controller = new AbortController();
    const read = () => {
      if (document.visibilityState !== "visible") return;
      getProjectDetail(project, controller.signal)
        .then((detail) => {
          setFilesLabel(detail.files || detail.host_files ? detail.project.label : null);
          setFilesSides({ here: !!detail.files, host: !!detail.host_files, hostLabel: detail.host_label });
          setProjectName(detail.project?.label ?? null);
          setDesktopImagesOff(detail.desktop_images === false);
          takeRailTabs(detail.tabs);
        })
        .catch(() => {});
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", read);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, takeRailTabs]);
  // The other tabs' states, kept current while the rail is on screen: the
  // project screen's poll at its cadence. Without the rail only this tab's own
  // label is wanted (an agent names its tab after the first prompt), at a third
  // of it. Opening the chat and coming back to the page are the read above.
  useVisiblePoll((signal) => project && getProjectDetail(project, signal).then((detail) => {
    if (!signal.aborted) takeRailTabs(detail.tabs);
  }), railShown ? PROJECT_DETAIL_POLL : TAB_LABEL_POLL, { enabled: !!project, immediate: false, catchUp: false }, [project]);
}

/** What the pane and the rail show, once the chat's own viewers are known. */
export function usePaneLayout({
  pane, project, view, filePaned, markupAway, setOutboxOpen, setInboxOpen, setAskedFile,
}: {
  pane: ReturnType<typeof useProjectPane>;
  project: string | undefined;
  view: TerminalViewChoice;
  /** A file opened from the chat stands in the pane. */
  filePaned: boolean;
  markupAway: string | null;
  setOutboxOpen: (file: null) => void;
  setInboxOpen: (file: null) => void;
  setAskedFile: (file: null) => void;
}) {
  const {
    filesLabel, tier, splitTier, overviewPane, filesFull, paneOpen, filesOpen, closeFiles, railFoldPref, railForced, railShown,
  } = pane;
  const filesSwipe = filesLabel !== null && view === "focus";
  /** The drawer is on screen (what `filesOpen` asks, once the project allows it). */
  const filesShown = filesOpen && !!project && filesLabel !== null;
  /** Landscape on a tablet: the drawer is the library in the pane beside the
   * chat, unless files take the whole window. */
  const filesDocked = splitTier && filesShown && !filesFull;
  /** The pane button stands for an agent's overview, else for the library
   * where the project offers it. */
  const overviewOffered = splitTier && overviewPane;
  const paneButton = overviewOffered || (splitTier && !!project && filesLabel !== null);
  /** What the pane shows (`main`'s `data-overview`, which the stylesheet's
   * grid reads): the library while it is up, else an agent's overview while
   * the pane is open. While a markup view is tucked away its hosts, the
   * library's too, are hidden (`.markup-host.away`): an agent's pane shows
   * the overview meanwhile, any other tab's chat keeps its whole width. */
  const paneAt: OverviewMode | undefined = filePaned ? "file"
    : filesDocked && markupAway === null ? "library"
    : overviewOffered && paneOpen ? "overview" : undefined;
  /** The pane's way back: from a file, past the library it may have covered. */
  const paneBack = useCallback(() => {
    if (filePaned) {
      setOutboxOpen(null);
      setInboxOpen(null);
      setAskedFile(null);
    }
    closeFiles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePaned, closeFiles]);
  /** Wider than the overview: the tabs rail folds meanwhile, without writing
   * its preference. */
  const paneWide = paneAt !== undefined && paneAt !== "overview";
  const railFolded = railForced || paneWide;
  /** `main`'s `data-rail`, which the stylesheet's grid reads. */
  const railAt = railLayout(tier, railShown, railFoldPref || railFolded);
  return {
    filesSwipe, filesShown, overviewOffered, paneButton, paneAt, paneBack, railFolded, railAt,
  };
}
