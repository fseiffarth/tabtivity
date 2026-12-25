/** An agent's markup questions on the phone: read, answered, dismissed. */
import { holdPhonePrompt } from "../../../lib/agents/phoneHolds";
import { answerMarkupAsk, askedByAnotherTab, dismissMarkupAsk, listTabMarkupAsks, listTabMarkupTicks, reopenMarkupAsk, type MarkupAnswer, type MarkupAnsweredTo, type MarkupTick } from "../../../lib/viewers/markupQuestions";
import { markupErrorCode } from "../../../lib/viewers/pdfMarkup";
import { queuePromptForTab } from "../../../stores/agents/agentPrompts";
import type { DesktopResponse, MobileMarkupAnswer } from "./protocol";
import { mobileScope, scheduleTargetTab } from "./scope";

/** The ask codes `markup_mcp_answer` / `_dismiss` refuse with, passed to the
 * phone as they are; anything else is the window's own failure. */
const MARKUP_ASK_CODES = new Set(["superseded", "answered", "gone", "invalid_answer"]);

/** The tab a markup question request names, as `markup_mcp`'s key: the
 * project and the tab's stable schedule target. A box or the root console
 * has no project folder for an ask to be bound under, so none is wired. */
function markupTarget(projectId: string, tmuxSession: string): { projectId: string; target: string } | DesktopResponse {
  const scope = mobileScope(projectId);
  if (!scope) return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab?.scheduleTargetId) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  return { projectId: scope.id, target: tab.scheduleTargetId };
}

/** The refusal of an open ask another tab made, or undefined: a question of a
 * tab the phone cannot list (an agent in a container) is on its markup's list
 * all the same, and naming a tab it can list must not answer or close it. The
 * Mobile host's own `markup_here` refuses an answer the same way. The list
 * asks the host too, which can take seconds: the reach is asked again after it. */
async function notThisTabs(key: { projectId: string; target: string }, askId: string): Promise<DesktopResponse | undefined> {
  const another = await askedByAnotherTab(key.projectId, key.target, askId);
  if (!mobileScope(key.projectId)) return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  if (!another) return undefined;
  return { status: "error", code: "gone", message: "The agent's questions are not this tab's" };
}

/** The agent tab's open markup question for the phone's markup card (`path`:
 * the project-relative file its view shows, resolved by the sidecar) or, with
 * no path, for its Focus banner. The file goes as its leaf name; for the
 * banner also as its path, which only the sidecar reads (it hands the phone a
 * sealed files row instead). Beside them the marks the agent ticked off with
 * `markup_done` for the same file. Both are read off the project's markup
 * objects (`docs/markup_objects_plan.md` §2.4): the asks and ticks whose tab
 * is this one — none when this backend cannot list them. */
export async function markupQuestionsFor(projectId: string, tmuxSession: string, path: string | undefined): Promise<DesktopResponse> {
  const key = markupTarget(projectId, tmuxSession);
  if ("status" in key) return key;
  if (!mobileScope(projectId)?.project) return { status: "markup_questions", asks: [], ticks: [] };
  const [asks, ticks] = await Promise.all([
    listTabMarkupAsks(key.projectId, key.target, path),
    listTabMarkupTicks(key.projectId, key.target, path).catch((): MarkupTick[] => []),
  ]);
  return {
    status: "markup_questions",
    ticks,
    asks: asks.map((ask) => ({
      id: ask.id,
      ...(ask.fileName ? { file_name: ask.fileName } : {}),
      ...(path === undefined && ask.file ? { path: ask.file } : {}),
      questions: ask.questions.map((question) => ({
        question: question.question,
        ...(question.header ? { header: question.header } : {}),
        options: question.options.map((option) => (option.description ? { label: option.label, description: option.description } : { label: option.label })),
        multi_select: question.multiSelect,
        ...(question.page !== undefined ? { page: question.page } : {}),
        ...(question.quote ? { quote: question.quote } : {}),
      })),
    })),
  };
}

/** The phone answered an agent's markup question: the desktop takes the
 * answer (`markup_mcp_answer` builds the prompt; the phone never does) and
 * delivers it as `holdTabPrompt` delivers a phone prompt — a send-now rule the
 * scheduler types into the CLI's queue at once. Should that fail, the ask is
 * reopened with the answer's receipt, exactly as the desktop card does, so
 * the phone's card stays and a retry is not refused as `answered`. */
export async function answerMarkupFromPhone(projectId: string, tmuxSession: string, askId: string, answers: MobileMarkupAnswer[], phoneDevice?: string): Promise<DesktopResponse> {
  const key = markupTarget(projectId, tmuxSession);
  if ("status" in key) return key;
  const refused = await notThisTabs(key, askId);
  if (refused) return refused;
  const shaped: MarkupAnswer[] = answers.map((answer) => (typeof answer.other === "string"
    ? { options: answer.options ?? [], other: answer.other }
    : { options: answer.options ?? [] }));
  let taken: MarkupAnsweredTo;
  try {
    taken = await answerMarkupAsk(key.projectId, askId, shaped);
  } catch (cause) {
    const code = markupErrorCode(cause);
    if (MARKUP_ASK_CODES.has(code)) return { status: "error", code, message: "The agent's questions did not take this answer" };
    throw cause;
  }
  try {
    // The tab that asked takes the prompt (the answer names it).
    const { id } = await queuePromptForTab(key.projectId, taken.scheduleTargetId || key.target, taken.prompt, { phoneDevice });
    holdPhonePrompt(id);
  } catch {
    try {
      await reopenMarkupAsk(key.projectId, askId, taken.receipt);
      return { status: "error", code: "delivery_failed", message: "The answer could not be queued; the questions are open again" };
    } catch {
      return { status: "error", code: "not_delivered", message: "The answer could not be queued, and the questions have closed" };
    }
  }
  return { status: "seen" };
}

/** **Answer in chat instead** on the phone: the ask closes everywhere. */
export async function dismissMarkupFromPhone(projectId: string, tmuxSession: string, askId: string): Promise<DesktopResponse> {
  const key = markupTarget(projectId, tmuxSession);
  if ("status" in key) return key;
  const refused = await notThisTabs(key, askId);
  if (refused) return refused;
  try {
    await dismissMarkupAsk(key.projectId, askId);
  } catch (cause) {
    const code = markupErrorCode(cause);
    if (MARKUP_ASK_CODES.has(code)) return { status: "error", code, message: "The agent's questions are no longer open" };
    throw cause;
  }
  return { status: "seen" };
}
