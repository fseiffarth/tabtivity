import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { basename } from "../../../src/lib/paths";
import { workingElapsed } from "../terminal/subagents";
import type { StepOutput } from "../api";
import type { TurnStep } from "../terminal/transcriptTurns";
import { callSubject, hasDetail, stepDuration, stepKind, type StepKind, type WorkBlock, type WorkItem } from "../terminal/workSteps";

/**
 * A local-model turn's work as one card (`workSteps`), shared by the desktop
 * Reader and the phone's Chat: a header that sums it up (time, calls, files
 * edited with +/−, failures) and a timeline of its calls, reasoning and the
 * words between them. Folded by default, working or done; a fold the reader
 * chose by hand stays, and one chosen while a turn works carries to the next
 * turns' blocks. A tap anywhere on a row opens its
 * detail (the reasoning that led to the call, a shell's command and output
 * tail, a search's hits, an error, a folded run's calls).
 * The header's "N failed" shows only the failed calls, opened, and "N
 * edited" only the edits; a second press (or Show all) brings the rest back.
 * With `keys`, j/k (↑/↓) walk the rows, Enter opens one and Esc hands the
 * keyboard back (`onLeave`).
 */

type CallItem = Extract<WorkItem, { kind: "calls" }>;

/** Each kind's verbs: at work, done, and a folded run's. */
const VERBS: Record<StepKind, { running: TranslationKey; done: TranslationKey; many?: TranslationKey }> = {
  read: { running: "terminal.reader.work.readRunning", done: "terminal.reader.work.read", many: "terminal.reader.work.readMany" },
  search: { running: "terminal.reader.work.searchRunning", done: "terminal.reader.work.search", many: "terminal.reader.work.searchMany" },
  shell: { running: "terminal.reader.work.shellRunning", done: "terminal.reader.work.shell" },
  edit: { running: "terminal.reader.work.editRunning", done: "terminal.reader.work.edit" },
  web: { running: "terminal.reader.work.webRunning", done: "terminal.reader.work.web", many: "terminal.reader.work.webMany" },
  todo: { running: "terminal.reader.work.todoRunning", done: "terminal.reader.work.todo" },
  ask: { running: "terminal.reader.work.askRunning", done: "terminal.reader.work.ask" },
  other: { running: "terminal.reader.work.otherRunning", done: "terminal.reader.work.other" },
};

/** Each kind's icon, as stroke paths on a 24-unit square. */
const ICONS: Record<StepKind | "thinking", string> = {
  read: "M14 3H6v18h12V7zM14 3v4h4M9 12h6M9 16h6",
  search: "M11 5a6 6 0 1 0 0 12a6 6 0 1 0 0-12zM20 20l-4.5-4.5",
  shell: "M5 7l5 5-5 5M12 18h7",
  edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  web: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
  todo: "M4 6l2 2 3-3M4 14l2 2 3-3M12 7h8M12 15h8",
  ask: "M9 9a3 3 0 1 1 4 2.8c-.6.3-1 .9-1 1.6V15M12 18h.01",
  other: "M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3",
  thinking: "M12 3a6 6 0 0 0-4 10.5V17h8v-3.5A6 6 0 0 0 12 3zM9 21h6",
};

function Icon({ kind, running, error }: { kind: StepKind | "thinking"; running?: boolean; error?: boolean }) {
  const cls = `work-block-icon${running ? " running" : ""}${error ? " error" : ""}`;
  return (
    <span className={cls} aria-hidden="true">
      {running
        ? <svg viewBox="0 0 24 24" width="13" height="13"><path d="M21 12a9 9 0 1 1-6.2-8.6" /></svg>
        : <svg viewBox="0 0 24 24" width="13" height="13"><path d={ICONS[kind]} /></svg>}
    </span>
  );
}

/** From here on a call's time stands out. */
const SLOW_MS = 20_000;

/** A call's subject as drawn: a read or edited file's folders apart from its
 * name (`step-colors.css` greys them and cuts them first), else its words. */
function subjectWords(kind: StepKind, text: string): ReactNode {
  if (kind !== "read" && kind !== "edit") return text;
  const name = basename(text);
  const split = name && text.endsWith(name) ? text.length - name.length : 0;
  return (
    <span className="work-block-path-words">
      {split > 0 && <span className="work-block-path-dir">{text.slice(0, split)}</span>}
      <span className="work-block-path-name">{text.slice(split)}</span>
    </span>
  );
}

export interface WorkBlockCardProps {
  block: WorkBlock;
  /** The turn this block belongs to is still at work. */
  live: boolean;
  /** Draws words the agent wrote between calls (the chat's answer text). */
  renderText: (text: string, cut: boolean) => ReactNode;
  /** Draws a call's subject: a file link where the chat has one, around
   * `words`, the subject as the row draws it. */
  renderSubject?: (step: TurnStep, text: string, words: ReactNode) => ReactNode;
  /** Opens the turn's Diffs at an edited file (desktop). */
  onDiff?: (path: string) => void;
  /** Rows walk with j/k (↑/↓), Enter opens, Esc calls `onLeave` (desktop). */
  keys?: boolean;
  onLeave?: () => void;
  /** Bumped to open the block and bring its running row into view. */
  jump?: number;
  /** The untested pill, drawn in the header. */
  untested?: ReactNode;
  /** Reads a call's whole output by its `full` id (desktop): a row whose
   * detail was cut offers "Show full output". */
  loadOutput?: (call: string) => Promise<StepOutput | null>;
  /** The untested pill beside "Show full output". */
  wholeUntested?: ReactNode;
  /** The untested pill beside "Show all" while only failed or edit calls show. */
  failedUntested?: ReactNode;
}

/** A row's whole output, as far as it was asked for. */
type WholeOutput = { state: "loading" } | { state: "missing" } | { state: "shown"; output: StepOutput } | { state: "hidden"; output: StepOutput };

/** The fold the reader last chose on a block still at work: a new block starts
 * the same way. Folded until they open one, then open until they fold one. */
let liveFolded = true;

/** Back to the folded default (tests). */
export function resetLiveFold() {
  liveFolded = true;
}

export function WorkBlockCard({ block, live, renderText, renderSubject, onDiff, keys = false, onLeave, jump = 0, untested, loadOutput, wholeUntested, failedUntested }: WorkBlockCardProps) {
  const t = useT();
  /** The reader's own fold, once chosen: it outlasts the turn's end. */
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? (live && !liveFolded);
  const [details, setDetails] = useState<ReadonlySet<string>>(() => new Set());
  /** Only the failed calls or the edits show (the header's "N failed" or
   * "N edited" pressed). */
  const [only, setOnly] = useState<"failed" | "edited" | null>(null);
  /** Rows whose whole output was asked for, by row key. */
  const [wholes, setWholes] = useState<ReadonlyMap<string, WholeOutput>>(() => new Map());
  const setWhole = (key: string, whole: WholeOutput) => setWholes((was) => new Map(was).set(key, whole));
  const toggleWhole = (key: string, call: string) => {
    const was = wholes.get(key);
    if (was?.state === "loading") return;
    if (was?.state === "shown") return setWhole(key, { state: "hidden", output: was.output });
    if (was?.state === "hidden") return setWhole(key, { state: "shown", output: was.output });
    if (!loadOutput) return;
    setWhole(key, { state: "loading" });
    void loadOutput(call).catch(() => null).then((output) => setWhole(key, output ? { state: "shown", output } : { state: "missing" }));
  };
  const rootRef = useRef<HTMLElement>(null);
  const jumped = useRef(jump);
  useEffect(() => {
    if (jump === jumped.current) return;
    jumped.current = jump;
    setChosen(true);
    // After the open block is drawn.
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>("[data-work-live]")?.scrollIntoView({ block: "nearest" }));
  }, [jump]);

  const { summary } = block;
  // A live block names no time: the working row under it counts the turn's,
  // and two clocks side by side read as one counting wrong.
  const time = !live && summary.startedAt !== undefined && summary.endedAt !== undefined
    ? workingElapsed(new Date(summary.startedAt).toISOString(), summary.endedAt) : undefined;
  const headline = live
    ? t("terminal.reader.work.workingNoTime")
    : (time ? t("terminal.reader.work.worked", { time }) : t("terminal.reader.work.workedNoTime"));
  const openable = block.items.filter((item): item is CallItem | Extract<WorkItem, { kind: "thinking" }> =>
    (item.kind === "calls" && hasDetail(item)) || item.kind === "thinking");
  const allOpen = openable.length > 0 && openable.every((item) => details.has(item.key));
  const toggle = (key: string) => setDetails((was) => {
    const next = new Set(was);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  // Errors never fold into a run (`workSteps`), so a failed row is one call.
  const failedKeys = block.items.flatMap((item) => item.kind === "calls" && item.steps.some((step) => step.error) ? [item.key] : []);
  // The edits the header's "N edited" counts (`workSteps`): done, not failed.
  const editedKeys = block.items.flatMap((item) => item.kind === "calls" && item.stepKind === "edit"
    && item.steps.some((step) => !step.error && !step.running) ? [item.key] : []);
  const onlyKeys = only === "failed" ? failedKeys : only === "edited" ? editedKeys : [];
  const filter = open && onlyKeys.length > 0 ? only : null;
  const filtered = filter !== null;
  const showOnly = (which: "failed" | "edited") => {
    if (filter === which) {
      // Pressed again: fold the block back, not open it to every call.
      if (live) liveFolded = true;
      setOnly(null);
      setChosen(false);
      return;
    }
    if (live && !open) liveFolded = false;
    setChosen(true);
    setOnly(which);
    // A failure's error is what the reader came for: open it.
    if (which === "failed") setDetails((was) => new Set([...was, ...failedKeys]));
  };
  const shell = summary.lastShell;
  const shellExit = shell?.facts?.exit;

  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (!keys || event.altKey || event.ctrlKey || event.metaKey) return;
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-work-row]"));
    const at = rows.indexOf(event.target as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onLeave?.();
      return;
    }
    if (at < 0) return;
    const step = event.key === "j" || event.key === "ArrowDown" ? 1 : event.key === "k" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, at + step))]?.focus();
  };

  const callRow = (item: CallItem) => {
    const step = item.steps[item.steps.length - 1];
    const many = item.steps.length > 1;
    const verbs = VERBS[item.stepKind];
    const verb = many && verbs.many ? t(verbs.many, { count: item.steps.length })
      : t(step.running ? verbs.running : verbs.done, { tool: step.tool });
    const subject = callSubject(item.steps);
    const facts = step.facts;
    const detail = hasDetail(item);
    const shown = details.has(item.key);
    const whole = wholes.get(item.key);
    const fullCall = facts?.full;
    const meta: ReactNode[] = [];
    if (step.error) meta.push(<span key="failed" className="work-block-meta bad">{t("terminal.reader.stepFailed")}</span>);
    else if (!step.running && !many) {
      if (facts?.added !== undefined || facts?.removed !== undefined) {
        meta.push(<span key="lines" className="work-block-meta lines"><span className="added">+{facts?.added ?? 0}</span> <span className="removed">−{facts?.removed ?? 0}</span></span>);
      }
      if (facts?.matches !== undefined) meta.push(<span key="hits" className="work-block-meta">{t("terminal.reader.work.matches", { count: facts.matches })}</span>);
      if (facts?.done !== undefined && facts.total !== undefined) meta.push(<span key="todos" className="work-block-meta">{t("terminal.reader.work.todos", { done: facts.done, total: facts.total })}</span>);
      if (facts?.exit !== undefined) meta.push(<span key="exit" className={facts.exit === 0 ? "work-block-meta exit" : "work-block-meta exit bad"}>{t("terminal.reader.work.exit", { code: facts.exit })}</span>);
      const took = item.stepKind === "shell" || (facts?.ms ?? 0) >= 1000 ? stepDuration(facts?.ms) : "";
      if (took) meta.push(<span key="ms" className={(facts?.ms ?? 0) >= SLOW_MS ? "work-block-meta slow" : "work-block-meta"}>{took}</span>);
    }
    const edited = item.stepKind === "edit" && !step.error && !step.running && subject.text;
    return (
      <li key={item.key} className={`work-block-item${step.error ? " error" : ""}${step.running ? " running" : ""}`} data-kind={item.stepKind} {...(step.running ? { "data-work-live": "" } : {})}>
        <div className={detail ? "work-block-row openable" : "work-block-row"} data-work-row="" tabIndex={keys ? 0 : -1}
          onClick={detail ? (event) => {
            // The whole row opens its detail; its own links and buttons act.
            if ((event.target as HTMLElement).closest("button, a")) return;
            toggle(item.key);
          } : undefined}
          onKeyDown={keys && detail ? (event) => {
            if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
            event.preventDefault();
            toggle(item.key);
          } : undefined}>
          <Icon kind={item.stepKind} running={step.running} error={step.error} />
          <span className="work-block-verb">{verb}</span>
          {item.thought && (
            <span className="work-block-thought-mark" title={t("terminal.reader.work.thought")} aria-label={t("terminal.reader.work.thought")}>
              <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path d={ICONS.thinking} /></svg>
            </span>
          )}
          {subject.text && (
            <span className="work-block-subject">
              {many ? subject.text : renderSubject ? renderSubject(step, subject.text, subjectWords(item.stepKind, subject.text)) : subjectWords(item.stepKind, subject.text)}
              {subject.more > 0 && <span className="work-block-more"> {t("terminal.reader.work.more", { count: subject.more })}</span>}
            </span>
          )}
          <span className="work-block-fill" />
          {meta}
          {edited && onDiff && (
            <button type="button" className="work-block-diff" onClick={() => onDiff(step.text)}>{t("terminal.reader.work.diff")}</button>
          )}
          {detail && (
            <button type="button" className="work-block-caret" aria-expanded={shown}
              aria-label={t(shown ? "terminal.reader.work.hideDetail" : "terminal.reader.work.showDetail")}
              onClick={() => toggle(item.key)}>{shown ? "▾" : "▸"}</button>
          )}
        </div>
        {detail && shown && item.thought && (
          <p className="work-block-thinking">{item.thought.text}{item.thought.cut && "…"}</p>
        )}
        {detail && shown && (many || facts?.detail || facts?.command || facts?.full) && (
          many ? (
            <ol className="work-block-group">
              {item.steps.map((one, index) => (
                <li key={index}>{renderSubject ? renderSubject(one, one.text === one.tool ? one.tool : one.text, one.text) : one.text}
                  {one.facts?.matches !== undefined && <span className="work-block-meta"> · {t("terminal.reader.work.matches", { count: one.facts.matches })}</span>}
                </li>
              ))}
            </ol>
          ) : (
            <>
              <pre className={whole?.state === "shown" ? "work-block-detail whole" : "work-block-detail"}>
                {facts?.command && <span className="work-block-command">$ {facts.command}{"\n"}</span>}
                {whole?.state === "shown" ? whole.output.text : facts?.detail}
              </pre>
              {fullCall && loadOutput && (
                <div className="work-block-whole">
                  {whole?.state === "shown" && whole.output.cut && <span className="work-block-meta">{t("terminal.reader.work.wholeCut")}</span>}
                  {whole?.state === "missing"
                    ? <span className="work-block-meta">{t("terminal.reader.work.wholeMissing")}</span>
                    : (
                      <button type="button" className="work-block-whole-toggle" disabled={whole?.state === "loading"} aria-expanded={whole?.state === "shown"}
                        onClick={() => toggleWhole(item.key, fullCall)}>
                        {t(whole?.state === "loading" ? "terminal.reader.work.wholeLoading" : whole?.state === "shown" ? "terminal.reader.work.wholeLess" : "terminal.reader.work.wholeShow")}
                      </button>
                    )}
                  {wholeUntested}
                </div>
              )}
            </>
          )
        )}
      </li>
    );
  };

  return (
    <section ref={rootRef} data-work-block={block.key} className={`work-block${open ? " open" : ""}${live ? " live" : ""}`} aria-label={t("terminal.reader.work.region")} onKeyDown={keys ? onKey : undefined}>
      <div className="work-block-head">
        <button type="button" className="work-block-toggle" aria-expanded={open} onClick={() => {
          if (live) liveFolded = open;
          if (open) setOnly(null);
          setChosen(!open);
        }}>
          <span className="work-block-chevron" aria-hidden="true">{open ? "▾" : "▸"}</span>
          <span className={`work-block-state${live ? " live" : summary.failed ? " bad" : ""}`} aria-hidden="true" />
          <b>{headline}</b>
        </button>
        <span className="work-block-facts">
          <span>{t("terminal.reader.work.calls", { count: summary.calls })}</span>
          {summary.files > 0 && (editedKeys.length > 0 ? (
            <button type="button" className="work-block-only" aria-pressed={filter === "edited"}
              title={t(filter === "edited" ? "terminal.reader.work.showAll" : "terminal.reader.work.onlyEdited")}
              onClick={() => showOnly("edited")}>
              {t("terminal.reader.work.edited", { count: summary.files })} <span className="added">+{summary.added}</span> <span className="removed">−{summary.removed}</span>
            </button>
          ) : (
            <span>{t("terminal.reader.work.edited", { count: summary.files })} <span className="added">+{summary.added}</span> <span className="removed">−{summary.removed}</span></span>
          ))}
          {summary.failed > 0 && (failedKeys.length > 0 ? (
            <button type="button" className="work-block-only bad" aria-pressed={filter === "failed"}
              title={t(filter === "failed" ? "terminal.reader.work.showAll" : "terminal.reader.work.onlyFailed")}
              onClick={() => showOnly("failed")}>{t("terminal.reader.work.failed", { count: summary.failed })}</button>
          ) : <span className="bad">{t("terminal.reader.work.failed", { count: summary.failed })}</span>)}
          {!open && !live && shellExit !== undefined && <span className={shellExit === 0 ? undefined : "bad"}>{t("terminal.reader.work.exit", { code: shellExit })}</span>}
        </span>
        {untested}
        <span className="work-block-fill" />
        {!open && live && summary.running && (
          <span className="work-block-now">{t(VERBS[stepKind(summary.running.tool)].running, { tool: summary.running.tool })} {callSubject([summary.running]).text}</span>
        )}
        {filtered && (
          <button type="button" className="work-block-all" onClick={() => setOnly(null)}>
            {t("terminal.reader.work.showAll")}
          </button>
        )}
        {filtered && failedUntested}
        {open && !filtered && openable.length > 0 && (
          <button type="button" className="work-block-all" onClick={() => setDetails(allOpen ? new Set() : new Set(openable.map((item) => item.key)))}>
            {t(allOpen ? "terminal.reader.work.collapseAll" : "terminal.reader.work.expandAll")}
          </button>
        )}
      </div>
      {open && (
        <ol className="work-block-items">
          {block.items.map((item) => {
            if (filtered && !onlyKeys.includes(item.key)) return null;
            if (item.kind === "calls") return callRow(item);
            if (item.kind === "dropped") {
              return <li key={item.key} className="work-block-dropped">{t("terminal.reader.work.dropped", { count: item.count })}</li>;
            }
            if (item.kind === "text") return <li key={item.key} className="work-block-text">{renderText(item.text, item.cut)}</li>;
            const shown = details.has(item.key);
            return (
              <li key={item.key} className="work-block-item thinking" data-kind="thinking">
                <div className="work-block-row openable" data-work-row="" tabIndex={keys ? 0 : -1}
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest("button, a")) return;
                    toggle(item.key);
                  }}
                  onKeyDown={keys ? (event) => {
                    if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                    event.preventDefault();
                    toggle(item.key);
                  } : undefined}>
                  <Icon kind="thinking" />
                  <span className="work-block-verb">{t("terminal.reader.work.thought")}</span>
                  <span className="work-block-fill" />
                  <button type="button" className="work-block-caret" aria-expanded={shown}
                    aria-label={t(shown ? "terminal.reader.work.hideDetail" : "terminal.reader.work.showDetail")}
                    onClick={() => toggle(item.key)}>{shown ? "▾" : "▸"}</button>
                </div>
                {shown && <p className="work-block-thinking">{item.text}{item.cut && "…"}</p>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
