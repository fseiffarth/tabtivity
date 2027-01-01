import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import type { IconProps } from "../../src/components/common/icons/Icon";
import { AppMark } from "./AppMark";
import { finishOidcReturn, hasPairedDevice, logoutAuth, resumeAuth } from "./auth";
import { newCodeAdvised, releaseSecrets } from "./secrets";
import { SecretsNewCodeSheet } from "./screens/SecretsNewCodeSheet";
import { SecretsRepinSheet } from "./screens/SecretsRepinSheet";
import { carryConnectTrace, connectTrace, getMobileStatus, primeConnection, setProjectGoneHandler, setUnauthorizedHandler, takeCarriedTrace, traceConnect, type TabRow } from "./api";
import { classifyUnavailable, describeUnavailable, suspectsTunnel, tailscaleAppLink, TUNNEL_STEPS, unavailableDetail, type UnavailableReason } from "./connection";
import { parsePlace, rememberLastPlace, resolvePlace, restoreLastPlace, type LastPlace, type MobileSection, type RestoredPlace } from "./lastPlace";
import { forgetDeviceData } from "./forgetDeviceData";
import { useVisiblePoll } from "./visiblePoll";
import { forgetProjectCovers } from "./thumbs";
import { pruneOfflineOnline } from "./offline/keep";
import { offlineStore } from "./offline/store";
import { refreshPush } from "./push";
import { hasLocalUnlock } from "./localLock";
import { clearConnectGrace, clearConnectReload, isConnectReload, noteConnectGrace, noteUnlockedLeave, takeConnectGrace, takeConnectReload, takeReloadGrace } from "./reloadGrace";
import { noteDesktopTheme } from "./theme";
import { noteSignInWays } from "./terminal/signIn";
import { noteDesktopUiStyle } from "./uiStyle";
import { isUntested, setUntestedTagsVisible } from "../../src/lib/untested";
import { useT, type TranslationKey } from "../../src/lib/i18n";
import { Pair, noteOidcOutcome } from "./screens/Pair";
import { LocalUnlock } from "./screens/LocalUnlock";
import { LockedHomeShell } from "./screens/LockedHomeShell";
import { Home } from "./screens/Home";
import { Project } from "./screens/Project";
import { Terminal } from "./screens/Terminal";
import { listScrollKey, rememberListScroll } from "./listScroll";
import { TabbyOpen } from "./screens/TabbyOpen";
import { Todo } from "./screens/Todo";
import { Mail } from "./screens/Mail";
import { Calendar } from "./screens/Calendar";
import { DiamondIcon, SECTION_ICON } from "./glyphs";
import { PHONE_LANDSCAPE_QUERY, useTier } from "./useTier";
import { useMediaQuery } from "./useMediaQuery";
import { ActionRail } from "./components/lantern/ActionRail";
import { NewAgentSheet } from "./components/lantern/NewAgentSheet";
import { SelectedTab } from "./components/lantern/selectedTab";
import { requestNewAgent } from "./newAgentRequest";
import { readFlag, writeFlag } from "./prefs";
import type { SubagentStep } from "./terminal/subagents";
import type { MarkupBack } from "./components/OutboxViewer";
/** The bundle this phone is running, on every splash: a connect that hangs or
 * fails is exactly when the reader needs to know whether the phone picked up
 * the desktop's current bundle or is booting a stale one out of the cache. */
import { BUNDLE_VERSION as SPLASH_VERSION } from "./buildInfo";
import { HOME_PARTS, type HomePart } from "./homeParts";
import { usePhoneLantern } from "./components/lantern/phoneLantern";
import { PART_ICON } from "./glyphs";
import { BackNest, useBackLayer } from "./backStack";
import { markDoneSeen } from "./seenDone";
import { ProjectWheel, type ProjectWheelHandle } from "./components/ProjectWheel";
import { noteProjectVisit } from "./wheel/recentProjects";
import { isAssistantScope } from "./scopeKind";
import { SteeringBar } from "./steering/SteeringBar";
import { SteeringConfirm } from "./steering/SteeringConfirm";
import { getSteering, requestFind, type Place } from "./steering/steeringState";
import { focusRow, rowById } from "./steering/steeringDom";
import { usePhoneSteering, type SteeringBase } from "./steering/usePhoneSteering";
import { BRAND, LEGACY_NAMES, NAMES, storageDashKey } from "../../src/lib/brand";
import { useDesktopShell } from "./shell/shellContext";
import { DesktopStage, DesktopSwitchButton } from "./shell/DesktopFrame";
import { isFramed, postToShell } from "./shell/frameBridge";
import { linkedSnapshot, noteHomeStatus } from "./shell/linkedDesktops";
import { OfflineFiles, OfflineFilesButton } from "./screens/OfflineFiles";

/**
 * The four top-level sections. To-do, Calendar and Mail used to be pushed on
 * top of the project list as one-way screens reached from the home header, so
 * every glance at the board cost a trip back through Projects. They are peers
 * of the project list, not children of it, and the tab bar says so: each keeps
 * its own place, and the bar is the only way between them.
 */
type Tab = MobileSection;
/** Where the Projects tab is standing: the list, or one project's tabs. */
type ProjectView = { kind: "home" } | { kind: "project"; id: string };
/**
 * The whole of where the reader is standing, as `lastPlace` stores it. A
 * terminal is full-bleed and sits on top of its project, so it wins over the
 * section behind it.
 */
function currentPlace(tab: Tab, projectView: ProjectView, terminal: { project: string; tab: TabRow } | null): LastPlace {
  if (terminal) return { section: "projects", projectId: terminal.project, tabId: terminal.tab.id };
  if (tab !== "projects") return { section: tab };
  return projectView.kind === "project" ? { section: "projects", projectId: projectView.id } : { section: "projects" };
}
const TABS: { id: Tab; icon: ComponentType<IconProps>; label: TranslationKey }[] = [
  { id: "projects", icon: SECTION_ICON.projects, label: "mobile.tabs.projects" },
  { id: "todo", icon: SECTION_ICON.todo, label: "mobile.tabs.todo" },
  { id: "calendar", icon: SECTION_ICON.calendar, label: "mobile.tabs.calendar" },
  { id: "mail", icon: SECTION_ICON.mail, label: "mobile.tabs.mail" },
];
/**
 * How long Tabtivity Mobile may go untouched before the local lock closes the
 * session. Long enough to outlast a reload, a trip to another app, and reading a
 * screenful of terminal output without touching the glass; short enough that a
 * phone whose own screen saver has taken over is locked here too — the web
 * offers no screen-off signal of its own, so idle time is the stand-in.
 *
 * It is also the line a silent re-login is allowed to cross: a 401 met while
 * the reader was active this recently — the sidecar restarted, or the session
 * slid out during a long read — is renewed with the device key and the request
 * sent again, with no PIN screen in between. Past it the app locks, as it
 * would have on its own.
 */
const LOCK_AFTER_IDLE_MS = 180_000;
/**
 * The place a tapped notification asked for — the Calendar, or an agent's tab
 * (`sw.js` opens `/?open=projects&project=…&tab=…` when no window is running).
 * Read once and taken out of the address bar, so a reload lands where the
 * reader is rather than where the notification was.
 */
function takeLaunchPlace(): LastPlace | null {
  try {
    const url = new URL(window.location.href);
    const open = url.searchParams.get("open");
    if (open === null) return null;
    const place = parsePlace({
      section: open,
      projectId: url.searchParams.get("project") ?? undefined,
      tabId: url.searchParams.get("tab") ?? undefined,
    });
    for (const key of ["open", "project", "tab"]) url.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    return place;
  } catch {
    return null;
  }
}
const launchPlace = takeLaunchPlace();

/** The sections the desktop keeps this phone out of, as the status probe last
 * said, so a cold open does not flash a tab the sidecar will refuse. The
 * sidecar is what enforces it; this only keeps the bar honest. */
const HIDDEN_SECTIONS_KEY = storageDashKey("hidden-sections");
const HIDEABLE: readonly Tab[] = ["todo", "calendar", "mail"];
function hideableSections(value: unknown): Tab[] {
  return Array.isArray(value) ? HIDEABLE.filter((section) => value.includes(section)) : [];
}
function storedHiddenSections(): Tab[] {
  try {
    return hideableSections(JSON.parse(localStorage.getItem(HIDDEN_SECTIONS_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

// Keep the last known desktop preference through the lock and connection
// screens, before the authenticated status probe can refresh it.
try {
  setUntestedTagsVisible(localStorage.getItem(storageDashKey("show-untested-tags")) === "true");
} catch {
  // Private browsing may refuse localStorage; default to hiding the tags.
  setUntestedTagsVisible(false);
}

/** What counts as someone being there. Streamed terminal output does not. */
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "input", "touchstart", "touchmove", "wheel", "scroll"] as const;

/**
 * The launch curtain, and the same one the desktop app draws while its settings
 * and project reads are in flight (the desktop's `StartupSplash`): the Tabtivity
 * mark inside two counter-rotating orbit rings. It stood in as a `✦` glyph,
 * which is the one screen a phone reliably sees on every cold open — every cold
 * open asks for the PIN or fingerprint first, and re-authenticates from scratch
 * after it; a reload of a page left unlocked moments ago (pull-to-refresh) is
 * the one return that skips the lock (`reloadGrace.ts`).
 *
 * Deliberately no minimum display time, unlike the desktop's: this is shown
 * while a real round trip to the sidecar is outstanding, so a fast answer
 * should reach the user at once rather than be held behind a flourish.
 */
function Splash({ message, progress, tone, children }: { message: string; progress?: boolean; tone?: "error"; children?: ReactNode }) {
  const t = useT();
  return (
    <main className={`screen splash${tone === "error" ? " splash-failed" : ""}`} role="status" aria-live="polite">
      <div className="splash-mark" aria-hidden="true">
        <span className="splash-orbit splash-orbit-one" />
        <span className="splash-orbit splash-orbit-two" />
        <AppMark />
      </div>
      <div className="splash-name">{BRAND.display.toUpperCase()}</div>
      <p className="splash-message">{message}</p>
      {progress ? <div className="splash-progress" aria-hidden="true"><span /></div> : null}
      {children}
      <p className="splash-version">{SPLASH_VERSION}{isUntested("mobile.link.splashVersion") && <> <span className="untested">{t("mobile.newTab.untested")}</span></>}</p>
    </main>
  );
}

/** How long "Connecting…" runs before it names the likeliest culprit. The
 * request itself only gives up after `REQUEST_TIMEOUT` (behind the service
 * worker's own wait), and with Tailscale off on the phone that is the whole
 * wait, spent on a spinner that says nothing. */
const SLOW_CONNECT_MS = 4000;

function SlowConnectHint() {
  const t = useT();
  const [slow, setSlow] = useState(false);
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_CONNECT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!slow) return;
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 500);
    return () => window.clearInterval(timer);
  }, [slow]);
  if (!slow) return null;
  return <>
    <p className="splash-hint">
      {t("mobile.tunnel.slow")}
      {isUntested("mobile.link.slowConnectHint") && <> <span className="untested">{t("mobile.newTab.untested")}</span></>}
    </p>
    <TunnelSteps />
    <ConnectTrace />
  </>;
}

/** The numbered way out of a stuck tunnel (`suspectsTunnel`), then how to make
 * it rarer. Step one carries Open Tailscale on Android, where the link can
 * open the app; a web page cannot force-stop it, so that step stays a path. */
function TunnelSteps() {
  const t = useT();
  const link = tailscaleAppLink();
  return <div className="splash-steps">
    <p className="splash-steps-title">
      {t("mobile.tunnel.try")}
      {isUntested("mobile.link.tunnelSteps") && <> <span className="untested">{t("mobile.newTab.untested")}</span></>}
    </p>
    <ol>
      {TUNNEL_STEPS.map((key, index) => <li key={key}>
        {t(key)}
        {index === 0 && link && <> <a className="splash-link" href={link}>{t("mobile.tunnel.openApp")}</a></>}
      </li>)}
    </ol>
    <p className="splash-steps-prevent">{t("mobile.tunnel.prevent")}</p>
  </div>;
}

/** The way in so far (`traceConnect`), for a slow or failed sign-in: folded
 * away under "Technical details", since it is for a bug report, not for the
 * reader working through the steps above it. */
function ConnectTrace() {
  const t = useT();
  const lines = connectTrace();
  if (lines.length === 0) return null;
  // The lines themselves stay in English: they are a diagnostic log for a bug
  // report, carrying status codes and timings rather than prose.
  return <details className="connect-trace-fold">
    <summary>{t("mobile.app.connectTrace")}</summary>
    <pre className="splash-detail connect-trace">
      {lines.join("\n")}
      {isUntested("mobile.link.connectTrace") && <>{"\n"}<span className="untested">{t("mobile.newTab.untested")}</span></>}
    </pre>
  </details>;
}

function TabBar({ active, open, hidden }: { active: Tab; open: (tab: Tab) => void; hidden: readonly Tab[] }) {
  const t = useT();
  return <nav className="mobile-tabbar" aria-label={t("mobile.tabs.sections")}>
    {TABS.filter((tab) => !hidden.includes(tab.id)).map((tab) => <button
      key={tab.id}
      className={`mobile-tab${active === tab.id ? " active" : ""}`}
      aria-current={active === tab.id ? "page" : undefined}
      onClick={() => open(tab.id)}
    ><span aria-hidden="true"><tab.icon /></span>{t(tab.label)}</button>)}
  </nav>;
}

const PART_LABEL: Record<HomePart, TranslationKey> = { inbox: "mobile.part.inbox", projects: "mobile.tabs.projects", tools: "mobile.part.tools", you: "mobile.part.you" };
/** Lantern's bar (`homeParts.ts`): To-do, Calendar and Mail stand under Tools.
 * `needs` is null while no Home is mounted to count: a badge that can no
 * longer change would go on calling after the question was answered. */
function PartBar({ active, open, needs }: { active: HomePart; open: (part: HomePart) => void; needs: number | null }) {
  const t = useT();
  return <nav className="mobile-tabbar" aria-label={t("mobile.tabs.sections")}>
    {HOME_PARTS.map((part) => {
      const Icon = PART_ICON[part];
      const count = part === "inbox" ? needs ?? 0 : 0;
      return <button
        key={part}
        className={`mobile-tab${active === part ? " active" : ""}`}
        aria-current={active === part ? "page" : undefined}
        aria-label={count > 0 ? t("mobile.part.inboxCount", { count }) : undefined}
        onClick={() => open(part)}
      ><span aria-hidden="true"><Icon />{count > 0 && <em className="mobile-tab-badge">{count}</em>}</span>{t(PART_LABEL[part])}</button>;
    })}
  </nav>;
}

export function App() {
  const t = useT();
  const [auth, setAuth] = useState<"loading" | "paired" | "unpaired" | "setup" | "locked" | "unavailable">("loading");
  /** Whether this page's own lock is passed (an unlock, a pairing that set
   * the lock up, or a grace): from `resume()` until the next lock or open.
   * The desktop shell's gate stands behind it, ahead of the connect step. */
  const [pastLock, setPastLock] = useState(false);
  const shell = useDesktopShell();
  /** This page is another desktop's frame (`shell/frameBridge.ts`). */
  const [framedPage] = useState(isFramed);
  /** This desktop's name (`status.host`), for a frame's `ready`. */
  const [hostName, setHostName] = useState<string | null>(() => linkedSnapshot().homeName ?? null);
  /** The desktop machine's OpenVPN tunnel (`status.vpn`), for Home's pill;
   * null until a status says, and where the desktop has no VPN config. */
  const [vpn, setVpn] = useState<"up" | "down" | null>(null);
  /** The kept files, opened from the failure splash (`OfflineFiles`). */
  const [offlineOpen, setOfflineOpen] = useState(false);
  // Back online, the next failure starts at its splash again.
  useEffect(() => { if (auth !== "unavailable") setOfflineOpen(false); }, [auth]);
  const shellUnlocked = pastLock && (auth === "loading" || auth === "unavailable" || auth === "paired");
  /** A linked desktop is on screen instead of this one (`DesktopStage`). */
  const framedShown = shell.selected !== null && shellUnlocked;
  const framedShownRef = useRef(framedShown);
  useEffect(() => {
    framedShownRef.current = framedShown;
  }, [framedShown]);
  // Before paint, so a lock never leaves the shell's picker up for a frame.
  useLayoutEffect(() => {
    shell.setUnlocked(shellUnlocked);
  }, [shell, shellUnlocked]);
  // Inside a frame: tell the shell this page is here, its name, and whether
  // it reached its desktop; again whenever that changes.
  useEffect(() => {
    if (framedPage) postToShell({ type: "ready", name: hostName, desktopAvailable: auth === "paired" });
  }, [framedPage, auth, hostName]);
  const [pairNeedsLock, setPairNeedsLock] = useState(false);
  const [, refreshTags] = useState(0);
  const [tab, setTab] = useState<Tab>("projects");
  const [hiddenSections, setHiddenSections] = useState<Tab[]>(storedHiddenSections);
  // A section the desktop just turned off for this phone is left at once, for
  // the project list: a restored place, a notification or the tab the reader
  // was on would otherwise sit on a screen that only answers refusals.
  useEffect(() => {
    if (hiddenSections.includes(tab)) setTab("projects");
  }, [hiddenSections, tab]);
  const [projectView, setProjectView] = useState<ProjectView>({ kind: "home" });
  /** A tablet in landscape keeps Home's list on the left and the chosen
   * project on the right (`useTier.ts`); only the Projects section does — the
   * others, the terminal and Tabby stay full-window. Lantern's four sections
   * are all that section, and a chat stands beside their list too (`beside`,
   * below). The route is the same
   * `projectView`: the list is simply not unmounted by a project being chosen.
   * The project header's sidebar button folds the list away (`splitListHidden`,
   * kept per device): the project then takes the window as on a portrait
   * tablet, and with no project chosen Home stands alone as usual. Under
   * Lantern the chat's header has the same button, and the chat the window. */
  const { lantern } = usePhoneLantern();
  /** Lantern's section while `tab` is `projects` (`homeParts.ts`); an open
   * project stands in Projects whichever part it was opened from. */
  const [homePart, setHomePart] = useState<HomePart>("inbox");
  const [partSeq, setPartSeq] = useState(0);
  const [needs, setNeeds] = useState(0);
  const part: HomePart = projectView.kind === "project" ? "projects" : homePart;
  const splitTier = useTier() === "split" && tab === "projects";
  const [splitListHidden, setSplitListHidden] = useState(() => readFlag("splitListHidden"));
  const toggleSplitList = () => {
    writeFlag("splitListHidden", !splitListHidden);
    setSplitListHidden(!splitListHidden);
  };
  const splitProjects = splitTier && !(splitListHidden && projectView.kind === "project");
  const [terminal, setTerminal] = useState<{ project: string; tab: TabRow; pickModel?: boolean; signIn?: boolean; subagent?: SubagentStep; markupBack?: MarkupBack } | null>(null);
  const [todoCard, setTodoCard] = useState<string | undefined>(undefined);
  /** Two panes under Lantern: the open chat is the detail beside Home's list. */
  const beside = lantern && splitTier && terminal !== null && !splitListHidden;
  /** Once the list has stood beside a chat it stays mounted behind it, so a
   * turn to portrait and back keeps it, its polls and an upload in it. */
  const [listKept, setListKept] = useState(false);
  if (beside && !listKept) setListKept(true);
  else if (listKept && terminal === null) setListKept(false);
  /** A phone held sideways: the sections take the left edge, Search and New
   * agent the right one (`lantern-sideways.css`). */
  const sideways = useMediaQuery(PHONE_LANDSCAPE_QUERY);
  /** New agent's project picker is up (`NewAgentSheet`). */
  const [pickingAgent, setPickingAgent] = useState(false);
  /** Home's Tabby FAB was tapped: the assistant scope's id while its one chat
   * comes up (`TabbyOpen`), which then hands over to the Focus chat. */
  const [tabby, setTabby] = useState<string | null>(null);
  /** The server's identity key is not the pinned one: ask for the recovery
   * code (`SecretsRepinSheet`). Once per sign-in; Later closes it. */
  const [secretsUntrusted, setSecretsUntrusted] = useState(false);
  /** A device was revoked since the recovery code was made: offer a new
   * code (`SecretsNewCodeSheet`). Once per sign-in; Later closes it. */
  const [secretsNewCode, setSecretsNewCode] = useState(false);
  /** Why the last attempt failed, shown on the `unavailable` splash. */
  const [unavailable, setUnavailable] = useState<{ reason: UnavailableReason; detail?: string }>({ reason: "unreachable" });
  const authRef = useRef(auth);
  useEffect(() => {
    authRef.current = auth;
  }, [auth]);
  /** When the reader last touched the glass — the idle lock's clock, and the
   * silent re-login's test of whether anyone is still here. */
  const lastActive = useRef(Date.now());
  /** Touches inside a framed desktop never reach this document, so while one
   * is on screen and the page is visible, someone counts as here: the framed
   * desktop keeps its own idle lock, and this one still locks a page left
   * hidden past the idle window. */
  const noteFramedUse = useCallback(() => {
    if (framedShownRef.current && document.visibilityState === "visible") lastActive.current = Date.now();
  }, []);
  /** When the reader last passed the local lock; 0 once the app locks. */
  const unlockedAt = useRef(0);
  /** Bumped by every idle lock: a `resume()` started before it is stale. */
  const lockGen = useRef(0);
  /** Whether this page's unlock still holds: passed, and someone here within
   * the idle window since — the rule the running app locks by. The failure
   * splash's Retry signs in again without the lock while it holds, and a page
   * failing to connect in it stamps the connect grace for the next one. */
  const unlockHolds = useCallback(() => unlockedAt.current > 0
    && Date.now() - Math.max(unlockedAt.current, lastActive.current) < LOCK_AFTER_IDLE_MS, []);
  /** Hand a still-holding unlock to the next page, dated from when someone was
   * last here, so it runs out when this page's would have. */
  const keepUnlock = useCallback(() => {
    if (unlockHolds()) noteConnectGrace(Math.max(unlockedAt.current, lastActive.current));
  }, [unlockHolds]);
  /** A place a tapped notification asked for, waiting on the unlock; it wins
   * over the remembered place, because it is what the reader just chose. */
  const pendingPlace = useRef<LastPlace | null>(launchPlace);
  /** One renewal at a time: every request that met the same 401 waits on it. */
  const renewing = useRef<Promise<boolean> | null>(null);
  // Everything the tab bar navigates between, back at its starting point. Used
  // on every lock and on a dropped session, so a re-entry never lands on a
  // stale board or a detached terminal.
  const reset = useCallback(() => {
    setTab("projects");
    setHomePart("inbox");
    setProjectView({ kind: "home" });
    setTerminal(null);
    setTabby(null);
    setTodoCard(undefined);
    setPickingAgent(false);
  }, []);
  /** Stand where `place` says, from the section's root. */
  const goTo = useCallback((place: RestoredPlace) => {
    reset();
    setTab(place.section);
    // Leaving the Projects tab pointed at the restored project keeps a
    // terminal's back chevron meaningful rather than dumping the reader
    // on the project list.
    if (place.projectId) {
      setProjectView({ kind: "project", id: place.projectId });
      if (place.tab) setTerminal({ project: place.projectId, tab: place.tab });
    }
  }, [reset]);
  const fail = useCallback((reason: UnavailableReason, detail?: string) => {
    // The unlock is not spent on a failed connect: this page's Retry, the
    // reload below, or a relaunch from the Tailscale app all sign in without
    // asking again (`noteConnectGrace`).
    if (reason !== "storage_blocked") keepUnlock();
    // A path the phone wedged gets one fresh page before the splash
    // (`takeConnectReload`), with this page's trace carried across.
    // Not while another desktop is framed: a reload would drop it too.
    if (suspectsTunnel(reason) && !framedShownRef.current && takeConnectReload()) {
      carryConnectTrace();
      location.reload();
      return;
    }
    setUnavailable({ reason, detail });
    setAuth("unavailable");
  }, [keepUnlock]);

  const resume = useCallback(() => {
    setPastLock(true);
    setAuth("loading");
    const gen = lockGen.current;
    void resumeAuth().then(async (result) => {
      // Locked while it ran (a framed desktop on screen meanwhile): the
      // answer is for an unlock that no longer holds.
      if (gen !== lockGen.current) return;
      if (result.kind === "paired") {
        clearConnectReload();
        clearConnectGrace();
        const pending = pendingPlace.current;
        pendingPlace.current = null;
        const restored = pending ? await resolvePlace(pending) : await restoreLastPlace();
        if (gen !== lockGen.current) return;
        reset();
        if (restored) goTo(restored);
        void refreshPush().catch(() => undefined);
        // A server's secrets key: enrol this device, and release the key
        // if the server rebooted (`secrets.ts`). Off a server, one GET.
        void releaseSecrets().then(async (outcome) => {
          traceConnect(`secrets ${outcome}`);
          setSecretsUntrusted(outcome === "untrusted");
          // After a release the key is open: a new code can be made now.
          if (outcome !== "untrusted") setSecretsNewCode(await newCodeAdvised());
        });
      } else if (result.kind === "unpaired") {
        void forgetDeviceData();
      } else {
        fail(result.reason, result.detail);
        return;
      }
      setAuth(result.kind);
    }).catch((error: unknown) => {
      if (gen === lockGen.current) fail(classifyUnavailable(error), unavailableDetail(error));
    });
  }, [reset, goTo, fail]);

  const begin = useCallback(() => {
    setPastLock(false);
    setAuth("loading");
    // A cold open had no warm-up at all — only a return to the front sent
    // one — so the sign-in after the fingerprint was the first request on
    // the connection the browser kept from before the phone slept, and it
    // waited out the browser's ~10 s check that the connection is dead. Sent
    // now, that check runs while the reader is still at the lock.
    takeCarriedTrace();
    traceConnect("app started", true);
    if (isConnectReload()) traceConnect("reloaded after a failed connect");
    primeConnection();
    // Back from an identity provider's sign-in (a hosted server, P5): a
    // paired outcome stores this device's key first, so the open below sees
    // a paired device and goes on to the lock set-up; anything else is shown
    // on the pairing screen.
    void Promise.resolve(finishOidcReturn()).then((outcome) => {
      noteOidcOutcome(outcome ?? null);
      return Promise.all([hasPairedDevice(), hasLocalUnlock()]);
    }).then(([paired, locked]) => {
      // Both read once, whichever way this open goes.
      const reloaded = takeReloadGrace();
      const connectGrace = takeConnectGrace(LOCK_AFTER_IDLE_MS);
      if (!paired) {
        void forgetDeviceData();
        setPairNeedsLock(!locked);
        setAuth("unpaired");
      } else if (locked && (reloaded || connectGrace)) {
        // Pull-to-refresh on a page that was unlocked and in use seconds ago,
        // or an open right after an unlock whose connect failed: the session
        // carries on, signed in afresh with the device key.
        unlockedAt.current = Date.now();
        traceConnect(reloaded ? "reloaded unlocked" : "unlock kept after a failed connect");
        resume();
      } else {
        // Every other open asks: a launch, a page the browser restored, an app
        // the OS killed and reopened. `restoreLastPlace` still returns the
        // reader to their tab once they have unlocked.
        setAuth(locked ? "locked" : "setup");
      }
    // Both reads above are the phone's own key store, never the network, so a
    // rejection here is a blocked browser store rather than an absent host.
    }).catch(() => fail("storage_blocked"));
  }, [resume, fail]);
  useEffect(() => begin(), [begin]);

  // Where the reader is standing, kept in the phone's own storage so the next
  // cold open — the normal way a PWA comes back — resumes there. It is derived
  // from the state rather than written on the way into a terminal, which is what
  // made one terminal every later launch's landing: leaving it, or moving to
  // another section, wrote nothing, so the route outlived the visit. Only while
  // paired, because a lock and a dropped session `reset()` this same state and
  // that reset must not overwrite the place the next unlock returns to.
  useEffect(() => {
    if (auth !== "paired") return;
    rememberLastPlace(currentPlace(tab, projectView, terminal));
  }, [auth, tab, projectView, terminal]);
  // The same, for the project wheel: which project, and which tab in it.
  const visited = terminal?.project ?? (tab === "projects" && projectView.kind === "project" ? projectView.id : null);
  const visitedTab = terminal?.tab.id;
  useEffect(() => {
    if (auth === "paired" && visited !== null && !isAssistantScope(visited)) noteProjectVisit(visited, visitedTab);
  }, [auth, visited, visitedTab]);
  const wheel = useRef<ProjectWheelHandle>(null);
  const openWheel = useCallback(() => wheel.current?.open(), []);

  useVisiblePoll(
    () => getMobileStatus().then(({ show_untested_tags, color_scheme, ui_style, hidden_sections, host, linked_desktops, vpn, sign_in_ways }) => {
      noteSignInWays(sign_in_ways);
      noteDesktopTheme(color_scheme);
      noteDesktopUiStyle(ui_style);
      setVpn(vpn === "up" || vpn === "down" ? vpn : null);
      // The switcher's list, kept for a home that is down (`linkedDesktops.ts`).
      noteHomeStatus({ host, linked_desktops });
      if (typeof host === "string" && host) setHostName(host);
      const hidden = hideableSections(hidden_sections);
      setHiddenSections((current) => current.join() === hidden.join() ? current : hidden);
      try { localStorage.setItem(HIDDEN_SECTIONS_KEY, JSON.stringify(hidden)); } catch { /* unavailable */ }
      const visible = show_untested_tags === true;
      if (setUntestedTagsVisible(visible)) refreshTags((tick) => tick + 1);
      try { localStorage.setItem(storageDashKey("show-untested-tags"), String(visible)); } catch { /* unavailable */ }
    }),
    30_000,
    { enabled: auth === "paired" },
  );

  // A notification tapped while a window is already open: `sw.js` focuses it
  // and says where to go. Locked, it waits for the unlock like a cold open.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown } | null;
      // The worker and the page update at different moments, so across a
      // rename a still-old worker posts the old message type.
      if (data?.type !== NAMES.mobileOpenMessage && data?.type !== LEGACY_NAMES.mobileOpenMessage) return;
      const place = parsePlace(data);
      if (!place) return;
      if (authRef.current === "paired") void resolvePlace(place).then(goTo);
      else pendingPlace.current = place;
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [goTo]);

  useEffect(() => {
    // A 401 mid-session: the sidecar restarted (its sessions live in memory,
    // by design), or the sliding session ran out. With the reader still
    // active, renew it silently — the device key signs a fresh challenge —
    // and tell `api()` to send the request again. A device the desktop no
    // longer knows is sent to pair rather than around this loop; a reader who
    // has been away meets the lock screen. A renewal the network failed shows
    // the failure splash, whose Retry signs in without the lock: it used to
    // lock, and a tunnel waking up cost the reader an unlock.
    setUnauthorizedHandler(() => {
      if (authRef.current !== "paired") return Promise.resolve(false);
      noteFramedUse();
      if (Date.now() - lastActive.current >= LOCK_AFTER_IDLE_MS) {
        reset();
        unlockedAt.current = 0;
        setPastLock(false);
        setAuth("locked");
        return Promise.resolve(false);
      }
      renewing.current ??= resumeAuth().then((result) => {
        if (result.kind === "paired") return true;
        reset();
        if (result.kind === "unpaired") {
          void forgetDeviceData();
          setAuth("unpaired");
        } else {
          fail(result.reason, result.detail);
        }
        return false;
      }, (error: unknown) => {
        reset();
        fail(classifyUnavailable(error), unavailableDetail(error));
        return false;
      }).finally(() => { renewing.current = null; });
      return renewing.current;
    });
    return () => setUnauthorizedHandler(undefined);
  }, [reset, fail, noteFramedUse]);

  useEffect(() => {
    // A project the host no longer knows to this phone is off its list for
    // good: its covers are not asked for again, so they do not stay.
    // Its offline files go with them.
    setProjectGoneHandler((projectId) => {
      void forgetProjectCovers(projectId);
      void offlineStore().dropProject(projectId).catch(() => {});
    });
    return () => setProjectGoneHandler(undefined);
  }, []);

  /** Once a page load, at the first answer from the host: kept files of a
   * project it no longer lists, or from project files switched off, go. */
  const offlinePruned = useRef(false);
  useEffect(() => {
    if (auth !== "paired" || offlinePruned.current) return;
    offlinePruned.current = true;
    pruneOfflineOnline();
  }, [auth]);

  useEffect(() => {
    const lock = () => {
      if (authRef.current !== "paired") {
        // Another desktop framed past this lock while this one is down or
        // still connecting: the lock takes the frame away all the same. A
        // connect still running cannot undo it (`lockGen`).
        if (!framedShownRef.current) return;
        lockGen.current += 1;
        reset();
        unlockedAt.current = 0;
        setPastLock(false);
        setAuth("locked");
        return;
      }
      lockGen.current += 1;
      // Detach terminal UI and remove its opaque route. The server receives a
      // best-effort logout; the next local unlock always performs the signed
      // challenge login anew.
      // The stored place holds nothing but a section name and opaque,
      // server-revalidated ids, so it can safely outlive the lock. Clearing it
      // here made `restoreLastPlace` dead on a phone: backgrounding is the
      // normal way to leave a PWA, so the place was always already forgotten by
      // the time the user unlocked.
      reset();
      unlockedAt.current = 0;
      setPastLock(false);
      setAuth("locked");
      void logoutAuth().catch(() => undefined);
    };
    // What ends the session is a stretch with no one there, not the page being
    // hidden: a reload hides it, and so do the notification shade, the share
    // sheet and a glance at the clock — locking on each of those meant the PIN
    // or fingerprint came back after every refresh. Time since the last touch or
    // keystroke is the measure instead, which covers both the phone left face-up
    // until its own screen saver takes it and the app left behind in the
    // background. A reload leaves a stamp on the way out (`pagehide`) so the
    // next page can carry on unlocked — only while someone is here, since an
    // idle page is one the timer is about to lock anyway.
    lastActive.current = Date.now();
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Re-armed against the wall clock rather than trusted to have slept the
        // right amount: a backgrounded page is throttled and then frozen
        // outright, so a fired timer proves nothing about elapsed time.
        noteFramedUse();
        if (Date.now() - lastActive.current >= LOCK_AFTER_IDLE_MS) lock();
        else arm();
      }, Math.max(1_000, LOCK_AFTER_IDLE_MS - (Date.now() - lastActive.current)));
    };
    const noteActivity = () => {
      const previous = lastActive.current;
      lastActive.current = Date.now();
      // A scroll is hundreds of events; re-arming on each would be hundreds of
      // timer resets a second. The deadline only has to move when it has drifted
      // far enough to matter — the timer above re-arms itself when it fires early.
      if (lastActive.current - previous >= 5_000) arm();
    };
    // An unlocked page left while it cannot connect — the reader gone to the
    // Tailscale app, or swiping the app away — keeps its unlock for the next
    // page (`noteConnectGrace`). A page swiped away gets no `pagehide`, so
    // going hidden stamps it as well.
    const leaveConnecting = () => {
      if (authRef.current === "loading" || authRef.current === "unavailable") keepUnlock();
    };
    const onVisibility = () => {
      if (document.visibilityState !== "visible") {
        // Visible up to now: a framed desktop was in use until this moment.
        if (framedShownRef.current) lastActive.current = Date.now();
        leaveConnecting();
        return;
      }
      traceConnect("back in front", true);
      primeConnection();
      if (Date.now() - lastActive.current >= LOCK_AFTER_IDLE_MS) lock();
      else arm();
    };
    arm();
    // Capture, so a handler that stops propagation cannot hide activity, and
    // passive, so none of this can delay a scroll.
    const options = { capture: true, passive: true } as const;
    for (const event of ACTIVITY_EVENTS) document.addEventListener(event, noteActivity, options);
    document.addEventListener("visibilitychange", onVisibility);
    const onPageHide = () => {
      noteFramedUse();
      if (authRef.current === "paired" && Date.now() - lastActive.current < LOCK_AFTER_IDLE_MS) noteUnlockedLeave();
      leaveConnecting();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.clearTimeout(timer);
      for (const event of ACTIVITY_EVENTS) document.removeEventListener(event, noteActivity, options);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
    // `auth` is a dependency so that an unlock counts as activity. The default
    // unlock is the fingerprint sheet raised as the screen opens — OS UI that
    // never touches this document — so after it `lastActive` still dated from
    // before the lock, no timer was armed, and the next glance away and back
    // (`onVisibility`) locked the app again seconds after it was unlocked.
  }, [reset, auth, keepUnlock, noteFramedUse]);

  /** The project to the list. Beside the list (split) the project's pane is
   * emptied and, while keyboard steering is on, the cursor goes to the row of
   * the project just left — the pane it stood in is gone. */
  const leftProject = useRef<string | null>(null);
  const leaveProject = () => {
    if (splitProjects && projectView.kind === "project" && getSteering().active) leftProject.current = projectView.id;
    setHomePart("projects");
    setProjectView({ kind: "home" });
  };
  useEffect(() => {
    const id = leftProject.current;
    if (id === null || projectView.kind !== "home") return;
    leftProject.current = null;
    const row = rowById(id, document.querySelector("[data-steer-pane='list']") ?? document);
    if (row) focusRow(row);
  }, [projectView]);
  // Back: a tab returns to where it was opened from, another section to
  // Projects, a project to the list (in split too, where it empties the
  // project's pane). At the list Back leaves the app.
  useBackLayer(() => {
    if (terminal) setTerminal(null);
    else if (tabby) setTabby(null);
    else if (tab !== "projects") { setTodoCard(undefined); setTab("projects"); }
    else if (projectView.kind === "project") leaveProject();
    else setHomePart("inbox");
  }, auth === "paired" && !framedShown && (terminal !== null || tabby !== null || tab !== "projects" || projectView.kind === "project" || (lantern && homePart !== "inbox")));
  const openTerminal = (project: string, next: TabRow, pickModel = false, signIn = false, subagent?: SubagentStep, markupBack?: MarkupBack) => {
    // Only from a list on screen: a switch between tabs inside a terminal (or a
    // Tabby chat opening one) has the terminal's offset, not the list's.
    if (!terminal && !tabby && tab === "projects") rememberListScroll(listScrollKey(projectView.kind === "project" ? projectView.id : null));
    setTerminal({ project, tab: next, pickModel, signIn, subagent, markupBack });
  };
  // A card named by an alert opens on the To-do tab; switching tabs by hand
  // clears it, so returning to the board later does not re-open the editor a
  // reader already closed.
  const openTodo = (card?: string) => { setTodoCard(card); setTab("todo"); };
  // Tapping the tab you are already on returns it to its root, the gesture every
  // phone tab bar answers to: back to the project list, or a fresh section with
  // its folder, month and filters cleared. `reseed` remounts the section, which
  // is also the only way to unwind Mail's own message → folder → accounts stack
  // from out here.
  const [reseed, setReseed] = useState(0);
  const openSection = (next: Tab) => {
    // Beside a chat the sections are full screens: the chat is left.
    if (beside) setTerminal(null);
    setTodoCard(undefined);
    if (next === "projects") setHomePart("projects");
    if (next === tab) {
      if (next === "projects") setProjectView({ kind: "home" });
      else setReseed((seed) => seed + 1);
    }
    setTab(next);
  };
  /** A tap on Lantern's bar. Tools holds To-do, Calendar and Mail, so from one
   * of those it leads back to the Tools page. */
  const openPart = (next: HomePart) => {
    setTodoCard(undefined);
    // A chat beside the list stays: the bar changes the list, not the detail.
    if (tab === "projects" && (projectView.kind === "home" || beside) && homePart === next) setPartSeq((seq) => seq + 1);
    setTab("projects");
    setProjectView({ kind: "home" });
    setHomePart(next);
  };
  /** Home, at its search: the wheel's All projects and steering's `/`. */
  const findProject = () => {
    requestFind();
    setTerminal(null);
    setTabby(null);
    setTodoCard(undefined);
    setTab("projects");
    setHomePart("projects");
    setProjectView({ kind: "home" });
  };
  // Keyboard steering (a Bluetooth keyboard on the phone). Called here, before
  // the early returns below, so its window listeners outlive every screen; it
  // reads this state through a ref and acts only once the reader presses the
  // chord. Nothing here changes what a touch does.
  const steeringBase: SteeringBase = terminal ? "inside" : tabby || tab !== "projects" ? "section" : projectView.kind === "project" ? "tabs" : "projects";
  const steeringPlace: Place = terminal
    ? { kind: "terminal", project: terminal.project, tab: terminal.tab }
    : { kind: "list", section: tab, projectId: tab === "projects" && projectView.kind === "project" ? projectView.id : null };
  usePhoneSteering({
    enabled: auth === "paired" && !framedShown,
    base: steeringBase,
    sectionLabel: steeringBase !== "section" ? null : tabby ? "assistant.title" : TABS.find((entry) => entry.id === tab)?.label ?? null,
    place: steeringPlace,
    openTab: (projectId, row) => {
      // As a tap on a Needs you row: a finished tab opened here is seen.
      if (row.agent_status === "done") markDoneSeen(row.id, row.done_at);
      openTerminal(projectId, row);
    },
    openSection: (next) => {
      if (hiddenSections.includes(next)) return;
      // Already there: the tab bar would reseed the section, a key should not.
      if (next === tab && !terminal && !tabby && !(lantern && next === "projects" && part !== "projects")) return;
      setTerminal(null);
      setTabby(null);
      openSection(next);
    },
    restore: (place) => {
      setTabby(null);
      if (place.kind === "terminal") {
        setTerminal({ project: place.project, tab: place.tab });
        return;
      }
      setTerminal(null);
      setTodoCard(undefined);
      setTab(place.section);
      if (place.section === "projects") setProjectView(place.projectId ? { kind: "project", id: place.projectId } : { kind: "home" });
    },
    findProject: () => findProject(),
  });
  /** The project wheel (`ProjectWheel`), over a tab or a project's screen. */
  const projectWheel = visited === null ? null : <ProjectWheel
    handle={wheel}
    project={visited}
    inTab={terminal !== null}
    onGo={(place) => {
      // As a tap on a Needs you row: a finished tab opened here is seen.
      if (place.tab?.agent_status === "done") markDoneSeen(place.tab.id, place.tab.done_at);
      goTo(place);
    }}
    onAll={findProject}
  />;
  // A failed sign-in after an unlock is retried as a sign-in while the unlock
  // holds: sending the reader back through the fingerprint for a network
  // hiccup made every failure cost two unlocks. A blocked key store never got
  // that far.
  const retry = () => {
    if (unavailable.reason !== "storage_blocked" && unlockHolds()) resume();
    else begin();
  };
  // The shell's gate: behind this page's own lock, ahead of its connect step,
  // so another desktop opens with this one down or still connecting.
  if (framedShown && shell.selected !== null) return <DesktopStage origin={shell.selected} />;
  /** A way to another desktop from a screen with no header: past this page's
   * lock in the shell, on every screen inside a frame. */
  const floatingSwitch = framedPage || shellUnlocked ? <DesktopSwitchButton floating /> : null;
  if (auth === "loading") return <><Splash message={t("mobile.app.connecting")} progress><SlowConnectHint /></Splash>{floatingSwitch}</>;
  if (auth === "unavailable") {
    if (offlineOpen) return <OfflineFiles onClose={() => setOfflineOpen(false)} />;
    const { title, hint } = describeUnavailable(unavailable.reason);
    return (<>
      <Splash message={title} tone="error">
        <p className="splash-hint">{hint}</p>
        {suspectsTunnel(unavailable.reason) && <TunnelSteps />}
        {unavailable.reason === "host_down" && isUntested("mobile.link.offlineShell") && <p className="splash-hint muted"><span className="untested">{t("mobile.newTab.untested")}</span></p>}
        <p className="splash-hint muted">{t("mobile.app.noCache")}</p>
        {unavailable.detail && <p className="splash-detail">{unavailable.detail}</p>}
        <ConnectTrace />
        <button className="primary" onClick={retry}>{t("mobile.app.retry")}</button>
        {/* The files kept on this phone, behind the PIN; not for a browser
            that refused its own key store. */}
        {unavailable.reason !== "storage_blocked" && <OfflineFilesButton open={() => setOfflineOpen(true)} />}
        {isUntested("mobile.link.unlockRetry") && <p className="splash-hint muted"><span className="untested">{t("mobile.newTab.untested")}</span></p>}
        {isUntested("mobile.link.keepUnlock") && <p className="splash-hint muted"><span className="untested">{t("mobile.newTab.untested")}</span></p>}
        {suspectsTunnel(unavailable.reason) && isUntested("mobile.link.connectReload") && <p className="splash-hint muted"><span className="untested">{t("mobile.newTab.untested")}</span></p>}
      </Splash>
      {floatingSwitch}
    </>);
  }
  // Pairing that sets the lock up on the way is this page's unlock.
  if (auth === "unpaired") return <><Pair setupLock={pairNeedsLock} onDone={pairNeedsLock ? () => { unlockedAt.current = Date.now(); resume(); } : begin} />{floatingSwitch}</>;
  if (auth === "setup") return <><LocalUnlock setup onUnlocked={() => setAuth("locked")} />{floatingSwitch}</>;
  if (auth === "locked") return <>
    <LockedHomeShell />
    <LocalUnlock setup={false} onUnlocked={() => { unlockedAt.current = Date.now(); traceConnect("unlocked"); resume(); }} />
    {floatingSwitch}
  </>;
  // A terminal is the one full-bleed screen: it owns every pixel it can get,
  // and the tab bar would sit on the keyboard toolbar besides. Under Lantern in
  // two panes it is the detail beside the list instead. Either way it is the
  // first of the same siblings, so a turn or a resize never remounts it.
  // Each screen nests its sheets above the App's own step back
  // (`backStack.ts`): one opening on arrival registers before the App does.
  const chat = terminal ? <BackNest><Terminal
    key={terminal.tab.id}
    tab={terminal.tab}
    project={terminal.project}
    pickModel={terminal.pickModel}
    subagent={terminal.subagent}
    signInTab={terminal.signIn}
    markupBack={terminal.markupBack}
    openTab={(next, opts) => openTerminal(opts?.project ?? terminal.project, next, false, opts?.signIn, undefined, opts?.markupBack)}
    // Spoken navigation to a project with no agent tab: its screen, from here.
    openProject={(id) => { setTerminal(null); setTab("projects"); setProjectView({ kind: "project", id }); }}
    switchProject={openWheel}
    splitList={lantern && splitTier ? { hidden: splitListHidden, toggle: toggleSplitList } : undefined}
    back={() => setTerminal(null)}
  />{projectWheel}</BackNest> : null;
  if (tabby && !terminal) return <><BackNest><TabbyOpen
    key={tabby}
    id={tabby}
    ready={(row) => { setTabby(null); openTerminal(tabby, row); }}
    back={() => setTabby(null)}
  /></BackNest><SteeringBar /></>;
  const home = <Home
    key="home"
    selectedId={beside ? terminal?.project : splitProjects && projectView.kind === "project" ? projectView.id : undefined}
    open={(id) => { if (beside) setTerminal(null); setProjectView({ kind: "project", id }); }}
    // Straight into the session, leaving the Projects tab on its
    // list: the agents mode is a triage list, and its loop is
    // list → tab → back to the list, not a detour through the
    // project the tab happens to live in.
    openTab={(projectId, row) => openTerminal(projectId, row)}
    tabby={(id) => { if (beside) setTerminal(null); setTabby(id); }}
    todo={(card) => { if (beside) setTerminal(null); openTodo(card); }}
    mail={() => { if (beside) setTerminal(null); setTab("mail"); }}
    calendar={() => openSection("calendar")}
    vpn={vpn}
    {...(lantern ? { part, onPart: setHomePart, partSeq, onNeeds: setNeeds, hiddenSections, newAgent: sideways ? undefined : () => setPickingAgent(true) } : {})}
  />;
  const project = projectView.kind === "project"
    ? <Project key={`project:${projectView.id}`} id={projectView.id} back={leaveProject} switchProject={openWheel} splitList={splitTier ? { hidden: splitListHidden, toggle: toggleSplitList } : undefined} terminal={(row, opts) => openTerminal(projectView.id, row, opts?.pickModel, opts?.signIn, opts?.subagent, opts?.markupBack)} />
    : null;
  /** The picked project's screen, which opens its own New agent sheet. */
  const startAgentIn = (id: string) => {
    setPickingAgent(false);
    requestNewAgent(id);
    setTerminal(null);
    setTab("projects");
    setHomePart("projects");
    setProjectView({ kind: "project", id });
  };
  const covered = terminal !== null && !beside;
  const shellShown = terminal === null || (tab === "projects" && (beside || (lantern && listKept)));
  const actions = lantern && sideways && tab === "projects" && project === null && terminal === null;
  const shellClass = `tabbed${splitProjects ? " split" : ""}${beside ? " ln-beside-chat" : ""}${actions ? " ln-actions" : ""}`;
  /** The right pane with nothing chosen: a project, or under the other
   * sections a row whose chat would open there. */
  const emptyChat = lantern && part !== "projects";
  const shellView = !shellShown ? null : <div className={shellClass} hidden={covered}><SelectedTab.Provider value={beside ? terminal?.tab.id : undefined}><BackNest off={covered}>
    {tab === "todo" ? <Todo key={reseed} card={todoCard} />
      : tab === "mail" ? <Mail key={reseed} />
        : tab === "calendar" ? <Calendar key={reseed} />
          // One parent and one key per screen in every tier, so a turn of the
          // iPad (or a Split View resize) changes which of them are drawn and
          // never remounts the one that stays: Home is drawn beside a project in
          // split and instead of it elsewhere; a chosen project is the same
          // element in all of them.
          : <>
            {splitProjects || project === null || terminal ? home : null}
            {terminal ? null : project ?? (splitProjects ? <div key="empty" className="home-empty split-empty" data-steer-pane="detail">
              <span className="home-empty-glyph" aria-hidden="true"><DiamondIcon size="1em" /></span>
              <strong>{t(emptyChat ? "mobile.split.emptyChatTitle" : "mobile.split.emptyTitle")}</strong>
              <p>{t(emptyChat ? "mobile.split.emptyChatHint" : "mobile.split.emptyHint")}</p>
              {lantern && isUntested("mobile.twoPanes") && <span className="untested">{t("mobile.newTab.untested")}</span>}
            </div> : null)}
          </>}
    {terminal ? null : projectWheel}
    {/* Inside the same nest as the screen, so its back layer wins over the screen's. */}
    {!terminal && <SteeringConfirm />}
    {lantern && pickingAgent && <NewAgentSheet onPick={startAgentIn} onClose={() => setPickingAgent(false)} />}
    </BackNest></SelectedTab.Provider>
    {lantern
      ? <PartBar active={tab === "projects" ? part : "tools"} open={openPart} needs={tab === "projects" && (splitProjects || project === null || terminal) ? needs : null} />
      : <TabBar active={tab} open={openSection} hidden={hiddenSections} />}
    {actions && <ActionRail search={() => { requestFind(); setHomePart("projects"); }} newAgent={() => setPickingAgent(true)} />}
    {!terminal && <SteeringBar />}
    {secretsUntrusted && <SecretsRepinSheet onClose={() => setSecretsUntrusted(false)} />}
    {!secretsUntrusted && secretsNewCode && <SecretsNewCodeSheet onClose={() => setSecretsNewCode(false)} />}
  </div>;
  return <>
    {chat}
    {shellView}
    {terminal && <SteeringBar />}
  </>;
}
