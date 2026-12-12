import {
  BLOB_TAB_CMD,
  BROWSER_TAB_CMD,
  PROMPTCHART_TAB_CMD,
  type TabEntry,
  type TabLocation,
} from "../../stores/tabs";
import {
  PRINTING_TAB_CMD,
  DISKUSAGE_TAB_CMD,
  MONITOR_TAB_CMD,
  NETWORK_TAB_CMD,
  SKILLSLIBRARY_TAB_CMD,
} from "../../stores/tabs/tabKinds";
import { useSettingsStore } from "../../stores/settings";
import { useProjectsStore } from "../../stores/projects";
import { ROOT_SCOPE } from "../../stores/tabs";
import type { BoxMemberDir, NewTabTarget } from "../../stores/boxes";
import { AGENT_ITEMS, SHELL_ITEMS, TAB_ACCENT, buildStaticTabSpec, isFileTabKind, itemLabel, onOwnLogin, type StaticMenuItem } from "../../lib/tabs/newTabItems";
import { useRemoteAgentMachines } from "./useRemoteAgentMachines";
import { agentMenuEntries, compactAgentMenuEntries, type AgentMachine } from "./agentMenuEntries";
import { AddTabMenuList } from "./AddTabMenuList";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { useAddTabMenuData, type AddTabMenuSeed } from "./useAddTabMenuData";
import { openInMember as openInMemberHelper, startInFlyout, targetHeading, type StartInKind } from "./startIn";
import { localModelMenuGroup, useLocalModelPlacement } from "./localModelGroup";
import { useRuntimeModelGroups } from "./runtimeModelGroups";
import { isDetachedWindow } from "../../stores/detachedContext";
import { apiKeyMenuEntries, useKeyableAgents, withApiKeyRows } from "./apiKeyGroup";
import { useAgentWorktreePicker } from "./agentWorktrees";
import type { CloudLaunch } from "../../lib/agents/cloudSessions";
import { BOX_SCOPE_PREFIX } from "../../lib/terminal/ptyId";
import { useExperimental } from "../../lib/experimental";
import { useT } from "../../lib/i18n";
import { cloudRowsOffered, runtimeModelsOffered } from "../../lib/projects/localModelsOnly";
import { WarningIcon } from "../common/icons/Icon";
import { localLaunchTabSpec, vibeLocalTabSpec } from "../../lib/agents/localTabSpec";
import { useOllamaContextGate } from "./useOllamaContextGate";

interface Props {
  /** Scope (project id or "root") the new tab belongs to. Feeds the shared
   *  entry data (`useAddTabMenuData`) and the host-bound registration; no
   *  section but the root-only 3D project cloud is gated on it — the monitoring
   *  trio answers for the machine, so the root console offers all three. */
  scope: string;
  /** cwd for the new tab (the popout group's project directory). */
  projectCwd: string;
  /** Project name, used to auto-name an agent's session on launch. May be empty
   *  (the detached window is inert to the projects store) — then session-rename
   *  is simply skipped. */
  projectName: string;
  /** Anchor position (viewport px) — the menu opens at this point and grows
   *  down/right, clamped back inside the viewport once measured. */
  anchor: { x: number; y: number };
  /** Called with the fully-resolved tab payload (minus the store-minted key)
   *  when the user picks an entry. The caller creates the tab. */
  onPick: (spec: Omit<TabEntry, "key">) => void;
  onClose: () => void;
  /** Open the manage-custom-agents dialog. Hosted by the parent (this menu
   *  unmounts on `onClose`, so it can't own the dialog itself). */
  onManageAgents: () => void;
  /** A remote project's machines (`agentMachines`, from the popout's streamed
   *  remote info): each agent row gets a ▾ to start on one. Unset → none. */
  machines?: AgentMachine[];
  /** The scope lives only on its host (`isHostPinned`, from the popout's
   *  streamed project): no row that starts a tab on this machine — the
   *  local-model, saved-runtime and API-key groups, the ☁ Cloud fly-out — is
   *  offered. */
  hostPinned?: boolean;
  /** The scope is a Local models only project (`services::agent_privacy`):
   *  only the local-model rows start an agent. Unset outside one. */
  localModelsOnly?: boolean;
  /** With `localModelsOnly`: the project also has Cut network on, so only the
   *  drivers verified with the network cut are offered. */
  cutNetwork?: boolean;
  /** A box popout: where a plain pick starts (`detachedNewTabTarget`: the active
   *  tab's member, else the whole box) — named in the menu's first line. `projectCwd`
   *  is then that target's folder; the kinds without a launch directory (monitor,
   *  disk usage, …) keep the box folder. Unset outside a box. */
  target?: NewTabTarget | null;
  /** The popout's one-time copy of its box and members (its stores are inert),
   *  what the "Start in…" fly-outs list. */
  boxSeed?: AddTabMenuSeed;
}

/**
 * The "+" add-tab menu, factored out of the main-window `TabBar` so the detached
 * popout (#42) can offer the same choices. It resolves each entry to a full tab
 * payload via `buildStaticTabSpec` (shared with `TabBar`) and hands it to
 * `onPick`; the caller decides how to create the tab (the main window calls
 * `addTab`; the popout streams an "add" edit to the main window).
 */
export function NewTabMenu({
  scope,
  projectCwd,
  projectName,
  anchor,
  onPick,
  onClose,
  onManageAgents,
  machines,
  hostPinned = false,
  localModelsOnly = false,
  cutNetwork = false,
  target,
  boxSeed,
}: Props) {
  const t = useT();

  // Experimental — off until ticked. This menu is the DETACHED
  // window's, and it is a separate React root: an entry added only to `TabBar`
  // exists in the main window and is silently missing from every popout.
  const webBrowser = useExperimental("web_browser");
  const browserHome = useSettingsStore((s) => s.settings?.browser_home_url);
  // The 3D project cloud is the root scope's own view (TabBar offers it there
  // only), so the root console's "+" carries it too. A popout's projects store
  // is inert and empty, which keeps it out of every popout's copy.
  const hasProjects = useProjectsStore((s) => s.projects.length > 0);
  const showProjects3d = scope === ROOT_SCOPE && hasProjects;

  // All the probe/registry/settings plumbing behind the entries is the shared
  // hook — one implementation with TabBar's "+" menu, so the two cannot drift.
  const {
    localModel,
    chooseLocalModel,
    localModelsOffHere,
    localModelOffInRoot,
    localDrivers,
    enabledAgents,
    vibeForLocalModel,
    compactAgentBins,
    customAgents,
    agentOrder,
    installedCustom,
    memberTable,
  } = useAddTabMenuData(scope, { seed: boxSeed });
  const remoteMachines = useRemoteAgentMachines(scope, machines, customAgents.map((agent) => agent.cmd), true);
  const fixedCwd = target && memberTable?.boxFolder ? memberTable.boxFolder : projectCwd;
  // This menu only exists while open, so the GPU gate probes for its lifetime
  // (a host-pinned scope has neither group, so it probes nothing).
  const localModelGpu = useLocalModelPlacement(localModel, !hostPinned);
  const keyableAgents = useKeyableAgents(!hostPinned);
  // The saved runtimes' groups, read for the menu's lifetime. A popout has no
  // Models view, so its groups carry no door into one.
  const runtimeGroups = useRuntimeModelGroups({
    scope,
    active: true,
    offered: runtimeModelsOffered(localModelsOnly),
    // A project that lives only on its host: only its host's runtimes, run there.
    hereOffered: !hostPinned,
    cwd: projectCwd,
    add: onPick,
    onClose,
    onManage: isDetachedWindow() ? null : undefined,
    // A popout has no host for the first-forward question or the Find dialog.
    hostRuntimes: !isDetachedWindow(),
    t,
  });

  // "+ agent" on a project with linked worktrees asks which one first (#23).
  // The popout cannot tell a remote project from a local one (it is inert to
  // the projects store), so the listing is the mirror side's — a local call.
  const worktreePicker = useAgentWorktreePicker({ projectCwd, projectName, enabled: true });
  const contextGate = useOllamaContextGate();
  const asking = worktreePicker.asking || contextGate.asking;

  // Outside-click / Escape dismissal and the viewport clamp are the shared
  // `ContextMenuPortal`'s — the same one TabBar's "+" menu and tab context menu
  // use, so the popout's copy can't drift from theirs. The one local rule: while
  // the worktree question is up, dismissal is suspended (`dismiss={!asking}`).
  // Its dialog is portaled outside the menu, so a click into it would otherwise
  // read as an outside click, unmount this menu, and take the pending answer
  // (and the tab) with it. The dialog owns Escape for that stretch.

  const pickStatic = (item: StaticMenuItem, location?: TabLocation) => {
    void worktreePicker.specFor(item).then((spec) => {
      if (spec) onPick(location ? { ...spec, location } : spec);
      onClose();
    });
  };

  // Cloud sessions clone a project's repository, so they are offered in a
  // project's menu only — not the root console's or a box's — and not on a
  // host-pinned one, whose cloud launch would start on this machine.
  const pickCloud =
    scope !== ROOT_SCOPE && !scope.startsWith(BOX_SCOPE_PREFIX) && !hostPinned
      ? (item: StaticMenuItem, launch: CloudLaunch) => {
          void worktreePicker.cloudSpecFor(item, launch).then((spec) => {
            if (spec) onPick(spec);
            onClose();
          });
        }
      : undefined;

  const pickFixed = (spec: Omit<TabEntry, "key">) => {
    onPick(spec);
    onClose();
  };

  /** "Start in…" and a plain Files pick in a box: `startIn.openInMember` with this
   *  menu's way of landing a tab (the popout streams it to the main window). */
  const openInMember = (kind: StartInKind, member: BoxMemberDir | null, item?: StaticMenuItem) => {
    if (!memberTable) return;
    openInMemberHelper({
      kind,
      member,
      item,
      table: memberTable,
      launchCwd: projectCwd,
      t,
      viaRow: pickStatic,
      add: pickFixed,
      addUnique: pickFixed,
    });
  };
  const startInFor = (kind: StartInKind, what: string, item?: StaticMenuItem) =>
    startInFlyout({ what, table: memberTable, open: (member) => openInMember(kind, member, item), t });

  // Mistral/vibe drives the local model through its own per-model VIBE_HOME.
  // The context question lives in this menu, so it is answered before the close.
  const pickOllamaModel = async (model: string) => {
    const go = await contextGate.passes(model);
    onClose();
    if (!go) return;
    try {
      onPick(await vibeLocalTabSpec(scope, model, projectCwd));
    } catch {
      /* ollama down / prep failed — don't create a broken tab */
    }
  };

  // Other agents drive the same model via `ollama launch` (or a direct fallback);
  // `lib/agents/localTabSpec` resolves the spawn line.
  const pickLocalLaunch = async (agentId: string, label: string, model: string) => {
    const go = await contextGate.passes(model);
    onClose();
    if (!go) return;
    try {
      onPick(await localLaunchTabSpec(scope, agentId, label, model, projectCwd));
    } catch {
      /* ollama launch unavailable / prep failed */
    }
  };

  // "<agent> (API)" rows, each under its agent's row. The popout cannot tell
  // a remote project from a local one (its projects store is inert), so they
  // carry no remote caution. A host-pinned scope (VM, remote-only) has no
  // local tree, so none start there.
  const apiRows = hostPinned
    ? []
    : apiKeyMenuEntries({
        keyable: keyableAgents,
        installedBuiltins: enabledAgents,
        remoteScope: false,
        pick: pickStatic,
        t,
      });

  return (
    <>
    {worktreePicker.dialogs}
    {contextGate.dialogs}
    <ContextMenuPortal
      x={anchor.x}
      y={anchor.y}
      onClose={onClose}
      className="tab-new-menu tab-add-menu"
      dismiss={!asking}
      // Same as the main bar's "+": stays under its button, scrolls when tall.
      keepBelow
    >
      <AddTabMenuList
        heading={memberTable && target ? targetHeading(target.member, memberTable, t) : undefined}
        groups={[
          ...(!cloudRowsOffered(localModelsOnly) ? [] : [{
            label: t("newTabMenu.groupAgents"),
            moreLabel: t("newTabMenu.moreAgents"),
            entries: withApiKeyRows(agentMenuEntries({
              installedBuiltins: enabledAgents,
              installedCmds: installedCustom,
              customAgents,
              agentOrder,
              pick: pickStatic,
              pickCloud,
              machines: remoteMachines,
              startIn: memberTable ? (what, item) => startInFor("agent", what, item) : undefined,
              onAddCustom: () => {
                onClose();
                onManageAgents();
              },
              t,
            }), apiRows),
            compactEntries: compactAgentMenuEntries(
              withApiKeyRows(agentMenuEntries({
                installedBuiltins: enabledAgents,
                installedCmds: installedCustom,
                customAgents,
                agentOrder,
                pick: pickStatic,
                pickCloud,
                machines: remoteMachines,
                startIn: memberTable ? (what, item) => startInFor("agent", what, item) : undefined,
                onAddCustom: () => {
                  onClose();
                  onManageAgents();
                },
                t,
              }), apiRows),
              compactAgentBins,
            ),
          }]),
          // The root console's Host session (`docs/context/agent_authority.md`):
          // an agent with the user's full rights, for work that is not any
          // project's — repairing the machine. Root scope only, never a default.
          ...(scope === ROOT_SCOPE && enabledAgents
            ? [{
                label: t("newTabMenu.groupHostSession"),
                entries: AGENT_ITEMS.filter((item) => enabledAgents.has(item.cmd)).map((item) => ({
                  key: `host:${item.cmd}`,
                  label: t("newTabMenu.hostSessionEntry", { label: item.label }),
                  dot: <WarningIcon />,
                  color: "var(--danger)",
                  onPick: () => {
                    const spec = buildStaticTabSpec(onOwnLogin(item), projectCwd, "", t);
                    pickFixed({
                      ...spec,
                      label: t("newTabMenu.hostSessionLabel", { label: item.label }),
                      // No `/rename`: the rename is typed blind and a fresh
                      // unfenced home may open on Claude's trust question.
                      initialInput: undefined,
                      hostSession: true,
                    });
                  },
                })),
              }]
            : []),
          ...(hostPinned
            ? []
            : [localModelMenuGroup({
                localModel,
                localModelOffInRoot,
                localDrivers,
                lockedProject: localModelsOnly,
                cutNetwork,
                vibeForLocalModel,
                gpu: localModelGpu,
                onChooseModel: chooseLocalModel,
                modelsOffHere: localModelsOffHere,
                onVibe: (model) => void pickOllamaModel(model),
                onLaunch: (id, label, model) => void pickLocalLaunch(id, label, model),
                t,
              })]),
          ...runtimeGroups,
          {
            label: t("newTabMenu.groupShell"),
            entries: SHELL_ITEMS.filter((i) => i.kind === "shell").map((item) => ({
              key: item.cmd || "shell",
              label: itemLabel(item, t),
              color: TAB_ACCENT[item.kind],
              onPick: () => pickStatic(item),
              ...startInFor("shell", itemLabel(item, t), item),
            })),
          },
          {
            label: t("newTabMenu.groupFiles"),
            entries: SHELL_ITEMS.filter((i) => isFileTabKind(i.kind)).map((item) => ({
              key: item.cmd,
              label: itemLabel(item, t),
              color: TAB_ACCENT[item.kind],
              disabled: !projectCwd,
              // In a box the plain row follows the target (a member's Files is
              // the project-files tab), as the main window's does.
              onPick: () => (target?.cwd ? openInMember("files", target.member) : pickStatic(item)),
              ...startInFor("files", itemLabel(item, t)),
            })),
          },
          // The same three `TabBar` offers, in the same order — this menu is the
          // ROOT CONSOLE's and every popout's, and System Monitor was missing
          // from both: a whole-machine view with nowhere to open it when no
          // project is on screen. Network Traffic joins it for the same reason;
          // without a project its remote half simply does not render, leaving
          // this machine's interfaces and sockets (see `NetworkTrafficPane`).
          {
            label: t("newTabMenu.groupMonitoring"),
            entries: [
              {
                key: "monitor",
                label: t("newTabMenu.itemSystemMonitor"),
                color: TAB_ACCENT.monitor,
                onPick: () =>
                  pickFixed({
                    label: t("newTabMenu.itemSystemMonitor"),
                    cmd: MONITOR_TAB_CMD,
                    cwd: fixedCwd,
                    kind: "monitor",
                  }),
              },
              {
                key: "diskusage",
                label: t("newTabMenu.itemDiskUsage"),
                dot: "◕",
                color: TAB_ACCENT.diskusage,
                onPick: () =>
                  pickFixed({
                    label: t("newTabMenu.itemDiskUsage"),
                    cmd: DISKUSAGE_TAB_CMD,
                    cwd: fixedCwd,
                    kind: "diskusage",
                  }),
              },
              {
                key: "network",
                label: t("newTabMenu.itemNetworkTraffic"),
                color: TAB_ACCENT.network,
                onPick: () =>
                  pickFixed({
                    label: t("newTabMenu.itemNetworkTraffic"),
                    cmd: NETWORK_TAB_CMD,
                    cwd: fixedCwd,
                    kind: "network",
                  }),
              },
            ],
          },
          ...(showProjects3d
            ? [{
                label: t("newTabMenu.groupWorkspace"),
                entries: [{
                  key: "blob",
                  label: t("newTabMenu.itemProjects3d"),
                  dot: "◍",
                  color: TAB_ACCENT.projects3d,
                  onPick: () =>
                    pickFixed({
                      label: t("newTabMenu.tabLabelProjects"),
                      cmd: BLOB_TAB_CMD,
                      cwd: fixedCwd,
                      kind: "projects3d",
                    }),
                }],
              }]
            : []),
          {
            label: t("printing.title"),
            entries: [{
              key: "printing",
              label: t("printing.title"),
              dot: "⎙",
              color: TAB_ACCENT.printing,
              onPick: () =>
                pickFixed({
                  label: t("printing.title"),
                  cmd: PRINTING_TAB_CMD,
                  cwd: fixedCwd,
                  kind: "printing",
                }),
            }],
          },
          // Offered at the root scope too, since the personal install scope
          // (`~/.claude/skills/`) gave it something to do there: the catalog is
          // machine state, and a skill can now be installed for every project
          // on this machine without one being open. It was hidden while a
          // project was the only possible destination.
          {
            label: t("skillsLibrary.title"),
            entries: [{
              key: "skillslibrary",
              label: t("skillsLibrary.title"),
              dot: "◧",
              color: TAB_ACCENT.skillslibrary,
              onPick: () =>
                pickFixed({
                  label: t("skillsLibrary.title"),
                  cmd: SKILLSLIBRARY_TAB_CMD,
                  cwd: fixedCwd,
                  kind: "skillslibrary",
                }),
            }],
          },
          // The scope's prompt chart — every draft, queued, scheduled and sent
          // agent prompt on one timeline, one column per agent tab. It was a
          // section of the side panel's Agents view; the columns want a tab.
          {
            label: t("promptChart.heading"),
            entries: [{
              key: "promptchart",
              label: t("promptChart.heading"),
              dot: "⧗",
              color: TAB_ACCENT.promptchart,
              onPick: () =>
                pickFixed({
                  label: t("promptChart.heading"),
                  cmd: PROMPTCHART_TAB_CMD,
                  cwd: fixedCwd,
                  kind: "promptchart",
                }),
            }],
          },
          ...(webBrowser
            ? [{
                label: t("newTabMenu.browser"),
                entries: [{
                  key: "browser",
                  label: t("newTabMenu.browser"),
                  dot: "◎",
                  color: TAB_ACCENT.browser,
                  onPick: () =>
                    pickFixed({
                      label: t("newTabMenu.browser"),
                      cmd: BROWSER_TAB_CMD,
                      cwd: fixedCwd,
                      kind: "browser",
                      url: browserHome || undefined,
                    }),
                }],
              }]
            : []),
        ]}
      />
    </ContextMenuPortal>
    </>
  );
}
