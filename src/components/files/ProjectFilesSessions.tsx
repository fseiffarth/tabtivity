import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import type { ProjectEntry } from "../../types";
import { UntestedTag } from "../common/UntestedTag";
import type { useDialogs } from "../common/PromptDialogs";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { persistentSessionOf } from "../../lib/remote/closeRemoteTab";
import { hostAgentTabSpec, reopenClosedHostSession } from "../../lib/remote/hostSessionTab";
import { sessionKindFromName, type TmuxSessionKind } from "../../lib/terminal/tmuxSession";
import {
  sessionHostsOf,
  useHostSessionsStore,
  useShowAllSessions,
  type SessionRow,
} from "../../stores/remote/hostSessions";
import { useT, type TranslationKey } from "../../lib/i18n";
import { CloseIcon, DotIcon, RingIcon } from "../common/icons/Icon";
import { tmuxSessionRest } from "../../lib/brandMigration";
import { SidePanelViewTitle } from "./SidePanelViewTitle";

/** How long the pointer must rest on a session row before its stats card opens
 *  (TODO #85) — same value and rationale as `FileTree`'s `TOOLTIP_DWELL_MS`:
 *  long enough that a mouse merely passing over the list never triggers it. */
const TOOLTIP_DWELL_MS = 400;

/** The row's own name button shows a short, stable label rather than the raw
 *  `tabtivity-<uuid>` — meaningless to read at a glance and mostly there to keep
 *  the name unique. The full id lives in the session-stats popup instead
 *  (`SessionStatsCard` below), alongside the rest of the row's detail. A
 *  hand-started/foreign session's name is usually short and meaningful
 *  (`train`), so it's shown as-is. */
function sessionDisplayName(
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
  name: string,
): string {
  return tmuxSessionRest(name) !== null ? t("projectFilesView.sessionLabel") : name;
}

/** The Sessions view's per-machine session-type sub-heading (TODO #85): one label
 *  per {@link TmuxSessionKind} bucket. `other` groups foreign/legacy/renamed
 *  sessions the name cannot attribute to an agent or a shell. */
const SESSION_KIND_LABEL: Record<TmuxSessionKind, TranslationKey> = {
  agent: "projectFilesView.sessionKindAgents",
  shell: "projectFilesView.sessionKindShells",
  other: "projectFilesView.sessionKindOther",
};

/** Absolute local-time readout for a host-clock epoch timestamp, for the
 *  session-stats popup (the row itself only ever shows relative age). */
function absoluteTime(epochSecs: number): string {
  return new Date(epochSecs * 1000).toLocaleString();
}

/** "How long has this session existed" / "how long has it sat idle", as a
 *  compact duration (not the `relativeAge` "N ago" phrasing, which reads
 *  wrong as a label next to "Uptime"/"Idle for"). */
function relativeDuration(epochSecs: number): string {
  const secs = Math.max(0, Math.floor(Date.now() / 1000) - epochSecs);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

/** Anchor for the per-row session-stats hover card (TODO #85) — the same
 *  dwell-triggered tooltip pattern `FileTree` uses for a file/folder row
 *  (`handleEntryMouseEnter`/`.file-tooltip`), applied to a session row. Carries
 *  only the (host, name) identity, not a snapshot of the session — the card
 *  looks the live row up from `sessionRows` on every render, so its stats keep
 *  advancing with the Sessions view's shared poll (`HOST_SESSIONS_POLL_MS`) while it's open, rather than
 *  freezing at whatever "working"/uptime the session had when the dwell fired. */
interface SessionTooltip {
  rect: DOMRect;
  hostId: string;
  name: string;
}

// A single shared empty array for scopes with no registered tabs. Must be a
// stable reference — a Zustand selector that returned a fresh `[]` here would
// make `useSyncExternalStore` see a new snapshot every render and loop forever.
const EMPTY_SCOPE_TABS: TabEntry[] = [];

/** The Sessions view's state and actions: the host sessions grouped by machine
 *  and kind, the tab that owns each, the stats card's dwell, and open, rename
 *  and kill. Held by the panel: the stats card is drawn whatever the view. */
export function useProjectSessions({ t, scope, projectId, project, projectDir, sessionRows, confirmAction, promptText }: {
  t: ReturnType<typeof useT>;
  scope: string;
  projectId: string | null;
  project: ProjectEntry | null;
  projectDir: string;
  /** The shared reading (`useHostSessions`), which the panel counts too. */
  sessionRows: SessionRow[];
  confirmAction: ReturnType<typeof useDialogs>["confirmAction"];
  promptText: ReturnType<typeof useDialogs>["promptText"];
}) {
  const sessionHosts = useMemo(() => sessionHostsOf(project), [project]);
  // The Sessions list is scoped to THIS project by default (the backend filters
  // by session name, falling back to the session's working directory for the
  // pre-scoping and hand-started ones a name cannot attribute). This is the
  // escape hatch: a host's full listing, so a session running outside any
  // project tree — an orphaned run whose tab is long gone — is still reachable
  // to attach to or kill. Shared like the list itself: it changes what the
  // backend returns, so two viewers of one project must not hold two answers.
  const [showAllSessions, setShowAllSessions] = useShowAllSessions(projectId);

  // Per-row session-stats hover card (TODO #85): the exact dwell-tooltip
  // mechanism `FileTree` uses for a file/folder row — open on a genuine pause,
  // not mere mouse-in (a bare `onMouseEnter` measurement would reflow on every
  // pass over the list), close immediately on leave.
  const [sessionTooltip, setSessionTooltip] = useState<SessionTooltip | null>(null);
  const sessionTooltipRef = useRef<HTMLDivElement | null>(null);
  const sessionTooltipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function cancelSessionTooltipTimer() {
    if (sessionTooltipTimer.current !== null) {
      clearTimeout(sessionTooltipTimer.current);
      sessionTooltipTimer.current = null;
    }
  }
  useEffect(() => () => cancelSessionTooltipTimer(), []);
  function handleSessionRowMouseEnter(e: React.MouseEvent<HTMLDivElement>, hostId: string, name: string) {
    const row = e.currentTarget;
    cancelSessionTooltipTimer();
    sessionTooltipTimer.current = setTimeout(() => {
      sessionTooltipTimer.current = null;
      setSessionTooltip({ rect: row.getBoundingClientRect(), hostId, name });
    }, TOOLTIP_DWELL_MS);
  }
  function handleSessionRowMouseLeave() {
    cancelSessionTooltipTimer();
    setSessionTooltip(null);
  }
  // Vertical-only overflow correction, same as `FileTree`'s `tooltipShift`: a
  // row near the bottom of a short docked viewer still measures its anchor
  // against the whole app window, so an unclamped `top` could push the card
  // past the window's bottom edge. Horizontal side is picked in the render
  // below (whichever side of the row has more room).
  const [sessionTooltipShift, setSessionTooltipShift] = useState(0);
  useLayoutEffect(() => {
    if (!sessionTooltip) {
      setSessionTooltipShift(0);
      return;
    }
    const el = sessionTooltipRef.current;
    if (!el) {
      setSessionTooltipShift(0);
      return;
    }
    const overflow = sessionTooltip.rect.top + el.offsetHeight - (window.innerHeight - 8);
    setSessionTooltipShift(overflow > 0 ? overflow : 0);
  }, [sessionTooltip]);
  // Closing a session (kill/rename) drops it from `sessionRows`; the card has
  // no session left to look up, so it self-closes rather than showing
  // stale/blank stats.
  useEffect(() => {
    if (!sessionTooltip) return;
    const stillThere = sessionRows.some(
      (r) => r.hostId === sessionTooltip.hostId && r.session.name === sessionTooltip.name,
    );
    if (!stillThere) setSessionTooltip(null);
  }, [sessionRows, sessionTooltip]);

  // Keep the Sessions view grouped in the configured machine order. A fallback
  // group preserves a row if a machine was renamed or removed while its list
  // request was still in flight.
  const sessionGroups = useMemo(() => {
    const groups = new Map<string, { hostId: string; hostLabel: string; rows: SessionRow[] }>();
    for (const host of sessionHosts)
      groups.set(host.id, { hostId: host.id, hostLabel: host.label, rows: [] });
    for (const row of sessionRows) {
      const group = groups.get(row.hostId);
      if (group) group.rows.push(row);
      else groups.set(row.hostId, { hostId: row.hostId, hostLabel: row.hostLabel, rows: [row] });
    }
    // Within each machine, split the sessions by the kind of tab they back
    // (`sessionKindFromName`), in a fixed order so the sub-headings never reshuffle
    // as sessions come and go. An empty bucket is dropped — a header for a type this
    // host is not running would be noise — and `other` (foreign/legacy/renamed
    // sessions) only appears when there is at least one, so an ordinary all-Tabtivity
    // host shows just Agents/Shells.
    return [...groups.values()]
      .filter((group) => group.rows.length > 0)
      .map((group) => {
        const byKind = new Map<TmuxSessionKind, SessionRow[]>();
        for (const row of group.rows) {
          const kind = sessionKindFromName(row.session.name);
          (byKind.get(kind) ?? byKind.set(kind, []).get(kind)!).push(row);
        }
        const kindGroups = (["agent", "shell", "other"] as const)
          .map((kind) => ({ kind, rows: byKind.get(kind) ?? [] }))
          .filter((kg) => kg.rows.length > 0);
        return { ...group, kindGroups };
      });
  }, [sessionHosts, sessionRows]);

  // The (host, session) each open shell tab of this scope owns, so a Sessions row
  // can reveal the tab that runs it instead of opening a second attach.
  // Coalesce to the shared empty array OUTSIDE the selector: a selector that
  // returns a fresh `[]` when this scope has no tabs yields a new snapshot on
  // every render, which makes `useSyncExternalStore` loop forever ("getSnapshot
  // should be cached" → Maximum update depth). Returning the stored array (stable)
  // or `undefined` (stable) from the selector, then defaulting here, is loop-safe.
  const scopeTabs = useTabsStore((s) => s.tabsByScope[scope]) ?? EMPTY_SCOPE_TABS;
  const sessionOwners = useMemo(() => {
    const m = new Map<string, string>(); // `${hostId}\0${name}` → owning tab key
    for (const tab of scopeTabs) {
      const info = persistentSessionOf(scope, tab);
      if (info) m.set(`${info.hostId} ${info.session}`, tab.key);
    }
    return m;
  }, [scopeTabs, scope]);
  // The tab in front, so its session's row reads as the current one.
  const currentTabKey = useTabsStore((s) => (s.scope === scope ? s.activeKey : null));

  // Open a host session in a tab: reveal the owning tab if one exists; bring an
  // agent session back as its agent tab (`lib/remote/hostSessionTab`), so it keeps
  // its Chat view and resume; else add a shell tab on THAT host that ATTACHES to
  // the named session (idempotent; `-D` detaches any other client). The tab
  // carries the name so it reattaches across a restart, and its locality is the
  // row's host. Asking the host takes a round trip, which a second click must
  // not turn into a second tab.
  const openingSessions = useRef(new Set<string>());
  const openSession = async (hostId: string, name: string) => {
    if (!projectId) return;
    const opening = `${hostId} ${name}`;
    const ownerKey = sessionOwners.get(opening);
    if (ownerKey) {
      useTabsStore.getState().setActive(ownerKey);
      return;
    }
    if (openingSessions.current.has(opening) || reopenClosedHostSession(projectId, hostId, name)) return;
    const location = hostId === "primary" ? "remote" : (`host:${hostId}` as const);
    openingSessions.current.add(opening);
    const agentTab = await hostAgentTabSpec(projectId, hostId, name, { cwd: projectDir, location }, t);
    openingSessions.current.delete(opening);
    useTabsStore.getState().addTabToScope(
      projectId,
      agentTab ?? {
        label: tmuxSessionRest(name) !== null ? "session" : name,
        cmd: "",
        args: [],
        cwd: projectDir,
        kind: "shell",
        location,
        tmuxAttach: name,
      },
    );
  };

  // Kill a host session (per-row, confirmed). Drops the row optimistically; the
  // poll reconciles. Unlike a tab close (which merely detaches), a kill terminates
  // the session, so the tab that owns it — now attached to a dead session — is
  // closed too rather than left showing a defunct terminal.
  const killSession = async (hostId: string, name: string) => {
    if (!projectId) return;
    const ok = await confirmAction({
      title: t("projectFilesView.killSessionDialogTitle"),
      body: t("projectFilesView.confirmKillSession", { name }),
      confirmLabel: t("projectFilesView.killSessionAction"),
      danger: true,
    });
    if (!ok) return;
    const ownerKey = sessionOwners.get(`${hostId} ${name}`);
    invoke("remote_tmux_kill", { projectId, hostId, session: name })
      .then(() => {
        // Into the SHARED list, so the panel, the tab and every docked column
        // drop the row together rather than each waiting out its own poll.
        useHostSessionsStore.getState().dropRow(projectId, hostId, name);
        if (ownerKey) useTabsStore.getState().removeTab(ownerKey);
      })
      .catch(() => {});
  };

  // A session is "closed" when no tab of this scope owns it and no client is
  // attached to it — a run whose tab is gone, not one open in another window.
  const isClosedSession = (hostId: string, s: SessionRow["session"]) =>
    !s.attached && !sessionOwners.has(`${hostId} ${s.name}`);

  // Kill every session a machine group lists, or only its closed ones (confirmed
  // once). Exactly the rows shown — this project's, or the whole host's under
  // "All host sessions" — and each kill settles on its own, so one failure
  // leaves only its row behind.
  const killHostSessions = async (
    hostId: string,
    hostLabel: string,
    rows: SessionRow[],
    closedOnly: boolean,
  ) => {
    if (!projectId || rows.length === 0) return;
    const ok = await confirmAction({
      title: t(
        closedOnly
          ? "projectFilesView.killClosedSessionsDialogTitle"
          : "projectFilesView.killAllSessionsDialogTitle",
      ),
      body: t(
        closedOnly
          ? rows.length === 1
            ? "projectFilesView.confirmKillClosedSessionsOne"
            : "projectFilesView.confirmKillClosedSessionsMany"
          : rows.length === 1
            ? "projectFilesView.confirmKillAllSessionsOne"
            : "projectFilesView.confirmKillAllSessionsMany",
        { count: rows.length, host: hostLabel },
      ),
      confirmLabel: t(
        closedOnly ? "projectFilesView.killClosedSessionsAction" : "projectFilesView.killAllSessionsAction",
      ),
      danger: true,
    });
    if (!ok) return;
    await Promise.all(
      rows.map(({ session: s }) => {
        const ownerKey = sessionOwners.get(`${hostId} ${s.name}`);
        return invoke("remote_tmux_kill", { projectId, hostId, session: s.name })
          .then(() => {
            useHostSessionsStore.getState().dropRow(projectId, hostId, s.name);
            if (ownerKey) useTabsStore.getState().removeTab(ownerKey);
          })
          .catch(() => {});
      }),
    );
  };

  // Rename a host session (per-row). The name must be tmux-safe; on success the
  // owning tab's persisted name is updated too, so it reattaches to the renamed
  // session after a restart (the live client stays attached — rename never drops it).
  const renameSession = async (hostId: string, oldName: string) => {
    if (!projectId) return;
    await promptText(
      {
        title: t("projectFilesView.renameSessionDialogTitle"),
        label: t("projectFilesView.renameSessionPrompt"),
        initial: oldName,
        confirmLabel: t("common.rename"),
        unchanged: oldName,
        // The tmux-safe check was an alert that threw the typed name away; as a
        // validator it lands under the field, with the name still in it.
        validate: (next) =>
          /^[A-Za-z0-9_-]+$/.test(next) ? null : t("projectFilesView.sessionNameInvalid"),
      },
      async (next) => {
        await invoke("remote_tmux_rename", {
          projectId,
          hostId,
          session: oldName,
          newName: next,
        });
        const ownerKey = sessionOwners.get(`${hostId} ${oldName}`);
        if (ownerKey) useTabsStore.getState().setTabTmuxName(scope, ownerKey, next);
        useHostSessionsStore.getState().renameRow(projectId, hostId, oldName, next);
      },
    );
  };
  return {
    sessionTooltip, sessionTooltipRef, sessionTooltipShift, sessionGroups, sessionOwners, currentTabKey,
    showAllSessions, setShowAllSessions, handleSessionRowMouseEnter, handleSessionRowMouseLeave, openSession,
    killSession, isClosedSession, killHostSessions, renameSession,
  };
}

/** The Sessions view: the persistent (tmux) sessions on the project's hosts,
 *  and the bulk kills at its foot. */
export function SessionsView({ sessions, sessionRows, remoteBlocked }: {
  sessions: ReturnType<typeof useProjectSessions>;
  sessionRows: SessionRow[];
  remoteBlocked: boolean;
}) {
  const t = useT();
  const {
    sessionGroups, sessionOwners, currentTabKey, showAllSessions, setShowAllSessions, handleSessionRowMouseEnter,
    handleSessionRowMouseLeave, openSession, killSession, isClosedSession, killHostSessions, renameSession,
  } = sessions;
  return (
    <>
    <div className="side-panel-scroll sp-list-view sessions-view" style={{ flex: 1, overflowY: "auto" }}>
      <div className="sp-toolbar">
        <SidePanelViewTitle view="sessions" count={sessionRows.length} />
        {sessionRows.length > 0 && (
          <span className="sp-toolbar-meta">
            {sessionGroups.length === 1
              ? t("projectFilesView.sessionsLiveOn", { count: sessionRows.length, host: sessionGroups[0].hostLabel })
              : t("projectFilesView.sessionsLiveOnMany", { count: sessionRows.length, hosts: sessionGroups.length })}
          </span>
        )}
        {!remoteBlocked && (
          <span className="sp-toolbar-end">
            <label
              className="tmux-scope-toggle"
              title={t("projectFilesView.tmuxScopeOff") + t("projectFilesView.tmuxScopeOn")}
            >
              <input
                type="checkbox"
                checked={showAllSessions}
                onChange={(e) => setShowAllSessions(e.target.checked)}
              />
              {t("projectFilesView.allHostSessions")}
            </label>
          </span>
        )}
      </div>
      {sessionRows.length === 0 ? (
        <p className="sp-note">
          {t(
            remoteBlocked
              ? "projectFilesView.connectToListSessions"
              : showAllSessions
                ? "projectFilesView.noSessionsOnHosts"
                : "projectFilesView.noSessionsForProject",
          )}
        </p>
      ) : (
        sessionGroups.map(({ hostId, hostLabel, rows: hostRows, kindGroups }) => (
          <section
            className="tmux-machine-group"
            key={hostId}
            aria-label={t("projectFilesView.persistentSessionsOnHostAria", { host: hostLabel })}
          >
            {/* The machine is the group's head when there are several; the
                bulk kills live in the view's foot. */}
            {sessionGroups.length > 1 && (
              <div className="sp-head tmux-machine-head">
                <span className="tmux-machine-group-name">{hostLabel}</span>
                <span className="sp-count">{hostRows.length}</span>
                <UntestedTag id="projectFilesView.8" />
              </div>
            )}
            {kindGroups.map(({ kind, rows }) => (
              <div className="tmux-kind-group" key={kind}>
                <div className="sp-head tmux-kind-head">
                  <span>{t(SESSION_KIND_LABEL[kind])}</span>
                  <span className="sp-count">{rows.length}</span>
                </div>
                {rows.map(({ session: s }) => {
                  const ownerKey = sessionOwners.get(`${hostId} ${s.name}`);
                  const owned = ownerKey !== undefined;
                  const current = owned && ownerKey === currentTabKey;
                  return (
                    <div
                      key={`${hostId} ${s.name}`}
                      className={`sp-row sp-row--two orange-file-row${current ? " selected" : ""}`}
                      aria-current={current ? "true" : undefined}
                      onMouseEnter={(e) => handleSessionRowMouseEnter(e, hostId, s.name)}
                      onMouseLeave={handleSessionRowMouseLeave}
                    >
                      <span className="sp-row-state tmux-attached" aria-hidden="true">
                        {s.attached ? <DotIcon /> : <RingIcon />}
                      </span>
                      <span className="sp-row-act" />
                      <button
                        type="button"
                        className="sp-row-main orange-file-name"
                        title={t(
                          owned ? "projectFilesView.revealTabRunning" : "projectFilesView.attachTo",
                          { name: s.name },
                        )}
                        onClick={() => void openSession(hostId, s.name)}
                      >
                        <span className="sp-row-text">
                          <span className="sp-row-name tmux-session-label">{sessionDisplayName(t, s.name)}</span>
                          <span className="sp-row-sub">
                            <span className={`sp-status${s.working ? " sp-status--running" : ""}`}>
                              {s.working
                                ? s.currentCommand
                                  ? t("projectFilesView.tooltipWorking", { command: s.currentCommand })
                                  : t("projectFilesView.workingTitle")
                                : t("projectFilesView.tooltipIdle")}
                            </span>
                            {owned && (
                              <span className="tmux-session-meta">
                                {t(current ? "projectFilesView.currentMeta" : "projectFilesView.openMeta")}
                              </span>
                            )}
                            {current && (
                              <UntestedTag id="projectFilesView.currentSession" />
                            )}
                          </span>
                        </span>
                      </button>
                      <div className="sp-row-meta orange-file-actions">
                        <button
                          type="button"
                          className="btn-quiet"
                          title={t("projectFilesView.renameSessionTitle")}
                          onClick={() => void renameSession(hostId, s.name)}
                        >
                          {t("projectFilesView.rename")}
                        </button>
                        <button
                          type="button"
                          className="btn-quiet is-danger tmux-kill"
                          title={t("projectFilesView.killSessionTitle")}
                          aria-label={t("projectFilesView.killSessionAria", { name: s.name })}
                          onClick={() => void killSession(hostId, s.name)}
                        >
                          <CloseIcon />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </section>
        ))
      )}
    </div>
    {/* The bulk kills, one row per machine, under the scrolling list. */}
    {sessionGroups.length > 0 && (
      <div className="sp-foot sessions-foot">
        {sessionGroups.map(({ hostId, hostLabel, rows: hostRows }) => (
          <div key={hostId} className="sessions-foot-host">
            {sessionGroups.length > 1 && <span className="sessions-foot-label">{hostLabel}</span>}
            <button
              type="button"
              className="btn-quiet"
              title={t("projectFilesView.killClosedSessionsTitle")}
              aria-label={t("projectFilesView.killClosedSessionsAria", { host: hostLabel })}
              disabled={!hostRows.some((r) => isClosedSession(hostId, r.session))}
              onClick={() =>
                void killHostSessions(
                  hostId,
                  hostLabel,
                  hostRows.filter((r) => isClosedSession(hostId, r.session)),
                  true,
                )
              }
            >
              {t("projectFilesView.endSessionsWithoutTab")}
            </button>
            <button
              type="button"
              className="btn-quiet is-danger"
              title={t("projectFilesView.killAllSessionsTitle")}
              aria-label={t("projectFilesView.killAllSessionsAria", { host: hostLabel })}
              onClick={() => void killHostSessions(hostId, hostLabel, hostRows, false)}
            >
              {t("projectFilesView.endAllSessions")}
            </button>
          </div>
        ))}
      </div>
    )}
    </>
  );
}

/** The hovered session's stats card. */
export function SessionStatsCard({ sessions, sessionTooltip, sessionRows }: {
  sessions: ReturnType<typeof useProjectSessions>;
  sessionTooltip: SessionTooltip;
  sessionRows: SessionRow[];
}) {
  const t = useT();
  const { sessionOwners, sessionTooltipRef, sessionTooltipShift } = sessions;
  const statsRow = sessionRows.find(
    (r) => r.hostId === sessionTooltip.hostId && r.session.name === sessionTooltip.name,
  );
  if (!statsRow) return null;
  const s = statsRow.session;
  const owned = sessionOwners.has(`${statsRow.hostId} ${s.name}`);
  // Same side-picking + vertical-shift positioning as FileTree's `.file-tooltip`:
  // opens toward whichever side of the row has more room, and is pulled up if
  // it would otherwise overflow the window's bottom edge.
  const style: React.CSSProperties =
    window.innerWidth - sessionTooltip.rect.right > sessionTooltip.rect.left
      ? { left: sessionTooltip.rect.right + 8, top: sessionTooltip.rect.top - sessionTooltipShift }
      : { right: window.innerWidth - sessionTooltip.rect.left + 8, top: sessionTooltip.rect.top - sessionTooltipShift };
  return createPortal(
    <div ref={sessionTooltipRef} className="file-tooltip" style={style}>
      <div className="file-tooltip-name">
        {s.name}
        <UntestedTag id="projectFilesView.5" />
      </div>
      <div>
        <span className="file-tooltip-label">{t("projectFilesView.tooltipHost")}</span>
        {statsRow.hostLabel}
      </div>
      <div>
        <span className="file-tooltip-label">{t("projectFilesView.tooltipStatus")}</span>
        {s.working
          ? t("projectFilesView.tooltipWorking", { command: s.currentCommand })
          : t("projectFilesView.tooltipIdle")}
      </div>
      <div>
        <span className="file-tooltip-label">{t("projectFilesView.tooltipUptime")}</span>
        {t("projectFilesView.tooltipSince", {
          duration: relativeDuration(s.created),
          when: absoluteTime(s.created),
        })}
      </div>
      <div>
        <span className="file-tooltip-label">
          {t(s.working ? "projectFilesView.tooltipActive" : "projectFilesView.tooltipIdleFor")}
        </span>
        {s.working ? t("projectFilesView.tooltipNow") : relativeDuration(s.activity)}
      </div>
      <div>
        <span className="file-tooltip-label">{t("projectFilesView.tooltipWindows")}</span>
        {s.windows}
      </div>
      <div>
        <span className="file-tooltip-label">{t("projectFilesView.tooltipAttached")}</span>
        {t(s.attached ? "common.yes" : "common.no")}
      </div>
      <div>
        <span className="file-tooltip-label">{t("projectFilesView.tooltipOpenInTab")}</span>
        {t(owned ? "common.yes" : "common.no")}
      </div>
    </div>,
    document.body,
  );
}
