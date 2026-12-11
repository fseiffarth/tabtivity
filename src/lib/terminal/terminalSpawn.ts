import { cmdToKind, effectiveTabLocation, remoteHostIdOf, type TabEntry, type TabKind } from "../../stores/tabs";
import { envName } from "../brand";
import type { LoginTarget } from "../remote/loginTarget";
import { ASSISTANT_SCOPE, assistantPromptTarget, type AssistantLaunch } from "../assistant";
import { projectIdOfScope } from "./ptyId";

/**
 * The kind a `TerminalView` acts as: its declared `kind` prop, else a
 * `local_agent` when its env carries a local model (the only signal that tells
 * it from the cloud agent of the same command — a local model driven through
 * `vibe` still has cmd "vibe"), else what its command says. One helper, so the
 * spawn effect (usage recap, start-up handling) and the scrollback cap
 * (`lib/terminal/scrollback`) cannot disagree.
 */
export function terminalViewKind(p: {
  kind?: TabKind;
  cmd: string;
  env?: Record<string, string>;
}): TabKind {
  if (p.kind) return p.kind;
  const env = p.env ?? {};
  return env[envName("LOCAL_MODEL")] || env.VIBE_ACTIVE_MODEL ? "local_agent" : cmdToKind(p.cmd);
}

/** The inputs a terminal's spawn depends on — `TerminalView`'s spawn effect
 *  deps, which a change of respawns the PTY. */
export interface TerminalSpawnInputs {
  id: string;
  cmd: string;
  args?: string[];
  env?: Record<string, string>;
  initialInput?: string;
  login?: LoginTarget | null;
  cwd: string;
  localOnly?: boolean;
  projectId?: string | null;
  remoteHostId?: string | null;
  sandbox?: boolean;
  tmuxSession?: string | null;
  tmuxAttach?: string | null;
  hostBoundUid?: string | null;
  hostSession?: boolean;
  apiKey?: boolean | null;
  assistant?: AssistantLaunch | null;
  kind?: string;
  scheduleTargetId?: string;
  relaunchSeq?: number;
  zoomable?: boolean;
  /** The saved runtime other than Ollama a local-model tab runs on (`TabEntry.localRuntime`). */
  localRuntime?: string | null;
  /**
   * The user started this tab by hand (the new-tab funnel, a restore the user
   * clicked): sent as `PtyOptions.user_started`, the one spawn of a runtime on
   * a connected machine that may open its tunnel. Absent is no — a tab
   * restored at launch opens nothing. Not part of {@link terminalSpawnKey}: it
   * says why a spawn happens, not what it runs.
   */
  userStarted?: boolean;
  /**
   * An agent tab on the model server of the machine it runs on: sent as
   * `PtyOptions.host_runtime` (`local_runtime::host_spawn`). Ids only; the
   * backend builds the launch line, the address and the wiring. Part of
   * {@link terminalSpawnKey}: another runtime, driver or model is another
   * process, so a change of it respawns (as `localRuntime`'s does).
   */
  hostRuntime?: { runtimeId: string; driver: string; model: string } | null;
}

/**
 * One string for a terminal's spawn identity, normalised the way
 * `TerminalView` defaults its props: equal keys mean a mounted pane would
 * have kept its PTY across the change, different keys mean it would have
 * respawned it. The pane layer compares it while a pane sleeps (a change
 * wakes it) and the waking view compares it with the parked one.
 */
export function terminalSpawnKey(p: TerminalSpawnInputs): string {
  return JSON.stringify([
    p.id,
    p.cmd,
    p.args ?? [],
    p.env ?? {},
    p.initialInput ?? null,
    p.login ?? null,
    p.cwd,
    !!p.localOnly,
    p.projectId ?? null,
    p.remoteHostId ?? null,
    !!p.sandbox,
    p.tmuxSession ?? null,
    p.tmuxAttach ?? null,
    p.hostBoundUid ?? null,
    !!p.hostSession,
    p.apiKey ?? null,
    p.assistant ?? null,
    p.kind ?? null,
    p.scheduleTargetId ?? null,
    p.relaunchSeq ?? 0,
    !!p.zoomable,
    p.localRuntime ?? null,
    p.hostRuntime ? [p.hostRuntime.runtimeId, p.hostRuntime.driver, p.hostRuntime.model] : null,
  ]);
}

/**
 * The spawn inputs of a tab's `TerminalView`, as the shared pane switch
 * (`TabPane`) hands them over — one mapping, so the pane layer's sleep check
 * and the view compute the same {@link terminalSpawnKey}. `terminalCwd`,
 * `sandbox` and `tmuxSession` are the host window's derivation (`PaneSlot`);
 * a popout is attach-only and takes no initial input.
 */
export function tabTerminalSpawn(
  tab: TabEntry,
  scope: string,
  derived: {
    terminalCwd: string;
    sandbox?: boolean;
    tmuxSession?: string;
    hostPinned?: boolean;
    attachOnly?: boolean;
  },
) {
  const location = effectiveTabLocation(tab, { hostPinned: !!derived.hostPinned });
  // A Tabby chat: the backend builds the argv and the environment from the
  // launch and reads one thing from the renderer, the chat's uid, which is the
  // tab's `sessionId`. Nothing else is sent, so a stale or planted `env`/`args`
  // on the record cannot ride along.
  const assistant = scope === ASSISTANT_SCOPE ? (tab.assistant ?? null) : null;
  return {
    // PTY ids include the scope: tab keys alone collide across projects.
    id: `${scope}:${tab.key}`,
    cmd: tab.cmd,
    args: assistant ? [] : (tab.args ?? []),
    env: assistant ? (tab.sessionId ? { [envName("TAB_UID")]: tab.sessionId } : {}) : (tab.env ?? {}),
    // A popout is attach-only and never spawns, and its `terminal-ready`
    // never fires, so it takes no initialInput (matches its old behavior).
    initialInput: derived.attachOnly ? undefined : tab.initialInput,
    // A login terminal runs its login as the PTY's program (the backend builds
    // it from this target) and is a plain local PTY: never tmux-wrapped or
    // containered, which the backend would refuse.
    login: tab.login ?? null,
    cwd: derived.terminalCwd,
    localOnly: location === "local",
    projectId: projectIdOfScope(scope),
    // Multi-host: the worker id (or "primary") this tab runs on, so the
    // backend resolves the right host's RemoteSpec (null for a local tab).
    remoteHostId: remoteHostIdOf(location),
    sandbox: !tab.login && !!derived.sandbox,
    // Persistent remote session (TODO #85). An explicit attach (opened from
    // the Sessions view) wins over the tab's own persistent session.
    tmuxSession: tab.login ? null : (derived.tmuxSession ?? null),
    tmuxAttach: tab.login ? null : (tab.tmuxAttach ?? null),
    hostBoundUid: tab.hostBoundUid ?? null,
    hostSession: !!tab.hostSession,
    apiKey: tab.apiKey ?? null,
    assistant,
    kind: tab.kind,
    // Tabby chats take no schedule (the backend refuses one for the scope).
    scheduleTargetId: assistant ? undefined : tab.scheduleTargetId,
    // ...but their Reader still sends: the pane takes prompts under a local id.
    promptTargetId: assistant ? assistantPromptTarget(tab.key) : undefined,
    relaunchSeq: tab.relaunchSeq ?? 0,
    zoomable: tab.kind === "agent" || tab.kind === "local_agent",
    localRuntime: tab.kind === "local_agent" ? (tab.localRuntime ?? null) : null,
    // A tab on its machine's own model server (`TabEntry.hostModel`): only an
    // agent tab that runs on a host, never one moved to this computer.
    hostRuntime:
      tab.kind === "agent" && tab.hostModel && location !== "local"
        ? { runtimeId: tab.hostModel.runtimeId, driver: tab.hostModel.driver, model: tab.hostModel.model }
        : null,
    // Only a tab the user started in this session; a popout never spawns.
    userStarted: !derived.attachOnly && tab.userStarted === true,
  };
}
