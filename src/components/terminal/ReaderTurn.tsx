import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../lib/i18n";
import { copyText } from "../../lib/terminal/copyText";
import { continuableTurn } from "../../lib/agents/cliHandoff";
import { ArrowRightIcon } from "../common/icons/Icon";
import type { PromptOrigin } from "../../lib/agents/prompt/origin";
import { UntestedTag } from "../common/UntestedTag";
import { transcriptModelTag } from "../../lib/agents/agentModel";
import { CopyAnswer, EditPromptButton, PromptOriginMark } from "./ReaderTurnMarks";
import { editableTurn } from "../../../mobile-web/src/terminal/rewind/edit";
import { ReaderAnswerAlbum } from "./ReaderAnswerFiles";
import { ReaderPromptBody, useDrawsInbox } from "./ReaderInbox";
import { PATH_LINK_ATTR, linkPathsInHtml } from "../../lib/terminal/pathLinks";
import type { FileEntry } from "../../lib/viewers/fileUtils";
import { TabStatusMark } from "../tabs/TabLocalityBadges";
import { answerHtml, promptHtml } from "../../../mobile-web/src/terminal/answerMarkdown";
import { chatMoment, chatTime } from "../../../mobile-web/src/terminal/chatTimes";
import { useReaderAsyncAsk } from "./useReaderAsyncAsk";
import { COMMAND_SEPARATOR, commandArgsInline, commandSettingKey, readableCommandLabel, type TranscriptTurn, type TurnStep } from "../../../mobile-web/src/terminal/transcriptTurns";
import { AskedQuestions } from "./ReaderQuestions";

/** The chat's path links (`lib/terminal/pathLinks`): every path-shaped word
 * the shown conversation holds, looked up once — the file it opens, or null.
 * A turn is drawn only once its words are in here (see the reads), and a word
 * once looked up keeps its answer, so a shown bubble never gains or loses a
 * link afterwards. */
export const PathLinksContext = createContext<ReadonlyMap<string, FileEntry | null>>(new Map());
const NO_PATH_LINKS: ReadonlyMap<string, FileEntry | null> = new Map();
/** The chat's web links are dressed like its file links (`linkPathsInHtml`). */
const WEB_LINKS = { webLinks: true } as const;

function CopyCodeButton({ block }: { block: HTMLElement }) {
  const t = useT();
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  return <div className="terminal-reader-code-actions">
    <button type="button" onClick={async (event) => {
      event.stopPropagation();
      const code = block.querySelector("pre code") ?? block.querySelector("pre");
      if (!code) return;
      try {
        await copyText(code.textContent ?? "");
        setStatus("copied");
      } catch {
        setStatus("failed");
      }
    }}>{t(status === "copied" ? "fileViewer.copied" : "common.copy")}</button>
    <UntestedTag id="terminal.reader.copyCode" />
    {status === "failed" && <span role="alert">{t("terminal.copyFailed")}</span>}
  </div>;
}

/** KaTeX over the formulas in `root` (`renderMathIn`, loaded on the first
 * answer that has one) once `html` is in the DOM. */
function useChatMath(root: RefObject<HTMLElement | null>, html: string): void {
  useEffect(() => {
    if (!html.includes('class="md-math')) return;
    let cancelled = false;
    void import("../../lib/viewers/mathRender").then((m) => {
      if (!cancelled && root.current) m.renderMathIn(root.current);
    });
    return () => { cancelled = true; };
  }, [root, html]);
}

function AnswerMarkdown({ html }: { html: string }) {
  const root = useRef<HTMLDivElement>(null);
  const [blocks, setBlocks] = useState<HTMLElement[]>([]);
  useChatMath(root, html);
  const withControls = useMemo(() => html.replace(/<pre(\s[^>]*)?>/g, '<div class="terminal-reader-code-block"><pre$1>')
    .replace(/<\/pre>/g, "</pre></div>"), [html]);
  useLayoutEffect(() => {
    setBlocks(Array.from(root.current?.querySelectorAll<HTMLElement>(".terminal-reader-code-block") ?? []));
  }, [withControls]);
  return <>
    <div ref={root} className="markdown-body terminal-reader-md" dangerouslySetInnerHTML={{ __html: withControls }} />
    {blocks.map((block, index) => createPortal(<CopyCodeButton block={block} />, block, String(index)))}
  </>;
}

/** A tool call's subject in a work block: a file link (`linkPathsInHtml`'s
 * `a.file-link`, which the chat's one click handler opens in Data) when the
 * chat resolved its path, else the words. */
function WorkSubject({ text, words }: { text: string; words: ReactNode }) {
  const links = useContext(PathLinksContext);
  if (!links.get(text)) return <>{words}</>;
  return <a className="file-link" {...{ [PATH_LINK_ATTR]: text }} role="link" tabIndex={0}>{words}</a>;
}
export const workSubject = (_step: TurnStep, text: string, words: ReactNode) => <WorkSubject text={text} words={words} />;
export const workText = (text: string, cut: boolean) => <><AnswerText text={text} bare />{cut && "…"}</>;

/** One answer as formatted text (`answerHtml`, the phone's: formatting only,
 * nothing in it opens or loads), its file paths made links and the pictures
 * and PDFs among them drawn under it (`ReaderAnswerFiles`; `bare`: a work
 * block draws them under its card). Memoized on the
 * text: a new turn does not re-render every answer above it. */
const AnswerText = memo(function AnswerText({ text, bare = false }: { text: string; bare?: boolean }) {
  const links = useContext(PathLinksContext);
  // Formatted once per text: a path lookup answering re-runs the linking only.
  const formatted = useMemo(() => answerHtml(text), [text]);
  const html = useMemo(() => linkPathsInHtml(formatted, links, WEB_LINKS), [formatted, links]);
  return (
    <>
      <AnswerMarkdown html={html} />
      {!bare && <ReaderAnswerAlbum text={text} />}
    </>
  );
});

/** A prompt, formatted the same way (`promptHtml`: an answer's formatting,
 * its single line breaks kept) — a subagent's brief reads as written. A
 * prompt still sending is drawn `unlinked`: its paths are looked up only with
 * the record, and its bubble must not restyle when that arrives. */
export const PromptText = memo(function PromptText({ text, unlinked = false }: { text: string; unlinked?: boolean }) {
  const links = useContext(PathLinksContext);
  // Web links need no lookup, so even a prompt still sending has them dressed.
  const formatted = useMemo(() => promptHtml(text), [text]);
  const html = useMemo(() => linkPathsInHtml(formatted, unlinked ? NO_PATH_LINKS : links, WEB_LINKS), [formatted, links, unlinked]);
  const root = useRef<HTMLDivElement>(null);
  useChatMath(root, html);
  return <div ref={root} className="markdown-body terminal-reader-md" dangerouslySetInnerHTML={{ __html: html }} />;
});

/** The chat's setting row uses readable labels; command text stays intact
 * in the transcript and in data-prompt for restoring it to the composer. */
export function readerCommandLabel(command: NonNullable<TranscriptTurn["command"]>, t: ReturnType<typeof useT>): string {
  return readableCommandLabel(command, { model: t("terminal.reader.model"), effort: t("terminal.reader.effortUnknown") });
}

export const phoneNameOf = (origin: PromptOrigin | undefined): string | undefined => (origin?.from === "phone" ? origin.name : undefined);

/** What a subagent's card or list row opens: its handle and what it says. */
export type SubagentPick = Pick<TranscriptTurn, "subagent" | "text" | "role" | "workflow" | "helper">;

/** Memoised: the Reader re-renders on every live-screen tick while an agent
 * streams, and a turn already drawn has nothing new to say then. */
export const Turn = memo(function Turn({ turn, onContinue, onEdit, lead, cutLabel, planLabel, interruptedLabel, agentLabel, answerName, use24h, onOpenAgent, action, restore, sentFrom, phoneName, pickAsync, asyncBusy, asyncSending, atWork = false }: {
  /** On a prompt: where it was sent from, and the phone's name (`PromptOriginMark`). */
  sentFrom?: PromptOrigin["from"];
  phoneName?: string;
  /** On a command: the commands sent just before it, drawn on its rule (`commandRuns`). */
  lead?: string;
  /** A prompt bubble's "Restore files to before this" (`ReaderCheckpoints`). */
  restore?: ReactNode;
  action?: ReactNode;
  turn: TranscriptTurn;
  /** "Continue in a new chat from here", beside a message's time. */
  onContinue?: (turn: TranscriptTurn) => void;
  /** Edit a sent prompt and send it again from there. */
  onEdit?: (turn: TranscriptTurn) => void;
  cutLabel: string;
  planLabel: string;
  interruptedLabel: string;
  agentLabel: string;
  answerName: string;
  use24h: boolean;
  onOpenAgent: (turn: SubagentPick) => void;
  pickAsync?: ReturnType<typeof useReaderAsyncAsk>["pick"];
  asyncBusy?: boolean;
  asyncSending?: boolean;
  /** On a subagent's card: it is at work (`subagentAtWork`, read where the
   *  turns are drawn), so only a card whose state changed redraws. */
  atWork?: boolean;
}) {
  const t = useT();
  const withFiles = useDrawsInbox(turn.text);
  const moment = chatMoment(turn.stamp);
  const carryOn = onContinue && continuableTurn(turn) && (
    <button type="button" className="terminal-reader-continue" onClick={() => onContinue(turn)} title={t("cliHandoff.from.button")} aria-label={t("cliHandoff.from.button")}>
      <ArrowRightIcon size={12} />
    </button>
  );
  const edit = onEdit && editableTurn(turn) && <EditPromptButton onEdit={() => onEdit(turn)} />;
  const clock = moment && chatTime(moment, use24h);
  const time = clock && <small className="terminal-reader-time">{edit}{carryOn}{clock}</small>;
  const cut = turn.cut && <small className="terminal-reader-cut">{cutLabel}</small>;
  if (turn.kind === "agent") {
    // The phone's `SubagentCard`: when it started, and a click opens its own
    // conversation. One that has reported back wears the tab strip's ✓ (where
    // its CLI records that). One whose CLI has not yet recorded where its
    // conversation lives cannot be opened yet.
    // Its state line: done and when it started, "starting…" until it can be
    // opened, else when it started. At work, its tile wears the working dots.
    const openable = !!turn.subagent;
    const started = moment ? chatTime(moment, use24h) : "";
    const state = turn.finished ? (started ? t("terminal.reader.subagentDoneAt", { time: started }) : t("terminal.reader.subagentDone"))
      : !openable ? t("terminal.reader.subagentStarting") : started;
    const classes = ["terminal-reader-subagent", turn.finished && "finished", atWork && "running"].filter(Boolean).join(" ");
    return (
      <button type="button" className={classes} disabled={!openable} onClick={() => onOpenAgent(turn)}>
        <span className="terminal-reader-subagent-tile">
          {atWork ? <span className="terminal-reader-working-dots" aria-hidden="true"><i /><i /><i /></span>
            : turn.finished && <TabStatusMark stateClass="finished" />}
        </span>
        <span className="terminal-reader-subagent-body">
          <small>
            <b>{turn.role ?? agentLabel}</b>
            {state && <> <span className="terminal-reader-subagent-state">{state}</span></>}
            {" "}<UntestedTag id="terminal.reader.subagents" />
          </small>
          <span className="terminal-reader-subagent-task">{turn.text}{turn.cut && "…"}</span>
        </span>
        {openable && <span className="terminal-reader-subagent-chevron" aria-hidden="true">›</span>}
      </button>
    );
  }
  if (turn.kind === "interrupted") {
    // The user cut the turn off: a rule like a slash command's, in the
    // interrupted ring's colour.
    return (
      <div className="terminal-reader-command interrupted" role="separator">
        <span><span aria-hidden="true">■ </span>{interruptedLabel} <UntestedTag id="terminal.reader.interrupted" /></span>
      </div>
    );
  }
  if (turn.command) {
    const inline = commandArgsInline(turn.command.args);
    const setting = commandSettingKey(turn.command) !== null;
    return <>
      <div className={`terminal-reader-command ${setting ? "session-setting" : "single-action"}`} role="separator" data-event-turn={turn.key} data-prompt={turn.command.args ? `${turn.command.name} ${turn.command.args}` : turn.command.name}>
        <span className="terminal-reader-command-body">
          <small className="terminal-reader-command-kind" title={t(setting ? "terminal.reader.commandSessionHint" : "terminal.reader.commandOnceHint")}>{t(setting ? "terminal.reader.commandSession" : "terminal.reader.commandOnce")}</small>
          <span className="terminal-reader-command-text">{lead ? `${lead}${COMMAND_SEPARATOR}${readerCommandLabel(turn.command, t)}` : readerCommandLabel(turn.command, t)}</span>
          {!setting && time}
          <UntestedTag id="terminal.reader.commandKinds" />
        </span>
      </div>
      {/* A `/design @inbox-picture` prompt's picture shows as in any prompt. */}
      {!inline && <div className={withFiles ? "terminal-reader-turn user with-files" : "terminal-reader-turn user"}>
        <ReaderPromptBody text={turn.command.args}>{(words) => <p>{words}</p>}</ReaderPromptBody>
        {time}
      </div>}
    </>;
  }
  if (turn.kind === "prompt") {
    const stamped = sentFrom ? (
      <small className="terminal-reader-time">
        {edit}{carryOn}<PromptOriginMark from={sentFrom} phone={phoneName} />{moment && chatTime(moment, use24h)}
      </small>
    ) : time;
    return (
      <div className={withFiles ? "terminal-reader-turn user with-files" : "terminal-reader-turn user"} data-event-turn={turn.key} data-prompt={turn.text}>
        <ReaderPromptBody text={turn.text}>{(words) => <PromptText text={words} />}</ReaderPromptBody>
        {cut}{stamped}{restore}
      </div>
    );
  }
  // A local model's tool calls are drawn in their turn's work block
  // (`ReaderWorkBlock`), never one by one.
  if (turn.kind === "step") return null;
  if (turn.kind === "thinking") {
    // A local model's reasoning (only a local-model tab's read carries it):
    // folded under one muted line in its place in the turn, a click opens it.
    return (
      <details className="terminal-reader-thinking">
        <summary>{t("terminal.reader.thinking")} <UntestedTag id="terminal.reader.thinking" /></summary>
        <p>{turn.text}{turn.cut && "…"}</p>
      </details>
    );
  }
  if (turn.questions) return <AskedQuestions questions={turn.questions} time={time} asking={turn.asking} busy={asyncBusy} sending={asyncSending}
    pick={pickAsync && ((question, row) => { void pickAsync(turn.key, question, row); })} />;
  return (
    <div data-event-turn={turn.key} className={turn.plan ? "terminal-reader-turn agent plan" : "terminal-reader-turn agent"}>
      {turn.plan && <small className="terminal-reader-plan-head">{planLabel}</small>}
      <AnswerText text={turn.text} />
      {action}
      {turn.model && <small className="terminal-reader-model-chip" title={t("terminal.reader.modelChanged")}>{transcriptModelTag(turn.model, "claude")}<UntestedTag id="terminal.reader.modelChange" /></small>}
      {cut}
      {answerName && !turn.plan ? (
        <div className="terminal-reader-byline">
          <CopyAnswer text={turn.text} />
          {carryOn}
          <strong>{answerName}</strong>
          {clock && <small className="terminal-reader-time">{clock}</small>}
        </div>
      ) : time}
    </div>
  );
});
