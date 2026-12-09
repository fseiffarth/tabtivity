import { useCallback, type ReactNode } from "react";

import { useUiStyle } from "../../hooks/useUiStyle";
import { useT } from "../../lib/i18n";
import { lanternLook, type LanternState } from "../../lib/lantern/look";
import { rollupLantern } from "../../lib/lantern/rollup";
import { useActivityStore } from "../../stores/activity";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { LanternLamp } from "./LanternLamp";
import { isLampTab, lanternCliOfTab, tabLanternState, useLampCliWord } from "./tabLantern";

/**
 * A project's lantern on its pill in the project strip (plan B1): the most
 * urgent of its agent tabs (`rollupLantern`), drawn around the pill's
 * `folder` (its git-coloured folder in the core, in place of the CLI's
 * letter). Where there is no lamp (Classic, a project whose tabs are not
 * restored or hold no agent or busy shell) the bare `folder` stands alone.
 */
export function ProjectLamp({ scope, name, folder = null }: { scope: string; name: string; folder?: ReactNode }) {
  if (useUiStyle() !== "lantern") return folder;
  return <ProjectLampLit scope={scope} name={name} folder={folder} />;
}

const NO_TABS: readonly TabEntry[] = [];
type ActivityState = ReturnType<typeof useActivityStore.getState>;

/** The rolled-up lamp as one string, `<state>\t<cli>` (empty for none): a
 *  primitive, so a change elsewhere in the activity maps re-renders no pill. */
function rolledKey(scope: string, tabs: readonly TabEntry[], s: ActivityState): string {
  const lamp = rollupLantern(
    tabs.filter((tab) => isLampTab(tab.kind)).map((tab) => {
      const ptyId = `${scope}:${tab.key}`;
      return {
        state: tabLanternState(ptyId, tab.kind, !!s.busyByTab[ptyId], s.attentionByTab[ptyId], s.lastDoneByTab[ptyId]),
        cli: lanternCliOfTab(tab),
      };
    }),
  );
  return lamp ? `${lamp.state}\t${lamp.cli}` : "";
}

function ProjectLampLit({ scope, name, folder }: { scope: string; name: string; folder: ReactNode }) {
  const t = useT();
  const cliWord = useLampCliWord();
  const tabs = useTabsStore((s) => s.tabsByScope[scope]) ?? NO_TABS;
  const key = useActivityStore(useCallback((s: ActivityState) => rolledKey(scope, tabs, s), [scope, tabs]));
  if (!key) return folder;
  const [state, cli] = key.split("\t");
  const look = lanternLook(state as LanternState, cli);
  // The folder does not say which CLI it is: the label names it, and the
  // title shows it on hover.
  const label = t("lantern.lamp.project", { project: name, cli: cliWord(cli), state: t(look.stateKey) });
  return <LanternLamp look={look} size={20} glyph={folder ?? undefined} className="ln-project-lamp" label={label} title={label} />;
}
