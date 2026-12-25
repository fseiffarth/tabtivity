// The phone's mode chip: the modes the session has, the sheet that lists them,
// and the Shift+Tab walk to the one tapped.
import { useT } from "../../../../src/lib/i18n";
import { OptionSheet, type SheetOption } from "../../components/OptionSheet";
import { useEffect, useMemo, useRef, useState } from "react";
import { type TabRow } from "../../api";
import { type SessionStatus } from "../../terminal/statusLine";
import { modeChoices, modeFixed, modeOffered, shiftTabKey, shownMode, walkToMode } from "../../terminal/agentModes";
import { type ComposerSend, type ComposerTools } from "./composerTypes";

export function useModeSheet({
  tab, t, status, agentLabel, lang, connected, type, press,
}: {
  tab: TabRow;
  t: ReturnType<typeof useT>;
  status: SessionStatus | null;
  agentLabel: string;
  lang: ComposerTools["lang"];
  connected: boolean;
  type: ComposerSend["type"];
  press: ComposerSend["press"];
}) {
  const [modeSheet, setModeSheet] = useState(false);
  /** The mode a Shift+Tab walk is currently trying to reach. */
  const [switching, setSwitching] = useState("");
  /** A mode the walk went a full cycle without reaching. */
  const [switchFailed, setSwitchFailed] = useState("");
  /** Cancels an in-flight mode walk when the tab changes or the user picks
   * again; the walk reads the status line between presses. */
  const modeWalk = useRef(0);
  const statusRef = useRef<SessionStatus | null>(null);
  useEffect(() => {
    setModeSheet(false);
    setSwitching("");
    setSwitchFailed("");
    return () => {
      // Abandons a mode walk still waiting between two Shift+Tabs.
      modeWalk.current += 1;
    };
  }, [tab.id]);
  // The mode walk reads the status between two presses, outside React's render.
  useEffect(() => { statusRef.current = status; }, [status]);
  /** Shift+Tab — the mode cycle Claude Code, Codex and Qwen Code all bind,
   * encoded the way this family's TUI reads it (`shiftTabKey`). The chip label
   * follows the status line the TUI redraws, so the feedback is real. */
  const shiftTab = shiftTabKey(agentLabel);
  const cycleMode = () => press(shiftTab);
  /** The modes this session has, decided by the mode it is showing with the
   * tab's agent label as the tie-break (and, for a family whose default mode
   * draws no text at all, as the way in). Empty for a session no family
   * claims — the chip then keeps cycling, as before. */
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `lang` re-words the rows
  const modes = useMemo(() => modeChoices(status?.mode, agentLabel), [status?.mode, agentLabel, lang]);
  const activeMode = shownMode(modes, status);
  /** A family whose mode no key here can change (OpenCode's mini interface).
   * The sheet lists its modes as a readout: nothing is pressed, and the chip
   * never cycles into a session that ignores the key. */
  const fixedMode = modeFixed(agentLabel);
  const openModeSheet = () => {
    if (!modeOffered(agentLabel)) return;
    if (modes.length === 0 && !fixedMode) {
      cycleMode();
      return;
    }
    setSwitchFailed("");
    setModeSheet(true);
  };
  /** Walks the Shift+Tab cycle to the tapped mode (`walkToMode`). */
  const applyMode = async (value: string) => {
    if (switching || !connected || fixedMode) return;
    const walk = modeWalk.current + 1;
    modeWalk.current = walk;
    setSwitchFailed("");
    setSwitching(value);
    const outcome = await walkToMode({
      choices: modes,
      value,
      read: () => statusRef.current,
      press: () => type(shiftTab),
      live: () => modeWalk.current === walk,
    });
    if (outcome === "stopped" || modeWalk.current !== walk) return;
    setSwitching("");
    if (outcome === "reached") setModeSheet(false);
    else setSwitchFailed(value);
  };
  const modeOptions: SheetOption[] = modes.map((choice) => ({
    key: choice.value,
    label: choice.label,
    description: choice.description,
    current: choice.value === activeMode,
    pending: choice.value === switching,
  }));
  const failedMode = modes.find((choice) => choice.value === switchFailed);
  const modeSheetView = modeSheet && <OptionSheet
      title={t("terminal.reader.modeTitle")}
      note={failedMode
        ? { text: t("mobile.mode.failed", { mode: failedMode.label }), error: true }
        : fixedMode ? { text: t("mobile.focus.modeFixed") } : undefined}
      options={modeOptions}
      waiting={t(fixedMode ? "mobile.focus.modeFixed" : "mobile.mode.none")}
      busy={switching !== "" || fixedMode}
      onPick={(key) => void applyMode(key)}
      onClose={() => { if (!switching) setModeSheet(false); }}
    />;
  return { modeSheet, modes, activeMode, openModeSheet, modeSheetView };
}
