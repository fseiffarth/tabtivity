import { useEffect, useId, useRef, useState } from "react";
import { ChevronDownIcon, CloseIcon } from "../glyphs";
import { getLaunchOptions, type AgentRow, type ApiKeyLaunchRow, type CloudLaunchRow, type HostMachineRow, type LaunchOptions, type LocalLaunchRow, type LocalRuntimeLaunchRow, type PlaceRow, type SignInRow } from "../api";
import { runtimeName } from "../localModels";
import { isUntested } from "../../../src/lib/untested";
import { isOnServer } from "../hostKind";
import { unverifiedCliTagByLabel } from "../../../src/lib/agents/unverifiedClis";
import { useT } from "../../../src/lib/i18n";
import { cloudRowsOffered } from "../../../src/lib/projects/localModelsOnly";
import { useBackLayer } from "../backStack";
import { HintMessage } from "../components/HintMessage";
import { apiTarget, localTarget } from "../newTabDefault";

/** How the tap wants the agent started, beyond which agent and mode. */
export interface NewTabLaunch {
  /** A linked worktree's opaque id; absent → the project folder. */
  worktree?: string;
  cloud?: "new" | "open";
  task?: string;
  /** A sign-in tab: the CLI's own login, in the flow a phone can finish. */
  sign_in?: "default" | "alternate";
  /** A local-model agent: the opaque id `launch-options` listed. */
  local?: string;
  /** With `local`: the saved runtime besides Ollama (`rt-…`) whose group listed it. */
  local_runtime?: string;
  /** On the API key the desktop keeps, whatever Manage CLIs says. */
  api_key?: true;
  /** On one of a remote project's machines: the opaque id `launch-options`
   *  listed under `hosts`; absent → this computer's copy of the project. */
  host?: string;
  /** A box tab in one of the box's members: the opaque place id the box's
   *  detail listed under `places`; absent → the box folder. */
  place?: string;
}

/**
 * What the project header's ＋ opens: a shell, a document from this phone into
 * the project's inbox (`useProjectInbox`), or one of the agents this desktop
 * offers, in the modes it offers them in.
 *
 * These are the buttons that used to stand at the foot of the project screen,
 * under every tab card. The sheet puts a shell action first and keeps the
 * agent choices in a compact grid, with each agent's modes inside its tile.
 *
 * Where an agent starts is the desktop "+"'s question too: a project with
 * linked worktrees gets an "Agents start in" row, and agents with a cloud
 * session (`src/lib/agents/cloudSessions.ts`) are listed again in a folded
 * "Cloud sessions" group under the grid — not in their tiles, where a reader
 * who never used a vendor's cloud met a row of ☁ buttons beside every agent.
 * Both come from `launch-options`, asked once the sheet opens; until it
 * answers, the sheet is the plain one. A cloud New for a CLI that takes its
 * task on the command line swaps the grid for a task box first.
 *
 * A remote project the desktop is connected to adds a "Runs on" picker at the
 * top: this computer's copy, or one of the project's machines (the tab
 * badge's "Run on machine"). A machine the desktop holds no connection to is
 * listed but cannot be picked — the phone never dials a host. While a machine
 * is picked, the sheet offers the plain agents only: a worktree, a cloud
 * session, a local model and an API key all run on this computer. A
 * remote-only project has no copy on this computer: the picker lists its
 * machines alone, the primary picked, and with none connected no agent can
 * start (the line under the picker says to connect it on the desktop).
 *
 * A box with members a tab can start in adds a "Start in" row: the whole box
 * (the box folder) or one member, whose folder the shell and the plain, API-key
 * and local-model agents then start in. The members that are no place (a
 * container, a Local-models-only, VM or remote-only one) are only counted, in a
 * line under the row. A pick is kept for the box and the ＋ starts there too;
 * a member is never started in with a worktree, a cloud session or a sign-in.
 *
 * A desktop with a local (Ollama) model set for tabs adds the desktop "+"'s
 * local-model group under the agents: the same agents, driving that model.
 * One with a provider API key saved adds its API section the same way: the
 * agents that key can run, each started on the key.
 *
 * "Sign in to an agent" lists every agent with the state of its shared login
 * and opens a sign-in tab for the one picked (`src/lib/agents/signInLaunch.ts`)
 * — the reader never has to find a login command or a menu row in a session.
 *
 * Creating is the caller's: it owns the idempotency keys and the jump into the
 * new session, and the sheet closes on the tap rather than waiting for the
 * desktop, so a slow create is a screen the reader can still read.
 */
export function NewTabSheet({ projectId, agents: allAgents, localOnly = false, shells, busy, headless = false, creates = true, agentsOnly = false, remoteOnly = false, sendsFile = true, places = [], placesHidden = 0, initialPlace = "", defaultTarget, defaultLabel, onDefault, onPick, onSendFile, onScan, onClose }: {
  projectId: string;
  /** A box's members a tab can start in (`detail.project.places`); empty for
   *  every other scope. */
  places?: PlaceRow[];
  /** How many more members are left to the desktop (`places_hidden`). */
  placesHidden?: number;
  /** The place picked last for this box (`rememberedPlace`); "" is the box folder. */
  initialPlace?: string;
  agents: AgentRow[];
  /** The project is Local models only (the row's `local_models_only`): the sheet lists the
   *  local model's agents and shells, never the cloud rows, as the desktop's ＋ menu does
   *  (`cloudRowsOffered`). The backend refuses a cloud launch there either way. */
  localOnly?: boolean;
  /** The desktop lets the phone open shells (off by default). */
  shells: boolean;
  /** A create in flight; the file row ignores it. */
  busy: boolean;
  /** No desktop window: a shell, a plain agent or a cloud session is started
   *  by the host itself (headless owner plan, H1b) and picked up by the next
   *  window; a mode, a worktree, a local model or a sign-in still needs the
   *  window — those leave the grid for one folded group. */
  headless?: boolean;
  /** False on a host whose tabs never reach a phone (no tmux, Windows):
   *  nothing that opens a tab is listed and `launch-options` is not asked;
   *  the sheet is the send-a-file row alone, titled as such, since the
   *  project inbox is a file the sidecar writes and needs no tab. */
  creates?: boolean;
  /** The project's type takes agents alone from the phone (`create: "agents"`;
   *  a remote project's shell would run on the remote host): the sheet says
   *  so in place of the shell button the caller has already left out. */
  agentsOnly?: boolean;
  /** Nothing of the project is on this computer (the row's `remote_only`, or
   *  `launch-options` saying `here: false`): an agent starts on one of its
   *  machines or not at all. */
  remoteOnly?: boolean;
  /** The host has a folder for the project, so the send-a-file row has
   *  somewhere to put the file (`detail.folder`). */
  sendsFile?: boolean;
  /** What a tap on the screen's ＋ starts (`newTabDefault.ts`): the stored key
   *  and its name. With `onDefault`, each agent tile — and each API and
   *  local-model row — gets a ★ that makes it that. */
  defaultTarget?: string;
  defaultLabel?: string;
  onDefault?: (key: string, label: string) => void;
  onPick: (kind: "shell" | "agent", agent?: AgentRow, mode?: string, launch?: NewTabLaunch) => void;
  /** Opens the phone's file picker; runs inside the tap, which the picker needs. */
  onSendFile: () => void;
  /** Opens the document scanner's camera (inside the tap); its PDF goes where
   * Send a file's do. Absent: no scan row. */
  onScan?: () => void;
  onClose: () => void;
}) {
  useBackLayer(onClose);
  const t = useT();
  const showCloud = cloudRowsOffered(localOnly);
  const agents = showCloud ? allAgents : [];
  const [options, setOptions] = useState<LaunchOptions>({ worktrees: [], cloud: [], sign_in: [] });
  const [signingIn, setSigningIn] = useState(false);
  /** The picked worktree's id; "" is the project folder. */
  const [where, setWhere] = useState("");
  /** The picked machine's id; "" is this computer. */
  const [machine, setMachine] = useState("");
  /** The picked place's id; "" is the box folder. */
  const [picked, setPlace] = useState(initialPlace);
  const place = places.some((row) => row.id === picked) ? picked : "";
  const startIn = place ? { place } : undefined;
  /** The ☁ New waiting on its task. */
  const [asking, setAsking] = useState<{ agent: AgentRow; launch: CloudLaunchRow } | null>(null);
  const [task, setTask] = useState("");
  useEffect(() => {
    if (!creates) return;
    const abort = new AbortController();
    getLaunchOptions(projectId, abort.signal).then(setOptions, () => { /* plain sheet */ });
    return () => abort.abort();
  }, [projectId, creates]);
  const machines = !headless && agents.length > 0 ? options.hosts ?? [] : [];
  const pinned = remoteOnly || options.here === false;
  // A machine that went away (or lost its connection) between two answers
  // falls back to this computer rather than starting nowhere — or, in a
  // remote-only project, to the row the picker shows while that one is
  // connected.
  const shown = pinned ? pinnedFallback(machines) : undefined;
  const primary = shown?.connected ? shown.id : "";
  const onMachine = machines.some((row) => row.id === machine && row.connected) ? machine : primary;
  /** The agent starts on this computer's copy. */
  const here = !pinned && !onMachine;
  /** Nothing can start: a remote-only project with no machine to start on. */
  const stuck = pinned && !onMachine;
  const linked = here && !place ? options.worktrees.filter((row) => !row.main) : [];
  /** The "Agents start in" field: only with a linked worktree to pick. With
   *  no window the host lists only the worktrees it can start an agent in
   *  itself (a local project's), so the field stands then too. */
  const showWhere = linked.length > 0 && agents.length > 0;
  const pickAgent = (agent: AgentRow, mode?: string) =>
    onPick("agent", agent, mode, onMachine ? { host: onMachine } : place ? startIn : where ? { worktree: where } : undefined);
  const pickCloud = (agent: AgentRow, launch: CloudLaunchRow) => {
    if (launch.task) { setTask(""); setAsking({ agent, launch }); return; }
    onPick("agent", agent, undefined, { cloud: launch.action });
  };
  const title = t(creates ? "mobile.newTab.title" : "mobile.projectInbox.send");
  const starred = onDefault && defaultTarget ? defaultLabel : undefined;
  return <div className="sheet-backdrop" role="presentation" onClick={onClose}>
    <section className="option-sheet new-tab-sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
      <span className="sheet-grip" aria-hidden="true" />
      <header><button className="sheet-close" onClick={onClose} aria-label={t("mobile.newTab.close")}><CloseIcon size="1em" /></button><h2>{title}{isUntested("mobile.project.newTab") && <small>{t("mobile.newTab.untested")}</small>}</h2><span className="sheet-close" aria-hidden="true" /></header>
      {signingIn ? <SignInList agents={agents} rows={options.sign_in} busy={busy} onPick={(agent, way) => onPick("agent", agent, undefined, { sign_in: way })} onBack={() => setSigningIn(false)} />
      : asking ? <div className="mobile-schedule-form">
        <h3>{t("mobile.newTab.cloudTaskTitle", { agent: asking.agent.label })}{isUntested("mobile.newTab.cloud") && <span className="untested">{t("mobile.newTab.untested")}</span>}</h3>
        <p className="sheet-note">{t("mobile.newTab.cloudTaskHint")}</p>
        <textarea rows={4} maxLength={4000} value={task} autoFocus aria-label={t("mobile.newTab.cloudTaskTitle", { agent: asking.agent.label })} onChange={(event) => setTask(event.target.value)} />
        <div className="mobile-schedule-actions">
          <button onClick={() => setAsking(null)}>{t("mobile.newTab.cloudTaskCancel")}</button>
          <button className="primary" disabled={busy || !task.trim() || task.trim().startsWith("-")} onClick={() => onPick("agent", asking.agent, undefined, { cloud: asking.launch.action, task: task.trim() })}>{t("mobile.newTab.cloudTaskStart")}</button>
        </div>
      </div> : <>
      {creates && (machines.length > 0 || showWhere || places.length > 0) && <div className="sheet-fields">
        {machines.length > 0 && <MachinePicker machines={machines} value={onMachine} here={!pinned} onChange={setMachine} />}
        {places.length > 0 && <SheetSelect
          label={t("mobile.newTab.startIn")}
          untested={isUntested("mobile.box.startIn")}
          rows={[{ id: "", label: t("mobile.newTab.startInBox") }, ...places.map((row) => ({ id: row.id, label: row.name, sub: row.copy ? t("mobile.newTab.startInCopy") : undefined }))]}
          value={place}
          onChange={setPlace}
        />}
        {showWhere && <SheetSelect
          label={t("mobile.newTab.where")}
          untested={headless ? isUntested("mobile.headless.worktreeLaunch") : isUntested("mobile.newTab.worktree")}
          rows={[{ id: "", label: t("mobile.newTab.projectFolder") }, ...linked.map((row) => ({ id: row.id, label: row.branch || row.label, sub: row.branch ? row.label : undefined }))]}
          value={where}
          onChange={setWhere}
        />}
      </div>}
      {creates && placesHidden > 0 && <p className="sheet-note">{placesHidden === 1 ? t("mobile.newTab.placesHiddenOne") : t("mobile.newTab.placesHidden", { count: placesHidden })}</p>}
      {creates && machines.length > 0 && (onMachine && !pinned ? <p className="sheet-note">{t("mobile.newTab.machineNote")}</p>
        : machines.some((row) => !row.connected) ? <p className="sheet-note">{t("mobile.newTab.machineConnectHint")}</p> : null)}
      {creates && <p className="sheet-note">{t("mobile.newTab.note")}</p>}
      {creates && agentsOnly && <p className="sheet-note">{t("mobile.newTab.agentsOnly")}</p>}
      {creates && headless && !pinned && <p className="sheet-note">{t(isOnServer() ? "mobile.newTab.headlessServer" : "mobile.newTab.headless")}{isUntested("mobile.headless") && <span className="untested">{t("mobile.newTab.untested")}</span>}</p>}
      {creates && pinned && headless && <p className="sheet-note">{t("mobile.newTab.remoteOnlyNeedsWindow")}{isUntested("mobile.newTab.remoteOnly") && <span className="untested">{t("mobile.newTab.untested")}</span>}</p>}
      <div className="create">
        {/* Every row that opens a tab is behind `creates`; the file row at the
            foot is not — on a host with no tmux it is the whole sheet. */}
        {creates && <>
        {shells && here && <button className="primary" disabled={busy} onClick={() => onPick("shell", undefined, undefined, startIn)}>{t("mobile.newTab.shell")}</button>}
        <div className="new-tab-agents">{agents.map((agent) => <div className="agent-create" key={agent.id}>
          <button disabled={busy || stuck} onClick={() => pickAgent(agent)}>{agent.label}{isUntested(unverifiedCliTagByLabel(agent.label)) && <span className="untested">{t("mobile.newTab.untested")}</span>}</button>
          {!headless && agent.modes.map((mode) => <button className="mode" disabled={busy || stuck} key={mode} onClick={() => pickAgent(agent, mode)}>{mode}</button>)}
          {onDefault && <DefaultStar starred={agent.id === defaultTarget} label={agent.label} onClick={() => onDefault(agent.id, agent.label)} />}
        </div>)}</div>
        {onDefault && agents.length > 0 && <HintMessage hint="agentDefault" />}
        {starred && <p className="sheet-note">{t("mobile.newTab.defaultNote", { agent: starred })}{isUntested("mobile.project.fabQuick") && <span className="untested">{t("mobile.newTab.untested")}</span>}</p>}
        {/* A desktop that reports no agents still opens shells — say so, rather
            than leaving the sheet looking half-loaded. */}
        {agents.length === 0 && <p className="sheet-note">{t(showCloud ? "mobile.newTab.noAgents" : "mobile.newTab.localOnly")}</p>}
        {options.local && !headless && here && <LocalModelGroup local={options.local} busy={busy} defaultTarget={onDefault ? defaultTarget : undefined} onDefault={onDefault} onPick={(id) => onPick("agent", undefined, undefined, { local: id, ...startIn })} />}
        {options.local_runtimes && !headless && here && <RuntimeGroups groups={options.local_runtimes} busy={busy} onPick={(runtime, id) => onPick("agent", undefined, undefined, { local: id, local_runtime: runtime, ...startIn })} />}
        {showCloud && options.api_key && !headless && here && <ApiKeyGroup agents={agents} rows={options.api_key} busy={busy} defaultTarget={onDefault ? defaultTarget : undefined} onDefault={onDefault} onPick={(agent) => onPick("agent", agent, undefined, { ...(where && !place ? { worktree: where } : {}), ...startIn, api_key: true })} />}
        {here && !place && <CloudGroup agents={agents} cloud={options.cloud} busy={busy} onPick={pickCloud} />}
        {showCloud && options.sign_in.length > 0 && !headless && !pinned && !place && <SignInEntry rows={options.sign_in} onOpen={() => setSigningIn(true)} />}
        {headless && !pinned && <NeedsWindow agents={agents} options={options} />}
        </>}
        {/* At the sheet's foot, under everything that opens a tab. No desktop
            round trip — the sidecar writes the file itself — so neither a
            create in flight nor an absent desktop holds it back. */}
        {sendsFile && onScan && <button className="new-tab-file" onClick={onScan}>
          <span><strong>{t("mobile.scan.document")}{isUntested("mobile.scan") && <span className="untested">{t("mobile.newTab.untested")}</span>}</strong><small>{t("mobile.scan.documentHint")}</small></span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16" /></svg>
        </button>}
        {sendsFile && <button className="new-tab-file" onClick={onSendFile}>
          <span><strong>{t("mobile.projectInbox.send")}{isUntested("mobile.project.sendFile") && <span className="untested">{t("mobile.newTab.untested")}</span>}</strong><small>{t("mobile.projectInbox.hint")}</small></span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M5 20h14" /></svg>
        </button>}
      </div>
      </>}
    </section>
  </div>;
}

/** The "Runs on" dropdown: this computer's copy first, then the project's
 * machines, the primary named as such. One the desktop is not connected to
 * stays in the list, disabled and saying why, so the reader sees every
 * machine the project has and what to do on the desktop to use it. Without
 * `here` (a remote-only project) there is no copy on this computer to list:
 * the machines alone, the primary shown while none is picked. The notes under
 * it (where it runs, what to connect) are the sheet's. */
function MachinePicker({ machines, value, here, onChange }: { machines: HostMachineRow[]; value: string; here: boolean; onChange: (id: string) => void }) {
  const t = useT();
  const name = (row: HostMachineRow) => row.primary ? t("mobile.newTab.machinePrimary", { host: row.label }) : row.label;
  const rows = [
    ...(here ? [{ id: "", label: t("mobile.newTab.thisComputer") }] : []),
    ...machines.map((row) => ({ id: row.id, label: name(row), sub: row.connected ? undefined : t("mobile.newTab.machineOffline"), disabled: !row.connected })),
  ];
  return <SheetSelect
    label={t("mobile.newTab.runsOn")}
    untested={here ? isUntested("mobile.newTab.machine") : isUntested("mobile.newTab.remoteOnly")}
    rows={rows}
    value={value || (here ? "" : pinnedFallback(machines)?.id ?? "")}
    onChange={onChange}
  />;
}

interface SelectRow { id: string; label: string; sub?: string; disabled?: boolean }

/** A field of the sheet that picks one row: its name left, the pick right, a
 * ⌄. The rows unfold as a list floating over the sheet, a few rows tall and
 * scrolling past that, so one worktree or twenty take the same room and
 * nothing under the field moves. A pick, a tap outside or Back folds it.
 *
 * Not a native `<select>`: the phone's own picker is a system dialog in the
 * system's colours. */
function SheetSelect({ label, untested, rows, value, onChange }: { label: string; untested?: boolean; rows: SelectRow[]; value: string; onChange: (id: string) => void }) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const current = rows.find((row) => row.id === value) ?? rows[0];
  const pick = (next: string) => { onChange(next); setOpen(false); };
  return <div className="sheet-select" role="group" aria-label={label}>
    <button className={open ? "sheet-select-field open" : "sheet-select-field"} aria-expanded={open} aria-controls={`${id}-list`} aria-labelledby={`${id}-label ${id}-value`} onClick={() => setOpen(!open)}>
      <small id={`${id}-label`}>{label}{untested && <span className="untested">{t("mobile.newTab.untested")}</span>}</small>
      <span id={`${id}-value`}>{current?.label}</span>
      <ChevronDownIcon size="1em" />
    </button>
    {open && <SelectList id={`${id}-list`} labelledBy={`${id}-label`} rows={rows} current={current?.id} onPick={pick} onClose={() => setOpen(false)} />}
  </div>;
}

function SelectList({ id, labelledBy, rows, current, onPick, onClose }: { id: string; labelledBy: string; rows: SelectRow[]; current?: string; onPick: (id: string) => void; onClose: () => void }) {
  useBackLayer(onClose);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // A tap anywhere but the list or its field folds it; the field's own tap
    // toggles it, so it is left to that.
    const field = list.current?.parentElement;
    const away = (event: PointerEvent) => { if (field && event.target instanceof Node && !field.contains(event.target)) onClose(); };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [onClose]);
  return <ul ref={list} className="option-list sheet-select-list" id={id} aria-labelledby={labelledBy}>{rows.map((row) => <li key={row.id}>
    <button className={row.id === current ? "current" : ""} aria-current={row.id === current || undefined} disabled={row.disabled} onClick={() => onPick(row.id)}>
      <span><strong>{row.label}</strong>{row.sub && <small>{row.sub}</small>}</span>
      {row.id === current && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 13 4.5 4.5L19 7" /></svg>}
    </button>
  </li>)}</ul>;
}

/** The machine a remote-only project's picker shows while none is picked,
 * and the one its agent then starts on if connected: the primary, else (a
 * record whose primary is not listed) the first connected machine. One rule
 * for both, so the row shown is never one the tiles would not start on. */
function pinnedFallback(machines: HostMachineRow[]): HostMachineRow | undefined {
  return machines.find((row) => row.primary) ?? machines.find((row) => row.connected) ?? machines[0];
}

/** The ★ in a tile's corner: makes that row the ＋'s tap. `label` is the name
 * the notes and the tooltip give the row. */
function DefaultStar({ starred, label, onClick }: { starred: boolean; label: string; onClick: () => void }) {
  const t = useT();
  const text = t(starred ? "mobile.newTab.isDefault" : "mobile.newTab.setDefault", { agent: label });
  return <button className="new-tab-default" aria-pressed={starred} aria-label={text} title={text} onClick={onClick}>
    <span aria-hidden="true">{starred ? "★" : "☆"}</span>
  </button>;
}

/** With no window, everything only the window can start, folded into one
 * group at the sheet's foot — the reader sees what waits without a sheet of
 * dead buttons to tap: an agent's modes, the local model's agents and the
 * sign-in list. (The host starts cloud sessions and agents in the
 * worktrees it lists with no window itself, so neither waits here.) On a
 * server, which never has a window, the group names the browser client
 * instead. */
function NeedsWindow({ agents, options }: { agents: AgentRow[]; options: LaunchOptions }) {
  const t = useT();
  const rows: { key: string; label: string; items: string[] }[] = [];
  for (const agent of agents) {
    if (agent.modes.length) rows.push({ key: `agent:${agent.id}`, label: agent.label, items: agent.modes });
  }
  if (options.local?.agents.length) rows.push({ key: "local", label: t("mobile.newTab.localGroup", { model: options.local.model }), items: options.local.agents.map((row) => row.label) });
  if (options.sign_in.length) rows.push({ key: "sign-in", label: t("mobile.signIn.listEntry"), items: [] });
  if (!rows.length) return null;
  const count = rows.reduce((sum, row) => sum + Math.max(row.items.length, 1), 0);
  return <details className="new-tab-held">
    <summary>{t(isOnServer() ? "mobile.newTab.needsBrowser" : "mobile.newTab.needsWindow", { count: String(count) })}{isUntested("mobile.newTab.needsWindow") && <span className="untested">{t("mobile.newTab.untested")}</span>}</summary>
    <ul>{rows.map((row) => <li key={row.key}><strong>{row.label}</strong>{row.items.length > 0 && <span>{row.items.join(" · ")}</span>}</li>)}</ul>
  </details>;
}

/** The agents' cloud sessions, folded shut under the grid: one line that
 * says what a cloud session is, then each agent that has one with its New and
 * Open. A reader who never used a vendor's cloud sees one closed row, not a
 * ☁ in every tile. */
function CloudGroup({ agents, cloud, busy, onPick }: { agents: AgentRow[]; cloud: CloudLaunchRow[]; busy: boolean; onPick: (agent: AgentRow, launch: CloudLaunchRow) => void }) {
  const t = useT();
  const rows = agents.flatMap((agent) => {
    const launches = cloud.filter((launch) => launch.agent_id === agent.id);
    return launches.length ? [{ agent, launches }] : [];
  });
  if (!rows.length) return null;
  return <details className="new-tab-held new-tab-cloud">
    <summary>{t("mobile.newTab.cloudGroup")}{isUntested("mobile.newTab.cloud") && <span className="untested">{t("mobile.newTab.untested")}</span>}</summary>
    <p className="sheet-note">{t("mobile.newTab.cloudGroupHint")}</p>
    {rows.map(({ agent, launches }) => <div className="new-tab-cloud-agent" key={agent.id} role="group" aria-label={agent.label}>
      <strong>{agent.label}</strong>
      {launches.map((launch) => <button disabled={busy} key={launch.action} onClick={() => onPick(agent, launch)}>{t(launch.action === "new" ? "mobile.newTab.cloudNew" : "mobile.newTab.cloudOpen")}</button>)}
    </div>)}
  </details>;
}

/** The local-model agents, as the desktop "+" groups them under the model's
 * name. A model not yet on the GPU still offers them — the phone cannot watch
 * a load the way the desktop menu does — and says the first answer waits. */
function LocalModelGroup({ local, busy, defaultTarget, onDefault, onPick }: { local: LocalLaunchRow; busy: boolean; defaultTarget?: string; onDefault?: (key: string, label: string) => void; onPick: (id: string) => void }) {
  const t = useT();
  const cautioned = local.agents.filter((row) => row.caution).map((row) => row.label);
  return <div className="new-tab-local" role="group" aria-label={t("mobile.newTab.localGroup", { model: local.model })}>
    <small>{t("mobile.newTab.localGroup", { model: local.model })}{isUntested("mobile.newTab.local") && <span className="untested">{t("mobile.newTab.untested")}</span>}</small>
    <div className="new-tab-agents">{local.agents.map((row) => <div className="agent-create" key={row.id}>
      <button disabled={busy} onClick={() => onPick(row.id)}>{row.label}</button>
      {onDefault && <DefaultStar starred={localTarget(row.id) === defaultTarget} label={`${row.label} · ${local.model}`} onClick={() => onDefault(localTarget(row.id), `${row.label} · ${local.model}`)} />}
    </div>)}</div>
    {!local.ready && <p className="sheet-note">{t("mobile.newTab.localLoads", { model: local.model })}</p>}
    {cautioned.length > 0 && <p className="sheet-note">{t("mobile.newTab.localCaution", { agents: cautioned.join(", ") })}</p>}
  </div>;
}

/** Why one agent of a runtime's group cannot start, in the words the desktop's
 *  "Open with …" uses for the same code. */
function runtimeWhy(why: string, agent: string, model: string, t: ReturnType<typeof useT>): string {
  switch (why) {
    case "not_installed":
    case "needs_chat_api":
    case "needs_responses_api":
    case "needs_messages_api":
    case "model_lacks_tools":
      return t(`localRuntime.open.why.${why}`, { agent, model });
    case "not_running": return t("localRuntime.err.not_running");
    case "refused": return t("localRuntime.err.local_runtime_listener_refused");
    default: return t("mobile.newTab.localRuntimeUnavailable", { agent });
  }
}

/** The agents of each saved runtime besides Ollama, under that runtime's name
 *  and the model they drive (the one in memory, else the first listed). One
 *  that cannot start there is a disabled button and a line saying why; in a
 *  Local models only project the group says it is not offered. Starting a
 *  runtime is the desktop's — a runtime that is down has no group. */
function RuntimeGroups({ groups, busy, onPick }: { groups: LocalRuntimeLaunchRow[]; busy: boolean; onPick: (runtime: string, agent: string) => void }) {
  const t = useT();
  return <>{groups.map((group) => {
    const name = runtimeName(group, t);
    const cautioned = group.agents.filter((row) => row.caution && !row.why).map((row) => row.label);
    const label = group.blocked ? name : t("mobile.newTab.localRuntimeGroup", { runtime: name, model: group.model });
    return <div className="new-tab-local" role="group" aria-label={label} key={group.id}>
      <small>{label}{group.kind === "openai_compat" && <span className="untested" title={t("localRuntime.notVerifiedLocalTitle")}>{t("localRuntime.notVerifiedLocal")}</span>}{isUntested("mobile.newTab.localRuntime") && <span className="untested">{t("mobile.newTab.untested")}</span>}</small>
      {group.blocked ? <p className="sheet-note">{t("localRuntime.open.locked")}</p> : <>
        <div className="new-tab-agents">{group.agents.map((row) => <div className="agent-create" key={row.id}>
          <button disabled={busy || !!row.why} onClick={() => onPick(group.id, row.id)}>{row.label}</button>
        </div>)}</div>
        {group.agents.filter((row) => row.why).map((row) => <p className="sheet-note" key={row.id}>{row.label}: {runtimeWhy(row.why ?? "", row.label, group.model, t)}</p>)}
        {!group.ready && <p className="sheet-note">{t("mobile.newTab.localRuntimeLoads", { model: group.model })}</p>}
        {cautioned.length > 0 && <p className="sheet-note">{t("mobile.newTab.localCaution", { agents: cautioned.join(", ") })}</p>}
      </>}
    </div>;
  })}</>;
}

/** The desktop "+"'s API section: one "<agent> (API)" button per agent a
 * stored provider key can run, started on the key while the grid's plain
 * buttons keep to what Manage CLIs says. A spent budget leaves its button
 * disabled, as the desktop row is. */
function ApiKeyGroup({ agents, rows, busy, defaultTarget, onDefault, onPick }: { agents: AgentRow[]; rows: ApiKeyLaunchRow[]; busy: boolean; defaultTarget?: string; onDefault?: (key: string, label: string) => void; onPick: (agent: AgentRow) => void }) {
  const t = useT();
  const listed = rows.flatMap((row) => {
    const agent = agents.find((entry) => entry.id === row.agent_id);
    return agent ? [{ agent, row }] : [];
  });
  if (!listed.length) return null;
  return <div className="new-tab-local" role="group" aria-label={t("newTabMenu.groupApiKey")}>
    <small>{t("newTabMenu.groupApiKey")}{isUntested("mobile.newTab.apiKey") && <span className="untested">{t("mobile.newTab.untested")}</span>}</small>
    <div className="new-tab-agents">{listed.map(({ agent, row }) => {
      const label = t("newTabMenu.apiKeyEntry", { label: agent.label });
      return <div className="agent-create" key={agent.id}>
        <button disabled={busy || row.budget_reached} onClick={() => onPick(agent)}>{row.budget_reached ? t("newTabMenu.apiKeyEntryBudgetReached", { label }) : label}</button>
        {onDefault && <DefaultStar starred={apiTarget(agent.id) === defaultTarget} label={label} onClick={() => onDefault(apiTarget(agent.id), label)} />}
      </div>;
    })}</div>
    <p className="sheet-note">{t("mobile.newTab.apiKeyNote")}</p>
  </div>;
}

/** The ＋ sheet's way into the sign-in list, saying how many agents wait for
 * a login. */
function SignInEntry({ rows, onOpen }: { rows: SignInRow[]; onOpen: () => void }) {
  const t = useT();
  const missing = rows.filter((row) => row.signed_in === false).length;
  return <button className="new-tab-file" onClick={onOpen}>
    <span>
      <strong>{t("mobile.signIn.listEntry")}{isUntested("mobile.signIn.tab") && <span className="untested">{t("mobile.newTab.untested")}</span>}</strong>
      <small>{missing > 0 ? t("mobile.signIn.listMissing", { count: String(missing) }) : t("mobile.signIn.listHint")}</small>
    </span>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l4-4-4-4M14 12H4" /></svg>
  </button>;
}

/** Every agent the desktop can sign in, with its login state and a Sign in
 * button — and, where the CLI has one, its other way in. */
function SignInList({ agents, rows, busy, onPick, onBack }: {
  agents: AgentRow[];
  rows: SignInRow[];
  busy: boolean;
  onPick: (agent: AgentRow, way: "default" | "alternate") => void;
  onBack: () => void;
}) {
  const t = useT();
  const byId = new Map(rows.map((row) => [row.agent_id, row]));
  const listed = agents.flatMap((agent) => {
    const row = byId.get(agent.id);
    return row ? [{ agent, row }] : [];
  });
  return <div className="sign-in-list">
    <h3>{t("mobile.signIn.listTitle")}</h3>
    <p className="sheet-note">{t("mobile.signIn.listNote")}</p>
    {listed.map(({ agent, row }) => <div className="sign-in-agent" key={agent.id}>
      <span>
        <strong>{agent.label}</strong>
        {row.signed_in !== undefined && <small className={row.signed_in ? "signed-in" : "signed-out"}>
          {row.api_key && row.api_budget_reached
            ? <>{t("mobile.signIn.apiBudgetReached")}{isUntested("mobile.signIn.apiBudgetReached") && <span className="untested">{t("mobile.newTab.untested")}</span>}</>
            : row.api_key
            ? <>{t("mobile.signIn.apiKey")}{isUntested("mobile.signIn.apiKey") && <span className="untested">{t("mobile.newTab.untested")}</span>}</>
            : row.signed_in
              ? row.account ? t("mobile.signIn.signedInAs", { account: row.account }) : t("mobile.signIn.signedIn")
              : t("mobile.signIn.signedOut")}
        </small>}
      </span>
      <button className={row.signed_in ? "" : "primary"} disabled={busy} onClick={() => onPick(agent, "default")}>
        {row.signed_in ? t("mobile.signIn.again") : t("mobile.signIn.start")}
      </button>
      {row.alternate && <button className="sign-in-alternate" disabled={busy} onClick={() => onPick(agent, "alternate")}>
        {row.alternate === "console" ? t("mobile.signIn.alternateConsole") : t("mobile.signIn.alternateBrowser")}
      </button>}
    </div>)}
    <p className="sheet-note">{t("mobile.signIn.switchNote")}</p>
    <div className="mobile-schedule-actions"><button onClick={onBack}>{t("mobile.signIn.back")}</button></div>
  </div>;
}
