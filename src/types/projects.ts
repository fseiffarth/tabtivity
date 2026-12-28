import { MOBILE_ACCESS_KEY, MOBILE_DEVICES_KEY } from "../lib/brand";
import type { GitPushMcpPolicy } from "./gitPush";
import type { ComputeHost, HpcInfo, RemoteSpec } from "./remote";
import type { SandboxSpec, VmSpec } from "./isolation";

/** The git bar's Release dialog state (`git_release_preview`). */
export interface GitReleasePreview {
  suggested: string;
  /** The manifest the version came from; null when counted up from the latest tag. */
  source: string | null;
  branch: string | null;
  head: string | null;
  subject: string | null;
  url: string | null;
  /** Why a release cannot go out right now (push first, tag exists, …). */
  problem: string | null;
  category: string | null;
}

/** A project's agent privacy (`services::agent_privacy`): Local models only
 *  keeps every cloud model from reading it; Cut network is stored for the day
 *  the backend can enforce it. Unknown fields round-trip. */
export interface AgentPrivacy {
  local_models_only?: boolean;
  cut_network?: boolean;
}

/** A Tabtivity MCP lane a project can switch off (`project_lanes::LANES`). */
export type ProjectMcpLane = "cockpit" | "help" | "schedule" | "git" | "markup" | "print" | "tabs";

export interface ProjectEntry {
  agent_privacy?: AgentPrivacy;
  schedule_mcp?: "off" | "propose" | "apply";
  /** Tab messaging's idle wake (`commands::tabs_mcp`): a tab with new unread
   *  messages gets the host's fixed notice queued once it is idle. Absent = off. */
  tab_messages_wake?: boolean;
  /** Helper subagents an agent tab asks for start without the approval card
   *  (`commands::tabs_mcp`, `tab_helpers_auto`). Absent = off. */
  tab_helpers_auto?: boolean;
  git_push_mcp?: GitPushMcpPolicy;
  /** The Tabtivity MCP lanes this project's agent tabs are not handed
   *  (`services::project_lanes`); absent or empty = every lane on. */
  mcp_off?: ProjectMcpLane[];
  id: string;
  name: string;
  /** "current" | "active" | "inactive" */
  status: string;
  position: number;
  local_file: string;
  directory?: string;
  description?: string;
  remote?: RemoteSpec;
  /** Extra "worker" machines this project runs experiments on
   *  (`docs/multi_host_remote_plan.md`). One-way, read-only; the primary is
   *  `remote`. Mirrored from project.json into the pill list. */
  compute_hosts?: ComputeHost[];
  /** Docker sandbox config; when `enabled`, agent tabs run in a container. */
  sandbox?: SandboxSpec;
  /** Project-VM config (`docs/vm_projects_plan.md`): present iff this project
   *  lives inside a locally booted VM (its `remote` then points at the VM's
   *  forwarded loopback port). Mutually exclusive with `sandbox`. */
  vm?: VmSpec;
  /** The interpreter the code viewer's Run/Debug buttons use (#87). Absent =
   *  auto-detect, which is right for almost every project; pinning it is for the
   *  environments auto-detect cannot see (a conda env, a Poetry venv outside the
   *  tree, a second venv). Set from the pill's "Python interpreter…" dialog. */
  python_interpreter?: string;
  /** Per-project override of the global "Claude remote control" setting
   *  (O#59). `true`/`false` force it on/off for this project's Claude agent
   *  tabs; absent inherits the global setting (`settings.agent_remote_control`,
   *  default ON). Set from the pill's "Remote control" menu item. */
  remote_control?: boolean;
  /** Round-trip only: the per-project fence override of older versions. The
   *  fence is the only mode now and this is never read. */
  agent_fence?: boolean;
  /** Which machine shells launched from this project run on — the persisted
   *  `RunHostPicker` choice (a `TabLocation`: "local" | "remote" | "host:<id>").
   *  Seeds the live `useRunHostPrefStore` on load so the choice survives a
   *  relaunch. Mirrored from project.json's `run_host` into the entry's flattened
   *  `extra`. Absent = the shell default (the primary). */
  run_host?: string;
  /** The HPC workspace this project's tree lives in + its home anchor
   *  (`docs/hpc_workspace_plan.md`). Mirrored from project.json's `hpc`. Absent
   *  for every project that isn't in a workspace. */
  hpc?: HpcInfo;
  /** Per-project git-hosting profile URL that overrides the global one. Mirrored
   *  from project.json into the pill list; the matching token lives in the OS
   *  keyring, never here. See `GitHostingInfo`. */
  git_profile_url?: string;
  /** Hosting provider this project was published to, recorded at publish time.
   *  Absent until published to a remote. */
  git_provider?: GitProvider;
  /** Provider sniffed from the local `origin` host at load time (host-only, no
   *  network). Decorates the pill badge for repos pushed to a host outside
   *  Tabtivity's Publish flow. Transient — never persisted to projects.json. */
  detected_provider?: GitProvider;
  /** Raw `origin` remote URL sniffed alongside `detected_provider`. Shown as the
   *  git address in the project hover. Transient — never persisted. */
  git_origin_url?: string;
  /** User-assigned category tags. Group/color the project in the cloud + pills;
   *  set via the pill / blob-node right-click menu. Stored in the entry's
   *  flattened `extra` (mirrored into project.json). */
  categories?: string[];
  /** Explicit trusted-state opt-in for phone/tablet terminal access. */
  [MOBILE_ACCESS_KEY]?: boolean;
  /** The paired phones that access reaches (device ids); absent = every phone. */
  [MOBILE_DEVICES_KEY]?: string[];
  [key: string]: unknown;
}

/** A row in the Settings "Archived projects" list (from `list_archived_projects`).
 *  Archived projects live under `~/tabtivity/archive/<id>/` until restored or
 *  permanently cleared. */
export interface ArchivedProject {
  id: string;
  name: string;
  /** ISO timestamp the project was archived (stamped at delete time). */
  archived_at: string;
  /** True for remote (SSH) projects — their host tree was never touched. */
  remote: boolean;
  /** Past the backend's keep period (30 days): `ArchiveDueDialog` asks about it. */
  due: boolean;
}

/** One local mirror branch carrying commits the host baseline lacks. */
export interface UnsyncedBranch {
  name: string;
  count: number;
}

/** Whether permanently deleting an archived remote project would discard
 * local-only mirror history. Computed offline from the archived files. */
export interface UnsyncedReport {
  /** Commits on the mirror's local branches not present on the host baseline. */
  total: number;
  branches: UnsyncedBranch[];
  /** False when there was no host baseline to compare against (the count is then
   * every local commit and should read as "could not verify"). */
  verified: boolean;
}

/** What `project_delete_preview` says deleting for good would remove. */
export interface ProjectDeletePreview {
  bytes: number;
  /** The size walk stopped early: at least `bytes`. */
  partial: boolean;
  folders: string[];
  unsynced: UnsyncedReport;
}

/** Supported git-hosting providers for publishing a project's repo. */
export type GitProvider = "github" | "gitlab";

/**
 * Which side a work-remote project publishes from. Not "where the files are":
 * the provider login (`gh auth login`, the tokens in Settings → Git Hosting) is
 * *this* machine's, and a work remote is typically a cluster login node with no
 * provider CLI and no GitHub credentials — while the lockstep mirror is a full
 * local repo holding the same commits. Hence `"local"` is the default;
 * `"remote"` is the opt-in for a host that does have its own `gh`/`glab` login.
 * Ignored for a local project, which has only one side.
 */
export type PublishFrom = "local" | "remote";

/**
 * Per-project git-hosting config as returned by `get_project_git_hosting`. The
 * token is never sent to the renderer — only whether one is stored — and the
 * global values are surfaced so the editor can show what is inherited by default.
 */
export interface GitHostingInfo {
  /** Per-project profile URL override, if set (else inherits `global_profile_url`). */
  profile_url: string | null;
  /** Whether a per-project token is stored in the keyring. */
  has_token: boolean;
  /** Global fallback profile URL (from settings), shown as the inherited default. */
  global_profile_url: string | null;
  /** Whether a global token exists to fall back on. */
  has_global_token: boolean;
}

/**
 * A directed relation between two members of a box ("a change in `source` may
 * influence `target`"). Mirrors the Rust `BoxRelation` (#41 Phase 2: stored).
 */
export interface BoxRelation {
  source: string;
  target: string;
  kind?: string;
  hint?: string;
}

/**
 * A project box — meta-project grouping (#13 + #41). Mirrors the Rust
 * `ProjectBox` (serde-synced snake_case fields), persisted in `boxes.json`.
 */
export interface ProjectBox {
  id: string;
  name: string;
  member_ids: string[];
  position: number;
  /** The backend's revision of this box: carried back on `save_boxes`, which
   * refuses a box that moved on since it was loaded (headless owner plan, H1). */
  rev?: number;
  /** Absolute box-folder path; filled lazily on first open (#41 Phase 2). */
  folder?: string;
  /** Directed inter-project relations (#41 Phase 2 stored, Phase 4 surfaced). */
  relations?: BoxRelation[];
  /** Tabtivity Mobile reach (#31aa): the box's `box:<id>` scope is listed on a
   *  paired phone. Off/absent by default, like a project's switch. */
  [MOBILE_ACCESS_KEY]?: boolean;
  /** The paired phones the box reaches (device ids); absent = every phone. */
  [MOBILE_DEVICES_KEY]?: string[];
  /** User-picked colour (`#rrggbb`); absent = hashed from the id
   *  (`lib/theme/boxColor`). Rides the Rust struct's flattened `extra`. */
  color?: string;
  /** The box has no pill of its own on the header row — only a row in the
   *  scope chip's list. Absent = shown. Rides `extra` too. */
  hide_pill?: boolean;
}

/**
 * Sanitize a box name into a folder segment. Mirrors the backend
 * `commands::projects::sanitize_name` so the frontend can preview the box-folder
 * path consistently.
 */
export function boxFolderName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function resolveProjectDirectory(project: ProjectEntry | null | undefined): string {
  if (!project) return "";
  if (project.directory) return project.directory;
  const match = /^(.*)[/\\]project\.json$/i.exec(project.local_file);
  return match?.[1] ?? "";
}

/**
 * The paired local working-copy ("mirror") path for a remote project, read from
 * the flattened `extra["mirror"]` field mirrored onto the entry. Returns null
 * when unset (legacy remote projects created before the mirror was persisted).
 */
export function resolveLocalMirror(project: ProjectEntry | null | undefined): string | null {
  const mirror = project?.mirror;
  return typeof mirror === "string" && mirror.trim() ? mirror : null;
}
