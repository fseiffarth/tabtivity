import { lazy, Suspense, useState, type ReactNode } from "react";
import { MailIndicator } from "./MailIndicator";
import { CalendarIndicator } from "./CalendarIndicator";
import { TodoIndicator } from "./TodoIndicator";
import { CockpitIndicator } from "./CockpitIndicator";
import { InboxIndicator } from "./InboxIndicator";
import { HelpAgentButton } from "./HelpAgentButton";
import { SettingsMenu } from "./SettingsMenu";
import { LocalModelMenu } from "../layout/LocalModelMenu";
import { AgentsButton } from "./AgentsButton";
import { AssistantButton } from "./AssistantButton";
import { AlertsToggle } from "./AlertsToggle";
import { MobileIndicator } from "./MobileIndicator";
import { BatteryReadout, ConnReadout } from "./MachineReadouts";
import { VpnIndicator } from "./VpnIndicator";
import { AppResourceDisplay } from "./AppResourceDisplay";
import { DevBuildIndicator } from "./DevBuildIndicator";
import { useSettingsStore } from "../../stores/settings";
import type { HeaderItemId } from "../../lib/headerPins";

// Code-split (perf plan §6): the Machines menu renders nothing while switched
// off (Settings' "Remote features"; on by default), so its module graph loads
// only once `machines_enabled` is on. Once mounted it stays mounted: switching
// the feature off is its own `!enabled` branch (no menu, header report
// cleared), and a "sign in in a terminal" add/edit still waiting keeps its
// poll and form instead of being dropped by an unmount.
const MachinesIndicator = lazy(() =>
  import("./MachinesIndicator").then((m) => ({ default: m.MachinesIndicator })),
);

function MachinesSlot() {
  const enabled = useSettingsStore((s) => s.settings?.machines_enabled ?? true);
  const [mounted, setMounted] = useState(enabled);
  if (enabled && !mounted) setMounted(true);
  return mounted ? (
    <Suspense fallback={null}>
      <MachinesIndicator />
    </Suspense>
  ) : null;
}

/** Every status-bar item by id: the global apps and menus, and the machine's
 *  readouts and menus. `StatusCluster` draws both sides of the bar from here, so
 *  any item can stand on either (it hands CPU/RAM/GPU its folded state itself).
 *  An id missing here draws NOTHING. */
export const APP_ICONS: Partial<Record<HeaderItemId, ReactNode>> = {
  mail: <MailIndicator />,
  calendar: <CalendarIndicator />,
  todo: <TodoIndicator />,
  assistant: <AssistantButton />,
  cockpit: <CockpitIndicator />,
  inbox: <InboxIndicator />,
  agents: <AgentsButton />,
  models: <LocalModelMenu />,
  help: <HelpAgentButton />,
  settings: <SettingsMenu />,
  alerts: <AlertsToggle />,
  conn: <ConnReadout />,
  battery: <BatteryReadout />,
  mobile: <MobileIndicator />,
  vpn: <VpnIndicator />,
  machines: <MachinesSlot />,
  resources: <AppResourceDisplay />,
  // Dev checkouts only: a release build's backend answers no status and the
  // chip renders nothing (see DevBuildIndicator).
  devBuild: <DevBuildIndicator />,
};
