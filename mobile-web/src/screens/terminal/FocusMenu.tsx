// The list behind the phone's view pill: Chat, Diffs, Terminal, and in a chat
// how it is read aloud and dictated to.
import { useT, type TranslationKey } from "../../../../src/lib/i18n";
import { speechLangSummary } from "../../components/SpeechLangPicker";
import { type Dispatch, type SetStateAction } from "react";
import { type SessionTranscript, type TabRow } from "../../api";
import { writeFlag, type TerminalViewChoice } from "../../prefs";
import { isUntested } from "../../../../src/lib/untested";
import { stopSpeaking, unlockSpeech } from "../../speechOutput";
import { useHandsFree } from "./useHandsFree";
import { noSessionReason } from "./terminalViews";
import { useSpeechPrefs } from "./useSpeechPrefs";

export function FocusMenu({
  tab, agentLabel, antigravity, view, chat, focusLabel, diffsOffered, diffsShown, chatUnavailable,
  transcript, pickView, setFocusMenu, speech, speechAvailable, voiceAvailable, handsFree, toggleHandsFree,
}: {
  tab: TabRow;
  agentLabel: string;
  antigravity: boolean;
  view: TerminalViewChoice;
  /** An agent tab: its Focus reads as a chat. */
  chat: boolean;
  focusLabel: TranslationKey;
  diffsOffered: boolean;
  diffsShown: boolean;
  chatUnavailable: boolean;
  transcript: SessionTranscript | null;
  pickView: (choice: "focus" | "diffs" | "terminal") => void;
  setFocusMenu: Dispatch<SetStateAction<boolean>>;
  speech: ReturnType<typeof useSpeechPrefs>;
  speechAvailable: boolean;
  voiceAvailable: boolean;
  handsFree: boolean;
  toggleHandsFree: ReturnType<typeof useHandsFree>["toggleHandsFree"];
}) {
  const t = useT();
  const {
    readAloud, setReadAloud, voiceRemote, setVoiceRemote, voiceLocalOffered, speechLang, speechLangSheet,
    setSpeechLangSheet,
  } = speech;
  return <div className="focus-menu-backdrop" role="presentation" onClick={() => setFocusMenu(false)}>
      <div className="focus-menu" role="menu" aria-label={t("mobile.focus.outputView")} onClick={(event) => event.stopPropagation()}>
        {/* Chat / Diffs / Terminal, in the desktop's order. Chat is the stored
            session only: dimmed, saying why, for an agent with none, and
            absent for a CLI that has no chat view (`no_chat`). */}
        {([...(tab.no_chat ? [] : [["focus", focusLabel] as const]), ...(diffsOffered ? [["diffs", "terminal.reader.changes"] as const] : []), ["terminal", "mobile.focus.terminal"]] as const).map(([choice, label]) => {
          const checked = choice === "diffs" ? diffsShown : view === choice && !diffsShown;
          const off = choice === "focus" && chatUnavailable;
          const googleUntested = choice === "focus" && chat && (antigravity || /gemini/iu.test(agentLabel)) && isUntested("mobile.focus.googleSession");
          return <button key={choice} role="menuitemradio" aria-checked={checked} aria-disabled={off ? "true" : undefined} className={off ? "unavailable" : undefined} onClick={() => pickView(choice)}>
            <span>
              <strong>{t(label)}{((choice === "diffs" && isUntested("mobile.focus.diffs")) || googleUntested) && <em>{t("mobile.focus.untested")}</em>}</strong>
              {choice === "diffs" && <small>{t("mobile.focus.diffsHint")}</small>}
              {off && <small>{t(noSessionReason(transcript))}</small>}
            </span>
            {checked && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 13 4.5 4.5L19 7" /></svg>}
          </button>;
        })}
        {chat && view === "focus" && !diffsShown && <>
        <hr className="focus-menu-rule" />
        {/* Spoken from the stored session: its answers arrive whole. */}
        <button role="menuitemcheckbox" aria-checked={readAloud && speechAvailable} aria-disabled={speechAvailable ? undefined : "true"} className={speechAvailable ? undefined : "unavailable"} onClick={() => {
          if (!speechAvailable) return;
          // The tap is the gesture a browser wants before a page may speak.
          if (readAloud) stopSpeaking();
          else unlockSpeech();
          writeFlag("focusReadAloud", !readAloud);
          setReadAloud(!readAloud);
          setFocusMenu(false);
        }}>
          <span><strong>{t("mobile.speech.auto")} {isUntested("mobile.focus.readAloud") && <em>{t("mobile.focus.untested")}</em>}</strong><small>{t(speechAvailable ? "mobile.speech.autoHint" : "mobile.speech.unavailable")}</small></span>
          {readAloud && speechAvailable && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 13 4.5 4.5L19 7" /></svg>}
        </button>
        {/* Hands-free: a pause sends the dictation after a chime and a cancel
            window, and the mic opens again once the answer is over. The
            screen must stay on and this page open — a web page cannot keep
            the microphone from a pocket. */}
        <button role="menuitemcheckbox" aria-checked={handsFree && voiceAvailable} aria-disabled={voiceAvailable ? undefined : "true"} className={voiceAvailable ? undefined : "unavailable"} onClick={() => {
          if (!voiceAvailable) return;
          writeFlag("focusHandsFree", toggleHandsFree(unlockSpeech));
          setFocusMenu(false);
        }}>
          <span><strong>{t("mobile.voice.handsFree")} {isUntested("mobile.voice.handsFree") && <em>{t("mobile.focus.untested")}</em>}</strong><small>{t(voiceAvailable ? "mobile.voice.handsFreeHint" : "mobile.voice.unavailable")}</small></span>
          {handsFree && voiceAvailable && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 13 4.5 4.5L19 7" /></svg>}
        </button>
        <button role="menuitemcheckbox" aria-checked={voiceRemote && voiceLocalOffered} aria-disabled={voiceLocalOffered ? undefined : "true"} className={voiceLocalOffered ? undefined : "unavailable"} onClick={() => {
          if (!voiceLocalOffered) return;
          writeFlag("voiceRemote", !voiceRemote);
          setVoiceRemote(!voiceRemote);
        }}>
          <span><strong>{t("mobile.voice.remote")} {isUntested("mobile.voice.remote") && <em>{t("mobile.focus.untested")}</em>}</strong><small>{t(voiceLocalOffered ? "mobile.voice.remoteHint" : "mobile.voice.remoteOnly")}</small></span>
          {voiceRemote && voiceLocalOffered && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 13 4.5 4.5L19 7" /></svg>}
        </button>
        {/* The one language for both directions — what an answer is read in
            and what dictation is listened for. The phone's own is the default,
            and the row says which language that turned out to be. */}
        <button role="menuitem" aria-haspopup="dialog" aria-expanded={speechLangSheet} onClick={() => {
          setFocusMenu(false);
          setSpeechLangSheet(true);
        }}>
          <span><strong>{t("mobile.speech.language")} {isUntested("mobile.speech.language") && <em>{t("mobile.focus.untested")}</em>}</strong><small>{speechLangSummary(speechLang, t)}</small></span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </button>
        </>}
      </div>
    </div>;
}
