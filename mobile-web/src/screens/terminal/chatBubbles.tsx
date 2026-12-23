// The phone chat's bubbles that are not plain words: a slash command's rule, a
// prompt with the files it sent, and the card of a subagent the agent spawned.
import { useT } from "../../../../src/lib/i18n";
import { AgentStatusMark } from "../../components/AgentStatusPill";
import { WorktreeChip, worktreeTitle } from "../../components/AgentModeMarks";
import { PromptText } from "../../components/ChatText";
import { type TapHandlers } from "../../components/MessageMenu";
import { type LinkHandlers } from "../../components/LinkSheet";
import { SentFileHold } from "../../components/SentFilesIndex";
import { InboxAlbum } from "../../components/InboxPreview";
import { useContext, useMemo, type ReactNode } from "react";
import { type OutboxFile } from "../../api";
import { commandArgsInline, type SlashCommand, type TranscriptTurn } from "../../terminal/transcriptTurns";
import { subagentAtWork } from "../../terminal/subagents";
import { inboxInPlace, inboxLeaves, inboxSegments, withoutInboxReferences } from "../../terminal/inboxRefs";
import { isUntested } from "../../../../src/lib/untested";
import { type ChatInbox } from "./terminalShared";

/** A slash command the reader sent (`slashCommand`): the command itself is
 * a turn of the CLI's own dial, so its name reads as a rule across the chat.
 * A one-word setting rides on the rule (`/model opus`); the text of a `/goal`
 * or `/plan` is the reader's own words, so it follows as an ordinary prompt
 * bubble. Both keep the prompt's message menu. Settings sent one after
 * another share one rule (`commandRuns`), as in the desktop Reader. */
export function CommandDivider({ command, text, label, press, inbox, links }: {
  command: SlashCommand;
  /** The words on the rule: this command's, after any it folded in. */
  text: string;
  label: string;
  press?: TapHandlers;
  /** The stored chat's inbox: a `/design @inbox-picture` prompt's picture
   * shows in the bubble as in any prompt (`PromptBody`). */
  inbox?: ChatInbox;
  links?: LinkHandlers;
}) {
  const inline = commandArgsInline(command.args);
  const withFiles = !!inbox && !!links && inboxLeaves(command.args).length > 0;
  return <>
    <div className="readable-command" role="separator" aria-label={label} data-prompt={command.args ? `${command.name} ${command.args}` : command.name} {...press}>
      <span className="readable-command-text">{text}</span>
    </div>
    {!inline && <div className={withFiles ? "readable-turn user command-args with-files" : "readable-turn user command-args"} role="group" aria-label={label} {...press}>
      {withFiles && links ? <PromptBody text={command.args} links={links} inbox={inbox} /> : <p className="transcript-text">{command.args}</p>}
    </div>}
  </>;
}

/** A prompt's words, with the files it sent from the phone drawn above them
 * as pictures — a messenger's picture with its caption — and their `@`
 * references left out of the words. Pictures the words caption in several
 * places (a markup prompt's marked picture, then its layer) are each drawn
 * where they stand instead (`inboxSegments`). Both follow from the text
 * alone, so a shown bubble keeps its shape. */
export function PromptBody({ text, links, inbox }: { text: string; links: LinkHandlers; inbox?: ChatInbox }) {
  // A hold on one of the files asks Save, Share or Delete (the chat's menu).
  const held = useContext(SentFileHold);
  const onHold = held ? (file: OutboxFile) => held({ file, from: "phone" }) : undefined;
  const leaves = useMemo(() => inbox ? inboxLeaves(text) : [], [inbox, text]);
  const segments = useMemo(() => leaves.length > 0 ? inboxSegments(text) : [], [leaves, text]);
  if (!inbox || leaves.length === 0) return <PromptText text={text} links={links} />;
  if (inboxInPlace(segments)) {
    // The untested note once, under the first album.
    const first = segments.findIndex((segment) => segment.kind === "files");
    return <>{segments.map((segment, i) => segment.kind === "words"
      ? <PromptText key={i} text={segment.text} links={links} />
      : <InboxAlbum key={i} tabId={inbox.tabId} leaves={segment.leaves} files={inbox.files} onOpen={inbox.onOpen} onHold={onHold} onSettle={inbox.onSettle} tag={i === first ? undefined : null} />)}</>;
  }
  const words = withoutInboxReferences(text);
  return <>
    <InboxAlbum tabId={inbox.tabId} leaves={leaves} files={inbox.files} onOpen={inbox.onOpen} onHold={onHold} onSettle={inbox.onSettle} />
    {words && <PromptText text={words} links={links} />}
  </>;
}

/** A subagent the agent spawned, in its place in the chat: what it was sent
 * to do under its kind, when it started, a tap away from its own
 * conversation. Not a bubble — the agent did not say it — but a card on the
 * agent's side. One that has reported back wears the tab cards' ✓ (where its
 * CLI records that). One whose CLI has not yet recorded where its
 * conversation lives cannot be opened yet. */
export function SubagentCard({ turn, label, untested, time, busy = false, onOpen }: {
  turn: TranscriptTurn;
  label: string;
  untested: string;
  time?: ReactNode;
  /** The conversation it was spawned from is at work (`subagentAtWork`). */
  busy?: boolean;
  onOpen?: (turn: TranscriptTurn) => void;
}) {
  const t = useT();
  const openable = !!turn.subagent && !!onOpen;
  return <button type="button" className="transcript-agent" disabled={!openable} aria-label={`${label}: ${turn.role ? `${turn.role} · ` : ""}${turn.text}`} onClick={() => onOpen?.(turn)}>
    <svg className="transcript-agent-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v7a4 4 0 0 0 4 4h7m-3-3 3 3-3 3" /></svg>
    <span className="transcript-agent-body">
      <small>{turn.role ?? label}{untested && <em> · {untested}</em>}</small>
      <span>{turn.text}{turn.cut && "…"}</span>
      {/* Where it works, when that is a worktree and not the project folder. */}
      {turn.worktree && <span className="transcript-agent-worktree">
        <WorktreeChip worktree={turn.worktree} title={worktreeTitle(t, turn.worktree)} />
        {isUntested("mobile.project.subagentWorktree") && <em className="untested">{t("mobile.newTab.untested")}</em>}
      </span>}
      {time}
    </span>
    {turn.finished ? <AgentStatusMark status="done" /> : subagentAtWork(turn, busy) && <AgentStatusMark status="working" />}
    {openable && <svg className="transcript-agent-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>}
  </button>;
}
