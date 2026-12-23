import type { RefObject } from "react";
import { useT } from "../../lib/i18n";
import type { SentPrompt } from "../../lib/agents/sentPrompts";
import { UntestedTag } from "../common/UntestedTag";
import { queueFamily } from "../../../mobile-web/src/terminal/queuePull";
import { PromptText } from "./ReaderTurn";

/** The prompts still sending, at the chat's end; a queued one carries the
 * queue's moves. */
export function ReaderPendingPrompts({ pending, queuedPrompts, queueCli, sendQueued, pullQueued }: {
  pending: readonly SentPrompt[];
  queuedPrompts: readonly SentPrompt[];
  queueCli: ReturnType<typeof queueFamily>;
  sendQueued: () => void;
  pullQueued: RefObject<(() => void) | null>;
}) {
  const t = useT();
  return <>
    {pending.map((item) => (
      <div key={item.id} className="terminal-reader-turn user pending" data-prompt={item.text}>
        <PromptText text={item.text} unlinked />
        {/* Queued behind a busy turn: Send now sends the queue at once
            (Claude's Ctrl+X Ctrl+S, the others' Esc); ↑ in the empty
            composer takes it back. Both act on
            the whole queue; every queued bubble carries them. */}
        {queuedPrompts.includes(item) && (
          <small className="terminal-reader-pending-hint">
            {t("terminal.reader.sendNowHint")}
            <UntestedTag id="terminal.reader.sendNowHint" />
            <UntestedTag id="terminal.reader.queuePull" />
          </small>
        )}
        {queuedPrompts.includes(item) && (
          <div className="terminal-reader-queued-actions">
            <button type="button" className="terminal-reader-stop" onClick={sendQueued} title={t(queueCli === "claude" ? "terminal.reader.sendNowTitleClaude" : queueCli === "codex" ? "terminal.reader.sendNowTitleCodex" : "terminal.reader.sendNowTitle")}>
              {t("terminal.reader.sendNow")}
            </button>
            <button type="button" className="terminal-reader-stop" onClick={() => pullQueued.current?.()} title={t("terminal.reader.cancelEditTitle")}>
              {t("terminal.reader.cancelEdit")}
            </button>
            {queueCli === "claude"
              ? <UntestedTag id="terminal.reader.queuedActions" />
              : <UntestedTag id="terminal.reader.queuedActionsOther" />}
          </div>
        )}
        <small className="terminal-reader-time">{t("terminal.reader.sending")}</small>
      </div>
    ))}
  </>;
}
