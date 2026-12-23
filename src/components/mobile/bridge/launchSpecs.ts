/** Parts of the phone's create that mint no opaque id: the teleport worktree,
 * the login rows, and the tab for a saved runtime. */
import { invoke } from "@tauri-apps/api/core";
import { ROOT_SCOPE, type TabEntry } from "../../../stores/tabs";
import { localLaunchTabSpec, vibeLocalTabSpec } from "../../../lib/agents/localTabSpec";
import { worktreeName, type GitWorktree } from "../../../lib/agents/agentWorktrees";
import { useT } from "../../../lib/i18n";
import { readRuntimeGroup, runtimeTarget, savedRuntimeList } from "../localRuntimeChoices";
import { kindLabelKey } from "../../../lib/agents/localRuntimes";
import { VIBE_DRIVER_ID } from "../../../lib/agents/runtimeOpen";
import { isLocalModelsOnly, runtimeModelsOffered } from "../../../lib/projects/localModelsOnly";
import type { AgentLoginRow, DesktopResponse } from "./protocol";
import type { MobileScope } from "./scope";

/** The linked worktree a cloud session is teleported into, named after the
 * session so a retried request (or a second teleport of it) finds the one it
 * made. Checked out detached at the project's HEAD: teleport switches it to
 * the session's branch, and no placeholder branch is left behind. */
export async function teleportWorktree(projectDir: string, session: string): Promise<GitWorktree> {
  const name = `teleport-${session.replace(/^session_/, "").slice(0, 24)}`;
  const list = (await invoke<GitWorktree[]>("git_worktree_list", { projectDir, site: "mirror" })) ?? [];
  const known = list.find((wt) => !wt.is_main && worktreeName(wt.path) === name);
  if (known) return known;
  await invoke<string>("git_worktree_add", { projectDir, site: "mirror", path: name, branch: "HEAD", newBranch: false, startPoint: null });
  const made = ((await invoke<GitWorktree[]>("git_worktree_list", { projectDir, site: "mirror" })) ?? [])
    .find((wt) => !wt.is_main && worktreeName(wt.path) === name);
  if (!made) throw new Error("The worktree was not created");
  return made;
}

/** `agent_logins` by login id. A login store that cannot be read leaves the
 * states unknown, never the lists — or the ＋ sheet's whole answer — empty. */
export async function agentLoginRows(): Promise<Map<string, AgentLoginRow>> {
  const logins = await invoke<AgentLoginRow[] | null>("agent_logins").catch(() => null);
  return new Map((Array.isArray(logins) ? logins : []).map((row) => [row.id, row]));
}

/**
 * The tab a phone's start on a saved runtime besides Ollama is: the runtime
 * must still be saved (`runtime_not_found` otherwise), the project must take
 * another runtime (`runtime_locked`: a Local models only project does not),
 * and the agent must be one of the group's that can start. The tab is the
 * desktop's own (`localLaunchTabSpec` / `vibeLocalTabSpec` with the runtime
 * object): it loads the model first when it is known not to be in memory,
 * and the backend gates the launch again at the spawn. Never the root
 * console, whose agent tabs the phone could not attach to.
 */
export async function runtimeTabSpec(
  scope: MobileScope,
  runtimeId: string,
  agentId: string | undefined,
  cwd: string,
  t: ReturnType<typeof useT>,
): Promise<{ spec: Omit<TabEntry, "key"> } | { error: DesktopResponse }> {
  const refuse = (code: string, message: string) => ({ error: { status: "error" as const, code, message } });
  if (scope.id === ROOT_SCOPE) return refuse("unknown_agent", "Local model agent is unavailable");
  const info = (await savedRuntimeList()).find((row) => row.id === runtimeId);
  if (!info) return refuse("runtime_not_found", "That runtime is not saved on the desktop");
  if (!runtimeModelsOffered(isLocalModelsOnly(scope.project))) {
    return refuse("runtime_locked", "A Local models only project takes no other runtime");
  }
  const group = await readRuntimeGroup(info, scope.project);
  const choice = group?.agents.find((entry) => entry.id === agentId && !entry.why);
  if (!group || !choice) return refuse("unknown_agent", "Local model agent is unavailable");
  const kindKey = kindLabelKey(info.kind);
  const target = runtimeTarget(group, info.label || (kindKey ? t(kindKey) : ""));
  try {
    const spec = choice.driver === VIBE_DRIVER_ID
      ? await vibeLocalTabSpec(scope.id, group.model, cwd, target)
      : await localLaunchTabSpec(scope.id, choice.driver, choice.label, group.model, cwd, target);
    return { spec };
  } catch {
    // The backend's refusal is its own words; the phone gets the fixed code.
    return refuse("launch_failed", "The desktop could not open that tab");
  }
}
