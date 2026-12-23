import { noteProjectLabels } from "../offline/labels";
import { ACTIVATE_TIMEOUT, ApiError, api } from "./core";
import type { AgentRow, CreateVerdict, GitDot, ProjectRow, TabRow } from "./rows";

/** The project folder's checkout: its branch, or the short sha it is detached
 * at, and that branch's upstream as of the last fetch. */
export interface GitHead { branch?: string; short?: string; upstream?: string; ahead: number; behind: number }
/** One worktree of the project's repo. `id` is the ＋ sheet's id for the same
 * worktree ("" when none can be minted); `label` is its folder's leaf name, ""
 * for the current one (the project folder), which the phone names by the
 * project. `git` means something only when `checked`. */
export interface GitWorktreeView { id: string; label: string; branch?: string; short?: string; main: boolean; current: boolean; locked: boolean; missing: boolean; git?: GitDot; checked: boolean; tabs: number }
/** A local branch; `worktree` labels the other worktree that has it checked out. */
export interface GitBranchView { name: string; current: boolean; upstream?: string; ahead: number; behind: number; worktree?: string }
/** `GET /api/v1/projects/{id}/git`. Capped lists; each `*_total` is the full count. */
export interface GitOverview {
  repo: boolean;
  head?: GitHead;
  worktrees: GitWorktreeView[];
  worktrees_total: number;
  branches: GitBranchView[];
  branches_total: number;
  remote_branches: string[];
  remote_total: number;
  /** git could not read the project (no git, a refused or damaged repo): no reading, unlike `repo: false`. Missing from an older desktop. */
  unreadable?: boolean;
}

/** The project's git overview, read by the phone host itself (window open or
 * not). A host older than the route answers a bodiless 404 — `{ outdated: true }`. */
export async function getGitOverview(projectId: string, signal?: AbortSignal): Promise<GitOverview | { outdated: true }> {
  try {
    return await api<GitOverview>(`/api/v1/projects/${encodeURIComponent(projectId)}/git`, { signal });
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404 && reason.code === "request_failed") return { outdated: true };
    throw reason;
  }
}
/** A project's tab messages and file claims, read-only (`protocol::MobileBoard`):
 * tabs are this phone's public tab ids (null: a tab it does not see), texts
 * are already masked by the host. The round counter and Stop are the
 * desktop's. */
export interface BoardTab { id: string; label: string }
export interface BoardEvent { event: string; tab: string | null; paths?: string[]; status?: string }
export interface BoardMessage {
  id: string;
  kind: "tab" | "user" | "host";
  from: string | null;
  to: string | null;
  board: boolean;
  atMs: number;
  replyTo: string | null;
  text: string;
  event?: BoardEvent;
  readBy: string[];
  read: boolean;
}
export interface BoardClaim { tab: string; paths: string[]; note?: string; atMs: number }
export interface MobileBoard {
  on: boolean;
  available: boolean;
  tabs: BoardTab[];
  messages: BoardMessage[];
  claims: BoardClaim[];
}

/** The project's Board, read by the phone host from the project's mailbox file
 * (window open or not). A host older than the route answers a bodiless 404 —
 * `{ outdated: true }`. */
export async function getBoard(projectId: string, signal?: AbortSignal): Promise<MobileBoard | { outdated: true }> {
  try {
    return await api<MobileBoard>(`/api/v1/projects/${encodeURIComponent(projectId)}/board`, { signal });
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404 && reason.code === "request_failed") return { outdated: true };
    throw reason;
  }
}

/** One file of the Diverged list. `id` names it to the routes below; `path`
 * is display text. */
export interface DivergedRow {
  id: string;
  path: string;
  /** `amber`: both sides have a say. `localnew`: only the local copy exists. */
  state: "amber" | "localnew";
  host_mtime?: number;
  local_mtime?: number;
  host_diverged: boolean;
  local_diverged: boolean;
  host_checked: boolean;
}
/** `total`: what this phone may see, `rows` or not. `hidden`: files named as
 * the library hides them, only counted. `connected`: the desktop reached the
 * host. `writes`: the actions answer. */
export interface DivergedList { rows: DivergedRow[]; total: number; hidden: number; connected: boolean; writes: boolean }
export type SyncDirection = "pull" | "push";
export type SyncOp = SyncDirection | "delete_host" | "delete_local" | "forget";
/** What a transfer would do. `destructive`: the files that would lose changes,
 * a capped list of `destructive_total`. `exact` false: the receiving side could
 * not be inspected, so what it would lose is unknown, not nothing. */
export interface SyncPreview { files: number; bytes: number; overwrites: number; destructive: string[]; destructive_total: number; conflicts: number; tracked: number; exact: boolean }
export interface SyncOutcome { done: number; failed: number; skipped: number }

/** A list reads every tracked file's state on the host through the desktop. */
const DIVERGED_READ_TIMEOUT = 20_000;
/** Past the sidecar's own deadline for each (`DesktopRequest::response_timeout`). */
const SYNC_PREVIEW_TIMEOUT = 35_000;
const SYNC_RESOLVE_TIMEOUT = 130_000;

/** `GET /api/v1/projects/{id}/diverged` — the desktop must be open. */
export function getDiverged(projectId: string, signal?: AbortSignal): Promise<DivergedList> {
  return api<DivergedList>(`/api/v1/projects/${encodeURIComponent(projectId)}/diverged`, { signal }, DIVERGED_READ_TIMEOUT);
}
/** `POST …/diverged/preview` — what this act would do to these files. `token`
 * is the preview's receipt: every act but forgetting must echo it to `resolve`
 * within ten minutes, over exactly these files, or it is refused
 * (`preview_required`, `preview_stale`). For a deletion `preview` only lists
 * the files it would remove. */
export async function previewDiverged(projectId: string, op: Exclude<SyncOp, "forget">, files: string[]): Promise<{ preview: SyncPreview; token: string }> {
  const { preview, token } = await api<{ preview: SyncPreview; token?: string }>(`/api/v1/projects/${encodeURIComponent(projectId)}/diverged/preview`, { method: "POST", body: JSON.stringify({ op, files }) }, SYNC_PREVIEW_TIMEOUT);
  // A desktop older than the token answers without one; the resolve would be
  // refused, so say so now rather than after the confirmation.
  if (!token) throw new ApiError(409, "preview_required");
  return { preview, token };
}
/** `POST …/diverged/resolve` — never sent twice: a timeout is an unknown outcome.
 * `token`: the preview's, for every op but `forget`. */
export function resolveDiverged(projectId: string, op: SyncOp, files: string[], token?: string): Promise<SyncOutcome> {
  return api<SyncOutcome>(`/api/v1/projects/${encodeURIComponent(projectId)}/diverged/resolve`, { method: "POST", body: JSON.stringify(token ? { op, files, token } : { op, files }) }, SYNC_RESOLVE_TIMEOUT);
}
/** `GET …/diverged/diff?file=` — the local copy against the host's. */
export function getDivergedDiff(projectId: string, file: string): Promise<{ diff: string; cut: boolean }> {
  return api<{ diff: string; cut: boolean }>(`/api/v1/projects/${encodeURIComponent(projectId)}/diverged/diff?file=${encodeURIComponent(file)}`, undefined, SYNC_PREVIEW_TIMEOUT);
}

/** One agent tab in the cross-project activity list: an ordinary tab row plus
 * the project it lives in, because that list is flat and a tab label on its own
 * does not say where the session is. */
export interface ActivityTab extends TabRow { project_id: string; project_label: string }
/** `ai_off`: the desktop's AI switch is off (absent from an older desktop). */
export interface ActivityList { tabs: ActivityTab[]; desktop_available: boolean; ai_off?: boolean }

/** `GET /api/v1/activity` — every agent tab the desktop reports as working,
 * waiting on a decision, or done, across every project this phone may reach.
 * The desktop classifies; with none open the list is empty rather than wrong. */
export function getActivity(signal?: AbortSignal): Promise<ActivityList> {
  return api<ActivityList>("/api/v1/activity", { signal });
}

/** How often a screen that lists a project's tabs reads `getProjectDetail`
 * again while the page is visible: the project screen's cards, and the tabs
 * rail beside a tablet's chat (`ChatTabsRail`) at the same cadence. */
export const PROJECT_DETAIL_POLL = 5_000;

/** `GET /api/v1/projects/{id}` — the project's row, tabs, agents and file sides. */
export function getProjectDetail(projectId: string, signal?: AbortSignal): Promise<ProjectDetail> {
  return api<ProjectDetail>(`/api/v1/projects/${encodeURIComponent(projectId)}`, signal ? { signal } : undefined).then((detail) => {
    // The offline list's project names (`offline/labels.ts`).
    if (detail?.project) noteProjectLabels(detail.project, detail.tabs ?? []);
    return detail;
  });
}
/** `POST /api/v1/projects/{id}/activate`: open the scope on the desktop and,
 * naming `tabId`, start or wrap that tab ([`ACTIVATE_TIMEOUT`]). */
export function activateScope<T = unknown>(projectId: string, tabId?: string): Promise<T> {
  const tab = tabId ? `?tab=${encodeURIComponent(tabId)}` : "";
  return api<T>(`/api/v1/projects/${encodeURIComponent(projectId)}/activate${tab}`, { method: "POST" }, ACTIVATE_TIMEOUT);
}
/** An agent tab closed in the project this desktop session, newest first — an
 * opaque id and its label, reopened by `reopenTab`. */
export interface ClosedTabRow { id: string; label: string; agent: string; closed_at: number }
/** One of the project's archived tabs (the desktop's tab archive): its opaque
 * id, label, kind (`agent`, `shell` or `other` — a viewer, a Files tab), the
 * agent CLI for an agent tab, and when it was archived. Restored by
 * `restoreArchivedTab`. */
export interface ArchivedTabRow { id: string; label: string; kind: "agent" | "shell" | "other"; agent: string; archived_at: number }
/** `files`: whether the read-only file browser answers for this project
 * (the desktop's switch is on, and it is a project, not a box or root). */
export interface ProjectDetail {
  project: ProjectRow; tabs: TabRow[]; desktop_available: boolean; agents: AgentRow[]; closed?: ClosedTabRow[]; archived?: ArchivedTabRow[]; files?: boolean;
  /** Whether the file browser also has a remote side: a remote project's tree
   * on its host, read over the desktop's connection (`?on=host`). Absent (an
   * older desktop) is none. */
  host_files?: boolean;
  /** The desktop's "Project files on the phone" switch is off, the one thing
   * keeping the 📁 away from a project that has one. An older desktop sends
   * no field. */
  files_off?: boolean;
  /** Whether the drawer offers Diverged (`DivergedSheet`): a remote project
   * with a local copy, the file switch on. Absent (an older desktop) is none. */
  diverged?: boolean;
  /** How many files the desktop last found diverged or new; absent or null
   * where it has no status for the project. */
  diverged_count?: number | null;
  /** Whether the list's actions answer (`project_sync`). */
  sync_writes?: boolean;
  /** What the remote side's switch is called: the host's display name, else
   * its host name — the label the ＋ sheet's machines carry. Absent (an older
   * desktop): the switch says "Remote computer". */
  host_label?: string;
  /** Whether the host has a folder to give the phone for this project (a remote
   * project before its first sync, a VM without a mirror: no). Without one the
   * project screen hides the files, Git and send-a-file entries and says why.
   * Absent (an older desktop) is `true`. */
  folder?: boolean;
  create?: CreateVerdict;
  /** The phone may open shell tabs (`shell_tabs` on the desktop); absent is off. */
  shells?: boolean;
  /** The phone may list and attach the desktop's pictures (`desktop_images` on
   * the desktop, default off). Absent (an older desktop) keeps the ＋ sheet's
   * Desktop tile. */
  desktop_images?: boolean;
  /** How the host's tabs reach the phone: `tmux`, `native` (Windows with its
   * experimental session host on), or `unsupported` on a host with neither
   * (Windows with the host off), where nothing can be opened, scheduled or
   * sent to — the project screen hides ＋, Schedule and Mark up's Submit and
   * says so. Anything but `unsupported` is supported, so a later value keeps
   * working here. Absent (an older desktop) is `tmux`. */
  terminals?: "tmux" | "native" | "unsupported";
}

/** The longest name a new project may have, in characters
 * (`projects::PHONE_PROJECT_NAME_MAX`). */
export const MAX_PROJECT_NAME = 80;

/** The folder a new project's name becomes inside the projects folder: the
 * backend's `sanitize_name`, so the sheet can show it before anything is sent. */
export function projectFolderName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").split("-").filter(Boolean).join("-");
}

/** `POST /api/v1/projects` — a new, empty project on the desktop, made from
 * its name alone: always a folder in the projects folder, never an import,
 * and open to this phone only. Works with the desktop window closed. Refusals:
 * `invalid_name`, `project_exists` (409), `mobile_unavailable` (503). */
export function createProject(name: string): Promise<{ project: ProjectRow }> {
  return api("/api/v1/projects", { method: "POST", body: JSON.stringify({ name }) });
}
