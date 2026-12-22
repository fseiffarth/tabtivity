//! The phone's mail on a server: what `MobileBridgeHost` answers from the
//! window, answered from the daemon's own mail store with the same three
//! settings (`mail_read` on unless switched off; `mail_actions` and
//! `mail_reply` off unless switched on) and the same opaque ids.
// A refusal is the answer itself, carried as the `Err` of a lookup.
#![allow(clippy::result_large_err)]

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::*;
use crate::commands::mail as commands;
use crate::schema::mail::{MailDraft, MailFlag, MailFolder, MailFolderKind, MailHeader};

const PAGE_SIZE: u32 = 50;
const BODY_BYTES: usize = 24 * 1024;
const SYNC_WAIT: Duration = Duration::from_secs(5);
const SYNC_EVERY: Duration = Duration::from_secs(60);

struct Gates {
    read: bool,
    actions: bool,
    reply: bool,
}

fn gates(state: &HostState) -> Gates {
    let settings = settings(state);
    let flag = |key: &str| settings.get(crate::brand::MOBILE_HOST_KEY).and_then(|host| host.get(key)).and_then(|v| v.as_bool());
    Gates {
        read: flag("mail_read") != Some(false),
        actions: flag("mail_actions") == Some(true),
        reply: flag("mail_reply") == Some(true),
    }
}

pub(super) fn bounded(value: &str, max: usize) -> String {
    value[..value.floor_char_boundary(max.min(value.len()))].to_string()
}

/// A mail command's failure: a locked store is named, anything else is not
/// (a server's words about a mailbox stay in the daemon's log).
fn failed(code: &str, error: String) -> DesktopResponse {
    eprintln!("mobile: mail: {error}");
    refused(if error.contains("locked") { "mail_locked" } else { code })
}

fn kind_word(kind: &MailFolderKind) -> String {
    serde_json::to_value(kind).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()
}

fn id_of(state: &HostState, kind: &str, value: &str) -> String {
    opaque(state, "mail", &format!("{kind}:{value}")).unwrap_or_default()
}

fn public_folder(folder: &MailFolder, id: String) -> MobileMailFolder {
    MobileMailFolder {
        id,
        name: bounded(&folder.name, 160),
        kind: kind_word(&folder.kind),
        unread: folder.unread,
        total: folder.total,
    }
}

fn public_header(state: &HostState, header: &MailHeader) -> MobileMailHeader {
    MobileMailHeader {
        id: id_of(state, "message", &header.id),
        subject: bounded(&header.subject, 400),
        sender: MobileMailSender {
            name: header.from.name.as_deref().map(|name| bounded(name, 200)),
            address: bounded(&header.from.address, 254),
        },
        date: header.date.clone(),
        seen: header.seen,
        flagged: header.flagged,
        answered: header.answered,
        has_attachments: header.has_attachments,
        preview: bounded(&header.preview, 600),
    }
}

async fn accounts() -> Result<Vec<crate::schema::mail::MailAccount>, String> {
    let mut accounts = commands::mail_accounts_list().await?;
    accounts.truncate(12);
    Ok(accounts)
}

pub(super) async fn overview(state: &HostState) -> DesktopResponse {
    let gates = gates(state);
    if !gates.read {
        return refused("mail_read_disabled");
    }
    let accounts = match accounts().await {
        Ok(accounts) => accounts,
        Err(error) => return failed("mail_unavailable", error),
    };
    let mut remaining = 160usize;
    let mut rows = Vec::new();
    for account in accounts {
        let mut folders = Vec::new();
        if remaining > 0 {
            folders = match commands::mail_folders(ctx(state), account.id.clone(), false).await {
                Ok(folders) => folders,
                Err(error) => return failed("mail_unavailable", error),
            };
            folders.truncate(remaining.min(32));
        }
        remaining -= folders.len();
        let label = account.display_name.as_deref().filter(|s| !s.is_empty()).unwrap_or(if account.label.is_empty() {
            &account.address
        } else {
            &account.label
        });
        rows.push(MobileMailAccount {
            id: id_of(state, "account", &account.id),
            label: bounded(label, 160),
            address: bounded(&account.address, 254),
            folders: folders.iter().map(|f| public_folder(f, id_of(state, "folder", &f.id))).collect(),
        });
    }
    DesktopResponse::Mail {
        mail: MobileMailView::Overview { accounts: rows, actions: gates.actions, reply: gates.reply },
    }
}

async fn find_folder(state: &HostState, folder_id: &str) -> Option<MailFolder> {
    for account in accounts().await.ok()? {
        for folder in commands::mail_folders(ctx(state), account.id, false).await.ok()? {
            if id_of(state, "folder", &folder.id) == folder_id {
                return Some(folder);
            }
        }
    }
    None
}

/// Opening a folder checks it (the background sync fills Inbox, Sent and
/// Drafts only), at most once a minute. Answers whether the check still runs.
async fn sync_folder(state: &HostState, folder: &MailFolder) -> bool {
    static SYNCS: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    {
        let mut syncs = SYNCS.get_or_init(Default::default).lock_ok();
        if syncs.get(&folder.id).is_some_and(|at| at.elapsed() < SYNC_EVERY) {
            return false;
        }
        syncs.insert(folder.id.clone(), Instant::now());
    }
    let ctx = ctx(state);
    let (account, id) = (folder.account_id.clone(), folder.id.clone());
    let task = tokio::spawn(async move {
        if let Err(error) = commands::mail_sync(ctx, account, Some(id)).await {
            eprintln!("mobile: mail sync: {error}");
        }
    });
    tokio::time::timeout(SYNC_WAIT, task).await.is_err()
}

async fn headers(state: &HostState, folder: &str, offset: u32) -> Result<crate::schema::mail::MailHeaderPage, String> {
    commands::mail_headers(ctx(state), folder.to_string(), offset, PAGE_SIZE, None, None, None, None, None).await
}

pub(super) async fn folder(state: &HostState, folder_id: &str, offset: u32, fetch: bool) -> DesktopResponse {
    if !gates(state).read {
        return refused("mail_read_disabled");
    }
    let Some(mut folder) = find_folder(state, folder_id).await else {
        return refused("folder_not_found");
    };
    let mut syncing = false;
    if fetch && offset == 0 {
        syncing = sync_folder(state, &folder).await;
        if !syncing {
            folder = find_folder(state, folder_id).await.unwrap_or(folder);
        }
    }
    let page = match headers(state, &folder.id, offset).await {
        Ok(page) => page,
        Err(error) => return failed("mail_unavailable", error),
    };
    DesktopResponse::Mail {
        mail: MobileMailView::Folder {
            folder: public_folder(&folder, folder_id.to_string()),
            messages: page.items.iter().map(|h| public_header(state, h)).collect(),
            total: page.total,
            offset,
            syncing,
        },
    }
}

/// An opaque message id is resolved by re-reading the page that issued it.
async fn find_message(state: &HostState, folder_id: &str, message_id: &str, offset: u32) -> Result<MailHeader, DesktopResponse> {
    let Some(folder) = find_folder(state, folder_id).await else {
        return Err(refused("folder_not_found"));
    };
    let page = headers(state, &folder.id, offset).await.map_err(|error| failed("mail_unavailable", error))?;
    page.items
        .into_iter()
        .find(|header| id_of(state, "message", &header.id) == message_id)
        .ok_or_else(|| refused("message_not_found"))
}

/// The words of an HTML-only body: tags dropped, the few entities undone.
pub(super) fn text_of_html(html: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for c in html.chars() {
        match c {
            '<' => tag = true,
            '>' if tag => {
                tag = false;
                out.push(' ');
            }
            _ if !tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&amp;", "&")
}

pub(super) async fn message(state: &HostState, folder_id: &str, message_id: &str, offset: u32) -> DesktopResponse {
    let gates = gates(state);
    if !gates.read {
        return refused("mail_read_disabled");
    }
    let mut header = match find_message(state, folder_id, message_id, offset).await {
        Ok(header) => header,
        Err(refusal) => return refusal,
    };
    let body = match commands::mail_body(ctx(state), header.id.clone(), false).await {
        Ok(body) => body,
        Err(error) => return failed("mail_unavailable", error),
    };
    let source = body.text.clone().unwrap_or_else(|| body.html.as_deref().map(text_of_html).unwrap_or_default());
    let shown = bounded(&source, BODY_BYTES);
    // Opening reads it, as the desktop's reader does: only with mail actions on.
    if !header.seen && gates.actions {
        header.seen = true;
        let ctx = ctx(state);
        let id = header.id.clone();
        tokio::spawn(async move {
            if let Err(error) = commands::mail_flag(ctx, id, MailFlag::Seen, true).await {
                eprintln!("mobile: mail: {error}");
            }
        });
    }
    let truncated = body.truncated == Some(true) || shown.len() < source.len();
    DesktopResponse::Mail {
        mail: MobileMailView::Message {
            message: public_header(state, &header),
            body: shown,
            truncated,
            attachments: body
                .attachments
                .iter()
                .take(40)
                .map(|a| MobileMailAttachment { filename: bounded(&a.filename, 180), mime: bounded(&a.mime, 100), size: a.size })
                .collect(),
        },
    }
}

pub(super) async fn mark(
    state: &HostState,
    folder_id: &str,
    message_id: &str,
    offset: u32,
    action: MailMarkAction,
) -> DesktopResponse {
    let gates = gates(state);
    if !gates.read {
        return refused("mail_read_disabled");
    }
    if !gates.actions {
        return refused("mail_actions_disabled");
    }
    let header = match find_message(state, folder_id, message_id, offset).await {
        Ok(header) => header,
        Err(refusal) => return refusal,
    };
    let (flag, value) = match action {
        MailMarkAction::Seen => (MailFlag::Seen, true),
        MailMarkAction::Unseen => (MailFlag::Seen, false),
        MailMarkAction::Flag => (MailFlag::Flagged, true),
        MailMarkAction::Unflag => (MailFlag::Flagged, false),
    };
    if let Err(error) = commands::mail_flag(ctx(state), header.id, flag, value).await {
        return failed("mail_mark_failed", error);
    }
    folder(state, folder_id, offset, false).await
}

/// The reply the desktop's composer would make of `text`: to the original's
/// sender, under its subject, threaded by its `Message-ID`. The phone
/// supplied the words only.
pub(super) fn reply_draft(header: &MailHeader, original: Option<&str>, text: &str) -> MailDraft {
    let subject = header.subject.replace(['\r', '\n'], " ");
    let subject: String = subject.chars().filter(|c| !is_format_control(*c)).collect();
    let subject = if subject.to_lowercase().starts_with("re:") { subject } else { format!("Re: {subject}") };
    let body = match original.filter(|body| !body.is_empty()) {
        Some(original) => {
            let quoted: Vec<String> = original.split('\n').map(|line| format!("> {line}")).collect();
            format!("{text}\n\nOn {}, {} wrote:\n{}", header.date, header.from.address, quoted.join("\n"))
        }
        None => text.to_string(),
    };
    MailDraft {
        account_id: header.account_id.clone(),
        to: vec![header.from.address.clone()],
        subject,
        body_text: body,
        in_reply_to: header.rfc_message_id.clone(),
        ..MailDraft::default()
    }
}

/// Bidirectional and zero-width characters (`textSafety.ts`).
fn is_format_control(c: char) -> bool {
    matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

pub(super) async fn reply(state: &HostState, folder_id: &str, message_id: &str, offset: u32, text: &str) -> DesktopResponse {
    let gates = gates(state);
    if !gates.read {
        return refused("mail_read_disabled");
    }
    if !gates.reply {
        return refused("mail_reply_disabled");
    }
    if text.trim().is_empty() {
        return refused("empty_reply");
    }
    let header = match find_message(state, folder_id, message_id, offset).await {
        Ok(header) => header,
        Err(refusal) => return refusal,
    };
    if header.from.address.is_empty() {
        return refused("no_reply_address");
    }
    let original = commands::mail_body(ctx(state), header.id.clone(), false).await.ok().and_then(|b| b.text);
    let draft = reply_draft(&header, original.as_deref(), text);
    let saved = match commands::mail_draft_save(ctx(state), draft).await {
        Ok(saved) => saved,
        Err(error) => return failed("mail_reply_failed", error),
    };
    let staged = saved.staged.iter().map(|a| a.staged_id.clone()).collect();
    match commands::mail_draft_send(ctx(state), saved.id, staged, false, false).await {
        Ok(sent) if sent.error.is_none() => folder(state, folder_id, offset, false).await,
        Ok(sent) => failed("mail_reply_failed", sent.error.unwrap_or_default()),
        Err(error) => failed("mail_reply_failed", error),
    }
}

pub(super) async fn complete(
    state: &HostState,
    folder_id: &str,
    message_id: &str,
    offset: u32,
    draft: &str,
    warm: bool,
) -> DesktopResponse {
    let answer = |outcome: &str, text: Option<String>, model: Option<String>| DesktopResponse::MailComplete {
        text,
        outcome: outcome.to_string(),
        model,
    };
    let gates = gates(state);
    if !gates.read || !gates.reply {
        return answer("off", None, None);
    }
    if !warm && draft.trim().is_empty() {
        return answer("skipped", None, None);
    }
    let header = match find_message(state, folder_id, message_id, offset).await {
        Ok(header) => header,
        Err(refusal) => return refusal,
    };
    let (slot, account, message) = ("phone".to_string(), header.account_id, Some(header.id));
    let ctx = ctx(state);
    if warm {
        tokio::spawn(async move {
            let _ = commands::mail_ai_complete_warm(ctx, slot, account, message, String::new(), Vec::new()).await;
        });
        return answer("warmed", None, None);
    }
    match commands::mail_ai_complete(ctx, slot, account, message, String::new(), Vec::new(), draft.to_string()).await {
        Ok(done) => {
            let value = serde_json::to_value(&done).unwrap_or_default();
            let word = |key: &str| value.get(key).and_then(|v| v.as_str()).map(str::to_string);
            answer(word("status").as_deref().unwrap_or("unavailable"), word("text"), word("model"))
        }
        Err(error) => failed("mail_unavailable", error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reply_goes_to_the_sender_under_the_subject() {
        let header: MailHeader = serde_json::from_value(serde_json::json!({
            "id": "m1", "account_id": "a1", "folder_id": "f1", "uid": 1,
            "rfc_message_id": "<x@example.invalid>",
            "from": { "address": "ann@example.invalid" },
            "subject": "Draft\r\nBcc: eve@example.invalid",
            "to": [], "cc": [], "seen": false, "flagged": false, "answered": false,
            "has_attachments": false, "size": 1, "preview": "",
            "date": "2026-12-01T10:00:00Z",
        }))
        .expect("a header");
        let draft = reply_draft(&header, Some("one\ntwo"), "Thanks");
        assert_eq!(draft.to, ["ann@example.invalid"]);
        assert!(draft.subject.starts_with("Re: Draft") && !draft.subject.contains('\n'), "{}", draft.subject);
        assert!(draft.body_text.starts_with("Thanks\n\n") && draft.body_text.ends_with("> one\n> two"));
        assert_eq!(draft.in_reply_to.as_deref(), Some("<x@example.invalid>"));
    }

    #[test]
    fn an_html_body_reads_as_its_words() {
        assert_eq!(text_of_html("<p>a &amp; b</p>").trim(), "a & b");
    }
}
