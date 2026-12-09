import type { ChatList, StoredChat } from "./agents/agentChats";

/**
 * The phone's resume sheet, on the window's side (`MobileBridgeHost`'s
 * `tab_chats` / `resume_chat`): the earlier chats of an agent tab's folder
 * the Reader's Resume menu lists, each under an opaque id. The CLI's own
 * chat id never crosses to the phone (`services::mobile_control`): a row's
 * id is `mobile_opaque_id` (domain `chat`) over the tab's launch id and the
 * chat's, so it names one chat of one tab, and the window keeps the ids it
 * handed out to turn a pick back into the chat. A pick the window no longer
 * holds (it reloaded since the sheet opened) is looked for again in the
 * newest pages.
 */

/** One row of the phone's sheet (`protocol::MobileChat`). */
export interface MobileChatRow {
  id: string;
  title: string;
  last?: string;
  started?: string;
  updated: number;
  current: boolean;
}

/** Derives a chat's opaque id from its value (`mobile_opaque_id`). */
export type MintChatId = (value: string) => Promise<string>;

/** Ids kept per window; past it the oldest go. */
const MAX_KEPT = 600;
/** Pages a pick the window no longer holds is looked for in (30 chats each). */
const FIND_PAGES = 4;

/** `<pty id>\n<opaque id>` → the chat it was minted for. */
const kept = new Map<string, StoredChat>();

function keep(ptyId: string, token: string, chat: StoredChat): void {
  const key = `${ptyId}\n${token}`;
  kept.delete(key);
  kept.set(key, chat);
  while (kept.size > MAX_KEPT) {
    const oldest = kept.keys().next().value;
    if (oldest === undefined) break;
    kept.delete(oldest);
  }
}

/** What a chat's opaque id is minted over: the tab's launch id and the
 * chat's, so the same chat in another tab gets another id. */
export function chatIdValue(launchId: string, chatId: string): string {
  return `${launchId}\n${chatId}`;
}

/** A page of chats as the phone gets them, each id minted and kept. A chat
 * whose id cannot be minted (too long for the derivation) is not offered. */
export async function phoneChatRows(
  ptyId: string,
  launchId: string,
  chats: readonly StoredChat[],
  mint: MintChatId,
): Promise<MobileChatRow[]> {
  const rows = await Promise.all(chats.map(async (chat): Promise<MobileChatRow | null> => {
    let id: string;
    try {
      id = await mint(chatIdValue(launchId, chat.id));
    } catch {
      return null;
    }
    keep(ptyId, id, chat);
    return {
      id,
      title: chat.title,
      ...(chat.last ? { last: chat.last } : {}),
      ...(chat.started ? { started: chat.started } : {}),
      updated: chat.updated,
      current: chat.current,
    };
  }));
  return rows.filter((row): row is MobileChatRow => row !== null);
}

/** The chat the phone's opaque id `token` names for the tab: the one this
 * window handed it out for, else the one in the folder's newest pages whose
 * id mints to it. */
export async function chatOfToken(
  ptyId: string,
  launchId: string,
  token: string,
  list: (offset: number) => Promise<ChatList>,
  mint: MintChatId,
): Promise<StoredChat | undefined> {
  const known = kept.get(`${ptyId}\n${token}`);
  if (known) return known;
  let offset: number | undefined = 0;
  for (let page = 0; page < FIND_PAGES && offset !== undefined; page += 1) {
    const read = await list(offset);
    if (!read.supported) return undefined;
    for (const row of await phoneChatRows(ptyId, launchId, read.chats, mint)) {
      if (row.id === token) return kept.get(`${ptyId}\n${token}`);
    }
    offset = read.next;
  }
  return undefined;
}

/** Every kept id forgotten (tests). */
export function forgetMobileChats(): void {
  kept.clear();
}
