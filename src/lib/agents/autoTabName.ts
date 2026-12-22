import type { TabEntry } from "../../stores/tabs/types";
import { ASSISTANT_SCOPE } from "../assistant";
import { envName } from "../brand";
import { AGENT_CLI_ROWS, type AgentCliRow } from "./agentCliTable";
import { localTabDriver } from "./agentReader";

/**
 * Agent tabs named by their task: a new agent tab opens as its CLI ("Claude",
 * "Codex") and takes the name of its first prompt once one is recorded
 * (`stores/agents/autoTabNames` does the naming; this module is its pure
 * half). The phone names the tab by it (`discovery::public_label_of`); the
 * desktop strip shows it in place of the label (`tabDisplayLabel`). The stored
 * `label` stays the CLI's name either way: the hover card still shows the CLI,
 * and a rename is what ends the automatic name.
 *
 * The tab remembers the label Tabtivity gave it (`TabEntry.autoLabel`) and the
 * task name apart (`TabEntry.taskName`). The task name counts only while
 * `label === autoLabel`, so a name the user set — on the desktop, the phone, a
 * schedule — breaks the match from any route, and nothing touches that tab
 * again. `autoNamed` says its first prompt already named it: the name is set
 * once, not every turn.
 */

/** The longest name a prompt gives a tab, before the ellipsis. */
export const AUTO_TAB_NAME_MAX = 40;

/** A persisted `autoLabel` is read from a layout file on disk: plain text,
 *  capped like a label a user could type. */
const AUTO_LABEL_CAP = 200;

/** Placeholders a CLI writes into the prompt for an attachment, never words
 *  of the task: Claude's `[Image #1]`, `[Pasted text #2 +40 lines]`. */
const ATTACHMENT_RE = /\[(?:Image|Pasted text|Pasted image|File)[^\]]*\]/gi;

/** A file mention (`@src/a.ts`, `@inbox/clip.png`): an `@` word with a
 *  `/` or `.` in it, which a pasted screenshot puts in front of the task. An
 *  `@name` without one, or an address (`me@example.org`), stays. */
const FILE_MENTION_RE = /(^|\s)@\S*[/.]\S*/g;

/** Launch arguments that resume a conversation: its first prompt is long gone,
 *  so a reopened conversation keeps the name it comes back with. */
const RESUME_FLAGS = new Set(["--resume", "--continue", "-c", "-r"]);

/** The name `prompt` gives a tab, or `null` when it holds no words of a task —
 *  a slash command (`/model`, `/init`) is not one; `/goal <text>` names the
 *  goal. Whitespace collapsed, cut at a word near `AUTO_TAB_NAME_MAX`. */
export function promptTabName(prompt: string): string | null {
  let text = prompt.replace(ATTACHMENT_RE, " ").replace(FILE_MENTION_RE, " ").replace(/\s+/g, " ").trim();
  if (text.startsWith("/")) {
    const goal = /^\/goal\s+(.+)$/i.exec(text);
    if (!goal) return null;
    text = goal[1].trim();
  }
  // Quoting and emphasis marks around the start say nothing in a tab.
  text = text.replace(/^[>*_`"'#\s-]+/, "").trim();
  if (!text) return null;
  const chars = Array.from(text);
  if (chars.length <= AUTO_TAB_NAME_MAX) return text.replace(/[\s.,;:!?]+$/u, "") || text;
  const head = chars.slice(0, AUTO_TAB_NAME_MAX).join("");
  // The head ending exactly at a word keeps that word.
  const space = chars[AUTO_TAB_NAME_MAX] === " " ? head.length : head.lastIndexOf(" ");
  // A word boundary late enough to keep most of the head; else a hard cut.
  const cut = space >= AUTO_TAB_NAME_MAX / 2 ? head.slice(0, space) : head;
  return `${cut.replace(/[\s.,;:!?-]+$/u, "")}…`;
}

/** The name the first prompt of `prompts` (oldest first) that holds a task
 *  gives, or `null` while none does. */
export function firstPromptTabName(prompts: readonly string[]): string | null {
  for (const prompt of prompts) {
    const name = promptTabName(prompt);
    if (name) return name;
  }
  return null;
}

/** Whether `args` resume an existing conversation rather than start one. */
export function isResumeLaunch(args: readonly string[] | undefined): boolean {
  if (!args?.length) return false;
  // Codex and OpenCode take it as a subcommand.
  return args[0] === "resume" || args.some((arg) => RESUME_FLAGS.has(arg));
}

/**
 * `spec` as a tab of `scope` opens: armed for a name from its first prompt
 * when it is a new conversation of an agent. A spec that already carries an
 * `autoLabel` (a closed tab reopened) keeps it. Not armed: a resumed
 * conversation, a sign-in or cloud tab (no task), Tabby's chats, and every
 * other kind of tab.
 *
 * Only a registry CLI, which for a local-model tab is its driver's (OpenCode,
 * Claude Code, Mistral … on a local model): a custom command's label is what
 * names its CLI to the screen parsers and the phone
 * (`agentModels.agentTabLabel`, `discovery::agent_label_of`), so a task name
 * there would hide which CLI it runs.
 */
export function withAutoLabel<T extends Omit<TabEntry, "key">>(scope: string, spec: T): T {
  if (spec.autoLabel !== undefined || !isNameableAgent(scope, spec)) return spec;
  if (isResumeLaunch(spec.args) || !spec.label.trim()) return spec;
  return { ...spec, autoLabel: spec.label };
}

type NameableFields = "kind" | "cmd" | "signIn" | "cloud" | "login" | "assistant" | "localDriver" | "localLaunch";

/** The registry row of the CLI `spec` runs: its command for an agent tab; for
 *  a local-model tab, whose `cmd` may be the `ollama` launcher, its driver
 *  (`agentReader.localTabDriver`), else its command (`vibe`). The phone reads
 *  it the same way (`discovery::agent_label_for`). */
export function agentCliRowOf(spec: Pick<TabEntry, "kind" | "cmd" | "localDriver" | "localLaunch">): AgentCliRow | undefined {
  const bin = spec.kind === "agent" ? spec.cmd : spec.kind === "local_agent" ? localTabDriver(spec) || spec.cmd : undefined;
  return bin === undefined ? undefined : AGENT_CLI_ROWS.find((row) => row.bin === bin);
}

/** A tab whose conversation may name it: a registry CLI's agent tab, or a
 *  local-model tab such a CLI drives, outside Tabby's scope, not a sign-in or
 *  cloud tab. */
function isNameableAgent(scope: string, spec: Pick<TabEntry, NameableFields>): boolean {
  if (!agentCliRowOf(spec)) return false;
  return !(scope === ASSISTANT_SCOPE || spec.signIn || spec.cloud || spec.login || spec.assistant);
}

/** Whether `tab`'s label is still the one it opened with: its CLI's name, or
 *  for a local-model tab its model — `model`, `model · Driver`, a runtime's
 *  name after it (`localTabSpec`). */
function holdsOpeningLabel(tab: Pick<TabEntry, NameableFields | "label" | "env">): boolean {
  if (tab.kind === "local_agent") {
    const model = tab.env?.[envName("LOCAL_MODEL")] ?? tab.localLaunch?.model;
    return !!model && (tab.label === model || tab.label.startsWith(`${model} · `));
  }
  return tab.label === agentCliRowOf(tab)?.label;
}

/**
 * The `autoLabel` a `/clear` arms `tab` with, or `undefined`. A `/clear`
 * starts a new conversation, so a tab that opened unarmed — a resumed
 * conversation (every restored tab), or one opened before tabs were named —
 * can be named by the new one's first prompt. Only while its label is still
 * the one it opened with: a label that says anything else was given by
 * someone, and stays.
 */
export function autoLabelOnClear(scope: string, tab: Pick<TabEntry, NameableFields | "label" | "autoLabel" | "env">): string | undefined {
  if (tab.autoLabel !== undefined || !isNameableAgent(scope, tab)) return undefined;
  return holdsOpeningLabel(tab) ? tab.label : undefined;
}

/** A persisted `autoLabel` as a usable one, or `undefined`. */
export function normalizeAutoLabel(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= AUTO_LABEL_CAP ? value : undefined;
}

/** Whether a prompt may still name `tab`: its label is the one Tabtivity
 *  gave it. */
export function holdsAutoLabel(tab: Pick<TabEntry, "label" | "autoLabel">): boolean {
  return tab.autoLabel !== undefined && tab.label === tab.autoLabel;
}

/** The task name `tab` carries, while its label is still Tabtivity's. */
export function tabTaskName(tab: Pick<TabEntry, "label" | "autoLabel" | "taskName">): string | undefined {
  return holdsAutoLabel(tab) && tab.taskName ? tab.taskName : undefined;
}

/** What the desktop tab strip shows for `tab`: its task name while it holds
 *  its automatic label, else the label itself. */
export function tabDisplayLabel(tab: Pick<TabEntry, "label" | "autoLabel" | "taskName">): string {
  return tabTaskName(tab) ?? tab.label;
}

/**
 * The task-name state of a saved tab, validated. A tab an earlier build named
 * wrote the task into its label (`label === autoLabel`, `autoNamed`, no
 * `taskName`): it comes back with its CLI's name on the tab and the task as
 * its `taskName`. Where the CLI is not a registry one, the label stays.
 */
export function restoredTaskName(
  t: Pick<TabEntry, "label" | "cmd" | "autoLabel" | "autoNamed" | "taskName">,
): Partial<Pick<TabEntry, "label" | "autoLabel" | "autoNamed" | "taskName">> {
  const autoLabel = normalizeAutoLabel(t.autoLabel);
  if (autoLabel === undefined) return {};
  const autoNamed = t.autoNamed === true || undefined;
  const taskName = normalizeAutoLabel(t.taskName);
  const cliLabel = AGENT_CLI_ROWS.find((row) => row.bin === t.cmd)?.label;
  if (taskName === undefined && autoNamed && t.label === autoLabel && cliLabel && cliLabel !== autoLabel) {
    return { label: cliLabel, autoLabel: cliLabel, autoNamed, taskName: autoLabel };
  }
  return { autoLabel, autoNamed, taskName };
}
