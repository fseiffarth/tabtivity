import type { MutableRefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import { invoke } from "@tauri-apps/api/core";
import { translateNow } from "../../lib/i18n";
import { IS_HOST_WINDOWS } from "../../lib/platform";
import type { TabKind } from "../../stores/tabs";
import { noteUserInput } from "../../stores/activity";
import { useHpcGuardStore } from "../../stores/remote/hpc/hpcGuardPrompt";
import { useUnfencedPlatformStore } from "../../stores/unfencedPlatformPrompt";
import { errorKey, runtimeErrorCode } from "../../lib/agents/localRuntimes";
import { unfencedPlatformRefusal } from "../../lib/agents/agentFence";
import { confirmFreshSubmit, dropsFreshEnter } from "../../lib/agents/freshSubmit";
import { isAiOffRefusal, whenAiOn } from "../../lib/aiSwitch";
import { hpcGuardRefusal } from "../../lib/remote/hpc/hpcGuard";
import { remoteOnlyRefusal } from "../../lib/projectTabHost";
import { reportSessionHostSpawnError } from "../../lib/terminal/sessionHostNotice";
import { reportContainerSpawnError } from "../../lib/terminal/containerSpawnNotice";
import { bufferTail, claimInitialInput, initialInputForPty, isClaudeCommand, showsAgentTrustDialog } from "../../lib/terminal/terminalControl";
import { writePtyInput } from "../../lib/terminal/terminalInput";
import { agentEnterKey } from "../../../shared/agentComposer";
import { PTY_ENCODER } from "./terminalViewInput";
import type { TerminalLife } from "./terminalViewLife";

/** How long after an agent tab's auto-typed line is submitted the keystrokes
 *  held back meanwhile are replayed — a beat for the TUI to clear its box. */
const HELD_INPUT_FLUSH_MS = 300;

/** A failed spawn's line in the pane: for a project that lives only on its
 *  host, the translated refusal (`remoteOnlyRefusal`, never the backend's raw
 *  text), else the error as it came, in red (`spawnError` words it). */
function spawnErrorNote(err: unknown, spawnError: (err: unknown) => string): string {
  const hostOnly = remoteOnlyRefusal(err);
  if (hostOnly) return `\r\n\x1b[33m[${hostOnly}]\x1b[0m\r\n`;
  // A model tab's refusal (`local_runtime_*`, e.g. a tab on its machine's own
  // server whose runtime is gone or whose machine runs Windows), worded.
  const runtime = runtimeErrorCode(err).startsWith("local_runtime_") ? errorKey(err) : null;
  if (runtime) return `\r\n\x1b[33m[${translateNow(runtime)}]\x1b[0m\r\n`;
  return `\r\n\x1b[31m[${spawnError(err)}]\x1b[0m\r\n`;
}

/** Whether a launch line may be typed into this tab: a Claude about to ask
 *  whether to trust the folder must not be. */
export async function launchTakesTyping(cmd: string, { cwd, projectId, sandbox, localOnly, remoteHostId, hostRuntimeKey }: {
  cwd: string;
  projectId: string | null;
  sandbox: boolean;
  localOnly: boolean;
  remoteHostId: string | null;
  hostRuntimeKey: string;
}): Promise<boolean> {
  if (!isClaudeCommand(cmd)) return true;
  try {
    // The scope decides which `.claude.json` the spawn reads — the
    // fence's staged copy carries trust Tabtivity recorded, the host
    // file does not — so the probe needs it, not just the folder.
    // A remote project's tab runs Claude on its host, whose own
    // `.claude.json` answers: the host is named so the backend asks it.
    return await invoke<boolean>("claude_folder_trusted", {
      cwd,
      projectId: projectId ?? null,
      sandbox,
      localOnly,
      remoteHost: remoteHostId ?? null,
      // A tab on its machine's model server runs in its own home there.
      hostModel: hostRuntimeKey !== "null" ? true : null,
    });
  } catch {
    // An older backend does not expose the probe — preserve the
    // previous behavior rather than silently dropping the line.
    return true;
  }
}

/** Type the tab's launch line (`initialInput`) once its program can take it:
 *  the PTY is up (terminal-ready), and nobody typed this line before. */
export function typeInitialInput(life: TerminalLife, { id, cmd, kind, initialInput, sandbox, onRemoteHost, submittableTab, launchAttached, releaseHeldInput, termRef, initialInputSent, initialInputPending, initialEnterTimer, firstOutputAt, ptySizeAt }: {
  id: string;
  cmd: string;
  kind: TabKind;
  initialInput: string;
  sandbox: boolean;
  onRemoteHost: () => boolean;
  /** Whether the line may be typed at all (`launchTakesTyping`). */
  submittableTab: () => Promise<boolean>;
  /** The spawn joined a program that was already running. */
  launchAttached: () => boolean;
  releaseHeldInput: (flush: boolean) => void;
  termRef: MutableRefObject<Terminal | null>;
  initialInputSent: MutableRefObject<boolean>;
  initialInputPending: MutableRefObject<boolean>;
  initialEnterTimer: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  firstOutputAt: MutableRefObject<number | null>;
  /** When the PTY's size last changed: the line waits for it to settle. */
  ptySizeAt: MutableRefObject<{ at: number }>;
}) {
  if (!claimInitialInput(id, initialInput)) {
    initialInputSent.current = true;
    initialInputPending.current = false;
    releaseHeldInput(false);
    return;
  }
  initialInputSent.current = true;
  // `terminal-ready` fires as soon as the PTY is spawned, but an agent
  // TUI (Claude, etc.) needs a beat to boot before it reads stdin.
  // Typing the command immediately means the keystrokes/Enter land
  // before the input box is live, so the text appears but never
  // submits. Wait until the program has produced output for a short
  // cushion (boot done) — capped by a hard timeout — then type the
  // text and submit it with a single Enter (CR) a beat later, as a
  // separate write so a trailing newline isn't swallowed by the TUI's
  // bracketed-paste/buffered input handling.
  const READY_CUSHION_MS = 1200;
  const MAX_WAIT_MS = 5000;
  // Longer than the resize debounce (`PTY_RESIZE_DEBOUNCE_MS`), so a refit
  // still on its way to the PTY holds the typing back.
  const SIZE_SETTLE_MS = 400;
  const scheduledAt = Date.now();
  const typeWhenReady = () => {
    if (life.cancelled()) return;
    const elapsed = Date.now() - scheduledAt;
    const firstOut = firstOutputAt.current;
    const ready =
      firstOut !== null &&
      Date.now() - firstOut >= READY_CUSHION_MS &&
      Date.now() - ptySizeAt.current.at >= SIZE_SETTLE_MS;
    if (!ready && elapsed < MAX_WAIT_MS) {
      initialEnterTimer.current = setTimeout(typeWhenReady, 100);
      return;
    }
    if (launchAttached()) {
      initialInputPending.current = false;
      return; // joined a running one — nothing to type
    }
    // Last look before typing, for every agent: a CLI asking whether to
    // trust the folder must be answered by the user, never by our Enter
    // (Claude's default is `No, exit`; Codex's and Gemini's default is to
    // trust). For Claude it also backs up the backend probe below, which
    // can be wrong (a stale backend, a trust store the spawn does not read).
    const active = termRef.current?.buffer?.active;
    if (
      kind === "agent" &&
      active &&
      showsAgentTrustDialog(bufferTail(active))
    ) {
      initialInputPending.current = false;
      releaseHeldInput(false);
      return;
    }
    // Typed on the user's behalf — they triggered the flow that
    // opened this tab with a command, so its work counts as asked-for.
    noteUserInput(id);
    writePtyInput(
      id,
      PTY_ENCODER.encode(initialInputForPty(initialInput, kind, IS_HOST_WINDOWS && !sandbox && !onRemoteHost())),
    ).catch(console.error);
    initialEnterTimer.current = setTimeout(() => {
      initialInputPending.current = false;
      const enteredAt = Date.now();
      const enter = PTY_ENCODER.encode(agentEnterKey(kind === "agent" ? cmd : undefined, IS_HOST_WINDOWS && !sandbox && !onRemoteHost()));
      writePtyInput(id, enter).catch(console.error);
      // A Claude or OpenCode still starting can drop this Enter (`freshSubmit.ts`).
      // A slash command (`/hooks`) begins no turn for a hook to confirm.
      if (kind === "agent" && dropsFreshEnter(cmd) && !initialInput.trimStart().startsWith("/")) {
        void confirmFreshSubmit(
          id,
          enteredAt,
          () => writePtyInput(id, enter).then(() => true),
          () => !life.cancelled(),
        );
      }
      // What the user typed meanwhile goes into the prompt the submitted
      // line leaves behind, not onto its end.
      initialEnterTimer.current = setTimeout(() => releaseHeldInput(true), HELD_INPUT_FLUSH_MS);
    }, 200);
  };

  // …but only into a launch that is ready to be typed at. Claude opens
  // its "Is this a project you created or one you trust?" dialog in a
  // folder it has not been trusted in, and that dialog's highlighted row
  // is `No, exit` — so the bare Enter above answered it and the tab died
  // on launch with nothing but `[process exited]`. Every box folder is
  // new, which is where this surfaced, but a freshly created project hits
  // it just as hard. The trust decision is the user's alone: when the
  // question is coming, leave the tab entirely alone and type nothing.
  void submittableTab().then((submittable) => {
    if (life.cancelled()) return;
    if (!submittable) {
      initialInputPending.current = false;
      releaseHeldInput(false);
      return;
    }
    typeWhenReady();
  });
}

/** `pty_spawn` refused the launch: wait, ask or say why, by what it refused,
 *  and spawn again where that is the answer. `onSpawned` runs after a spawn
 *  that went through. */
export async function answerSpawnRefusal(life: TerminalLife, e: unknown, { id, sandbox, projectId, remoteHostId, spawn, onSpawned, writeTerm, aiSignal, aiOffWaitingTextRef, unfencedDeclinedTextRef, spawnErrorTextRef, hpcDeclinedTextRef }: {
  id: string;
  sandbox: boolean;
  projectId: string | null;
  remoteHostId: string | null;
  spawn: () => Promise<void>;
  onSpawned: () => void;
  writeTerm: (data: string) => void;
  /** Ends a wait for the AI switch with the pane's lifecycle. */
  aiSignal: AbortSignal;
  aiOffWaitingTextRef: MutableRefObject<() => string>;
  unfencedDeclinedTextRef: MutableRefObject<() => string>;
  spawnErrorTextRef: MutableRefObject<(err: unknown) => string>;
  hpcDeclinedTextRef: MutableRefObject<(target: string) => string>;
}): Promise<void> {
  // **The AI switch's refusal, made a wait** (`lib/aiSwitch.ts`). An
  // agent tab opened or restored while AI is off says so and starts the
  // moment AI is back on — the same spawn, nothing to click in the tab.
  // A retry refused again waits again: the switch went back off, or the
  // backend read `settings.json` before the write this store already
  // shows had landed (then a growing pause, not a tight loop).
  if (isAiOffRefusal(e)) {
    writeTerm(`\r\n\x1b[33m[${aiOffWaitingTextRef.current()}]\x1b[0m\r\n`);
    let pause = 300;
    for (;;) {
      if (!(await whenAiOn(aiSignal)) || life.cancelled()) return;
      try {
        await spawn();
        onSpawned();
        return;
      } catch (retryErr) {
        if (life.cancelled()) return;
        if (!isAiOffRefusal(retryErr)) {
          writeTerm(spawnErrorNote(retryErr, spawnErrorTextRef.current));
          reportSessionHostSpawnError(id, retryErr);
          if (sandbox && projectId) reportContainerSpawnError(id, projectId);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, pause));
        pause = Math.min(pause * 2, 5000);
        if (life.cancelled()) return;
      }
    }
  }
  // **The HPC tag's refusal, made actionable** (G.24). `pty_spawn` dials the
  // host before wrapping a remote tab, and on a machine tagged HPC it
  // refuses with `hpc_mode`'s sentinel — deliberately, because it receives
  // identical options for a tab *restored at relaunch* (nobody asked for
  // that) and for a click. The backend's own comment says the frontend
  // should "offer connect and open"; nothing did, so the raw
  // `TABTIVITY_HPC_GUARD connect user@host:22` was printed into the pane.
  //
  // Connecting the project is what actually lifts the refusal: the pool
  // holds a standing authorization once it is up
  // (`services::remote::connect_host`), which is the only distinction this
  // seam can make. So the retry is connect-then-spawn, not a flag.
  // **A fence-less platform's refusal, made a one-time question.** On
  // Windows `pty_spawn` refuses every local agent until the user has
  // accepted, once, that agents there run with their full rights
  // (`agent_fence::PlatformUnaccepted`). Every tab refused at the same
  // moment — a restored session — shares the one prompt; accepting
  // persists the answer, and the retry is the same spawn.
  if (unfencedPlatformRefusal(e)) {
    const accepted = await useUnfencedPlatformStore.getState().request();
    if (life.cancelled()) return;
    if (!accepted) {
      writeTerm(`\r\n\x1b[33m[${unfencedDeclinedTextRef.current()}]\x1b[0m\r\n`);
      return;
    }
    try {
      await spawn();
      onSpawned();
    } catch (retryErr) {
      if (!life.cancelled()) {
        writeTerm(spawnErrorNote(retryErr, spawnErrorTextRef.current));
        reportSessionHostSpawnError(id, retryErr);
        if (sandbox && projectId) reportContainerSpawnError(id, projectId);
      }
    }
    return;
  }
  const refusal = hpcGuardRefusal(e);
  if (!refusal) {
    writeTerm(spawnErrorNote(e, spawnErrorTextRef.current));
    reportSessionHostSpawnError(id, e);
    if (sandbox && projectId) reportContainerSpawnError(id, projectId);
    return;
  }
  const ok = await useHpcGuardStore.getState().request(refusal.kind, refusal.target);
  if (life.cancelled()) return;
  if (!ok) {
    // Backing out is an answer, not a failure — say what did not happen and
    // how to get it, rather than leaving a blank pane.
    writeTerm(`\r\n\x1b[33m[${hpcDeclinedTextRef.current(refusal.target)}]\x1b[0m\r\n`);
    return;
  }
  try {
    await invoke("remote_connect", {
      projectId: projectId ?? null,
      hostId: remoteHostId ?? null,
      password: null,
    });
    if (life.cancelled()) return;
    await spawn();
    // Through: the silent-start notice speaks for this tab as for any
    // other spawned one (it stayed "failed" — no notice — before).
    onSpawned();
  } catch (retryErr) {
    if (!life.cancelled()) {
      writeTerm(spawnErrorNote(retryErr, spawnErrorTextRef.current));
      reportSessionHostSpawnError(id, retryErr);
      if (sandbox && projectId) reportContainerSpawnError(id, projectId);
    }
  }
}
