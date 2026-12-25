import { useEffect, useMemo, useRef } from "react";
import type { SessionTranscript } from "../../lib/agents/agentReader";
import { namedFiles } from "./readerEvents";
import { entryFileUse, shellFileUses, type ReaderFile, type ReaderFileUse } from "./TerminalReaderFiles";
import { inboxLeaves } from "../../../mobile-web/src/terminal/inboxRefs";
import { inboxEntry, useReaderInbox } from "./ReaderInbox";
import { isPathWithin, relativePathWithin, resolvePath } from "../../lib/paths";
import { NAMES } from "../../lib/brand";
import type { FileEntry } from "../../lib/viewers/fileUtils";
import type { SubagentStep } from "../../../mobile-web/src/terminal/subagents";
import { chatLinksOf, type ChatLink } from "../../../mobile-web/src/terminal/chatLinks";
import type { TranscriptTurn } from "../../../mobile-web/src/terminal/transcriptTurns";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import { NO_SHELLS } from "./useReaderPathLinks";
import type { PathLinkContext } from "../../lib/terminal/pathLinks";

const NO_LINKS: readonly ChatLink[] = [];

/** What the conversation on screen names, as the Data tab and the overview list
 * it: its files, its links and the shell commands it ran. */
export function useReaderFileList({ filesOffered, linksOffered, shownTranscript, sinceClear, openStep, levelEntries, turns, pathLinks, pathContext, tabDir, readerInbox, onFilesKnown }: {
  filesOffered: boolean;
  linksOffered: boolean;
  shownTranscript: SessionTranscript | null;
  /** The new chat's records while the cleared one is still what is read. */
  sinceClear: readonly TranscriptEntry[] | null;
  openStep: SubagentStep | undefined;
  levelEntries: readonly TranscriptEntry[];
  turns: readonly TranscriptTurn[];
  pathLinks: ReadonlyMap<string, FileEntry | null>;
  pathContext: PathLinkContext;
  tabDir: string;
  readerInbox: ReturnType<typeof useReaderInbox>;
  onFilesKnown?: (has: boolean) => void;
}) {
  // Every shell command the conversation on screen ran (`shellsRun`, oldest
  // first). A cleared conversation still being read keeps only the new chat's.
  const levelShells = useMemo(() => {
    if (!filesOffered || !shownTranscript?.available) return NO_SHELLS;
    const ran = shownTranscript.shellsRun ?? NO_SHELLS;
    if (!sinceClear || openStep) return ran;
    const from = sinceClear[0]?.at;
    return from ? ran.filter((shell) => !!shell.at && shell.at >= from) : NO_SHELLS;
  }, [filesOffered, shownTranscript, sinceClear, openStep]);
  // The Files tab's list, newest mention first. Scanned once per conversation
  // or link change, not on every live-screen render (each settled write of
  // the pane re-renders the Reader).
  const readerFiles = useMemo(() => {
    if (!filesOffered) return [];
    const found = new Map<string, FileEntry>();
    // Where each file came from (`ReaderFileFrom`): an outbox file is the
    // agent's send, an inbox one your attachment; any other path is the
    // answers' when one names it, else your prompt's.
    const attached = new Set<string>();
    const answered = new Set<string>();
    // The most the conversation did with each file (`ReaderFileUse`): a
    // finished edit step changed it, a finished read step read it.
    const used = new Map<string, ReaderFileUse>();
    const outbox = pathContext.projectDir ? resolvePath(pathContext.projectDir, NAMES.outboxDir) : null;
    for (let index = levelEntries.length - 1; index >= 0; index -= 1) {
      const { text, kind } = levelEntries[index];
      const named = namedFiles(text, pathLinks);
      if (kind !== "prompt") for (const entry of named) answered.add(entry.path);
      const use = entryFileUse(levelEntries[index]);
      if (use) for (const entry of named) if (used.get(entry.path) !== "changed") used.set(entry.path, use);
      if (readerInbox) for (const leaf of inboxLeaves(text)) {
        const file = readerInbox.files.get(leaf);
        if (!file) continue;
        const entry = inboxEntry(pathContext.projectDir, file);
        attached.add(entry.path);
        named.push(entry);
      }
      // Within one message, first mention first.
      for (const entry of named) if (!found.has(entry.path)) found.set(entry.path, entry);
    }
    // A file a shell command wrote is changed, one it printed read, as an
    // edit or read step's is; one no message names is listed as the agent's.
    for (const [path, use] of shellFileUses(levelShells, tabDir || pathContext.projectDir)) {
      const entry = pathLinks.get(path);
      if (!entry || entry.is_dir) continue;
      if (use === "changed" || !used.has(entry.path)) used.set(entry.path, use);
      if (!found.has(entry.path)) {
        found.set(entry.path, entry);
        answered.add(entry.path);
      }
    }
    return [...found.values()].map((entry): ReaderFile => ({
      entry,
      label: relativePathWithin(tabDir, entry.path) || entry.path,
      from: outbox && isPathWithin(entry.path, outbox) ? "agent"
        : attached.has(entry.path) ? "you"
          : answered.has(entry.path) ? "named" : "you",
      use: used.get(entry.path) ?? "mentioned",
    }));
  }, [filesOffered, levelEntries, levelShells, pathLinks, tabDir, readerInbox, pathContext.projectDir]);
  const onFilesKnownRef = useRef(onFilesKnown);
  onFilesKnownRef.current = onFilesKnown;
  // The web links the Chat makes clickable, listed under the files; they open
  // through `onOpenUrl` (the Chat's own ask-then-open), so no handler, no list.
  const readerLinks = useMemo(() => (linksOffered ? chatLinksOf(turns) : NO_LINKS), [turns, linksOffered]);
  // The shell commands, listed under the links newest first.
  const readerShells = useMemo(() => (levelShells.length ? [...levelShells].reverse() : NO_SHELLS), [levelShells]);
  const hasItems = readerFiles.length > 0 || readerLinks.length > 0 || readerShells.length > 0;
  useEffect(() => { onFilesKnownRef.current?.(hasItems); }, [hasItems]);
  return { readerFiles, readerLinks, readerShells };
}
