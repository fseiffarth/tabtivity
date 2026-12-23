import type { AssistantLaunch } from "../../lib/assistant";
import type { LoginTarget } from "../../lib/remote/loginTarget";
import type { TabKind } from "../../stores/tabs";

/** `TerminalSpawnInputs.hostRuntime`: an agent tab on its machine's model server. */
export type HostRuntimeSpawn = { runtimeId: string; driver: string; model: string };

export interface TerminalViewProps {
  id: string;
  cmd: string;
  args?: string[];
  env?: Record<string, string>;
  initialInput?: string;
  // A login terminal (`lib/remote/loginTarget`): the backend runs this ssh/OpenVPN
  // login as the PTY's own program and ignores `cmd`/`args`/`env`/`cwd`. Only such
  // a PTY, while the login runs, accepts a pasted saved credential.
  login?: LoginTarget | null;
  cwd: string;
  // When true, never run this tab over ssh even for remote projects (e.g.
  // locally-bound Ollama agents). Forwarded to the backend spawn.
  localOnly?: boolean;
  // When true, run this (agent) tab inside a Docker sandbox that mounts only the
  // project dir. Set only for agent tabs of a sandbox-enabled local project.
  sandbox?: boolean;
  // The owning project's id for a project-scope tab (null/undefined for the root
  // scope and connection terminals). Forwarded to the backend spawn so it can
  // detect remoteness explicitly (resolve the project's RemoteSpec) instead of
  // sniffing the cwd. Harmless for local projects — they resolve to no remote.
  projectId?: string | null;
  // Which of the project's remote hosts this tab runs on (multi-host remote,
  // `docs/multi_host_remote_plan.md`): "primary" / undefined for the primary
  // remote, a worker id for a `host:<id>` locality. Forwarded to the backend so
  // it resolves the right worker's RemoteSpec. Ignored for local projects/tabs.
  remoteHostId?: string | null;
  // Persistent remote sessions (TODO #85): the stable tmux session name to spawn-
  // or-attach this remote spawn into, so the run survives an SSH drop / relaunch.
  // Set only for remote shell/script tabs of a persist-enabled project. No-op locally.
  tmuxSession?: string | null;
  // Attach this tab to an existing named tmux session instead of spawning one
  // (TODO #85 Sessions view). Takes precedence over `tmuxSession`. No-op locally.
  tmuxAttach?: string | null;
  /** Host-bound marker id (#150) — see `lib/remote/hostBound.ts`. */
  hostBoundUid?: string | null;
  /** The saved runtime other than Ollama this local-model tab runs on (`TabEntry.localRuntime`). */
  localRuntime?: string | null;
  /** The user started this tab by hand (`TabEntry.userStarted`): sent as
   *  `PtyOptions.user_started`, so a runtime on a connected machine may open its
   *  tunnel for this spawn. Not a spawn dependency. */
  userStarted?: boolean;
  /** An agent tab on the model server of the machine it runs on
   *  (`TabEntry.hostModel`): sent as `PtyOptions.host_runtime`, ids only. */
  hostRuntime?: HostRuntimeSpawn | null;
  /** The root console's Host session: spawned unfenced in Tabtivity's `host`
   *  home (`PtyOptions.host_session`). Honoured by the backend only with no
   *  project id. */
  hostSession?: boolean;
  /** The tab's login-or-key pick (`TabEntry.apiKey`); null leaves it to the
   *  Manage CLIs switch. */
  apiKey?: boolean | null;
  /** A Tabby chat's launch (`PtyOptions.assistant`): the backend builds the
   *  argv from it and ignores `cmd`/`args`/`env` but the `TAB_UID` in `env`. */
  assistant?: AssistantLaunch | null;
  // Whether this pane is laid out on screen (single-mode active tab, or any
  // pane in grid mode). Drives display + xterm fit.
  visible: boolean;
  // Whether this pane holds keyboard focus / shows the active highlight.
  focused: boolean;
  // #42: ATTACH-ONLY mode for the detached subwindow. The detached window opens
  // a SECOND TerminalView for the SAME PTY id (output is broadcast via app.emit,
  // so it just also receives the stream). It must NOT spawn the PTY (that would
  // kill+respawn the live one, destroying scrollback) and must NOT kill it on
  // unmount (the main window's still-mounted pane owns the PTY lifetime). Such a
  // terminal opens blank and only shows output produced AFTER it attached.
  attachOnly?: boolean;
  // When true (agent tabs), the pane is font-zoomable: Ctrl+wheel and
  // Ctrl +/-/0 scale the font, with the level shared across all agent panes.
  zoomable?: boolean;
  // When true, do NOT kill the PTY when this view unmounts. Used by the
  // non-headless connection terminals embedded in the project dialog: the
  // OpenVPN/SSH login they run must outlive the dialog (the new project relies
  // on the tunnel/master being up), so closing the dialog leaves the PTY
  // running rather than tearing the connection down. This view owns the PTY
  // (it spawns it, unlike `attachOnly`), it just declines to reap it on unmount.
  persistOnUnmount?: boolean;
  /** The tab-store kind. Threaded explicitly so custom/local agent launchers
   * receive the restriction even when their command name is not recognisable. */
  kind?: TabKind;
  /** Stable local-only target id for per-tab scheduled prompts. */
  scheduleTargetId?: string;
  /** Registers the pane's prompt input under this id instead, and sends no
   *  schedule target to the backend: a Tabby chat (`assistantPromptTarget`). */
  promptTargetId?: string;
  /** Bumped to respawn the PTY in place (`relaunchTabInScope`). */
  relaunchSeq?: number;
  /** Show the Reader always, without its on/off toggle (the Tabby overlay's
   *  chats). Not the per-CLI preference: that one is left as it is. */
  readerAlways?: boolean;
  /** With `readerAlways`, the CLI's own screen instead of the Reader: the
   *  Tabby head's Terminal switch, to answer or fix what the chat cannot. */
  readerHidden?: boolean;
}
