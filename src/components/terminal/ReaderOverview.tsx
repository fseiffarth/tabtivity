import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useT } from "../../lib/i18n";
import type { FileEntry } from "../../lib/viewers/fileUtils";
import type { DockAgent } from "../../lib/agents/subagentDock";
import { basename } from "../../lib/paths";
import type { EditedFile } from "../../../mobile-web/src/terminal/workSteps";
import { withoutInboxReferences } from "../../../mobile-web/src/terminal/inboxRefs";
import { UntestedTag } from "../common/UntestedTag";
import { FileIcon } from "../common/icons/FileIcon";
import { AssistantIcon, CheckIcon, ChevronRightIcon } from "../common/icons/Icon";
import type { ReaderFile } from "./TerminalReaderFiles";

/** The narrowest Reader that has room for the overview beside its chat. */
export const READER_OVERVIEW_MIN_WIDTH = 1360;

/** How many of each list show before its Show all. */
const PROMPTS_SHOWN = 10;
const FILES_SHOWN = 8;
const DIFFS_SHOWN = 8;
const FINISHED_SHOWN = 4;

/** A prompt bubble, or a slash command that ran as one; and an answer's
 *  headings, which belong to the prompt before them. */
const PROMPT = ".terminal-reader-turn.user[data-prompt], .terminal-reader-command.single-action[data-prompt]";
const HEADING = ".terminal-reader-turn.agent :is(h1, h2, h3, h4)";

interface OutlinePrompt {
  el: HTMLElement;
  text: string;
  time: string;
  headings: { el: HTMLElement; text: string }[];
}

/** The chat as drawn, read in its own order: each prompt with the headings of
 *  the answers up to the next one. */
export function readerOutline(list: HTMLElement): OutlinePrompt[] {
  const prompts: OutlinePrompt[] = [];
  for (const el of list.querySelectorAll<HTMLElement>(`${PROMPT}, ${HEADING}`)) {
    if (el.matches(PROMPT)) {
      const raw = el.dataset.prompt ?? "";
      prompts.push({
        el,
        text: (withoutInboxReferences(raw).trim() || raw).replace(/\s+/g, " "),
        time: el.querySelector(":scope > .terminal-reader-time")?.textContent?.trim() ?? "",
        headings: [],
      });
    } else {
      const text = el.textContent?.trim();
      if (text) prompts[prompts.length - 1]?.headings.push({ el, text });
    }
  }
  return prompts;
}

/** What is being read: the last prompt, and the last heading of its answers,
 *  that starts in the view's upper third; at the chat's end the newest prompt.
 *  No heading (-1) before its answer's first one. */
function readingAt(list: HTMLElement, prompts: readonly OutlinePrompt[]): { prompt: number; heading: number } {
  const mark = list.getBoundingClientRect().top + list.clientHeight / 3;
  const passed = (el: HTMLElement) => el.getBoundingClientRect().top <= mark;
  let prompt = prompts.length - 1;
  if (list.scrollHeight - list.scrollTop - list.clientHeight >= 24) {
    while (prompt > 0 && !passed(prompts[prompt].el)) prompt -= 1;
  }
  const headings = prompts[prompt]?.headings ?? [];
  let heading = headings.length - 1;
  while (heading >= 0 && !passed(headings[heading].el)) heading -= 1;
  return { prompt, heading };
}

/**
 * The session beside its chat, where the pane is wide enough: the prompts on
 * one line through time, the one being read opened onto its answer's headings,
 * then the files the conversation names, the files its edits changed (each
 * opening Diffs there) and its subagents, each a way there. The desktop's twin of the iPad chat's overview
 * (`ChatOverview`). It follows the chat's scroll itself, so a scroll never
 * re-renders the Reader.
 */
export function ReaderOverview({ listRef, turns, pending, agents, onAgent, files, onFile, diffs, onDiff, onHide }: {
  listRef: RefObject<HTMLElement>;
  /** What the chat draws: a change means its outline is read again. */
  turns: unknown;
  pending: unknown;
  /** The subagents at the level on screen; null for none to list. */
  agents: readonly DockAgent[] | null;
  onAgent: (agent: DockAgent) => void;
  files: readonly ReaderFile[];
  onFile: (entry: FileEntry) => void;
  /** The files the chat's edits changed, the last edited first; empty where
   *  the pane has no Diffs tab to open. */
  diffs: readonly EditedFile[];
  onDiff: (path: string) => void;
  onHide: () => void;
}) {
  const t = useT();
  const [prompts, setPrompts] = useState<OutlinePrompt[]>([]);
  const [active, setActive] = useState(0);
  const [activeHeading, setActiveHeading] = useState(-1);
  const [all, setAll] = useState<ReadonlySet<string>>(() => new Set());
  const promptsRef = useRef(prompts);
  // Two numbers, so a scroll that changes neither renders nothing.
  const follow = useCallback(() => {
    if (!listRef.current) return;
    const at = readingAt(listRef.current, promptsRef.current);
    setActive(at.prompt);
    setActiveHeading(at.heading);
  }, [listRef]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    promptsRef.current = readerOutline(list);
    setPrompts(promptsRef.current);
    follow();
  }, [listRef, turns, pending, follow]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.addEventListener("scroll", follow, { passive: true });
    return () => list.removeEventListener("scroll", follow);
  }, [listRef, follow]);

  const go = useCallback((el: HTMLElement) => el.scrollIntoView({ block: "start", behavior: "smooth" }), []);
  const more = (key: string, hidden: number, total: number) => hidden > 0 && (
    <button type="button" className="reader-overview-row more" onClick={() => setAll((was) => new Set(was).add(key))}>
      {t("mobile.chatOverview.showAll", { count: total })}
    </button>
  );
  const section = (key: string, title: string, rows: ReactNode, hidden: number, total: number) => (
    <section aria-label={title}>
      <h3>{title}</h3>
      {rows}
      {more(key, hidden, total)}
    </section>
  );

  // The newest prompts, and the one being read even when it is an older one.
  const from = all.has("prompts") ? 0 : Math.max(0, Math.min(prompts.length - PROMPTS_SHOWN, active));
  const headings = prompts[active]?.headings ?? [];
  const shownFiles = all.has("files") ? files : files.slice(0, FILES_SHOWN);
  const shownDiffs = all.has("diffs") ? diffs : diffs.slice(0, DIFFS_SHOWN);
  const running = agents?.filter((agent) => agent.atWork) ?? [];
  const done = agents?.filter((agent) => !agent.atWork).reverse() ?? [];
  const shownAgents = [...running, ...(all.has("agents") ? done : done.slice(0, FINISHED_SHOWN))];
  const agentCount = running.length + done.length;

  return (
    <aside className="reader-overview" aria-label={t("mobile.chatOverview.region")}>
      <div className="reader-overview-head">
        <h2>{t("terminal.reader.overviewPrompts")}</h2>
        <UntestedTag id="terminal.reader.overview" />
        <button type="button" className="toolbar-btn toolbar-btn--sm toolbar-btn--icon" onClick={onHide} title={t("terminal.reader.overviewHide")} aria-label={t("terminal.reader.overviewHide")}>
          <ChevronRightIcon />
        </button>
      </div>
      {more("prompts", from, prompts.length)}
      {prompts.length > 0 && (
        <div className="reader-overview-line" role="group" aria-label={t("terminal.reader.overviewPrompts")}>
          {prompts.slice(from).map((prompt, i) => {
            const reading = from + i === active;
            return (
              <Fragment key={from + i}>
                <button type="button" className={`reader-overview-row prompt${reading ? " active" : ""}`} aria-current={reading || undefined} title={prompt.text} onClick={() => go(prompt.el)}>
                  <span className="reader-overview-text">{prompt.text}</span>
                  {prompt.time && <small>{prompt.time}</small>}
                </button>
                {reading && headings.length > 0 && (
                  <div role="group" aria-label={t("terminal.reader.overviewAnswer")}>
                    {headings.map((heading, at) => (
                      <button type="button" key={at} className={`reader-overview-row heading${at === activeHeading ? " active" : ""}`} aria-current={at === activeHeading || undefined} title={heading.text} onClick={() => go(heading.el)}>
                        <span className="reader-overview-text">{heading.text}</span>
                      </button>
                    ))}
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
      )}
      {files.length > 0 && section("files", t("mobile.sentIndex.toggle", { count: files.length }), shownFiles.map((file) => (
        <button type="button" key={file.entry.path} className="reader-overview-row" title={file.label} onClick={() => onFile(file.entry)}>
          <FileIcon ext={file.entry.extension} size={15} />
          <span className="reader-overview-text">{file.entry.name}</span>
        </button>
      )), files.length - shownFiles.length, files.length)}
      {diffs.length > 0 && section("diffs", t("terminal.reader.overviewDiffs", { count: diffs.length }), shownDiffs.map((diff) => {
        const name = basename(diff.path);
        return (
          <button type="button" key={diff.path} className="reader-overview-row" title={diff.path} onClick={() => onDiff(diff.path)}>
            <FileIcon ext={/\.[^./\\]+$/u.exec(name)?.[0].toLowerCase() ?? null} size={15} />
            <span className="reader-overview-text">{name}</span>
            <small className="reader-overview-lines"><span className="added">+{diff.added}</span> <span className="removed">−{diff.removed}</span></small>
          </button>
        );
      }), diffs.length - shownDiffs.length, diffs.length)}
      {agentCount > 0 && section("agents", t("mobile.subagent.index", { count: agentCount }), shownAgents.map((agent) => (
        <button type="button" key={agent.key} className={`reader-overview-row${agent.selected ? " active" : ""}`} aria-current={agent.selected || undefined} disabled={!agent.token} title={agent.task} onClick={() => onAgent(agent)}>
          {agent.atWork ? <AssistantIcon size={15} /> : <CheckIcon size={15} />}
          <span className="reader-overview-text">{agent.task}{agent.cut && "…"}</span>
          {agent.atWork
            ? <span className="terminal-reader-working-dots" role="img" aria-label={t("terminal.reader.working")}><i /><i /><i /></span>
            : agent.role && <small>{agent.role}</small>}
        </button>
      )), agentCount - shownAgents.length, agentCount)}
      {prompts.length + files.length + diffs.length + agentCount === 0 && <p className="sp-note">{t("terminal.reader.overviewEmpty")}</p>}
    </aside>
  );
}
