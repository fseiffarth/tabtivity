import { chatLinksOf } from "../../../mobile-web/src/terminal/chatLinks";
import { inboxLeaves, withoutInboxReferences } from "../../../mobile-web/src/terminal/inboxRefs";
import { shellActsOf, type ShellAct } from "../../../mobile-web/src/terminal/shellTrace";
import { commandSettingKey, stepText, type TranscriptTurn } from "../../../mobile-web/src/terminal/transcriptTurns";
import { stepKind, type WorkBlock } from "../../../mobile-web/src/terminal/workSteps";
import { NAMES } from "../../lib/brand";
import { isPathWithin, resolvePath } from "../../lib/paths";
import { findPathCandidates } from "../../lib/terminal/pathCandidates";
import type { FileEntry } from "../../lib/viewers/fileUtils";
import { inboxEntry, type ReaderInbox } from "./ReaderInbox";
import { shellActPath } from "./TerminalReaderFiles";

type Links = ReadonlyMap<string, FileEntry | null>;

/** The same resolved paths feed Data and the markers. Never turn a word
 * from the transcript directly into a file to open. */
export function namedFiles(text: string, links: Links): FileEntry[] {
  const files: FileEntry[] = [];
  for (const candidate of findPathCandidates(text)) {
    const file = links.get(candidate.path);
    if (file && !file.is_dir) files.push(file);
  }
  return files;
}

function sentPath(act: ShellAct, target: string, base: string) {
  return shellActPath({ ...act, target, path: true }, base);
}

/** A send can be the only reference to a file, especially a quoted path
 * with spaces. Resolve it through the same project lookup as chat links. */
export function sentPaths(shells: readonly { command: string }[], base: string) {
  const paths = new Set<string>();
  for (const { command } of shells) for (const act of shellActsOf(command)) {
    for (const label of act.sentFiles ?? []) {
      const path = sentPath(act, label, base);
      if (path) paths.add(path);
    }
  }
  return paths;
}

export interface EventSource {
  turns: readonly TranscriptTurn[];
  blocks: readonly WorkBlock[];
  links: Links;
  inbox: ReaderInbox | null;
  projectDir: string;
  tabDir: string;
}

export type EventKind = "prompt" | "created" | "changed" | "read" | "mentioned" | "sent" | "attached" | "link";

export interface ReaderEvent {
  kind: EventKind;
  label: string;
  file?: FileEntry;
  diff?: string;
  url?: string;
  stamp?: string;
}

/** One anchor per drawn message or work card. Keep repeat appearances in
 * different messages, even when Data has just one row for that file. */
export function readerEvents({ turns, blocks, links, inbox, projectDir, tabDir }: EventSource) {
  const outbox = projectDir && resolvePath(projectDir, NAMES.outboxDir);
  const anchors = new Map<string, ReaderEvent[]>();
  // Turns of a card are contiguous. Deduplicate inside that card only.
  let previousKey = "";
  const seen = new Set<string>();
  let blockIndex = 0;
  turns.forEach((turn, index) => {
    while (blockIndex < blocks.length && blocks[blockIndex].last < index) blockIndex++;
    const block = blocks[blockIndex];
    const key = block && block.first <= index ? block.key : turn.key;
    if (previousKey !== key) seen.clear();
    previousKey = key;
    const events = anchors.get(key) ?? [];
    const add = (event: ReaderEvent) => {
      const id = event.kind + ":" + (event.file?.path ?? event.label);
      if (seen.has(id)) return;
      seen.add(id);
      events.push(event);
    };
    if ((turn.kind === "prompt" || turn.kind === "answer") && !turn.questions && !turn.failed) {
      const stamp = turn.stamp;
      // The user's own turns, as the overview lists them: a command that only
      // sets the session up is none. First, so its mark leads its files'.
      if (turn.kind === "prompt" && !(turn.command && commandSettingKey(turn.command))) {
        const words = withoutInboxReferences(turn.text).trim() || turn.text;
        add({ kind: "prompt", label: words.replace(/\s+/g, " ").trim(), stamp });
      }
      const attachments = new Set<string>();
      if (inbox && turn.kind === "prompt") for (const leaf of inboxLeaves(turn.text)) {
        const item = inbox.files.get(leaf);
        if (!item) continue;
        const file = inboxEntry(projectDir, item);
        attachments.add(file.path);
        add({ kind: "attached", label: file.name, file, stamp });
      }
      for (const file of namedFiles(turn.text, links)) {
        if (attachments.has(file.path)) continue;
        const sent = outbox && isPathWithin(file.path, outbox);
        add({ kind: sent ? "sent" : "mentioned", label: file.path, file, stamp });
      }
      for (const { url } of chatLinksOf([turn])) add({ kind: "link", label: url, url, stamp });
    }
    for (const step of turn.steps ?? []) {
      if (step.running || step.error) continue;
      const tool = stepKind(step.tool);
      const path = stepText(step);
      const stamp = step.at ?? turn.stamp;
      if (path && (tool === "edit" || tool === "read")) {
        const file = links.get(path);
        if (file?.is_dir || (tool === "read" && !file)) continue;
        const kind = tool === "read" ? "read" : step.facts?.created ? "created" : "changed";
        add({ kind, label: path, file: file ?? undefined, diff: tool === "edit" ? path : undefined, stamp });
      }
      if (tool !== "shell" || step.facts?.exit) continue;
      for (const act of shellActsOf(step.facts?.command || path)) {
        if (act.kind === "edit" && !act.dir) {
          const full = shellActPath(act, tabDir || projectDir);
          const file = full && links.get(full);
          if (file && !file.is_dir) add({ kind: "changed", label: act.target, file, stamp });
        }
        if (act.stdinName) add({ kind: "sent", label: act.stdinName, stamp });
        for (const label of act.sentFiles ?? []) {
          const full = sentPath(act, label, tabDir || projectDir);
          const file = (full && links.get(full)) || (!act.cwd && links.get(label));
          add({ kind: "sent", label, file: file && !file.is_dir ? file : undefined, stamp });
        }
      }
    }
    if (events.length) anchors.set(key, events);
  });
  return anchors;
}
