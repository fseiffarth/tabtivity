/** Mail on the phone: overview, folder, message, the two flag and reply writes
 * behind their own switches, and the local reply completion. `opaqueMailId`
 * stays in `MobileBridgeHost`, whose id mints a Rust test reads. */
import { useSettingsStore } from "../../../stores/settings";
import type { MailFolder, MailHeader } from "../../../types/mail";
import { formatAddress, formatMailDate, mailAccountsList, mailAiComplete, mailAiCompleteWarm, mailBody, mailDraftSave, mailDraftSend, mailFlag, mailFolders, mailHeaders, mailSync, stripFormatControls } from "../../../lib/mail";
import { useMailStore } from "../../../stores/mail";
import { useI18nStore, useT } from "../../../lib/i18n";
import { readUse24h } from "../../../lib/timeFormat";
import { BRAND, MOBILE_HOST_KEY } from "../../../lib/brand";
import { opaqueMailId } from "../MobileBridgeHost";
import type { MobileMailFolder, MobileMailAccount, MobileMailHeader, MailMarkAction, DesktopResponse } from "./protocol";

const MAIL_PAGE_SIZE = 25;
const MAIL_BODY_BYTES = 24 * 1024;

export function boundedText(value: string, maxBytes: number): { value: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length <= maxBytes) return { value, truncated: false };
  return {
    value: new TextDecoder().decode(bytes.slice(0, maxBytes)),
    truncated: true,
  };
}

function publicMailFolder(folder: MailFolder): MobileMailFolder {
  return {
    id: "",
    name: boundedText(folder.name, 160).value,
    kind: folder.kind,
    unread: folder.unread,
    total: folder.total,
  };
}

async function publicMailHeader(header: MailHeader): Promise<MobileMailHeader> {
  return {
    id: await opaqueMailId("message", header.id),
    subject: boundedText(header.subject, 400).value,
    sender: {
      name: header.from.name ? boundedText(header.from.name, 200).value : undefined,
      address: boundedText(header.from.address, 254).value,
    },
    date: header.date,
    seen: header.seen,
    flagged: header.flagged,
    answered: header.answered,
    has_attachments: header.has_attachments,
    preview: boundedText(header.preview, 600).value,
  };
}

/** The two phone-side mail writes are desktop settings, read here and nowhere
 * else: the sidecar cannot see mail settings, so it relays the desktop's
 * refusal and the phone hides the controls from the overview's answer. Both
 * default off and are switched separately — a flag write and an outbound
 * mail are different risks. */
function mailWriteGates() {
  const host = useSettingsStore.getState().settings?.[MOBILE_HOST_KEY];
  return { actions: host?.mail_actions === true, reply: host?.mail_reply === true };
}

/** Reading is a switch of its own, above both writes. Unlike them it defaults
 * ON — unset is what pairing has always allowed — so turning it off is an
 * explicit `false`. Off, every mail request is refused here, writes included. */
export function mailReadAllowed() {
  return useSettingsStore.getState().settings?.[MOBILE_HOST_KEY]?.mail_read !== false;
}

export const MAIL_READ_DISABLED: DesktopResponse = {
  status: "error",
  code: "mail_read_disabled",
  message: `Mail on the phone is switched off in ${BRAND.display}`,
};

async function configuredMailAccounts() {
  return (await mailAccountsList()).slice(0, 12);
}

export async function mailOverview(): Promise<DesktopResponse> {
  const accounts = await configuredMailAccounts();
  let remainingFolders = 160;
  const rows: MobileMailAccount[] = [];
  for (const account of accounts) {
    const folders = remainingFolders > 0
      ? (await mailFolders(account.id, false)).slice(0, Math.min(remainingFolders, 32))
      : [];
    remainingFolders -= folders.length;
    rows.push({
      id: await opaqueMailId("account", account.id),
      label: boundedText(account.display_name || account.label || account.address, 160).value,
      address: boundedText(account.address, 254).value,
      folders: await Promise.all(folders.map(async (folder) => ({
        ...publicMailFolder(folder),
        id: await opaqueMailId("folder", folder.id),
      }))),
    });
  }
  return { status: "mail", mail: { view: "overview", accounts: rows, ...mailWriteGates() } };
}

async function resolveMailFolder(folderId: string): Promise<MailFolder | null> {
  for (const account of await configuredMailAccounts()) {
    for (const folder of await mailFolders(account.id, false)) {
      if (await opaqueMailId("folder", folder.id) === folderId) return folder;
    }
  }
  return null;
}

/** How long a folder request waits for its folder's sync before answering
 * with what the index already holds (and `syncing`, so the phone asks again).
 * Under the 8 s desktop deadline of a `MailFolder` request. */
const MAIL_FOLDER_SYNC_WAIT_MS = 5_000;
/** A folder the phone opens again within this is not fetched again. */
const MAIL_FOLDER_SYNC_EVERY_MS = 60_000;
const mailFolderSyncs = new Map<string, { started: number; running: boolean; done: Promise<void> }>();

/** The index holds only what a sync fetched, and the background sync fetches
 * Inbox, Sent and Drafts; every other folder fills when it is checked on its
 * own — the desktop's Check mail with that folder open. The phone has no such
 * button, so opening a folder is that check: without it Archive, Trash and
 * every user folder read as empty and all mail looks like it is in the inbox.
 * One fetch per folder at a time, at most once a minute. */
function syncMailFolder(folder: MailFolder) {
  const last = mailFolderSyncs.get(folder.id);
  if (last && (last.running || Date.now() - last.started < MAIL_FOLDER_SYNC_EVERY_MS)) return last;
  const entry = { started: Date.now(), running: true, done: Promise.resolve() };
  entry.done = mailSync(folder.account_id, folder.id)
    .then(async () => {
      // Keep the desktop's folder rail counting what the phone just fetched.
      if (useMailStore.getState().foldersByAccount[folder.account_id]) {
        await useMailStore.getState().loadFolders(folder.account_id, false);
      }
    })
    .catch(() => {})
    .finally(() => { entry.running = false; });
  mailFolderSyncs.set(folder.id, entry);
  return entry;
}

/** `fetch` is the phone opening the folder; a write re-reading its page after
 * the change does not fetch. */
export async function mailFolderPage(folderId: string, offset: number, fetch = false): Promise<DesktopResponse> {
  let folder = await resolveMailFolder(folderId);
  if (!folder) return { status: "error", code: "folder_not_found", message: "Mail folder is unavailable" };
  let syncing = false;
  // Only the first page fetches: paging on through a folder reads the index.
  if (fetch && offset === 0) {
    const sync = syncMailFolder(folder);
    if (sync.running) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<"waiting">((resolve) => { timer = setTimeout(() => resolve("waiting"), MAIL_FOLDER_SYNC_WAIT_MS); });
      syncing = (await Promise.race([sync.done.then(() => "done" as const), waited])) === "waiting";
      clearTimeout(timer);
      // The sync recounted the folder; answer with those counts.
      if (!syncing) folder = (await resolveMailFolder(folderId)) ?? folder;
    }
  }
  const page = await mailHeaders(folder.id, offset, MAIL_PAGE_SIZE, null);
  return {
    status: "mail",
    mail: {
      view: "folder",
      folder: { ...publicMailFolder(folder), id: folderId },
      messages: await Promise.all(page.items.map(publicMailHeader)),
      total: page.total,
      offset,
      ...(syncing ? { syncing: true } : {}),
    },
  };
}

/** Resolve an opaque message id by re-reading exactly the page that issued it.
 * This both resolves it without exposing the store key and refuses a
 * stale/cross-folder capability. */
async function resolveMailMessage(
  folderId: string,
  messageId: string,
  offset: number,
): Promise<{ folder: MailFolder; header: MailHeader } | Extract<DesktopResponse, { status: "error" }>> {
  const folder = await resolveMailFolder(folderId);
  if (!folder) return { status: "error", code: "folder_not_found", message: "Mail folder is unavailable" };
  const page = await mailHeaders(folder.id, offset, MAIL_PAGE_SIZE, null);
  const pairs = await Promise.all(page.items.map(async (header) => ({
    header,
    id: await opaqueMailId("message", header.id),
  })));
  const header = pairs.find((entry) => entry.id === messageId)?.header;
  if (!header) return { status: "error", code: "message_not_found", message: "Mail message is unavailable" };
  return { folder, header };
}

export async function mailMessage(folderId: string, messageId: string, offset: number): Promise<DesktopResponse> {
  const resolved = await resolveMailMessage(folderId, messageId, offset);
  if ("status" in resolved) return resolved;
  const { header } = resolved;

  const body = await mailBody(header.id, false);
  const source = body.text ?? (body.html
    ? new DOMParser().parseFromString(body.html, "text/html").body.textContent ?? ""
    : "");
  const bounded = boundedText(source, MAIL_BODY_BYTES);
  // Opening a message reads it, as the desktop's own reader does — but marking
  // it read is a write, so only while the phone's mail actions are on. The
  // store's `setFlag` patches the desktop's list and recounts its folders; the
  // server round trip is not waited for (a refusal lands in the store's error).
  const markRead = !header.seen && mailWriteGates().actions;
  if (markRead) void useMailStore.getState().setFlag(header.id, "seen", true);
  return {
    status: "mail",
    mail: {
      view: "message",
      message: await publicMailHeader(markRead ? { ...header, seen: true } : header),
      body: bounded.value,
      truncated: !!body.truncated || bounded.truncated,
      attachments: body.attachments.slice(0, 40).map((attachment) => ({
        filename: boundedText(attachment.filename, 180).value,
        mime: boundedText(attachment.mime, 100).value,
        size: attachment.size,
      })),
    },
  };
}

/** Set or clear one flag from the phone. The desktop's own `mailFlag` does the
 * work — local index first, then the server, a refusal reported — and the
 * answer is the refreshed page so the phone's list is right without a second
 * round trip. Only the four verbs exist; delete and move never reach here. */
export async function mailMark(folderId: string, messageId: string, offset: number, action: MailMarkAction): Promise<DesktopResponse> {
  if (!mailWriteGates().actions) {
    return { status: "error", code: "mail_actions_disabled", message: `Mail actions from the phone are switched off in ${BRAND.display}` };
  }
  const resolved = await resolveMailMessage(folderId, messageId, offset);
  if ("status" in resolved) return resolved;
  const flag = action === "seen" || action === "unseen" ? "seen" : "flagged";
  const value = action === "seen" || action === "flag";
  try {
    await mailFlag(resolved.header.id, flag, value);
  } catch (reason) {
    return { status: "error", code: "mail_mark_failed", message: boundedText(String(reason), 400).value };
  }
  return mailFolderPage(folderId, offset);
}

const MAIL_REPLY_DISABLED: DesktopResponse = {
  status: "error",
  code: "mail_reply_disabled",
  message: `Replies from the phone are switched off in ${BRAND.display}`,
};

/** A plain-text reply typed on the phone. The phone supplied the text and
 * nothing else: the recipient is the original's `From`, the subject its
 * subject behind the reply prefix, and `In-Reply-To` its RFC `Message-ID` —
 * the same derivation the desktop composer makes, so a phone can only answer
 * someone who already wrote. Sent through the desktop's draft path with sign
 * and encrypt off; a send that fails leaves the draft in Drafts and reports
 * the reason. */
export async function mailReply(
  folderId: string,
  messageId: string,
  offset: number,
  text: string,
  t: ReturnType<typeof useT>,
): Promise<DesktopResponse> {
  if (!mailWriteGates().reply) return MAIL_REPLY_DISABLED;
  if (!text.trim()) return { status: "error", code: "empty_reply", message: "The reply is empty" };
  const resolved = await resolveMailMessage(folderId, messageId, offset);
  if ("status" in resolved) return resolved;
  const { header } = resolved;
  if (!header.from.address) {
    return { status: "error", code: "no_reply_address", message: "The original message carries no sender address" };
  }
  const subjectBase = stripFormatControls(header.subject);
  const subject = (subjectBase.toLowerCase().startsWith("re:") ? subjectBase : `${t("mail.replyPrefix")}${subjectBase}`)
    .replace(/[\r\n]/g, " ");
  const original = await mailBody(header.id, false).catch(() => null);
  // The original may have come from the server: asked again before anything is
  // written, for a switch turned off meanwhile.
  if (!mailReadAllowed()) return MAIL_READ_DISABLED;
  if (!mailWriteGates().reply) return MAIL_REPLY_DISABLED;
  const quoted = (original?.text ?? "").split("\n").map((line) => `> ${line}`).join("\n");
  const lang = useI18nStore.getState().lang;
  const use24h = readUse24h();
  const intro = t("mail.quotedIntro", { date: formatMailDate(header.date, lang, use24h), sender: formatAddress(header.from) });
  try {
    const saved = await mailDraftSave({
      id: "",
      account_id: header.account_id,
      to: [header.from.address],
      cc: [],
      bcc: [],
      subject,
      body_text: original?.text ? `${text}\n\n${intro}\n${quoted}` : text,
      ...(header.rfc_message_id ? { in_reply_to: header.rfc_message_id } : {}),
      staged: [],
    });
    const result = await mailDraftSend(saved.id, saved.staged.map((a) => a.staged_id));
    if (result.error) {
      return { status: "error", code: "mail_reply_failed", message: boundedText(result.error, 400).value };
    }
  } catch (reason) {
    return { status: "error", code: "mail_reply_failed", message: boundedText(String(reason), 400).value };
  }
  return mailFolderPage(folderId, offset);
}

/** The slot every phone completion uses: one reply box is open at a time. */
const PHONE_COMPLETE_SLOT = "phone";

/**
 * How the reply typed on the phone goes on, by the desktop's local Mail model
 * (`docs/mail_autocomplete_plan.md` D4): the phone asks through this window,
 * which resolves the opaque ids as the reply does and hands the backend the
 * original's store key — the raw key goes window to backend only, and the
 * answer carries text, outcome and model, nothing else. The settings, AI
 * switch, model, lock and account gates are the backend's; the window adds
 * only the phone's own two (mail read, reply). A warm-up answers `warmed` at
 * once and runs on in the background. Not a mutation: a completion never
 * queues behind a reply.
 */
export async function mailCompleteFor(folderId: string, messageId: string, offset: number, draft: string, warm: boolean): Promise<DesktopResponse> {
  const answer = (outcome: string, text: string | null = null, model?: string | null): DesktopResponse =>
    ({ status: "mail_complete", text, outcome, ...(model ? { model } : {}) });
  if (!mailReadAllowed() || !mailWriteGates().reply) return answer("off");
  if (!warm && !draft.trim()) return answer("skipped");
  const resolved = await resolveMailMessage(folderId, messageId, offset);
  if ("status" in resolved) return resolved;
  const { header } = resolved;
  const ctx = { slot: PHONE_COMPLETE_SLOT, accountId: header.account_id, messageId: header.id, subject: "", to: [] as string[] };
  if (warm) {
    void mailAiCompleteWarm(ctx);
    return answer("warmed");
  }
  const result = await mailAiComplete(ctx, draft);
  return answer(result.status, result.text, result.model);
}
