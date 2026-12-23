// Where the phone's agent runs: the facts row's ⎇ chip (another worktree) and
// ⌂/☁ chip (this computer or a remote project's host), each with its sheet.
import { useT, type TranslationKey } from "../../../../src/lib/i18n";
import { OptionSheet, type SheetOption } from "../../components/OptionSheet";
import { useEffect, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import {
  ApiError, getTabLocations, getTabWorktrees, moveTabLocation, moveTabWorktree, type TabLocations,
  type TabRow, type TabWorktrees,
} from "../../api";
import { type SessionStatus } from "../../terminal/statusLine";
import { worktreeChoiceText, worktreeMoveNote } from "../../../../src/lib/agents/agentWorktrees";
import { UNDO_RELOADS } from "./terminalShared";

/** The ⎇ chip: the branch it names, its sheet, and the move a pick asks for. */
export function useWorktreeSheet({
  tab, t, agentLabel, status, connected, commandSentAt, transcriptVersion, setTranscriptReload,
}: {
  tab: TabRow;
  t: ReturnType<typeof useT>;
  agentLabel: string;
  status: SessionStatus | null;
  connected: boolean;
  /** When this screen last sent a command (`sendAgentText` waits on it). */
  commandSentAt: MutableRefObject<number>;
  transcriptVersion: MutableRefObject<string | undefined>;
  setTranscriptReload: Dispatch<SetStateAction<number>>;
}) {
  /** The ⎇ chip's sheet: where the agent can move (`null` while asked), the
   * id a move is under way to, and what the last ask or move ran into. */
  const [worktreeSheet, setWorktreeSheet] = useState(false);
  const [worktreeChoices, setWorktreeChoices] = useState<TabWorktrees | null>(null);
  const [worktreeMoving, setWorktreeMoving] = useState("");
  const [worktreeNote, setWorktreeNote] = useState<TranslationKey | "">("");
  /** A status line that names no branch (Codex's): the ⎇ chip reads the one
   * the tab's worktree has from the desktop instead of its generic word. */
  const statusBranch = status?.branch;
  const [cwdBranch, setCwdBranch] = useState<string | undefined>();
  const movable = tab.worktree_movable === true;
  const linkedBranch = tab.worktree?.branch;
  const linkedLabel = tab.worktree?.label;
  useEffect(() => {
    setCwdBranch(undefined);
    if (!movable || statusBranch || linkedBranch || !connected) return;
    let live = true;
    getTabWorktrees(tab.id).then((choices) => {
      if (live) setCwdBranch(choices.worktrees.find((row) => row.id === choices.current)?.branch);
    }, () => {});
    return () => { live = false; };
  }, [tab.id, movable, statusBranch, linkedBranch, linkedLabel, connected]);
  /** The ⎇ chip: the desktop Reader's worktree move, as a sheet. The list
   * is the desktop's (`TabWorktrees`); a pick has the desktop stop the CLI,
   * take the conversation along where it can and restart it there. */
  const openWorktreeSheet = () => {
    setWorktreeNote("");
    setWorktreeChoices(null);
    setWorktreeSheet(true);
    getTabWorktrees(tab.id).then(setWorktreeChoices, (error) => {
      const code = error instanceof ApiError ? error.code : "";
      setWorktreeChoices({ worktrees: [], carries: false });
      setWorktreeNote(code === "desktop_unavailable" ? "mobile.worktree.offline" : "mobile.worktree.unreadable");
    });
  };
  const chooseWorktree = (id: string) => {
    if (worktreeMoving) return;
    if (id === worktreeChoices?.current) {
      setWorktreeSheet(false);
      return;
    }
    setWorktreeNote("");
    setWorktreeMoving(id);
    moveTabWorktree(tab.id, id)
      .then(() => {
        setWorktreeMoving("");
        setWorktreeSheet(false);
        // The agent restarted elsewhere: read its conversation afresh while
        // it comes up, as after an Undo of a Clear.
        commandSentAt.current = Date.now();
        for (const delay of [0, ...UNDO_RELOADS]) {
          window.setTimeout(() => {
            transcriptVersion.current = undefined;
            setTranscriptReload((count) => count + 1);
          }, delay);
        }
      })
      .catch((error) => {
        const code = error instanceof ApiError ? error.code : "";
        setWorktreeMoving("");
        setWorktreeNote(code === "move_failed" ? "terminal.reader.worktreeFailed"
          : code === "tab_busy" ? "mobile.worktree.busy"
          : code === "desktop_unavailable" ? "mobile.worktree.offline"
          : "mobile.worktree.unreadable");
      });
  };
  const worktreeOptions: SheetOption[] = (worktreeChoices?.worktrees ?? []).map((row) => ({
    key: row.id,
    ...worktreeChoiceText({ branch: row.branch, name: row.label, main: row.main }, t),
    current: row.id === worktreeChoices?.current,
    pending: row.id === worktreeMoving,
  }));
  const shownBranch = statusBranch ?? linkedBranch ?? cwdBranch;
  const worktreeSheetView = worktreeSheet && <OptionSheet
      title={t("terminal.reader.worktreeTitle")}
      note={worktreeNote
        ? { text: t(worktreeNote), error: true }
        : worktreeChoices && worktreeChoices.worktrees.length > 0
          ? { text: worktreeMoveNote(worktreeChoices.carries, agentLabel, t) }
          : undefined}
      options={worktreeOptions}
      waiting={t(worktreeChoices === null ? "terminal.reader.worktreeLoading" : worktreeNote ? "mobile.worktree.retry" : "terminal.reader.worktreeNone")}
      busy={worktreeMoving !== ""}
      onPick={chooseWorktree}
      onClose={() => { if (!worktreeMoving) setWorktreeSheet(false); }}
    />;
  return { worktreeSheet, openWorktreeSheet, shownBranch, worktreeSheetView };
}

/** The ⌂/☁ chip's sheet and the move a pick asks for. */
export function useLocationSheet({
  tab, t, agentLabel, commandSentAt, transcriptVersion, setTranscriptReload,
}: {
  tab: TabRow;
  t: ReturnType<typeof useT>;
  agentLabel: string;
  /** When this screen last sent a command (`sendAgentText` waits on it). */
  commandSentAt: MutableRefObject<number>;
  transcriptVersion: MutableRefObject<string | undefined>;
  setTranscriptReload: Dispatch<SetStateAction<number>>;
}) {
  /** The ⌂/☁ chip's sheet, the desktop tab badge's machine menu: the same
   * four as the ⎇ chip's. */
  const [locationSheet, setLocationSheet] = useState(false);
  const [locationChoices, setLocationChoices] = useState<TabLocations | null>(null);
  const [locationMoving, setLocationMoving] = useState("");
  const [locationNote, setLocationNote] = useState<TranslationKey | "">("");
  /** The ⌂/☁ chip: the desktop tab badge's locality menu, as a sheet. The
   * list is the sidecar's (`TabLocations`); a pick has the desktop stop the
   * CLI, carry the conversation over where it can and restart it there. The
   * tab keeps its id, so this view stays on it. */
  const openLocationSheet = () => {
    setLocationNote("");
    setLocationChoices(null);
    setLocationSheet(true);
    getTabLocations(tab.id).then(setLocationChoices, () => {
      setLocationChoices({ locations: [], carries: false });
      setLocationNote("mobile.location.unreadable");
    });
  };
  const chooseLocation = (id: string) => {
    if (locationMoving) return;
    if (id === locationChoices?.current) {
      setLocationSheet(false);
      return;
    }
    setLocationNote("");
    setLocationMoving(id);
    moveTabLocation(tab.id, id)
      .then(() => {
        setLocationMoving("");
        setLocationSheet(false);
        // As after a worktree move: the agent restarted elsewhere.
        commandSentAt.current = Date.now();
        for (const delay of [0, ...UNDO_RELOADS]) {
          window.setTimeout(() => {
            transcriptVersion.current = undefined;
            setTranscriptReload((count) => count + 1);
          }, delay);
        }
      })
      .catch((error) => {
        const code = error instanceof ApiError ? error.code : "";
        setLocationMoving("");
        setLocationNote(code === "move_failed" ? "mobile.location.failed"
          : code === "tab_busy" ? "mobile.worktree.busy"
          : code === "host_offline" ? "mobile.location.hostOffline"
          : code === "desktop_unavailable" ? "mobile.location.offline"
          : "mobile.location.unreadable");
      });
  };
  const locationOptions: SheetOption[] = (locationChoices?.locations ?? []).map((row) => ({
    key: row.id,
    label: row.here ? t("mobile.newTab.thisComputer") : row.primary ? t("mobile.newTab.machinePrimary", { host: row.label }) : row.label,
    ...(row.connected ? {} : { description: t("mobile.newTab.machineOffline") }),
    current: row.id === locationChoices?.current,
    pending: row.id === locationMoving,
  }));
  const locationSheetView = locationSheet && <OptionSheet
      title={t("mobile.location.title")}
      note={locationNote
        ? { text: t(locationNote), error: true }
        : locationChoices && locationChoices.locations.length > 1
          ? { text: t(locationChoices.carries ? "mobile.location.carries" : "mobile.location.fresh", { agent: agentLabel }) }
          : undefined}
      options={locationOptions}
      waiting={t(locationChoices === null ? "mobile.location.loading" : locationNote ? "mobile.location.retry" : "mobile.location.none")}
      busy={locationMoving !== ""}
      onPick={chooseLocation}
      onClose={() => { if (!locationMoving) setLocationSheet(false); }}
    />;
  return { locationSheet, openLocationSheet, locationSheetView };
}
