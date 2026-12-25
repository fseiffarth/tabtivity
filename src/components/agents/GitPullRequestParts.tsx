import { useState } from "react";
import { useT } from "../../lib/i18n";
import { openExternalUrl } from "../../lib/externalLinks";
import type { GitPushProposal } from "../../types";

/** The head line of a pull-request or comment card. */
export function GitPrHead({ proposal }: { proposal: GitPushProposal }) {
  const t = useT();
  const sha = proposal.head ? proposal.head.slice(0, 7) : "—";
  if (proposal.kind === "pr_comment") {
    return <>
      <strong>{t("gitPushMcp.commentOn", { number: proposal.pr_number ?? "…" })}</strong>
      {proposal.title && <small>{proposal.title}</small>}
      {proposal.pr_author && <small>{t("gitPushMcp.prBy", { author: proposal.pr_author })}</small>}
      {proposal.from_fork && <span className="agent-schedule-pill">{t("gitPushMcp.fromFork")}</span>}
      <small className="git-push-proposal-sha">{sha}</small>
    </>;
  }
  return <>
    <strong>{proposal.title ?? "…"}</strong>
    <small>{proposal.branch ?? "…"} → {proposal.base ?? "…"}</small>
    <small className="git-push-proposal-sha">{sha}</small>
    {proposal.draft && <span className="agent-schedule-pill">{t("gitPushMcp.draft")}</span>}
  </>;
}

/** The warnings, the whole text that would be posted (plain text, never
 *  markdown) and the link to the pull request once there is one. */
export function GitPrText({ proposal }: { proposal: GitPushProposal }) {
  const t = useT();
  const [error, setError] = useState("");
  const pending = proposal.status === "pending";
  const mentions = proposal.mentions ?? [];
  const url = proposal.pr_url;
  return <>
    {proposal.to_default && pending && proposal.kind === "pull_request" && <small className="git-push-proposal-confirm">{t("gitPushMcp.prToDefault")}</small>}
    {mentions.length > 0 && pending && <small className="git-push-proposal-confirm">{t("gitPushMcp.mentions", { list: mentions.join(", ") })}</small>}
    <small>{t("gitPushMcp.postedAs")}</small>
    {proposal.body
      ? <pre className="git-push-proposal-output">{proposal.body}</pre>
      : <small>{t("gitPushMcp.noBody")}</small>}
    {url && <div className="git-push-proposal-actions">
      <button className="settings-btn sm" type="button" title={url} onClick={() => void openExternalUrl(url).catch((e) => setError(String(e)))}>
        {t("gitPushMcp.viewOnGitHub")}
      </button>
    </div>}
    {error && <small role="alert">{error}</small>}
  </>;
}
