---
id: mail-calendar
title: Mail, calendar, to-do board and browser
keywords: [mail, email, imap, smtp, encryption, encrypt, passphrase, openpgp, pgp, gpg, signature, key, address book, contacts, vcard, ldif, thunderbird import, autocomplete, calendar, caldav, ics, event, reminder, todo, board, browser, web, agent column, docked agent, approvals]
related: [root-console, workspace-apps, server-sharing, local-models]
---

These surfaces are machine-wide, not per project. They open as overlays over
the whole window from their header indicator, or from the `+` menu.

## Mail

An IMAP/SMTP client with keyword rules, local-model help with drafts and
summaries, and encryption for what is stored on this machine. It is
on by default; **Settings → Workspace & apps → Mail** (Mail client) switches it off. The mail assistant runs only on a local Ollama model that you assign
to the **Mail** role in the Models & agents menu; nothing about your mail
leaves the machine. It refuses an Ollama cloud model (one that runs on
ollama.com) and any model Ollama does not list as installed. See
`local-models`.

While you write, the Mail model can finish the sentence you are typing as dim
text (**Autocomplete while writing**, a per-account switch in the Mail AI
settings, on unless you turn it off): Tab takes it, → takes one word. In a
reply it reads the mail you answer, but not a mail that arrived encrypted. The
phone's compose box offers the suggested continuation too (a "Take" button).

### Address book

**Address Book** in the mail toolbar opens your contacts in a tab of the mail
window. As in Thunderbird, there are two books. **Personal** holds the
contacts you add. **Collected Addresses** fills itself: after a send, each
recipient without a card is added (switch this off at the bottom of the
book's left column). A card holds a name, nickname, several addresses, phone
numbers, organization, postal address, birthday and notes. Mailing lists
group addresses under one name. **Import…** reads vCard (`.vcf`), LDIF
(`.ldif`) or a Thunderbird `abook.sqlite`; **Export…** writes vCard. An
imported card whose address is already in the book is merged into that card
rather than duplicated.

**From Thunderbird** imports every address book of every Thunderbird profile
on this computer, mailing lists included. Thunderbird's files are only read,
never changed. Its Collected Addresses go to Collected; everything else goes
to Personal. **Add from Inbox** adds the sender of every downloaded Inbox mail
to Collected Addresses. It skips automated senders (`noreply@…`, bounces,
the mailer daemon) and your own addresses, and it only uses mail already on
this machine.

While you type in To, Cc or Bcc, matching contacts and lists appear below the
field. Use ↑/↓ to move, Enter or Tab to pick, and Escape to close the list.
A list expands to its members' addresses. A contact's full nickname is
suggested first. The ☆ beside a message's sender adds them to the book, and
the ★ opens the card you already have. The address book stays on this
machine, encrypted with the rest of the local mail store.

### Encryption on this computer

Tabtivity offers to **encrypt the mail it keeps on this machine** — messages,
attachments and drafts — so a backup, a copy or a cloud-synced folder holds
nothing readable. Choose how it unlocks: **Use the system keychain**
(recommended: no prompt) or **Ask me for a passphrase** (typed once per
session; there is no way to recover a forgotten one). Existing mail can be
encrypted in place (**Encrypt existing mail**) or deleted and downloaded again
(**Delete and download again**), which never leaves an unencrypted copy on an
SSD. If the key cannot be read, the mail window shows a temporary mailbox: you
can read mail, but nothing is saved until you unlock. What stays readable on
disk: message counts, folder names, dates, sizes and read/starred flags.
Encryption does not protect against programs running as you while Tabtivity is
open.

### Signed and encrypted mail (OpenPGP)

Messages signed or encrypted with OpenPGP are checked and opened, and the
message shows what was checked: **verified**, **valid, key not checked** (you
have not confirmed the fingerprint with its owner), **signed by someone
else**, **does not check out**, or **no key to check it with**. A signature
covers the body only, not the subject, sender or date. When writing, **Sign
this message** and **Encrypt this message**; the subject and recipients stay
readable. Without a key for every recipient, sending is refused rather than
sent in the clear.

Keys: **Add a key** (paste or **From a file…**) for other people's public keys
— tick **I checked this fingerprint with its owner** only after comparing it in
person or by phone; **Copy out** gives your public key to share (your private
key is never exported); **Use for this account** binds your key to an
account (and trusts it when every address on the key is one of your
accounts), so use it only for a key that is really yours: an
imported private key starts out unchecked, and a "here is my key" file can be
someone else's private key with your contact's address on it. The button
appears only for a key that names the account's address. Importing an **RSA**
private key shows a warning: reading mail with it has a known timing weakness,
so prefer a key generated here for new mail. A key the
owner **revoked** or that has **expired** is labelled so and never used; an
imported private key asks you to confirm before it is bound to an account.
Tabtivity supports modern Curve25519 keys only, not RSA.

## Calendar

Events, reminders, and `.ics` import and export, with CalDAV sync that merges
by resource instead of replacing what is already there. Open it from the
status bar's calendar indicator (shown by default) or `+` → Calendar. Drag in the
grid to create an event.

A CalDAV server address must start with `https://`. Plain `http://` is refused,
because your password and calendar would cross the network unencrypted; for a
server on your own machine, put a TLS proxy in front of it. Your password goes
only to the server you entered and to other `https://` hosts under the same
domain (a provider may answer from `p42-caldav.example.com` when you typed
`caldav.example.com`). If you change an account from `http://` to `https://`,
its calendars on the same server move along. An edit that cannot
be sent right away (offline, a server error) stays on this computer and goes out
with the next sync. If the server changed or deleted the same entry meanwhile,
you are asked which version to keep.

## To-do board

A board of cards in columns over the same to-dos the calendar keeps — steps,
tags and due dates included. Open it from the status bar's board indicator, shown
by default.

## Browser

A reader-mode browser tab: text and images, no scripts, with one deliberate
click out to the real page. It is experimental: switch on **In-app browser** in
Settings → System → Experimental, then use `+` → Browser.

## Agents and the calendar

Agents in the root console with the **MCP** chip on get Tabtivity's root tools
(calendar, board, project list). See `tabs-and-panels`.

## An agent beside the mail, calendar or board

In the mail, calendar or to-do window, the ✦ button in the title bar (hover
shows its chord) or **Ctrl+1** docks your default agent in a column on the
right of that window; **Ctrl+2 … Ctrl+9** dock the root console's other
agents, numbered as its `+` menu numbers them (once you have reordered the
agents, Ctrl+1 is the top one; see `keyboard`). You type a request beside the
app and watch the result land in it.

- **It is a root-console agent.** The tab lives in the root console and shows
  there as an ordinary tab. It gets the calendar, board and project tools only
  if the agent wears the **MCP** chip in the Models & agents menu (the ⚿ badge
  in the column's header says whether the tools are on). Mail tools come only
  with **Agents get Tabtivity's mail tools** in Settings → Agents → Root
  console and MCPs, and a cloud agent can then only write drafts, never read.
- **Only Root-chip agents.** If Ctrl+1 finds no agent with the **Root**
  chip (your default agent lacks it), the column shows "Allow <agent> in the
  root console: Models & agents → Root chip" instead. Any other number with
  no agent behind it is left to the app.
- **Hiding keeps the conversation.** × (or a double-click on the column's
  left edge) hides the column; ✦ or the same number brings the same agent
  back while it still runs (once it has exited, a new one starts). Closing
  the window ends nothing. Another number docks a new tab; the
  previous one keeps running in the root console. Drag the left edge to
  resize.
- **↗** hides the column and opens the agent in the root console; ✦ or its
  number brings it back beside the app. While the console is open over a
  showing column, the column says "Shown in the root console" until you close
  the console. A tab in a popped-out root window shows "Shown in a popout
  window" until that window's tabs are back in the main window.
- **Escape** typed in the agent goes to the agent (Claude's cancel key), not to
  the window. Click in the app first to close the window with Escape.
- **Approvals.** By default an agent's writes wait in the window's
  **✓ Approvals** pill, which lists that window's own proposals (mail drafts
  in the mail window, staged calendar files in the calendar window). A new event or card flies into the view when it
  lands — on your ✓, or at once when review is set lower. Edits to existing
  rows don't animate.
