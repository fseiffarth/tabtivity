/** Which scopes and tabs the phone may reach: the gate every bridge handler
 * reads its project, box, root or assistant scope and its tabs through. */
import { invoke } from "@tauri-apps/api/core";
import { restoreProjectScope, useProjectsStore } from "../../../stores/projects";
import { BOX_SCOPE_PREFIX, boxScopeId, hydrateBoxScopeFromDisk, useBoxesStore } from "../../../stores/boxes";
import { ROOT_SCOPE, useTabsStore, type TabEntry } from "../../../stores/tabs";
import { ASSISTANT_SCOPE } from "../../../lib/assistant";
import { ensureAssistantScopeHydrated } from "../../../stores/assistantScope";
import { experimentalEnabled } from "../../../lib/experimental";
import { ensureRootScopeHydrated, useRootOverlayStore } from "../../../stores/rootOverlay";
import { useSettingsStore } from "../../../stores/settings";
import { phoneCreateVerdict, phoneListsTab, phoneProjectFolder } from "../../../lib/projectTabHost";
import type { ProjectEntry } from "../../../types";
import { BRAND, MOBILE_ACCESS_KEY, MOBILE_HOST_KEY } from "../../../lib/brand";
import type { CreateRequest } from "./protocol";

/** The one gate every bridge handler applies before it touches a project: the
 * per-project Mobile switch is on. Every project type has one and nothing else
 * narrows it (`docs/mobile_every_project_type_plan.md`); what the phone can
 * reach INSIDE a remote, container or VM project is the tabs' business
 * (`phoneTabs`, `create`). */
function mobileProject(projectId: string | undefined) {
  if (!projectId) return undefined;
  const project = useProjectsStore.getState().projects.find((entry) => entry.id === projectId);
  return project?.[MOBILE_ACCESS_KEY] ? project : undefined;
}

/** The scope's tabs the phone can list: all of a local project's, box's,
 * root's, assistant's and remote project's (a host tab too: the sidecar
 * attaches to it over the desktop's SSH master), and of a container or VM
 * project only those with a local tmux session (`lib/projectTabHost`
 * `phoneListsTab`). EVERY per-tab handler of this bridge reads its tabs
 * through here, so a tab the phone cannot list is `tab_not_found` to all of
 * them, as the sidecar's catalog does not list it. Create and reopen keep
 * `phoneReachesTab`: a phone tab always starts on this machine. */
export function phoneTabs(scopeId: string): TabEntry[] {
  const project = useProjectsStore.getState().projects.find((entry) => entry.id === scopeId);
  return (useTabsStore.getState().tabsByScope[scopeId] ?? []).filter((tab) => phoneListsTab(project, tab, scopeId));
}

/** A scope the phone may reach, in the four facts a handler needs of it. A
 * project with its Mobile switch on, or — #31aa — a box with its own: the
 * sidecar hands the desktop a `box:<id>` scope id as the "project id", and
 * that is the tab store's key for the box's tabs exactly as a project id is
 * for a project's, so the same handlers serve both once the identity, the
 * home directory and the export target come from here rather than from a
 * `ProjectEntry`. The box's switch is the one consent consulted: its tabs run
 * locally whatever its members are, and a member's own switch stays about the
 * member's own tabs. */
export interface MobileScope {
  /** The tab store's scope key: the project id, or `box:<id>`. */
  id: string;
  name: string;
  /** Where a new tab starts and the inbox lives: the project or box folder. */
  cwd: string;
  /** The project.json a persist exports to; "" for a box, whose layout lives
   *  in the state dir only (the tab store's own rule for box scopes). */
  localFile: string;
  /** The project behind a project scope. */
  project?: ProjectEntry;
}

/** The one thing the root gate needs that no store holds: whether a root agent
 * started now would run fenced (`root_mcp_status`'s `review_enforced`). Read
 * when the bridge mounts and again, in the background, each time the gate is
 * asked — `mobileScope` is synchronous, so it answers from the last reading
 * and stays closed until there has been one. */
const rootFacts = { reviewEnforced: false };

export function refreshRootFacts(): void {
  void invoke<{ review_enforced?: boolean }>("root_mcp_status")
    .then((status) => { rootFacts.reviewEnforced = status.review_enforced === true; })
    .catch(() => { rootFacts.reviewEnforced = false; });
}

/** The root console as a phone scope (`docs/context/root_console.md`, "On the
 * phone"). The sidecar's `discovery::root_open` is the perimeter; this is the
 * desktop-side repeat of the same rule, because the bridge is reachable without
 * going through it: the switch is on, and either root agents carry no MCP tools
 * or every write of theirs is staged behind a fence they cannot walk around. */
function mobileRootScope(): MobileScope | undefined {
  const settings = useSettingsStore.getState().settings;
  if (settings?.[MOBILE_HOST_KEY]?.root_access !== true) return undefined;
  refreshRootFacts();
  if (settings.root_mcp !== false) {
    const level = settings.root_mcp_review;
    if (level === "destructive" || level === "off" || !rootFacts.reviewEnforced) return undefined;
  }
  const cwd = useProjectsStore.getState().rootDir;
  if (!cwd) return undefined;
  return { id: ROOT_SCOPE, name: "Root", cwd, localFile: "" };
}

/** Whether the chat assistant is the phone's right now: the experimental flag
 * and the Mobile host's `assistant_access` not switched off (unset is on).
 * The desktop-side repeat of the sidecar's `discovery::assistant_open`, which
 * is the perimeter; `Settings::assistant_phone_open` is the same rule on the
 * typed settings. */
export function assistantPhoneOpen(): boolean {
  const settings = useSettingsStore.getState().settings;
  return experimentalEnabled(settings, "assistant") && settings?.[MOBILE_HOST_KEY]?.assistant_access !== false;
}

/** The chat assistant as a phone scope (`docs/done/assistant_plan.md`, decision 12).
 * No project and no folder the phone may use: `cwd` is empty on purpose, so
 * the project-shaped paths that need one (a shell, an inbox, a worktree)
 * answer `project_ineligible` for it, and `create` takes its own branch. */
function mobileAssistantScope(): MobileScope | undefined {
  if (!assistantPhoneOpen()) return undefined;
  return { id: ASSISTANT_SCOPE, name: BRAND.assistant, cwd: "", localFile: "" };
}

export function mobileScope(id: string | undefined): MobileScope | undefined {
  if (!id) return undefined;
  if (id === ROOT_SCOPE) return mobileRootScope();
  if (id === ASSISTANT_SCOPE) return mobileAssistantScope();
  if (id.startsWith(BOX_SCOPE_PREFIX)) {
    const box = useBoxesStore.getState().boxes.find((entry) => boxScopeId(entry.id) === id);
    // A box never opened has no folder yet; the switch resolves one on enable,
    // so this only refuses a bit hand-edited onto a folder-less record.
    if (!box?.[MOBILE_ACCESS_KEY] || !box.folder) return undefined;
    return { id, name: box.name, cwd: box.folder, localFile: "" };
  }
  const project = mobileProject(id);
  if (!project) return undefined;
  // The folder the sidecar uses (`discovery::mobile_root`): a remote project's
  // local mirror, none for a VM without one.
  return { id: project.id, name: project.name, cwd: phoneProjectFolder(project), localFile: project.local_file, project };
}

/** Every scope the phone may reach right now: root behind its gate, the
 * opted-in projects, then the opted-in boxes. Walked from the lists rather
 * than the tab store's scope keys so that each switch and the trust tiers gate
 * its entry: a scope key is not a permission. */
export function allMobileScopes(): MobileScope[] {
  const projects = useProjectsStore.getState().projects.flatMap((entry) => mobileScope(entry.id) ?? []);
  const boxes = useBoxesStore.getState().boxes.flatMap((entry) => mobileScope(boxScopeId(entry.id)) ?? []);
  const root = mobileScope(ROOT_SCOPE);
  const assistant = mobileScope(ASSISTANT_SCOPE);
  return [...(root ? [root] : []), ...(assistant ? [assistant] : []), ...projects, ...boxes];
}

/** Load a scope's saved tabs when the desktop has not opened it this session.
 * A box is read here only because a request names it (close, colour, reorder,
 * a create), never in the background: hydrating a scope mounts its tabs and
 * spawns every saved terminal. The box's own restore reads (member roots kept),
 * so the phone's read cannot beat it with a plainer one. A failed read leaves
 * the scope unhydrated; a caller that must not go on without it hydrates the
 * box itself (`create`). */
export async function restoreScope(scope: MobileScope): Promise<void> {
  if (scope.project) await restoreProjectScope(scope.project).catch(() => {});
  else if (scope.id === ROOT_SCOPE) await ensureRootScopeHydrated();
  else if (scope.id === ASSISTANT_SCOPE) await ensureAssistantScopeHydrated();
  else if (scope.id.startsWith(BOX_SCOPE_PREFIX)) await hydrateBoxScopeFromDisk(scope.id).catch(() => false);
}

/** Whether the phone may start a tab of `kind` in the scope: the project's
 * verdict (`lib/projectTabHost.phoneCreateVerdict`) against the kind. */
export function phoneMayCreate(scope: MobileScope, kind: CreateRequest["kind"]): boolean {
  const verdict = phoneCreateVerdict(scope.project);
  return verdict === "all" || (verdict === "agents" && kind === "agent");
}

/** Make `scope` the one the desktop shows: a project is activated, a box is
 * opened (which restores its members' tabs box-locally and enters its scope,
 * exactly as the switcher's box pill does). Root is never switched to — its
 * console is raised over whatever is open, which is what gives its panes a
 * terminal. */
export async function enterScope(scope: MobileScope): Promise<void> {
  // Like root, the assistant is never switched to; its chats are restored and
  // their panes are the assistant layer's.
  if (scope.id === ASSISTANT_SCOPE) {
    await ensureAssistantScopeHydrated();
    return;
  }
  if (scope.id === ROOT_SCOPE) {
    await ensureRootScopeHydrated();
    useRootOverlayStore.getState().show();
  } else if (scope.project) await useProjectsStore.getState().activateProject(scope.project.id);
  else await useBoxesStore.getState().openBox(scope.id.slice(BOX_SCOPE_PREFIX.length));
}

export function scheduleTargetTab(projectId: string, tmuxSession: string) {
  return phoneTabs(projectId).find((entry) =>
    (entry.kind === "agent" || entry.kind === "local_agent")
      && (entry.tmuxSession === tmuxSession || entry.tmuxAttach === tmuxSession),
  );
}

/** The tab one mobile request names, of any kind the phone lists — the close
 * route serves shell tabs as well as agent ones, so the agent-only lookup above
 * would refuse half the rows. The tmux name is the identity either way: it is
 * what the catalog published this tab from. */
export function mobileTargetTab(scope: string, tmuxSession: string) {
  return phoneTabs(scope).find((entry) =>
    entry.tmuxSession === tmuxSession || entry.tmuxAttach === tmuxSession,
  );
}
