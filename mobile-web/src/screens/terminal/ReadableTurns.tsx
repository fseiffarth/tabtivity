// Lines of the session's own screen as the phone's reading view draws them:
// one row, and a block of rows laid out as a chat or flat.
import { useT } from "../../../../src/lib/i18n";
import { useMessageMenu } from "../../components/MessageMenu";
import { Fragment, memo } from "react";
import { readableText, type ReadableLine } from "../../terminal/readableScreen";
import { chatTurns } from "../../terminal/chatTurns";
import { QuestionText } from "../../components/QuestionText";
import { readableCommandLabel, slashCommand } from "../../terminal/transcriptTurns";
import { CommandDivider } from "./chatBubbles";

/** One logical line of the session, with the colours the program actually
 * emitted. Style is never inferred from the text — see `readableScreen`.
 *
 * `plain` keeps the emphasis and drops the palette, for the one place the
 * phone shows a line as its own text rather than as the screen: a dialog's
 * question, whose rows below it are already the phone's list (`QuestionList`).
 * A TUI paints a dialog in its own theme — Codex draws its question on a
 * near-white card — and that card transplanted into this dark view is a white
 * slab with the reading view's own type inside it. */
export const ReadableRow = memo(function ReadableRow({ line, plain }: { line: ReadableLine; plain?: boolean }) {
  if (line.spans.length === 0) return <div className="readable-blank" aria-hidden="true" />;
  return <div className="readable-line">{line.spans.map((span, index) => (
    span.className || (!plain && (span.color || span.background))
      ? <span key={index} className={span.className} style={plain ? undefined : { color: span.color, background: span.background }}>{plain ? <QuestionText text={span.text} /> : span.text}</span>
      : <span key={index}>{plain ? <QuestionText text={span.text} /> : span.text}</span>
  ))}</div>;
});

/** A block of screen lines: a shell's Focus output, or the screen a dialog an
 * agent waits on was drawn onto. On an agent tab they lay out as a chat: the
 * agent's turns on the left as printed, a prompt echo as a bubble on the
 * right, see `chatTurns`. A shell has no turns and paints flat. Memoized on
 * the `lines` reference: a frozen history chunk and the open chunk keep
 * theirs, so the per-frame rebuild of the live tail costs nothing for however
 * much history is on screen. */
export const ReadableTurns = memo(function ReadableTurns({ lines, chat, agent, promptLabel, columns = 0 }: {
  lines: readonly ReadableLine[];
  chat: boolean;
  agent?: string;
  promptLabel: string;
  /** The pane's width, for a CLI that wrapped its own rows against it. */
  columns?: number;
}) {
  const { tap, menu } = useMessageMenu();
  const t = useT();
  if (!chat) return <>{lines.map((line) => <ReadableRow key={line.key} line={line} />)}</>;
  return <>{chatTurns(lines, agent, columns).map((turn) => {
    const shown = turn.role === "user" ? (turn.prompt ?? turn.lines) : (turn.answer ?? turn.lines);
    const rows = shown.map((line) => <ReadableRow key={line.key} line={line} />);
    // A message is a bubble — a prompt or an answer; tool output and raw
    // screen rows are not one, and a tap on them opens nothing.
    const press = turn.role === "user" || turn.answer ? tap(`screen:${turn.key}`, () => readableText(shown)) : undefined;
    const command = turn.role === "user" ? slashCommand(readableText(shown)) : null;
    if (command) return <Fragment key={turn.key}><CommandDivider command={command} text={readableCommandLabel(command, { model: t("terminal.reader.model"), effort: t("terminal.reader.effortUnknown") })} label={promptLabel} press={press} /></Fragment>;
    return turn.role === "user"
      ? <div key={turn.key} className="readable-turn user" role="group" aria-label={promptLabel} data-prompt={readableText(shown)} {...press}>{rows}</div>
      : <div key={turn.key} className={turn.answer ? "readable-turn agent answer" : "readable-turn agent"} {...press}>{rows}</div>;
  })}{menu}</>;
});
