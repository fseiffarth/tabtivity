import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { AskedQuestion } from "../../../mobile-web/src/api";
import { OPEN_QUEUED_QUESTION, type AsyncAnswer, queuedAnswerWrites, queuedPickerFooter, queuedPickerText, queuedQuestionHint, readQueuedPicker, replyPrompt } from "../../../mobile-web/src/screens/terminal/useAsyncAsk";
import { readableScreen } from "../../../mobile-web/src/terminal/readableScreen";
import { useT } from "../../lib/i18n";
import { isAiOffRefusal } from "../../lib/aiSwitch";
import { dialogOnScreen } from "../../lib/agents/dialogOnScreen";
import { typePaneKeys } from "../../lib/agents/paneKeys";
import { terminalFor } from "../../lib/terminal/terminalRegistry";
import { useProjectsStore } from "../../stores/projects";

const PICKER_WAIT_MS = 3_000;
const SCREEN_POLL_MS = 60;
/** Queued questions shift+← is walked past to reach the one answered. */
const MAX_STEPS = 8;

/** `say` sends an ordinary prompt: the answer to a question Codex has taken
 * out of its queue, which any other prompt makes it do. */
export function useReaderAsyncAsk(ptyId: string, sessionId: string | undefined, enabled: boolean, say: (text: string) => Promise<void>) {
  const t = useT();
  const operation = useRef<object | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  useLayoutEffect(() => {
    setSending(null);
    return () => { operation.current = null; };
  }, [ptyId, sessionId, enabled]);

  const pick = useCallback(async (key: string, asked: AskedQuestion, answer: AsyncAnswer) => {
    if (!enabled || operation.current || replyPrompt(asked, answer) === null) return;
    const term = terminalFor(ptyId);
    if (!term) return;

    const attempt = {};
    operation.current = attempt;
    setSending(key);
    const isCurrent = () => operation.current === attempt && terminalFor(ptyId) === term;
    const read = () => {
      const { lines } = readableScreen(term.buffer.active, term.rows);
      const picker = readQueuedPicker(lines, asked);
      const footer = queuedPickerFooter(lines);
      return { picker, queued: !!footer, next: !!footer?.next, canOpen: !footer && queuedQuestionHint(lines), screenText: queuedPickerText(lines) };
    };
    const waitFor = async (ready: (screen: ReturnType<typeof read>) => boolean) => {
      const deadline = Date.now() + PICKER_WAIT_MS;
      let screen = read();
      while (isCurrent() && !ready(screen) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, SCREEN_POLL_MS));
        if (isCurrent()) screen = read();
      }
      return screen;
    };

    try {
      let screen = read();
      if (screen.canOpen) {
        await typePaneKeys(ptyId, [OPEN_QUEUED_QUESTION]);
        screen = await waitFor((next) => next.queued && !!next.picker);
      }
      // Shift+Left opens the oldest question, then the next one.
      for (let step = 0; step < MAX_STEPS && isCurrent() && screen.next && !screen.picker; step += 1) {
        const shown = screen.screenText;
        await typePaneKeys(ptyId, [OPEN_QUEUED_QUESTION]);
        screen = await waitFor((next) => next.queued && next.screenText !== shown);
        if (screen.screenText === shown) break;
      }
      if (!isCurrent()) return;
      // Still a different one: leave its live card available so the user can
      // decide what to do with it.
      if (screen.queued && !screen.picker) return;
      // Neither a picker nor the hint, and no other dialog: out of the queue.
      const reply = replyPrompt(asked, answer);
      if (!screen.picker && !screen.canOpen && reply && dialogOnScreen(ptyId, "Codex") === false) {
        await say(reply);
        return;
      }
      if (!screen.picker) throw new Error("The queued question did not open");

      // The list may be taller than the area (Codex scrolls it with the
      // highlight): the walk goes by the printed numbers, not by rows seen.
      const writes = queuedAnswerWrites(screen.picker, asked, answer);
      if (writes.length === 0) throw new Error("The question already holds an answer");
      const row = typeof answer === "number" ? answer : asked.options?.length ?? 0;
      await typePaneKeys(ptyId, writes, () => dialogOnScreen(ptyId, "Codex"), (key) => {
        if (!isCurrent()) return false;
        const { picker } = read();
        if (!picker) return false;
        if (key !== "\r") return true;
        return picker.current === (asked.options?.length ? row + 1 : 0) && (typeof answer === "number" || picker.typed !== undefined);
      });
      await waitFor((next) => !next.picker);
    } catch (error) {
      if (isCurrent()) useProjectsStore.setState({ switchToast: t(isAiOffRefusal(error) ? "terminal.reader.answerAiOff" : "terminal.reader.answerFailed") });
    } finally {
      if (operation.current === attempt) {
        operation.current = null;
        setSending(null);
      }
    }
  }, [enabled, ptyId, say, t]);

  return { sending, pick };
}
