// The files of the phone's chat: opening one in the viewer of its side, a
// hold's Delete, and the project files the answers name.
import { useSentFileMenu, type SentFile } from "../../components/SentFilesIndex";
import { viewableFile } from "../../components/InboxPreview";
import { useCallback, useMemo, type Dispatch, type SetStateAction } from "react";
import { deleteInboxFile, type OutboxFile, type PhoneMarkupFile, type TabRow } from "../../api";
import { fileKey, useViewableNamed } from "../../terminal/chatFiles";
import { markInboxGone } from "../../terminal/inboxRefs";
import { type AnswerFiles } from "../../components/AnswerFiles";
import { type ChatInbox } from "./terminalShared";

export function useChatFiles({
  tab, project, outbox, namedFiles, openAskedRow, openSentFile, removeOutbox, setInboxOpen, chatInbox,
}: {
  tab: TabRow;
  project: string | undefined;
  outbox: OutboxFile[];
  namedFiles: AnswerFiles["named"];
  openAskedRow: (row: PhoneMarkupFile) => void;
  openSentFile: (row: SentFile) => void;
  removeOutbox: (file: OutboxFile) => Promise<void>;
  setInboxOpen: Dispatch<SetStateAction<OutboxFile | null>>;
  chatInbox: ChatInbox;
}) {
  /** A project file the chat changed or named opens as the 📁 library does. */
  const openProjectFile = useCallback((file: OutboxFile) => {
    if (file.file_row) openAskedRow(file.file_row);
  }, [openAskedRow]);
  /** A row of the chat's file list, in the viewer of its side. */
  const openChatFile = useCallback((row: SentFile) => {
    if (row.from === "changed" || row.from === "named") openProjectFile(row.file);
    else openSentFile(row);
  }, [openProjectFile, openSentFile]);
  /** A hold's Delete, on a card in the chat or in its Files list: a file the
   * agent sent goes as the gallery's 🗑 takes it; one the phone sent leaves
   * the project inbox, and its card says it is gone. */
  const removeChatFile = useCallback(async ({ file, from }: SentFile) => {
    if (from === "agent") return removeOutbox(file);
    if (from !== "phone") return;
    await deleteInboxFile(tab.id, file.name);
    markInboxGone(tab.id, file.name);
    setInboxOpen((open) => open?.name === file.name ? null : open);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [removeOutbox, tab.id]);
  const fileMenu = useSentFileMenu({ tabId: tab.id, project, onRemove: removeChatFile });
  const answerLinks = useViewableNamed(namedFiles, viewableFile);
  /** What this tab sent is its own post in the chat; an answer naming the
   * project file it was copied from does not draw it again. */
  const sentKeys = useMemo(
    () => new Set(outbox.flatMap((file) => (file.from_tab && file.file_row ? [fileKey(file.file_row)] : []))),
    [outbox],
  );
  const answerFiles = useMemo<AnswerFiles | undefined>(
    () => (project ? { project, named: namedFiles, links: answerLinks, sent: sentKeys, open: openProjectFile, settle: chatInbox.onSettle } : undefined),
    [project, namedFiles, answerLinks, sentKeys, openProjectFile, chatInbox.onSettle],
  );
  return { openChatFile, removeChatFile, fileMenu, answerFiles };
}
