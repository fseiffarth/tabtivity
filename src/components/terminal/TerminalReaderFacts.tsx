import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import { readAgentUsage } from "../../lib/agents/agentUsage";
import type { ReaderLive } from "../../lib/agents/readerLive";
import { submitScheduledAgentCommand } from "../../lib/agents/scheduledAgentInput";
import { shortPath } from "../../lib/agents/agentReader";
import {
  CARRIES_CONVERSATION,
  sameDir,
  worktreeChoiceText,
  worktreeMoveNote,
  worktreeName,
  worktreeOfPath,
  type GitWorktree,
} from "../../lib/agents/agentWorktrees";
import { splitPtyId } from "../../lib/terminal/ptyId";
import { useProjectsStore } from "../../stores/projects";
import { agentBranchAt, agentSwitchChoicesIn, moveAgentToWorktree, worktreeMoveDir } from "../../stores/agents/agentWorktreeSwitch";
import { terminalFor, watchTerminal } from "../../lib/terminal/terminalRegistry";
import { isClaudeCommand, isCodexCommand } from "../../lib/terminal/terminalControl";
import { UntestedTag } from "../common/UntestedTag";
import { storageKey } from "../../lib/brand";
import { formatTokens } from "../../lib/tokenStats";
import { coldPromptCache, formatCacheWriteUsd, formatIdleTime, useAgentResumeCostStore } from "../../stores/agents/agentResumeCost";
import { isOpenCodeTab } from "../../../mobile-web/src/terminal/openCodeMini";
import { isAntigravityTab } from "../../../mobile-web/src/terminal/antigravity";
import { isCopilotTab } from "../../../mobile-web/src/terminal/copilotStatus";
import { groupOpenCodeModels, isOpenCodeModelList, openCodeModelGroupTitle } from "../../../mobile-web/src/terminal/openCodeModelGroups";
import { filterModelOptions } from "../../../mobile-web/src/terminal/modelRows";
import type { TabEntry } from "../../stores/tabs";
import type { SessionUsage } from "../../../mobile-web/src/api";
import { resetCountdown, resetText } from "../../../mobile-web/src/terminal/limitResets";
import { currentMode, modeChoices, modeFixed, modeOffered, shiftTabKey } from "../../../mobile-web/src/terminal/agentModes";
import { readableScreen } from "../../../mobile-web/src/terminal/readableScreen";
import { CODEX_BOX_RULE, codexComposerFrame, sessionStatus } from "../../../mobile-web/src/terminal/statusLine";
import { sessionLimits } from "../../../mobile-web/src/terminal/sessionUsage";
import { CONTEXT_LOW_PERCENT, contextMeterPercent, shownContextLeft } from "../../../mobile-web/src/terminal/contextMeter";
import { agentFamily } from "../../../shared/agentComposer";
import { limitMeters, parseUsageReport, resolveResetAt, type LimitMeters } from "../../../shared/usageReport";
import { STATUS_AGENTS, TerminalReaderStatus, type ReaderPanel } from "./TerminalReaderStatus";
import { CONTEXT_AGENTS, TerminalReaderContext } from "./TerminalReaderContext";
import { usePoll, type PollRun } from "../../lib/usePoll";
import { CLAUDE_EFFORTS, modelPickOffered, useSessionPicker } from "../../hooks/useSessionPicker";
import { ReaderLaunchDefaults } from "./ReaderLaunchDefaults";
import { CloseIcon } from "../common/icons/Icon";

/** The phone's pacing: how often the CLI's usage panel is read again (the
 * backend floors it besides), and how often the reset countdowns tick. */
const LIMITS_POLL_MS = 120_000;
/** Whether the limit facts show as bars rather than percentages: a click on
 * either one flips both, and the choice outlives the pane. */
const LIMIT_BARS_KEY = storageKey("readerLimitBars");

function readLimitBars(): boolean {
  try {
    return localStorage.getItem(LIMIT_BARS_KEY) === "1";
  } catch {
    return false;
  }
}
const CLOCK_MS = 30_000;
/** More rows than this and the model sheet gets its search field. */
const MODEL_SEARCH_FROM = 8;
/** The phone's mode walk (`mobile-web` `Terminal.tsx` `applyMode`): how long a
 * Shift+Tab is given to redraw the mode line, and how many presses a lap may
 * take before the walk gives up. */
const MODE_SETTLE_MS = 340;
const MODE_CYCLE_LIMIT = 6;
const CODEX_PERMISSIONS_TITLE = "Update Model Permissions";

function emptyCodexComposer(ptyId: string): boolean {
  const term = terminalFor(ptyId);
  if (!term) return false;
  const { lines } = readableScreen(term.buffer.active, term.rows, { plain: true });
  const frame = codexComposerFrame(lines);
  return !!frame && /^›(?:\s+Ask Codex to do anything)?$/u.test(lines[frame.start].text.trimEnd())
    && lines.slice(frame.start + 1, frame.footer).every(({ text }) => !text.trim() || CODEX_BOX_RULE.test(text));
}

/**
 * The Reader's facts row — the phone's (`mobile-web` `Terminal.tsx`
 * `.session-facts`) on the desktop: the model the session prints (a button
 * that opens its own `/model` picker as a list here), the branch, the
 * context left and the account's 5-hour and weekly limits — plus, as the
 * phone's chips, the permission mode (a list walked with Shift+Tab, or one
 * press where the session's modes are unknown) and the reasoning effort (a
 * list sent as Claude's `/effort`; on Codex, the current model's reasoning
 * levels; elsewhere the `/model` picker), and the folder and worktree —
 * the branch chip moves the agent to another worktree of the project
 * (`switchAgentWorktree`), its conversation along where its CLI allows. The status facts
 * come off the pane's live screen (`ReaderLive.status`); the limits from the
 * CLI's usage panel (`agent_usage`, which spends no quota), or — Codex, which
 * has none — from the figures its rollout stores.
 */
export function TerminalReaderFacts({ tab, ptyId, agentLabel, live, modelTag, usage, contextCard, path, effort, onEffortPicked, visible, canReadPermissions, typeKeys, onPicking, statusOpen, statusRequest, onStatusRequest, onStatusClose, chipSlot }: {
  tab: TabEntry;
  ptyId: string;
  agentLabel: string;
  live: ReaderLive;
  /** The tab's model tag when the screen shows no status line. */
  modelTag: string | undefined;
  /** The stored session's own figures (Codex), for what the screen and the
   * usage panel leave out. */
  usage: SessionUsage | undefined;
  /** The newest `/context` card the session's transcript holds. */
  contextCard: string | undefined;
  /** The folder the agent works in, when the screen prints none. */
  path: string | undefined;
  /** The reasoning effort last seen (busy row, transcript), when the status
   * line has none. */
  effort: string | undefined;
  /** A level was sent from the effort list: shown until the session says. */
  onEffortPicked: (effort: string) => void;
  visible: boolean;
  canReadPermissions: boolean;
  typeKeys: (keys: string[], canWrite?: (key: string) => boolean) => Promise<void>;
  /** Whether a session picker is up: the Reader then leaves it out of
   * its own answer buttons. */
  onPicking: (picking: boolean) => void;
  /** The panel open over the composer, if any. */
  statusOpen: ReaderPanel | null;
  statusRequest: number;
  onStatusRequest: (panel: ReaderPanel) => void;
  onStatusClose: () => void;
  /** Takes the row's end, where the composer portals its chip row. */
  chipSlot?: (slot: HTMLDivElement | null) => void;
}) {
  const t = useT();
  const resumeCost = useAgentResumeCostStore((state) => state.byPty[ptyId]);
  const status = live.status;
  const [limits, setLimits] = useState<LimitMeters>({});
  const [readAt, setReadAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [limitBars, setLimitBars] = useState(readLimitBars);
  const toggleLimitBars = () => {
    const next = !limitBars;
    setLimitBars(next);
    try {
      localStorage.setItem(LIMIT_BARS_KEY, next ? "1" : "0");
    } catch {
      // Storage unavailable: the view still flips for this pane.
    }
  };

  // An agent without a usage recipe answers unsupported once: no more asking
  // until the view is shown again or the tab's command changes. (Declared
  // before the poll so a re-show clears it before the poll starts.)
  const limitsUnsupported = useRef(false);
  useEffect(() => {
    limitsUnsupported.current = false;
  }, [visible, tab.kind, tab.cmd]);
  const pollLimits = useCallback((poll: PollRun) => {
    if (limitsUnsupported.current) return;
    return readAgentUsage(tab.cmd).then((report) => {
      if (poll.stopped) return;
      if (!report.supported) {
        limitsUnsupported.current = true;
        return;
      }
      if (!report.raw) return;
      const next = limitMeters(parseUsageReport(report.raw));
      if (!next.session && !next.week) return;
      setLimits(next);
      setReadAt(report.readAt ?? Date.now());
    });
  }, [tab.cmd]);
  // While the Reader shows, with the window in front (`usePoll`).
  usePoll(pollLimits, LIMITS_POLL_MS, { enabled: visible && tab.kind === "agent" });

  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(clock);
  }, [visible]);

  // --- The session's model / permission picker -------------------------------
  const session = useSessionPicker({ tab, ptyId, agentLabel, typeKeys });
  const { picking, picker, step, shownStep, busy, listing, choose, close } = session;
  const permissionPicking = picking && session.command === "/permissions";
  const modelPicking = picking && !permissionPicking;
  const codex = isCodexCommand(tab.cmd);
  const [codexPermission, setCodexPermission] = useState<string>();
  const [permissionsChecked, setPermissionsChecked] = useState(false);
  const readingPermissions = useRef(false);
  const openSessionPicker = useRef(session.open);
  openSessionPicker.current = session.open;
  const permissionPicker = permissionPicking && step?.title === CODEX_PERMISSIONS_TITLE ? step : null;
  const reportedPermission = status?.codexPermission;
  useEffect(() => {
    if (!codex) return;
    return watchTerminal(ptyId, () => {
      setPermissionsChecked(false);
      setCodexPermission(undefined);
    });
  }, [ptyId, codex]);
  useEffect(() => {
    if (reportedPermission) setCodexPermission(reportedPermission);
  }, [reportedPermission]);
  useEffect(() => {
    if (!picking) readingPermissions.current = false;
    if (!permissionPicker) return;
    const active = permissionPicker.options.find(({ label }) => label.endsWith(" (current)"));
    setCodexPermission(active?.label.slice(0, -" (current)".length));
    if (readingPermissions.current) {
      readingPermissions.current = false;
      close();
    }
  }, [picking, permissionPicker, close]);
  // The default Codex footer leaves permissions out. Read the marked row once
  // when the user has an empty, idle Chat, and close that picker with Escape.
  const readPermissions = useCallback(() => {
    if (readingPermissions.current || !emptyCodexComposer(ptyId)) return;
    setPermissionsChecked(true);
    readingPermissions.current = true;
    openSessionPicker.current("/permissions");
  }, [ptyId]);
  usePoll(readPermissions, 1_000, { immediate: false, saverFactor: 1,
    enabled: codex && canReadPermissions && !!tab.scheduleTargetId && !!status && status.mode !== "plan"
    && !permissionsChecked && !codexPermission && !reportedPermission && !live.question && !live.working && !picking && !statusOpen });
  const modelPickable = modelPickOffered(tab);
  const groupModels = modelPicking && isOpenCodeModelList(agentLabel, shownStep?.title);
  /** The search field over a long model list (OpenCode's runs past a hundred
   * rows): shown from this many rows, emptied with each opening. */
  const [modelQuery, setModelQuery] = useState("");
  useEffect(() => { if (!picking) setModelQuery(""); }, [picking]);
  const searchable = modelPicking && (shownStep?.options.length ?? 0) > MODEL_SEARCH_FROM;
  const foundOptions = shownStep ? (searchable ? filterModelOptions(shownStep.options, modelQuery) : shownStep.options) : [];
  const modelGroups = shownStep
    ? groupModels ? groupOpenCodeModels(foundOptions) : [{ key: "all", options: foundOptions }]
    : [];
  useEffect(() => { onPicking(picking); }, [picking, onPicking]);

  const openPicker = (command: "/model" | "/permissions" = "/model", options?: { effortOnly?: boolean; model?: string }) => {
    if (picking) return;
    onStatusClose();
    closeModes();
    closeEffort();
    closeWorktrees();
    session.open(command, options);
  };

  // --- The permission mode ---------------------------------------------------
  const [modeOpen, setModeOpen] = useState(false);
  const [switching, setSwitching] = useState("");
  const [switchFailed, setSwitchFailed] = useState("");
  /** The status line as the pane draws it right now — read straight off the
   * screen, since the Reader's own reading may lag a settling redraw. */
  const readStatus = () => {
    const term = terminalFor(ptyId);
    // The footer is the bottom of the screen, and `sessionStatus` reads words
    // only: a screenful or two, no per-cell style walk.
    return term ? sessionStatus(readableScreen(term.buffer.active, 120, { plain: true }).lines, agentLabel) : status;
  };
  const modeWalk = useRef(0);
  const modes = modeChoices(status?.mode, agentLabel);
  const activeMode = currentMode(modes, status?.mode, status != null);
  const fixedMode = modeFixed(agentLabel);
  const shiftTab = shiftTabKey(agentLabel);
  useEffect(() => () => { modeWalk.current += 1; }, []);
  const closeModes = () => {
    modeWalk.current += 1;
    setSwitching("");
    setModeOpen(false);
  };
  const openModes = () => {
    if (!modeOffered(agentLabel)) return;
    closeWorktrees();
    if (codex) {
      if (permissionPicking) close();
      else {
        setPermissionsChecked(true);
        openPicker("/permissions");
      }
      return;
    }
    onStatusClose();
    if (modeOpen) {
      closeModes();
      return;
    }
    if (modes.length === 0 && !fixedMode) {
      void typeKeys([shiftTab]).catch(() => {});
      return;
    }
    closeEffort();
    setSwitchFailed("");
    setModeOpen(true);
  };
  /** Walks the Shift+Tab cycle to `value`, reading the redrawn status line
   * after every press — the phone's walk: no cycle order is assumed, and a
   * full lap back to the start ends it as a failed switch. */
  const applyMode = async (value: string) => {
    if (switching || fixedMode) return;
    const before = readStatus();
    const start = before?.mode;
    if (currentMode(modes, start, before != null) === value) {
      setModeOpen(false);
      return;
    }
    const walk = modeWalk.current + 1;
    modeWalk.current = walk;
    setSwitchFailed("");
    setSwitching(value);
    for (let step = 0; step < MODE_CYCLE_LIMIT; step += 1) {
      const pressed = await typeKeys([shiftTab]).then(() => true, () => false);
      if (!pressed) break;
      await new Promise((resolve) => { setTimeout(resolve, MODE_SETTLE_MS); });
      if (modeWalk.current !== walk) return;
      const after = readStatus();
      const now = after?.mode;
      if (currentMode(modes, now, after != null) === value) {
        setSwitching("");
        setModeOpen(false);
        return;
      }
      if (step > 0 && now !== undefined && now === start) break;
    }
    if (modeWalk.current !== walk) return;
    setSwitching("");
    setSwitchFailed(value);
  };

  // --- The reasoning effort ------------------------------------------------
  const claude = isClaudeCommand(tab.cmd);
  const [effortOpen, setEffortOpen] = useState(false);
  const [effortSending, setEffortSending] = useState("");
  const [effortFailed, setEffortFailed] = useState(false);
  const closeEffort = () => {
    setEffortOpen(false);
    setEffortSending("");
  };
  const openEffort = () => {
    if (!claude) {
      // OpenCode's effort is a list of its own, not the model list's next step.
      // Codex lists the current model's kept levels while it passes its model list.
      openPicker("/model", { effortOnly: codex || isOpenCodeTab(agentLabel), model: status?.model ?? modelTag });
      return;
    }
    onStatusClose();
    closeWorktrees();
    if (effortOpen) {
      closeEffort();
      return;
    }
    close();
    closeModes();
    setEffortFailed(false);
    setEffortOpen(true);
  };
  const chooseEffort = (level: string) => {
    if (effortSending) return;
    if (!tab.scheduleTargetId) {
      setEffortFailed(true);
      return;
    }
    setEffortFailed(false);
    setEffortSending(level);
    void submitScheduledAgentCommand(tab.scheduleTargetId, `/effort ${level}`).then(
      () => {
        onEffortPicked(level);
        closeEffort();
      },
      () => {
        setEffortSending("");
        setEffortFailed(true);
      },
    );
  };

  // --- The worktree the agent works in --------------------------------------
  // Local projects only, and only an agent whose conversation a restart
  // resumes: the move is a respawn in the new folder.
  const scope = splitPtyId(ptyId)?.scope ?? "";
  const project = useProjectsStore((state) => state.projects.find((p) => p.id === scope));
  const projectDir = worktreeMoveDir(tab, project, !!tab.assistant);
  const worktreeMovable = !!projectDir;
  const [worktreesOpen, setWorktreesOpen] = useState(false);
  /** `null` while the worktrees are read. */
  const [worktrees, setWorktrees] = useState<GitWorktree[] | null>(null);
  const [worktreeSwitching, setWorktreeSwitching] = useState("");
  const [worktreeFailed, setWorktreeFailed] = useState(false);
  // Codex's status line names no branch: read the one checked out where the
  // tab runs, so the chip says it instead of the generic word.
  const statusBranch = status?.branch;
  const [cwdBranch, setCwdBranch] = useState<string | undefined>();
  useEffect(() => {
    setCwdBranch(undefined);
    if (!projectDir || statusBranch || !tab.cwd) return;
    let live = true;
    void agentBranchAt(projectDir, tab.cwd).then((branch) => { if (live) setCwdBranch(branch); });
    return () => { live = false; };
  }, [projectDir, statusBranch, tab.cwd]);
  const closeWorktrees = () => {
    setWorktreesOpen(false);
    setWorktreeSwitching("");
  };
  const openWorktrees = () => {
    if (worktreesOpen) {
      closeWorktrees();
      return;
    }
    onStatusClose();
    close();
    closeModes();
    closeEffort();
    setWorktreeFailed(false);
    setWorktrees(null);
    setWorktreesOpen(true);
    void agentSwitchChoicesIn(projectDir).then(setWorktrees);
  };
  const chooseWorktree = (wt: GitWorktree) => {
    if (worktreeSwitching) return;
    setWorktreeFailed(false);
    setWorktreeSwitching(wt.path);
    void moveAgentToWorktree(scope, tab, worktrees ?? [], wt, t).then((result) => {
      if (result !== "failed") {
        closeWorktrees();
        return;
      }
      setWorktreeSwitching("");
      setWorktreeFailed(true);
    });
  };

  const contextLeft = shownContextLeft(agentFamily(agentLabel), status?.context, usage?.contextLeft);
  const contextMeter = contextMeterPercent(contextLeft);
  const contextWords = contextLeft ? t("terminal.reader.contextLeft", { percent: contextLeft }) : undefined;
  const contextBar = <>
    {t("terminal.reader.contextLabel")}
    <span className="terminal-reader-limit-bar" aria-hidden="true"><span style={{ width: `${contextMeter ?? 0}%` }} /></span>
  </>;
  // Claude's resume figures win (they carry its cost estimate); this covers
  // an open tab left idle past its cache's lifetime, and Codex. Gone while a
  // turn runs: the prompt that went in is what re-caches it.
  const coldCache = !resumeCost && !live.working && !live.question ? coldPromptCache(usage?.cache, now) : null;
  const clock = new Date(now);
  const fromPanel = !!(limits.session || limits.week);
  const selected = fromPanel ? limits : sessionLimits(usage, clock);
  // A lone Fable row also serves as the compact weekly fallback on mobile.
  const shown = selected.fable && selected.week === selected.fable ? { ...selected, week: undefined } : selected;
  const readTime = fromPanel ? new Date(readAt) : clock;
  const limitFact = (meter: LimitMeters["session"], key: "session" | "week" | "fable") => {
    if (!meter) return null;
    const resetAt = meter.resets ? resolveResetAt(meter.resets, readTime) : null;
    if (resetAt && resetAt.getTime() <= clock.getTime()) return null;
    const left = meter.resets ? resetCountdown(meter.resets, clock, readTime) : "";
    const remaining = Math.max(0, Math.min(100, 100 - meter.percent));
    const percentText = t(`mobile.facts.${key}`, { percent: Math.round(remaining) });
    return (
      <button
        type="button"
        className={`terminal-reader-fact terminal-reader-limit${meter.percent >= 90 ? " high" : ""}`}
        onClick={toggleLimitBars}
        aria-pressed={limitBars}
        aria-label={limitBars ? percentText : undefined}
        title={[meter.resets ? resetText(meter.resets, clock, readTime) : "", t("mobile.facts.limitToggle"), readAt < now - 180_000 ? t("agents.usage.readAge", { minutes: Math.floor((now - readAt) / 60_000) }) : ""].filter(Boolean).join("\n")}
      >
        {limitBars ? <>
          {t(`mobile.facts.${key}Label`)}
          <span className="terminal-reader-limit-bar" aria-hidden="true"><span style={{ width: `${remaining}%` }} /></span>
        </> : percentText}
        {left && <> · {t("mobile.facts.resetIn", { time: left })}</>}
        {fromPanel && readAt < now - 180_000 && <small> · {t("agents.usage.readAge", { minutes: Math.floor((now - readAt) / 60_000) })}</small>}
        {fromPanel && codex && <UntestedTag id="agents.codex.accountLimits" />}
      </button>
    );
  };
  // The tab's tag carries an effort as `Gemini 3.8 Flash · high`
  // (`statusModelTag`); the chip names the model and the effort is its own
  // fact beside it, as it is when the live status is read.
  const taggedEffort = status?.model ? null : /^(.+) · (low|medium|high|xhigh|max)$/u.exec(modelTag ?? "");
  const modelLabel = status?.model ?? taggedEffort?.[1] ?? modelTag;
  const effortLabel = status?.effort ?? effort ?? taggedEffort?.[2];
  const modeLabel = codex
    ? status?.mode === "plan" ? t("mobile.mode.plan") : reportedPermission ?? codexPermission ?? t("terminal.reader.status.permissions")
    : modes.find((choice) => choice.value === activeMode)?.label ?? status?.mode;
  const shownPath = status?.path ?? path;
  const worktree = worktreeOfPath(shownPath);
  const failedMode = modes.find((choice) => choice.value === switchFailed);

  return (
    <div className="terminal-reader-facts-wrap">
      {statusOpen === "status" && STATUS_AGENTS[tab.cmd] && <TerminalReaderStatus key={ptyId}
        tab={tab} ptyId={ptyId} agentLabel={agentLabel} visible={visible} request={statusRequest}
        canRefresh={!live.working && !live.question && !picking && !modeOpen}
        model={modelLabel} effort={effortLabel} path={shownPath} contextLeft={contextLeft} usage={usage}
        limits={shown} limitsReadAt={readTime.getTime()}
        onClose={onStatusClose} onRefresh={() => onStatusRequest("status")}
      />}
      {statusOpen === "context" && CONTEXT_AGENTS[tab.cmd] && <TerminalReaderContext key={ptyId}
        tab={tab} ptyId={ptyId} agentLabel={agentLabel} visible={visible} request={statusRequest} card={contextCard}
        contextLeft={contextLeft}
        canRefresh={!live.working && !live.question && !picking && !modeOpen}
        onClose={onStatusClose} onRefresh={() => onStatusRequest("context")}
      />}
      {picking && (
        <div
          className="terminal-reader-picker terminal-reader-picker-steps"
          role="dialog"
          aria-label={shownStep?.title ?? t(permissionPicking ? "terminal.reader.modeTitle" : "terminal.reader.modelTitle")}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}
        >
          <div className="terminal-reader-picker-head">
            <strong>{shownStep?.title ?? t(permissionPicking ? "terminal.reader.modeTitle" : "terminal.reader.modelTitle")}</strong>
            {isOpenCodeTab(agentLabel) && <UntestedTag id="agents.opencode.modelList" />}
            {!isOpenCodeTab(agentLabel) && isCopilotTab(agentLabel) && <UntestedTag id="agents.copilot.modelList" />}
            {isAntigravityTab(agentLabel) && shownStep?.options.some((option) => option.unavailable) && <UntestedTag id="agents.antigravity.planModels" />}
            {searchable && <UntestedTag id="agents.modelSearch" />}
            <button type="button" className="terminal-reader-picker-close" onClick={close} aria-label={t(permissionPicking ? "terminal.reader.modeClose" : "terminal.reader.modelClose")} title={t(permissionPicking ? "terminal.reader.modeClose" : "terminal.reader.modelClose")}><CloseIcon /></button>
          </div>
          {searchable && (
            <input
              type="search"
              className="reader-chats-filter terminal-reader-picker-search"
              value={modelQuery}
              autoFocus
              placeholder={t("terminal.reader.modelSearch")}
              aria-label={t("terminal.reader.modelSearch")}
              onChange={(e) => setModelQuery(e.target.value)}
              onKeyDown={(e) => {
                // Enter picks the first row found that can be taken, as the list shows it.
                const first = modelGroups.flatMap((group) => group.options).find((option) => !option.unavailable);
                if (e.key !== "Enter" || !modelQuery.trim() || !first || busy) return;
                e.preventDefault();
                choose(first.index);
              }}
            />
          )}
          {shownStep ? (
            <div className="terminal-reader-options">
              {searchable && foundOptions.length === 0 && (
                <small className="terminal-reader-question-more">{t("terminal.reader.modelSearchNone", { query: modelQuery.trim() })}</small>
              )}
              {modelGroups.map((group) => <div className="terminal-reader-option-group" key={group.key}>
                {groupModels && <div className="terminal-reader-option-group-title">{openCodeModelGroupTitle(group, t)}</div>}
                {group.options.map((option) => (
                <button
                  key={`${option.index}:${option.label}`}
                  type="button"
                  className={!session.remembered && picker && option.index === picker.current ? "terminal-reader-option current" : "terminal-reader-option"}
                  disabled={busy || option.unavailable}
                  onClick={() => {
                    if (permissionPicking) {
                      setCodexPermission(undefined);
                      setPermissionsChecked(false);
                    }
                    choose(option.index);
                  }}
                >
                  <span className="terminal-reader-option-number">{option.number}</span>
                  <span className="terminal-reader-option-label">
                    <span>{option.label}</span>
                    {(option.description || option.unavailable) && <small>{option.description ?? t("terminal.reader.modelUnavailable")}</small>}
                  </span>
                </button>
                ))}
              </div>)}
            </div>
          ) : (
            <small className="terminal-reader-question-more">{t(permissionPicking ? "terminal.reader.permissionsWaiting" : "terminal.reader.modelWaiting")}</small>
          )}
          {listing
            ? <small className="terminal-reader-question-more">{t("terminal.reader.modelListing")}</small>
            : step?.hidden ? <small className="terminal-reader-question-more">{t("terminal.reader.moreChoices")}</small> : null}
          {session.remembered && (session.fromCatalog
            ? <small className="terminal-reader-question-more">{t("terminal.reader.modelCatalog")} <UntestedTag id="agents.modelCatalog" /></small>
            : <small className="terminal-reader-question-more">{t("terminal.reader.modelRemembered")} <UntestedTag id="agents.modelRows.remembered" /></small>)}
          {modelPicking && tab.cmd && <ReaderLaunchDefaults key={tab.cmd} cmd={tab.cmd} onSaved={close} />}
        </div>
      )}
      {effortOpen && (
        <div
          className="terminal-reader-picker"
          role="dialog"
          aria-label={t("terminal.reader.effortTitle")}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeEffort(); } }}
        >
          <div className="terminal-reader-picker-head">
            <strong>{t("terminal.reader.effortTitle")}</strong>
            <button type="button" className="terminal-reader-picker-close" onClick={closeEffort} aria-label={t("terminal.reader.effortClose")} title={t("terminal.reader.effortClose")}><CloseIcon /></button>
          </div>
          <div className="terminal-reader-options">
            {CLAUDE_EFFORTS.map((level, index) => (
              <button
                key={level}
                type="button"
                className={level === effortLabel ? "terminal-reader-option current" : "terminal-reader-option"}
                disabled={!!effortSending}
                aria-busy={level === effortSending}
                onClick={() => chooseEffort(level)}
              >
                <span className="terminal-reader-option-number">{level === effortSending ? "…" : index + 1}</span>
                <span className="terminal-reader-option-label">
                  <span>{level === "auto" ? t("terminal.reader.effortAuto") : t("terminal.reader.effort", { effort: level })}</span>
                </span>
              </button>
            ))}
          </div>
          {effortFailed && <small className="terminal-reader-question-more" role="alert">{t("terminal.reader.effortFailed")}</small>}
          <small className="terminal-reader-question-more">{t("terminal.reader.effortNote")}</small>
          {tab.cmd && <ReaderLaunchDefaults key={tab.cmd} cmd={tab.cmd} onSaved={closeEffort} />}
        </div>
      )}
      {worktreesOpen && (
        <div
          className="terminal-reader-picker"
          role="dialog"
          aria-label={t("terminal.reader.worktreeTitle")}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeWorktrees(); } }}
        >
          <div className="terminal-reader-picker-head">
            <strong>{t("terminal.reader.worktreeTitle")}</strong>
            <button type="button" className="terminal-reader-picker-close" onClick={closeWorktrees} aria-label={t("terminal.reader.worktreeClose")} title={t("terminal.reader.worktreeClose")}><CloseIcon /></button>
          </div>
          {worktrees === null ? (
            <small className="terminal-reader-question-more">{t("terminal.reader.worktreeLoading")}</small>
          ) : worktrees.length === 0 ? (
            <small className="terminal-reader-question-more">{t("terminal.reader.worktreeNone")}</small>
          ) : (
            <div className="terminal-reader-options">
              {worktrees.map((wt, index) => {
                const text = worktreeChoiceText({ branch: wt.branch, name: worktreeName(wt.path), main: wt.is_main }, t);
                return <button
                  key={wt.path}
                  type="button"
                  className={sameDir(wt.path, tab.cwd) ? "terminal-reader-option current" : "terminal-reader-option"}
                  disabled={!!worktreeSwitching}
                  aria-busy={wt.path === worktreeSwitching}
                  title={wt.path}
                  onClick={() => chooseWorktree(wt)}
                >
                  <span className="terminal-reader-option-number">{wt.path === worktreeSwitching ? "…" : index + 1}</span>
                  <span className="terminal-reader-option-label">
                    <span>{text.label}</span>
                    <small>{text.description}</small>
                  </span>
                </button>;
              })}
            </div>
          )}
          {worktreeFailed && <small className="terminal-reader-question-more" role="alert">{t("terminal.reader.worktreeFailed")}</small>}
          <small className="terminal-reader-question-more">
            {worktreeMoveNote(CARRIES_CONVERSATION.has(tab.cmd), agentLabel, t)}
          </small>
        </div>
      )}
      {modeOpen && (
        <div
          className="terminal-reader-picker"
          role="dialog"
          aria-label={t("terminal.reader.modeTitle")}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeModes(); } }}
        >
          <div className="terminal-reader-picker-head">
            <strong>{t("terminal.reader.modeTitle")}</strong>
            <button type="button" className="terminal-reader-picker-close" onClick={closeModes} aria-label={t("terminal.reader.modeClose")} title={t("terminal.reader.modeClose")}><CloseIcon /></button>
          </div>
          <div className="terminal-reader-options">
            {modes.map((choice, index) => (
              <button
                key={choice.value}
                type="button"
                className={choice.value === activeMode ? "terminal-reader-option current" : "terminal-reader-option"}
                disabled={fixedMode || !!switching}
                aria-busy={choice.value === switching}
                onClick={() => void applyMode(choice.value)}
              >
                <span className="terminal-reader-option-number">{choice.value === switching ? "…" : index + 1}</span>
                <span className="terminal-reader-option-label"><span>{choice.label}</span></span>
              </button>
            ))}
          </div>
          {failedMode && <small className="terminal-reader-question-more" role="alert">{t("terminal.reader.modeFailed", { mode: failedMode.label })}</small>}
          {fixedMode && <small className="terminal-reader-question-more">{t("terminal.reader.modeFixed")}</small>}
        </div>
      )}
      <div className="terminal-reader-facts">
        {STATUS_AGENTS[tab.cmd] && <button type="button" className="terminal-reader-fact-model"
          onClick={statusOpen === "status" ? onStatusClose : () => { close(); closeModes(); closeEffort(); closeWorktrees(); onStatusRequest("status"); }}
          aria-haspopup="dialog" aria-expanded={statusOpen === "status"} title={t("terminal.reader.status.hint", { agent: agentLabel })}>
          {t("terminal.reader.status.button")} {tab.cmd === "claude" ? <UntestedTag id="terminal.reader.claudeStatus" /> : <UntestedTag id="terminal.reader.codexStatus" />}
        </button>}
        {modelPickable ? (
          <button
            type="button"
            className="terminal-reader-fact-model"
            data-reader-fact="model"
            onClick={() => modelPicking ? close() : openPicker()}
            disabled={!modelPicking && (!!live.working || !!live.question || picking)}
            aria-haspopup="dialog"
            aria-expanded={modelPicking}
            title={t("terminal.reader.modelHint")}
          >
            {modelLabel ?? t("terminal.reader.model")}
          </button>
        ) : modelLabel && <span className="terminal-reader-fact">{modelLabel}</span>}
        {/* Outside Claude the effort is set on the model picker's next step,
            so a local-model tab, which has no picker, only shows it. */}
        {!claude && !modelPickable ? (
          effortLabel && <span className="terminal-reader-fact">{t("terminal.reader.effort", { effort: effortLabel })}</span>
        ) : (effortLabel || claude) && (
          <button
            type="button"
            className="terminal-reader-fact-model"
            data-reader-fact="effort"
            onClick={claude ? openEffort : modelPicking ? close : openEffort}
            disabled={claude ? !effortOpen && (!!live.question || picking) : !modelPicking && (!!live.working || !!live.question || picking)}
            aria-haspopup="dialog"
            aria-expanded={claude ? effortOpen : modelPicking}
            title={t(claude ? "terminal.reader.effortHint" : "terminal.reader.effortModelHint")}
          >
            {effortLabel ? t("terminal.reader.effort", { effort: effortLabel }) : t("terminal.reader.effortUnknown")}
            <UntestedTag id="terminal.reader.effortPick" />
          </button>
        )}
        {tab.kind === "agent" && modeOffered(agentLabel) && (
          <button
            type="button"
            className={status?.mode === "plan" ? "terminal-reader-fact-model plan" : "terminal-reader-fact-model"}
            onClick={openModes}
            disabled={codex ? !permissionPicking && (!!live.working || !!live.question || picking) : !modeOpen && (!!live.question || picking)}
            aria-haspopup={codex || modes.length > 0 || fixedMode ? "dialog" : undefined}
            aria-expanded={codex ? permissionPicking : modes.length > 0 || fixedMode ? modeOpen : undefined}
            title={t(codex ? "terminal.reader.permissionsHint" : modes.length > 0 || fixedMode ? "terminal.reader.modeHint" : "terminal.reader.modeCycle")}
          >
            {modeLabel ?? t("terminal.reader.mode")}
            {codex && <UntestedTag id="terminal.reader.permissionsPick" />}
          </button>
        )}
        {tab.cmd === "opencode" && <UntestedTag id="agents.opencode.v2" />}
        {tab.cmd === "copilot" && <UntestedTag id="agents.copilot.reader" />}
        {tab.cmd === "muse" && <UntestedTag id="agents.muse.reader" />}
        {tab.cmd === "cursor-agent" && <UntestedTag id="agents.cursor.reader" />}
        <UntestedTag id="terminal.reader.facts" />
        <UntestedTag id="terminal.reader.factsMore" />
        {shownPath && <span className="terminal-reader-fact terminal-reader-fact-path" title={shownPath}>{shortPath(shownPath)}</span>}
        {worktree && <span className="terminal-reader-fact worktree" title={t("terminal.reader.worktreeHint")}>{t("terminal.reader.worktree", { name: worktree })}</span>}
        {worktreeMovable ? (
          <button
            type="button"
            className="terminal-reader-fact-model"
            onClick={openWorktrees}
            disabled={!worktreesOpen && (!!live.working || !!live.question || picking)}
            aria-haspopup="dialog"
            aria-expanded={worktreesOpen}
            title={t("terminal.reader.worktreeSwitchHint")}
          >
            ⎇ {statusBranch ?? cwdBranch ?? t("terminal.reader.worktreeButton")}
            <UntestedTag id="terminal.reader.worktreeSwitch" />
          </button>
        ) : status?.branch && <span className="terminal-reader-fact">⎇ {status.branch}</span>}
        {/* Context left reads as the limits do: its words, or with the
            limits' bar toggle on a bar of what is left. A reading that is
            not a percentage stays words and has nothing to toggle. Where the
            CLI has a /context card the fact is also the button that opens it,
            so the row names the context once ("Context" until a figure is
            known); the limits' toggle then still flips it. */}
        {CONTEXT_AGENTS[tab.cmd] ? (
          <button
            type="button"
            className={`terminal-reader-fact terminal-reader-limit terminal-reader-context-fact${contextMeter != null && contextMeter <= CONTEXT_LOW_PERCENT ? " high" : ""}`}
            onClick={statusOpen === "context" ? onStatusClose : () => { close(); closeModes(); closeEffort(); closeWorktrees(); onStatusRequest("context"); }}
            aria-haspopup="dialog"
            aria-expanded={statusOpen === "context"}
            aria-label={contextMeter != null && limitBars ? contextWords : undefined}
            title={t("terminal.reader.context.hint", { agent: agentLabel })}
          >
            {contextMeter != null && limitBars ? contextBar : contextWords ?? t("terminal.reader.context.button")}
            <UntestedTag id="terminal.reader.context" />
            {contextMeter != null && <UntestedTag id="terminal.reader.contextMeter" />}
          </button>
        ) : contextLeft && (contextMeter == null
          ? <span className="terminal-reader-fact terminal-reader-context-fact">{contextWords}</span>
          : <button
            type="button"
            className={`terminal-reader-fact terminal-reader-limit terminal-reader-context-fact${contextMeter <= CONTEXT_LOW_PERCENT ? " high" : ""}`}
            onClick={toggleLimitBars}
            aria-pressed={limitBars}
            aria-label={limitBars ? contextWords : undefined}
            title={t("mobile.facts.limitToggle")}
          >
            {limitBars ? contextBar : contextWords}
            <UntestedTag id="terminal.reader.contextMeter" />
          </button>)}
        {resumeCost && (
          <span
            className="terminal-reader-fact high"
            title={t("terminal.reader.resumeColdHint", { idle: formatIdleTime(resumeCost.secondsIdle) })}
          >
            {t("terminal.reader.resumeCold", {
              tokens: formatTokens(resumeCost.contextTokens),
              cost: formatCacheWriteUsd(resumeCost.cacheWriteUsd),
            })}
            <UntestedTag id="terminal.reader.resumeCold" />
          </span>
        )}
        {coldCache && (
          <span
            className="terminal-reader-fact high"
            title={t("terminal.reader.cacheColdHint", {
              idle: formatIdleTime(coldCache.secondsIdle),
              ttl: formatIdleTime(coldCache.ttlSecs),
              fresh: codex ? "/new" : "/clear",
            })}
          >
            {t("terminal.reader.cacheCold", { tokens: formatTokens(coldCache.contextTokens) })}
            <UntestedTag id="terminal.reader.cacheCold" />
          </span>
        )}
        {limitFact(shown.session, "session")}
        {limitFact(shown.week, "week")}
        {limitFact(shown.fable, "fable")}
        {(shown.session || shown.week || shown.fable) && <UntestedTag id="terminal.reader.limitBars" />}
        {claude && !fromPanel && (shown.session || shown.week) && <UntestedTag id="terminal.reader.tokenLimits" />}
      </div>
      <div className="terminal-reader-facts-chips" ref={chipSlot} />
    </div>
  );
}
