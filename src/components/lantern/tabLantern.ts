import { useCallback } from "react";

import { AGENT_CLI_ROWS } from "../../lib/agents/agentCliTable";
import { deriveAgentRosterState } from "../../lib/agents/agentRoster";
import { useT } from "../../lib/i18n";
import { lanternLook, LOCAL_CLI, SHELL_CLI, type LanternLook, type LanternState } from "../../lib/lantern/look";
import { currentViewerId } from "../../lib/viewers/fileUtils";
import { lastTabReadAt, tabMarkedUnreadAt, useActivityStore, type AttentionKind } from "../../stores/activity";
import type { TabEntry, TabKind } from "../../stores/tabs";

/**
 * The desktop's reading of one tab as a lantern (plan B1): which tabs carry a
 * lamp, which CLI's monogram it wears, its state from the roster's own
 * derivation (`deriveAgentRosterState`, Fixed decision 9) and its translated
 * label. Shared by the tab strip, the popout strip, the Quay and the bloom.
 */

/** Agent, local-model and shell tabs carry a lamp; viewers do not. */
export function isLampTab(kind: TabKind): boolean {
  return kind === "agent" || kind === "local_agent" || kind === "shell";
}

/** A deck tab (`*.tabdeck.json` in the presenter's editor). Under Lantern it
 *  wears a still lamp with a screen symbol so the strip names it like an agent
 *  or a shell; it has no state, so the lamp never moves and has no bloom. */
export function isDeckTab(tab: Pick<TabEntry, "kind" | "viewer">): boolean {
  return tab.kind === "embed" && currentViewerId(tab.viewer) === "tabdeck";
}

/** Whether a tab strip draws a lamp for this tab ({@link TabLamp}). */
export function wearsTabLamp(tab: Pick<TabEntry, "kind" | "viewer">): boolean {
  return isLampTab(tab.kind) || isDeckTab(tab);
}

/** The CLI a lamp names: a registry id for an agent tab (its monogram),
 *  `LOCAL_CLI` for a local-model tab, `SHELL_CLI` for a shell. */
export function lanternCliOfTab(tab: Pick<TabEntry, "kind" | "cmd">): string {
  if (tab.kind === "shell") return SHELL_CLI;
  if (tab.kind === "local_agent") return LOCAL_CLI;
  const bin = (tab.cmd.split(/[\\/]/).pop() ?? tab.cmd).trim();
  return AGENT_CLI_ROWS.find((row) => row.bin === bin)?.id ?? bin;
}

/** A lamp's CLI id (`lanternCliOfTab`) as the registry names it ("Claude"),
 *  or null for a shell, a local model or an unknown CLI. */
export function lanternCliLabel(cli: string): string | null {
  return AGENT_CLI_ROWS.find((row) => row.id === cli)?.label ?? null;
}

/** The word a lamp's label says for its CLI: the registry's name, else
 *  "Local model", "Shell" or "Agent". Also the project lamp's (`ProjectLamp`). */
export function useLampCliWord(): (cli: string) => string {
  const t = useT();
  return useCallback(
    (cli) =>
      lanternCliLabel(cli) ??
      t(cli === SHELL_CLI ? "lantern.lamp.shell" : cli === LOCAL_CLI ? "lantern.lamp.local" : "lantern.lamp.agent"),
    [t],
  );
}

/** One tab's lamp state from the activity readings: a shell is busy or idle,
 *  an agent goes through the roster's precedence. */
export function tabLanternState(
  ptyId: string,
  kind: TabKind,
  busy: boolean,
  attention: AttentionKind | undefined,
  lastDoneAt: number | undefined,
): LanternState {
  if (kind === "shell") return busy ? "shell-busy" : "shell-idle";
  return deriveAgentRosterState({
    busy,
    attention,
    lastDoneAt,
    lastReadAt: lastTabReadAt(ptyId),
    markedUnreadAt: tabMarkedUnreadAt(ptyId),
  });
}

/** {@link tabLanternState} subscribed to this tab's own three readings only
 *  (a whole map would re-render every lamp on any tab's change). */
export function useTabLanternState(scope: string, tab: Pick<TabEntry, "key" | "kind">): LanternState {
  const ptyId = `${scope}:${tab.key}`;
  const busy = useActivityStore((s) => !!s.busyByTab[ptyId]);
  const attention = useActivityStore((s) => s.attentionByTab[ptyId]);
  const lastDone = useActivityStore((s) => s.lastDoneByTab[ptyId]);
  return tabLanternState(ptyId, tab.kind, busy, attention, lastDone);
}

/** The translated lamp label, "Claude, ch4 figures, asking". */
export function useLampLabel(): (look: LanternLook, tab: Pick<TabEntry, "kind" | "cmd">, name: string) => string {
  const t = useT();
  const cliWord = useLampCliWord();
  return useCallback(
    (look, tab, name) =>
      t("lantern.lamp.label", { cli: cliWord(lanternCliOfTab(tab)), name, state: t(look.stateKey) }),
    [t, cliWord],
  );
}

/** The look and label of one tab's lamp. */
export function useTabLantern(scope: string, tab: TabEntry, name: string): { look: LanternLook; label: string; state: LanternState } {
  const state = useTabLanternState(scope, tab);
  const look = lanternLook(state, lanternCliOfTab(tab));
  const label = useLampLabel()(look, tab, name);
  return { look, label, state };
}
