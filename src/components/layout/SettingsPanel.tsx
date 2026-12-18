import { HOW_TO_START_STEPS, focusModeTip } from "../../lib/shortcuts/hints";
import { useModalFocus } from "../../hooks/useModalFocus";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  useSettingsStore,
  clampZoom,
  MIN_UI_ZOOM,
  MAX_UI_ZOOM,
  ZOOM_STEPS,
  normalizeUiStyle,
} from "../../stores/settings";
import { RootMcpSecurity } from "./RootMcpSecurity";
import { CopilotCompletionCard } from "./CopilotCompletionCard";
import { UntestedTag } from "../common/UntestedTag";
import { SLEEP_TABS_CHOICES_MIN, SLEEP_TABS_DEFAULT_MIN } from "../../lib/sleepWhenHidden";
import {
  STOP_AGENT_TABS_CAP_CHOICES,
  STOP_AGENT_TABS_CAP_DEFAULT,
  STOP_AGENT_TABS_IDLE_CHOICES_MIN,
  STOP_AGENT_TABS_IDLE_DEFAULT_MIN,
  STOP_AGENT_TABS_MIN_FREE_CHOICES_MB,
  STOP_AGENT_TABS_MIN_FREE_DEFAULT_MB,
  stopSettingMenu,
} from "../../lib/agents/agentTabStop";
import { AGENT_SCROLLBACK_ROWS, SHELL_SCROLLBACK_CHOICES, shellScrollbackRows } from "../../lib/terminal/scrollback";
import { experimentalEnabled } from "../../lib/experimental";
import { isDetachedWindow } from "../../stores/detachedContext";
import { TabCostList } from "./TabCostList";
import { usePowerStore, useEnergySaver } from "../../stores/power";
import { useProjectsStore } from "../../stores/projects";
import { DEFAULT_MIN_SUBWINDOW_PX, useTabsStore } from "../../stores/tabs";
import { firstGroup, subtreeName } from "../../stores/tabs/layoutTree";
import { setZoomFromLayout } from "../../stores/detached";
import { DEFAULT_MAIL_CHECK_MIN } from "../../lib/mail";
import { ThemeCustomizerDialog } from "./ThemeCustomizer";
import type {
  ArchivedProject,
  CalendarViewKind,
  KeyboardChord,
  ProjectEntry,
  Theme,
  UnsyncedReport,
  VmDoctorReport,
} from "../../types";
import { THEMES, UI_STYLES } from "../../types";
import type { LinkOpenTarget } from "../../types/browser";
import { summarizeScaffoldRepair, type ProjectScaffoldRepair } from "../../lib/projects/scaffold";
import { providerName } from "../projects/projectTypeTags";
import { GitTokenScopes, tokenPageUrl } from "../common/GitTokenScopes";
import { OPEN_STATS_EVENT } from "../stats/StatsRecapHost";
import {
  LONE_SUPER,
  SHORTCUT_DEFS,
  SHORTCUT_GROUPS,
  UNBOUND,
  chordFromEvent,
  chordLabel,
  findConflicts,
  forPlatformKeys,
  isUnbound,
  modifierLabel,
  resolveChord,
  type ShortcutAction,
  type ShortcutDef,
  type ShortcutMap,
} from "../../lib/shortcuts/shortcuts";
import {
  STEERING_BINDINGS,
  STEERING_BINDING_SECTIONS,
  STEERING_KEYS_PER_ACTION,
  findSteeringConflicts,
  steeringKeyFromEvent,
  steeringKeyLabel,
  steeringKeys,
  type SteeringAction,
  type SteeringBindingDef,
  type SteeringKeyMap,
} from "../../lib/shortcuts/steeringBindings";
import { livePanelToggleLabel } from "../../lib/shortcuts/shortcutHint";
import { AgentsPanel } from "../settings/AgentsPanel";
import { FileTypeSettings } from "../settings/FileTypeSettings";
import { GlobalAppsSettings } from "../settings/GlobalAppsSettings";
import { OllamaPanel } from "../settings/OllamaPanel";
import { RemoteHostsSettings } from "../settings/RemoteHostsSettings";
import { Dropdown } from "../common/Dropdown";
import { AssistantSettings } from "../assistant/AssistantSettings";
import { VoiceSettings } from "./VoiceSettings";
import { CheckpointsSettings } from "./CheckpointsSettings";
import { voiceInputOffered } from "../../lib/voice/desktopVoice";
import { PasswordInput } from "../common/PasswordInput";
import { MAX_GIT_HOSTS, hostProvider, saveGitHosts, useGitHosts, type GitHostEdit, type GitHostEntry } from "../../lib/gitHosts";
import { useT, LANGUAGES, type Language, type TranslationKey } from "../../lib/i18n";
import { revealSetting, searchTerms } from "./settingsSearch";
import {
  SETTINGS_GROUPS,
  anchorOf,
  isMainSection,
  pageLabelKey,
  pageValue,
  searchSettings,
  sectionOfAnchor,
  type MainSection,
  type NavEntry,
  type SettingsPanelKind,
} from "./settingsIndex";
import { storageKey } from "../../lib/brand";
import { readJson, writeJson } from "../../lib/persist";

export type { SettingsPanelKind } from "./settingsIndex";
import { useUse24h } from "../../lib/timeFormat";
import { IS_HOST_WINDOWS, IS_LINUX, IS_MAC, IS_WINDOWS, PLATFORM } from "../../lib/platform";
import { localSessionBackendOn } from "../../lib/terminal/localSessions";
import { PersistLocalSessionsToggle, WindowsSessionHostToggle } from "./WindowsSessionHostToggle";
import { runInstallInTab } from "../../lib/installCommand";
import { useHintsStore } from "../../stores/hints";
import { canConnectVpnSilently } from "../../lib/remote/vpn/vpnConnect";
import { setVpnAutoConnect, vpnUsernameFor } from "../../lib/remote/vpn/vpnAutoConnect";
import type { StoredVpnConfig } from "../../types";
import { MobileSettings } from "../mobile/MobileSettings";
import { ServerSettings } from "../server/ServerSettings";
import { UpdatesPanel } from "./UpdatesPanel";
import { DEFAULT_PDF_MARKUP_APPLY, DEFAULT_PDF_MARKUP_APPLY_INSTRUCTION, DEFAULT_PDF_MARKUP_ASK, DEFAULT_PDF_MARKUP_INSTRUCTION, MAX_PDF_MARKUP_PROMPT, PDF_MARKUP_ASK_STOPS, pdfMarkupAsk, pdfMarkupInstruction } from "../../lib/viewers/pdfMarkup";
import { BugIcon, CloseIcon, PlayIcon, WarningIcon } from "../common/icons/Icon";
import {
  SETTINGS_ANCHORS,
  SettingRow,
  SettingsCard,
  SettingsAdvanced,
  SettingsHeader,
  SettingsList,
  SettingsSection,
  SettingsNavigation,
  ToggleCard,
  ToggleRow,
} from "./settingsUi";
import { ErrorNote } from "../common/ErrorNote";
import { usePoll, type PollRun } from "../../lib/usePoll";
import { useCanPark } from "../../lib/workspaceCaps";
import { openExternalUrl } from "../../lib/externalLinks";

// The workspace-layout help text. The key is the one that works here, from
// `livePanelToggleLabel` (unless rebound): a lone Super on a Linux desktop that leaves it to the
// window, F9 where the shell claims Super (GNOME, KDE) and on Windows (the lone
// Win key is OS-reserved — Start opens on release, see useKeyboard). On macOS
// the Meta key is reserved for Cmd shortcuts, so the lone-key toggle is
// disabled — there the panels stay reachable via the cursor-to-edge reveal.
function workspaceLayoutIntro(t: ReturnType<typeof useT>): string {
  return IS_MAC
    ? t("help.workspaceLayout.introMac")
    : t("help.workspaceLayout.introOther", { key: livePanelToggleLabel() });
}

/** One Mark up prompt of the desktop PDF viewer (Settings → PDF markup): a
 *  free-text field that starts from the default, kept as typed; Use the
 *  default clears it (`undefined` = the default). */
function PdfMarkupPromptCard({ id, label, help, value, fallback, onChange }: {
  id: string;
  label: string;
  help: string;
  value: string | undefined;
  fallback: string;
  onChange: (value: string | undefined) => void;
}) {
  const t = useT();
  const custom = value?.trim() ? value : undefined;
  return (
    <SettingsCard>
      <label className="settings-card-label" htmlFor={id}>{label}</label>
      <textarea
        id={id}
        className="settings-prompt-text"
        rows={4}
        maxLength={MAX_PDF_MARKUP_PROMPT}
        value={custom ?? fallback}
        onChange={(e) => {
          const next = e.target.value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
          onChange(next.trim() && next.trim() !== fallback ? next : undefined);
        }}
      />
      <p className="settings-help">{help}</p>
      <div className="settings-link-row">
        <button type="button" className="settings-btn sm" disabled={custom === undefined} onClick={() => onChange(undefined)}>
          {t("settings.pdfMarkupReset")}
        </button>
      </div>
    </SettingsCard>
  );
}

/** Settings → PDF markup's asking dial: how often a Submit lets the agent
 *  stop to ask about a mark, five stops from Ask always to Never ask. The
 *  backend words each stop (`markup::ASK_LINES`) and puts it after the
 *  prompt; the phone keeps its own dial. */
function PdfMarkupAskCard({ value, onChange }: { value: number; onChange: (stop: number) => void }) {
  const t = useT();
  const stop = t(`markup.ask.stop${value}` as TranslationKey);
  return (
    <SettingRow
      label={<>{t("markup.ask.label")} <UntestedTag id="desktop.markup.ask" /></>}
      htmlFor="pdf-markup-ask"
      control={
        <span className="settings-ask-dial">
          <input
            id="pdf-markup-ask"
            type="range"
            min={0}
            max={PDF_MARKUP_ASK_STOPS - 1}
            step={1}
            value={value}
            aria-valuetext={stop}
            onChange={(e) => onChange(Number(e.target.value))}
          />
          <output htmlFor="pdf-markup-ask">{stop}</output>
        </span>
      }
      help={<>{t(`markup.ask.hint${value}` as TranslationKey)} {t("markup.ask.help")}</>}
    />
  );
}

/**
 * One sentence in Layout, Linux only: this desktop cannot hide other apps'
 * windows on a project switch. Project switching promises to swap the apps
 * with the project, and on XFCE, KDE Wayland or a desktop whose X connection
 * failed (the `null` and `kde-wayland` backends) it silently leaves every
 * window where it was — the user should read that here rather than conclude
 * the feature is broken. Renders nothing until the backend answers, when it
 * can park, and when the command is missing (a backend older than this
 * frontend). Not on Windows or macOS, whose backends always park. Single
 * windows a parking desktop still can't hide (native Wayland ones) are
 * explained in the side panel's Apps view, not here.
 */
export function WorkspaceParkingNote() {
  const t = useT();
  const canPark = useCanPark();
  if (PLATFORM !== "linux" || canPark !== false) return null;
  return (
    <SettingsCard>
      <p className="settings-help">
        {t("settings.workspaceNoParking")} <UntestedTag id="settings.workspaceNoParking" />
      </p>
    </SettingsCard>
  );
}

/** Machine-wide VM prerequisites, using the same doctor and root-tab install
 *  command as the project creation dialog. */
function VmInstallSettings() {
  const t = useT();
  const [doctor, setDoctor] = useState<VmDoctorReport | null>(null);
  const [error, setError] = useState(false);
  const [installing, setInstalling] = useState(false);

  const check = useCallback((stale: () => boolean) =>
    invoke<VmDoctorReport>("vm_doctor")
      .then((report) => {
        if (stale()) return;
        setDoctor(report);
        setError(false);
        if (!report.install_command) setInstalling(false);
      })
      .catch(() => { if (!stale()) setError(true); }), []);
  useEffect(() => {
    let live = true;
    void check(() => !live);
    return () => { live = false; };
  }, [installing, check]);
  // While an install runs: re-check every 3 s with the window in front.
  const pollCheck = useCallback((poll: PollRun) => check(() => poll.stopped), [check]);
  usePoll(pollCheck, 3000, { enabled: installing, immediate: false });

  return (
    <SettingRow
      label={<>{t("settings.vmPrerequisites")} <UntestedTag id="settings.vmPrerequisites" /></>}
      control={doctor?.install_command ? (
        <button
          type="button"
          className="settings-btn"
          onClick={() => {
            setInstalling(true);
            runInstallInTab(t("projectDialog.vmInstallLabel"), doctor.install_command!, IS_HOST_WINDOWS ? "default" : "bash");
          }}
        >
          {t("projectDialog.vmInstallBtn")}
        </button>
      ) : null}
      help={error
        ? t("settings.vmCheckFailed")
        : doctor === null
          ? t("settings.vmChecking")
          : doctor.ok
            ? t("settings.vmReady")
            : doctor.reasons.join(" ")}
    />
  );
}

/** Every sub-panel takes the same two: `onBack` returns to the main panel,
 *  `onClose` dismisses the whole dialog. Optional because the panels are also
 *  rendered standalone in tests. */
interface SubPanelProps {
  onBack: () => void;
  onClose?: () => void;
}

interface HelpItem {
  termKey: TranslationKey;
  descKey: TranslationKey;
}

interface HelpSection {
  titleKey: TranslationKey;
  hasIntro?: boolean;
  items: HelpItem[];
}

/**
 * The Feature Guide's contents, in reading order: the window itself, then
 * projects, then what runs in a tab and an agent tab's Chat, then the surfaces
 * that are their own applications, then everything that leaves this machine
 * (remote hosts, then the phone), then the rest. One row per capability, not
 * per button.
 * Terms and descriptions are i18n keys (`help.<section>.item<N>.term|desc`) —
 * add a row here and its two keys in every language block.
 */
const HELP_SECTIONS: HelpSection[] = [
  {
    titleKey: "help.workspaceLayout.title",
    hasIntro: true,
    items: [
      { termKey: "help.workspaceLayout.item1.term", descKey: "help.workspaceLayout.item1.desc" },
      { termKey: "help.workspaceLayout.item2.term", descKey: "help.workspaceLayout.item2.desc" },
      { termKey: "help.workspaceLayout.item3.term", descKey: "help.workspaceLayout.item3.desc" },
      { termKey: "help.workspaceLayout.item4.term", descKey: "help.workspaceLayout.item4.desc" },
      { termKey: "help.workspaceLayout.item5.term", descKey: "help.workspaceLayout.item5.desc" },
      { termKey: "help.workspaceLayout.item6.term", descKey: "help.workspaceLayout.item6.desc" },
    ],
  },
  {
    titleKey: "help.projects.title",
    items: [
      { termKey: "help.projects.item1.term", descKey: "help.projects.item1.desc" },
      { termKey: "help.projects.item2.term", descKey: "help.projects.item2.desc" },
      { termKey: "help.projects.item3.term", descKey: "help.projects.item3.desc" },
      { termKey: "help.projects.item4.term", descKey: "help.projects.item4.desc" },
      { termKey: "help.projects.item5.term", descKey: "help.projects.item5.desc" },
      { termKey: "help.projects.item6.term", descKey: "help.projects.item6.desc" },
    ],
  },
  {
    titleKey: "help.aiTerminals.title",
    items: [
      { termKey: "help.aiTerminals.item1.term", descKey: "help.aiTerminals.item1.desc" },
      { termKey: "help.aiTerminals.item2.term", descKey: "help.aiTerminals.item2.desc" },
      { termKey: "help.aiTerminals.item3.term", descKey: "help.aiTerminals.item3.desc" },
      { termKey: "help.aiTerminals.item4.term", descKey: "help.aiTerminals.item4.desc" },
      { termKey: "help.aiTerminals.item5.term", descKey: "help.aiTerminals.item5.desc" },
      { termKey: "help.aiTerminals.item6.term", descKey: "help.aiTerminals.item6.desc" },
      { termKey: "help.aiTerminals.item7.term", descKey: "help.aiTerminals.item7.desc" },
      { termKey: "help.aiTerminals.item8.term", descKey: "help.aiTerminals.item8.desc" },
    ],
  },
  {
    titleKey: "help.agentChat.title",
    items: [
      { termKey: "help.agentChat.item1.term", descKey: "help.agentChat.item1.desc" },
      { termKey: "help.agentChat.item2.term", descKey: "help.agentChat.item2.desc" },
      { termKey: "help.agentChat.item3.term", descKey: "help.agentChat.item3.desc" },
      { termKey: "help.agentChat.item4.term", descKey: "help.agentChat.item4.desc" },
      { termKey: "help.agentChat.item5.term", descKey: "help.agentChat.item5.desc" },
      { termKey: "help.agentChat.item6.term", descKey: "help.agentChat.item6.desc" },
      { termKey: "help.agentChat.item7.term", descKey: "help.agentChat.item7.desc" },
      { termKey: "help.agentChat.item8.term", descKey: "help.agentChat.item8.desc" },
    ],
  },
  {
    titleKey: "help.filesViewers.title",
    items: [
      { termKey: "help.filesViewers.item1.term", descKey: "help.filesViewers.item1.desc" },
      { termKey: "help.filesViewers.item2.term", descKey: "help.filesViewers.item2.desc" },
      { termKey: "help.filesViewers.item3.term", descKey: "help.filesViewers.item3.desc" },
      { termKey: "help.filesViewers.item4.term", descKey: "help.filesViewers.item4.desc" },
      { termKey: "help.filesViewers.item5.term", descKey: "help.filesViewers.item5.desc" },
      { termKey: "help.filesViewers.item6.term", descKey: "help.filesViewers.item6.desc" },
    ],
  },
  {
    titleKey: "help.mailCalendar.title",
    items: [
      { termKey: "help.mailCalendar.item1.term", descKey: "help.mailCalendar.item1.desc" },
      { termKey: "help.mailCalendar.item2.term", descKey: "help.mailCalendar.item2.desc" },
      { termKey: "help.mailCalendar.item3.term", descKey: "help.mailCalendar.item3.desc" },
      { termKey: "help.mailCalendar.item4.term", descKey: "help.mailCalendar.item4.desc" },
    ],
  },
  {
    titleKey: "help.remoteMachines.title",
    items: [
      { termKey: "help.remoteMachines.item1.term", descKey: "help.remoteMachines.item1.desc" },
      { termKey: "help.remoteMachines.item2.term", descKey: "help.remoteMachines.item2.desc" },
      { termKey: "help.remoteMachines.item3.term", descKey: "help.remoteMachines.item3.desc" },
      { termKey: "help.remoteMachines.item4.term", descKey: "help.remoteMachines.item4.desc" },
      { termKey: "help.remoteMachines.item5.term", descKey: "help.remoteMachines.item5.desc" },
      { termKey: "help.remoteMachines.item6.term", descKey: "help.remoteMachines.item6.desc" },
    ],
  },
  {
    titleKey: "help.phone.title",
    items: [
      { termKey: "help.phone.item1.term", descKey: "help.phone.item1.desc" },
      { termKey: "help.phone.item2.term", descKey: "help.phone.item2.desc" },
      { termKey: "help.phone.item3.term", descKey: "help.phone.item3.desc" },
      { termKey: "help.phone.item4.term", descKey: "help.phone.item4.desc" },
      { termKey: "help.phone.item5.term", descKey: "help.phone.item5.desc" },
      { termKey: "help.phone.item6.term", descKey: "help.phone.item6.desc" },
      { termKey: "help.phone.item7.term", descKey: "help.phone.item7.desc" },
    ],
  },
  {
    titleKey: "help.settingsExtras.title",
    items: [
      { termKey: "help.settingsExtras.item1.term", descKey: "help.settingsExtras.item1.desc" },
      { termKey: "help.settingsExtras.item2.term", descKey: "help.settingsExtras.item2.desc" },
      { termKey: "help.settingsExtras.item3.term", descKey: "help.settingsExtras.item3.desc" },
      { termKey: "help.settingsExtras.item4.term", descKey: "help.settingsExtras.item4.desc" },
    ],
  },
];

/** What the shortcuts panel is capturing: a chord, or one of a steering
 *  action's key slots. */
type ShortcutCapture =
  | { kind: "chord"; action: ShortcutAction }
  | { kind: "steer"; action: SteeringAction; slot: number };

/**
 * Group L / #62 — let the user rebind every key: the app's chords, one boxed
 * list per `SHORTCUT_GROUPS` section (the cheat sheet's grouping, driven
 * entirely by each def's `group`), then the keys inside steering mode, one
 * list per level (`STEERING_BINDING_SECTIONS`). Click a key button to enter
 * capture mode; the next non-modifier keydown is stored as the override
 * (`settings.keyboard_shortcuts` / `settings.steering_keys`). × turns a chord
 * off or drops one steering key; "Reset" brings a row's defaults back; "Reset
 * all" clears both maps. A colliding capture is still stored — the user may
 * mean to fix the other action next — and both rows wear the warning until one
 * moves (`findConflicts` / `findSteeringConflicts`).
 */
function ShortcutsSettings({ onBack, onClose }: SubPanelProps) {
  const t = useT();
  const { settings, updateSettings } = useSettingsStore();
  const overrides = (settings?.keyboard_shortcuts ?? {}) as ShortcutMap;
  const steerOverrides = (settings?.steering_keys ?? {}) as SteeringKeyMap;
  const [capturing, setCapturing] = useState<ShortcutCapture | null>(null);

  const saveMap = (next: ShortcutMap) => {
    void updateSettings({ keyboard_shortcuts: next as Record<string, KeyboardChord> });
  };
  const saveSteerMap = (next: SteeringKeyMap) => {
    void updateSettings({ steering_keys: next as Record<string, string[]> });
  };

  const rebind = (action: ShortcutAction, chord: KeyboardChord) => {
    saveMap({ ...overrides, [action]: chord });
  };

  const reset = (action: ShortcutAction) => {
    const next = { ...overrides };
    delete next[action];
    saveMap(next);
  };

  /** Put `key` in slot `slot` of the action's list (null drops the slot). */
  const setSteerKey = (action: SteeringAction, slot: number, key: string | null) => {
    const keys = [...steeringKeys(action, steerOverrides)];
    if (key === null) keys.splice(slot, 1);
    else keys[Math.min(slot, keys.length)] = key;
    saveSteerMap({ ...steerOverrides, [action]: keys.filter((k, i) => keys.indexOf(k) === i) });
  };

  const resetSteer = (action: SteeringAction) => {
    const next = { ...steerOverrides };
    delete next[action];
    saveSteerMap(next);
  };

  const hasOverrides = Object.keys(overrides).length > 0 || Object.keys(steerOverrides).length > 0;
  const conflicts = findConflicts(overrides);
  const steerConflicts = findSteeringConflicts(steerOverrides);
  const labelOf = (action: ShortcutAction) => {
    const def = SHORTCUT_DEFS.find((d) => d.action === action);
    return def ? t(def.labelKey) : action;
  };
  const steerLabelOf = (action: SteeringAction) => {
    const def = STEERING_BINDINGS.find((d) => d.action === action);
    return def ? t(def.labelKey) : action;
  };

  // While capturing, the next real key sets the binding. Capture at the window
  // level (capture phase, ahead of steering's document listener) so the
  // keystroke is grabbed even though our button, not a terminal, has focus;
  // ignore lone modifiers so the user can hold them. Escape cancels a chord
  // capture but is stored as a steering key — it is one of the mode's own. A
  // lone Super tap (press and release, nothing between) is a chord of its own
  // for the actions that allow it (`loneSuper`), on Linux only.
  useEffect(() => {
    if (!capturing) return;
    const loneSuperOk =
      PLATFORM === "linux" &&
      capturing.kind === "chord" &&
      !!SHORTCUT_DEFS.find((d) => d.action === capturing.action)?.loneSuper;
    let superAlone = false;
    const isSuper = (k: string) => k === "Meta" || k === "Super" || k === "OS";
    const onKey = (e: KeyboardEvent) => {
      if (capturing.kind === "steer") {
        const key = steeringKeyFromEvent(e);
        if (!key) return; // lone modifier — keep waiting
        e.preventDefault();
        e.stopPropagation();
        setSteerKey(capturing.action, capturing.slot, key);
        setCapturing(null);
        return;
      }
      if (e.key === "Escape") {
        // Only the capture ends — not steering's settings region, whose
        // Escape would close the dialog.
        e.preventDefault();
        e.stopPropagation();
        setCapturing(null);
        return;
      }
      superAlone = isSuper(e.key) && !e.repeat ? true : isSuper(e.key) && superAlone;
      const chord = chordFromEvent(e);
      if (!chord) return; // lone modifier — keep waiting
      e.preventDefault();
      e.stopPropagation();
      rebind(capturing.action, chord);
      setCapturing(null);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!loneSuperOk || capturing.kind !== "chord" || !isSuper(e.key) || !superAlone) return;
      e.preventDefault();
      e.stopPropagation();
      rebind(capturing.action, LONE_SUPER);
      setCapturing(null);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturing, overrides, steerOverrides]);

  const isCapturing = (c: ShortcutCapture) =>
    !!capturing &&
    capturing.kind === c.kind &&
    capturing.action === c.action &&
    (c.kind === "chord" || (capturing.kind === "steer" && capturing.slot === c.slot));
  const toggleCapture = (c: ShortcutCapture) => setCapturing(isCapturing(c) ? null : c);

  // One boxed-list entry: the capture/off/reset row, plus the conflict
  // warning line when its effective chord collides with another.
  const renderRow = (def: ShortcutDef) => {
    const active = isCapturing({ kind: "chord", action: def.action });
    const effective = resolveChord(def.action, overrides);
    const isCustom = !!overrides[def.action];
    const clash = conflicts.get(def.action);
    return (
      <div className="shortcut-entry" key={def.action}>
        <div className="settings-row shortcut-row">
          <span className="settings-role-label">
            {t(def.labelKey)}
            {def.untested && <> <UntestedTag id={def.untested} /></>}
          </span>
          <button
            type="button"
            className={`shortcut-capture-btn${active ? " capturing" : ""}`}
            onClick={() => toggleCapture({ kind: "chord", action: def.action })}
            title={t("shortcuts.captureTitle")}
          >
            {active ? t("shortcuts.pressKeys") : chordLabel(effective)}
          </button>
          <button
            type="button"
            className="settings-btn sm icon"
            disabled={isUnbound(effective)}
            onClick={() => rebind(def.action, UNBOUND)}
            title={t("shortcuts.unbind")}
            aria-label={t("shortcuts.unbind")}
          >
            <CloseIcon />
          </button>
          <button
            type="button"
            className="settings-btn sm"
            disabled={!isCustom}
            onClick={() => reset(def.action)}
            title={t("shortcuts.resetTitle")}
          >
            {t("common.reset")}
          </button>
        </div>
        {clash && (
          <div className="shortcut-conflict">
            <WarningIcon /> {t("shortcuts.conflict", { actions: clash.map(labelOf).join(", ") })}
          </div>
        )}
      </div>
    );
  };

  // A steering action: one capture button per key slot (an empty slot adds a
  // key), × on each bound key, Reset back to the defaults.
  const renderSteerRow = (def: SteeringBindingDef) => {
    const keys = steeringKeys(def.action, steerOverrides);
    const isCustom = !!steerOverrides[def.action];
    const clash = steerConflicts.get(def.action);
    const slots = Array.from({ length: Math.min(keys.length + 1, STEERING_KEYS_PER_ACTION) }, (_, i) => i);
    return (
      <div className="shortcut-entry" key={def.action}>
        <div className="settings-row shortcut-row">
          <span className="settings-role-label">{t(def.labelKey)}</span>
          {slots.map((slot) => {
            const c: ShortcutCapture = { kind: "steer", action: def.action, slot };
            const active = isCapturing(c);
            const key = keys[slot];
            return (
              <span className="shortcut-steer-key" key={slot}>
                <button
                  type="button"
                  className={`shortcut-capture-btn narrow${active ? " capturing" : ""}`}
                  onClick={() => toggleCapture(c)}
                  title={key ? t("shortcuts.captureTitle") : t("shortcuts.addKey")}
                >
                  {active ? t("shortcuts.pressKey") : key ? steeringKeyLabel(key) : "+"}
                </button>
                {key && (
                  <button
                    type="button"
                    className="settings-btn sm icon"
                    onClick={() => setSteerKey(def.action, slot, null)}
                    title={t("shortcuts.unbind")}
                    aria-label={t("shortcuts.unbind")}
                  >
                    <CloseIcon />
                  </button>
                )}
              </span>
            );
          })}
          <button
            type="button"
            className="settings-btn sm"
            disabled={!isCustom}
            onClick={() => resetSteer(def.action)}
            title={t("shortcuts.resetTitle")}
          >
            {t("common.reset")}
          </button>
        </div>
        {clash && (
          <div className="shortcut-conflict">
            <WarningIcon /> {t("shortcuts.conflict", { actions: clash.map(steerLabelOf).join(", ") })}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <SettingsHeader title={t("nav.shortcuts.title")} onBack={onBack} onClose={onClose} />
      <div className="dialog-scroll">
      <p className="settings-help">
        {t("shortcuts.help")} <UntestedTag id="shortcuts.rebindAll" />
      </p>
      <div className="settings-link-row">
        <button
          type="button"
          className="settings-btn sm"
          disabled={!hasOverrides}
          onClick={() => void updateSettings({ keyboard_shortcuts: {}, steering_keys: {} })}
          title={t("shortcuts.resetAllTitle")}
        >
          {t("shortcuts.resetAll")}
        </button>
      </div>
      {SHORTCUT_GROUPS.map((g) => (
        <SettingsSection title={t(g.labelKey)} key={g.id}>
          <SettingsList boxed>
            {SHORTCUT_DEFS.filter((d) => d.group === g.id).map(renderRow)}
          </SettingsList>
        </SettingsSection>
      ))}
      {/* The steering keys, one list per level; the first carries the
          explanation (the sections' own heading/help pair, no extra chrome). */}
      {STEERING_BINDING_SECTIONS.map((sec, i) => (
        <SettingsSection
          title={`${t("shortcuts.steeringTitle")} · ${t(sec.labelKey)}`}
          help={
            i === 0
              ? t("shortcuts.steeringHelp", { chord: chordLabel(resolveChord("steeringMode", overrides)) })
              : undefined
          }
          key={sec.scope}
        >
          <SettingsList boxed>
            {STEERING_BINDINGS.filter((d) => d.scopes[0] === sec.scope).map(renderSteerRow)}
          </SettingsList>
        </SettingsSection>
      ))}
      </div>
    </>
  );
}

/**
 * Git hosting: one profile URL and one default access token per hosting
 * service (`lib/gitHosts`), first = default. Each token is offered only to its
 * own host; a project can still override it from its pill menu (Git
 * hosting…). Tokens go straight to the keyring and never come back here: a row
 * only knows whether one is stored. Saves on blur / Enter, like every field
 * here.
 */
type GitHostRow = { key: number; profileUrl: string; token: string; hasToken: boolean; clearToken: boolean };

let gitHostRowKey = 0;
const blankGitHostRow = (): GitHostRow => ({ key: ++gitHostRowKey, profileUrl: "", token: "", hasToken: false, clearToken: false });

/** The backend's list as rows, keeping each matching row's key and token
 *  draft (a save can land while the next field is being typed in) and any
 *  blank row still being filled in. */
function mergeGitHostRows(prev: GitHostRow[] | null, hosts: GitHostEntry[]): GitHostRow[] {
  const pool = [...(prev ?? [])];
  const rows = hosts.map((h) => {
    const at = pool.findIndex((r) => r.profileUrl.trim() === h.profile_url);
    const old = at >= 0 ? pool.splice(at, 1)[0] : undefined;
    return {
      key: old?.key ?? ++gitHostRowKey,
      profileUrl: old?.profileUrl ?? h.profile_url,
      token: old?.token ?? "",
      hasToken: h.has_token,
      clearToken: false,
    };
  });
  const merged = [...rows, ...pool.filter((r) => !r.profileUrl.trim())];
  return merged.length > 0 ? merged : [blankGitHostRow()];
}

function GitHostingSettings({ onBack, onClose }: SubPanelProps) {
  const t = useT();
  const hosts = useGitHosts();
  const [rows, setRows] = useState<GitHostRow[] | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  // Seed (and re-seed after any save, here or in another window) from the
  // backend's list.
  useEffect(() => {
    if (hosts === null) return;
    setRows((prev) => mergeGitHostRows(prev, hosts));
  }, [hosts]);

  const patchRow = (key: number, patch: Partial<GitHostRow>) =>
    setRows((prev) => (prev ?? []).map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const save = async (next: GitHostRow[]) => {
    const edits: GitHostEdit[] = next
      .filter((r) => r.profileUrl.trim())
      .map((r) => ({
        profileUrl: r.profileUrl.trim(),
        token: r.token.trim() || undefined,
        clearToken: r.clearToken && !r.token.trim(),
      }));
    // The token drafts this save sends, cleared once it lands (a draft typed
    // meanwhile differs and stays).
    const sent = new Map(next.filter((r) => r.token.trim()).map((r) => [r.key, r.token]));
    setSaving(true);
    setError("");
    try {
      await saveGitHosts(edits);
      setRows((prev) => (prev ?? []).map((r) => (sent.get(r.key) === r.token ? { ...r, token: "" } : r)));
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  // Save only when something would change: a blur on an untouched row is free.
  const commit = () => {
    if (!rows || hosts === null) return;
    const listed = rows.filter((r) => r.profileUrl.trim());
    const changed =
      listed.length !== hosts.length ||
      listed.some((r, i) => r.profileUrl.trim() !== hosts[i]?.profile_url || r.token.trim() || r.clearToken);
    if (changed) void save(rows);
  };

  const removeRow = (key: number) => {
    const next = (rows ?? []).filter((r) => r.key !== key);
    setRows(next);
    void save(next);
  };

  const removeToken = (key: number) => {
    const next = (rows ?? []).map((r) => (r.key === key ? { ...r, token: "", clearToken: true } : r));
    setRows(next);
    void save(next);
  };

  const addRow = () => setRows((prev) => [...(prev ?? []), blankGitHostRow()]);

  const onEnter = (e: ReactKeyboardEvent) => {
    if (e.key === "Enter") commit();
  };

  return (
    <>
      <SettingsHeader title={t("nav.git.title")} onBack={onBack} onClose={onClose} />
      <div className="dialog-scroll">
      <p className="settings-help">
        {t("git.help")} <UntestedTag id="git.help" />
      </p>
      {error && <ErrorNote className="project-dialog-error" error={error} />}
      {rows === null ? (
        <p className="settings-help">{t("common.loading")}</p>
      ) : (
        rows.map((row, i) => {
          const provider = hostProvider(row.profileUrl);
          return (
            <SettingsCard key={row.key}>
              <label className="settings-field">
                {i === 0 ? t("git.profileUrlDefault") : t("git.profileUrl")}
                <input
                  value={row.profileUrl}
                  placeholder={t("git.profileUrlPlaceholder")}
                  onChange={(e) => patchRow(row.key, { profileUrl: e.target.value })}
                  onBlur={commit}
                  onKeyDown={onEnter}
                />
              </label>
              <label className="settings-field">
                {t("git.accessToken")}
                <PasswordInput
                  value={row.token}
                  placeholder={row.hasToken ? t("git.tokenStored") : t("git.tokenPlaceholder")}
                  onChange={(e) => patchRow(row.key, { token: e.target.value, clearToken: false })}
                  onBlur={commit}
                  onKeyDown={onEnter}
                />
              </label>
              <span className="ssh-optional-hint">
                {t("pill.getTokenHint")}{" "}
                <button
                  type="button"
                  className="inline-link-btn"
                  onClick={() =>
                    void openExternalUrl(tokenPageUrl(provider, row.profileUrl)).catch(() => {})
                  }
                >
                  {t("pill.getTokenCta", { provider: providerName(provider) })}
                </button>
              </span>
              <div className="settings-card-row">
                {row.hasToken && (
                  <button type="button" className="settings-btn sm" disabled={saving} onClick={() => removeToken(row.key)}>
                    {t("git.removeToken")}
                  </button>
                )}
                {(rows.length > 1 || row.profileUrl.trim()) && (
                  <button type="button" className="settings-btn sm" disabled={saving} onClick={() => removeRow(row.key)}>
                    {t("git.removeHost")}
                  </button>
                )}
              </div>
            </SettingsCard>
          );
        })
      )}
      {rows !== null && rows.length < MAX_GIT_HOSTS && (
        <button type="button" className="settings-btn sm" disabled={saving} onClick={addRow}>
          {t("git.addHost")}
        </button>
      )}
      <p className="settings-help">{t("git.projectOverrideHint")}</p>
      <GitTokenScopes provider={hostProvider(rows?.[0]?.profileUrl ?? "")} />
      </div>
    </>
  );
}

/**
 * Same setting the header's VPN menu arms per config (`settings.vpn_auto_connect`,
 * see `lib/remote/vpn/vpnAutoConnect.ts`) — surfaced here too since the header menu only shows
 * up once a tunnel exists, which makes this opt-in easy to miss.
 */
function VpnAutoConnectSettings({ onBack, onClose }: SubPanelProps) {
  const t = useT();
  const { settings } = useSettingsStore();
  const armed = settings?.vpn_auto_connect ?? null;
  const headless = settings?.connections_headless ?? true;
  const [configs, setConfigs] = useState<StoredVpnConfig[] | null>(null);
  const [silent, setSilent] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let cancelled = false;
    void invoke<StoredVpnConfig[]>("openvpn_list_configs")
      .then(async (list) => {
        const stored = Array.isArray(list) ? list : [];
        if (cancelled) return;
        setConfigs(stored);
        const checks = await Promise.all(
          stored.map(async (c) => [c.path, await canConnectVpnSilently(c.path, vpnUsernameFor(c.path))] as const),
        );
        if (!cancelled) setSilent(Object.fromEntries(checks));
      })
      .catch(() => {
        if (!cancelled) setConfigs([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <SettingsHeader title={t("nav.vpn.title")} onBack={onBack} onClose={onClose} />
      <div className="dialog-scroll">
      <p className="settings-help">{t("vpn.autoConnectHelp")}</p>
      {configs === null ? (
        <p className="settings-help">{t("common.loading")}</p>
      ) : configs.length === 0 ? (
        <div className="settings-empty">{t("vpn.noConfig")}</div>
      ) : (
        <SettingsList>
          {configs.map((c) => {
            const on = armed === c.path;
            const eligible = !headless || silent[c.path] === true;
            return (
              <SettingsCard key={c.path}>
                <ToggleRow
                  label={<span title={c.path}>{c.name}</span>}
                  checked={on}
                  disabled={!eligible && !on}
                  onChange={(e) => void setVpnAutoConnect(c.path, e.target.checked)}
                />
                {!eligible && !on && (
                  <p className="settings-help">
                    {t("vpn.needsSavedPre")} <b>{t("vpn.needsSavedBold")}</b>{" "}
                    {t("vpn.needsSavedPost")}
                  </p>
                )}
                {on && (
                  <p className="settings-help">
                    {t("vpn.startsWithApp")}
                    {headless ? "" : ` ${t("vpn.waitsInRootTerminal")}`}.
                  </p>
                )}
              </SettingsCard>
            );
          })}
        </SettingsList>
      )}
      </div>
    </>
  );
}

function ArchivedProjectsPanel({ onBack, onClose }: SubPanelProps) {
  const t = useT();
  const [items, setItems] = useState<ArchivedProject[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  // id of the row armed for permanent deletion + the name typed to confirm it.
  const [confirmId, setConfirmId] = useState<string | null>(null);
  // Mirrors confirmId for stale-guarding the async unsynced check below.
  const confirmIdRef = useRef<string | null>(null);
  const [typed, setTyped] = useState("");
  // Unsynced-mirror check for the armed row (remote projects only): null while
  // loading/not-yet-fetched, else the offline report on local-only commits.
  const [unsynced, setUnsynced] = useState<UnsyncedReport | null>(null);
  // Typed guard for the "Clear archive" bulk action.
  const [clearing, setClearing] = useState(false);
  const [clearTyped, setClearTyped] = useState("");

  const refresh = () => {
    invoke<ArchivedProject[]>("list_archived_projects")
      .then(setItems)
      .catch((e) => {
        setError(String(e));
        setItems([]);
      });
  };

  useEffect(refresh, []);

  const resetConfirm = () => {
    setConfirmId(null);
    confirmIdRef.current = null;
    setTyped("");
    setUnsynced(null);
  };

  // Arm a row for permanent deletion; for remote projects, run the offline
  // unsynced-mirror check so the confirm step can warn about local-only commits.
  const armDelete = (a: ArchivedProject) => {
    setConfirmId(a.id);
    confirmIdRef.current = a.id;
    setTyped("");
    setUnsynced(null);
    if (a.remote) {
      invoke<UnsyncedReport>("archived_mirror_unsynced", { projectId: a.id })
        // Drop a late result if the user moved to a different row; ignore failures
        // (the type-to-confirm guard still stands without the hint).
        .then((r) => confirmIdRef.current === a.id && setUnsynced(r))
        .catch(() => {});
    }
  };

  const restore = async (a: ArchivedProject) => {
    setBusyId(a.id);
    setError("");
    try {
      const restored = await invoke<ProjectEntry>("restore_archived_project", { projectId: a.id });
      // Splice the restored (inactive) entry back into the live list without a
      // full reload, so box grouping / active project are left undisturbed.
      useProjectsStore.setState((s) => ({
        projects: [...s.projects.filter((p) => p.id !== restored.id), restored],
      }));
      refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyId(null);
    }
  };

  const deleteForever = async (a: ArchivedProject) => {
    setBusyId(a.id);
    setError("");
    try {
      await invoke("delete_archived_project", { projectId: a.id });
      resetConfirm();
      refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyId(null);
    }
  };

  const clearAll = async () => {
    setBusyId("__all__");
    setError("");
    try {
      await invoke("clear_archive");
      setClearing(false);
      setClearTyped("");
      refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <SettingsHeader title={t("nav.archive.title")} onBack={onBack} onClose={onClose} />
      <div className="dialog-scroll">
      <p className="settings-help">{t("archive.help")}</p>
      {error && <ErrorNote className="project-dialog-error" error={error} />}
      {items === null ? (
        <p className="settings-help">{t("common.loading")}</p>
      ) : items.length === 0 ? (
        <p className="settings-help">{t("archive.empty")}</p>
      ) : (
        <ul className="archived-projects-list">
          {items.map((a) => {
            const armed = confirmId === a.id;
            const rowBusy = busyId === a.id;
            return (
              <li key={a.id} className="archived-project-row">
                <div className="archived-project-info">
                  <span className="archived-project-name">{a.name}</span>
                  {a.remote && <span className="archived-project-tag">{t("archive.remoteTag")}</span>}
                  <span className="archived-project-date">{a.archived_at.slice(0, 10)}</span>
                </div>
                {armed ? (
                  <div className="archived-project-confirm-group">
                    {unsynced && unsynced.total > 0 && (
                      <p className="archived-project-warn">
                        <WarningIcon /> {unsynced.verified
                          ? t(unsynced.total === 1 ? "archive.unsyncedVerifiedOne" : "archive.unsyncedVerifiedMany", {
                              count: unsynced.total,
                              branches: unsynced.branches.map((b) => b.name).join(", "),
                            })
                          : t(unsynced.total === 1 ? "archive.unsyncedUnverifiedOne" : "archive.unsyncedUnverifiedMany", {
                              count: unsynced.total,
                            })}
                      </p>
                    )}
                  <div className="archived-project-confirm">
                    <input
                      type="text"
                      autoFocus
                      placeholder={t("archive.typeToDelete", { name: a.name })}
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); resetConfirm(); }
                      }}
                    />
                    <button type="button" className="settings-btn sm" onClick={resetConfirm} disabled={rowBusy}>{t("common.cancel")}</button>
                    <button
                      type="button"
                      className="settings-btn sm danger"
                      disabled={rowBusy || typed.trim() !== a.name.trim()}
                      onClick={() => void deleteForever(a)}
                    >
                      {rowBusy ? t("archive.deleting") : t("archive.deleteForever")}
                    </button>
                  </div>
                  </div>
                ) : (
                  <div className="archived-project-actions">
                    <button type="button" className="settings-btn sm" disabled={rowBusy} onClick={() => void restore(a)}>
                      {rowBusy ? t("archive.restoring") : t("archive.restore")}
                    </button>
                    <button
                      type="button"
                      className="settings-btn sm danger"
                      disabled={rowBusy}
                      onClick={() => armDelete(a)}
                    >
                      {t("archive.deletePermanently")}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {items && items.length > 0 && (
        clearing ? (
          <div className="archived-project-confirm">
            <input
              type="text"
              autoFocus
              placeholder={t("archive.typeDeleteAll")}
              value={clearTyped}
              onChange={(e) => setClearTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setClearing(false); setClearTyped(""); }
              }}
            />
            <button type="button" className="settings-btn sm" onClick={() => { setClearing(false); setClearTyped(""); }}>{t("common.cancel")}</button>
            <button
              type="button"
              className="settings-btn sm danger"
              disabled={busyId === "__all__" || clearTyped.trim().toLowerCase() !== "delete"}
              onClick={() => void clearAll()}
            >
              {busyId === "__all__" ? t("archive.clearing") : t("archive.clearArchive")}
            </button>
          </div>
        ) : (
          <div className="settings-link-row">
            <button type="button" className="danger" onClick={() => setClearing(true)}>
              {t("archive.clearArchiveEllipsis")}
            </button>
          </div>
        )
      )}
      </div>
    </>
  );
}

function ScaffoldRepairPanel({ onBack, onClose }: SubPanelProps) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<ProjectScaffoldRepair[] | null>(null);

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      const repaired = await invoke<ProjectScaffoldRepair[]>("repair_all_project_scaffolds");
      setResults(repaired);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* The repair now *rewrites* untouched legacy agent stubs, not just fills
          gaps — new behavior, never run in a live window. */}
      <SettingsHeader
        title={<>{t("nav.scaffoldRepair.title")} <UntestedTag id="nav.scaffoldRepair.title" /></>}
        onBack={onBack}
        onClose={onClose}
      />
      <div className="dialog-scroll">
      <p className="settings-help">{t("scaffoldRepair.help")}</p>
      {error && <ErrorNote className="project-dialog-error" error={error} />}
      <div className="settings-link-row">
        <button type="button" className="settings-btn primary" disabled={busy} onClick={() => void run()}>
          {busy ? t("scaffoldRepair.running") : t("scaffoldRepair.runNow")}
        </button>
      </div>
      {results !== null && (
        results.length === 0 ? (
          <p className="settings-help">{t("scaffoldRepair.upToDate")}</p>
        ) : (
          <ul className="archived-projects-list">
            {results.map((r) => (
              <li key={r.projectId} className="archived-project-row">
                <div className="archived-project-info">
                  <span className="archived-project-name">{r.name}</span>
                  <span className="archived-project-date">{summarizeScaffoldRepair(r.report)}</span>
                </div>
              </li>
            ))}
          </ul>
        )
      )}
      </div>
    </>
  );
}

function HelpPanel({ onBack, onClose }: SubPanelProps) {
  const t = useT();
  return (
    <>
      <SettingsHeader title={t("help.title")} onBack={onBack} onClose={onClose} />
      <div className="dialog-scroll">

      <p className="settings-help">{t("help.intro")}</p>
      <SettingsSection title={t("settings.howToStart")} />
      <SettingsCard>
        <dl className="help-list">
          {HOW_TO_START_STEPS.map((step) => <div className="help-row" key={step.titleKey}>
            <dt>{t(step.titleKey)}</dt><dd>{t(step.bodyKey, { tip: focusModeTip(t) })}</dd>
          </div>)}
        </dl>
      </SettingsCard>

      {HELP_SECTIONS.map((section) => (
        <div key={section.titleKey} className="help-section">
          <SettingsSection
            title={t(section.titleKey)}
            help={section.hasIntro ? workspaceLayoutIntro(t) : undefined}
          />
          <dl className="help-list">
            {section.items.map((item) => (
              <div key={item.termKey} className="help-row">
                <dt>{t(item.termKey)}</dt>
                <dd>{t(item.descKey)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      </div>
    </>
  );
}

function WindowZoomSettings() {
  const t = useT();
  const mainZoom = useSettingsStore((s) => s.settings?.ui_zoom);
  const scope = useTabsStore((s) => s.scope);
  const windows = useTabsStore((s) => s.detachedGroupsByScope[scope]);
  const tabs = useTabsStore((s) => s.tabsByScope[scope]);
  const options = ZOOM_STEPS.filter((z) => z >= MIN_UI_ZOOM && z <= MAX_UI_ZOOM).map((z) => ({
    value: String(z),
    label: `${Math.round(z * 100)}%`,
  }));
  const detachedOptions = [
    { value: "main", label: t("settings.zoomSameAsMain") },
    ...options,
  ];
  return <>
    <SettingRow
      label={t("settings.windowZoom")}
      help={windows?.length ? t("steering.mainWindow.label") : undefined}
      control={<Dropdown
        ariaLabel={t("settings.windowZoom")}
        value={String(clampZoom(mainZoom))}
        options={options.map((o) => o.value === "1" ? { ...o, label: `${o.label} (${t("common.default")})` } : o)}
        onChange={(v) => void useSettingsStore.getState().updateSettings({ ui_zoom: v === "1" ? undefined : Number(v) })}
      />}
    />
    {windows?.map((entry, index) => {
      const name = subtreeName(entry.subtree, entry.name)
        ?? tabs?.find((tab) => tab.key === firstGroup(entry.subtree).activeKey)?.label;
      const windowLabel = t("settings.detachedWindowNumber", { n: index + 1 });
      const label = name ? `${windowLabel} · ${name}` : windowLabel;
      return <SettingRow
        key={entry.label}
        label={<>{label} <UntestedTag id="settings.detachedWindowZoom" /></>}
        control={<Dropdown
          ariaLabel={label}
          value={entry.zoom == null ? "main" : String(clampZoom(entry.zoom))}
          options={detachedOptions}
          onChange={(v) => setZoomFromLayout(scope, entry, v === "main" ? null : Number(v))}
        />}
      />;
    })}
  </>;
}

const LAST_SETTINGS_PAGE_KEY = storageKey("settings.lastPage");

// Voice needs the microphone on this machine, which browser clients lack.
const settingsPageShown = (entry: NavEntry) => entry !== "voice" || voiceInputOffered();

export function SettingsDialog({
  onClose,
  initialPanel = "main",
  initialAnchor,
  initialReveal,
}: {
  onClose: () => void;
  initialPanel?: SettingsPanelKind;
  /** A `SETTINGS_ANCHORS` id naming the main-panel page to open, for a deep
   *  link from another surface (the Mobile setup guide's "Open Mobile
   *  settings"). */
  initialAnchor?: string;
  /** The setting to take the user to once its page is up: a command palette
   *  hit (`searchSettings`'s `path` and `open`). */
  initialReveal?: { path: string[]; open?: boolean };
}) {
  const { settings, setTheme, setLanguage, updateSettings } = useSettingsStore();
  // The stop-agent-tab rows show the value the sweep applies, an off-list one included.
  const stopCapMenu = stopSettingMenu(settings?.stop_agent_tabs_cap, STOP_AGENT_TABS_CAP_DEFAULT, STOP_AGENT_TABS_CAP_CHOICES);
  const stopIdleMenu = stopSettingMenu(settings?.stop_agent_tabs_idle_min, STOP_AGENT_TABS_IDLE_DEFAULT_MIN, STOP_AGENT_TABS_IDLE_CHOICES_MIN);
  const stopMemoryMenu = stopSettingMenu(
    settings?.stop_agent_tabs_min_free_mb,
    STOP_AGENT_TABS_MIN_FREE_DEFAULT_MB,
    STOP_AGENT_TABS_MIN_FREE_CHOICES_MB,
  );
  const [{ panel, section }, setLocation] = useState<{ panel: SettingsPanelKind; section: MainSection }>(() => {
    if (initialPanel !== "main" || initialAnchor) {
      return { panel: initialPanel, section: sectionOfAnchor(initialAnchor) };
    }
    const saved = readJson(LAST_SETTINGS_PAGE_KEY, (raw) =>
      SETTINGS_GROUPS.flatMap((group) => group.entries).find((entry) =>
        pageValue(entry) === raw && settingsPageShown(entry)), undefined);
    if (!saved) return { panel: "main", section: "general" };
    return isMainSection(saved)
      ? { panel: "main", section: saved }
      : { panel: saved, section: "general" };
  });
  const page = panel === "main" ? anchorOf(section) : panel;
  useEffect(() => {
    writeJson(LAST_SETTINGS_PAGE_KEY, page);
  }, [page]);
  const [query, setQuery] = useState("");
  // Scroll position per page, so ‹ Back from a sub-panel — or a round trip
  // through another page — lands where the user left that page.
  const scrollBySection = useRef<Partial<Record<MainSection, number>>>({});
  const saveScroll = () => {
    if (panel !== "main") return;
    scrollBySection.current[section] = modalRef.current?.querySelector(".dialog-scroll")?.scrollTop ?? 0;
  };
  const setPanel = (next: SettingsPanelKind) => {
    saveScroll();
    setLocation({ panel: next, section });
  };
  const setSection = (next: MainSection) => {
    saveScroll();
    setLocation({ panel: "main", section: next });
  };
  // The theme customizer is a window of its own, not a sub-panel: it is opened
  // INSTEAD of this dialog (‹ Back returns here), so the palette it edits is
  // not judged through the settings scroll sitting on top of it.
  const [showCustomizer, setShowCustomizer] = useState(false);
  const modalRef = useModalFocus(onClose, !showCustomizer);
  const t = useT();

  const currentTheme = (settings?.color_scheme ?? "light_lavender") as Theme;
  const currentLang = (settings?.language ?? "en") as Language;
  const uiStyle = normalizeUiStyle(settings?.ui_style);
  // Through the hook, never off `settings`: unset means "not chosen", and only
  // `resolveUse24h` knows that it then follows the OS. Reading the raw key with a
  // `?? false` would show the switch off for a user whose desktop clock is in
  // fact 24-hour — a control lying about the state it is controlling.
  const use24h = useUse24h();

  // Live power state for the Energy Saver help line.
  const energyMode = settings?.energy_saver ?? "battery";
  const energyActive = useEnergySaver();
  const powerReady = usePowerStore((s) => s.ready);
  const powerSupported = usePowerStore((s) => s.supported);
  const energyStatus = (() => {
    if (energyMode === "battery" && powerReady && !powerSupported) {
      return t("settings.energyUnavailable");
    }
    if (energyActive) {
      return energyMode === "always"
        ? t("settings.energyActiveAlways")
        : t("settings.energyActiveBattery");
    }
    return energyMode === "off" ? t("settings.energyOff") : t("settings.energyInactive");
  })();

  useEffect(() => {
    if (showCustomizer || panel !== "main") return;
    const scroll = modalRef.current?.querySelector(".dialog-scroll");
    if (scroll) scroll.scrollTop = scrollBySection.current[section] ?? 0;
  }, [panel, section, showCustomizer, modalRef]);

  // A picked search result: the setting to take the user to once its page is
  // on screen (`revealSetting`). `n` makes picking the same one again re-run.
  const [reveal, setReveal] = useState<{ path: string[]; open?: boolean; n: number } | null>(
    initialReveal ? { ...initialReveal, n: 0 } : null,
  );
  useEffect(() => {
    // Explicit requests also navigate a dialog that is already open.
    if (initialPanel !== "main" || initialAnchor) {
      setLocation((previous) => ({
        panel: initialPanel,
        section: initialAnchor ? sectionOfAnchor(initialAnchor) : previous.section,
      }));
    }
    setReveal((previous) => initialReveal ? { ...initialReveal, n: (previous?.n ?? 0) + 1 } : null);
  }, [initialPanel, initialAnchor, initialReveal]);
  useEffect(() => {
    const root = modalRef.current?.querySelector<HTMLElement>(".settings-panel-content");
    if (!reveal || !root) return;
    return revealSetting(root, reveal.path, reveal.open);
  }, [reveal, panel, section, modalRef]);

  const navGroups = SETTINGS_GROUPS.map((group) => ({
    label: t(`settings.group.${group.key}` as TranslationKey),
    entries: group.entries.filter(settingsPageShown).map((entry) => ({ value: pageValue(entry), label: t(pageLabelKey(entry)) })),
  }));

  const terms = searchTerms(query);
  const results = searchSettings(query, t, settingsPageShown);

  const navigate = (value: string) => {
    const hit = results.find((r) => r.value === value);
    const page = hit?.page ?? value;
    if (page.startsWith("settings-anchor-")) setSection(sectionOfAnchor(page));
    else setPanel(page as SettingsPanelKind);
    const path = hit?.path;
    setReveal((r) => (path ? { path, open: hit?.open, n: (r?.n ?? 0) + 1 } : null));
  };

  if (showCustomizer) {
    return (
      <ThemeCustomizerDialog
        onClose={onClose}
        onBack={() => setShowCustomizer(false)}
      />
    );
  }

  return (
    <div className="modal-backdrop how-to-start-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("settings.title")} className="settings-dialog settings-with-navigation" onMouseDown={(e) => e.stopPropagation()}>
        <SettingsNavigation
          value={page}
          groups={navGroups}
          results={terms.length > 0 ? results : undefined}
          onChange={navigate}
          query={query}
          onQuery={setQuery}
        />
        <div className="settings-panel-content">
        {panel === "main" && (
          <>
            <SettingsHeader title={<>{t("settings.title")} <UntestedTag id="desktop.settingsNavigation" /></>} onClose={onClose} />
            <div className="dialog-scroll">
            {section === "general" && (<>
            <SettingsSection title={t("settings.general")} anchor="settings-anchor-general" />

            <SettingRow
              label={<>{t("settings.language")} <UntestedTag id="settings.language" /></>}
              help={t("settings.language.help")}
              control={
                <Dropdown
                  value={currentLang}
                  onChange={(v) => void setLanguage(v as Language)}
                  options={LANGUAGES.map((l) => ({ value: l.value, label: l.label }))}
                />
              }
            />

            <ToggleCard
              label={<>{t("settings.showUntestedTags")} <UntestedTag id="settings.showUntestedTags" /></>}
              help={t("settings.showUntestedTags.help")}
              checked={settings?.show_untested_tags ?? false}
              onChange={(e) => void updateSettings({ show_untested_tags: e.target.checked })}
            />

            <ToggleCard
              label={t("settings.runScriptsBg")}
              checked={settings?.run_scripts_in_background ?? true}
              onChange={(e) => void updateSettings({ run_scripts_in_background: e.target.checked })}
            />

            {/* Shown wherever a local session backend exists: tmux, or on
                Windows the experimental session host (`lib/terminal/localSessions`). */}
            {localSessionBackendOn(settings) && <PersistLocalSessionsToggle />}
            </>)}

            {section === "layout" && (<>
            <SettingsSection anchor="settings-anchor-layout" title={<>{t("settings.layout")} <UntestedTag id="settings.layout" /></>} />

            <SettingRow
              label={t("settings.theme")}
              control={
                <Dropdown
                  value={currentTheme}
                  onChange={(v) => void setTheme(v as Theme)}
                  options={THEMES.map((theme) => ({ value: theme.value, label: t(theme.labelKey) }))}
                />
              }
            />

            <SettingRow
              label={<>{t("settings.uiStyle")} <UntestedTag id="lantern.interface" /></>}
              help={t("settings.uiStyle.help")}
              control={
                <div className="seg" role="group" aria-label={t("settings.uiStyle")}>
                  {UI_STYLES.map((style) => (
                    <button
                      key={style}
                      type="button"
                      className={uiStyle === style ? "active" : ""}
                      aria-pressed={uiStyle === style}
                      onClick={() => void updateSettings({ ui_style: style })}
                    >
                      {t(style === "lantern" ? "settings.uiStyle.lantern" : "settings.uiStyle.classic")}
                    </button>
                  ))}
                </div>
              }
            />

            {uiStyle === "lantern" && (
              <ToggleCard
                label={<>{t("settings.lanternCalm")} <UntestedTag id="lantern.calm" /></>}
                help={t("settings.lanternCalm.help")}
                checked={settings?.lantern_calm === true}
                onChange={(e) => void updateSettings({ lantern_calm: e.target.checked })}
              />
            )}

            <p className="settings-help">
              {t("settings.desktopPass")}{" "}
              <UntestedTag id="desktop.type.scale" />
              <UntestedTag id="desktop.icons.set" />
              <UntestedTag id="desktop.header.tiers" />
              <UntestedTag id="desktop.surfaces.corners" />
              <UntestedTag id="desktop.surfaces.motion" />
              <UntestedTag id="desktop.skeletons" />
              <UntestedTag id="desktop.focusRing" />
            </p>

            <SettingRow
              label={<>{t("settings.themeVars")} <UntestedTag id="settings.themeVars" /></>}
              help={t("settings.themeVars.help")}
              control={
                <button
                  type="button"
                  className="settings-btn"
                  onClick={() => {
                    saveScroll();
                    setShowCustomizer(true);
                  }}
                >
                  {t("settings.themeVars.open")}
                </button>
              }
            />

            <SettingsSection
              title={t("settings.layoutWindows")}
              help={
                <>
                  {t("settings.zoomHelp1")} <strong>{t("settings.zoomHelpBold")}</strong>
                  {forPlatformKeys(t("settings.zoomHelp2"))}
                </>
              }
            />
            <WorkspaceParkingNote />
            <WindowZoomSettings />
            <SettingsCard>
              <ToggleRow
                label={<>{t("settings.sidePanelAutoHide")} <UntestedTag id="sidePanel.ideToggle" /></>}
                checked={settings?.side_panel_auto_hide ?? false}
                onChange={(e) => void updateSettings({ side_panel_auto_hide: e.target.checked })}
              />
              <p className="settings-help">{t("settings.sidePanelAutoHideHelp")}</p>
            </SettingsCard>
            <SettingsCard>
              <ToggleRow
                label={<>{t("settings.closeSubwindowOnLastTab")} <UntestedTag id="settings.closeSubwindowOnLastTab" /></>}
                checked={settings?.close_subwindow_on_last_tab ?? false}
                onChange={(e) => void updateSettings({ close_subwindow_on_last_tab: e.target.checked })}
              />
              <p className="settings-help">{t("settings.closeSubwindowOnLastTabHelp")}</p>
            </SettingsCard>
            {/* Both minimums answer one question, so one card holds them and
                the help line that explains the pair sits at its foot. */}
            <SettingsCard>
              <div className="settings-card-row">
                <label className="settings-card-label" htmlFor="min-subwindow-width">
                  {t("settings.minSubWidth")}
                </label>
                <input
                  id="min-subwindow-width"
                  type="number"
                  min={20}
                  step={10}
                  placeholder={String(DEFAULT_MIN_SUBWINDOW_PX)}
                  value={settings?.min_subwindow_width ?? ""}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    void updateSettings({
                      min_subwindow_width: Number.isFinite(v) && v >= 20 ? v : undefined,
                    });
                  }}
                />
              </div>
              <div className="settings-card-row">
                <label className="settings-card-label" htmlFor="min-subwindow-height">
                  {t("settings.minSubHeight")}
                </label>
                <input
                  id="min-subwindow-height"
                  type="number"
                  min={20}
                  step={10}
                  placeholder={String(DEFAULT_MIN_SUBWINDOW_PX)}
                  value={settings?.min_subwindow_height ?? ""}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    void updateSettings({
                      min_subwindow_height: Number.isFinite(v) && v >= 20 ? v : undefined,
                    });
                  }}
                />
              </div>
              <p className="settings-help">
                {t("settings.minSubwindowHelp", { px: DEFAULT_MIN_SUBWINDOW_PX })}
              </p>
            </SettingsCard>

            <ToggleCard
              label={<>{t("settings.privacyCurtain")} <UntestedTag id="settings.privacyCurtain" /></>}
              help={t("settings.privacyCurtain.help")}
              checked={settings?.privacy_curtain_on_present ?? true}
              onChange={(e) => void updateSettings({ privacy_curtain_on_present: e.target.checked })}
            />
            </>)}

            {section === "clock" && (<>
            {/* The clock lives in its own section, not under Resource monitor:
                seconds and the 12/24-hour face are time, not CPU/RAM/GPU. */}
            <SettingsSection anchor="settings-anchor-clock" title={t("settings.clock")} />
            <SettingsCard>
              <ToggleRow
                label={t("settings.showClockSeconds")}
                checked={settings?.show_clock_seconds ?? false}
                onChange={(e) => void updateSettings({ show_clock_seconds: e.target.checked })}
              />
              {/* App-wide, and here rather than under Calendar (where it used to
                  live as a calendar-only switch): a clock is not a property of
                  one feature, and reading 17:00 in the calendar beside 5:00 PM
                  on a to-do card is one app disagreeing with itself. Unset
                  follows the OS clock, which is why the help line says what
                  the default is rather than leaving the off position to imply
                  it — see `lib/timeFormat.ts`. */}
              <ToggleRow
                label={t("settings.clock24")}
                checked={use24h}
                onChange={(e) => void updateSettings({ time_format_24h: e.target.checked })}
              />
              <p className="settings-help">{t("settings.clock24Help")}</p>
            </SettingsCard>
            </>)}

            {section === "hintsOnboarding" && (<>
            <SettingsSection anchor="settings-anchor-hintsOnboarding" title={t("settings.hintsOnboarding")} />
            <ToggleCard
              label={t("settings.showHints")}
              checked={settings?.hints_enabled ?? true}
              onChange={(e) => void updateSettings({ hints_enabled: e.target.checked })}
              help={t("settings.showHintsHelp")}
            />
            <div className="settings-link-row">
              <button
                type="button"
                className="settings-btn"
                onClick={() => {
                  onClose();
                  window.dispatchEvent(new Event("app:open-how-to-start"));
                }}
              >
                {t("settings.howToStart")}
              </button>
              <button
                type="button"
                className="settings-btn"
                onClick={() => {
                  onClose();
                  window.dispatchEvent(new Event("app:open-lessons"));
                }}
              >
                {t("settings.lessons")}
              </button>
              <button
                type="button"
                className="settings-btn"
                onClick={() => useHintsStore.getState().reset()}
              >
                {t("settings.resetHints")}
              </button>
            </div>
            </>)}

            {section === "downloads" && (<>
            <SettingsSection
              anchor="settings-anchor-downloads" title={t("settings.downloads")}
              help={t("settings.downloadsHelp")}
            />
            <SettingsList boxed>
              {(settings?.download_sources ?? []).length === 0 ? (
                <div className="settings-empty">
                  {t("settings.noDownloadFolders")}
                </div>
              ) : (
                (settings?.download_sources ?? []).map((dir) => (
                  <div key={dir} className="settings-row">
                    <span className="settings-list-label" title={dir}>
                      {dir}
                    </span>
                    <button
                      type="button"
                      className="settings-btn sm"
                      onClick={() =>
                        void updateSettings({
                          download_sources: (settings?.download_sources ?? []).filter(
                            (d) => d !== dir,
                          ),
                        })
                      }
                      title={t("settings.removeFolderTitle")}
                    >
                      {t("common.remove")}
                    </button>
                  </div>
                ))
              )}
            </SettingsList>
            <div className="settings-link-row">
              <button
                type="button"
                className="settings-btn"
                onClick={() => {
                  void (async () => {
                    const picked = await openDialog({
                      directory: true,
                      multiple: false,
                    }).catch(() => null);
                    if (!picked || Array.isArray(picked)) return;
                    const current = settings?.download_sources ?? [];
                    if (current.includes(picked)) return;
                    void updateSettings({ download_sources: [...current, picked] });
                  })();
                }}
              >
                {t("settings.addDownloadFolder")}
              </button>
            </div>
            </>)}

            {section === "browser" && (<>
            {/* The in-app browser (#61). Everything here is a *preference*; the
                navigation policy, the permission defaults and the download rule
                are the backend's and are not configurable — a "trusted sites"
                list or an "ignore certificate errors" switch is exactly the kind
                of relaxation that outlives the reason for it, so none exists. */}
            <SettingsSection anchor="settings-anchor-browser" title={<>{t("settings.browser")} <UntestedTag id="settings.browser" /></>} />
            <SettingRow
              htmlFor="browser-home-url"
              label={t("settings.browserHome")}
              help={t("settings.browserHomeHelp")}
              control={
                <input
                  id="browser-home-url"
                  type="text"
                  value={settings?.browser_home_url ?? ""}
                  placeholder={t("settings.browserHomePlaceholder")}
                  onChange={(e) => void updateSettings({ browser_home_url: e.target.value })}
                />
              }
            />
            <SettingRow
              htmlFor="browser-search-template"
              label={t("settings.browserSearch")}
              help={t("settings.browserSearchHelp")}
              control={
                <input
                  id="browser-search-template"
                  type="text"
                  value={settings?.browser_search_template ?? ""}
                  placeholder="https://duckduckgo.com/?q=%s"
                  onChange={(e) => void updateSettings({ browser_search_template: e.target.value })}
                />
              }
            />
            <SettingRow
              label={t("settings.browserLinkTarget")}
              help={t("settings.browserLinkTargetHelp")}
              control={
                <Dropdown
                  value={settings?.browser_link_target ?? "external"}
                  onChange={(v) =>
                    void updateSettings({ browser_link_target: v as LinkOpenTarget })
                  }
                  options={[
                    { value: "external", label: t("settings.browserLinkTargetExternal") },
                    { value: "in_app", label: t("settings.browserLinkTargetInApp") },
                    { value: "ask", label: t("settings.browserLinkTargetAsk") },
                  ]}
                />
              }
            />
            <ToggleCard
              label={t("settings.browserRestoreNavigate")}
              checked={settings?.browser_restore_navigate ?? false}
              onChange={(e) =>
                void updateSettings({ browser_restore_navigate: e.target.checked })
              }
              help={t("settings.browserRestoreNavigateHelp")}
            />
            {/* Deliberately `?? false` and NOT `useExperimental` — this is the one
                browser switch that must stay off in a debug build too. */}
            <ToggleCard
              label={t("settings.browserLivePages")}
              checked={settings?.browser_live_pages ?? false}
              onChange={(e) => void updateSettings({ browser_live_pages: e.target.checked })}
              help={t("settings.browserLivePagesHelp")}
            />
            </>)}

            {section === "mail" && (<>
            <SettingsSection anchor="settings-anchor-mail" title={t("settings.mail")} />

            {/* Mail is ONE switch. It used to be two — this gate plus a
                `mail_global_app` sub-toggle deciding whether the header button
                appeared *as well as* the mail tab — but the tab is retired, so
                the overlay is the only surface and a second switch could only
                ever mean "mail on, and unreachable". The interval check stays
                nested because it is genuinely a different question (how often to
                dial out), and it is the one part of the feature that reaches the
                network without a click. Shipped, not experimental: on unless
                the user switches it off (`ON_BY_DEFAULT_FLAGS`). */}
            <SettingsCard>
              <ToggleRow
                label={<>{t("settings.mailClient")} <UntestedTag id="settings.mailClient" /></>}
                checked={experimentalEnabled(settings, "mail_client")}
                onChange={(e) => void updateSettings({ mail_client: e.target.checked })}
              />
              <p className="settings-help">{t("settings.mailClientHelp")}</p>
              {experimentalEnabled(settings, "mail_client") && (
                <>
                  <div className="settings-card-row">
                    <span>{t("settings.mailCheckInterval")}</span>
                    <Dropdown
                      value={String(
                        settings?.mail_check_interval_min ?? DEFAULT_MAIL_CHECK_MIN,
                      )}
                      onChange={(v) =>
                        void updateSettings({ mail_check_interval_min: Number(v) })
                      }
                      options={[
                        { value: "0", label: t("settings.mailCheckNever") },
                        { value: "5", label: t("settings.mailCheckMinutes", { count: 5 }) },
                        { value: "10", label: t("settings.mailCheckMinutes", { count: 10 }) },
                        { value: "15", label: t("settings.mailCheckMinutes", { count: 15 }) },
                        { value: "30", label: t("settings.mailCheckMinutes", { count: 30 }) },
                        { value: "60", label: t("settings.mailCheckMinutes", { count: 60 }) },
                      ]}
                    />
                  </div>
                  <p className="settings-help">{t("settings.mailCheckIntervalHelp")}</p>
                </>
              )}
            </SettingsCard>

            </>)}

            {section === "calendar" && (<>
            <SettingsSection anchor="settings-anchor-calendar" title={t("settings.calendar")} />

            {/* The calendar's twin of "Mail in the header". Not nested under
                anything: the calendar is shipped, not experimental. */}
            <ToggleCard
              label={<>{t("settings.calendarGlobalApp")} <UntestedTag id="settings.calendarGlobalApp" /></>}
              checked={settings?.calendar_global_app ?? true}
              onChange={(e) => void updateSettings({ calendar_global_app: e.target.checked })}
              help={t("settings.calendarGlobalAppHelp")}
            />

            {/* The to-do board sits under Calendar because that is literally
                where its cards live: they ARE this calendar's tasks, so the
                board is a second view of the store above, not a second store. */}
            <ToggleCard
              label={<>{t("settings.todoBoard")} <UntestedTag id="settings.todoBoard" /></>}
              checked={settings?.todo_board ?? true}
              onChange={(e) => void updateSettings({ todo_board: e.target.checked })}
              help={t("settings.todoBoardHelp")}
            />

            {/* The four calendar defaults are one question ("how should the
                calendar open?"), so they share a card and read as a group. */}
            <SettingsCard>
              <div className="settings-card-row">
                <span>{t("settings.weekStartsOn")}</span>
                <Dropdown
                  value={String(settings?.calendar_week_start ?? 1)}
                  onChange={(v) =>
                    void updateSettings({ calendar_week_start: Number(v) === 0 ? 0 : 1 })
                  }
                  options={[
                    { value: "0", label: t("day.sunday") },
                    { value: "1", label: t("day.monday") },
                  ]}
                />
              </div>
              <div className="settings-card-row">
                <span>{t("settings.defaultView")}</span>
                <Dropdown
                  value={settings?.calendar_default_view ?? "month"}
                  onChange={(v) =>
                    void updateSettings({ calendar_default_view: v as CalendarViewKind })
                  }
                  options={[
                    { value: "day", label: t("view.day") },
                    { value: "week", label: t("view.week") },
                    { value: "multiweek", label: t("view.multiweek") },
                    { value: "month", label: t("view.month") },
                    { value: "agenda", label: t("view.agenda") },
                    { value: "tasks", label: t("view.tasks") },
                  ]}
                />
              </div>
              <div className="settings-card-row">
                <span>{t("settings.dayGridStart")}</span>
                <Dropdown
                  value={String(settings?.calendar_day_start_hour ?? 8)}
                  onChange={(v) => void updateSettings({ calendar_day_start_hour: Number(v) })}
                  options={Array.from({ length: 24 }, (_, h) => ({
                    value: String(h),
                    label: `${String(h).padStart(2, "0")}:00`,
                  }))}
                />
              </div>
              <div className="settings-card-row">
                <span>{t("settings.defaultReminder")}</span>
                <Dropdown
                  value={String(settings?.calendar_default_reminder_minutes ?? 0)}
                  onChange={(v) =>
                    void updateSettings({ calendar_default_reminder_minutes: Number(v) })
                  }
                  options={[
                    { value: "0", label: t("reminder.none") },
                    { value: "5", label: t("reminder.5") },
                    { value: "15", label: t("reminder.15") },
                    { value: "30", label: t("reminder.30") },
                    { value: "60", label: t("reminder.60") },
                    { value: "1440", label: t("reminder.1440") },
                  ]}
                />
              </div>
              <p className="settings-help">{t("settings.reminderHelp")}</p>
            </SettingsCard>
            </>)}

            {section === "usageStats" && (<>
            <SettingsSection anchor="settings-anchor-usageStats" title={t("settings.usageStats")} />
            <ToggleCard
              label={t("settings.dailyRecap")}
              checked={settings?.daily_stats_recap ?? true}
              onChange={(e) => void updateSettings({ daily_stats_recap: e.target.checked })}
              help={t("settings.dailyRecapHelp")}
            />
            <div className="settings-link-row">
              <button
                type="button"
                className="settings-btn primary"
                onClick={() => {
                  onClose();
                  window.dispatchEvent(new CustomEvent(OPEN_STATS_EVENT));
                }}
              >
                {t("settings.openUsageStats")}
              </button>
            </div>
            </>)}

            {section === "pdfMarkup" && (<>
            {/* The desktop PDF viewer's Mark up prompts — the desktop's own, as
                the phone keeps its own (Home → This phone → Mark up prompt).
                Blank = the default, shown as the starting text. */}
            <SettingsSection anchor="settings-anchor-pdfMarkup" title={<>{t("settings.pdfMarkup")} <UntestedTag id="desktop.markup.apply" /></>} help={t("settings.pdfMarkupHelp")} />
            {/* Absent means on: a Submit asks for an `apply` round, which the
                backend backs with an undo snapshot or runs as `list`. The
                instruction below starts from the default of this mode. */}
            <ToggleCard
              label={<>{t("settings.pdfMarkupDirect")} <UntestedTag id="desktop.markup.undo" /></>}
              checked={settings?.pdf_markup_direct ?? true}
              onChange={(e) => void updateSettings({ pdf_markup_direct: e.target.checked })}
              help={t("settings.pdfMarkupDirectHelp")}
            />
            <PdfMarkupPromptCard
              id="pdf-markup-instruction"
              label={t("settings.pdfMarkupInstruction")}
              help={t("settings.pdfMarkupInstructionHelp")}
              // Either mode's default kept from before is no instruction of
              // the user's: the field shows (and a Submit sends) this mode's.
              value={pdfMarkupInstruction(settings?.pdf_markup_instruction) === null ? undefined : settings?.pdf_markup_instruction}
              fallback={(settings?.pdf_markup_direct ?? true) ? DEFAULT_PDF_MARKUP_APPLY_INSTRUCTION : DEFAULT_PDF_MARKUP_INSTRUCTION}
              onChange={(value) => void updateSettings({ pdf_markup_instruction: value })}
            />
            <PdfMarkupAskCard
              value={pdfMarkupAsk(settings?.pdf_markup_ask) ?? DEFAULT_PDF_MARKUP_ASK}
              onChange={(stop) => void updateSettings({ pdf_markup_ask: stop === DEFAULT_PDF_MARKUP_ASK ? undefined : stop })}
            />
            <PdfMarkupPromptCard
              id="pdf-markup-apply"
              label={t("settings.pdfMarkupApply")}
              help={t("settings.pdfMarkupApplyHelp")}
              value={settings?.pdf_markup_apply}
              fallback={DEFAULT_PDF_MARKUP_APPLY}
              onChange={(value) => void updateSettings({ pdf_markup_apply: value })}
            />
            <ToggleCard
              label={<>{t("settings.pdfMarkupAutoReload")} <UntestedTag id="desktop.markup.autoReload" /></>}
              checked={settings?.pdf_markup_auto_reload ?? true}
              onChange={(e) => void updateSettings({ pdf_markup_auto_reload: e.target.checked })}
              help={t("settings.pdfMarkupAutoReloadHelp")}
            />
            <ToggleCard
              label={<>{t("settings.pdfMarkupSubagents")} <UntestedTag id="desktop.markup.subagents" /></>}
              checked={settings?.pdf_markup_subagents ?? false}
              onChange={(e) => void updateSettings({ pdf_markup_subagents: e.target.checked })}
              help={t("settings.pdfMarkupSubagentsHelp")}
            />
            </>)}

            {section === "rootConsole" && (<>
            {/* Root console: the MCP endpoint every agent session may reach.
                Its own page under Agents rather than a tail of General — it
                is the app's most consequential switch group. */}
            <SettingsSection anchor="settings-anchor-rootConsole" title={t("settings.rootConsole")} />
            {/* Absent means on. The backend reads the key per spawn and per
                request, so the switch needs no restart in either direction. */}
            <ToggleCard
              label={<>{t("settings.rootMcp")} <UntestedTag id="settings.rootMcp" /></>}
              checked={settings?.root_mcp ?? true}
              onChange={(e) => void updateSettings({ root_mcp: e.target.checked })}
              help={t("settings.rootMcpHelp", { modifier: modifierLabel() })}
            />
            {/* Subordinate to the switch above. Read per spawn and per request
                too: on, the endpoint refuses the cloud agents already running. */}
            <ToggleCard
              label={<>{t("settings.rootMcpLocalOnly")} <UntestedTag id="settings.rootMcpLocalOnly" /></>}
              checked={settings?.root_mcp_local_only ?? false}
              disabled={!(settings?.root_mcp ?? true)}
              onChange={(e) => void updateSettings({ root_mcp_local_only: e.target.checked })}
              help={t("settings.rootMcpLocalOnlyHelp")}
            />
            {/* Its own switch, absent means off: the tools above never bring
                mail with them. Read per request, like the two above. */}
            <ToggleCard
              label={<>{t("settings.rootMcpMail")} <UntestedTag id="settings.rootMcpMail" /></>}
              checked={settings?.root_mcp_mail ?? false}
              disabled={!(settings?.root_mcp ?? true)}
              onChange={(e) => void updateSettings({ root_mcp_mail: e.target.checked })}
              help={t("settings.rootMcpMailHelp")}
            />
            {/* Subordinate to the mail switch: narrows mail alone, where the
                local-only switch above narrows every tool. Absent means off;
                read per request, so running cloud agents lose mail at once. */}
            <ToggleCard
              label={<>{t("settings.rootMcpMailLocalOnly")} <UntestedTag id="settings.rootMcpMailLocalOnly" /></>}
              checked={settings?.root_mcp_mail_local_only ?? false}
              disabled={!(settings?.root_mcp ?? true) || !(settings?.root_mcp_mail ?? false)}
              onChange={(e) => void updateSettings({ root_mcp_mail_local_only: e.target.checked })}
              help={t("settings.rootMcpMailLocalOnlyHelp")}
            />
            {/* The one way a root tab reads mail: a local model, marked mails
                only, loopback Ollama only (`Policy::reads_mail`). Absent means
                off; read per request. */}
            <ToggleCard
              label={<>{t("settings.rootMcpMailLocalRead")} <UntestedTag id="settings.rootMcpMailLocalRead" /></>}
              checked={settings?.root_mcp_mail_local_read ?? false}
              disabled={!(settings?.root_mcp ?? true) || !(settings?.root_mcp_mail ?? false)}
              onChange={(e) => void updateSettings({ root_mcp_mail_local_read: e.target.checked })}
              help={t("settings.rootMcpMailLocalReadHelp")}
            />

            <SettingRow
              label={<>{t("rootReview.setting")} <UntestedTag id="rootReview.setting" /></>}
              control={<Dropdown
                value={settings?.root_mcp_review ?? "all"}
                disabled={!(settings?.root_mcp ?? true)}
                options={[
                  { value: "all", label: t("rootReview.levelAll") },
                  { value: "destructive", label: t("rootReview.levelDestructive") },
                  { value: "off", label: t("rootReview.levelOff") },
                ]}
                onChange={(value) => void updateSettings({ root_mcp_review: value as "all" | "destructive" | "off" })}
              />}
              help={t("rootReview.settingHelp")}
            />

            <SettingsAdvanced title={t("mcpSecurity.title")}>
              <RootMcpSecurity />
            </SettingsAdvanced>
            </>)}

            {section === "assistant" && (<>
            <SettingsSection anchor="settings-anchor-assistant" title={t("settings.assistant")} help={t("assistant.settings.help")} />
            {/* The switch the backend reads too (`Settings::assistant_enabled`).
                Shipped, not experimental: on unless the user switches it off. */}
            <ToggleCard
              label={<>{t("settings.assistantSwitch")} <UntestedTag id="settings.assistant" /></>}
              checked={experimentalEnabled(settings, "assistant")}
              onChange={(e) => void updateSettings({ assistant: e.target.checked })}
              help={t("settings.assistantHelp")}
            />
            <AssistantSettings />
            </>)}

            {section === "voice" && (<>
            <SettingsSection anchor="settings-anchor-voice" title={t("settings.voice")} help={t("settings.voice.help")} />
            <VoiceSettings />
            </>)}

            {section === "remoteFeatures" && (<>
            <SettingsSection anchor="settings-anchor-remoteFeatures" title={t("settings.remoteFeatures")} help={t("settings.remoteFeaturesHelp")} />
            <ToggleCard
              label={t("settings.vpnEnabled")}
              checked={settings?.vpn_enabled ?? true}
              onChange={(e) => void updateSettings({ vpn_enabled: e.target.checked })}
              help={t("remoteFeatures.vpnDesc")}
            />
            <ToggleCard
              label={t("settings.machinesEnabled")}
              checked={settings?.machines_enabled ?? true}
              onChange={(e) => void updateSettings({ machines_enabled: e.target.checked })}
              help={t("remoteFeatures.machinesDesc")}
            />

            <ToggleCard
              label={<>{t("settings.headlessRemote")} <UntestedTag id="settings.headlessRemote" /></>}
              checked={settings?.connections_headless ?? true}
              onChange={(e) => void updateSettings({ connections_headless: e.target.checked })}
              help={t("settings.headlessRemoteHelp")}
            />
            </>)}

            {section === "vm" && (<>
            <SettingsSection anchor="settings-anchor-vm" title={t("settings.vm")} />
            <VmInstallSettings />
            </>)}

            {section === "mobile" && (<>
            {/* Tabtivity Mobile runs its host sidecar on every desktop (systemd
                user unit, launchd agent, or the Windows Run key), so the
                section is not platform-gated. */}
            <SettingsSection title={t("settings.mobile")} anchor={SETTINGS_ANCHORS.mobile} />
            <ServerSettings />
            <MobileSettings />
            <ToggleCard
              label={t("settings.mobileIndicator")}
              checked={settings?.mobile_indicator ?? true}
              onChange={(e) => void updateSettings({ mobile_indicator: e.target.checked })}
              help={t("settings.mobileIndicatorHelp")}
            />
            </>)}

            {section === "performance" && (<>
            <SettingsSection anchor="settings-anchor-performance" title={t("settings.performance")} />
            <SettingRow
              label={t("settings.energySaver")}
              help={<>{t("settings.energyHelp")} {energyStatus}</>}
              control={
                <Dropdown
                  value={energyMode}
                  onChange={(v) => void updateSettings({ energy_saver: v as "off" | "battery" | "always" })}
                  options={[
                    { value: "off", label: t("energy.off") },
                    { value: "battery", label: t("energy.battery") },
                    { value: "always", label: t("energy.always") },
                  ]}
                />
              }
            />

            {/* Beside Energy Saver rather than folded into it: that one widens
                timers off a live battery reading, this removes features off a
                standing preference, and "plugged in, still want it lean" is the
                case a merged control could not express. `lib/agents/fastMode` holds the
                list of what goes — the help string above mirrors it. */}
            <ToggleCard
              label={
                <>
                  {t("settings.fastMode")} <UntestedTag id="settings.fastMode" />
                </>
              }
              checked={settings?.fast_mode === true}
              onChange={(e) => void updateSettings({ fast_mode: e.target.checked })}
              help={t("settings.fastModeHelp")}
            />

            {/* Sleeping tabs (performance plan §5.3): read by CenterPanel through
                `sleepTabsAfterMs`; unset means the default. */}
            <SettingRow
              label={
                <>
                  {t("settings.sleepTabs")} <UntestedTag id="settings.sleepTabs" />
                </>
              }
              help={t("settings.sleepTabsHelp")}
              control={
                <Dropdown
                  value={String(settings?.sleep_tabs_after_min ?? SLEEP_TABS_DEFAULT_MIN)}
                  onChange={(v) => void updateSettings({ sleep_tabs_after_min: Number(v) })}
                  options={[
                    { value: "0", label: t("settings.sleepTabsNever") },
                    ...SLEEP_TABS_CHOICES_MIN.map((n) => ({
                      value: String(n),
                      label: t("settings.sleepTabsMinutes", { n }),
                    })),
                  ]}
                />
              }
            />

            {/* Stopping idle agent tabs (docs/done/agent_tab_stop_plan.md): read by
                `AgentTabStopHost` through `lib/agents/agentTabStop`'s readers;
                unset means the default, 0 switches a trigger off. */}
            <SettingRow
              label={
                <>
                  {t("settings.stopAgentTabsCap")} <UntestedTag id="settings.stopAgentTabs" />
                </>
              }
              help={t("settings.stopAgentTabsCapHelp")}
              control={
                <Dropdown
                  value={String(stopCapMenu.value)}
                  onChange={(v) => void updateSettings({ stop_agent_tabs_cap: Number(v) })}
                  options={[
                    { value: "0", label: t("settings.stopAgentTabsOff") },
                    ...stopCapMenu.choices.map((n) => ({
                      value: String(n),
                      label: t("settings.stopAgentTabsCapCount", { n }),
                    })),
                  ]}
                />
              }
            />
            <SettingRow
              label={
                <>
                  {t("settings.stopAgentTabsIdle")} <UntestedTag id="settings.stopAgentTabs" />
                </>
              }
              help={t("settings.stopAgentTabsIdleHelp")}
              control={
                <Dropdown
                  value={String(stopIdleMenu.value)}
                  onChange={(v) => void updateSettings({ stop_agent_tabs_idle_min: Number(v) })}
                  options={[
                    { value: "0", label: t("settings.stopAgentTabsOff") },
                    ...stopIdleMenu.choices.map((n) => ({
                      value: String(n),
                      label: n < 60 ? t("settings.sleepTabsMinutes", { n }) : t("settings.stopAgentTabsHours", { n: Math.round((n / 60) * 10) / 10 }),
                    })),
                  ]}
                />
              }
            />
            <SettingRow
              label={
                <>
                  {t("settings.stopAgentTabsMemory")} <UntestedTag id="settings.stopAgentTabs" />
                </>
              }
              help={t("settings.stopAgentTabsMemoryHelp")}
              control={
                <Dropdown
                  value={String(stopMemoryMenu.value)}
                  onChange={(v) => void updateSettings({ stop_agent_tabs_min_free_mb: Number(v) })}
                  options={[
                    { value: "0", label: t("settings.stopAgentTabsOff") },
                    ...stopMemoryMenu.choices.map((n) => ({
                      value: String(n),
                      label: t("settings.stopAgentTabsGiB", { n: Math.round((n / 1024) * 10) / 10 }),
                    })),
                  ]}
                />
              }
            />

            {/* Shell scrollback (`lib/terminal/scrollback`): TerminalView
                applies it live to open shells; agent tabs keep a fixed cap. */}
            <SettingRow
              label={
                <>
                  {t("settings.shellScrollback")} <UntestedTag id="settings.shellScrollback" />
                </>
              }
              help={t("settings.shellScrollbackHelp", { n: AGENT_SCROLLBACK_ROWS.toLocaleString() })}
              control={
                <Dropdown
                  value={String(shellScrollbackRows(settings?.shell_scrollback_rows))}
                  onChange={(v) => void updateSettings({ shell_scrollback_rows: Number(v) })}
                  options={SHELL_SCROLLBACK_CHOICES.map((n) => ({
                    value: String(n),
                    label: t("settings.shellScrollbackLines", { n: n.toLocaleString() }),
                  }))}
                />
              }
            />

            {/* What each open tab holds (`lib/tabCost`), main window only: a
                popout's registries know only its own tabs. */}
            {!isDetachedWindow() && <TabCostList onClose={onClose} />}
            </>)}

            {section === "resourceMonitor" && (<>
            <SettingsSection anchor="settings-anchor-resourceMonitor" title={t("settings.resourceMonitor")} />
            <SettingsCard>
              <ToggleRow
                label={t("settings.showCpu")}
                checked={settings?.show_cpu_usage ?? false}
                onChange={(e) => void updateSettings({ show_cpu_usage: e.target.checked })}
              />
              <ToggleRow
                label={t("settings.showRam")}
                checked={settings?.show_ram_usage ?? false}
                onChange={(e) => void updateSettings({ show_ram_usage: e.target.checked })}
              />
              <ToggleRow
                label={t("settings.showGpu")}
                checked={settings?.show_gpu_usage ?? false}
                onChange={(e) => void updateSettings({ show_gpu_usage: e.target.checked })}
              />
              <p className="settings-help">{t("settings.resourceMonitorHelp")}</p>
              {/* The fold is normally driven by the ‹/› in the header itself;
                  this row is here so it is findable, and so the default can be
                  turned off by someone who wants every lamp out permanently. */}
              <ToggleRow
                label={
                  <>
                    {t("statusCluster.settingLabel")} <UntestedTag id="statusCluster.settingLabel" />
                  </>
                }
                title={t("statusCluster.settingHelp")}
                checked={!(settings?.header_status_expanded ?? false)}
                onChange={(e) =>
                  void updateSettings({ header_status_expanded: !e.target.checked })
                }
              />
              <p className="settings-help">{t("statusCluster.settingHelp")}</p>
            </SettingsCard>
            </>)}

            {section === "experimental" && (<>
            <SettingsSection
              anchor="settings-anchor-experimental" title={t("settings.experimental")}
              help={
                <>
                  {t("settings.experimentalHelp1")} {t("settings.experimentalHelp2")}{" "}
                  {t("settings.experimentalHelp3")}
                </>
              }
            />

            {/* Debug mode sits with the experiments because it used to be their
                fallback gate. It no longer is: an unset flag is off once the
                profile is migrated to explicit ticks (`lib/experimental`), and the
                help says so for anyone who still expects the old behaviour. */}
            <ToggleCard
              label={<>{t("settings.debug")} <UntestedTag id="settings.debugNoExperiments" /></>}
              checked={settings?.debug ?? false}
              onChange={(e) => void updateSettings({ debug: e.target.checked })}
              help={t("settings.debugHelp")}
            />


            {/* An experiment rather than the default because WebGL rides the
                GPU/driver path the DMABUF re-test failed on (flicker, missing
                content, renderer crash — docs/typing_latency_plan.md Step 4):
                canvas is the safe renderer, and a terminal whose WebGL fails
                demotes itself back to it (TerminalView's renderer ladder).
                Not on Windows: WebView2's WebGL is dependable, so it is always
                on there (`lib/experimental`) and a switch would mean nothing. */}
            {!IS_WINDOWS && (
              <ToggleCard
                label={<>{t("settings.terminalWebgl")} <UntestedTag id="settings.terminalWebgl" /></>}
                checked={experimentalEnabled(settings, "terminal_webgl")}
                onChange={(e) => void updateSettings({ terminal_webgl: e.target.checked })}
                help={t("settings.terminalWebglHelp")}
              />
            )}

            {/* Linux only: WebKitGTK's DMA-BUF renderer, read by the backend at
                launch (docs/done/gpu_compositing_plan.md). The canvas defect that
                made it drop PDF content is avoided on every webview regardless. */}
            {/* Windows only: agent tabs run in the native session host
                (docs/windows_session_host_plan.md), which the backend reads per
                call; it also needs Persistent local sessions (General). Turning it
                off asks, and ends the agents running in it. */}
            {IS_HOST_WINDOWS && <WindowsSessionHostToggle />}

            {IS_LINUX && (
              <ToggleCard
                label={<>{t("settings.gpuCompositing")} <UntestedTag id="settings.gpuCompositing" /></>}
                checked={experimentalEnabled(settings, "gpu_compositing")}
                onChange={(e) => void updateSettings({ gpu_compositing: e.target.checked })}
                help={t("settings.gpuCompositingHelp")}
              />
            )}

            <ToggleCard
              label={<>{t("settings.mdGraph")} <UntestedTag id="settings.mdGraph" /></>}
              checked={experimentalEnabled(settings, "md_graph")}
              onChange={(e) => void updateSettings({ md_graph: e.target.checked })}
              help={t("settings.mdGraphHelp")}
            />

            <ToggleCard
              label={<>{t("settings.projectRemarks")} <UntestedTag id="settings.projectRemarks" /></>}
              checked={experimentalEnabled(settings, "project_remarks")}
              onChange={(e) => void updateSettings({ project_remarks: e.target.checked })}
              help={t("settings.projectRemarksHelp")}
            />

            <ToggleCard
              label={<>{t("settings.copilotCompletion")} <UntestedTag id="settings.copilotCompletion" /></>}
              checked={experimentalEnabled(settings, "copilot_completion")}
              onChange={(e) => void updateSettings({ copilot_completion: e.target.checked })}
              help={t("settings.copilotCompletionHelp")}
            />
            {experimentalEnabled(settings, "copilot_completion") && <CopilotCompletionCard />}

            {/* The Chat's hands-free voice loop; its chip appears beside
                read-aloud only while this is on. */}
            <ToggleCard
              label={<>{t("settings.voiceHandsFree")} <UntestedTag id="terminal.reader.voice.handsFree" /></>}
              checked={experimentalEnabled(settings, "voice_hands_free")}
              onChange={(e) => void updateSettings({ voice_hands_free: e.target.checked })}
              help={t("settings.voiceHandsFreeHelp")}
            />

            {/* Per-turn checkpoints: one switch for the controls and the backend's capture. */}
            <CheckpointsSettings />

            {/* Claude's trace spans as a second, separate token source in the recap. */}
            <ToggleCard
              label={<>{t("settings.claudeOtelTokens")} <UntestedTag id="settings.claudeOtelTokens" /></>}
              checked={experimentalEnabled(settings, "claude_otel_tokens")}
              onChange={(e) => void updateSettings({ claude_otel_tokens: e.target.checked })}
              help={t("settings.claudeOtelTokensHelp")}
            />

            {/* Every local-model runtime but Ollama, the only one tested so far. */}
            <ToggleCard
              label={<>{t("settings.otherRuntimes")} <UntestedTag id="settings.otherRuntimes" /></>}
              checked={experimentalEnabled(settings, "other_runtimes")}
              onChange={(e) => void updateSettings({ other_runtimes: e.target.checked })}
              help={t("settings.otherRuntimesHelp")}
            />

            <ToggleCard
              label={t("settings.webBrowser")}
              checked={experimentalEnabled(settings, "web_browser")}
              onChange={(e) => void updateSettings({ web_browser: e.target.checked })}
              help={
                <>
                  {t("settings.webBrowserHelp1")} <b>{t("browser.readerMode")}</b>{" "}
                  {t("settings.webBrowserHelp2")}
                </>
              }
            />

            {/* The deck presenter's one switch. It had none while Debug mode
                carried it; without that default a profile could not reach it. */}
            <ToggleCard
              label={<>{t("settings.deckPresenter")} <UntestedTag id="settings.deckPresenter" /></>}
              checked={experimentalEnabled(settings, "deck_presenter")}
              onChange={(e) => void updateSettings({ deck_presenter: e.target.checked })}
              help={t("settings.deckPresenterHelp")}
            />

            <ToggleCard
              label={t("settings.pythonRunDebug")}
              checked={experimentalEnabled(settings, "python_run_debug")}
              onChange={(e) => void updateSettings({ python_run_debug: e.target.checked })}
              help={
                <>
                  {t("settings.pythonRunHelp1")} <code>.py</code> {t("settings.pythonRunHelp2")}{" "}
                  <b><PlayIcon /> {t("fileViewer.runLabel")}</b> {t("settings.pythonRunHelp3")} <b><BugIcon /> {t("fileViewer.debugLabel")}</b>{" "}
                  {t("settings.pythonRunHelp4")} <code>pdb</code>
                  {t("settings.pythonRunHelp5", { modifier: modifierLabel() })}
                </>
              }
            />

            {/* Mail AI (local) — Group Q #203 — is configured **per account**
                now, from the mail toolbar (a bordered group with the global
                master switch and per-account quick-toggle tags), not here. There
                are deliberately no global per-feature toggles in this panel. */}
            </>)}
            </div>
          </>
        )}
        {panel === "global" && <GlobalAppsSettings onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "filetypes" && <FileTypeSettings onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "ollama" && <OllamaPanel onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "agents" && <AgentsPanel onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "shortcuts" && <ShortcutsSettings onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "git" && <GitHostingSettings onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "vpn" && <VpnAutoConnectSettings onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "remoteHosts" && <RemoteHostsSettings onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "archive" && <ArchivedProjectsPanel onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "scaffoldRepair" && <ScaffoldRepairPanel onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "updates" && <UpdatesPanel onBack={() => setPanel("main")} onClose={onClose} />}
        {panel === "help" && <HelpPanel onBack={() => setPanel("main")} onClose={onClose} />}
        </div>
      </div>
    </div>
  );
}
