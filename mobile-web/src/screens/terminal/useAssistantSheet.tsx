// The model of a Tabby chat on the phone: what its head names, and the sheet
// that restarts the chat on another one.
import { useT, type TranslationKey } from "../../../../src/lib/i18n";
import { OptionSheet, type SheetOption } from "../../components/OptionSheet";
import { useEffect, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { ApiError, getAssistantModels, switchAssistantModel, type AssistantModels, type TabRow } from "../../api";
import { isUntested } from "../../../../src/lib/untested";
import { UNDO_RELOADS } from "./terminalShared";

export function useAssistantSheet({
  tab, t, bare, commandSentAt, transcriptVersion, setTranscriptReload,
}: {
  tab: TabRow;
  t: ReturnType<typeof useT>;
  /** A chat of the assistant scope: the only one whose rows are read. */
  bare: boolean;
  /** When this screen last sent a command (`sendAgentText` waits on it). */
  commandSentAt: MutableRefObject<number>;
  transcriptVersion: MutableRefObject<string | undefined>;
  setTranscriptReload: Dispatch<SetStateAction<number>>;
}) {
  /** A Tabby chat's model chip: its `/model` is off, so the sheet lists what
   * the desktop's own chip lists and a pick restarts the chat on it. */
  const [assistantSheet, setAssistantSheet] = useState(false);
  const [assistantModels, setAssistantModels] = useState<AssistantModels | null>(null);
  const [assistantSwitching, setAssistantSwitching] = useState("");
  const [assistantNote, setAssistantNote] = useState<TranslationKey | "">("");
  useEffect(() => {
    setAssistantSheet(false);
    setAssistantModels(null);
  }, [tab.id]);
  // A Tabby chat's head names its model: read the rows once per chat, quietly
  // (the sheet asks again when it opens, and says what went wrong).
  useEffect(() => {
    if (!bare) return;
    let live = true;
    getAssistantModels(tab.id).then((models) => {
      if (live) setAssistantModels((now) => now ?? models);
    }, () => undefined);
    return () => { live = false; };
  }, [bare, tab.id]);

  const openAssistantSheet = () => {
    setAssistantNote("");
    setAssistantModels(null);
    setAssistantSheet(true);
    getAssistantModels(tab.id).then(setAssistantModels, (error) => {
      const code = error instanceof ApiError ? error.code : "";
      setAssistantModels({ models: [] });
      setAssistantNote(code === "desktop_unavailable" ? "mobile.assistantModel.offline" : "terminal.reader.assistantModelFailed");
    });
  };
  const chooseAssistantModel = (model: string) => {
    if (assistantSwitching) return;
    if (model === assistantModels?.current) {
      setAssistantSheet(false);
      return;
    }
    setAssistantNote("");
    setAssistantSwitching(model);
    switchAssistantModel(tab.id, model)
      .then(() => {
        setAssistantSwitching("");
        setAssistantSheet(false);
        // The chat restarted on the new model: show it on the chip at once and
        // read its conversation afresh while it comes up, as after a move.
        setAssistantModels((now) => (now ? { ...now, current: model } : now));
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
        setAssistantSwitching("");
        setAssistantNote(code === "tab_busy" ? "mobile.assistantModel.busy"
          : code === "desktop_unavailable" ? "mobile.assistantModel.offline"
          : "terminal.reader.assistantModelFailed");
      });
  };
  const assistantOptionRows: SheetOption[] = (assistantModels?.models ?? []).map((model) => ({
    key: model.id,
    label: model.label,
    description: model.description,
    current: model.id === assistantModels?.current,
    pending: model.id === assistantSwitching,
  }));
  const assistantSheetView = assistantSheet && <OptionSheet
      title={t("terminal.reader.modelTitle")}
      note={assistantNote
        ? { text: t(assistantNote), error: true }
        : assistantModels && assistantModels.models.length > 0
          ? { text: t("terminal.reader.assistantModelNote") + (isUntested("mobile.facts.assistantModel") ? ` · ${t("mobile.focus.untested")}` : "") }
          : undefined}
      options={assistantOptionRows}
      waiting={t(assistantModels === null ? "terminal.reader.assistantModelLoading" : "terminal.reader.assistantModelNone")}
      busy={assistantSwitching !== ""}
      onPick={chooseAssistantModel}
      onClose={() => { if (!assistantSwitching) setAssistantSheet(false); }}
    />;
  return { assistantSheet, assistantModels, openAssistantSheet, assistantSheetView };
}
