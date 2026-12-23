import { useRef } from "react";
import type { useT } from "../../lib/i18n";
import { SILENT_START_MS, type SilentStartNotice } from "../../lib/terminal/terminalControl";

/** What the terminal says about itself (a copy, a silent start, a wait), in
 *  the current language, as refs: the handlers that say it are registered once
 *  inside the spawn effect, which a language change must not re-run. */
export function useTerminalNotices(t: ReturnType<typeof useT>) {
  // Announcement text for an accepted OSC 52 clipboard write, held in a ref because
  // the OSC handler is registered once inside the spawn effect.
  const clipboardNoticeRef = useRef(t("terminal.clipboardSetByProgram"));
  clipboardNoticeRef.current = t("terminal.clipboardSetByProgram");
  // What a user-made copy announces itself with (see `copyToClipboard` in the
  // mount effect). Under an agent TUI the highlight a drag leaves is wiped by
  // the program's next repaint within milliseconds, so without a word from the
  // app the copy looks like nothing happened — and Ctrl+Shift+C never showed
  // anything at all.
  const copiedNoticeRef = useRef<(text: string) => string>(() => "");
  copiedNoticeRef.current = (text) => {
    const lines = text.split("\n").length;
    return lines > 1 ? t("terminal.copiedLines", { n: lines }) : t("terminal.copiedChars", { n: text.length });
  };
  // What a tab still blank SILENT_START_MS after its launch says (see the timer
  // armed beside the spawn); a ref for the same reason as the two above.
  const silentStartTextRef = useRef<(kind: SilentStartNotice, program: string) => string>(() => "");
  silentStartTextRef.current = (kind, program) =>
    t(kind === "pending" ? "terminal.silentStartPending" : "terminal.silentStartNoOutput", {
      program: program || t("terminal.silentStartShell"),
      s: SILENT_START_MS / 1000,
    });
  // What the pane says when the Windows "full rights" acceptance was declined.
  const unfencedDeclinedTextRef = useRef<() => string>(() => "");
  unfencedDeclinedTextRef.current = () => t("unfencedPlatform.declined");
  // What an agent tab refused while AI is off waits with.
  const aiOffWaitingTextRef = useRef<() => string>(() => "");
  aiOffWaitingTextRef.current = () => t("terminal.aiOff.waiting");
  // The program ended; its launch failed; the user declined to connect a
  // machine tagged as a cluster login node (its two lines, ended as a terminal
  // wants them).
  const processExitedRef = useRef(t("terminal.processExited"));
  processExitedRef.current = t("terminal.processExited");
  const spawnErrorTextRef = useRef<(err: unknown) => string>(() => "");
  spawnErrorTextRef.current = (err) => t("terminal.spawnError", { error: String(err) });
  const hpcDeclinedTextRef = useRef<(target: string) => string>(() => "");
  hpcDeclinedTextRef.current = (target) => t("terminal.hpcDeclined", { target }).replace(/\n/g, "\r\n");
  const linkCopiedRef = useRef(t("terminal.linkCopied"));
  linkCopiedRef.current = t("terminal.linkCopied");
  // What a copy the clipboard refused says — a copy must never fail silently,
  // or the user pastes the old contents and learns nothing.
  const copyFailedRef = useRef(t("terminal.copyFailed"));
  copyFailedRef.current = t("terminal.copyFailed");
  const tRef = useRef(t);
  tRef.current = t;
  return { clipboardNoticeRef, copiedNoticeRef, silentStartTextRef, unfencedDeclinedTextRef, aiOffWaitingTextRef, processExitedRef, spawnErrorTextRef, hpcDeclinedTextRef, linkCopiedRef, copyFailedRef, tRef };
}
