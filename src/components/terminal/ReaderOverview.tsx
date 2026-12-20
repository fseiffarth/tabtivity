import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useT } from "../../lib/i18n";
import { storageKey } from "../../lib/brand";
import type { FileEntry } from "../../lib/viewers/fileUtils";
import type { DockAgent } from "../../lib/agents/subagentDock";
import { basename } from "../../lib/paths";
import type { EditedFile, ToolAction } from "../../../mobile-web/src/terminal/workSteps";
import { stepText } from "../../../mobile-web/src/terminal/transcriptTurns";
import { withoutInboxReferences } from "../../../mobile-web/src/terminal/inboxRefs";
import { UntestedTag } from "../common/UntestedTag";
import { FileIcon } from "../common/icons/FileIcon";
import { AssistantIcon, BoltIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, OutboxIcon, PencilIcon, WarningIcon } from "../common/icons/Icon";
import type { ReaderFile, ReaderFileUse } from "./TerminalReaderFiles";

/** The narrowest Reader that has room for the overview beside its chat. */
export const READER_OVERVIEW_MIN_WIDTH = 1360;

/** How many of each list show before its Show all. */
const PROMPTS_SHOWN = 10;
const FILES_SHOWN: Record<OverviewGroup, number> = { created: 8, changed: 8, read: 5, mentioned: 5 };
const FINISHED_SHOWN = 4;
const ACTIONS_SHOWN = 8;

/** A Files group: what the chat did with a file, Created for a file one of
 *  its edits made new. */
type OverviewGroup = "created" | ReaderFileUse;

/** The Files groups in drawing order, the strongest first: a file shows once,
 *  in the group of the most the chat did with it. */
const FILE_GROUPS = [
  ["created", "terminal.reader.overviewCreated"],
  ["changed", "terminal.reader.overviewChanged"],
  ["read", "terminal.reader.overviewRead"],
  ["mentioned", "terminal.reader.overviewMentioned"],
] as const;

/** The Files groups folded shut: a click on a group's heading folds it or
 *  opens it, and the choice outlives the pane. */
const FOLDED_GROUPS_KEY = storageKey("readerOverviewFolded");

function readFoldedGroups(): ReadonlySet<OverviewGroup> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(FOLDED_GROUPS_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? FILE_GROUPS.map(([use]) => use).filter((use) => saved.includes(use)) : []);
  } catch {
    return new Set();
  }
}

/** The Actions section opened: it starts folded, and the choice outlives
 *  the pane. */
const ACTIONS_OPEN_KEY = storageKey("readerOverviewActionsOpen");

function readActionsOpen(): boolean {
  try {
    return localStorage.getItem(ACTIONS_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

/** A file the chat's edits changed, as the overview gets it: `full` is the
 *  path its row in `files` has, where it has one. */
export interface OverviewDiff extends EditedFile {
  full?: string;
}

/** One row of a Files group: a file of the list, a diff, or both. */
interface FileRow {
  key: string;
  name: string;
  ext: string | null;
  title: string;
  file?: ReaderFile;
  diff?: OverviewDiff;
}

/** The Files list cut into its groups. Every diff is a Created row where the
 *  chat made the file, else a Changed one, the list's own file joined to it;
 *  the list's other files go to the group of their `use`, mentioned where it
 *  says nothing. Each group keeps its own order: the diffs the last edited
 *  first, then the list's newest first. */
export function overviewFileGroups(files: readonly ReaderFile[], diffs: readonly OverviewDiff[]): Record<OverviewGroup, FileRow[]> {
  const byPath = new Map(files.map((file) => [file.entry.path, file]));
  const groups: Record<OverviewGroup, FileRow[]> = { created: [], changed: [], read: [], mentioned: [] };
  const taken = new Set<string>();
  for (const diff of diffs) {
    const full = diff.full ?? diff.path;
    const file = byPath.get(full);
    const name = file?.entry.name ?? basename(diff.path);
    taken.add(full);
    groups[diff.created ? "created" : "changed"].push({ key: full, name, ext: /\.[^./\\]+$/u.exec(name)?.[0].toLowerCase() ?? null, title: file?.label ?? diff.path, file, diff });
  }
  for (const file of files) {
    if (taken.has(file.entry.path)) continue;
    groups[file.use ?? "mentioned"].push({ key: file.entry.path, name: file.entry.name, ext: file.entry.extension, title: file.label, file });
  }
  return groups;
}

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
 * then its files in coloured groups — created and changed (the name opening
 * the file, the lines Diffs there), read, only mentioned — its subagents, and
 * its tool actions (messages to other tabs, a rename, …; folded at first),
 * each a way there. The desktop's twin of the iPad chat's overview
 * (`ChatOverview`). It follows the chat's scroll itself, so a scroll never
 * re-renders the Reader.
 */
export function ReaderOverview({ listRef, turns, pending, agents, onAgent, files, onFile, diffs, onDiff, actions = [], onHide }: {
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
  diffs: readonly OverviewDiff[];
  onDiff: (path: string) => void;
  /** The chat's tool actions, oldest first: messages to other tabs, a new
   *  tab name, any other tool that acts. */
  actions?: readonly ToolAction[];
  onHide: () => void;
}) {
  const t = useT();
  const [prompts, setPrompts] = useState<OutlinePrompt[]>([]);
  const [active, setActive] = useState(0);
  const [activeHeading, setActiveHeading] = useState(-1);
  const [all, setAll] = useState<ReadonlySet<string>>(() => new Set());
  const [folded, setFolded] = useState(readFoldedGroups);
  const fold = (use: OverviewGroup) => setFolded((was) => {
    const next = new Set(was);
    if (!next.delete(use)) next.add(use);
    try {
      localStorage.setItem(FOLDED_GROUPS_KEY, JSON.stringify([...next]));
    } catch {
      // Unsaved, it still folds for this pane.
    }
    return next;
  });
  const [actionsOpen, setActionsOpen] = useState(readActionsOpen);
  const toggleActions = () => setActionsOpen((was) => {
    try {
      localStorage.setItem(ACTIONS_OPEN_KEY, was ? "0" : "1");
    } catch {
      // Unsaved, it still folds for this pane.
    }
    return !was;
  });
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
  const fileGroups = overviewFileGroups(files, diffs);
  const fileCount = FILE_GROUPS.reduce((count, [use]) => count + fileGroups[use].length, 0);
  const running = agents?.filter((agent) => agent.atWork) ?? [];
  const done = agents?.filter((agent) => !agent.atWork).reverse() ?? [];
  const shownAgents = [...running, ...(all.has("agents") ? done : done.slice(0, FINISHED_SHOWN))];
  const agentCount = running.length + done.length;
  // The newest first, as the Files groups list theirs.
  const newestActions = [...actions].reverse();
  const shownActions = !actionsOpen ? [] : all.has("actions") ? newestActions : newestActions.slice(0, ACTIONS_SHOWN);
  const actionLabel = ({ step }: ToolAction): string => {
    const subject = stepText(step);
    switch (step.tool.toLowerCase()) {
      case "tabs_send": {
        const to = step.facts?.to;
        return to === "all" ? t("terminal.reader.overviewMessagedAll")
          : to ? t("terminal.reader.overviewMessaged", { to }) : t("terminal.reader.overviewMessagedTab");
      }
      case "tab_rename":
        return subject ? t("terminal.reader.overviewRenamed", { label: subject }) : t("terminal.reader.overviewRenamedBare");
      default:
        return subject ? `${step.tool} · ${subject}` : step.tool;
    }
  };
  const actionIcon = ({ step }: ToolAction) => {
    if (step.error) return <WarningIcon size={15} />;
    const tool = step.tool.toLowerCase();
    return tool === "tabs_send" ? <OutboxIcon size={15} /> : tool === "tab_rename" ? <PencilIcon size={15} /> : <BoltIcon size={15} />;
  };
  // The work block that drew the call; the chat may no longer hold it.
  const goToBlock = (block: string | undefined) => {
    const el = block ? [...(listRef.current?.querySelectorAll<HTMLElement>("[data-work-block]") ?? [])].find((at) => at.dataset.workBlock === block) : undefined;
    if (el) go(el);
  };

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
      {fileCount > 0 && (
        <section className="reader-overview-files" aria-label={t("mobile.sentIndex.toggle", { count: fileCount })}>
          <h3>{t("mobile.sentIndex.toggle", { count: fileCount })}<UntestedTag id="terminal.reader.overviewFileKinds" /></h3>
          {FILE_GROUPS.map(([use, title]) => {
            const group = fileGroups[use];
            if (!group.length) return null;
            const open = !folded.has(use);
            const shown = !open ? [] : all.has(use) ? group : group.slice(0, FILES_SHOWN[use]);
            return (
              <div key={use} className={`reader-overview-group ${use}`} role="group" aria-label={t(title)}>
                <h4>
                  <button type="button" aria-expanded={open} title={t(open ? "terminal.reader.overviewFold" : "terminal.reader.overviewUnfold")} onClick={() => fold(use)}>
                    {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                    <i aria-hidden="true" />{t(title)}<small>{group.length}</small>
                  </button>
                </h4>
                {shown.map((row) => {
                  const { diff, file } = row;
                  const lines = diff && <><span className="added">+{diff.added}</span> <span className="removed">−{diff.removed}</span></>;
                  // The name opens the file; its lines open Diffs at it. A
                  // diff whose file the list lacks (gone, outside) opens Diffs.
                  const open = (
                    <button type="button" className="reader-overview-row" title={row.title}
                      onClick={() => {
                        if (file) onFile(file.entry);
                        else if (diff) onDiff(diff.path);
                      }}>
                      <FileIcon ext={row.ext} size={15} />
                      <span className="reader-overview-text">{row.name}</span>
                      {diff && !file && <small className="reader-overview-lines">{lines}</small>}
                    </button>
                  );
                  if (!diff || !file) return <Fragment key={row.key}>{open}</Fragment>;
                  return (
                    <div key={row.key} className="reader-overview-split">
                      {open}
                      <button type="button" className="reader-overview-lines" title={t("terminal.reader.overviewDiff")}
                        aria-label={`${t("terminal.reader.overviewDiff")} · ${row.name}`} onClick={() => onDiff(diff.path)}>
                        {lines}
                      </button>
                    </div>
                  );
                })}
                {open && more(use, group.length - shown.length, group.length)}
              </div>
            );
          })}
        </section>
      )}
      {agentCount > 0 && section("agents", t("mobile.subagent.index", { count: agentCount }), shownAgents.map((agent) => (
        <button type="button" key={agent.key} className={`reader-overview-row${agent.selected ? " active" : ""}`} aria-current={agent.selected || undefined} disabled={!agent.token} title={agent.task} onClick={() => onAgent(agent)}>
          {agent.atWork ? <AssistantIcon size={15} /> : <CheckIcon size={15} />}
          <span className="reader-overview-text">{agent.task}{agent.cut && "…"}</span>
          {agent.atWork
            ? <span className="terminal-reader-working-dots" role="img" aria-label={t("terminal.reader.working")}><i /><i /><i /></span>
            : agent.role && <small>{agent.role}</small>}
        </button>
      )), agentCount - shownAgents.length, agentCount)}
      {actions.length > 0 && (
        <section className="reader-overview-actions" aria-label={t("terminal.reader.overviewActions")}>
          <h3>
            <button type="button" aria-expanded={actionsOpen} title={t(actionsOpen ? "terminal.reader.overviewFold" : "terminal.reader.overviewUnfold")} onClick={toggleActions}>
              {actionsOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
              {t("terminal.reader.overviewActions")}<small>{actions.length}</small>
            </button>
            <UntestedTag id="terminal.reader.overviewActions" />
          </h3>
          {shownActions.map((action) => {
            const label = actionLabel(action);
            const words = action.step.tool.toLowerCase() === "tabs_send" ? stepText(action.step) : "";
            return (
              <button type="button" key={action.key} className={`reader-overview-row${action.step.error ? " error" : ""}`}
                title={[label, words, action.step.error ? t("terminal.reader.stepFailed") : ""].filter(Boolean).join("\n")}
                disabled={!action.block} onClick={() => goToBlock(action.block)}>
                {actionIcon(action)}
                <span className="reader-overview-text">{label}</span>
                {words && <small>{words}</small>}
              </button>
            );
          })}
          {actionsOpen && more("actions", newestActions.length - shownActions.length, newestActions.length)}
        </section>
      )}
      {prompts.length + fileCount + agentCount + actions.length === 0 && <p className="sp-note">{t("terminal.reader.overviewEmpty")}</p>}
    </aside>
  );
}
