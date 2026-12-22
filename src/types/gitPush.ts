import type { TrustRequest } from "../lib/execTrust";

export type GitPushMcpLevel = "off" | "propose" | "apply";
/** The trusted per-project agent-push policy (`services::git_push_mcp`). */
export interface GitPushMcpPolicy {
  level?: GitPushMcpLevel;
  protected?: string[];
  confirmed_url?: string;
}
/** One agent push or release request as the backend reports it (`git_push_mcp_proposals`). */
export interface GitPushProposal {
  id: string;
  session: string;
  tab: string;
  project: string;
  /** A branch push, a release tag on a pushed tip (`services::git_release`),
   *  leave to read CI for a repo that is not the confirmed push repo, a pull
   *  request to open or a comment to post. An opened PR and a posted comment
   *  end as `pushed`. */
  kind: "push" | "release" | "ci_repo" | "pull_request" | "pr_comment";
  /** The release tag (`kind === "release"`). */
  tag: string | null;
  /** Lowercase `owner/repo` an "Allow CI" card allows (`kind === "ci_repo"`). */
  repo: string | null;
  branch: string | null;
  remote: string | null;
  url: string | null;
  head: string | null;
  remote_sha: string | null;
  commits: string[];
  diffstat: string;
  /** The changed files as `"<status> <path>"` lines, workflow, hook and
   *  manifest paths first and capped; `files_total` counts all of them. */
  files?: string[];
  files_total?: number;
  note: string;
  needs_url_confirm: boolean;
  /** The push goes to a branch that always waits for a click: the remote's
   *  default, main or master, or one a release workflow runs on. */
  to_default?: boolean;
  /** The pull request the card is about: the one commented on, or the one an
   *  "Open PR" card made. `branch` is the head, `base` the target. */
  pr_number?: number | null;
  pr_url?: string | null;
  title?: string | null;
  /** The text that would be posted. Agent-written: rendered as plain text. */
  body?: string | null;
  base?: string | null;
  draft?: boolean;
  /** `@mentions` and cross-repository references in the text. */
  mentions?: string[];
  pr_author?: string | null;
  from_fork?: boolean;
  created_at: string;
  /** `allowed`: an "Allow CI" card the user allowed. */
  status: "running" | "pending" | "pushed" | "failed" | "dismissed" | "expired" | "allowed";
  /** Who closed a `dismissed` card. Absent (an older record) reads as the user. */
  dismissed_by?: "user" | "system" | null;
  category: string | null;
  message: string;
  output: string;
  preflight_output: string;
  /** The user closed the finished card (`git_push_mcp_clear`). */
  cleared: boolean;
  /** A pending push whose pre-push hook would run on this computer and is not
   *  approved: the hooks to review (`exec_trust`). Approving re-runs the push. */
  hooks_trust?: TrustRequest | null;
  state: { branch: string | null; head: string | null; remote: string | null; upstream: string | null; url: string | null; remote_sha: string | null; ahead: number; behind: number };
}

/** A project's "Fix CI while I'm away" switch (`git_autopilot_get` / `_set`):
 *  self-expiring, `until` an RFC 3339 UTC time while on. */
export interface GitCiAutopilot {
  on: boolean;
  until: string | null;
}

/** One CI run a tab asked to be woken for (`git_ci_watches`). Ended rows stay
 *  as the summary of what happened while the user was away. */
export interface GitCiWatch {
  id: string;
  tab: string;
  project: string;
  run: number;
  sha: string;
  status: "watching" | "finished" | "expired" | "dropped";
  created_at: string;
  woke: boolean;
}
