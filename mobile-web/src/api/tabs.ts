import type { ModelRows } from "../terminal/modelRows";
import { SIGN_IN_CALLBACK_TIMEOUT, TAB_CREATE_TIMEOUT, api } from "./core";
import type { ActivityTab } from "./projects";
import type { HostMachineRow, TabRow, WorktreeRow } from "./rows";

/** Mirrors the desktop's `protocol::MAX_TAB_LABEL`: the catalog truncates a
 * label to this many characters when it publishes one, so a longer rename would
 * come back as different text than was typed. */
export const MAX_TAB_LABEL = 120;

/** A tab a search found, with its project; `matched` says by what. */
export interface TabHit extends ActivityTab { matched: "label" | "session" }

/** `GET /api/v1/tabs/search?q=<words>[&project=<id>]` — the tabs whose name
 * holds every word, or whose session id starts with what was typed (8
 * characters at least), in one project or in all. The desktop compares the
 * ids; none is ever sent here. */
export async function searchTabs(query: string, projectId?: string, signal?: AbortSignal): Promise<TabHit[]> {
  const scope = projectId ? `&project=${encodeURIComponent(projectId)}` : "";
  return (await api<{ tabs?: TabHit[] }>(`/api/v1/tabs/search?q=${encodeURIComponent(query)}${scope}`, { signal })).tabs ?? [];
}

/** `PUT /api/v1/tabs/{id}` — rename one agent tab. The desktop owns the tab
 * layout, so this is a bridge call and needs desktop Tabtivity to be open. */
export function renameTab(tabId: string, label: string): Promise<{ tab?: TabRow; label?: string }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}`, { method: "PUT", body: JSON.stringify({ label }) });
}

/** `PUT /api/v1/tabs/{id}/color` — paint one tab, agent or shell, with a colour
 * from the palette, or clear it by passing `null`. Only the palette id crosses;
 * both surfaces resolve it to the same hex (see `tabColors.ts`). Its own route
 * rather than a field on the rename above, because the rename is agent-only
 * while a colour is for any tab the phone lists. A bridge call, so it needs
 * desktop Tabtivity open. */
export function setTabColor(tabId: string, color: string | null): Promise<{ tab?: TabRow; color?: string | null }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/color`, { method: "PUT", body: JSON.stringify({ color }) });
}

/** `POST /api/v1/tabs/{id}/prompt` — tell the desktop what the composer just
 * sent to this agent tab, for its prompt history: the words went to tmux over
 * the terminal socket, where the desktop never sees them. Fire-and-forget —
 * the prompt is already on its way, and a lost report costs a list row. */
export function reportSentPrompt(tabId: string, message: string): Promise<unknown> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/prompt`, { method: "POST", body: JSON.stringify({ message }) });
}

/** `POST /api/v1/tabs/{id}/held` — a prompt sent while the agent works: the
 * desktop holds it and types it at the tab's next safe idle point, so it can
 * still be edited (`editHeldPrompt`). Answers the id to edit it by; refused
 * when there is no desktop window to hold it. */
export async function holdPrompt(tabId: string, message: string): Promise<string> {
  const { id } = await api<{ id: string }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/held`, { method: "POST", body: JSON.stringify({ message }) });
  return id;
}

/** `PUT /api/v1/tabs/{id}/held/{heldId}` — new words for a held prompt.
 * `409 held_gone` once the agent has it, `409 held_busy` while it is typed. */
export function editHeldPrompt(tabId: string, heldId: string, message: string): Promise<unknown> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/held/${encodeURIComponent(heldId)}`, { method: "PUT", body: JSON.stringify({ message }) });
}

/** Where the ⎇ chip can move an agent tab: the project folder (`main`, empty
 * label) and its linked worktrees by opaque id, the one it runs in
 * (`current`), and whether its CLI takes the conversation along (`carries`)
 * or starts a new one there. No path crosses. */
export interface TabWorktrees { worktrees: WorktreeRow[]; current?: string; carries: boolean }

/** `GET /api/v1/tabs/{id}/worktrees` — asked when the ⎇ chip's sheet opens. */
export async function getTabWorktrees(tabId: string): Promise<TabWorktrees> {
  const body = await api<Partial<TabWorktrees>>(`/api/v1/tabs/${encodeURIComponent(tabId)}/worktrees`);
  return { worktrees: body.worktrees ?? [], ...(body.current ? { current: body.current } : {}), carries: body.carries === true };
}

/** `POST /api/v1/tabs/{id}/worktree` — move the agent tab to that worktree,
 * as the desktop Reader's ⎇ chip does: the desktop stops its CLI, takes the
 * conversation along where the CLI allows and restarts it there. `409
 * move_failed` means it restarted in its old folder. */
export function moveTabWorktree(tabId: string, worktree: string): Promise<{ moved: "carried" | "fresh" }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/worktree`, { method: "POST", body: JSON.stringify({ worktree }) }, WORKTREE_MOVE_TIMEOUT);
}

/** One place the locality chip can move an agent tab to: the desktop's own
 * copy (`here`, no label of its own) or one of the project's machines. */
export interface TabLocationRow extends HostMachineRow { here: boolean }
export interface TabLocations { locations: TabLocationRow[]; current?: string; carries: boolean }

/** `GET /api/v1/tabs/{id}/locations` — asked when the locality chip's sheet opens. */
export async function getTabLocations(tabId: string): Promise<TabLocations> {
  const body = await api<Partial<TabLocations>>(`/api/v1/tabs/${encodeURIComponent(tabId)}/locations`);
  return { locations: body.locations ?? [], ...(body.current ? { current: body.current } : {}), carries: body.carries === true };
}

/** Past the sidecar's 35 s wait on the desktop: the move stops the CLI and
 * copies the conversation over ssh before the respawn. */
const LOCATION_MOVE_TIMEOUT = 40_000;

/** `POST /api/v1/tabs/{id}/location` — move the agent tab to that place, as
 * the desktop tab's ⌂/☁ badge does: the desktop stops its CLI, takes the
 * conversation along where the CLI allows and restarts it there. `409
 * move_failed` means it restarted where it was; `409 host_offline` that the
 * desktop holds no connection to that machine. */
export function moveTabLocation(tabId: string, location: string): Promise<{ moved: "carried" | "fresh" }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/location`, { method: "POST", body: JSON.stringify({ location }) }, LOCATION_MOVE_TIMEOUT);
}

/** One model of a Tabby chat's sheet: `id` is what a switch sends, the words
 * are Claude's own picker's where the desktop read them. */
export interface AssistantModelRow { id: string; label: string; description?: string }

/** The models a Tabby chat's model chip can switch it to (the rows the
 * desktop's own chip lists) and the one it runs now. */
export interface AssistantModels { models: AssistantModelRow[]; current?: string }

/** Past the sidecar's 32 s wait on the desktop, whose first list for a Claude
 * chat comes from a probe that starts a CLI (`DesktopRequest::response_timeout`). */
const ASSISTANT_MODELS_TIMEOUT = 36_000;

/** `GET /api/v1/tabs/{id}/assistant-models` — asked when the chip's sheet opens
 * on a chat of the assistant scope, whose `/model` is off. A desktop that sends
 * no rows yet is read from its names. */
export async function getAssistantModels(tabId: string): Promise<AssistantModels> {
  const body = await api<{ models?: unknown; rows?: unknown; current?: unknown }>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/assistant-models`, undefined, ASSISTANT_MODELS_TIMEOUT);
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const rows: AssistantModelRow[] = Array.isArray(body.rows)
    ? body.rows.flatMap((row: unknown) => {
      const { id, label, description } = (row ?? {}) as Record<string, unknown>;
      const [shownId, shownLabel, note] = [text(id), text(label), text(description)];
      return shownId && shownLabel ? [note ? { id: shownId, label: shownLabel, description: note } : { id: shownId, label: shownLabel }] : [];
    })
    : [];
  const names = Array.isArray(body.models) ? body.models.filter((m): m is string => typeof m === "string") : [];
  return {
    models: rows.length > 0 ? rows : names.map((id) => ({ id, label: id })),
    ...(text(body.current) ? { current: text(body.current) } : {}),
  };
}

/** `GET /api/v1/tabs/{id}/model-rows` — the rows the tab's CLI build's own
 * model picker drew last time (`services::model_rows`), for the model sheet to
 * list while the session draws its picker. `409 not_this_machine` for a tab
 * whose CLI runs elsewhere. */
export function getModelRows(tabId: string): Promise<ModelRows> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/model-rows`);
}

/** `POST /api/v1/tabs/{id}/model-rows` — keep the rows just read off the
 * tab's live model picker for its CLI build. */
export function rememberModelRows(tabId: string, rows: ModelRows): Promise<{ kept: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/model-rows`, { method: "POST", body: JSON.stringify(rows) });
}

/** `POST /api/v1/tabs/{id}/assistant-model` — switch the chat to that model:
 * the desktop restarts its CLI on it and resumes the conversation (so the wait
 * is `WORKTREE_MOVE_TIMEOUT`'s). `409 tab_busy` while the chat is at work. */
export function switchAssistantModel(tabId: string, model: string): Promise<{ switched: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/assistant-model`, { method: "POST", body: JSON.stringify({ model }) }, WORKTREE_MOVE_TIMEOUT);
}

/** Past the sidecar's own 20 s wait on the desktop's move
 * (`DesktopRequest::response_timeout`), which stops the old CLI first. */
const WORKTREE_MOVE_TIMEOUT = 25_000;

/** `POST /api/v1/tabs/{id}/undo-clear` — take back this agent tab's last
 * `/clear`: the desktop types the resume of the conversation it ended (the
 * session id never comes here). `409 nothing_to_undo` once the session has
 * moved on. A bridge call, so it needs desktop Tabtivity open. */
export function undoClear(tabId: string): Promise<{ undone: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/undo-clear`, { method: "POST" });
}

/** One earlier conversation of an agent tab's folder, for the resume sheet:
 * an opaque id, its first prompt (`title`), its last when that is another,
 * when it started (ISO) and was last written (epoch ms), and whether it is
 * the chat the tab is in. No session id or path crosses. */
export interface EarlierChat { id: string; title: string; last?: string; started?: string; updated: number; current: boolean }
export interface EarlierChats { supported: boolean; chats: EarlierChat[]; next?: number }

/** `GET /api/v1/tabs/{id}/chats?offset=` — a page of the folder's earlier
 * chats, newest first, as the desktop Reader's Resume menu lists them.
 * `next` is where the following page starts. `409 remote_tab` /
 * `chats_unsupported` for a tab the desktop resumes none in, `503
 * desktop_unavailable` with no window. */
export async function getTabChats(tabId: string, offset = 0, signal?: AbortSignal): Promise<EarlierChats> {
  const body = await api<Partial<EarlierChats>>(`/api/v1/tabs/${encodeURIComponent(tabId)}/chats${offset > 0 ? `?offset=${offset}` : ""}`, signal ? { signal } : undefined, CHATS_TIMEOUT);
  const chats = Array.isArray(body.chats) ? body.chats.filter((chat): chat is EarlierChat =>
    !!chat && typeof chat.id === "string" && typeof chat.title === "string") : [];
  return { supported: body.supported === true, chats, ...(typeof body.next === "number" ? { next: body.next } : {}) };
}

/** Past the sidecar's 15 s wait on a page of chats. */
const CHATS_TIMEOUT = 20_000;
/** Past the sidecar's 25 s wait on a resume (a relaunch waits out the CLI). */
const RESUME_CHAT_TIMEOUT = 30_000;

/** `POST /api/v1/tabs/{id}/resume-chat` — take the tab onto an earlier chat,
 * named by the id `getTabChats` listed or by the words of a `/resume <words>`
 * (`{ query }`), as the desktop Reader's Resume does. `409 tab_busy` while
 * the agent works, `409 chat_ambiguous` when the words name several chats,
 * `409 chat_current` for the chat it is in, `404 chat_not_found`. */
export function resumeTabChat(tabId: string, pick: { chat: string } | { query: string }): Promise<{ resumed: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/resume-chat`, { method: "POST", body: JSON.stringify(pick) }, RESUME_CHAT_TIMEOUT);
}

/** `POST /api/v1/tabs/{id}/sign-in-callback` — the address the phone's
 * browser ended on after an agent's sign-in redirected it to `localhost`,
 * for the desktop to deliver to the CLI waiting there. The sidecar does it
 * itself, so this works with the desktop window closed. */
export function finishSignIn(tabId: string, url: string): Promise<{ delivered: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/sign-in-callback`, { method: "POST", body: JSON.stringify({ url }) }, SIGN_IN_CALLBACK_TIMEOUT);
}

/** `POST /api/v1/tabs/{id}/sign-in` — a sign-in tab for the CLI this agent
 * tab runs, beside it; the desktop picks the login command from the tab's
 * own. `alternate` asks for the CLI's other way in. */
export function openSignInTab(tabId: string, alternate: boolean, idempotencyKey: string): Promise<{ tab: TabRow }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/sign-in`, { method: "POST", body: JSON.stringify({ alternate, idempotency_key: idempotencyKey }) }, TAB_CREATE_TIMEOUT);
}

/** `POST /api/v1/tabs/{id}/teleport` — the session this cloud tab started,
 * pulled onto the desktop as a new agent tab in a fresh linked worktree
 * (Claude's `--teleport <session>`); `session` is the id the tab printed. */
export function openTeleportTab(tabId: string, session: string, idempotencyKey: string): Promise<{ tab: TabRow }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/teleport`, { method: "POST", body: JSON.stringify({ session, idempotency_key: idempotencyKey }) }, TAB_CREATE_TIMEOUT);
}

/** Which side of the anchor tab a dragged row lands on — the desktop's own
 * `reorderTabInScope` vocabulary, so both surfaces mean one thing by a drop. */
export type TabPlace = "before" | "after";

/** `PUT /api/v1/tabs/{id}/order` — move one tab next to another inside the same
 * project, the phone's half of the desktop Agents view's drag reorder. Both
 * tabs are named by their opaque ids; the answer is the project's tab ids in
 * the order the desktop now holds them, which is what the list reconciles
 * against after having rearranged itself on the drop. A bridge call, so it
 * needs desktop Tabtivity open. */
export function reorderTab(tabId: string, anchorId: string, place: TabPlace): Promise<{ tabs?: string[] }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/order`, {
    method: "PUT",
    body: JSON.stringify({ anchor: anchorId, place }),
  });
}

/** `DELETE /api/v1/tabs/{id}` — close one tab, agent or shell. Closing is the
 * desktop's own ×: the tab leaves the Tabtivity window, and the session behind it
 * keeps running and stays reattachable from the desktop's Sessions view. Like
 * the rename above it is a bridge call, so it needs desktop Tabtivity open. */
export function closeTab(tabId: string): Promise<{ closed: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}`, { method: "DELETE" });
}

/** `POST /api/v1/projects/{id}/tabs/reopen` — bring back a closed agent tab
 * (the newest, or the one `closedId` names) on the desktop, resuming its
 * conversation, as the desktop's own "Reopen closed agent tab" does. Answers
 * with the reopened tab's row; `409 nothing_to_reopen` once it is gone. */
export function reopenTab(projectId: string, closedId?: string): Promise<{ tab: TabRow }> {
  return api(`/api/v1/projects/${encodeURIComponent(projectId)}/tabs/reopen`, {
    method: "POST",
    body: JSON.stringify(closedId ? { closed_id: closedId } : {}),
  }, TAB_CREATE_TIMEOUT);
}

/** `POST /api/v1/tabs/{id}/archive` — put one tab into its project's archive,
 * as the desktop's tab menu Archive does: it is kept there and ends. Needs
 * desktop Tabtivity open (`503 desktop_unavailable`). */
export function archiveTab(tabId: string): Promise<{ archived: boolean }> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/archive`, { method: "POST" });
}

/** `POST /api/v1/projects/{id}/tabs/archived/{archiveId}/restore` — bring an
 * archived tab back in the desktop window. Answers with the tab's row when it
 * came back as a terminal this phone can open, `{ on_desktop: true }` when it
 * opened on the desktop only; `409 nothing_to_restore` once it is gone, `503
 * desktop_unavailable` with no window. */
export function restoreArchivedTab(projectId: string, archiveId: string): Promise<{ tab?: TabRow; on_desktop?: boolean }> {
  return api(`/api/v1/projects/${encodeURIComponent(projectId)}/tabs/archived/${encodeURIComponent(archiveId)}/restore`, {
    method: "POST",
  }, TAB_CREATE_TIMEOUT);
}
