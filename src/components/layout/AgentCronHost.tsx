import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useSettingsStore } from "../../stores/settings";
import {
  agentCronResetMode,
  dueAgentCronRuns,
  localDayKey,
  participatingAgentCmds,
  quietEndsAt,
  scheduledAgentCmds,
} from "../../lib/agents/agentCron";
import { runAgentCronWarmup } from "../../lib/agents/agentCronRun";
import {
  resetChainStep,
  resetDueCmds,
  signedOutToClear,
  usageNotCapable,
  warmupEndsChaining,
  warmupSignedOutVerdict,
  type LoginBaseline,
  type ResetChainMemory,
  type StoredLoginRow,
} from "../../lib/agents/agentCronReset";
import { readAgentUsage } from "../../lib/agents/agentUsage";
import { parseUsageReport } from "../../../shared/usageReport";
import { resetChainedCmds, useAgentCronResetStore } from "../../stores/agentCronReset";
import { holdsTimerLease } from "../../stores/timerLease";
import { aiIsOff } from "../../lib/aiSwitch";
import { storageKey } from "../../lib/brand";

/** How often "is a slot due?" is asked. A minute is finer than the grace window
 *  (`AGENT_CRON_GRACE_MIN`) by five, so no slot can fall between two ticks; the
 *  tick itself is a clock read and a set lookup for the common case of nothing
 *  scheduled at all. */
const TICK_MS = 60_000;

/** Send one warm-up and remember whether the CLI said it is not signed in (the
 *  agent's row in Manage CLIs shows it). */
async function sendWarmup(cmd: string) {
  const outcome = await runAgentCronWarmup(cmd);
  const signedOut = warmupSignedOutVerdict(outcome);
  if (signedOut !== null) useAgentCronResetStore.getState().setSignedOut(cmd, signedOut);
  return outcome;
}

/** Where the fired slots live. Deliberately **not** settings: a fire is a
 *  per-machine, per-day fact, and `updateSettings` writes the whole settings
 *  file back — recording one there would rewrite it twice a day and race every
 *  other setting written meanwhile. It only has to survive a window reload,
 *  which is exactly what localStorage is for. */
const FIRED_KEY = storageKey("agentCron.fired");

function readFired(): Set<string> {
  try {
    const raw = localStorage.getItem(FIRED_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
  } catch {
    // A private window, cleared site data, or a value some other build wrote.
    // An unreadable record means "nothing has fired", which can at worst send
    // one extra message — the safe direction for a feature whose failure mode
    // in the other direction is a schedule that silently never fires again.
    return new Set();
  }
}

/** Persist the record, keeping today's and yesterday's keys and dropping the
 *  rest — in memory as well as on disk, so a window left open for a month does
 *  not accumulate a key per slot per day. The record only has to answer "did
 *  this slot already fire?", which is a question about today; yesterday is kept
 *  so a tick just after midnight cannot resurrect a slot from the minute before
 *  it. Returns the pruned set. */
function writeFired(fired: Set<string>, now: Date): Set<string> {
  const today = localDayKey(now);
  const yesterday = localDayKey(new Date(now.getTime() - 86_400_000));
  const kept = [...fired].filter((key) => {
    const day = key.split("|")[1];
    return day === today || day === yesterday;
  });
  try {
    localStorage.setItem(FIRED_KEY, JSON.stringify(kept));
  } catch {
    // Storage is full or blocked; the in-memory set still guards this session.
  }
  return new Set(kept);
}

/** Reset mode's per-agent memory (last send, window seen since): kept across a
 *  reload so a reload cannot send twice inside the gap. Same storage reasoning
 *  as `FIRED_KEY`. */
const RESET_CHAIN_KEY = storageKey("agentCron.resetChain");

function readResetChain(): Record<string, ResetChainMemory> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RESET_CHAIN_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, ResetChainMemory>)
      : {};
  } catch {
    return {};
  }
}

function writeResetChain(cmd: string, memory: ResetChainMemory) {
  try {
    localStorage.setItem(RESET_CHAIN_KEY, JSON.stringify({ ...readResetChain(), [cmd]: memory }));
  } catch {
    // Storage full or blocked: the gap still holds for this page load via the
    // next-check times the loop keeps in memory.
  }
}

/** An agent's memory, with only the fields the step reads and of the right type. */
function resetMemoryOf(cmd: string): ResetChainMemory {
  const raw = readResetChain()[cmd];
  return {
    lastSentAt: typeof raw?.lastSentAt === "number" ? raw.lastSentAt : undefined,
    sawWindow: raw?.sawWindow === true,
  };
}

/**
 * The agent warm-up cron's scheduler (Manage CLIs → Scheduled warm-up).
 *
 * Renders nothing, mounted once at the shell — `CalDavSyncHost`'s shape, and for
 * its reason: the surface that *configures* this is a settings panel nobody has
 * open at 06:00, so a timer living there would be a schedule that only fires
 * while its own settings page is being read. Main window only (this file is
 * `AppShell`'s, never `DetachedApp`'s), so two windows cannot both send the
 * morning's message.
 *
 * Three rules, two of them `CalDavSyncHost`'s:
 *
 *  1. **It costs nothing when nothing is scheduled.** No participating agent, no
 *     timer — and the settings read that decides is already in memory.
 *  2. **Mounting fires nothing.** A slot is due only inside a short window after
 *     its time (`dueAgentCronRuns`), so a launch at 10:00 does not spend the
 *     06:00 window five hours after the fact. The one thing that *does* survive
 *     a reload is the record of what already fired.
 *  3. **One send at a time.** Two agents due in the same minute are warmed in
 *     sequence: each is a background CLI process of its own (`agent_warmup`),
 *     and two agent CLIs booting into the same second is a burst nobody asked
 *     for. Nothing is shown: no tab, no terminal, no window.
 *
 * Reset mode ("As soon as the window resets", `docs/warmup_on_reset_plan.md`)
 * is a second loop with the same gates. It reads each switched-on agent's
 * usage panel when its window should have ended and sends once that panel
 * shows no window open (`resetChainStep`). It breaks rule 2 on purpose: an
 * idle window found at launch is opened then, outside the quiet hours. Agents
 * whose CLI cannot name a reset stay on the times loop, and so does one that
 * names it but has no warm-up recipe (`runAgentCronWarmup` answers "unsupported").
 */
export function AgentCronHost() {
  const cron = useSettingsStore((s) => s.settings?.agent_cron);
  const fired = useRef<Set<string> | null>(null);
  const inFlight = useRef(false);

  // A stable identity for the live schedule: the timer restarts when what is
  // scheduled changes, and not when an unrelated setting is written.
  const key = scheduledAgentCmds(cron).join("|");
  // Quiet-hour edits restart the loop too: a wait already set to the old end
  // must not outlive them. Reading again is free.
  const resetKey =
    cron?.enabled && agentCronResetMode(cron)
      ? [participatingAgentCmds(cron).join(","), JSON.stringify(cron.quiet ?? {})].join("|")
      : "";

  useEffect(() => {
    if (!key) return;
    if (fired.current === null) fired.current = readFired();

    const tick = () => {
      if (inFlight.current) return;
      // Another Tabtivity window holds the timer lease: it sends the morning's
      // message, this one does not (headless owner plan, H2 interim). Nor
      // while AI is off: a run due then is sent once AI is on again, if
      // that is still within its grace window.
      if (!holdsTimerLease() || aiIsOff()) return;
      const now = new Date();
      const record = fired.current ?? new Set<string>();
      // Re-read the settings rather than closing over `cron`: a schedule edited
      // between ticks must take effect at the next one, not at the next remount.
      const live = useSettingsStore.getState().settings?.agent_cron;
      // In reset mode the agents chained on their own window do not also fire
      // on the times.
      const skip = agentCronResetMode(live)
        ? resetChainedCmds(participatingAgentCmds(live), useAgentCronResetStore.getState().agents)
        : new Set<string>();
      const due = dueAgentCronRuns(live, now, record, skip);
      if (due.length === 0) return;

      // Marked before the send, not after. A run that fails is not retried every
      // minute for the rest of the grace window — the window either opened or
      // the agent is not installed, and neither is fixed by sending again.
      for (const run of due) record.add(run.key);
      fired.current = writeFired(record, now);

      inFlight.current = true;
      void (async () => {
        try {
          for (const run of due) {
            // A fixed time always tries, signed out or not.
            await sendWarmup(run.cmd);
          }
        } finally {
          inFlight.current = false;
        }
      })();
    };

    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [key]);

  useEffect(() => {
    const store = useAgentCronResetStore.getState();
    if (!resetKey) {
      store.clear();
      return;
    }
    // When each agent is read next; absent means now. In memory: a reload
    // reads every agent again, which is free.
    const nextCheck = new Map<string, number>();
    let disposed = false;

    const tick = async () => {
      if (inFlight.current || !holdsTimerLease() || aiIsOff()) return;
      const live = useSettingsStore.getState().settings?.agent_cron;
      if (!live?.enabled || !agentCronResetMode(live)) return;
      const known = useAgentCronResetStore.getState().agents;
      const due = resetDueCmds({
        cmds: participatingAgentCmds(live),
        capable: (cmd) => known[cmd]?.capable !== false,
        signedOut: new Set(Object.keys(useAgentCronResetStore.getState().signedOut)),
        nextCheckAt: (cmd) => nextCheck.get(cmd),
        now: Date.now(),
      });
      if (due.length === 0) return;
      inFlight.current = true;
      try {
        for (const cmd of due) {
          // A forced read: the backend's one-minute cache could still hold the
          // panel of the window that just ended.
          const report = await readAgentUsage(cmd, true);
          if (disposed) return;
          if (!report.supported && usageNotCapable(report.code)) {
            nextCheck.set(cmd, Number.POSITIVE_INFINITY);
            useAgentCronResetStore.getState().patch(cmd, { capable: false, nextCheckAt: undefined, resetAt: null });
            continue;
          }
          const now = new Date();
          const step = resetChainStep({
            report: report.raw ? parseUsageReport(report.raw) : null,
            now,
            memory: resetMemoryOf(cmd),
            quietEndsAt: quietEndsAt(useSettingsStore.getState().settings?.agent_cron, now),
          });
          writeResetChain(cmd, step.memory);
          nextCheck.set(cmd, step.nextCheckAt);
          useAgentCronResetStore
            .getState()
            .patch(cmd, { capable: true, nextCheckAt: step.nextCheckAt, resetAt: step.resetAt });
          if (step.send && warmupEndsChaining(await sendWarmup(cmd))) {
            // A CLI that can say how much quota is left but has no one-shot
            // mode to open a window with (Antigravity) cannot be chained.
            nextCheck.set(cmd, Number.POSITIVE_INFINITY);
            useAgentCronResetStore.getState().patch(cmd, { capable: false, nextCheckAt: undefined, resetAt: null });
          }
        }
      } finally {
        inFlight.current = false;
      }
    };

    void tick();
    const id = setInterval(() => void tick(), TICK_MS);
    return () => {
      disposed = true;
      clearInterval(id);
    };
  }, [resetKey]);

  // A signed-out agent is cleared once a login is stored, whichever mode sent
  // to it: the CLI cannot say "now signed in" itself, and a send into a missing
  // login ends at once. Local reads, and only while an agent is marked.
  const signedOutKey = useAgentCronResetStore((s) => Object.keys(s.signedOut).sort().join("|"));
  const loginBaseline = useRef<LoginBaseline>(new Map());
  useEffect(() => {
    if (!signedOutKey) {
      loginBaseline.current.clear();
      return;
    }
    let disposed = false;
    const look = async () => {
      const logins = await invoke<StoredLoginRow[]>("agent_logins").catch(() => null);
      if (disposed || !logins) return;
      const store = useAgentCronResetStore.getState();
      const marked = Object.keys(store.signedOut);
      for (const cmd of signedOutToClear(marked, logins, loginBaseline.current)) store.setSignedOut(cmd, false);
    };
    void look();
    const id = setInterval(() => void look(), TICK_MS);
    return () => {
      disposed = true;
      clearInterval(id);
    };
  }, [signedOutKey]);

  return null;
}
