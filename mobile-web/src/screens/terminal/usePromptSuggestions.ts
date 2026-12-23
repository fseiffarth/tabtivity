// The words offered in the phone's composer: Claude's own prompt suggestion or
// the desktop's local model's, and how the prompt being typed goes on.
// Refs and setters the screen passes in are stable, so where `exhaustive-deps`
// cannot tell, the rule is disabled at the site.
import { useT } from "../../../../src/lib/i18n";
import { useEffect, useMemo, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { completePrompt, getNextPrompt, type SessionTranscript, type TabRow } from "../../api";
import { type ReadableLine } from "../../terminal/readableScreen";
import { readPromptSuggestion } from "../../terminal/promptSuggestion";
import {
  NEXT_PROMPT_CLAUDE_SETTLE_MS, NEXT_PROMPT_SETTLE_MS, useNextPrompt, usePageShown,
  usePromptCompletion, useWorkEndKey,
} from "../../terminal/nextPrompt";
import { type SelectPrompt } from "../../terminal/selectPrompt";
import { type PendingPrompt } from "../../terminal/pendingPrompts";
import { type ComposerEdit } from "./useComposer";
import { type ComposerSend, type ComposerTools } from "./composerTypes";

export function usePromptSuggestions({
  tab, cloudTab, agentLabel, agentKey, connected, cliReady, liveBusy, liveQuestion, liveScreen,
  transcript, pending, subagentTarget, editing, listening, slashMenu, draft, setDraft, draftRef,
  suggestionRef, composerInput,
}: {
  tab: TabRow;
  cloudTab: boolean;
  agentLabel: string;
  agentKey: string;
  connected: boolean;
  cliReady: boolean;
  liveBusy: boolean;
  liveQuestion: SelectPrompt | null;
  liveScreen: ReadableLine[];
  transcript: SessionTranscript | null;
  pending: PendingPrompt[];
  subagentTarget: ComposerSend["subagentTarget"];
  editing: ComposerEdit | null;
  listening: boolean;
  slashMenu: ComposerTools["slashMenu"];
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  draftRef: MutableRefObject<string>;
  /** The suggestion already dealt with, and the one the field still holds. */
  suggestionRef: MutableRefObject<{ offered: string; filled: string }>;
  composerInput: RefObject<HTMLTextAreaElement>;
}) {
  const t = useT();
  /** Claude Code's prompt suggestion, dimmed in its own empty box
   * (`promptSuggestion.ts`). It is put into the field in either view — never
   * sent, and only once per suggestion — so the reader edits it or sends it as
   * they would take it with Tab in the CLI. `liveQuestion` is the chat's alone;
   * in the Terminal view a dialog on screen is no box, so it reads as "". */
  const screenSuggestion = useMemo(
    () => (tab.kind === "agent" && !liveQuestion && !liveBusy ? readPromptSuggestion(liveScreen, agentLabel) : ""),
    [tab.kind, liveQuestion, liveBusy, liveScreen, agentLabel],
  );
  /** Where the CLI draws none (any but Claude, or a Claude turn it skipped
   * one on), the desktop's local model's guess (`terminal/nextPrompt.ts`):
   * asked once per ended turn, the turn fed to it ahead while the agent works
   * and the stored session moves (Chat view: Terminal reads none) — not on a
   * local-model tab, whose turn holds the GPU. A field holding only the
   * suggestion still counts as empty. */
  const pageShown = usePageShown();
  const idleTurn = useWorkEndKey(liveBusy);
  const localSuggestion = useNextPrompt({
    // Not before the CLI has drawn its input box: an unpainted screen reads idle.
    enabled: tab.kind === "agent" && !cloudTab && connected && cliReady && pageShown && !subagentTarget,
    working: liveBusy,
    turnKey: liveQuestion ? null : idleTurn,
    progress: transcript?.version,
    canWarm: () => tab.local_model !== true,
    settleMs: agentKey === "claude" ? NEXT_PROMPT_CLAUDE_SETTLE_MS : NEXT_PROMPT_SETTLE_MS,
    screenSuggestion,
    composerEmpty: !draft || draft === suggestionRef.current.filled,
    ask: (phase) => getNextPrompt(tab.id, phase),
  });
  const promptSuggestion = screenSuggestion || localSuggestion.text;
  const suggestionOffered = promptSuggestion && connected && !subagentTarget && pending.length === 0 && !editing ? promptSuggestion : "";
  useEffect(() => {
    const state = suggestionRef.current;
    let draftNow = draftRef.current;
    // Gone from the CLI's box (sent, taken, a new turn): a field still holding
    // exactly it goes with it; one the reader has changed is theirs.
    if (state.filled && state.filled !== suggestionOffered) {
      const gone = state.filled;
      state.filled = "";
      if (draftNow === gone) {
        draftNow = "";
        setDraft("");
      }
    }
    if (!promptSuggestion) state.offered = "";
    if (!suggestionOffered || suggestionOffered === state.offered) return;
    // Offered once even when not taken: a reader typing or holding a draft
    // does not get the suggestion dropped into the middle of it later.
    state.offered = suggestionOffered;
    if (draftNow || document.activeElement === composerInput.current) return;
    state.filled = suggestionOffered;
    setDraft(suggestionOffered);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptSuggestion, suggestionOffered]);
  const suggested = !!draft && draft === suggestionRef.current.filled;
  /** What the field holds untouched is the local model's, not Claude's. */
  const suggestedLocal = suggested && !screenSuggestion && draft === localSuggestion.text;
  /** Who wrote what the field holds untouched: Claude, or the local model by
   * name ("Local model" from a backend that names none). */
  const suggestedBy = !suggested ? "" : suggestedLocal
    ? localSuggestion.model || t("terminal.reader.suggestionSourceLocal")
    : t("terminal.reader.suggestionSourceClaude");
  /** How the prompt being typed goes on, by the desktop's local model
   * (`usePromptCompletion`, `POST …/next-prompt`): a strip over the field
   * that a tap appends to the draft — a phone has no Tab. Not for a field
   * that still holds the untouched suggestion, the `/` menu, a prompt being
   * edited, a subagent's box, while the mic writes, or while a local-model
   * tab's own turn holds the GPU. */
  const completion = usePromptCompletion({
    enabled: tab.kind === "agent" && !cloudTab && connected && cliReady && pageShown && !subagentTarget && !suggested
      && !editing && !listening && slashMenu.length === 0 && !(tab.local_model === true && liveBusy),
    draft,
    atEnd: true,
    complete: (text) => completePrompt(tab.id, text),
  });
  /** The strip's words: the continuation, led by the word it finishes. */
  const completionShown = !completion.text ? ""
    : /^\s/u.test(completion.text) ? completion.text.trimStart()
    : `${/\S*$/u.exec(draft)?.[0] ?? ""}${completion.text}`;
  return { suggested, suggestedLocal, suggestedBy, localSuggestion, completion, completionShown };
}
