import { runInstallInTab } from "../installCommand";
import { AGENT_ITEMS, buildSignInTabSpec } from "../tabs/newTabItems";
import type { TranslationKey } from "../i18n";
import { useProjectsStore } from "../../stores/projects";
import { openTabInRootConsole, useRootOverlayStore } from "../../stores/rootOverlay";
import type { SignInLaunch } from "./signInLaunch";

/**
 * Open the sign-in tab of a built-in agent CLI in the root console: `way`, the
 * login command the caller read from `signInLaunch` (with the host's `ways`),
 * opened as the + menu's sign-in tab is (`buildSignInTabSpec`, env and all),
 * where installs open too. The first-run Agents page and the scheduled
 * warm-up's "Not signed in" row both open it here.
 *
 * `bin` is the CLI's executable name (`AgentInfo.bin`); a CLI the menu does
 * not know falls back to its plain login command in a shell tab.
 */
export function openAgentSignInTab(
  bin: string,
  label: string,
  way: SignInLaunch,
  t: (key: TranslationKey, vars?: Record<string, string>) => string,
): void {
  const item = AGENT_ITEMS.find((i) => i.cmd === bin);
  if (item) {
    const rootDir = useProjectsStore.getState().rootDir ?? "";
    openTabInRootConsole({ ...buildSignInTabSpec(item, way, rootDir, t), location: "local" }, (tab) =>
      useRootOverlayStore.getState().markInstallTab(tab.key),
    );
  } else {
    runInstallInTab(t("intro.agents.signInTabLabel", { label }), [bin, ...way.args].join(" "), "default");
  }
}
