import type { TranslationKey } from "./i18n";
import type { GitPushProposal } from "../types";

/** What a summary line (cockpit rail, Tonight) calls a git-lane card: the
 *  pull request or comment it is about, else the tag or branch. */
export function gitProposalLabel(
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
  proposal: GitPushProposal,
): string {
  if (proposal.kind === "pull_request") return t("gitPushMcp.prLine", { title: proposal.title ?? proposal.branch ?? "…" });
  if (proposal.kind === "pr_comment") return t("gitPushMcp.commentLine", { number: proposal.pr_number ?? "…" });
  return proposal.tag ?? proposal.branch ?? "";
}
