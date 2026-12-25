// Mark up from the phone's chat: the file under it, the view tucked away behind
// the chat, the agent's open question and the project's other markups.
// Setters the screen passes on are stable, so where `exhaustive-deps` cannot
// tell, the rule is disabled at the site.
import { type MarkupBack, type MarkupNewTab, type MarkupTarget } from "../../components/OutboxViewer";
import { dialogLine, type AgentSignal } from "../../markup/submitState";
import { useMarkupAsks } from "../../markup/questions";
import { useProjectMarkups } from "../../markup/projectMarkups";
import { markupsOfTab } from "../../markup/markupRows";
import { markupOpenOf, withOutboxRow, type MarkupOpen } from "../../markup/openTarget";
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  refreshProjectFile, sentName, type OutboxFile, type PhoneMarkupFile, type TabRow,
  type ViewerScope,
} from "../../api";
import { type TerminalViewChoice } from "../../prefs";
import { type ReadableLine } from "../../terminal/readableScreen";
import { type SelectPrompt } from "../../terminal/selectPrompt";
import { type ComposerSend } from "./composerTypes";

/** Per tab, the markup view tucked away behind its chat (`markupAway`): the
 * chat's way back to the file outlives the tab being left, and the tab opens
 * again with the view tucked away under the same bar. For as long as the
 * app runs. */
const awayMarkups = new Map<string, MarkupBack>();

/** The project file a markup is on, and whether its view is tucked away. */
export function useAskedMarkup({ tab, markupBack }: {
  tab: TabRow;
  /** The markup view whose Open tab showed this tab. */
  markupBack: MarkupBack | undefined;
}) {
  /** A project file the agent's markup question is about, opened from the
   * Focus banner: its row, its folder trail (the layer's key) and its
   * folder's token (Reload lists it again). */
  /** The markup view this tab opens with tucked away: the one whose Open tab
   * showed it, else the one tucked away here when the tab was last left. */
  const [markupReturn] = useState(() => markupBack ?? awayMarkups.get(tab.id));
  const [askedFile, setAskedFile] = useState<{ file: OutboxFile; place?: string; folder?: string; scope?: ViewerScope; marking?: boolean } | null>(
    () => (markupReturn ? { ...markupReturn, marking: true } : null),
  );
  /** The markup view tucked away behind the chat (its **Chat** button, while a
   * round is with this tab): still mounted — layer, round pill, scroll — and
   * brought back by the bar over the composer. Holds the file's name. */
  const [markupAway, setMarkupAway] = useState<string | null>(() => (markupReturn ? sentName(markupReturn.file) : null));
  // Brought back, closed or swapped for another file: the tab no longer
  // reopens with it.
  useEffect(() => {
    if (markupAway === null) awayMarkups.delete(tab.id);
    else if (markupReturn && !awayMarkups.has(tab.id)) awayMarkups.set(tab.id, markupReturn);
  }, [markupAway, markupReturn, tab.id]);
  return { askedFile, setAskedFile, markupAway, setMarkupAway };
}

/** What the chat knows about markups: the agent's question, this tab's own and
 * the project's, and the targets the viewers send marks to. */
export function useChatMarkup({
  tab, bare, project, openTab, view, outbox, outboxOpen, inboxOpen, gallery, filesOpen, filesShown,
  liveQuestion, liveBusy, sendMarkup, refreshOutboxFile, asked: { askedFile, setAskedFile },
}: {
  tab: TabRow;
  bare: boolean;
  project: string | undefined;
  openTab?: (tab: TabRow, opts?: { markupBack?: MarkupBack }) => void;
  view: TerminalViewChoice;
  outbox: OutboxFile[];
  outboxOpen: OutboxFile | null;
  inboxOpen: OutboxFile | null;
  gallery: boolean;
  filesOpen: boolean;
  filesShown: boolean;
  liveQuestion: SelectPrompt | null;
  liveBusy: boolean;
  sendMarkup: ComposerSend["sendMarkup"];
  refreshOutboxFile: ComposerSend["refreshOutboxFile"];
  asked: ReturnType<typeof useAskedMarkup>;
}) {
  /** The project's markup list over the chat (`MarkupsSheet`): all of them
   * (the drawer's row) or the ones this tab works on (the chat's bar). */
  const [markupsSheet, setMarkupsSheet] = useState<"all" | "tab" | null>(null);
  const outboxRows = useRef(outbox);
  outboxRows.current = outbox;
  /** A markup's file in Mark up, as an asked-about file opens. */
  const openMarkup = useCallback((open: MarkupOpen) => {
    const shown = withOutboxRow(open, outboxRows.current);
    setAskedFile({ file: shown.file, place: shown.place, folder: shown.folder, scope: shown.scope, marking: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** The agent as the markup view's round pill reads it: the live screen
   * only — `tab.agent_status` is the snapshot taken when this tab was
   * opened, and would read "working" forever for a tab opened mid-turn. */
  const markupAgent: AgentSignal = liveQuestion !== null ? "question" : liveBusy ? "working" : "idle";
  /** An agent tab's viewers offer **Mark up**; a shell has no chat to send to,
   * and a tab on the remote host cannot read the marked pages Submit puts in
   * the mirror's inbox (`tab_on_host`).
   * The agent's state is in the deps, so the viewers re-render on its edges. */
  const markupTarget = useMemo<MarkupTarget | undefined>(
    () => (tab.kind === "agent" && !bare && !tab.on_host
      ? { tabId: tab.id, projectId: project ?? `tab:${tab.id}`, onSend: sendMarkup, agent: markupAgent, refresh: refreshOutboxFile }
      : undefined),
    [tab.kind, tab.id, tab.on_host, bare, project, sendMarkup, markupAgent, refreshOutboxFile],
  );
  /** The agent's open markup question (`markup_ask`), for the banner over the
   * composer: read on the markup views' own poll, only while the Focus chat
   * is on screen (no viewer over it) and on each agent edge. */
  const { asks: markupAsks } = useMarkupAsks(tab.kind === "agent" && !bare ? tab.id : undefined, undefined,
    view === "focus" && !outboxOpen && !inboxOpen && !filesOpen && !gallery && !askedFile, markupAgent);
  const markupAsk = markupAsks.find((ask) => ask.questions.length > 0);
  /** The project's open markups (`projectMarkups.ts`): the drawer's ✎ Markups
   * row, and the bar over the composer while this tab has rounds out on some
   * or questions on them — read while the drawer or the chat is on screen. */
  const chatOn = view === "focus" && !outboxOpen && !inboxOpen && !filesOpen && !gallery && !askedFile && tab.kind === "agent" && !bare;
  const projectMarkupsOn = !!project && (chatOn || filesShown);
  const drawerMarkups = useProjectMarkups(projectMarkupsOn ? project : "", projectMarkupsOn, markupAgent);
  const tabMarkups = useMemo(() => markupsOfTab(drawerMarkups.markups ?? [], tab.id), [drawerMarkups.markups, tab.id]);
  /** The banner's question by its markup, when neither the outbox nor the
   * ask's own row has the file: a markup started on the desktop opens too. */
  const markupAskOpen = useMemo(() => {
    if (!markupAsk?.file_name || !project) return null;
    const rows = drawerMarkups.markups ?? [];
    const row = rows.find((one) => one.asks > 0 && one.fileName === markupAsk.file_name && one.rounds.some((round) => round.tab === tab.id))
      ?? rows.find((one) => one.asks > 0 && one.fileName === markupAsk.file_name);
    return row ? markupOpenOf(project, row) : null;
  }, [markupAsk, project, drawerMarkups.markups, tab.id]);
  /** The file it is about, if this tab's outbox has it — the newest copy. */
  const markupAskFile = markupAsk?.file_name ? outbox.find((file) => sentName(file) === markupAsk.file_name) : undefined;
  /** Else the project file it is about, as the files drawer rows it (the
   * sidecar seals it; only while the drawer is switched on). */
  const markupAskRow = !markupAskFile && project ? markupAsk?.file_row : undefined;
  const askedScope = useMemo<ViewerScope | undefined>(() => (project ? { files: project } : undefined), [project]);
  /** Mark up's Reload for that file: its folder listed again, for a fresh row. */
  const askedFolder = askedFile?.folder;
  const askedInFiles = !askedFile?.scope || "files" in askedFile.scope;
  const refreshAskedFile = useMemo(
    () => (project && askedInFiles ? refreshProjectFile(project, askedFolder) : undefined),
    [project, askedFolder, askedInFiles],
  );
  const openAskedRow = useCallback((row: PhoneMarkupFile) => setAskedFile({
    file: { name: row.name, kind: row.kind, size: row.size, modified: row.modified, ref: row.token },
    place: row.place,
    folder: row.folder,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);
  /** A shell tab has no chat to send marks to: Mark up's Submit opens a new
   * tab of the desktop's default agent; its Open tab shows that tab in place
   * of this one. */
  const markupNewTab = useMemo<MarkupNewTab | undefined>(
    () => (tab.kind !== "agent" && project && openTab ? { projectId: project, show: (row: TabRow, back?: MarkupBack) => openTab(row, { markupBack: back }) } : undefined),
    [tab.kind, project, openTab],
  );
  return {
    markupsSheet, setMarkupsSheet, openMarkup, markupTarget, markupAsk, drawerMarkups, tabMarkups,
    markupAskOpen, markupAskFile, markupAskRow, askedScope, refreshAskedFile, openAskedRow, markupNewTab,
  };
}

/** Mark up's target for the viewers, with the model at work and the dialog. */
export function useMarkupFor({
  tab, markupTarget, workingModel, liveQuestion, questionAsk, selectModel, setGallery, setMarkupAway,
}: {
  tab: TabRow;
  markupTarget: MarkupTarget | undefined;
  workingModel: string | undefined;
  liveQuestion: SelectPrompt | null;
  questionAsk: readonly ReadableLine[];
  selectModel: () => void;
  setGallery: Dispatch<SetStateAction<boolean>>;
  setMarkupAway: Dispatch<SetStateAction<string | null>>;
}) {
  /** The dialog's question line for the markup view's pill, while the CLI
   * waits on one: shown there, answered here. */
  const markupDialog = useMemo(
    () => (liveQuestion ? dialogLine(questionAsk.map((line) => line.text)) ?? liveQuestion.title : undefined),
    [liveQuestion, questionAsk],
  );
  /** Mark up's target with that model, for the round pill's "Opus is
   * working…" — `markupTarget` is built before the model is read. */
  const selectModelNow = useRef(selectModel);
  selectModelNow.current = selectModel;
  /** The markup view's model chip: the chat's own model sheet, over the view.
   * Not on a local-model tab, which keeps the model it was launched on. */
  const markupPickModel = useCallback(() => selectModelNow.current(), []);
  const markupFor = useMemo(
    () => markupTarget && {
      ...markupTarget,
      model: workingModel,
      pickModel: tab.local_model ? undefined : markupPickModel,
      // The gallery the viewer may have opened from would cover the chat.
      toChat: (back: MarkupBack) => {
        setGallery(false);
        setMarkupAway(sentName(back.file));
        awayMarkups.set(tab.id, back);
      },
      dialog: markupDialog,
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [markupTarget, workingModel, markupDialog, tab.local_model, markupPickModel, tab.id],
  );
  return markupFor;
}
