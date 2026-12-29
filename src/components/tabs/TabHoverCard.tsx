import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  effectiveTabLocation,
  isPtyTabKind,
  isResumableAgentTab,
  remoteHostIdOf,
  type TabEntry,
  type TabKind,
} from "../../stores/tabs";
import {
  isLocatableKind,
  localityHostLabel,
  type LocalityHost,
} from "../../stores/tabs/tabLocation";
import { lastPtyOutputAt, useActivityStore } from "../../stores/activity";
import { useAgentTaskStore } from "../../stores/agents/agentTask";
import { useAgentModelsStore } from "../../stores/agents/agentModels";
import { agentRosterFacts, type AgentRosterState } from "../../lib/agents/agentRoster";
import { turnDurationOf } from "../../../shared/turnDuration";
import { turnLabel } from "../cockpit/cockpitFormat";
import { useFileSourcesStore } from "../../stores/viewers/fileSources";
import { type InternalViewer, currentViewerId } from "../../lib/viewers/fileUtils";
import { TAB_ACCENT } from "../../lib/tabs/newTabItems";
import { useI18nStore, useT, type TranslationKey } from "../../lib/i18n";
import { relativeToNow } from "../../lib/agents/agentSchedule";
import { describeTabCost, tabCost } from "../../lib/tabCost";
import { BreakablePath } from "../common/BreakablePath";
import { UntestedTag } from "../common/UntestedTag";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { tabTaskName } from "../../lib/agents/autoTabName";
import { tabKindHasAge } from "../../lib/agents/tabAge";
import { DotIcon } from "../common/icons/Icon";
import { tabMemberInfo, tabMemberTitle, useScopeMemberTable, type MemberTable } from "./TabMemberChip";
import { unreadFor, useTabMessages } from "../../stores/tabMessages";
import { McpStaleHoverMark } from "../terminal/TerminalMcpStaleCard";

/** Friendly, human-readable name for a tab kind, shown as the card's muted
 *  sub-line. Falls back to the raw kind for anything unmapped. */
const KIND_LABEL_KEY: Record<TabKind, TranslationKey> = {
  agent: "tabKind.agent",
  local_agent: "tabKind.local_agent",
  shell: "newTabMenu.groupShell",
  files: "newTabMenu.groupFiles",
  projectfiles: "tabKind.projectfiles",
  embed: "tabKind.embed",
  projects3d: "newTabMenu.itemProjects3d",
  network: "tabKind.network",
  monitor: "tabKind.monitor",
  diskusage: "tabKind.diskusage",
  calendar: "newTabMenu.calendar",
  browser: "newTabMenu.browser",
  printing: "printing.title",
  skillslibrary: "skillsLibrary.title",
  promptchart: "promptChart.heading",
};

/** Which built-in viewer a file tab renders in — "Embedded app" says nothing
 *  exactly where the card is most used, six viewer tabs deep. */
const VIEWER_LABEL_KEY: Record<InternalViewer, TranslationKey> = {
  pdf: "viewerLabel.pdf",
  image: "viewerLabel.image",
  gif: "viewerLabel.gif",
  markdown: "viewerLabel.markdown",
  text: "viewerLabel.text",
  tex: "viewerLabel.tex",
  texworkspace: "viewerLabel.texworkspace",
  table: "viewerLabel.table",
  notebook: "viewerLabel.notebook",
  tensorboard: "viewerLabel.tensorboard",
  diff: "viewerLabel.diff",
  syncdiff: "viewerLabel.syncdiff",
  syncmerge: "viewerLabel.syncmerge",
  gitmerge: "viewerLabel.gitmerge",
  odt: "viewerLabel.odt",
  media: "viewerLabel.media",
  model: "viewerLabel.model",
  html: "viewerLabel.html",
  sqlite: "viewerLabel.sqlite",
  yaml: "viewerLabel.yaml",
  bib: "viewerLabel.bib",
  tabdeck: "viewerLabel.tabdeck",
};

/** The word for what a tab is: its viewer for a file tab ("PDF viewer"),
 *  else its kind ("Shell"). Also the Archive rows' kind word. */
export function tabKindLabelKey(tab: { kind?: TabKind; viewer?: InternalViewer }): TranslationKey {
  // `currentViewerId`: an Archive row is a saved tab, which an older build may
  // have written under a legacy viewer id.
  const viewer = currentViewerId(tab.viewer);
  return tab.kind === "embed" && viewer
    ? VIEWER_LABEL_KEY[viewer] ?? KIND_LABEL_KEY.embed
    : KIND_LABEL_KEY[tab.kind ?? "shell"] ?? KIND_LABEL_KEY.shell;
}

/** What the backend knows an agent tab was handed (`agent_tab_features`,
 *  `services::agent_features`); `null` for a tab this process did not spawn. */
interface AgentTabFeatures {
  sandbox: "fenced" | "host_session" | "unfenced" | null;
  appMcp: string[];
  ownMcp: string[];
  /** Tabtivity's servers are dead: the tab reattached an agent of an earlier run. */
  appMcpStale?: boolean;
  /** Configured in the tab's home but switched off for this folder. */
  ownMcpOff?: string[];
  skills: string[];
  apiKeys: ("anthropic" | "gemini" | "openai")[];
}

/** The last answer per tab in this window: a card the pointer comes back to, or
 *  crosses onto from the next tab, paints whole at once instead of blanking. */
const knownFeatures = new Map<string, AgentTabFeatures | null>();

/** Test seam. */
export function _clearKnownFeaturesForTest(): void {
  knownFeatures.clear();
}

/** An agent tab's state in the cockpit roster's words, so the card and the
 *  roster name one tab's state alike. Idle has none: the quiet-time line says it. */
const AGENT_STATE_KEY: Record<Exclude<AgentRosterState, "idle">, TranslationKey> = {
  working: "cockpit.state.working",
  question: "cockpit.state.asking",
  interrupted: "cockpit.state.interrupted",
  done: "cockpit.state.done",
};

/** Names past this many collapse into "+N more". */
const MAX_SHOWN_NAMES = 6;

/** Gap between the tab and the card, and the keep-inside-the-window margin. */
const GAP = 6;
const MARGIN = 8;

/** "5 s" / "12 min" / "2 h 05 min" — the quiet-time readout. */
function formatQuiet(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** Quote one argument for display only — left bare when it needs no quoting, so
 *  the common `tail -n 60 -F log` reads as typed. Never executed. */
function displayArg(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * What a shell tab Tabtivity opened was started with: the program and its args
 * when it launched one (an install's `bash`, a script's interpreter), and the
 * command it typed into the shell (`initialInput`). A plain shell the user
 * opened has neither, and gets no rows. Fast mode's plain tooltip (`TabBar`)
 * reads it too.
 */
export function shellLaunch(tab: TabEntry): { program: string | null; input: string | null } {
  if (tab.kind !== "shell") return { program: null, input: null };
  const argv = [tab.cmd, ...(tab.args ?? [])].filter((a) => a !== "");
  return {
    program: argv.length ? argv.map(displayArg).join(" ") : null,
    input: tab.initialInput?.trim() || null,
  };
}

/**
 * The folder shown on the card. A file tab's `cwd` is just the project root —
 * the same for every file tab, so it says nothing; show the file's FOLDER
 * relative to that root instead (the filename is already the card's title; a
 * root-level file shows no path row at all). Falls back to the absolute folder
 * for a file outside the root, e.g. a remote-native host path. Non-file tabs
 * keep their cwd.
 */
function cardPath(tab: TabEntry): string {
  if (tab.kind !== "embed" || !tab.embedPath) return tab.cwd;
  const dirOf = (p: string) => {
    const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
    return i >= 0 ? p.slice(0, i) : "";
  };
  const sep = tab.embedPath[tab.cwd.length];
  return tab.embedPath.startsWith(tab.cwd) && (sep === "/" || sep === "\\")
    ? dirOf(tab.embedPath.slice(tab.cwd.length + 1))
    : dirOf(tab.embedPath);
}

/**
 * Hover card for a tab — the tab-bar counterpart to `ProjectHoverCard`. Reuses
 * the project popup's row classes and the shared `.hover-card` sections (who
 * it is · the last prompt · how it runs · where it lives, split by hairlines)
 * so the two hovers look identical. Rendered
 * into a portal by BOTH tab strips (the main window's `TabBar` and the detached
 * popout's `DetachedCenterPanel`), which is why it takes the whole `TabEntry`
 * and derives everything itself — the stores it reads (agent task title, file
 * source, activity) are per-window heaps, so each window's card shows what that
 * window knows and nothing has to be threaded across.
 *
 * `anchorX` is the tab's horizontal centre and `anchorY` its bottom edge. The
 * card measures itself and clamps into the viewport (a tab near the right/left
 * edge would otherwise push the centred card off-screen — "out of the app"), and
 * flips above the bar if it would overflow the bottom.
 */
export function TabHoverCard({
  tab,
  scope,
  /** Whether the owning project is a remote (SSH) one — gates the locality
   *  line. The detached window is inert to the projects store and omits it. */
  isRemote = false,
  /** The owning project lives only on its host (`isHostPinned`): the line says
   *  where the tab really runs, whatever location it stored. */
  hostPinned = false,
  /** Primary host name + worker machines, so the locality line can name the
   *  concrete machine ("Primary (gpu-1)", "gpu-2") not just "on host". Omitted by
   *  the detached window (inert to the projects store) → falls back to "on host". */
  primaryHost,
  computeHosts,
  memberTable,
  scopeName,
  hint,
  anchorX,
  anchorY,
}: {
  tab: TabEntry;
  scope: string;
  /** The scope's own name, for a card opened away from that scope's tab strip
   *  where nothing else says which project or box the tab is in. */
  scopeName?: string;
  /** A closing line naming what a click on the hovered control does. */
  hint?: string;
  isRemote?: boolean;
  hostPinned?: boolean;
  primaryHost?: string;
  computeHosts?: LocalityHost[];
  /** The box's members for the "member" row. The main window leaves it out (the
   *  card reads its stores); the popout, inert to them, passes its seeded copy. */
  memberTable?: MemberTable | null;
  anchorX: number;
  anchorY: number;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  // null until measured — kept hidden for that first frame so the clamp doesn't
  // flash the card at the un-clamped position (`settled` below holds it too).
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const ptyId = `${scope}:${tab.key}`;
  // The agent task summary (terminal title); absent when the tab set none.
  const summary = useAgentTaskStore((s) => s.titleByTab[tab.key]);
  // The name the tab's first prompt gave it: on the desktop it shows here
  // only, the tab itself keeps its CLI's name (`lib/agents/autoTabName`).
  const taskName = tabTaskName(tab);
  // When the agent tab was last used, in words. Read at hover, which is when
  // it is read.
  const lang = useI18nStore((s) => s.lang);
  const lastUsed = tabKindHasAge(tab.kind) && tab.lastUsedAt !== undefined
    ? relativeToNow(new Date(Math.min(tab.lastUsedAt, Date.now())), new Date(), lang)
    : null;
  // Viewer file-source (remote-native vs local mirror), published by the file
  // viewers on remote projects; absent otherwise.
  const fileSource = useFileSourcesStore((s) => s.byTab[tab.key]);
  const busy = useActivityStore((s) => !!s.busyByTab[ptyId]);
  // Which member of the box this tab works in (the strip's chip, in words).
  const ownTable = useScopeMemberTable(scope);
  const memberInfo = tabMemberInfo(tab, memberTable ?? ownTable);

  // The "quiet for…" line ages while the card is up; tick it along so a card
  // hovered for a while doesn't freeze at its mount-time reading.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(id);
  }, []);

  const isAgent = tab.kind === "agent" || tab.kind === "local_agent";
  const hostModel = tab.kind === "agent" ? tab.hostModel : undefined;
  const hostModelMachine = useLocalRuntimesStore((s) =>
    hostModel ? s.runtimes.find((r) => r.id === hostModel.runtimeId)?.host?.label : undefined,
  );

  // An agent tab's turn — state, how long, model, last prompt — read the way
  // the cockpit roster reads it (`agentRosterFacts`), so the two never give
  // one tab two answers. Read in render; these subscriptions are what re-render
  // the card when a reading changes under it (the 10 s tick ages the times).
  useActivityStore((s) => s.attentionByTab[ptyId]);
  useActivityStore((s) => s.lastDoneByTab[ptyId]);
  useAgentModelsStore((s) => s.byTab[ptyId]);
  useAgentModelsStore((s) => s.screenByTab[ptyId]);
  const lastPrompt = useAgentModelsStore((s) => (isAgent ? s.promptByTab[ptyId] : undefined));
  // Ask the model store to re-read once per hover (it throttles its own reads):
  // a tab no list has polled would otherwise show no model or prompt.
  useEffect(() => {
    if (!isAgent) return;
    const models = useAgentModelsStore.getState();
    void models.refresh(scope, tab);
    void models.refreshScreen(scope, tab);
  }, [isAgent, scope, tab]);
  const facts = isAgent ? agentRosterFacts(scope, tab, now, { reread: false }) : null;
  // Messages sibling agent tabs left this one (`services::tabs_mcp`): only
  // the count, never their text, which the cockpit's Messages fold shows.
  const unreadMessages = unreadFor(useTabMessages(scope, isAgent && !!tab.id), tab.id);
  const turnText = facts
    ? turnLabel(
        turnDurationOf({
          status: facts.state,
          turnStartedAt: facts.turnStartedAt,
          workingAt: facts.workingAt,
          doneAt: facts.doneAt,
          subagents: facts.subagents,
        }),
        facts.doneAt,
        now,
        t,
      )
    : "";

  // What the agent was handed — sandbox, MCP servers, skills, API key — asked
  // once per hover; a tab this window's backend did not spawn answers null and
  // gets no rows. Those rows are a good part of the card and the answer reads
  // and parses the home's config, so a first hover stays hidden until it is in:
  // painted first, the card visibly jumps when they land. The answer is held
  // with its tab's id, or one tab's rows would show on the next tab's card.
  const [answer, setAnswer] = useState<{ id: string; features: AgentTabFeatures | null } | null>(null);
  const held = answer?.id === ptyId ? answer : null;
  const features = held ? held.features : (knownFeatures.get(ptyId) ?? null);
  const settled = !isAgent || held !== null || knownFeatures.has(ptyId);
  useEffect(() => {
    if (!isAgent) return;
    let live = true;
    const settle = (f: AgentTabFeatures | null) => {
      knownFeatures.set(ptyId, f);
      if (live) setAnswer({ id: ptyId, features: f });
    };
    invoke<AgentTabFeatures | null>("agent_tab_features", { id: ptyId })
      // Nothing known, or an answer not shaped like one: no rows.
      .then((f) => settle(f && !Array.isArray(f) ? f : null))
      .catch(() => settle(null));
    return () => {
      live = false;
    };
  }, [isAgent, ptyId]);

  // Muted kind line, enriched with what the tiny tab badges can only hint at:
  // the concrete viewer, where the process runs (remote projects), and which
  // side a viewed file came from. An agent's permission mode is deliberately
  // absent: it is set inside the agent's own CLI and Tabtivity does not track it.
  const kindBits: string[] = [t(tabKindLabelKey(tab))];
  // An agent tab on its machine's model server says where its prompts go.
  if (hostModel) kindBits.push(t("localRuntime.onHost.tabTitle", { model: hostModel.model, machine: hostModelMachine ?? hostModel.runtimeId }));
  if (isRemote && isLocatableKind(tab.kind)) {
    const loc = effectiveTabLocation(tab, { hostPinned });
    if (remoteHostIdOf(loc) === null) {
      kindBits.push(t("tabHoverCard.localMirror"));
    } else {
      // Name the concrete machine when known ("Primary (gpu-1)" / "gpu-2"); the
      // detached window has no host list, so it degrades to a generic label.
      const named = primaryHost || computeHosts ? localityHostLabel(loc, { primaryHost, computeHosts }) : null;
      kindBits.push(named ? t("tabHoverCard.onHost", { name: named }) : t("tabHoverCard.onHostSsh"));
    }
  }
  if (scopeName) kindBits.push(scopeName);
  if (tab.kind === "embed" && fileSource === "remote") {
    kindBits.push(t("tabHoverCard.remoteNative"));
  } else if (tab.kind === "embed" && fileSource === "local") {
    kindBits.push(t("tabHoverCard.localMirror"));
  }

  // "working" / "quiet for N min" — only for tabs that own a process, and only
  // once it produced output this session (a window that never saw the PTY —
  // e.g. a fresh popout — has nothing truthful to say, so it says nothing).
  const lastOut = isPtyTabKind(tab.kind) ? lastPtyOutputAt(ptyId) : undefined;
  const plainActivity = busy
    ? t("tabHoverCard.working")
    : lastOut !== undefined
      ? t("tabHoverCard.quietFor", { duration: formatQuiet(now - lastOut) })
      : null;
  // An agent says what its turn is doing and how long it ran ("Working · 4m so
  // far", "Finished · took 12m · finished 2 minutes ago"); a quiet one whose
  // last turn is known says that instead of a second "quiet for".
  const agentState = facts && facts.state !== "idle" ? t(AGENT_STATE_KEY[facts.state]) : null;
  const activity =
    [
      agentState ?? (turnText ? null : plainActivity),
      turnText,
      facts?.subagents ? t("tabHoverCard.subagentsAtWork", { count: facts.subagents }) : null,
    ]
      .filter(Boolean)
      .join(" · ") || null;
  const activityTone = facts
    ? facts.state === "working"
      ? " working"
      : facts.state === "question"
        ? " asking"
        : ""
    : busy
      ? " working"
      : "";

  // Whether the conversation survives an app restart — a real behavioral split
  // between agents (see RESUMABLE_AGENTS) that nothing else surfaces.
  const restart = isAgent
    ? isResumableAgentTab(tab)
      ? t("tabHoverCard.resumesOnRelaunch")
      : t("tabHoverCard.droppedOnRelaunch")
    : null;

  const path = cardPath(tab);
  const launch = shellLaunch(tab);

  // What the tab holds in this window (an estimate; `lib/tabCost`). Read in
  // render — the 10 s tick above refreshes it while the card is up.
  const costInfo = tabCost(scope, tab);
  const cost = costInfo ? describeTabCost(costInfo, t) : null;

  const featureRows: { label: string; value: ReactNode }[] = [];
  if (features?.sandbox) {
    featureRows.push({ label: t("tabHoverCard.sandboxLabel"), value: t(`tabHoverCard.sandbox.${features.sandbox}`) });
  }
  if (features?.appMcpStale) featureRows.push({ label: t("tabHoverCard.mcpStaleLabel"), value: <McpStaleHoverMark /> });
  // Each server green when the CLI starts it, red when it is switched off.
  const mcp = [
    ...[...(features?.appMcp ?? []), ...(features?.ownMcp ?? [])].map((name) => ({ name, on: true })),
    ...(features?.ownMcpOff ?? []).map((name) => ({ name, on: false })),
  ];
  if (mcp.length) {
    const shown = mcp.slice(0, MAX_SHOWN_NAMES);
    featureRows.push({
      label: t("tabHoverCard.mcpLabel"),
      value: (
        <span className="hover-card-chips">
          {shown.map((s) => (
            <span key={s.name} className={`pill-popup-tag tab-popup-mcp ${s.on ? "on" : "off"}`}>{s.name}</span>
          ))}
          {mcp.length > shown.length && (
            <span className="pill-popup-tag no-lamp">{t("tabHoverCard.moreNames", { count: mcp.length - shown.length })}</span>
          )}
        </span>
      ),
    });
  }
  if (features?.skills?.length) {
    const skills = features.skills;
    featureRows.push({
      label: t("tabHoverCard.skillsLabel"),
      value: (
        <span className="hover-card-chips">
          {skills.slice(0, MAX_SHOWN_NAMES).map((name) => (
            <span key={name} className="pill-popup-tag no-lamp">{name}</span>
          ))}
          {skills.length > MAX_SHOWN_NAMES && (
            <span className="pill-popup-tag no-lamp">{t("tabHoverCard.moreNames", { count: skills.length - MAX_SHOWN_NAMES })}</span>
          )}
        </span>
      ),
    });
  }
  if (features?.apiKeys?.length) {
    const providers = features.apiKeys.map((p) => t(`tabHoverCard.provider.${p}`)).join(", ");
    featureRows.push({ label: t("tabHoverCard.apiKeyLabel"), value: t("tabHoverCard.apiKeyValue", { providers }) });
  }

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    // Centre under the tab, then clamp horizontally within the window.
    let left = anchorX - width / 2;
    left = Math.max(MARGIN, Math.min(left, window.innerWidth - MARGIN - width));
    // Below the bar by default; flip above it if that would run off the bottom.
    let top = anchorY + GAP;
    if (top + height > window.innerHeight - MARGIN) {
      top = Math.max(MARGIN, anchorY - height - GAP);
    }
    setPos({ left, top });
  }, [anchorX, anchorY, tab, summary, fileSource, activity, restart, path, cost, launch.program, launch.input, features, memberInfo?.kind, memberInfo?.name, facts?.model, lastPrompt, hint, unreadMessages, lastUsed]);

  // The grid's rows: what the tab is and how it runs, one label per row.
  const hasRows =
    !!taskName || !!memberInfo || !!(activity && !agentState) || !!lastUsed || !!facts?.model || unreadMessages > 0
    || !!restart || featureRows.length > 0 || !!launch.program || !!launch.input || !!cost;

  return createPortal(
    <div
      ref={ref}
      className="project-pill-popup tab-popup hover-card"
      style={{
        left: pos?.left ?? anchorX,
        top: pos?.top ?? anchorY,
        // Own the position via left/top (with JS clamping); drop the shared
        // class's centring transform so the measured box maps 1:1 to the window.
        transform: "none",
        visibility: pos && settled ? "visible" : "hidden",
      }}
    >
      <span className="hover-card-section">
        <span className="tab-popup-header">
          <span className="tab-popup-dot" style={{ color: TAB_ACCENT[tab.kind] }}>
            <DotIcon />
          </span>
          <span className="tab-popup-label">{tab.label}</span>
          {/* An agent's turn as a chip beside its name ("Working · 4m so far"). */}
          {agentState && activity && (
            <span className={`pill-popup-tag tab-popup-meta tab-popup-state${activityTone}`}>{activity}</span>
          )}
        </span>
        <span className="tab-popup-kind">
          {kindBits.join(" · ")}
          {hostModel && <UntestedTag id="localRuntime.hostTab" />}
          <UntestedTag id="hoverCards.sections" />
        </span>
        {summary && <span className="pill-popup-description">{summary}</span>}
      </span>
      {lastPrompt && (
        <span className="hover-card-section">
          <span className="hover-card-label">
            {t("tabHoverCard.lastPromptLabel")}
            {!facts?.model && <> <UntestedTag id="tabHoverCard.agentTurn" /></>}
          </span>
          <span className="tab-popup-prompt">{lastPrompt}</span>
        </span>
      )}
      {hasRows && (
        <span className="hover-card-section hover-card-grid">
          {taskName && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">
                {t("tabHoverCard.taskLabel")} <UntestedTag id="agents.autoTabName" />
              </span>
              <span className="tab-popup-meta">{taskName}</span>
            </span>
          )}
          {memberInfo && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">
                {t("tabHoverCard.memberLabel")} <UntestedTag id="tabHoverCard.memberLabel" />
              </span>
              <span className="tab-popup-meta tab-popup-member">
                <span className={`tab-member-mark${memberInfo.kind === "box" ? " box" : ""}`} style={{ background: memberInfo.color }} aria-hidden="true" />
                {tabMemberTitle(memberInfo, t)}
              </span>
            </span>
          )}
          {activity && !agentState && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">{t("tabHoverCard.activityLabel")}</span>
              <span className={`tab-popup-meta${activityTone}`}>{activity}</span>
            </span>
          )}
          {lastUsed && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">
                {t("tabHoverCard.lastUsedLabel")} <UntestedTag id="tabs.ageBar" />
              </span>
              <span className="tab-popup-meta">{lastUsed}</span>
            </span>
          )}
          {facts?.model && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">
                {t("tabHoverCard.modelLabel")} <UntestedTag id="tabHoverCard.agentTurn" />
              </span>
              <span className="tab-popup-meta">{facts.model}</span>
            </span>
          )}
          {unreadMessages > 0 && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">
                {t("tabsMcp.hoverLabel")} <UntestedTag id="tabs.mcp.traffic" />
              </span>
              <span className="tab-popup-meta">{t("tabsMcp.unreadCount", { count: unreadMessages })}</span>
            </span>
          )}
          {restart && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">{t("tabHoverCard.restartLabel")}</span>
              <span className="tab-popup-meta">{restart}</span>
            </span>
          )}
          {featureRows.map((row, i) => (
            <span key={row.label} className="pill-popup-path-row">
              <span className="pill-popup-path-label">
                {row.label}
                {i === 0 && <> <UntestedTag id="tabHoverCard.agentFeatures" /></>}
              </span>
              <span className="tab-popup-meta">{row.value}</span>
            </span>
          ))}
          {launch.program && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">
                {t("tabHoverCard.programLabel")} <UntestedTag id="tabHoverCard.shellLaunch" />
              </span>
              <span className="tab-popup-command">{launch.program}</span>
            </span>
          )}
          {launch.input && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">
                {t("tabHoverCard.commandLabel")}
                {!launch.program && <> <UntestedTag id="tabHoverCard.shellLaunch" /></>}
              </span>
              <span className="tab-popup-command">{launch.input}</span>
            </span>
          )}
          {cost && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">
                {t("tabCost.label")} <UntestedTag id="tabCost.hover" />
              </span>
              <span className="tab-popup-meta">{cost}</span>
            </span>
          )}
        </span>
      )}
      {(path || tab.sessionId || hint) && (
        <span className="hover-card-section hover-card-foot">
          {path && <span className="pill-popup-path"><BreakablePath path={path} /></span>}
          {tab.sessionId && (
            <span className="pill-popup-path-row">
              <span className="pill-popup-path-label">{t("tabHoverCard.sessionLabel")}</span>
              <span className="pill-popup-path">{tab.sessionId}</span>
            </span>
          )}
          {hint && <span className="tab-popup-kind">{hint}</span>}
        </span>
      )}
    </div>,
    document.body,
  );
}
