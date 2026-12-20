import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AGENT_SORTS, DEFAULT_AGENT_SORT, isAgentSort, sortAgentTabs, type AgentSort } from "../../../shared/agentSort";
import { isAgentProposal, relativeToNow, scheduleStatus, scheduleSummary, type ScheduledAgentPrompt } from "../../lib/agents/agentSchedule";
import { agentModelsFor, buildPreface, prefaceCommandsFor } from "../../lib/agents/agentPrefaces";
import { useI18nStore, useT } from "../../lib/i18n";
import { useChordHint } from "../../lib/shortcuts/shortcutHint";
import { jumpToTab, openPromptChartTab } from "../../lib/shortcuts/tabJump";
import { useActivityStore } from "../../stores/activity";
import { continueKey, useAgentContinueStore, type ContinueStatus } from "../../stores/agents/agentContinue";
import { agentTabModelTag, useAgentModelsStore } from "../../stores/agents/agentModels";
import { queuePromptForTab } from "../../stores/agents/agentPrompts";
import { persistScopeLayout, scheduleCacheKey, useAgentSchedulesStore } from "../../stores/agents/agentSchedules";
import { useSettingsStore } from "../../stores/settings";
import { isResumableAgentTab, useTabsStore, type TabEntry } from "../../stores/tabs";
import { Dropdown } from "../common/Dropdown";
import { MarkdownPromptField } from "../common/MarkdownPromptField";
import { AgentScheduleDialog } from "./AgentScheduleDialog";
import { AgentScheduleProposal } from "./AgentScheduleProposal";
import { GitPushProposals } from "./GitPushMcp";
import { isPromptTargetTab } from "./promptTarget";
import { ArrowUpRightIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, HourglassIcon, PencilIcon, RefreshIcon, SparkleIcon } from "../common/icons/Icon";
import { ErrorNote } from "../common/ErrorNote";
import { UntestedTag } from "../common/UntestedTag";
import { SidePanelViewTitle } from "../files/SidePanelViewTitle";
import { storageKey } from "../../lib/brand";

interface Props { scope: string; active: boolean }
const EMPTY_TABS: TabEntry[] = [];
const EMPTY_SCHEDULES: ScheduledAgentPrompt[] = [];
type AgentState = "working" | "decision" | "done" | "idle";
/** The row's status word wears the kit's lamp: green while it works, amber
 *  while it waits on the user, muted once it has nothing to say. */
const STATUS_CLASS: Record<AgentState, string> = { working: " sp-status--running", decision: " sp-status--waiting", done: "", idle: "" };
/** The state groups, in the order they read: what waits on the user first. */
const GROUP_ORDER: readonly AgentState[] = ["decision", "working", "done", "idle"];

/** The list's order is the reader's, kept across relaunches; the phone keeps
 * its own copy of the same choice (`mobile-web/src/prefs.ts`). */
const SORT_STORAGE_KEY = storageKey("agentsSort");
function readAgentSort(): AgentSort {
  try {
    const stored = localStorage.getItem(SORT_STORAGE_KEY);
    return isAgentSort(stored) ? stored : DEFAULT_AGENT_SORT;
  } catch {
    return DEFAULT_AGENT_SORT;
  }
}
function writeAgentSort(sort: AgentSort): void {
  try { localStorage.setItem(SORT_STORAGE_KEY, sort); } catch { /* private window: the choice lasts the session */ }
}

function AgentTabComposer({ scope, tab, offered, models }: { scope: string; tab: TabEntry; offered: string[]; models: string[] }) {
  const t = useT();
  const chordHint = useChordHint();
  const [draft, setDraft] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const preface = useMemo(() => buildPreface(offered, selected, model), [model, offered, selected]);
  const submit = async () => {
    if (!draft.trim() || !tab.scheduleTargetId) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const { pruned } = await queuePromptForTab(scope, tab.scheduleTargetId, draft.trim(), { preface });
      setNotice(t("agentPrompts.queued", { tab: tab.label }) + (pruned ? ` ${t("agentPrompts.pruned", { count: pruned })}` : ""));
      setDraft("");
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  return (
    <div className="agent-composer" data-testid="agent-composer">
      {offered.length > 0 ? <div className="agent-composer-chips" role="group" aria-label={t("agentPrompts.prefixHeading")}>
        <span className="agent-composer-chips-label">{t("agentPrompts.prefixHeading")}</span>
        {offered.map((command) => <button key={command} type="button" className={`agent-composer-chip${selected.includes(command) ? " active" : ""}`} aria-pressed={selected.includes(command)} title={t("agentPrompts.prefixChipTitle", { command })} onClick={() => setSelected((items) => items.includes(command) ? items.filter((item) => item !== command) : [...items, command])}>{command}</button>)}
      </div> : <p className="settings-help">{t("agentPrompts.prefixNone")}</p>}
      {models.length > 0 && <label className="agent-composer-model"><span>{t("agentPrompts.model")}</span><Dropdown value={model} placeholder={t("agentPrompts.modelUnchanged")} title={t("agentPrompts.modelTitle")} options={[{ value: "", label: t("agentPrompts.modelUnchanged") }, ...models.map((name) => ({ value: name, label: name }))]} onChange={setModel} /></label>}
      <MarkdownPromptField rows={3} value={draft} placeholder={t("agentPrompts.composerPlaceholder", { tab: tab.label })} ariaLabel={t("agentPrompts.composerPlaceholder", { tab: tab.label })} onChange={setDraft} onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (!busy) void submit(); } }} />
      {preface.length > 0 && <small className="agent-composer-preview">{t("agentPrompts.prefixPreview", { commands: preface.join(" · ") })}</small>}
      <div className="agent-schedule-form-actions"><button className="settings-btn sm primary" type="button" disabled={busy || !draft.trim()} title={chordHint(t("agentPrompts.composerSendTitle"), { key: "Enter", ctrl: true })} onClick={() => void submit()}>{t("agentPrompts.composerSend")}</button></div>
      {notice && <div className="agent-prompts-notice" data-testid="agent-composer-notice">{notice}</div>}
      {error && <ErrorNote className="project-dialog-error" error={error} />}
    </div>
  );
}

/** Agent tabs remain the command surface; the prompt chart — the one timeline
 * for collected, scheduled and sent prompts — is a tab of its own
 * (`PromptChartTab`), reached from the button in this view's header. */
export function AgentSchedulesView({ scope, active }: Props) {
  const t = useT();
  const lang = useI18nStore((state) => state.lang);
  const tabs = useTabsStore((state) => state.tabsByScope[scope] ?? EMPTY_TABS);
  const agentTabs = useMemo(() => tabs.filter(isPromptTargetTab), [tabs]);
  const schedulesByTarget = useAgentSchedulesStore((state) => state.byTarget);
  const loadSchedules = useAgentSchedulesStore((state) => state.load);
  const busyByTab = useActivityStore((state) => state.busyByTab);
  const attentionByTab = useActivityStore((state) => state.attentionByTab);
  const lastWorkingByTab = useActivityStore((state) => state.lastWorkingByTab);
  const lastDoneByTab = useActivityStore((state) => state.lastDoneByTab);
  const modelByTab = useAgentModelsStore((state) => state.byTab);
  const promptByTab = useAgentModelsStore((state) => state.promptByTab);
  const screenModelByTab = useAgentModelsStore((state) => state.screenByTab);
  const refreshModel = useAgentModelsStore((state) => state.refresh);
  const refreshScreen = useAgentModelsStore((state) => state.refreshScreen);
  const settings = useSettingsStore((state) => state.settings);
  const renameTabInScope = useTabsStore((state) => state.renameTabInScope);
  const setAutoContinue = useTabsStore((state) => state.setAutoContinueInScope);
  const reorderTab = useTabsStore((state) => state.reorderTabInScope);
  const continueByTarget = useAgentContinueStore((state) => state.byTarget);
  const [now, setNow] = useState(() => new Date());
  const [dialog, setDialog] = useState<TabEntry | null>(null);
  /** Rows whose details and actions are open, and, inside an open row, the
   *  ones whose prompt composer is shown. Both local and per row. */
  const [details, setDetails] = useState<string[]>([]);
  const [unfolded, setUnfolded] = useState<string[]>([]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [sort, setSort] = useState<AgentSort>(readAgentSort);
  const chooseSort = (next: AgentSort) => { setSort(next); writeAgentSort(next); };
  const sortedTabs = useMemo(() => sortAgentTabs(agentTabs, sort, (tab) => {
    const ptyId = `${scope}:${tab.key}`;
    return {
      decision: attentionByTab[ptyId] === "decision",
      ready: attentionByTab[ptyId] === "done",
      working: !!busyByTab[ptyId],
      workingAt: lastWorkingByTab[ptyId],
      doneAt: lastDoneByTab[ptyId],
    };
  }), [agentTabs, attentionByTab, busyByTab, lastDoneByTab, lastWorkingByTab, scope, sort]);

  // Drag-to-reorder, and only under the "native" sort: the other two orders are
  // computed from what the agents did, so a dropped row would spring back the
  // next time one of them worked. The gesture is pointer-driven, not HTML5 DnD,
  // for the reason the tab bar's is (WebKitGTK delivers native drag events
  // unreliably); it doubles as the row's click, since a press that never moved
  // is exactly a click on the tab.
  const canReorder = sort === "native" && sortedTabs.length > 1;
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const [drop, setDrop] = useState<{ key: string; anchor: string; place: "before" | "after" } | null>(null);
  /** Which row the pointer is over, and which side of its midline — the slot the
   *  dragged row would land in. Above the first row and below the last both
   *  clamp to that end, so a drop in the section's padding still lands. */
  const dropAt = useCallback((key: string, clientY: number) => {
    const rows = sortedTabs
      .map((tab) => ({ key: tab.key, rect: rowRefs.current.get(tab.key)?.getBoundingClientRect() }))
      .filter((row): row is { key: string; rect: DOMRect } => !!row.rect);
    if (rows.length === 0) return null;
    const hit = rows.find((row) => clientY < row.rect.bottom) ?? rows[rows.length - 1];
    const place: "before" | "after" = clientY < hit.rect.top + hit.rect.height / 2 ? "before" : "after";
    // Either side of the dragged row itself is where it already is.
    if (hit.key === key) return null;
    return { key, anchor: hit.key, place };
  }, [sortedTabs]);
  const onRowPointerDown = (event: React.PointerEvent<HTMLDivElement>, key: string) => {
    // Left button only, and never when the press landed on the row's own
    // controls (the buttons, the rename field, the composer) — those speak for
    // themselves and must not also jump or drag the row.
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button, input, textarea, select, a, .agent-composer")) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    const onMove = (move: PointerEvent) => {
      if (!moved && Math.hypot(move.clientX - startX, move.clientY - startY) < 5) return;
      moved = true;
      if (canReorder) setDrop(dropAt(key, move.clientY));
    };
    const onUp = (up: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setDrop(null);
      // Never moved → a click on the row: show me that tab.
      if (!moved) { jumpToTab(scope, key); return; }
      if (!canReorder) return;
      const target = dropAt(key, up.clientY);
      if (!target) return;
      reorderTab(scope, key, target.anchor, target.place);
      void persistScopeLayout(scope);
    };
    const onCancel = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setDrop(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  useEffect(() => {
    // The model tag: read on show and on the 30-second tick (throttled in the
    // store); the store itself re-reads a tab the moment it finishes a turn.
    if (!active) return;
    for (const tab of agentTabs) {
      void refreshModel(scope, tab);
      void refreshScreen(scope, tab);
    }
  }, [active, agentTabs, now, refreshModel, refreshScreen, scope]);
  useEffect(() => {
    for (const tab of agentTabs) if (tab.scheduleTargetId && !schedulesByTarget[scheduleCacheKey(scope, tab.scheduleTargetId)]) void loadSchedules(scope, tab.scheduleTargetId).catch(() => []);
  }, [agentTabs, loadSchedules, schedulesByTarget, scope]);
  useEffect(() => {
    if (!active) return;
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, [active]);
  useEffect(() => { if (renaming && !agentTabs.some((tab) => tab.key === renaming)) setRenaming(null); }, [agentTabs, renaming]);

  const stateOf = (tab: TabEntry): AgentState => {
    const ptyId = `${scope}:${tab.key}`;
    if (attentionByTab[ptyId] === "decision") return "decision";
    if (busyByTab[ptyId]) return "working";
    return attentionByTab[ptyId] === "done" ? "done" : "idle";
  };
  const continueLabel = (tab: TabEntry): string | null => {
    if (!tab.autoContinue || !tab.scheduleTargetId) return null;
    const status = continueByTarget[continueKey(scope, tab.scheduleTargetId)];
    if (!status) return t("agentContinue.reading");
    const line = continueStateLabel(status);
    // A continue given up unsent is said beside whatever is armed next, until one lands.
    return status.missed ? `${line} · ${t("agentContinue.missed", { reason: t(`agentContinue.hold.${status.missed}`) })}` : line;
  };
  /** The untested pill for what the row's continue status rests on. */
  const continueTag = (tab: TabEntry) => {
    const status = tab.scheduleTargetId ? continueByTarget[continueKey(scope, tab.scheduleTargetId)] : undefined;
    if (!status) return null;
    if (status.holding === "waking" || status.missed === "waking") return <> <UntestedTag id="agentContinue.wake" /></>;
    if (status.source === "transcript" || status.phase === "watching") return <> <UntestedTag id="agentContinue.transcript" /></>;
    if (status.source === "screen") return <> <UntestedTag id="agentContinue.screenNotice" /></>;
    if (status.holding || status.missed) return <> <UntestedTag id="agentContinue.hold" /></>;
    return null;
  };
  const continueStateLabel = (status: ContinueStatus): string => {
    if (status.phase === "armed" && status.holding && status.armedAt !== undefined && now.getTime() >= status.armedAt) {
      return t("agentContinue.holding", { reason: t(`agentContinue.hold.${status.holding}`) });
    }
    if (status.phase === "armed" && status.source === "transcript" && status.armedAt !== undefined) {
      const relative = relativeToNow(new Date(status.armedAt), now, lang);
      return t(status.resetAt !== undefined ? "agentContinue.armedLimit" : "agentContinue.armedLimitRetry", { relative, notice: status.window ?? "" });
    }
    if (status.phase === "watching") return t("agentContinue.watching");
    if (status.phase === "armed" && status.source === "screen" && status.armedAt !== undefined) {
      const relative = relativeToNow(new Date(status.armedAt), now, lang);
      return status.resets ? t("agentContinue.armedNotice", { relative, resets: status.resets }) : t("agentContinue.armedNoticeRetry", { relative });
    }
    if (status.phase === "armed") return status.armedAt === undefined ? t("agentContinue.reading") : t("agentContinue.armed", { relative: relativeToNow(new Date(status.armedAt), now, lang), window: status.window ?? "", resets: status.resets ?? "" });
    if (status.phase === "sending") return t("agentContinue.sending");
    if (status.phase === "unsupported") return t("agentContinue.unsupported");
    if (status.phase === "unreadable") return t("agentContinue.unreadable");
    if (status.phase === "error") return t("agentContinue.error", { reason: status.error ?? "" });
    return t("agentContinue.reading");
  };
  const timesLabel = (tab: TabEntry, state: AgentState): string => {
    const ptyId = `${scope}:${tab.key}`;
    const worked = state === "working"
      ? t("agentPrompts.workingNow")
      : lastWorkingByTab[ptyId] !== undefined
        ? t("agentPrompts.lastWorking", { relative: relativeToNow(new Date(lastWorkingByTab[ptyId]), now, lang) })
        : t("agentPrompts.neverWorked");
    const done = lastDoneByTab[ptyId] !== undefined ? t("agentPrompts.lastDone", { relative: relativeToNow(new Date(lastDoneByTab[ptyId]), now, lang) }) : "";
    return done ? `${worked} · ${done}` : worked;
  };
  const commitRename = (tabKey: string, label: string) => {
    const clean = label.trim();
    if (clean) renameTabInScope(scope, tabKey, clean);
    setRenaming(null);
  };

  const toggle = (setter: typeof setUnfolded, key: string) => setter((keys) => keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key]);

  // The state groups (Needs you / Working / Finished / Idle) for the two
  // computed orders, each keeping the sort's order inside it. The manual order
  // stays one list a row can be dragged within.
  const groups = sort === "native" ? null : GROUP_ORDER
    .map((state) => ({ state, tabs: sortedTabs.filter((tab) => stateOf(tab) === state) }))
    .filter((group) => group.tabs.length > 0);
  const renderRow = (tab: TabEntry) => {
        const schedules = schedulesByTarget[scheduleCacheKey(scope, tab.scheduleTargetId!)] ?? EMPTY_SCHEDULES;
        const summary = scheduleSummary(schedules, now);
        const queued = schedules.filter((schedule) => scheduleStatus(schedule, now).kind === "due");
        const state = stateOf(tab);
        // The session's own status line, read off the live pane, with the
        // transcript's shortened id behind it (`agentTabModelTag`). Composed
        // here rather than held in the store: a `/model` typed into the session
        // changes the screen and nothing else, and this row is re-rendered on
        // the 30-second tick and on every edge the activity store reports.
        const model = agentTabModelTag(scope, tab, modelByTab, screenModelByTab);
        const lastPrompt = promptByTab[`${scope}:${tab.key}`];
        const expanded = details.includes(tab.key);
        const open = unfolded.includes(tab.key);
        const slot = drop?.anchor === tab.key ? ` drop-${drop.place}` : "";
        const continueText = continueLabel(tab);
        // An agent's proposal waits on the user, so it stays under the row
        // whether or not the row is open; a schedule it merely authored is a
        // detail like the others.
        const proposals = schedules.filter((s) => s.origin && isAgentProposal(s));
        const authored = schedules.filter((s) => s.origin && !isAgentProposal(s));
        const proposal = (schedule: ScheduledAgentPrompt) => <div key={schedule.id} className="agent-prompts-proposal">
          <small>{schedule.message}</small>
          <AgentScheduleProposal projectId={scope} targetId={tab.scheduleTargetId!} schedule={schedule} />
        </div>;
        return <div
          className={`agent-prompts-item${expanded ? " expanded" : ""}${drop?.key === tab.key ? " dragging" : ""}${slot}`}
          key={tab.key}
          ref={(node) => { if (node) rowRefs.current.set(tab.key, node); else rowRefs.current.delete(tab.key); }}
        >
          <div
            className={`sp-row sp-row--two agent-prompts-tab${expanded ? " selected" : ""}${canReorder ? " reorderable" : ""}${state === "decision" ? " agent-prompts-tab--needs" : ""}`}
            onPointerDown={(event) => onRowPointerDown(event, tab.key)}
            title={`${t(`agentPrompts.state.${state}`)} · ${t("agentPrompts.jumpTitle", { tab: tab.label })}`}
            data-testid="agent-prompts-tab"
            data-state={state}
          >
            <span className="sp-row-state">
              {queued.length > 0 && <span className="sp-chip agent-prompts-queued" title={t("agentPrompts.queuedCount", { count: queued.length })}>{t("agentPrompts.queuedChip")}</span>}
            </span>
            <span className="sp-row-act">
              <button className="btn-quiet agent-prompts-chevron" type="button" aria-expanded={expanded} aria-label={t(expanded ? "agentPrompts.collapse" : "agentPrompts.expand", { tab: tab.label })} title={t(expanded ? "agentPrompts.collapse" : "agentPrompts.expand", { tab: tab.label })} onClick={() => toggle(setDetails, tab.key)}>{expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}</button>
            </span>
            <span className="sp-row-main">
              <SparkleIcon className="agent-prompts-icon" />
              <span className="sp-row-text">
                {renaming === tab.key
                  ? <input className="agent-prompts-rename" defaultValue={tab.label} autoFocus aria-label={t("tabBar.renameAriaLabel")} ref={(node) => node?.select()} onKeyDown={(event) => { if (event.key === "Enter") commitRename(tab.key, event.currentTarget.value); if (event.key === "Escape") setRenaming(null); }} onBlur={(event) => commitRename(tab.key, event.target.value)} />
                  : <button className="sp-row-name agent-prompts-tab-name" type="button" title={t("agentPrompts.jumpTitle", { tab: tab.label })} onClick={() => jumpToTab(scope, tab.key)}>{tab.label}</button>}
                <span className="sp-row-sub">
                  <span className="agent-prompts-cmd">{tab.cmd}</span>
                  {model && <> · <span data-testid="agent-model" title={t("agentPrompts.modelTagTitle")}>{model}</span></>}
                  {" · "}<span data-testid="agent-tab-times">{timesLabel(tab, state)}</span>
                  {!isResumableAgentTab(tab) && <> · <span data-testid="agent-non-resumable">{t("agentPrompts.nonResumable")}</span></>}
                </span>
              </span>
            </span>
            <span className="sp-row-meta">
              <span className={`sp-status${STATUS_CLASS[state]}`}>{t(`agentPrompts.state.${state}`)}</span>
              {state === "decision" && <button className="settings-btn sm agent-prompts-open" type="button" data-testid="agent-open" title={t("agentPrompts.jumpTitle", { tab: tab.label })} onClick={() => jumpToTab(scope, tab.key)}>{t("agentPrompts.open")}</button>}
            </span>
          </div>
          {proposals.length > 0 && <div className="agent-prompts-details">{proposals.map(proposal)}</div>}
          {expanded && <div className="agent-prompts-details" data-testid="agent-details">
            {lastPrompt && <small className="agent-prompts-last-prompt" data-testid="agent-last-prompt" title={`${t("agentPrompts.lastPromptTitle")}\n\n${lastPrompt}`}>{t("agentPrompts.lastPrompt", { prompt: lastPrompt })}</small>}
            <small>{summary.total === 0 ? t("agentPrompts.noSchedules") : summary.next ? `${summary.enabled} · ${t("agentPrompts.nextRun", { relative: relativeToNow(summary.next, now, lang) })}` : queued.length ? `${summary.enabled} · ${t("agentPrompts.queuedCount", { count: queued.length })}` : `${summary.enabled} · ${t("agentSchedule.noNext")}`}</small>
            {continueText && <small className="agent-prompts-continue" data-testid="agent-continue-status"><RefreshIcon /> {continueText}{continueTag(tab)}</small>}
            {authored.map(proposal)}
            <div className="agent-prompts-actions">
              <button className="settings-btn sm" type="button" onClick={() => jumpToTab(scope, tab.key)}><ArrowUpRightIcon /> {t("agentPrompts.jump")}</button>
              <button className={`settings-btn sm${open ? " active" : ""}`} type="button" aria-pressed={open} title={t("agentPrompts.composerToggleTitle")} onClick={() => toggle(setUnfolded, tab.key)}>{t("agentPrompts.composerToggle")}</button>
              <button className={`settings-btn sm${tab.autoContinue ? " active" : ""}`} type="button" aria-pressed={!!tab.autoContinue} title={t("agentContinue.toggleTitle")} data-testid="agent-continue-toggle" onClick={() => { setAutoContinue(scope, tab.key, !tab.autoContinue); void persistScopeLayout(scope); }}><RefreshIcon /> {t("agentContinue.toggle")}</button>
              <button className="settings-btn sm" type="button" onClick={() => setDialog(tab)}><ClockIcon /> {t("agentPrompts.schedulesButton")}</button>
              <button className="toolbar-btn toolbar-btn--sm agent-prompts-rename-btn" type="button" title={t("common.rename")} aria-label={t("tabBar.renameAriaLabel")} onClick={() => setRenaming(tab.key)}><PencilIcon /></button>
            </div>
            {open && <AgentTabComposer scope={scope} tab={tab} offered={prefaceCommandsFor(tab.cmd, settings?.agent_preface_commands)} models={agentModelsFor(tab.cmd, settings?.agent_models)} />}
          </div>}
        </div>;
  };

  return <div className="agent-prompts-view">
    <div className="sp-toolbar">
      <SidePanelViewTitle view="agents" count={agentTabs.length} />
      <UntestedTag id="agents.stateGroups" />
      <div className="sp-toolbar-end">
        {agentTabs.length > 1 && <div className="agent-prompts-sort" data-testid="agent-sort">
          <span>{t("agentPrompts.sort.label")}</span>
          <Dropdown value={sort} title={t("agentPrompts.sort.title")} options={AGENT_SORTS.map((value) => ({ value, label: t(`agentPrompts.sort.${value}`) }))} onChange={(value) => { if (isAgentSort(value)) chooseSort(value); }} />
        </div>}
        <button className="toolbar-btn toolbar-btn--sm" type="button" data-testid="open-prompt-chart" title={t("promptChart.openTabTitle")} aria-label={t("promptChart.openTab")} onClick={() => void openPromptChartTab(scope)}><HourglassIcon /></button>
      </div>
    </div>
    <div className="side-panel-scroll agent-prompts-list">
      {/* Agent push requests for this scope (`services::git_push_mcp`). */}
      <GitPushProposals projectId={scope} />
      {agentTabs.length === 0 ? <p className="sp-note">{t("agentPrompts.noTabs")}</p> : groups
        ? groups.map(({ state, tabs: groupTabs }) => <section className="agent-prompts-group" data-group={state} key={state}>
          <div className="sp-head agent-prompts-group-head"><span>{t(`agentPrompts.group.${state}`)}</span><span className="sp-count">{groupTabs.length}</span></div>
          {groupTabs.map(renderRow)}
        </section>)
        : sortedTabs.map(renderRow)}
    </div>
    {dialog && <AgentScheduleDialog scope={scope} tab={dialog} onClose={() => setDialog(null)} />}
  </div>;
}
