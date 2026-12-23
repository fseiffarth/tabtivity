// The phone's composer, piece by piece: the `/` menu, the field (or the secret
// one while the screen asks for a password), the mic, the tools and the key row.
import { CloseIcon, NewChatIcon, UndoIcon } from "../../glyphs";
import { useT } from "../../../../src/lib/i18n";
import { type Dispatch, type MutableRefObject, type ReactNode, type RefObject, type SetStateAction } from "react";
import { type TabRow } from "../../api";
import { isUntested } from "../../../../src/lib/untested";
import { draftFromField } from "../../voiceInput";
import { stopSpeaking, unlockSpeech } from "../../speechOutput";
import { type ComposerEdit } from "./useComposer";
import { useSessionTranscript } from "./useSessionChat";
import { useVoiceInput } from "./useVoiceInput";
import { useTabbyGate } from "./useTabbyGate";
import { useVoiceNav } from "./useVoiceNav";
import { type ComposerSend, type ComposerTools } from "./composerTypes";
import { useAttachments } from "./useAttachments";
import { usePromptSuggestions } from "./usePromptSuggestions";

/** The slash commands that match the draft. */
export function SlashMenu({ tools }: { tools: ComposerTools }) {
  const t = useT();
  const { slashMenu, pickSlash, forgetSlash } = tools;
  return slashMenu.length > 0 && <div className="slash-menu" role="group" aria-label={t("mobile.slash.title")}>
          <div className="slash-menu-head">{t("mobile.slash.title")} {isUntested("mobile.composer.slash") && <em>{t("mobile.focus.untested")}</em>}</div>
          {/* Pointer-down is held back so a tap does not take the focus off
              the field: the keyboard stays up for the argument. */}
          {slashMenu.map((suggestion) => <div key={suggestion.line} className={`slash-row${suggestion.used ? " used" : ""}`}>
            <button className="slash-pick" onPointerDown={(event) => event.preventDefault()} onClick={() => pickSlash(suggestion)}>
              <strong>{suggestion.line}</strong>
              {suggestion.used ? <small>{t("mobile.slash.recent")}{suggestion.description ? ` · ${suggestion.description}` : ""}</small> : suggestion.description && <small>{suggestion.description}</small>}
            </button>
            {suggestion.used && <button className="slash-forget" onPointerDown={(event) => event.preventDefault()} onClick={() => forgetSlash(suggestion.line)} aria-label={t("mobile.slash.forget", { command: suggestion.line })} title={t("mobile.slash.forget", { command: suggestion.line })}><CloseIcon size="1em" /></button>}
          </div>)}
        </div>;
}

/** What is typed while the screen asks for a password, and its own Send. */
export interface SecretEntry {
  secret: string;
  setSecret: Dispatch<SetStateAction<string>>;
  secretSend: () => void;
}

/** The field while the screen asks for a password: its words never touch the draft. */
export function SecretField({ connected, entry: { secret, setSecret, secretSend } }: {
  connected: boolean;
  entry: SecretEntry;
}) {
  const t = useT();
  return <input type="password" className="composer-secret" value={secret} disabled={!connected}
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} enterKeyHint="send"
            aria-label={t("mobile.composer.password")} placeholder={connected ? t("mobile.composer.password") : t("mobile.indReconnecting")}
            onChange={(event) => setSecret(event.target.value)} onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.preventDefault();
              secretSend();
            }} />;
}

/** The draft's field, with the mic as its child. */
export function DraftField({
  tab, connected, composerInput, suggestions, suggestionRef, draft, setDraft, fieldDraft, voiceHeard,
  setVoiceInterim, tabbyGate, setComposerTyping, typingStopped, submitDraft, clearDraft, chatInputBlocked,
  subagentTarget, penWriting, children,
}: {
  tab: TabRow;
  connected: boolean;
  composerInput: RefObject<HTMLTextAreaElement>;
  suggestions: ReturnType<typeof usePromptSuggestions>;
  suggestionRef: MutableRefObject<{ offered: string; filled: string }>;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  /** The draft and the words the mic is still guessing at. */
  fieldDraft: string;
  voiceHeard: { interim: string };
  setVoiceInterim: (interim: string) => void;
  tabbyGate: ReturnType<typeof useTabbyGate>;
  setComposerTyping: ReturnType<typeof useSessionTranscript>["setComposerTyping"];
  typingStopped: ReturnType<typeof useSessionTranscript>["typingStopped"];
  submitDraft: ComposerSend["submitDraft"];
  clearDraft: () => void;
  chatInputBlocked: boolean;
  subagentTarget: ComposerSend["subagentTarget"];
  penWriting: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const { suggested, suggestedLocal, suggestedBy, localSuggestion } = suggestions;
  return <>
          <textarea ref={composerInput} className={suggested ? "suggested" : undefined} aria-description={suggested ? t(suggestedLocal ? "terminal.reader.localSuggestion" : "terminal.reader.suggestion") : undefined} value={fieldDraft} disabled={!connected || chatInputBlocked} rows={1} aria-label={t(tab.kind === "agent" ? "mobile.composer.messageAgent" : "mobile.composer.shellCommand")} placeholder={connected ? (tab.kind === "agent" ? (subagentTarget ? t("mobile.subagent.placeholder") : t("mobile.composer.placeholderAgent")) : t("mobile.composer.placeholderShell")) : t("mobile.indReconnecting")} onChange={(event) => {
            tabbyGate.clear();
            // The guess after the draft is the recognizer's, not the reader's.
            setDraft(draftFromField(event.target.value, draft, voiceHeard.interim));
            setVoiceInterim("");
          }} onFocus={(event) => { setComposerTyping(true); if (draft && draft === suggestionRef.current.filled) event.currentTarget.select(); }} onBlur={typingStopped} onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey) return;
            // Enter confirms a candidate inside an IME composition (CJK keyboards,
            // and 229 is what Android keyboards report mid-composition); that
            // one belongs to the keyboard, not to the send.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            submitDraft();
          }} />
          {penWriting && isUntested("mobile.composer.penWriting") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
          {(draft.includes("\n") || draft.length > 60) && isUntested("mobile.composer.autoGrow") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
          {suggestedBy && <span className="composer-suggested-by" title={suggestedLocal && localSuggestion.model ? t("terminal.reader.suggestionByModel", { model: localSuggestion.model }) : t(suggestedLocal ? "terminal.reader.localSuggestion" : "terminal.reader.suggestion")}>
            {suggestedBy}{isUntested("agents.nextPromptSource") && <em>{t("mobile.focus.untested")}</em>}
          </span>}
          {suggested && !suggestedLocal && isUntested("mobile.composer.promptSuggestion") && <em className="composer-suggested-untested">{t("mobile.focus.untested")}</em>}
          {suggestedLocal && isUntested("agents.localNextPrompt") && <em className="composer-suggested-untested">{t("mobile.focus.untested")}</em>}
          {fieldDraft && <button className="composer-clear" onClick={clearDraft} aria-label={t("mobile.composer.clear")} title={t("mobile.composer.clear")}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>}
          {children}
  </>;
}

/** The mic: starts and stops the dictation, and ends spoken navigation. */
export function DictateButton({
  connected, voiceAvailable, listening, preparingVoice, dictateButton, handsFree, speaking, nav, stopVoice,
  cancelVoicePrep, startVoice,
}: {
  connected: boolean;
  voiceAvailable: boolean;
  listening: boolean;
  preparingVoice: boolean;
  dictateButton: RefObject<HTMLButtonElement>;
  handsFree: boolean;
  speaking: boolean;
  nav: ReturnType<typeof useVoiceNav>;
  stopVoice: ReturnType<typeof useVoiceInput>["stopVoice"];
  cancelVoicePrep: ReturnType<typeof useVoiceInput>["cancelVoicePrep"];
  startVoice: ReturnType<typeof useVoiceInput>["startVoice"];
}) {
  const t = useT();
  const dictateLabel = t(listening ? "mobile.voice.stop" : preparingVoice ? "mobile.voice.preparing" : "mobile.voice.dictate");
  return <button className={`composer-dictate${listening ? " listening" : ""}`} disabled={!connected || !voiceAvailable} title={t(voiceAvailable ? "mobile.voice.hint" : "mobile.voice.hintUnavailable")} aria-label={dictateLabel} aria-pressed={listening} ref={dictateButton} onClick={() => {
            // A tap ends spoken navigation, whatever else it does. A stop reads the
            // mode its in-flight words were said in, so it comes first.
            if (listening) {
              stopVoice();
              nav.end();
              return;
            }
            const navWasOpen = nav.end();
            if (preparingVoice) cancelVoicePrep();
            // A navigation line has the mic closed while it speaks: the tap stops
            // the voice and goes on to open the mic, as a tap on a quiet screen does.
            else if (handsFree && speaking && !navWasOpen) stopSpeaking();
            else {
              if (navWasOpen) stopSpeaking();
              // The tap is the gesture a browser wants before the page may speak
              // (navigation and the landing speak without one).
              unlockSpeech();
              void startVoice({ gate: false });
            }
          }}>{listening ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1" /></svg> : <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2.5" width="6" height="11" rx="3" /><path d="M5.5 10.5v1a6.5 6.5 0 0 0 13 0v-1M12 18v3.5" /></svg>}</button>;
}

/** An agent tab's tools: ＋, Plan | Goal, Clear or Undo, Commit, the key row's button. */
export function AgentTools({
  bare, connected, attachments, tools, undoing, undoable, undoClearConversation, clearConversation,
  commitSheet, setCommitSheet, setCommitRefresh, uncommittedCount, keysShown, toggleKeys,
}: {
  bare: boolean;
  connected: boolean;
  attachments: ReturnType<typeof useAttachments>;
  tools: ComposerTools;
  /** An Undo of a Clear is on its way. */
  undoing: boolean;
  undoable: boolean;
  undoClearConversation: () => void;
  clearConversation: () => void;
  commitSheet: boolean;
  setCommitSheet: Dispatch<SetStateAction<boolean>>;
  setCommitRefresh: ReturnType<typeof useSessionTranscript>["setCommitRefresh"];
  uncommittedCount: number;
  keysShown: boolean;
  toggleKeys: () => void;
}) {
  const t = useT();
  const { addSheet, setAddSheet, attachInputs } = attachments;
  const { prefixCommands, activePrefix, togglePrefix } = tools;
  return <>
            {attachInputs}
            <button className={`composer-add${addSheet ? " open" : ""}`} disabled={!connected} onClick={() => setAddSheet(true)} aria-label={t("mobile.add.title")} aria-haspopup="dialog" aria-expanded={addSheet} title={t("mobile.add.hint")}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></button>
            {/* Plan | Goal, one segment: lead the draft with `/plan` or `/goal`. */}
            <div className="composer-segment" role="group" aria-label={t("mobile.composer.prefixGroup")}>
            {prefixCommands.map((command) => {
              const plan = command === "/plan";
              return <button key={command} className={`composer-prefix${activePrefix === command ? " active" : ""}`} disabled={!connected} aria-pressed={activePrefix === command} onPointerDown={(event) => event.preventDefault()} onClick={() => togglePrefix(command)} title={t(plan ? "mobile.composer.planHint" : "mobile.composer.goalHint")}>{t(plan ? "mobile.composer.plan" : "mobile.composer.goal")}</button>;
            })}
            </div>
            {/* Clear sends /clear at once, draft or not; the draft stays. Right
                after one it reads Undo, until the new chat gets a prompt. An
                icon each, the word kept for a screen reader's own text. */}
            {undoing
              ? <button className="composer-tool composer-undoing" disabled aria-busy="true" onPointerDown={(event) => event.preventDefault()} aria-label={t("mobile.composer.undoing")} title={t("mobile.composer.undoing")}><span className="transcript-working-dots" aria-hidden="true"><i /><i /><i /></span><span className="visually-hidden">{t("mobile.composer.undoing")}</span></button>
              : undoable
              ? <button className="composer-tool" disabled={!connected} onPointerDown={(event) => event.preventDefault()} onClick={undoClearConversation} aria-label={t("mobile.composer.undoClearHint")} title={t("mobile.composer.undoClearHint")}><UndoIcon /><span className="visually-hidden">{t("mobile.composer.undoClear")}</span></button>
              : <button className="composer-tool" disabled={!connected} onPointerDown={(event) => event.preventDefault()} onClick={clearConversation} aria-label={t("mobile.composer.clearChat")} title={t("mobile.composer.clearChat")}><NewChatIcon /><span className="visually-hidden">{t("mobile.composer.clearChip")}</span></button>}
            {((undoable && isUntested("mobile.composer.undoClear")) || (undoing && isUntested("mobile.composer.undoing"))) && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
            {/* Commit opens its sheet: one commit, or split into several. */}
            {!bare && <button className="composer-tool composer-commit" disabled={!connected} onPointerDown={(event) => event.preventDefault()} onClick={() => { setCommitSheet(true); setCommitRefresh((count) => count + 1); }} aria-label={uncommittedCount > 0 ? t("mobile.commit.openCount", { count: uncommittedCount }) : t("mobile.commit.open")} aria-haspopup="dialog" aria-expanded={commitSheet} title={uncommittedCount > 0 ? t("mobile.commit.openCount", { count: uncommittedCount }) : t("mobile.commit.open")}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.5" /><path d="M2 12h6.5M15.5 12H22" /></svg>{uncommittedCount > 0 && <span className="composer-commit-count" aria-hidden="true">{uncommittedCount > 99 ? "99+" : uncommittedCount}</span>}</button>}
            {isUntested("mobile.composer.bar") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
            <span className="composer-spacer" />
            {/* Folds the key row below in and out, right of the spacer; it starts folded. */}
            <button className={`composer-keys${keysShown ? " open" : ""}`} onPointerDown={(event) => event.preventDefault()} onClick={toggleKeys} aria-label={t(keysShown ? "mobile.composer.keysHide" : "mobile.composer.keysShow")} aria-expanded={keysShown} aria-controls="terminal-keys" title={t(keysShown ? "mobile.composer.keysHide" : "mobile.composer.keysShow")}><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8" /></svg></button>
          </>;
}

export function SendButton({
  tab, connected, passwordPrompt, entry: { secret, secretSend }, chatInputBlocked, fieldDraft, attached,
  uploading, editing, editSending, sendHold, sendHoldHandlers, submitDraft,
}: {
  tab: TabRow;
  connected: boolean;
  passwordPrompt: boolean;
  entry: SecretEntry;
  chatInputBlocked: boolean;
  fieldDraft: string;
  attached: boolean;
  uploading: boolean;
  editing: ComposerEdit | null;
  editSending: boolean;
  sendHold: ComposerSend["sendHold"];
  sendHoldHandlers: ComposerSend["sendHoldHandlers"];
  submitDraft: ComposerSend["submitDraft"];
}) {
  const t = useT();
  return <button className="send-icon" disabled={passwordPrompt ? !secret || !connected : !connected || chatInputBlocked || (!fieldDraft.trim() && !attached) || uploading || editSending} {...(tab.kind === "agent" && !editing && !passwordPrompt ? sendHoldHandlers : {})} onClick={() => {
            if (passwordPrompt) {
              secretSend();
              return;
            }
            if (sendHold.current.fired) {
              sendHold.current.fired = false;
              return;
            }
            submitDraft();
          }} aria-label={t(editing && !editing.sent ? "mobile.composer.editSave" : "mobile.question.typeSend")}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 4 16 8-16 8 3-8-3-8Z" /><path d="M7 12h13" /></svg></button>;
}

/** The keys a phone's keyboard has none of. */
export function KeyRow({ ctrl, setCtrl, connected, press, setInterruptSheet }: {
  ctrl: boolean;
  setCtrl: Dispatch<SetStateAction<boolean>>;
  connected: boolean;
  press: ComposerSend["press"];
  setInterruptSheet: Dispatch<SetStateAction<boolean>>;
}) {
  const t = useT();
  return <div className="keys" id="terminal-keys">
      {isUntested("mobile.composer.keysToggle") && <em className="composer-untested keys-untested">{t("mobile.focus.untested")}</em>}
      <button className={ctrl ? "selected" : ""} aria-pressed={ctrl} disabled={!connected} onClick={() => setCtrl((on) => !on)}>Ctrl</button><button disabled={!connected} onClick={() => press("\u001b")}>Esc</button><button disabled={!connected} onClick={() => press("\t")}>Tab</button><button disabled={!connected} onClick={() => press("\u001b[D")}>←</button><button disabled={!connected} onClick={() => press("\u001b[A")}>↑</button><button disabled={!connected} onClick={() => press("\u001b[B")}>↓</button><button disabled={!connected} onClick={() => press("\u001b[C")}>→</button><button disabled={!connected} onClick={() => press("\r")}>Enter</button><button disabled={!connected} onClick={() => press("\u007f")}>⌫</button><button className="danger" disabled={!connected} onClick={() => setInterruptSheet(true)}>{t("mobile.keys.interrupt")}</button>
      </div>;
}
