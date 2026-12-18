/**
 * **Tabby's warm start** (`docs/tabby_ready_plan.md`, decisions 1–6): once the
 * main window has settled, restore the assistant scope, read its options into
 * the shared cache, and start the chat the view would show (the selected one,
 * else the newest) — only when that chat's CLI is a cloud one and nothing
 * blocks it. Opening Tabby then attaches to a CLI already at its prompt.
 *
 * It never makes a chat (`assistant_new_chat`): with none saved it stops after
 * the options read, so a user who never opened Tabby pays no process. A local
 * CLI (OpenCode, Claude via Ollama) is never started here: it talks to Ollama
 * directly and could load a multi-GiB model at every window start, past the
 * unload hold. Silent: no card, no toast, no focus change. Nothing it does
 * outlives what opening the view would have done (the chat is the view's own).
 *
 * `warmAssistant` takes its world as `WarmDeps` so the steps are unit-testable;
 * `AssistantScopeHost` runs it once per window life (`useAssistantWarmStart`).
 */
import { useEffect, useState } from "react";
import { aiOffIn, isAiOffRefusal } from "./aiSwitch";
import {
  assistantModelRows,
  assistantOptions,
  ASSISTANT_SCOPE,
  cliBlock,
  rememberAssistantOptions,
  type AssistantCliOption,
  type AssistantOptions,
} from "./assistant";
import { experimentalEnabled } from "./experimental";
import { onTerminalReady } from "./terminal/terminalBus";
import { isServerClient } from "./transport/linkState";
import { desktopAssistantTabs, ensureAssistantScopeHydrated, startAssistantChat } from "../stores/assistantScope";
import { useAssistantViewStore } from "../stores/assistantView";
import { isDetachedWindow } from "../stores/detachedContext";
import { useOverlayAgentStore } from "../stores/overlayAgent";
import { useSettingsStore } from "../stores/settings";
import type { TabEntry } from "../stores/tabs";
import type { Settings } from "../types";

/** How long after settings load the warm-up waits, so the window's own start
 *  (projects, terminals, sync) goes first. */
export const WARM_DELAY_MS = 8_000;
/** The idle callback's own cap, once the delay has passed. */
const WARM_IDLE_TIMEOUT_MS = 2_000;
/** How long the Claude model probe waits for the chat's spawn to land (it is
 *  never run beside the spawn). */
const SPAWN_WAIT_MS = 30_000;

/** Whether these settings allow a warm start in this window: the experiment on,
 *  AI not off, the main window (not a popout, not a browser client), and the
 *  user's `assistant_settings.preload` not `false`. */
export function warmGatesOpen(settings: Settings | null | undefined, now = Date.now()): boolean {
  if (!settings) return false;
  if (isDetachedWindow() || isServerClient()) return false;
  if (!experimentalEnabled(settings, "assistant")) return false;
  if (aiOffIn(settings, now)) return false;
  return settings.assistant_settings?.preload !== false;
}

/** What a warm-up did, for tests and the log. */
export type WarmOutcome =
  | "gated" // a gate was (or turned) closed
  | "noScope" // the scope could not be restored
  | "noOptions" // the options read failed
  | "noChat" // nothing saved: no chat is made
  | "local" // the chat runs a local model: never started early
  | "blocked" // its CLI is not installed or not signed in
  | "running" // already started (the view, the phone)
  | "started";

export interface WarmDeps {
  gatesOpen: () => boolean;
  hydrate: () => Promise<boolean>;
  readOptions: () => Promise<AssistantOptions>;
  /** The scope's chats, read fresh (oldest first). */
  chats: () => readonly TabEntry[];
  selectedKey: () => string | null;
  isStarted: (key: string) => boolean;
  start: (key: string) => void;
  /** Resolves once the chat's PTY is up (or a cap passes). */
  spawned: (key: string) => Promise<void>;
  modelRows: (cli: AssistantCliOption, options: AssistantOptions) => Promise<unknown>;
}

function waitSpawned(key: string): Promise<void> {
  return new Promise((resolve) => {
    let off = () => {};
    const timer = setTimeout(() => {
      off();
      resolve();
    }, SPAWN_WAIT_MS);
    off = onTerminalReady(`${ASSISTANT_SCOPE}:${key}`, () => {
      clearTimeout(timer);
      off();
      resolve();
    });
  });
}

export const defaultWarmDeps: WarmDeps = {
  gatesOpen: () => {
    const { loaded, settings } = useSettingsStore.getState();
    return loaded && warmGatesOpen(settings);
  },
  hydrate: ensureAssistantScopeHydrated,
  readOptions: assistantOptions,
  // The desktop's own chats: a phone's chat is started by that phone.
  chats: desktopAssistantTabs,
  selectedKey: () => useAssistantViewStore.getState().selectedKey,
  isStarted: (key) => useOverlayAgentStore.getState().assistantStartedKeys.has(key),
  start: startAssistantChat,
  spawned: waitSpawned,
  modelRows: assistantModelRows,
};

/**
 * One warm-up. Every gate is checked again after each await (a switch turned
 * off meanwhile stops it before anything starts), and the chat is chosen from
 * the scope as it is after the awaits, so one the view made meanwhile is not
 * started twice. Never throws.
 */
export async function warmAssistant(deps: WarmDeps = defaultWarmDeps): Promise<WarmOutcome> {
  if (!deps.gatesOpen()) return "gated";
  const hydrated = await deps.hydrate().catch(() => false);
  if (!hydrated) return "noScope";
  let options: AssistantOptions;
  try {
    options = await deps.readOptions();
  } catch (err) {
    return isAiOffRefusal(err) ? "gated" : "noOptions";
  }
  rememberAssistantOptions(options);
  if (!deps.gatesOpen()) return "gated";

  const chats = deps.chats();
  const selected = deps.selectedKey();
  const chat = chats.find((c) => c.key === selected) ?? chats[chats.length - 1];
  if (!chat?.assistant) return "noChat";
  const cli = options.clis.find((c) => c.id === chat.assistant?.cli);
  if (cli?.local) return "local";
  if (!cli || cliBlock(cli, options) !== null) return "blocked";
  if (deps.isStarted(chat.key)) return "running";

  deps.start(chat.key);
  // Claude's model rows come from a probe (a second fenced Claude): only once
  // the chat's own spawn is through, so the head's dropdown is ready on open.
  if (cli.id === "claude") {
    await deps.spawned(chat.key);
    // The wait can be long (up to `SPAWN_WAIT_MS`): a gate closed meanwhile
    // (AI off, the setting) starts no probe; the chat itself keeps running.
    if (deps.gatesOpen()) await deps.modelRows(cli, options).catch(() => {});
  }
  return "started";
}

let warmed = false;

/** Tests: let the warm-up run again. */
export function _resetAssistantWarmForTest(): void {
  warmed = false;
}

/**
 * Run `warmAssistant` once per window life: `WARM_DELAY_MS` after settings
 * have loaded, at the next idle moment, and only while the gates are open. A
 * gate that opens later (the experiment, AI back on, the setting) runs it
 * then. Closing a gate never stops a chat that runs.
 */
export function useAssistantWarmStart(deps: WarmDeps = defaultWarmDeps): void {
  const loaded = useSettingsStore((s) => s.loaded);
  const open = useSettingsStore((s) => s.loaded && warmGatesOpen(s.settings));
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (!loaded || settled) return;
    const timer = window.setTimeout(() => setSettled(true), WARM_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [loaded, settled]);

  useEffect(() => {
    if (!settled || !open || warmed) return;
    let cancelled = false;
    const run = () => {
      if (cancelled || warmed) return;
      warmed = true;
      // A gate that closed while it ran: the next opening tries again.
      void warmAssistant(deps).then((outcome) => {
        if (outcome === "gated") warmed = false;
      });
    };
    const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback : null;
    if (idle) {
      const handle = idle(run, { timeout: WARM_IDLE_TIMEOUT_MS });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(handle);
      };
    }
    const timer = window.setTimeout(run, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [settled, open, deps]);
}
