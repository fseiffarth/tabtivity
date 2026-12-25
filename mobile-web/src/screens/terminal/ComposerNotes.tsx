// What the phone's composer says above its field: the voice lines, why a send
// or an edit did not go, and the files that go with the next message.
import { useT, type TranslationKey } from "../../../../src/lib/i18n";
import { type MessageEdit } from "../../terminal/rewind/edit";
import { ComposerThumb } from "../../components/InboxPreview";
import { inboxFileUrl, type TabRow } from "../../api";
import { isUntested } from "../../../../src/lib/untested";
import { type ComposerEdit } from "./useComposer";
import { useSessionEntries } from "./useSessionChat";
import { useTabbyGate } from "./useTabbyGate";
import { useHandsFree } from "./useHandsFree";
import { useVoiceNav } from "./useVoiceNav";
import { useVoiceLanding } from "./useVoiceLanding";
import { leafOfReference, uploadInFlight, type ChatInbox, type InboxUpload, type VoiceNote } from "./terminalShared";
import { type ComposerSend } from "./composerTypes";

/** The voice's one line: spoken navigation, hands-free, else the dictation. */
export function VoiceNotes({
  tab, nav, landingLine, voiceFailure, voiceAvailable, voiceStatus, voicePreview, handsFree,
  handsFreeLineFor, listening, tabbyGate,
}: {
  tab: TabRow;
  nav: ReturnType<typeof useVoiceNav>;
  landingLine: ReturnType<typeof useVoiceLanding>;
  voiceFailure: VoiceNote | null;
  voiceAvailable: boolean;
  voiceStatus: VoiceNote | null;
  voicePreview: string;
  handsFree: boolean;
  handsFreeLineFor: ReturnType<typeof useHandsFree>["handsFreeLine"];
  listening: boolean;
  tabbyGate: ReturnType<typeof useTabbyGate>;
}) {
  const t = useT();
  const navLine = voiceFailure ? null : nav.line ?? landingLine;
  /** A line's own register row ("Tabby help"), else navigation's. */
  const navUntested = navLine?.untested ? isUntested(navLine.untested) : isUntested("mobile.voice.navigate");
  const sayVoice = (note: VoiceNote) => t(note.key, note.language || note.params ? { ...note.params, ...(note.language ? { language: note.language } : {}) } : undefined);
  /** A browser without Web Speech says so from the start: no action clears
   * that, so it is derived rather than stored beside the failures that do. */
  const voiceProblem: VoiceNote | null = voiceFailure ?? (voiceAvailable ? null : { key: "mobile.voice.unavailable" });
  /** The Tabby gate's line: the cue after a spoken send, or the wait for a
   * prompt after the start word alone. */
  const tabbyLine = handsFree && listening && tabbyGate.line
    ? t(tabbyGate.line === "cue" ? "voice.gate.cue" : "voice.gate.listening")
    : "";
  const voiceLine = voiceProblem ? sayVoice(voiceProblem)
    : voicePreview ? t("mobile.voice.heard", { text: voicePreview })
    : tabbyLine ? tabbyLine
    : voiceStatus ? sayVoice(voiceStatus) : "";
  const handsFreeLine = handsFreeLineFor(voiceProblem !== null);
  /** A voice line over the composer: a button when a tap acts on it, else a
   * status line; each with its untested mark when that is on. */
  const voiceStrip = (line: { text: string; run?: () => void }, buttonUntested: boolean, statusUntested: boolean) => line.run
    ? <button type="button" className="voice-feedback hands-free" aria-live="polite" onClick={line.run}>{line.text}{buttonUntested && <em>{t("mobile.focus.untested")}</em>}</button>
    : <div className="voice-feedback hands-free" role="status" aria-live="polite">{line.text}{statusUntested && <em>{t("mobile.focus.untested")}</em>}</div>;
  return <>
      {tab.kind === "agent" && navLine && voiceStrip(navLine, navUntested, navUntested)}
      {/* The hands-free status line carries no untested mark; its button does. */}
      {tab.kind === "agent" && !navLine && handsFreeLine && voiceStrip(handsFreeLine, isUntested("mobile.voice.handsFree"), false)}
      {tab.kind === "agent" && !navLine && !handsFreeLine && voiceLine && <div className={voiceProblem ? "voice-feedback error" : "voice-feedback"} role={voiceProblem ? "alert" : "status"} aria-live="polite">{voiceLine}{listening && !voiceProblem && !voicePreview && (isUntested("mobile.voice.keepListening") || isUntested("mobile.voice.spokenSend") || isUntested("mobile.voice.draftEdits") || (tabbyLine !== "" && isUntested("mobile.voice.tabbyStart"))) && <em>{t("mobile.focus.untested")}</em>}</div>}
  </>;
}

/** Each move's own note: Undo, a subagent's message, the queue, an edit, Clear. */
export function ComposerNotes({
  undoNote, subagentNote, subagentTarget, subagentSending, queueNote, editNote, editing, messageEdit,
  cancelEdit, clearQueued, clearRefused, liveBusy, passwordPrompt, lastSent, sessionFocus,
}: {
  undoNote: TranslationKey | "";
  subagentNote: TranslationKey | "";
  subagentTarget: ComposerSend["subagentTarget"];
  subagentSending: boolean;
  queueNote: TranslationKey | "";
  editNote: TranslationKey | "";
  editing: ComposerEdit | null;
  messageEdit: MessageEdit;
  cancelEdit: () => void;
  clearQueued: boolean;
  clearRefused: boolean;
  liveBusy: boolean;
  passwordPrompt: boolean;
  lastSent: string;
  sessionFocus: boolean;
}) {
  const t = useT();
  return <>
      {undoNote && <div className="voice-feedback" role="status">{t(undoNote)}</div>}
      {(subagentNote || (subagentTarget && subagentSending)) && <div className={subagentNote ? "voice-feedback error" : "voice-feedback"} role={subagentNote ? "alert" : "status"}>{t(subagentNote || "mobile.subagent.sending")}{isUntested("mobile.subagent.input") && <em> · {t("mobile.focus.untested")}</em>}</div>}
      {queueNote && <div className="voice-feedback error" role="alert">{t(queueNote)}</div>}
      {editNote && !editing && <div className={editNote === "mobile.composer.heldEditFailed" ? "voice-feedback error" : "voice-feedback"} role="status">{t(editNote)}{editNote === "mobile.composer.heldNote" && <> {t("mobile.composer.holdToInterrupt")}{isUntested("mobile.composer.sendHold") && <> · <em>{t("mobile.focus.untested")}</em></>}</>}{isUntested("mobile.chat.editHeld") && <> · <em>{t("mobile.focus.untested")}</em></>}</div>}
      {editing && <div className="sign-in-notice" role="status">
        <span>{t(editNote === "mobile.composer.heldEditFailed" ? "mobile.composer.heldEditFailed" : !editing.sent ? "mobile.composer.editingHeld" : messageEdit.rewinding ? "terminal.reader.edit.rewinding" : editNote || "terminal.reader.edit.bar")}{(editing.sent ? isUntested("mobile.chat.editSent") : isUntested("mobile.chat.editHeld")) && <> · <em>{t("mobile.focus.untested")}</em></>}</span>
        <button onPointerDown={(event) => event.preventDefault()} disabled={messageEdit.rewinding} onClick={cancelEdit}>{t("mobile.composer.editCancel")}</button>
      </div>}
      {clearQueued && <div className="voice-feedback" role="status">{t("mobile.composer.clearQueued")}{isUntested("mobile.composer.clearQueued") && <> · <em>{t("mobile.focus.untested")}</em></>}</div>}
      {clearRefused && liveBusy && <div className="voice-feedback" role="status">{t("mobile.composer.clearBusy")}{isUntested("mobile.composer.clearBusy") && <> · <em>{t("mobile.focus.untested")}</em></>}</div>}
      {passwordPrompt && <div className="voice-feedback" role="status">{t("mobile.composer.passwordHint")}{isUntested("mobile.composer.passwordField") && <> · <em>{t("mobile.focus.untested")}</em></>}</div>}
      {lastSent && !sessionFocus && <div className="last-sent"><span>{t("mobile.composer.lastSent")}</span><p>{lastSent}</p></div>}
  </>;
}

/** The files that go with the next message. */
export function ComposerAttachments({ tab, uploads, uploading, inboxFiles, chatInbox, dismissUpload }: {
  tab: TabRow;
  uploads: InboxUpload[];
  uploading: boolean;
  inboxFiles: ReturnType<typeof useSessionEntries>["inboxFiles"];
  chatInbox: ChatInbox;
  dismissUpload: (id: number) => void;
}) {
  const t = useT();
  return <>
      {/* What goes with the next message, as pictures beside the draft —
          never as `@` text in it (`withAttachments` adds the references on
          Send). */}
      {uploads.some((upload) => !upload.failure) && <div className="composer-attachments" role="group" aria-label={t("mobile.inbox.attached")}>
        {uploads.map((upload) => {
          if (upload.failure) return null;
          const leaf = upload.reference === undefined ? undefined : leafOfReference(upload.reference);
          const known = leaf === undefined ? undefined : inboxFiles.get(leaf);
          const picture = upload.preview ?? (known && known.kind.startsWith("image/") ? inboxFileUrl(tab.id, known.name) : undefined);
          return <ComposerThumb key={upload.id} name={upload.name} picture={picture} kind={known?.kind} sending={leaf === undefined}
            onRemove={leaf === undefined ? undefined : () => dismissUpload(upload.id)} removeLabel={t("mobile.inbox.detach", { name: upload.name })}
            onView={known ? () => chatInbox.onOpen(known) : undefined} viewLabel={t("mobile.inbox.holdToView", { name: upload.name })} />;
        })}
        <small className="composer-attachments-note" role="status">
          {t(!uploading ? "mobile.inbox.attached" : uploads.some((upload) => uploadInFlight(upload) && upload.source === "desktop") ? "mobile.inbox.copyingNote" : "mobile.inbox.sendingNote")}
          {!uploading && <> · {t("mobile.inbox.holdToViewHint")}</>}
          {(isUntested("mobile.composer.attachHeld") || isUntested("mobile.composer.thumbnails") || isUntested("mobile.composer.holdToView")) && <> · <em>{t("mobile.focus.untested")}</em></>}
        </small>
      </div>}
  </>;
}
