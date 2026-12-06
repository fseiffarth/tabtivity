// The phone's side of Lantern (`docs/context/lantern_ui.md`, plan step C):
// whether this phone paints Lantern right now, and how a phone tab row reads
// as a lamp. Screens draw their Lantern chrome only while `usePhoneLantern()`
// says `lantern`; in Classic they render exactly what they did before.

import { useSyncExternalStore } from "react";
import { lanternLook, LOCAL_CLI, SHELL_CLI, type LanternLook } from "../../../../src/lib/lantern";
import type { TabRow } from "../../api";
import { phoneLanternCalm } from "../../uiStyle";

/** What the root says (`applyPhoneUiStyle` writes it), plus the OS's reduced
 *  motion, as one comparable string. */
function snapshot(): string {
  if (typeof document === "undefined") return "";
  const root = document.documentElement;
  let reduced = false;
  try {
    reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  } catch {
    reduced = false;
  }
  return `${root.getAttribute("data-ui") ?? ""}|${root.getAttribute("data-calm") ?? ""}|${reduced ? "reduced" : ""}`;
}

function subscribe(onChange: () => void): () => void {
  if (typeof document === "undefined") return () => undefined;
  const observer = typeof MutationObserver === "function" ? new MutationObserver(onChange) : null;
  observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-ui", "data-calm"] });
  let media: MediaQueryList | null = null;
  try {
    media = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
  } catch {
    media = null;
  }
  media?.addEventListener?.("change", onChange);
  return () => {
    observer?.disconnect();
    media?.removeEventListener?.("change", onChange);
  };
}

/** `lantern`: the phone paints Lantern (its own choice, or the desktop's
 *  while it follows it). `calm`: Lantern moves calmly here — the phone's Calm
 *  motion switch or the OS's reduced motion; JS motion (the Surfacing flight,
 *  the bloom's fan) is skipped then. Both follow the root live. */
export function usePhoneLantern(): { lantern: boolean; calm: boolean } {
  const value = useSyncExternalStore(subscribe, snapshot, () => "");
  const lantern = value.startsWith("lantern|");
  return { lantern, calm: lantern && phoneLanternCalm() };
}

/** The CLI a phone tab row runs, as `lanternLook` wants it: a shell, a local
 *  model, else the agent's label's first word ("Codex CLI" → `codex`), which
 *  is the registry id for every CLI with a fixed monogram. */
export function tabCli(tab: Pick<TabRow, "kind" | "agent_label" | "local_model">): string {
  if (tab.kind === "shell") return SHELL_CLI;
  if (tab.local_model) return LOCAL_CLI;
  return (tab.agent_label ?? "").trim().split(/[\s(]/)[0].toLowerCase();
}

/** The lamp for a phone tab row in the state the desktop reported. A shell
 *  reads busy only while the desktop calls it working. */
export function tabLook(tab: Pick<TabRow, "kind" | "agent_label" | "local_model" | "agent_status">, state?: string): LanternLook {
  const status = state ?? tab.agent_status ?? "idle";
  if (tab.kind === "shell") return lanternLook(status === "working" ? "shell-busy" : "shell-idle", SHELL_CLI);
  return lanternLook(status, tabCli(tab));
}
